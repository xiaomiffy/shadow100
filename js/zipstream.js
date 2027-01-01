/**
 * 流式 ZIP 写入器（STORE 模式，无二次压缩）
 *
 * 用途：备份 / 录音导出时，把 IndexedDB 里的音频逐块写进输出流，
 * 不再把所有 Blob 和整份 zip 一次性塞进内存。
 * 音频本身已是压缩格式（webm/mp3/m4a），STORE 不损失压缩率，还省 CPU 与内存。
 * 产出的 zip 完全符合 PKWARE 规范，可被 JSZip.loadAsync 与系统解压工具读取。
 *
 * 同时支持浏览器（window.ShadowZipStream）与 Node（require）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ShadowZipStream = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  // 内部累积态（初值 0xffffffff），可跨块连续调用
  function crc32Update(state, bytes) {
    let c = state >>> 0;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return c >>> 0;
  }

  function crc32(bytes) {
    return (crc32Update(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(date) {
    const d = date instanceof Date ? date : new Date();
    const year = Math.max(1980, Math.min(2107, d.getFullYear()));
    return {
      time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31),
      date: ((year - 1980) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31)
    };
  }

  function uint16(v) { return v & 0xffff; }
  function uint32(v) { return v >>> 0; }

  function setU16(view, off, v) { view.setUint16(off, v & 0xffff, true); }
  function setU32(view, off, v) { view.setUint32(off, v >>> 0, true); }

  function localFileHeader(nameBytes, crc, size, dosTime, dosDate, offset) {
    const u8 = new Uint8Array(30 + nameBytes.length);
    const v = new DataView(u8.buffer);
    setU32(v, 0, 0x04034b50);  // local file header signature
    setU16(v, 4, 20);          // version needed to extract
    setU16(v, 6, 0x0800);      // general purpose bit flag: UTF-8 filename
    setU16(v, 8, 0);           // compression method: STORE
    setU16(v, 10, dosTime);
    setU16(v, 12, dosDate);
    setU32(v, 14, crc);
    setU32(v, 18, size);       // compressed size
    setU32(v, 22, size);       // uncompressed size
    setU16(v, 26, nameBytes.length);
    setU16(v, 28, 0);          // extra field length
    u8.set(nameBytes, 30);
    return u8;
  }

  function centralHeader(entry) {
    const nb = entry.nameBytes;
    const u8 = new Uint8Array(46 + nb.length);
    const v = new DataView(u8.buffer);
    setU32(v, 0, 0x02014b50);  // central directory signature
    setU16(v, 4, 20);          // version made by
    setU16(v, 6, 20);          // version needed
    setU16(v, 8, 0x0800);      // UTF-8 filename
    setU16(v, 10, 0);          // STORE
    setU16(v, 12, entry.dosTime);
    setU16(v, 14, entry.dosDate);
    setU32(v, 16, entry.crc);
    setU32(v, 20, entry.size);
    setU32(v, 24, entry.size);
    setU16(v, 28, nb.length);
    setU16(v, 30, 0);          // extra length
    setU16(v, 32, 0);          // comment length
    setU16(v, 34, 0);          // disk number start
    setU16(v, 36, 0);          // internal attrs
    setU32(v, 38, 0);          // external attrs
    setU32(v, 42, entry.offset);
    u8.set(nb, 46);
    return u8;
  }

  function endOfCentralDir(count, cdSize, cdOffset) {
    const u8 = new Uint8Array(22);
    const v = new DataView(u8.buffer);
    setU32(v, 0, 0x06054b50);
    setU16(v, 4, 0);
    setU16(v, 6, 0);
    setU16(v, 8, count);
    setU16(v, 10, count);
    setU32(v, 12, cdSize);
    setU32(v, 16, cdOffset);
    setU16(v, 20, 0);
    return u8;
  }

  function safeName(name) {
    if (typeof name !== 'string' || !name) throw new Error('zip 条目名不能为空');
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) {
      throw new Error('zip 条目名不合法: ' + name);
    }
    const bytes = new TextEncoder().encode(name);
    if (bytes.length > 0xffff) throw new Error('zip 条目名过长: ' + name);
    return bytes;
  }

  function checkSize(v) {
    if (v > 0xffffffff) throw new Error('单个 zip 文件超过 4GB，暂不支持');
    return uint32(v);
  }

  function bytesToBase64(u8, chunkLimit) {
    const STEP = 0x8000; // 32KB 一步，避免 apply 栈溢出
    let s = '';
    for (let i = 0; i < u8.length; i += STEP) {
      s += String.fromCharCode.apply(null, u8.subarray(i, i + STEP));
    }
    return btoa(s);
  }

  /**
   * 创建流式写入器。
   * @param {(chunk: Uint8Array) => Promise<void>|void} sink 每产出一块字节就调用，必须按顺序消费
   * @param {{ chunkSize?: number, date?: Date }} opts
   */
  function createZipStreamWriter(sink, opts) {
    const options = opts || {};
    const CHUNK = options.chunkSize || 256 * 1024;
    const dt = dosDateTime(options.date || new Date());
    const entries = [];
    let offset = 0;
    let finished = false;
    let chain = Promise.resolve();

    async function emit(u8) {
      await sink(u8);
      offset += u8.length;
      if (offset > 0xffffffff) throw new Error('zip 总大小超过 4GB，暂不支持');
    }

    async function writeEntry(name, data, size) {
      if (finished) throw new Error('zip 已经结束，不能再写入');
      const nameBytes = safeName(name);
      const fileOffset = checkSize(offset);
      const total = checkSize(size);
      const isBlob = typeof Blob !== 'undefined' && data instanceof Blob;

      // 先分块算 CRC32（不占额外内存），再写 local header 与数据，
      // 这样 local header 里 CRC 就是真实值，无需 data descriptor，兼容性最好。
      let state = 0xffffffff;
      for (let from = 0; from < total; from += CHUNK) {
        const part = isBlob
          ? new Uint8Array(await data.slice(from, Math.min(from + CHUNK, total)).arrayBuffer())
          : data.subarray(from, Math.min(from + CHUNK, total));
        state = crc32Update(state, part);
      }
      const crc = (state ^ 0xffffffff) >>> 0;

      await emit(localFileHeader(nameBytes, crc, total, dt.time, dt.date, fileOffset));
      for (let from = 0; from < total; from += CHUNK) {
        const part = isBlob
          ? new Uint8Array(await data.slice(from, Math.min(from + CHUNK, total)).arrayBuffer())
          : data.subarray(from, Math.min(from + CHUNK, total));
        await emit(part);
      }
      entries.push({ nameBytes, crc, size: total, offset: fileOffset, dosTime: dt.time, dosDate: dt.date });
      return { name, size: total, offset: fileOffset, crc };
    }

    function addBlob(name, blob) {
      const p = chain.then(() => writeEntry(name, blob, blob.size));
      chain = p.catch(() => {});
      return p;
    }

    function addBytes(name, u8) {
      const p = chain.then(() => writeEntry(name, u8, u8.length));
      chain = p.catch(() => {});
      return p;
    }

    function addText(name, text) {
      return addBytes(name, new TextEncoder().encode(String(text == null ? '' : text)));
    }

    function finish() {
      const p = chain.then(async () => {
        if (finished) throw new Error('zip 已经结束');
        finished = true;
        if (entries.length > 0xffff) throw new Error('zip 条目数超过 65535，暂不支持');
        const cdOffset = checkSize(offset);
        let cdSize = 0;
        for (const e of entries) {
          const h = centralHeader(e);
          await emit(h);
          cdSize += h.length;
        }
        await emit(endOfCentralDir(entries.length, checkSize(cdSize), cdOffset));
        return { entries: entries.length, size: offset };
      });
      chain = p.catch(() => {});
      return p;
    }

    return { addBlob, addBytes, addText, finish };
  }

  return { crc32, crc32Update, dosDateTime, bytesToBase64, createZipStreamWriter };
});

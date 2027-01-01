const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('../js/jszip.min.js');
const zs = require('../js/zipstream.js');

function collectZip(writeFn, opts) {
  const parts = [];
  const writer = zs.createZipStreamWriter(u8 => { parts.push(u8); }, opts);
  return Promise.resolve(writeFn(writer)).then(() => Buffer.concat(parts));
}

test('crc32 与标准值一致', () => {
  assert.equal(zs.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(zs.crc32(new Uint8Array(0)), 0);
});

test('dosDateTime 编码合法', () => {
  const dt = zs.dosDateTime(new Date(2026, 0, 2, 3, 4, 6));
  assert.equal(dt.date, ((2026 - 1980) << 9) | (1 << 5) | 2);
  assert.equal(dt.time, (3 << 11) | (4 << 5) | 3);
});

test('bytesToBase64 分块正确且不做大块栈调用', () => {
  const u8 = new Uint8Array(70000);
  for (let i = 0; i < u8.length; i++) u8[i] = i & 255;
  assert.equal(zs.bytesToBase64(u8), Buffer.from(u8).toString('base64'));
});

test('空 zip（只有 backup.json）可被 JSZip 读取', async () => {
  const buf = await collectZip(async w => {
    await w.addText('backup.json', '{"version":1}');
    await w.finish();
  });
  const zip = await JSZip.loadAsync(buf);
  assert.deepEqual(Object.keys(zip.files), ['backup.json']);
  assert.equal(await zip.file('backup.json').async('string'), '{"version":1}');
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  assert.equal(buf.readUInt16LE(6), 0x0800, 'UTF-8 标志位应置位');
  assert.equal(buf.readUInt16LE(8), 0, 'STORE 模式');
});

test('中文文件名 + 多个 Blob + 跨块大数据读回一致', async () => {
  const big = new Uint8Array(600 * 1024); // 大于默认 256KB 块
  for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 255;
  const small = new Uint8Array([0, 1, 2, 255, 128, 64]);
  const buf = await collectZip(async w => {
    await w.addText('backup.json', JSON.stringify({ version: 1, name: '影子100' }));
    await w.addBlob('records/rec_1.webm', new Blob([small], { type: 'audio/webm' }));
    await w.addBlob('新概念英语 第1课/第1次_20260101.webm', new Blob([big], { type: 'audio/webm' }));
    await w.finish();
  }, { chunkSize: 64 * 1024 });

  const zip = await JSZip.loadAsync(buf);
  assert.equal(await zip.file('backup.json').async('string'), JSON.stringify({ version: 1, name: '影子100' }));
  assert.deepEqual(Array.from(await zip.file('records/rec_1.webm').async('uint8array')), Array.from(small));
  assert.deepEqual(Array.from(await zip.file('新概念英语 第1课/第1次_20260101.webm').async('uint8array')), Array.from(big));
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50, 'EOCD 签名');
  assert.equal(buf.readUInt16LE(buf.length - 12), 3, '中央目录条目数');
});

test('拒绝路径穿越与空名字', async () => {
  const buf = await collectZip(async w => {
    await assert.rejects(() => w.addBlob('../evil.webm', new Blob(['x'])), /不合法/);
    await assert.rejects(() => w.addBlob('/abs.webm', new Blob(['x'])), /不合法/);
    await assert.rejects(() => w.addText('', 'x'), /不能为空/);
    await w.addText('ok.txt', 'ok');
    await w.finish();
  });
  const zip = await JSZip.loadAsync(buf);
  assert.deepEqual(Object.keys(zip.files), ['ok.txt']);
});

test('finish 后不能再写入，且可重复 finish 报错', async () => {
  const buf = await collectZip(async w => {
    await w.addText('a.txt', 'a');
    await w.finish();
    await assert.rejects(() => w.addText('b.txt', 'b'), /已经结束/);
    await assert.rejects(() => w.finish(), /已经结束/);
  });
  assert.equal((await JSZip.loadAsync(buf)).file('a.txt') ? 1 : 0, 1);
});

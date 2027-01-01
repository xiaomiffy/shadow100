// ==========================================================================
// core.js —— 纯逻辑层（无 DOM / 无 IndexedDB / 无全局 UI 状态）
//   · 歌词解析：parseLyrics / lyricIndexAt / splitInlineBilingual
//   · 字幕模式：normalizeTextMode / filterEnglishLines
//   · 课程搜索与筛选：normalizeSearch / searchLibrary / filterLessons
//   · 按句练习次数：sentencePracticeCounts
//   · 多次录音分组：recordingGroups
//   · 录音波形：normalizeWavePeaks / appendWavePeak / wavePeaksFromSamples
//   · 去首尾静音：detectSilenceTrim / normalizeTrimRange / trimmedWavePeaks
//   · 语速与停顿分析：analyzeSpeech / speechCompareText
//   · 单句循环：sentenceAt / sentenceRange / sentenceLoopStep
//   · A-B 区间循环：abRangeValid / abLoopStep
//   · 自动跟读状态机：autoShadowStart / autoShadowNext / autoShadowRecordMs / autoShadowRange
//   · 文本导入计划：detectTextType / matchLessonForFile / planTextImport ...
//   · ZIP 导入计划：classifyZipPaths / planZipImport
//   · 练习统计：dayKey / computeStats
//   · 每日目标：normalizeDailyGoal / dailyGoalProgress
//   · 完成度：lessonCompletion / completionOverview
//   · 媒体键切句：mediaKeyTargetIndex
// 浏览器里以普通脚本加载（全局函数），Node 里可通过 require 直接测试。
// 需在 texts.js / zipimport.js / app.js 之前加载。
// ==========================================================================

// ---------- 课程文本字段 ----------
const TEXT_TABS = {
  vocab:  { field: 'vocabText', label: '生词', icon: '📝' },
  lyrics: { field: 'lyrics',    label: '歌词', icon: '🎵' }
};
const TEXT_TYPE_NAME = { vocab: '生词', lyrics: '歌词' };

// ---------- 字幕显示模式 ----------
//   bilingual：双语（英文 + 下方中文，默认）
//   en：英文（隐藏中文翻译；与时间无关的纯中文行也隐藏）
//   blind：盲听（不显示歌词）
const TEXT_MODES = ['bilingual', 'en', 'blind'];
function normalizeTextMode(mode) {
  return TEXT_MODES.includes(mode) ? mode : 'bilingual';
}
// 没有时间标签的纯文本歌词：英文模式只保留含英文字母的行；全被滤掉时退回原文，避免一片空白
function filterEnglishLines(lines) {
  const arr = Array.isArray(lines) ? lines : [];
  const kept = arr.filter(t => /[A-Za-z]/.test(String(t == null ? '' : t)));
  return kept.length ? kept : arr.slice();
}

// ---------- 按句练习次数 ----------
// 从练习记录里统计每句被练了多少次：只有带 sentenceIndex 的记录才算
// （自动跟读逐句录音会写入，整课录音和旧记录没有这个字段，不计入）。
// 返回 { 句序号: 次数 }，次数为 0 的句子不出现，显示时按 0 处理。
function sentencePracticeCounts(records) {
  const counts = {};
  (Array.isArray(records) ? records : []).forEach(r => {
    if (!r) return;
    const i = r.sentenceIndex;
    if (!Number.isInteger(i) || i < 0) return;
    counts[i] = (counts[i] || 0) + 1;
  });
  return counts;
}

// ---------- 多次录音保留：按句分组 ----------
// 把同一课的全部录音按句归组，每句里的多次录音按时间从早到晚编号（第1遍、第2遍…），
// 展示时每组内最新一遍排最前。旧记录 / 整课录音没有有效 sentenceIndex，统一放进 whole，不改动原数据。
// 返回 {
//   whole: [rec...],                                  // 无有效 sentenceIndex，按时间倒序
//   sentences: [{ index, text, count, takes }],        // 只有有录音的句子，按句序号升序
//   total                                             // 参与分组的记录总数
// }
// takes = [{ rec, take, latest }]，按时间倒序，take 为从 1 开始的遍数，latest 仅最新一遍为 true。
function recordingGroups(records, entries) {
  const list = (Array.isArray(records) ? records : []).filter(r => r && typeof r === 'object');
  const ents = Array.isArray(entries) ? entries : [];
  const whole = [];
  const bySentence = new Map();
  list.forEach(r => {
    const i = r.sentenceIndex;
    if (Number.isInteger(i) && i >= 0) {
      if (!bySentence.has(i)) bySentence.set(i, []);
      bySentence.get(i).push(r);
    } else {
      whole.push(r);
    }
  });
  const asc = (a, b) => {
    const ta = Number(a.time) || 0;
    const tb = Number(b.time) || 0;
    if (ta !== tb) return ta - tb;
    return (Number(a.id) || 0) - (Number(b.id) || 0);
  };
  whole.sort((a, b) => -asc(a, b));   // 新的在前；同一时间按 id 倒序

  const sentences = Array.from(bySentence.keys()).sort((a, b) => a - b).map(index => {
    const chron = bySentence.get(index).slice().sort(asc);
    const takes = chron.map((rec, k) => ({ rec, take: k + 1, latest: k === chron.length - 1 })).reverse();
    const e = ents[index];
    const text = typeof e === 'string' ? e : (e && typeof e.text === 'string' ? e.text : '');
    return { index, text, count: takes.length, takes };
  });

  return { whole, sentences, total: list.length };
}

// ---------- 录音波形：峰值数组 ----------
// 录音时按固定时间片采样振幅峰值，存成 0..1 的数组；最多保留 WAVE_MAX_BUCKETS 个点，
// 超出后两两合并取较大值（保留尖峰），所以无论录音多长，数组长度和内存都有上限。
// 显示前按本段最大值归一化，声音小的录音也能看清波形。
const WAVE_MAX_BUCKETS = 160;
function sanitizeWavePeak(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));
}
function mergeWavePeaks(arr, cap) {
  let out = arr;
  while (out.length > cap) {
    const next = [];
    for (let i = 0; i < out.length; i += 2) {
      next.push(i + 1 < out.length ? Math.max(out[i], out[i + 1]) : out[i]);
    }
    out = next;
  }
  return out;
}
function normalizeWavePeaks(peaks, maxBuckets) {
  const cap = (Number.isFinite(Number(maxBuckets)) && Number(maxBuckets) >= 1)
    ? Math.floor(Number(maxBuckets)) : WAVE_MAX_BUCKETS;
  const src = (Array.isArray(peaks) || ArrayBuffer.isView(peaks)) ? Array.from(peaks) : [];
  if (!src.length) return [];
  let arr = mergeWavePeaks(src.map(sanitizeWavePeak), cap);
  let mx = 0;
  arr.forEach(v => { if (v > mx) mx = v; });
  if (mx <= 0.001) return arr;
  return arr.map(v => Math.round(v / mx * 1000) / 1000);
}
// 实时采集：追加一个峰值（不归一化），超过上限就合并，返回新数组（不改原数组）
function appendWavePeak(peaks, value, maxBuckets) {
  const cap = (Number.isFinite(Number(maxBuckets)) && Number(maxBuckets) >= 1)
    ? Math.floor(Number(maxBuckets)) : WAVE_MAX_BUCKETS;
  const arr = (Array.isArray(peaks) || ArrayBuffer.isView(peaks)) ? Array.from(peaks) : [];
  arr.push(sanitizeWavePeak(value));
  return mergeWavePeaks(arr, cap);
}
// 从时域采样（-1..1，比如 Web Audio 的 channelData）里按固定桶数取峰值并归一化
function wavePeaksFromSamples(samples, buckets) {
  const src = (Array.isArray(samples) || ArrayBuffer.isView(samples)) ? samples : null;
  if (!src || !src.length) return [];
  const want = (Number.isFinite(Number(buckets)) && Number(buckets) >= 1) ? Math.floor(Number(buckets)) : 96;
  const n = Math.min(want, src.length);
  const out = new Array(n);
  for (let b = 0; b < n; b++) {
    const start = Math.floor(b * src.length / n);
    const end = Math.max(start + 1, Math.floor((b + 1) * src.length / n));
    let peak = 0;
    for (let i = start; i < end && i < src.length; i++) {
      const v = Math.abs(Number(src[i]) || 0);
      if (v > peak) peak = v;
    }
    out[b] = sanitizeWavePeak(peak);
  }
  return normalizeWavePeaks(out, n);
}

// ---------- 自动去除首尾静音 ----------
// 用录音峰值（0..1）找开口起点和收尾点：只裁开头/结尾的空白，中间的换气停顿不动。
// 规则保守：阈值按本段最大值相对判断；连续静音至少 2 个桶（约 0.1s）才裁；
// 两侧各留 1 个桶余量，避免切掉起音和尾音；最多裁掉 85%，剩下太短就整段不动。
// 返回保留区间占整段录音的比例 { start, end }（0..1）；不值得裁或判断不了返回 null。
const TRIM_SILENCE_LEVEL = 0.08;
const TRIM_MIN_SILENCE = 2;
const TRIM_PAD = 1;
const TRIM_MAX_REMOVE_RATIO = 0.85;
function detectSilenceTrim(peaks) {
  const src = (Array.isArray(peaks) || ArrayBuffer.isView(peaks)) ? Array.from(peaks).map(sanitizeWavePeak) : [];
  if (src.length < 3) return null;
  let mx = 0;
  src.forEach(v => { if (v > mx) mx = v; });
  if (mx <= 0.001) return null;                 // 整段几乎无声：不裁
  const level = mx * TRIM_SILENCE_LEVEL;
  let first = -1, last = -1;
  for (let i = 0; i < src.length; i++) {
    if (src[i] >= level) { if (first < 0) first = i; last = i; }
  }
  if (first < 0) return null;
  const n = src.length;
  const leading = first;
  const trailing = n - 1 - last;
  const startIdx = leading >= TRIM_MIN_SILENCE ? Math.max(0, first - TRIM_PAD) : 0;
  const endIdx = trailing >= TRIM_MIN_SILENCE ? Math.min(n, last + 1 + TRIM_PAD) : n;
  if (startIdx === 0 && endIdx === n) return null;
  const removed = (startIdx + (n - endIdx)) / n;
  if (removed > TRIM_MAX_REMOVE_RATIO) return null;   // 只剩很短一段：宁可不动
  const start = Math.round(startIdx / n * 1000) / 1000;
  const end = Math.round(endIdx / n * 1000) / 1000;
  if (!(start >= 0 && end <= 1 && end - start > 0.001)) return null;
  return { start, end };
}
// 校验记录里存的裁剪比例；非法 / 等于整段时返回 null（当作不裁）
function normalizeTrimRange(start, end) {
  const bad = v => v === null || v === undefined || v === '' || typeof v === 'boolean';
  if (bad(start) || bad(end)) return null;
  const s = Number(start), e = Number(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  if (s < 0 || e > 1 || s >= e) return null;
  if (s <= 0.0005 && e >= 0.9995) return null;
  return { start: Math.round(s * 1000) / 1000, end: Math.round(e * 1000) / 1000 };
}
// 取出被裁剪区间对应的那段峰值并重新归一化（回放波形的进度条与柱形都只看保留段）
function trimmedWavePeaks(peaks, trim, maxBuckets) {
  const src = (Array.isArray(peaks) || ArrayBuffer.isView(peaks)) ? Array.from(peaks) : [];
  if (!src.length) return [];
  const t = trim ? normalizeTrimRange(trim.start, trim.end) : null;
  const n = src.length;
  const a = t ? Math.max(0, Math.min(n - 1, Math.floor(t.start * n))) : 0;
  const b = t ? Math.max(a + 1, Math.min(n, Math.ceil(t.end * n))) : n;
  return normalizeWavePeaks(src.slice(a, b), maxBuckets);
}

// ==========================================================================
// 本地语速和停顿分析（第 17 项，纯本地、基于录好的波形峰值，不联网）
//   输入：一段录音的 peaks（0..1）、总时长 duration（秒）、可选裁剪区间 trimStart/trimEnd
//         （和新录音保存的去静音区间一致，只分析实际保留段）、原声句时长 sentenceDur（秒，可空）
//   规则：静音阈值与去首尾静音一致（最大峰值的 8%）；首尾残余静音不算停顿、不计入出声；
//         内部连续静音达到 0.25 秒才算一次停顿；更短的换气/气口算在出声里，不误报
//   返回：{ duration 有效用时, voicedSec 出声时长, voicedRatio 出声占比,
//           pauseCount, pauseTotal 停顿总时长, longestPause, pauses:[{at,dur}],
//           sentenceDur 原声句时长|null, timeRatio 用时/原声|null }
// ==========================================================================
const PAUSE_MIN_SEC = 0.25;
const round2 = v => Math.round(v * 100) / 100;

function analyzeSpeech(peaks, duration, opts) {
  const opt = opts || {};
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) return null;
  const trim = (opt.trim && typeof opt.trim === 'object')
    ? normalizeTrimRange(opt.trim.start, opt.trim.end)
    : normalizeTrimRange(opt.trimStart, opt.trimEnd);
  const range = trim || { start: 0, end: 1 };
  const effDur = dur * (range.end - range.start);
  if (!(effDur > 0)) return null;
  const seg = trimmedWavePeaks(peaks, trim, WAVE_MAX_BUCKETS);
  if (seg.length < 3) return null;
  let mx = 0;
  seg.forEach(v => { if (v > mx) mx = v; });
  if (mx <= 0.001) return null;                 // 整段几乎无声
  const level = mx * TRIM_SILENCE_LEVEL;
  const bucketSec = effDur / seg.length;
  const minPause = Number(opt.minPauseSec) > 0 ? Number(opt.minPauseSec) : PAUSE_MIN_SEC;
  const minBuckets = Math.max(2, Math.ceil(minPause / bucketSec - 1e-9));

  let first = -1, last = -1;
  for (let i = 0; i < seg.length; i++) {
    if (seg[i] >= level) { if (first < 0) first = i; last = i; }
  }
  if (first < 0) return null;
  const headSil = first * bucketSec;
  const tailSil = (seg.length - 1 - last) * bucketSec;

  const pauses = [];
  let run = 0;
  for (let i = first; i <= last; i++) {
    if (seg[i] < level) { run++; continue; }
    if (run >= minBuckets) {
      pauses.push({ at: round2((i - run) * bucketSec), dur: round2(run * bucketSec) });
    }
    run = 0;
  }
  const pauseTotal = round2(pauses.reduce((s, p) => s + p.dur, 0));
  const longestPause = pauses.reduce((m, p) => Math.max(m, p.dur), 0);
  const voicedSec = round2(Math.max(0, effDur - headSil - tailSil - pauseTotal));
  const sent = Number(opt.sentenceDur);
  const sentenceDur = Number.isFinite(sent) && sent > 0 ? round2(sent) : null;

  return {
    duration: round2(effDur),
    voicedSec,
    voicedRatio: effDur > 0 ? round2(voicedSec / effDur) : 0,
    pauseCount: pauses.length,
    pauseTotal,
    longestPause,
    pauses,
    sentenceDur,
    timeRatio: sentenceDur ? round2(effDur / sentenceDur) : null
  };
}

// 用时与原声对比文字：>1 慢，<1 快，±8% 以内算差不多；无效返回 ''
function speechCompareText(ratio) {
  const r = Number(ratio);
  if (!Number.isFinite(r) || r <= 0) return '';
  const pct = Math.round(Math.abs(r - 1) * 100);
  if (pct <= 8) return '用时和原声差不多';
  return r > 1 ? `比原声慢 ${pct}%` : `比原声快 ${pct}%`;
}

// ==========================================================================
// 歌词解析（规则见 texts.js 顶部注释）
// ==========================================================================
const LRC_LEAD = /^((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*)+)(.*)$/;
const LRC_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const LRC_META = /^\[(?:ti|ar|al|by|au|length|re|ve|tool|la|#)\s*[:：]/i;
const LRC_WORDTAG = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;
const CJK_ANY = /[\u3400-\u9fff\uf900-\ufaff]/;
const LATIN_ANY = /[A-Za-z]/;
const isCjkOnly = t => CJK_ANY.test(t) && !LATIN_ANY.test(t);

// 同一行里“英文 + 中文”连在一起：拆成 [英文, 中文]；拆不开就原样返回
function splitInlineBilingual(text) {
  const m = CJK_ANY.exec(text);
  if (!m || m.index < 3) return [text];
  const en = text.slice(0, m.index).replace(/[\s\-–—:：|\/]+$/, '');
  const zh = text.slice(m.index).trim();
  if (!/[A-Za-z]{2,}/.test(en) || !zh) return [text];
  const zhLike = (zh.match(/[\u3400-\u9fff\uf900-\ufaff，。！？、；：“”‘’（）…—\s]/g) || []).length;
  if (zhLike / zh.length < 0.6) return [text];
  return [en, zh];
}

function parseLyrics(raw) {
  const lines = String(raw || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const entries = [], head = [], plain = [];
  let offset = 0, anyTime = false, lastExtra = null;

  lines.forEach(line => {
    const t = line.trim();
    if (!t) return;
    const om = /^\[offset\s*:\s*([+-]?\d+)\s*\]/i.exec(t);
    if (om) { offset = parseInt(om[1], 10) / 1000; return; }
    if (LRC_META.test(t)) return;

    const lead = LRC_LEAD.exec(t);
    if (lead) {
      anyTime = true;
      const clean = lead[2].replace(LRC_WORDTAG, '').replace(/\s+/g, ' ').trim();
      const parts = splitInlineBilingual(clean);
      const content = parts[0];
      const extra = parts.slice(1);
      lastExtra = extra;
      if (!content) return;
      const tags = lead[1].match(LRC_TAG) || [];
      tags.forEach(tag => {
        LRC_TAG.lastIndex = 0;
        const m = LRC_TAG.exec(tag);
        LRC_TAG.lastIndex = 0;
        const frac = m[3] ? parseFloat('0.' + m[3]) : 0;
        const time = Math.max(0, parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + frac - offset);
        entries.push({ time, text: content, extra });
      });
    } else {
      plain.push(t);
      if (lastExtra) lastExtra.push(t); else head.push(t);
    }
  });

  if (!anyTime || entries.length === 0) return { synced: false, lines: plain };

  entries.forEach(e => { e.extra = e.extra.slice(); });
  entries.sort((a, b) => a.time - b.time);

  // 合并：同一时刻的中英文行 / 紧跟在英文后面的纯中文行 → 并成一句
  const merged = [];
  entries.forEach(e => {
    const prev = merged[merged.length - 1];
    if (prev) {
      const dt = e.time - prev.time;
      const sameMoment = dt < 0.05;
      const zhAfterEn = isCjkOnly(e.text) && LATIN_ANY.test(prev.text) && dt <= 12;
      if (sameMoment && isCjkOnly(prev.text) && LATIN_ANY.test(e.text)) {
        e.time = prev.time;
        e.extra = [prev.text, ...prev.extra, ...e.extra];
        merged[merged.length - 1] = e;
        return;
      }
      if (sameMoment || zhAfterEn) { prev.extra.push(e.text, ...e.extra); return; }
    }
    merged.push(e);
  });
  return { synced: true, entries: merged, head };
}

// 二分查找：当前时间应该高亮哪一句（提前 0.25 秒）
function lyricIndexAt(entries, t) {
  const x = t + 0.25;
  let lo = 0, hi = entries.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid].time <= x) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return ans;
}

// ==========================================================================
// 单句循环（把当前这一句反复播放）
// ==========================================================================
// 播放位置所在句：按句首时间精确判断（不加高亮用的提前量）；第一句之前归到第一句
function sentenceAt(entries, time) {
  if (!Array.isArray(entries) || !entries.length) return -1;
  const x = Number.isFinite(time) && time > 0 ? time : 0;
  let lo = 0, hi = entries.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid].time <= x + 0.05) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

// 第 index 句的时间范围 [start, end)：
//   下一句的句首；最后一句到音频结尾（时长未知 → Infinity，靠音频 ended 事件收尾）
function sentenceRange(entries, index, duration) {
  if (!Array.isArray(entries) || index < 0 || index >= entries.length) return null;
  const start = entries[index].time;
  const next = entries[index + 1];
  const rawEnd = next ? next.time : (Number.isFinite(duration) && duration > start ? duration : Infinity);
  const end = rawEnd > start ? rawEnd : start + 0.5;   // 极端情况（两句同一时刻）免得范围为空
  return { start, end };
}

// 单句循环的一步决策（纯函数，便于测试）：
//   entries   已排序的歌词句
//   index     当前循环目标句（-1 表示还没定位）
//   time      当前播放时间
//   prevTime  上一次检查时的播放时间
//   duration  音频总时长（未知传 NaN / undefined）
// 返回 { type: 'loop', index, time }  连续播放越过句尾 → 跳回句首
//      { type: 'retarget', index }    播放位置已不在目标句里（换句 / 拖进度条）→ 改以所在句为目标
//      { type: 'none' }               不处理
const SENTENCE_LOOP_OVERSHOOT = 0.75;   // 允许超出句尾的秒数（检查间隔与调度抖动）
function sentenceLoopStep(entries, index, time, prevTime, duration) {
  if (!Array.isArray(entries) || !entries.length) return { type: 'none' };
  const t = Number.isFinite(time) && time > 0 ? time : 0;
  const range = sentenceRange(entries, index, duration);
  if (!range) return { type: 'retarget', index: sentenceAt(entries, t) };
  if (t < range.start - 0.15 || t > range.end + SENTENCE_LOOP_OVERSHOOT) {
    return { type: 'retarget', index: sentenceAt(entries, t) };
  }
  const p = Number.isFinite(prevTime) ? prevTime : t;
  const jumped = Math.abs(t - p) > 1.5;    // 两次检查之间跳得太远 → 是拖动，不是连续播放
  if (!jumped && p < range.end && t >= range.end) {
    return { type: 'loop', index, time: range.start };
  }
  return { type: 'none' };
}

// 播到句尾之后的走法（单句循环次数）：
//   entries  歌词句
//   index    刚播完的句序号
//   done     此前已完整播完的次数（不含这一次）
//   plays    设定次数（3/5/10…；Infinity 或非正数 = 无限）
// 返回 { type: 'replay', index, time, done }   还没到次数 → 重播本句（done = 已完整播完几次）
//      { type: 'advance', index, time, done: 0 } 到了次数且还有下一句 → 进入下一句句首
//      { type: 'finish' }                        到了次数且已是最后一句 → 结束循环
function nextSentenceLoop(entries, index, done, plays) {
  if (!Array.isArray(entries) || !entries.length || index < 0 || index >= entries.length) {
    return { type: 'finish' };
  }
  const unlimited = !(Number.isFinite(plays) && plays > 0);
  const completed = (Number.isFinite(done) && done > 0 ? done : 0) + 1;
  if (unlimited || completed < plays) {
    return { type: 'replay', index, time: entries[index].time, done: completed };
  }
  if (index + 1 < entries.length) {
    return { type: 'advance', index: index + 1, time: entries[index + 1].time, done: 0 };
  }
  return { type: 'finish' };
}

// ==========================================================================
// A-B 区间循环（在指定的 A、B 两个时间点之间反复播放）
// ==========================================================================
const AB_MIN_LEN = 0.3;   // 区间最短长度（秒），太短没有意义

// 区间是否有效：A、B 都是不小于 0 的数字，且 B 至少比 A 晚 0.3 秒
function abRangeValid(a, b) {
  return Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b - a >= AB_MIN_LEN;
}

// A-B 循环的一步判断（纯函数）：
//   time      当前播放位置
//   prevTime  上一次检查时的播放位置
// 返回 { type: 'loop', time: a }  越过 B / 拖到区间外 → 跳回 A
//      { type: 'none' }           还在区间内
function abLoopStep(a, b, time, prevTime) {
  if (!abRangeValid(a, b)) return { type: 'none' };
  const t = Number.isFinite(time) && time > 0 ? time : 0;
  const p = Number.isFinite(prevTime) ? prevTime : t;
  const crossed = p < b - 0.001 && t >= b;   // 连续播放越过终点 B
  const overshoot = t > b + 0.1;             // 拖动 / 调度抖动导致已超出 B
  if (crossed || overshoot) return { type: 'loop', time: a };
  if (t < a - 0.15) return { type: 'loop', time: a };   // 播放位置落在起点之前 → 拉回 A
  return { type: 'none' };
}

// ==========================================================================
// 自动跟读状态机：逐句「播放原声 → 录音 → 回放 → 下一句」
// ==========================================================================
const AUTO_RECORD_MIN_MS = 1500;     // 录音窗口最短 1.5 秒
const AUTO_RECORD_MAX_MS = 15000;    // 录音窗口最长 15 秒
const AUTO_RECORD_EXTRA_MS = 600;    // 句子时长之外多留的余量
const AUTO_RECORD_FACTOR = 1.15;     // 按句子时长放大的系数

// 起始状态：从第 startIndex 句开始；没有歌词句 → done
function autoShadowStart(total, startIndex) {
  if (!Number.isFinite(total) || total <= 0) return { phase: 'done', index: -1 };
  const n = Math.floor(total);
  const idx = Number.isInteger(startIndex) && startIndex >= 0 && startIndex < n ? startIndex : 0;
  return { phase: 'play', index: idx };
}

// 当前阶段完成后推进：
//   play → record → playback → 下一句 play；最后一句回放完 → done
function autoShadowNext(state, total) {
  const n = Number.isFinite(total) ? Math.floor(total) : 0;
  const s = state || {};
  if (n <= 0 || !Number.isInteger(s.index) || s.index < 0 || s.index >= n) {
    return { phase: 'done', index: -1 };
  }
  if (s.phase === 'play') return { phase: 'record', index: s.index };
  if (s.phase === 'record') return { phase: 'playback', index: s.index };
  if (s.phase === 'playback') {
    if (s.index + 1 < n) return { phase: 'play', index: s.index + 1 };
    return { phase: 'done', index: s.index };
  }
  return { phase: 'done', index: -1 };
}

// 某一句的录音窗口时长（毫秒）：句子时长留 15% 余量再加 0.6 秒，限制在 1.5~15 秒
function autoShadowRecordMs(sentenceMs) {
  const ms = Number.isFinite(sentenceMs) && sentenceMs > 0 ? sentenceMs : 0;
  const calc = Math.round(ms * AUTO_RECORD_FACTOR + AUTO_RECORD_EXTRA_MS);
  return Math.min(AUTO_RECORD_MAX_MS, Math.max(AUTO_RECORD_MIN_MS, calc));
}

// 第 index 句的起止时间：最后一句到音频结尾；时长未知时 end 为 Infinity（交给 ended 事件收尾）
function autoShadowRange(entries, index, duration) {
  if (!Array.isArray(entries) || index < 0 || index >= entries.length) return null;
  const start = entries[index].time;
  const next = entries[index + 1];
  if (next) return { start, end: next.time > start ? next.time : start + 0.5 };
  if (Number.isFinite(duration) && duration > start) return { start, end: duration };
  return { start, end: Infinity };
}

// ==========================================================================
// 课程搜索与筛选（首页按标题跨文件夹搜索；分类页按标题筛当前文件夹）
// ==========================================================================
// 关键词归一化：转小写、全角空格转半角、去首尾空白
function normalizeSearch(s) {
  return String(s == null ? '' : s).replace(/\u3000/g, ' ').trim().toLowerCase();
}

// 文件夹（分类）是否匹配关键词
function categoryMatches(cat, query) {
  const q = normalizeSearch(query);
  if (!q) return true;
  return normalizeSearch(cat && cat.name).includes(q);
}

// 课程是否匹配关键词：标题 / 册-课号（如 1-05）/ 中文册课（第1册第5课）
function lessonMatches(lesson, query) {
  const q = normalizeSearch(query);
  if (!q) return true;
  const l = lesson || {};
  if (normalizeSearch(l.title).includes(q)) return true;
  const num = `${l.book}-${String(l.lesson).padStart(2, '0')}`;
  if (num.includes(q) || `${l.book}-${l.lesson}`.includes(q)) return true;
  const cn = `第${l.book}册第${l.lesson}课`;
  if (cn.includes(q.replace(/\s+/g, ''))) return true;
  return false;
}

// 首页搜索：文件夹按名称匹配；课程跨文件夹按标题/课号匹配，并带上所属文件夹名
function searchLibrary(categories, lessons, query) {
  const q = normalizeSearch(query);
  const cats = Array.isArray(categories) ? categories : [];
  const all = Array.isArray(lessons) ? lessons : [];
  if (!q) return { query: '', categories: cats.slice(), lessons: [] };
  const catName = {};
  cats.forEach(c => { catName[c.id] = c.name || ''; });
  const matched = all
    .filter(l => lessonMatches(l, q))
    .map(l => ({ lesson: l, categoryName: catName[l.categoryId || 1] || '' }))
    .sort((a, b) => (a.lesson.categoryId || 1) - (b.lesson.categoryId || 1)
      || (a.lesson.book || 0) - (b.lesson.book || 0)
      || (a.lesson.lesson || 0) - (b.lesson.lesson || 0));
  return { query: q, categories: cats.filter(c => categoryMatches(c, q)), lessons: matched };
}

// 分类页筛选：按标题/课号过滤当前文件夹的课程；空关键词返回全部
function filterLessons(lessons, query) {
  const list = Array.isArray(lessons) ? lessons : [];
  if (!normalizeSearch(query)) return list.slice();
  return list.filter(l => lessonMatches(l, query));
}

// ==========================================================================
// 文本导入计划（生词 / 歌词 TXT、LRC）
// ==========================================================================
// 按文件名识别类型
function detectTextType(name) {
  const n = String(name).toLowerCase();
  if (/\.lrc$/.test(n)) return 'lyrics';
  if (/生词|词汇|单词/.test(n)) return 'vocab';
  if (/歌词|课文|原文|同步/.test(n)) return 'lyrics';
  if (/(?:^|[^a-z])vocab(?:ulary)?(?![a-z])/.test(n)) return 'vocab';
  if (/(?:^|[^a-z])(?:lrc|lyrics?)(?![a-z])/.test(n)) return 'lyrics';
  return '';
}

// 课号：默认取第一个数字，也可以选“最后一个数字”
function lessonNumFromName(name, rule) {
  const groups = String(name).replace(/\.[^.]+$/, '').match(/\d+/g);
  if (!groups) return null;
  return parseInt(rule === 'last' ? groups[groups.length - 1] : groups[0], 10);
}

function labelOfLesson(l) {
  return `${l.book}-${String(l.lesson).padStart(2, '0')} ${l.title || ''}`.trim();
}

// 内容像 LRC（有时间标签）
function looksLikeLrc(text) {
  const lines = String(text).split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return false;
  const timed = lines.filter(l => /^\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(l)).length;
  return timed >= 3 && timed / lines.length >= 0.3;
}

const TYPE_WORDS_RE = /生词|词汇|单词|歌词|课文|原文|同步|(^|[^a-z])(?:lrc|lyrics?|vocab(?:ulary)?)(?![a-z])/gi;
function stripTypeWords(s) { return String(s).replace(TYPE_WORDS_RE, (m, pre) => (pre !== undefined ? pre : '') + ' '); }
function normKey(s) { return String(s).toLowerCase().replace(/[^a-z0-9\u3400-\u9fff\uf900-\ufaff]+/g, ''); }

// 建立两张对应表：课号 → 课程；名称 → 课程（重名作废）
function buildLessonLookup(lessons) {
  const byNum = {}, byTitle = new Map();
  lessons.slice().sort((a, b) => a.id - b.id).forEach(l => {
    if (!byNum[l.lesson]) byNum[l.lesson] = l;
    const k = normKey(l.title || '');
    if (k.length >= 4) byTitle.set(k, byTitle.has(k) ? null : l);
  });
  return { byNum, byTitle };
}

// 先看“去掉类型字样后的文件名”是否和某课名称一致；否则按课号
function matchLessonForFile(name, lookup, numRule) {
  const base = String(name).replace(/\.[^.]+$/, '');
  const key = normKey(stripTypeWords(base));
  if (key.length >= 4) {
    const l = lookup.byTitle.get(key);
    if (l) return { lesson: l, how: 'name', num: l.lesson, status: 'ok' };
  }
  const num = lessonNumFromName(name, numRule);
  if (num === null) return { lesson: null, num: null, status: 'nonum' };
  const l = lookup.byNum[num];
  return l ? { lesson: l, how: 'num', num, status: 'ok' } : { lesson: null, num, status: 'nolesson' };
}

// 生成导入计划（只计算，不写库）
function planTextImport(files, lookup, fallbackType, numRule) {
  const rows = [];
  const upd = new Map();
  const counts = { vocab: 0, lyrics: 0 };
  let overwrite = 0;

  files.forEach(f => {
    const type = detectTextType(f.name) || (f.hint ? detectTextType(f.hint) : '') || (looksLikeLrc(f.text) ? 'lyrics' : '') || fallbackType || '';
    const row = { name: f.name, type, num: null, lesson: null, how: '', status: 'ok', note: '' };

    if (!type) { row.status = 'notype'; rows.push(row); return; }
    if (!f.text.trim()) { row.status = 'empty'; rows.push(row); return; }
    const mt = matchLessonForFile(f.name, lookup, numRule);
    row.num = mt.num;
    if (mt.status !== 'ok') { row.status = mt.status; rows.push(row); return; }

    const lesson = mt.lesson;
    const field = TEXT_TABS[type].field;
    row.lesson = lesson; row.how = mt.how;
    let u = upd.get(lesson.id);
    if (!u) { u = { lesson, fields: {} }; upd.set(lesson.id, u); }
    if (u.fields[field] !== undefined) row.note = '同一课同类型有多个文件，以后面的为准';
    else if (typeof lesson[field] === 'string' && lesson[field].trim()) { row.note = '覆盖已有内容'; overwrite++; }
    u.fields[field] = f.text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').replace(/\s+$/, '');
    counts[type]++;
    rows.push(row);
  });

  return { rows, updates: [...upd.values()].map(u => ({ id: u.lesson.id, fields: u.fields })), counts, overwrite };
}

// ==========================================================================
// ZIP 导入计划
// ==========================================================================
const ZIP_AUDIO_EXT = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac'];
const ZIP_TEXT_EXT = ['lrc', 'txt'];
const ZIP_MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac' };

function hasPlayableAudio(l) { return !!l && ((l.audioBlob instanceof Blob) || !!l.audioUri); }
function zipExt(name) { const m = /\.([A-Za-z0-9]+)$/.exec(name); return m ? m[1].toLowerCase() : ''; }
function zipBase(path) { return String(path).split('/').pop(); }
function zipDir(path) { const i = String(path).lastIndexOf('/'); return i >= 0 ? String(path).slice(0, i) : ''; }

function classifyZipPaths(paths) {
  const audio = [], text = [], ignored = [];
  paths.forEach(p => {
    const base = zipBase(p);
    if (!base || p.endsWith('/')) return;
    const low = base.toLowerCase();
    if (/^__macosx\//i.test(p) || p.split('/').some(seg => seg.toLowerCase() === '__macosx')
        || base.startsWith('.') || low === 'thumbs.db' || low === 'desktop.ini') { ignored.push(p); return; }
    const ext = zipExt(base);
    if (ZIP_AUDIO_EXT.includes(ext)) audio.push(p);
    else if (ZIP_TEXT_EXT.includes(ext)) text.push(p);
    else ignored.push(p);
  });
  const nat = (a, b) => a.localeCompare(b, 'zh', { numeric: true });
  audio.sort(nat); text.sort(nat);
  return { audio, text, ignored };
}

// 音频导入去重计划（手动导入与 ZIP 导入共用同一套规则）：
//   normKey(去扩展名后的标题) 相同视为同一课；已有语音则跳过（dup），
//   课程在但语音缺失则补回（fix），同批队列里重复的也跳过（dup）。
function planAudioImport(names, existing) {
  const existMap = new Map();
  existing.forEach(l => { const k = normKey(l.title || ''); if (k && !existMap.has(k)) existMap.set(k, l); });
  const seen = new Set();
  const rows = [];
  let count = 0;
  names.forEach(name => {
    const title = name.replace(/\.[^.]+$/, '');
    const key = normKey(title);
    const m = name.match(/(\d+)/);
    const lesson = m ? parseInt(m[1], 10) : count + 1;
    const ex = key ? existMap.get(key) : null;
    const fix = !!ex && !hasPlayableAudio(ex);
    const dup = !!key && ((!!ex && !fix) || seen.has(key));
    rows.push({ name, title, lesson, dup, fix, fixId: fix ? ex.id : null });
    if (!dup) { if (key) seen.add(key); if (!fix) count++; }
  });
  return rows;
}

function planZipImport(audioPaths, textFiles, existing, numRule) {
  const audio = planAudioImport(audioPaths.map(zipBase), existing).map((r, i) =>
    Object.assign(r, { path: audioPaths[i], mime: ZIP_MIME[zipExt(r.name)] || 'audio/mpeg' }));

  const virtual = audio.filter(a => !a.dup && !a.fix).map((a, i) => ({ id: 1e9 + i, lesson: a.lesson, book: 1, title: a.title }));
  const lookup = buildLessonLookup(existing.concat(virtual));
  const textPlan = planTextImport(textFiles, lookup, 'vocab', numRule);

  return { audio, newCount: audio.filter(a => !a.dup && !a.fix).length, fixCount: audio.filter(a => a.fix).length, dupCount: audio.filter(a => a.dup).length, textPlan };
}

// 导入备份前的结构校验：只检查顶层结构与条目 id，返回错误文案或 null
function validateBackup(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return '备份内容格式错误';
  const { categories, lessons, records } = data;
  if (!Array.isArray(categories) || !Array.isArray(lessons) || !Array.isArray(records)) {
    return '备份缺少 categories / lessons / records 列表';
  }
  const badEntry = arr => arr.some(x => !x || typeof x !== 'object' || typeof x.id !== 'number');
  if (badEntry(categories) || badEntry(lessons) || badEntry(records)) return '备份里的数据条目缺少有效 id';
  return null;
}

// ==========================================================================
// 练习统计
// ==========================================================================
// 当天零点时间戳（本地时区）
function dayKey(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// 前一个本地日历日的零点：不能固定减 86400000ms，夏令时切换日只有 23/25 小时
function prevDayKey(key) {
  const d = new Date(key);
  d.setDate(d.getDate() - 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// 连续天数口径：今天练过从今天数；今天还没练则从昨天往前数（不断链）
function computeStats(records, now) {
  const dayMap = {};
  records.forEach(r => {
    const k = dayKey(r.time);
    if (!dayMap[k]) dayMap[k] = { count: 0, seconds: 0 };
    dayMap[k].count++;
    dayMap[k].seconds += (r.duration || 0);
  });
  const days = Object.keys(dayMap).map(Number).sort((a, b) => a - b);
  const totalDays = days.length;

  const todayKey = dayKey(now);
  const yesterdayKey = prevDayKey(todayKey);
  let streak = 0;
  if (days.length > 0) {
    let cursor;
    if (dayMap[todayKey]) cursor = todayKey;
    else if (dayMap[yesterdayKey]) cursor = yesterdayKey;
    else cursor = null;
    while (cursor !== null && dayMap[cursor]) {
      streak++;
      cursor = prevDayKey(cursor);
    }
  }

  let best = 0, run = 0, prev = null;
  days.forEach(d => {
    if (prev !== null && prevDayKey(d) === prev) run++;
    else run = 1;
    if (run > best) best = run;
    prev = d;
  });

  const totalSeconds = records.reduce((s, r) => s + (r.duration || 0), 0);
  const today = dayMap[todayKey] || { count: 0, seconds: 0 };
  return { dayMap, days, totalDays, streak, best, totalSeconds, todayKey, today };
}

// ==========================================================================
// 每日学习目标（句数 / 时长）：只看本地自然日（dayKey）当天的练习记录
//   · 句数 = 当天保存的练习录音条数（与统计页「今天已录 N 次」同一口径）
//   · 时长 = 当天录音时长之和（秒 → 分钟）
//   · 跨天自动重置：只累计 dayKey(now) 当天的记录，日期一变自然从 0 重新算
// ==========================================================================
// 清洗目标设置：负数 / 空 / 非数字当 0（不设该项），并限制上限防止误填
function normalizeDailyGoal(goal) {
  const g = (goal && typeof goal === 'object') ? goal : {};
  const clean = (v, max) => {
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(n, max);
  };
  return { sentences: clean(g.sentences, 1000), minutes: clean(g.minutes, 1440) };
}

function dailyGoalProgress(records, goal, now) {
  const g = normalizeDailyGoal(goal);
  const list = Array.isArray(records) ? records : [];
  const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const todayKey = dayKey(t);
  let sentences = 0, seconds = 0;
  list.forEach(r => {
    if (!r || !Number.isFinite(Number(r.time)) || dayKey(Number(r.time)) !== todayKey) return;
    sentences++;
    const d = Number(r.duration);
    if (Number.isFinite(d) && d > 0) seconds += d;
  });
  const minutes = seconds / 60;
  const hasSentences = g.sentences > 0;
  const hasMinutes = g.minutes > 0;
  const hasGoal = hasSentences || hasMinutes;
  const sentencesDone = hasSentences && sentences >= g.sentences;
  const minutesDone = hasMinutes && minutes >= g.minutes;
  const done = hasGoal && (!hasSentences || sentencesDone) && (!hasMinutes || minutesDone);
  const ratios = [];
  if (hasSentences) ratios.push(Math.min(1, sentences / g.sentences));
  if (hasMinutes) ratios.push(Math.min(1, minutes / g.minutes));
  const percent = hasGoal ? Math.round(ratios.reduce((a, b) => a + b, 0) / ratios.length * 100) : 0;
  return {
    goal: g, hasGoal, sentences, seconds, minutes,
    minutesShown: Math.floor(minutes),
    hasSentences, hasMinutes, sentencesDone, minutesDone, done, percent
  };
}

// ==========================================================================
// 完成度（统计页：按课程 / 按句）
// ==========================================================================
// 单课完成度：
//   · 整课次数 = 该课全部练习录音条数（与分类页 countMap / N/100 同一口径）
//   · 达标     = 次数 >= target（与分类页课程格子的 done 标记同一口径）
//   · 按句     = 只认带 sentenceIndex 的记录（与 sentencePracticeCounts 同一口径），
//                句数来自带时间轴的歌词；纯文本歌词没有时间轴，不参与按句统计
// 返回 { lessonId, count, target, done, percent, sentenceTotal, sentencePracticed,
//        sentencePercent, sentences: [{ text, count }], hasLyrics, lastTime }
function lessonCompletion(lesson, records, target) {
  const t = Number.isFinite(Number(target)) && Number(target) > 0 ? Math.floor(Number(target)) : 100;
  const list = (Array.isArray(records) ? records : []).filter(r => r && typeof r === 'object');
  const rawLyrics = lesson && typeof lesson.lyrics === 'string' ? lesson.lyrics : '';
  const hasLyrics = rawLyrics.trim().length > 0;
  const lyr = hasLyrics ? parseLyrics(rawLyrics) : null;
  const entries = lyr && lyr.synced && Array.isArray(lyr.entries) ? lyr.entries : [];

  const counts = new Array(entries.length).fill(0);
  let lastTime = 0;
  list.forEach(r => {
    const tm = Number(r.time);
    if (Number.isFinite(tm) && tm > lastTime) lastTime = tm;
    const i = r.sentenceIndex;
    if (Number.isInteger(i) && i >= 0 && i < counts.length) counts[i]++;
  });

  const sentences = entries.map((e, i) => ({ text: e.text, count: counts[i] }));
  const sentenceTotal = sentences.length;
  const sentencePracticed = sentences.filter(s => s.count > 0).length;
  return {
    lessonId: lesson && lesson.id,
    count: list.length,
    target: t,
    done: list.length >= t,
    percent: Math.min(100, Math.round(list.length / t * 100)),
    sentenceTotal,
    sentencePracticed,
    sentencePercent: sentenceTotal > 0 ? Math.round(sentencePracticed / sentenceTotal * 100) : 0,
    sentences,
    hasLyrics,
    lastTime
  };
}

// 完成度总览（统计页用）：只统计传入的课程（文件夹筛选后的列表），记录按 lessonId 归到对应课程
// 课程按册、课号、id 排序（与分类页一致）；返回每课完成度 + 汇总（达标课程数、句子覆盖）
function completionOverview(lessons, records, target) {
  const ls = (Array.isArray(lessons) ? lessons : []).filter(l => l && typeof l === 'object');
  const recs = (Array.isArray(records) ? records : []).filter(r => r && typeof r === 'object');
  const byLesson = {};
  recs.forEach(r => {
    if (r.lessonId === null || r.lessonId === undefined) return;
    const k = String(r.lessonId);
    if (!byLesson[k]) byLesson[k] = [];
    byLesson[k].push(r);
  });

  const items = ls.map(lesson => {
    const c = lessonCompletion(lesson, byLesson[String(lesson.id)] || [], target);
    return Object.assign({ lesson }, c);
  });
  items.sort((a, b) =>
    (Number(a.lesson.book) || 0) - (Number(b.lesson.book) || 0)
    || (Number(a.lesson.lesson) || 0) - (Number(b.lesson.lesson) || 0)
    || (Number(a.lesson.id) || 0) - (Number(b.lesson.id) || 0));

  const lessonTotal = items.length;
  const lessonDone = items.filter(x => x.done).length;
  const sentenceTotal = items.reduce((s, x) => s + x.sentenceTotal, 0);
  const sentencePracticed = items.reduce((s, x) => s + x.sentencePracticed, 0);
  return {
    items,
    lessonTotal,
    lessonDone,
    sentenceTotal,
    sentencePracticed,
    sentencePercent: sentenceTotal > 0 ? Math.round(sentencePracticed / sentenceTotal * 100) : 0,
    sentenceLessons: items.filter(x => x.sentenceTotal > 0).length
  };
}

// ==========================================================================
// 蓝牙耳机 / 线控媒体键（第 16 项）：切句目标计算
//   index：当前句序号（-1 表示第一句之前，和 lyricIndexAt 一致）
//   delta：+1 下一句 / -1 上一句
//   total：本课有时轴歌词的句数
//   不越界：到头返回 -1（调用方据此忽略这次按键）；正常返回目标句序号
// ==========================================================================
function mediaKeyTargetIndex(index, delta, total) {
  const n = Number(total);
  if (!Number.isInteger(n) || n <= 0) return -1;
  const d = Number(delta) > 0 ? 1 : (Number(delta) < 0 ? -1 : 0);
  if (!d) return -1;
  const cur = Number.isFinite(Number(index)) ? Math.trunc(Number(index)) : -1;
  const next = cur + d;
  if (next < 0 || next >= n) return -1;
  return next;
}

// Node 测试入口（浏览器里 module 不存在，整段跳过）
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TEXT_TABS, TEXT_TYPE_NAME,
    TEXT_MODES, normalizeTextMode, filterEnglishLines,
    normalizeSearch, categoryMatches, lessonMatches, searchLibrary, filterLessons,
    sentencePracticeCounts, recordingGroups,
    WAVE_MAX_BUCKETS, normalizeWavePeaks, appendWavePeak, wavePeaksFromSamples,
    TRIM_SILENCE_LEVEL, TRIM_MIN_SILENCE, TRIM_PAD, TRIM_MAX_REMOVE_RATIO,
    detectSilenceTrim, normalizeTrimRange, trimmedWavePeaks,
    PAUSE_MIN_SEC, analyzeSpeech, speechCompareText,
    parseLyrics, lyricIndexAt, splitInlineBilingual, isCjkOnly,
    sentenceAt, sentenceRange, sentenceLoopStep, nextSentenceLoop,
    abRangeValid, abLoopStep,
    autoShadowStart, autoShadowNext, autoShadowRecordMs, autoShadowRange,
    detectTextType, lessonNumFromName, labelOfLesson, looksLikeLrc,
    stripTypeWords, normKey, buildLessonLookup, matchLessonForFile, planTextImport,
    ZIP_AUDIO_EXT, ZIP_TEXT_EXT, ZIP_MIME,
    hasPlayableAudio, zipExt, zipBase, zipDir, classifyZipPaths, planAudioImport, planZipImport,
    validateBackup, dayKey, prevDayKey, computeStats,
    normalizeDailyGoal, dailyGoalProgress,
    lessonCompletion, completionOverview,
    mediaKeyTargetIndex
  };
}

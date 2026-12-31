// 自动去除首尾静音：detectSilenceTrim / normalizeTrimRange / trimmedWavePeaks 测试
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const {
  detectSilenceTrim, normalizeTrimRange, trimmedWavePeaks,
  TRIM_SILENCE_LEVEL, TRIM_MIN_SILENCE, TRIM_PAD
} = core;

test('detectSilenceTrim：裁掉首尾静音并各留 1 个桶余量', () => {
  // 9 个桶：前 3 个静音，中间 3 个有声，后 3 个静音
  const t = detectSilenceTrim([0, 0, 0, 0.5, 0.8, 0.4, 0, 0, 0]);
  assert.deepEqual(t, { start: 0.222, end: 0.778 });
  // 只裁开头
  const onlyHead = detectSilenceTrim([0, 0, 0, 0.6, 0.7, 0.5]);
  assert.deepEqual(onlyHead, { start: 0.333, end: 1 });
  // 只裁结尾
  const onlyTail = detectSilenceTrim([0.5, 0.6, 0.4, 0, 0, 0]);
  assert.deepEqual(onlyTail, { start: 0, end: 0.667 });
  // 结果只保留三位小数
  const t3 = detectSilenceTrim([0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
  assert.equal(t3.start, Math.round(3 / 13 * 1000) / 1000);
  assert.equal(t3.end, Math.round(8 / 13 * 1000) / 1000);
});

test('detectSilenceTrim：保守不误切', () => {
  assert.equal(TRIM_SILENCE_LEVEL, 0.08);
  assert.equal(TRIM_MIN_SILENCE, 2);
  assert.equal(TRIM_PAD, 1);
  // 整段都有声：不裁
  assert.equal(detectSilenceTrim([0.5, 0.6, 0.7, 0.4]), null);
  // 整段无声 / 全零：不裁
  assert.equal(detectSilenceTrim([0, 0, 0, 0]), null);
  assert.equal(detectSilenceTrim([0.001, 0.001, 0.001]), null);
  // 首尾静音都不足 2 个桶：不裁（可能是气口/尾音）
  assert.equal(detectSilenceTrim([0, 0.8, 0.7, 0.5, 0]), null);
  assert.equal(detectSilenceTrim([0.5, 0.7, 0.8, 0]), null);
  // 只有一个小尖峰：裁掉超过 85% → 不裁，避免把内容切没
  const spike = new Array(100).fill(0);
  spike[50] = 1;
  assert.equal(detectSilenceTrim(spike), null);
  // 非法 / 太短输入
  assert.equal(detectSilenceTrim([]), null);
  assert.equal(detectSilenceTrim(null), null);
  assert.equal(detectSilenceTrim([0, 1]), null);
  assert.equal(detectSilenceTrim([0, 0, 0, 0]), null);
});

test('detectSilenceTrim：阈值按本段最大值相对计算（声音小的录音也能裁）', () => {
  // 整体音量只有 0.2，最大值 0.2 → 阈值 0.016，中间 0.15 算有声
  const t = detectSilenceTrim([0, 0, 0, 0.15, 0.2, 0.12, 0, 0, 0]);
  assert.deepEqual(t, { start: 0.222, end: 0.778 });
  // 低于阈值（最大值的 8% 以下）的声音当静音
  const low = detectSilenceTrim([0, 0, 0, 0.01, 1, 0.01, 0, 0, 0]);
  assert.deepEqual(low, { start: 0.333, end: 0.667 }, '只保留 1 个有声桶 + 两侧各 1 桶余量');
});

test('normalizeTrimRange：校验并规范化裁剪比例', () => {
  assert.deepEqual(normalizeTrimRange(0.2, 0.8), { start: 0.2, end: 0.8 });
  assert.deepEqual(normalizeTrimRange('0.1234', '0.9876'), { start: 0.123, end: 0.988 });
  // 整段 / 空 / 非法
  assert.equal(normalizeTrimRange(0, 1), null);
  assert.equal(normalizeTrimRange(0.0001, 0.9999), null);
  assert.equal(normalizeTrimRange(null, 0.8), null);
  assert.equal(normalizeTrimRange(0.5, 0.5), null);
  assert.equal(normalizeTrimRange(0.8, 0.2), null);
  assert.equal(normalizeTrimRange(-0.1, 0.5), null);
  assert.equal(normalizeTrimRange(0.1, 1.2), null);
  assert.equal(normalizeTrimRange('abc', 0.5), null);
});

test('trimmedWavePeaks：只取保留段并重新归一化', () => {
  const peaks = [0, 0, 0.2, 0.5, 1, 0.5, 0.2, 0, 0, 0];
  assert.deepEqual(trimmedWavePeaks(peaks, { start: 0.2, end: 0.7 }, 96), [0.2, 0.5, 1, 0.5, 0.2]);
  // 没有裁剪区间：整段归一化
  assert.deepEqual(trimmedWavePeaks([0.2, 0.4], null), [0.5, 1]);
  // 非法区间按整段处理
  assert.deepEqual(trimmedWavePeaks([0.2, 0.4], { start: 0.8, end: 0.2 }), [0.5, 1]);
  // 空输入
  assert.deepEqual(trimmedWavePeaks([], { start: 0.1, end: 0.9 }), []);
  assert.deepEqual(trimmedWavePeaks(null, null), []);
});

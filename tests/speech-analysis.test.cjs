// 本地语速和停顿分析：analyzeSpeech / speechCompareText 测试
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const { analyzeSpeech, speechCompareText, PAUSE_MIN_SEC } = core;

test('analyzeSpeech：识别内部停顿、出声时长与占比', () => {
  // 40 桶 × 0.1s = 4s：说 1s → 停 0.5s → 说 1s → 停 0.5s → 说 1s
  const peaks = [...Array(10).fill(1), ...Array(5).fill(0), ...Array(10).fill(1), ...Array(5).fill(0), ...Array(10).fill(1)];
  const a = analyzeSpeech(peaks, 4, { sentenceDur: 3.6 });
  assert.equal(a.duration, 4);
  assert.equal(a.voicedSec, 3);
  assert.equal(a.voicedRatio, 0.75);
  assert.equal(a.pauseCount, 2);
  assert.equal(a.pauseTotal, 1);
  assert.equal(a.longestPause, 0.5);
  assert.deepEqual(a.pauses, [{ at: 1, dur: 0.5 }, { at: 2.5, dur: 0.5 }]);
  assert.equal(a.sentenceDur, 3.6);
  assert.equal(a.timeRatio, 1.11);
  assert.equal(speechCompareText(a.timeRatio), '比原声慢 11%');
});

test('analyzeSpeech：短于阈值的换气不算停顿', () => {
  // 22 桶 × 0.1s = 2.2s；中间 2 桶（0.2s）静音 < 0.25s
  const peaks = [...Array(10).fill(1), 0, 0, ...Array(10).fill(1)];
  const a = analyzeSpeech(peaks, 2.2);
  assert.equal(a.pauseCount, 0);
  assert.equal(a.pauseTotal, 0);
  assert.equal(a.longestPause, 0);
  assert.equal(a.voicedSec, 2.2, '短换气计在出声里');
  assert.equal(a.sentenceDur, null);
  assert.equal(a.timeRatio, null);
  assert.equal(speechCompareText(a.timeRatio), '');
  assert.equal(PAUSE_MIN_SEC, 0.25);
});

test('analyzeSpeech：按去静音裁剪区间只分析保留段', () => {
  // 10 桶 × 0.2s = 2s；裁剪 [0.1, 0.7] 取第 1..6 桶 → [1,1,1,0,0,0]，有效时长 1.2s
  const peaks = [0, 1, 1, 1, 0, 0, 0, 1, 1, 0];
  const a = analyzeSpeech(peaks, 2, { trimStart: 0.1, trimEnd: 0.7, sentenceDur: 1 });
  assert.equal(a.duration, 1.2);
  assert.equal(a.voicedSec, 0.6, '尾部 0.6s 残余静音不计入出声');
  assert.equal(a.voicedRatio, 0.5);
  assert.equal(a.pauseCount, 0, '尾段静音不算停顿');
  assert.equal(a.timeRatio, 1.2);
  assert.equal(speechCompareText(a.timeRatio), '比原声慢 20%');
});

test('analyzeSpeech：无效输入返回 null', () => {
  assert.equal(analyzeSpeech([], 2), null);
  assert.equal(analyzeSpeech([1, 2], 2), null);
  assert.equal(analyzeSpeech([1, 1, 1], 0), null);
  assert.equal(analyzeSpeech([1, 1, 1], -2), null);
  assert.equal(analyzeSpeech([0, 0, 0], 2), null, '整段无声无法分析');
  assert.equal(analyzeSpeech(null, 2), null);
});

test('speechCompareText：快 / 慢 / 差不多 / 无效', () => {
  assert.equal(speechCompareText(1.2), '比原声慢 20%');
  assert.equal(speechCompareText(0.8), '比原声快 20%');
  assert.equal(speechCompareText(0.95), '用时和原声差不多');
  assert.equal(speechCompareText(1.08), '用时和原声差不多');
  assert.equal(speechCompareText(1.12), '比原声慢 12%');
  assert.equal(speechCompareText(null), '');
  assert.equal(speechCompareText(0), '');
  assert.equal(speechCompareText('abc'), '');
});

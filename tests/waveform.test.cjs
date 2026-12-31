// 录音波形峰值数组：normalizeWavePeaks / appendWavePeak / wavePeaksFromSamples 测试
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const {
  WAVE_MAX_BUCKETS, normalizeWavePeaks, appendWavePeak, wavePeaksFromSamples
} = core;

test('空 / 非法输入 → 空数组；默认上限 160', () => {
  assert.deepEqual(normalizeWavePeaks([]), []);
  assert.deepEqual(normalizeWavePeaks(null), []);
  assert.deepEqual(normalizeWavePeaks(undefined), []);
  assert.deepEqual(appendWavePeak(null, 0.5), [0.5]);
  assert.equal(WAVE_MAX_BUCKETS, 160);
  const many = Array.from({ length: 1000 }, (_, i) => (i % 10) / 10);
  const out = normalizeWavePeaks(many);
  assert.ok(out.length <= WAVE_MAX_BUCKETS, `长度应 <= ${WAVE_MAX_BUCKETS}: ${out.length}`);
  assert.ok(out.length > 0);
});

test('normalizeWavePeaks：清洗非法值并限制 0..1，全零保持全零，否则按最大值归一化', () => {
  assert.deepEqual(normalizeWavePeaks([0, 0, 0]), [0, 0, 0]);
  assert.deepEqual(normalizeWavePeaks([NaN, -1, 'x', Infinity]), [0, 0, 0, 0]);
  assert.deepEqual(normalizeWavePeaks([0.2, 0.4, 2, -3]), [0.2, 0.4, 1, 0]);
  const out = normalizeWavePeaks(new Float32Array([0, 0.25, 0.5]));
  assert.deepEqual(out, [0, 0.5, 1]);
});

test('normalizeWavePeaks：超过指定桶数时两两合并取较大值，保留尖峰', () => {
  const out = normalizeWavePeaks([1, 0, 0.8, 0.2, 0.4, 0.4], 3);
  assert.deepEqual(out, [1, 0.8, 0.4]);
  assert.ok(out.length <= 3);
  // 奇数长度最后一项保留
  assert.deepEqual(normalizeWavePeaks([0.6, 0.2, 1], 2), [0.6, 1]);
  assert.deepEqual(normalizeWavePeaks([1, 0, 0, 0, 0], 1), [1]);
});

test('appendWavePeak：追加并截断到上限，超出时合并，不修改原数组', () => {
  const src = [0.1, 0.2];
  const next = appendWavePeak(src, 0.9, 3);
  assert.deepEqual(src, [0.1, 0.2], '原数组不应被修改');
  assert.deepEqual(next, [0.1, 0.2, 0.9]);
  const capped = appendWavePeak(next, 0.1, 2);
  assert.equal(capped.length, 2);
  assert.deepEqual(capped, [0.2, 0.9]);
  assert.deepEqual(appendWavePeak([], 5, 4), [1], '超过 1 的值夹到 1');
  assert.deepEqual(appendWavePeak([], 'bad', 4), [0], '非数字记 0');
  // 大量采样后长度仍 <= 160
  let arr = [];
  for (let i = 0; i < 5000; i++) arr = appendWavePeak(arr, (i % 7) / 7);
  assert.ok(arr.length <= WAVE_MAX_BUCKETS, `长录音峰值长度应有上限: ${arr.length}`);
  assert.ok(Math.abs(Math.max(...arr) - 6 / 7) < 0.01, '尖峰在合并后仍应保留');
});

test('wavePeaksFromSamples：按桶取绝对峰值并归一化；静音 / 空输入', () => {
  assert.deepEqual(wavePeaksFromSamples([], 4), []);
  assert.deepEqual(wavePeaksFromSamples(null, 4), []);
  assert.deepEqual(wavePeaksFromSamples([0, 0, 0, 0], 2), [0, 0]);
  // 4 个桶：每桶两个样本，取绝对值最大
  assert.deepEqual(wavePeaksFromSamples([0, -1, 0.5, 0.5, 0, 0, -0.25, 0.1], 4), [1, 0.5, 0, 0.25]);
  // Float32Array 支持；桶数多于样本数时按样本数取桶
  assert.deepEqual(wavePeaksFromSamples(new Float32Array([0.2, -0.4, 0.8]), 10), [0.25, 0.5, 1]);
  assert.deepEqual(wavePeaksFromSamples([0.5, 0.5], 0), [1, 1], '非法桶数退回默认，结果按最大值归一化');
  // 超长采样也只输出指定桶数（固定内存）
  const big = new Float32Array(200000);
  big[12345] = 0.9;
  const out = wavePeaksFromSamples(big, 64);
  assert.equal(out.length, 64);
  assert.equal(Math.max(...out), 1);
  assert.ok(out.filter(v => v > 0.9).length >= 1);
});

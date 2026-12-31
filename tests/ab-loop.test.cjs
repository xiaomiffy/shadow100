// A-B 区间循环的纯函数测试
const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const { abRangeValid, abLoopStep } = core;

test('abRangeValid：A 在前、B 在后且间隔足够才算有效', () => {
  assert.equal(abRangeValid(0, 0.3), true);
  assert.equal(abRangeValid(3, 6), true);
  assert.equal(abRangeValid(0, 12), true);
  // 无效：未设置 / 非数字 / 负数 / 顺序反了 / 区间太短
  assert.equal(abRangeValid(null, 6), false);
  assert.equal(abRangeValid(3, null), false);
  assert.equal(abRangeValid(undefined, undefined), false);
  assert.equal(abRangeValid(NaN, 6), false);
  assert.equal(abRangeValid(-1, 5), false);
  assert.equal(abRangeValid(6, 3), false);
  assert.equal(abRangeValid(3, 3), false);
  assert.equal(abRangeValid(3, 3.1), false);
});

test('abLoopStep：区间内不处理', () => {
  assert.deepEqual(abLoopStep(3, 6, 3.5, 3.4), { type: 'none' });
  assert.deepEqual(abLoopStep(3, 6, 5.5, 5.4), { type: 'none' });
  assert.deepEqual(abLoopStep(3, 6, 2.95, 2.9), { type: 'none' });   // 起点附近的微小抖动不拉回
});

test('abLoopStep：连续播放越过终点 B → 跳回起点 A', () => {
  assert.deepEqual(abLoopStep(3, 6, 6.0, 5.98), { type: 'loop', time: 3 });
  assert.deepEqual(abLoopStep(3, 6, 6.2, 6.1), { type: 'loop', time: 3 });
  // 已经超出终点很多（比如刚才被别的逻辑带出去）也拉回
  assert.deepEqual(abLoopStep(3, 6, 7.5, 7.4), { type: 'loop', time: 3 });
});

test('abLoopStep：拖到起点之前 → 拉回起点 A', () => {
  assert.deepEqual(abLoopStep(3, 6, 0.5, 0.5), { type: 'loop', time: 3 });
  assert.deepEqual(abLoopStep(3, 6, 2.7, 2.7), { type: 'loop', time: 3 });
  assert.deepEqual(abLoopStep(3, 6, 2.9, 2.9), { type: 'none' });
});

test('abLoopStep：区间无效 / 时间异常时不做处理', () => {
  assert.deepEqual(abLoopStep(6, 3, 10, 9), { type: 'none' });
  assert.deepEqual(abLoopStep(null, 6, 10, 9), { type: 'none' });
  assert.deepEqual(abLoopStep(3, 3, 10, 9), { type: 'none' });
  // 时间为负数/NaN 按 0 处理，落在 A 之前 → 拉回 A
  assert.deepEqual(abLoopStep(3, 6, NaN, NaN), { type: 'loop', time: 3 });
  assert.deepEqual(abLoopStep(3, 6, -1, -1), { type: 'loop', time: 3 });
});

test('abLoopStep：刚设好 A 在当前位置（B 还在后面）保持播放', () => {
  // 播放中把当前位置设为 A：t = 4，prev 可能是 3.9
  assert.deepEqual(abLoopStep(4, 6, 4, 3.95), { type: 'none' });
});

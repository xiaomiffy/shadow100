// 蓝牙耳机 / 线控媒体键切句：mediaKeyTargetIndex 测试
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const { mediaKeyTargetIndex } = core;

test('mediaKeyTargetIndex：正常上一句 / 下一句', () => {
  assert.equal(mediaKeyTargetIndex(0, 1, 4), 1);
  assert.equal(mediaKeyTargetIndex(2, 1, 4), 3);
  assert.equal(mediaKeyTargetIndex(3, -1, 4), 2);
  assert.equal(mediaKeyTargetIndex(1, -1, 4), 0);
});

test('mediaKeyTargetIndex：到头不越界，返回 -1', () => {
  assert.equal(mediaKeyTargetIndex(3, 1, 4), -1, '最后一句再下一句无效');
  assert.equal(mediaKeyTargetIndex(0, -1, 4), -1, '第一句再上一句无效');
  assert.equal(mediaKeyTargetIndex(0, 1, 1), -1, '只有一句时两边都无效');
});

test('mediaKeyTargetIndex：第一句之前（-1）按下一句进第一句，上一句无效', () => {
  assert.equal(mediaKeyTargetIndex(-1, 1, 4), 0);
  assert.equal(mediaKeyTargetIndex(-1, -1, 4), -1);
});

test('mediaKeyTargetIndex：无效参数返回 -1', () => {
  assert.equal(mediaKeyTargetIndex(0, 1, 0), -1);
  assert.equal(mediaKeyTargetIndex(0, 1, -3), -1);
  assert.equal(mediaKeyTargetIndex(0, 0, 4), -1);
  assert.equal(mediaKeyTargetIndex(NaN, 1, 4), 0, '当前句未知当作第一句之前');
  assert.equal(mediaKeyTargetIndex('1', '1', '4'), 2, '数字字符串可用');
});

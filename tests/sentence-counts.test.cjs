// 按句练习次数：sentencePracticeCounts 纯函数测试
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const { sentencePracticeCounts } = core;

test('空记录 / 非数组 → 空对象', () => {
  assert.deepEqual(sentencePracticeCounts([]), {});
  assert.deepEqual(sentencePracticeCounts(null), {});
  assert.deepEqual(sentencePracticeCounts(undefined), {});
});

test('没有 sentenceIndex 的记录（整课录音、旧记录）不计入', () => {
  const records = [
    { id: 1, lessonId: 1, attempt: 1, duration: 12 },
    { id: 2, lessonId: 1, attempt: 2, duration: 12, sentenceIndex: undefined },
    { id: 3, lessonId: 1, attempt: 3, duration: 12, sentenceIndex: null }
  ];
  assert.deepEqual(sentencePracticeCounts(records), {});
});

test('按句累计：同一句多次 + 多句混合', () => {
  const records = [
    { sentenceIndex: 0 }, { sentenceIndex: 1 }, { sentenceIndex: 0 },
    { sentenceIndex: 2 }, { sentenceIndex: 0 }, { sentenceIndex: 1 }
  ];
  assert.deepEqual(sentencePracticeCounts(records), { 0: 3, 1: 2, 2: 1 });
});

test('非法 sentenceIndex（负数 / 小数 / 字符串）不计入', () => {
  const records = [
    { sentenceIndex: -1 }, { sentenceIndex: 1.5 }, { sentenceIndex: '2' },
    { sentenceIndex: NaN }, { sentenceIndex: Infinity }, { sentenceIndex: 0 }, null
  ];
  assert.deepEqual(sentencePracticeCounts(records), { 0: 1 });
});

test('空记录不影响有效记录', () => {
  const records = [{}, { sentenceIndex: 3 }, { sentenceIndex: 3 }];
  assert.deepEqual(sentencePracticeCounts(records), { 3: 2 });
});

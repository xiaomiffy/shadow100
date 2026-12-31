// 多次录音保留（按句分组）：recordingGroups 纯函数测试
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const { recordingGroups } = core;

const entries = [
  { time: 0, text: 'First line' },
  { time: 1, text: 'Second line' }
];

test('空记录 / 非法输入 → 空分组', () => {
  assert.deepEqual(recordingGroups([]), { whole: [], sentences: [], total: 0 });
  assert.deepEqual(recordingGroups(null, entries), { whole: [], sentences: [], total: 0 });
  assert.deepEqual(recordingGroups(undefined), { whole: [], sentences: [], total: 0 });
  assert.deepEqual(recordingGroups([null, 1, 'x']), { whole: [], sentences: [], total: 0 });
});

test('旧记录（无 sentenceIndex）与整课录音放进 whole，按时间倒序，不改字段', () => {
  const recs = [
    { id: 1, time: 100, attempt: 1 },
    { id: 2, time: 300, attempt: 2 },
    { id: 3, time: 200, attempt: 3, sentenceIndex: undefined },
    { id: 4, time: 250, attempt: 4, sentenceIndex: null }
  ];
  const g = recordingGroups(recs, entries);
  assert.deepEqual(g.whole.map(r => r.id), [2, 4, 3, 1]);
  assert.deepEqual(g.sentences, []);
  assert.equal(g.total, 4);
});

test('同一句多条录音保留：按句归组，句内从早到晚编号，展示按新到旧', () => {
  const recs = [
    { id: 10, time: 300, sentenceIndex: 0 },
    { id: 11, time: 100, sentenceIndex: 0 },
    { id: 12, time: 200, sentenceIndex: 0 },
    { id: 13, time: 400, sentenceIndex: 1 }
  ];
  const g = recordingGroups(recs, entries);
  assert.equal(g.sentences.length, 2);
  assert.equal(g.total, 4);
  const s0 = g.sentences[0];
  assert.equal(s0.index, 0);
  assert.equal(s0.text, 'First line');
  assert.equal(s0.count, 3);
  // 展示顺序：新 → 旧；遍数按时间从早到晚 1..3
  assert.deepEqual(s0.takes.map(t => ({ id: t.rec.id, take: t.take, latest: t.latest })), [
    { id: 10, take: 3, latest: true },
    { id: 12, take: 2, latest: false },
    { id: 11, take: 1, latest: false }
  ]);
  const s1 = g.sentences[1];
  assert.equal(s1.text, 'Second line');
  assert.deepEqual(s1.takes.map(t => ({ id: t.rec.id, take: t.take, latest: t.latest })), [
    { id: 13, take: 1, latest: true }
  ]);
});

test('整课录音与逐句录音混合：互不影响，句子按序号升序', () => {
  const recs = [
    { id: 1, time: 10 },
    { id: 2, time: 50, sentenceIndex: 1 },
    { id: 3, time: 40, sentenceIndex: 0 },
    { id: 4, time: 60, sentenceIndex: 0 },
    { id: 5, time: 20 }
  ];
  const g = recordingGroups(recs, entries);
  assert.deepEqual(g.whole.map(r => r.id), [5, 1]);
  assert.deepEqual(g.sentences.map(s => s.index), [0, 1]);
  assert.equal(g.sentences[0].takes.length, 2);
  assert.equal(g.sentences[0].takes[0].rec.id, 4);
  assert.equal(g.sentences[0].takes[0].take, 2);
  assert.equal(g.sentences[1].takes[0].rec.id, 2);
  assert.equal(g.total, 5);
});

test('非法 sentenceIndex 视为整课录音，不丢记录', () => {
  const recs = [
    { id: 1, sentenceIndex: -1 },
    { id: 2, sentenceIndex: 1.5 },
    { id: 3, sentenceIndex: '2' },
    { id: 4, sentenceIndex: NaN },
    { id: 5, sentenceIndex: 0 }
  ];
  const g = recordingGroups(recs, entries);
  assert.deepEqual(g.whole.map(r => r.id).sort(), [1, 2, 3, 4]);
  assert.deepEqual(g.sentences.map(s => s.index), [0]);
  assert.equal(g.total, 5);
});

test('同一时间戳按 id 排稳定；歌词缺省或缺少对应句时文本为空但仍保留分组', () => {
  const recs = [
    { id: 2, time: 100, sentenceIndex: 0 },
    { id: 1, time: 100, sentenceIndex: 0 },
    { id: 3, time: 200, sentenceIndex: 9 }
  ];
  const g = recordingGroups(recs, entries);
  const s0 = g.sentences.find(s => s.index === 0);
  assert.deepEqual(s0.takes.map(t => t.rec.id), [2, 1]);
  assert.equal(s0.takes[0].take, 2, '同时间 id 大的算后一遍');
  assert.equal(s0.takes[1].take, 1);
  const orphan = g.sentences.find(s => s.index === 9);
  assert.equal(orphan.text, '', '歌词里没有这一句时文本为空');
  assert.equal(orphan.count, 1);

  const noEntries = recordingGroups(recs);
  assert.equal(noEntries.sentences.find(s => s.index === 0).text, '');
  const strEntries = recordingGroups(recs, ['line zero']);
  assert.equal(strEntries.sentences.find(s => s.index === 0).text, 'line zero');
});

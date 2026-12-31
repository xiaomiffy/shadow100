const test = require('node:test');
const assert = require('node:assert/strict');
const { lessonCompletion, completionOverview, sentencePracticeCounts } = require('../js/core.js');

const LRC = [
  '[ti:Completion]',
  '[00:00.50]Hello world',
  '[00:00.50]你好世界',
  '[00:03.00]Second line',
  '[00:06.00]Third line',
  '[00:09.00]Fourth line'
].join('\n');

const lesson = { id: 1, book: 1, lesson: 2, title: 'L1', lyrics: LRC };
const at = (d, h = 10) => new Date(2026, 11, d, h).getTime();

test('lessonCompletion：整课次数与按句次数（只认带 sentenceIndex 的有效记录）', () => {
  const records = [
    { time: at(1), duration: 5 },                  // 整课录音，无 sentenceIndex
    { time: at(2), duration: 3, sentenceIndex: 0 },
    { time: at(2, 12), duration: 3, sentenceIndex: 0 },
    { time: at(3), duration: 4, sentenceIndex: 3 },
    { time: at(4), duration: 2, sentenceIndex: 9 },   // 超出句数 → 不计
    { time: at(4, 11), duration: 2, sentenceIndex: -1 }, // 负数 → 不计
    { time: at(4, 12), duration: 2, sentenceIndex: 1.5 }, // 非整数 → 不计
    { time: 'bad', duration: 2, sentenceIndex: '2' }   // 时间非法 / 字符串序号 → 不计
  ];
  const r = lessonCompletion(lesson, records, 100);
  assert.equal(r.lessonId, 1);
  assert.equal(r.count, 8, '整课次数 = 全部录音条数（含整课录音与旧记录）');
  assert.equal(r.target, 100);
  assert.equal(r.done, false);
  assert.equal(r.percent, 8);
  assert.equal(r.sentenceTotal, 4, '歌词合并成 4 句');
  assert.equal(r.hasLyrics, true);
  assert.equal(r.sentencePracticed, 2, '第 1、4 句练过');
  assert.equal(r.sentencePercent, 50);
  assert.deepEqual(r.sentences, [
    { text: 'Hello world', count: 2 },
    { text: 'Second line', count: 0 },
    { text: 'Third line', count: 0 },
    { text: 'Fourth line', count: 1 }
  ]);
  assert.equal(r.lastTime, at(4, 12));
  // 与按句练习次数同一口径
  const counts = sentencePracticeCounts(records);
  r.sentences.forEach((s, i) => assert.equal(s.count, counts[i] || 0));
});

test('lessonCompletion：达标与进度封顶（target 可自定义，默认 100）', () => {
  const recs = n => Array.from({ length: n }, (_, i) => ({ time: at(1, 8) + i, duration: 1 }));
  assert.equal(lessonCompletion(lesson, recs(4), 4).done, true);
  assert.equal(lessonCompletion(lesson, recs(4), 4).percent, 100);
  assert.equal(lessonCompletion(lesson, recs(5), 4).done, true);
  assert.equal(lessonCompletion(lesson, recs(5), 4).percent, 100, '超额不溢出');
  assert.equal(lessonCompletion(lesson, recs(2), 4).percent, 50);
  const def = lessonCompletion(lesson, recs(100));
  assert.equal(def.target, 100);
  assert.equal(def.done, true);
  assert.equal(lessonCompletion(lesson, recs(1), 0).target, 100, '非法 target 回退 100');
  assert.equal(lessonCompletion(lesson, recs(1), 'abc').target, 100);
  assert.equal(lessonCompletion(lesson, recs(1), -5).target, 100);
});

test('lessonCompletion：无歌词 / 纯文本歌词 → 不做按句统计，只算整课次数', () => {
  const recs = [{ time: at(1), duration: 2, sentenceIndex: 0 }, { time: at(2), duration: 2 }];
  const none = lessonCompletion({ id: 2, lyrics: '' }, recs, 100);
  assert.equal(none.count, 2);
  assert.equal(none.hasLyrics, false);
  assert.equal(none.sentenceTotal, 0);
  assert.equal(none.sentencePracticed, 0);
  assert.equal(none.sentencePercent, 0);
  assert.deepEqual(none.sentences, []);

  const plain = lessonCompletion({ id: 3, lyrics: 'Hello world\nSecond line' }, recs, 100);
  assert.equal(plain.hasLyrics, true);
  assert.equal(plain.sentenceTotal, 0, '纯文本歌词没有时间轴，不按句统计');
  assert.equal(plain.count, 2);

  const missing = lessonCompletion({ id: 4 }, recs, 100);
  assert.equal(missing.hasLyrics, false);
  assert.equal(missing.sentenceTotal, 0);
});

test('lessonCompletion：异常输入不报错', () => {
  const r = lessonCompletion(null, null, 100);
  assert.equal(r.count, 0);
  assert.equal(r.done, false);
  assert.equal(r.percent, 0);
  assert.equal(r.lastTime, 0);
  assert.equal(r.sentenceTotal, 0);
  const r2 = lessonCompletion(lesson, [null, 3, 'x', { time: at(5) }, { time: at(1), sentenceIndex: 0 }], 100);
  assert.equal(r2.count, 2, '只统计对象记录');
  assert.equal(r2.sentencePracticed, 1);
  assert.equal(r2.lastTime, at(5));
});

test('completionOverview：只统计传入的课程，按册/课号排序并汇总', () => {
  const lessons = [
    { id: 11, book: 2, lesson: 1, title: 'B', lyrics: LRC },
    { id: 12, book: 1, lesson: 5, title: 'A2', lyrics: LRC },
    { id: 13, book: 1, lesson: 5, title: 'A1', lyrics: '' },
    { id: 14, book: 1, lesson: 2, title: 'A0', lyrics: LRC }
  ];
  // id 12/13 同册同课号：按 id 升序；id 99 不在列表里，记录被忽略
  const records = [
    { lessonId: 11, time: at(1), sentenceIndex: 0 },
    { lessonId: 11, time: at(1), sentenceIndex: 1 },
    { lessonId: 11, time: at(1), sentenceIndex: 2 },
    { lessonId: 11, time: at(1), sentenceIndex: 3 },   // B 课 4 条、4 句全覆盖
    { lessonId: 14, time: at(2), sentenceIndex: 0 },
    { lessonId: 14, time: at(2), sentenceIndex: 0 },   // A0 课 2 条、1 句
    { lessonId: 13, time: at(3) },                     // 纯文本课 1 条
    { lessonId: 99, time: at(4), sentenceIndex: 0 }    // 不在列表
  ];
  const ov = completionOverview(lessons, records, 4);
  assert.deepEqual(ov.items.map(x => x.lesson.id), [14, 12, 13, 11]);
  assert.equal(ov.lessonTotal, 4);
  assert.equal(ov.lessonDone, 1, '只有 11 课达到 4 次');
  assert.equal(ov.items[0].done, false);
  assert.equal(ov.items[3].done, true);
  assert.equal(ov.items[3].count, 4, '不包含列表外课程的记录');
  assert.equal(ov.items[0].sentencePracticed, 1);
  assert.equal(ov.items[1].count, 0);
  assert.equal(ov.sentenceTotal, 12, '3 门有带时间轴歌词的课 × 4 句');
  assert.equal(ov.sentencePracticed, 5);
  assert.equal(ov.sentencePercent, Math.round(5 / 12 * 100));
  assert.equal(ov.sentenceLessons, 3);
});

test('completionOverview：空列表 / 无记录', () => {
  const empty = completionOverview([], [{ lessonId: 1, time: at(1) }], 100);
  assert.equal(empty.lessonTotal, 0);
  assert.equal(empty.lessonDone, 0);
  assert.equal(empty.sentenceTotal, 0);
  assert.equal(empty.sentencePercent, 0);
  assert.deepEqual(empty.items, []);

  const ov = completionOverview([lesson], [], 100);
  assert.equal(ov.items.length, 1);
  assert.equal(ov.items[0].count, 0);
  assert.equal(ov.items[0].percent, 0);
  assert.equal(ov.items[0].sentencePracticed, 0);
  assert.equal(ov.items[0].lastTime, 0);
  assert.equal(ov.lessonDone, 0);
  assert.equal(ov.sentenceLessons, 1);
  assert.equal(completionOverview(null, null, 100).lessonTotal, 0);
});

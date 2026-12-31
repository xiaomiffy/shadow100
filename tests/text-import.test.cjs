const test = require('node:test');
const assert = require('node:assert/strict');
const {
  detectTextType, lessonNumFromName, labelOfLesson, looksLikeLrc,
  stripTypeWords, normKey, buildLessonLookup, matchLessonForFile, planTextImport
} = require('../js/core.js');

test('detectTextType：中文关键词优先、.lrc 直接判定、英文需边界', () => {
  assert.equal(detectTextType('第05课-生词.txt'), 'vocab');
  assert.equal(detectTextType('Lesson05_vocab.txt'), 'vocab');
  assert.equal(detectTextType('05 lyrics.txt'), 'lyrics');
  assert.equal(detectTextType('01-课文.lrc'), 'lyrics');
  assert.equal(detectTextType('01.txt'), '');
});

test('lessonNumFromName：默认取第一个数字，rule=last 取最后一个', () => {
  assert.equal(lessonNumFromName('新概念2-第05课生词.txt'), 2);
  assert.equal(lessonNumFromName('新概念2-第05课生词.txt', 'last'), 5);
  assert.equal(lessonNumFromName('生词.txt'), null);
});

test('looksLikeLrc：至少 3 行带时间且占比 >= 30%', () => {
  assert.equal(looksLikeLrc('[00:01]a\n[00:02]b\n[00:03]c'), true);
  assert.equal(looksLikeLrc('[00:01]a\n[00:02]b'), false);
  assert.equal(looksLikeLrc('plain text'), false);
});

test('normKey / stripTypeWords', () => {
  assert.equal(normKey('Lesson 05 - 生词'), 'lesson05生词');
  assert.equal(normKey(stripTypeWords('Lesson05_vocab')).trim(), 'lesson05');
});

test('buildLessonLookup：课号取先创建的；重名标题作废', () => {
  const lessons = [
    { id: 1, lesson: 5, title: 'Lesson 5' },
    { id: 2, lesson: 5, title: 'Lesson 5' },
    { id: 3, lesson: 6, title: 'Unique Title' }
  ];
  const lk = buildLessonLookup(lessons);
  assert.equal(lk.byNum[5].id, 1);
  assert.equal(lk.byTitle.get(normKey('Lesson 5')), null);
  assert.equal(lk.byTitle.get(normKey('Unique Title')).id, 3);
});

test('matchLessonForFile：名称一致优先，否则回退课号', () => {
  const lessons = [
    { id: 1, lesson: 10, title: 'Lesson 10' },
    { id: 2, lesson: 20, title: 'Other' }
  ];
  const lk = buildLessonLookup(lessons);
  const byName = matchLessonForFile('Lesson10_vocab.txt', lk);
  assert.equal(byName.status, 'ok');
  assert.equal(byName.how, 'name');
  assert.equal(byName.lesson.id, 1);

  const byNum = matchLessonForFile('10-生词.txt', lk);
  assert.equal(byNum.status, 'ok');
  assert.equal(byNum.how, 'num');
  assert.equal(byNum.lesson.id, 1);

  assert.equal(matchLessonForFile('生词.txt', lk).status, 'nonum');
  assert.equal(matchLessonForFile('77-生词.txt', lk).status, 'nolesson');
});

test('planTextImport：正常匹配、覆盖标记、同类型后者为准、异常行状态', () => {
  const lessons = [
    { id: 1, lesson: 1, title: 'Lesson 1', vocabText: 'old vocab' },
    { id: 2, lesson: 2, title: 'Lesson 2', lyrics: '' }
  ];
  const lk = buildLessonLookup(lessons);
  const files = [
    { name: 'Lesson1_生词.txt', text: '\uFEFF  new vocab \r\nline2  \r\n' },
    { name: 'Lesson1_生词(2).txt', text: 'second file' },
    { name: '02-歌词.txt', text: 'hello lyrics' },
    { name: '03-生词.txt', text: 'x' },
    { name: 'empty_生词.txt', text: '   ' },
    { name: 'nodigit_生词.txt', text: 'whatever' },
    { name: 'unknown.txt', text: 'whatever' }
  ];
  const plan = planTextImport(files, lk, '', 'first');
  assert.equal(plan.rows[0].status, 'ok');
  assert.equal(plan.rows[0].note, '覆盖已有内容');
  assert.equal(plan.rows[1].note, '同一课同类型有多个文件，以后面的为准');
  assert.equal(plan.rows[2].status, 'ok');
  assert.equal(plan.rows[3].status, 'nolesson');
  assert.equal(plan.rows[4].status, 'empty');
  assert.equal(plan.rows[5].status, 'nonum');
  assert.equal(plan.rows[6].status, 'notype');

  assert.equal(plan.counts.vocab, 2);   // 两个生词文件都算计入次数
  assert.equal(plan.counts.lyrics, 1);
  assert.equal(plan.overwrite, 1);

  const u1 = plan.updates.find(u => u.id === 1);
  assert.equal(u1.fields.vocabText, 'second file');   // 同课同类型以后面的为准
  const u2 = plan.updates.find(u => u.id === 2);
  assert.equal(u2.fields.lyrics, 'hello lyrics');
});

test('planTextImport：默认类型、CRLF 与 BOM 归一化', () => {
  const lessons = [{ id: 1, lesson: 1, title: 'X1' }];
  const plan = planTextImport(
    [{ name: '01.txt', text: '\uFEFFα\r\nβ  ' }],
    buildLessonLookup(lessons), 'vocab', 'first'
  );
  assert.equal(plan.rows[0].type, 'vocab');
  assert.equal(plan.updates[0].fields.vocabText, 'α\nβ');
});

test('labelOfLesson', () => {
  assert.equal(labelOfLesson({ book: 1, lesson: 5, title: 'Lesson 5' }), '1-05 Lesson 5');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyZipPaths, planZipImport, hasPlayableAudio, zipBase, zipDir } = require('../js/core.js');

test('classifyZipPaths：分类、忽略系统文件、按数字顺序排序', () => {
  const r = classifyZipPaths([
    'book/第10课.mp3', 'book/第2课.MP3', 'book/第02课.lrc', 'book/生词.txt',
    '__MACOSX/book/._第2课.mp3', 'book/.DS_Store', 'book/Thumbs.db', 'book/cover.jpg', 'book/'
  ]);
  assert.deepEqual(r.audio, ['book/第2课.MP3', 'book/第10课.mp3']);
  assert.deepEqual(r.text, ['book/第02课.lrc', 'book/生词.txt']);
  assert.equal(r.ignored.length, 4);   // __MACOSX、.DS_Store、Thumbs.db、cover.jpg
});

test('zipBase / zipDir', () => {
  assert.equal(zipBase('a/b/c.mp3'), 'c.mp3');
  assert.equal(zipDir('a/b/c.mp3'), 'a/b');
  assert.equal(zipDir('c.mp3'), '');
});

test('hasPlayableAudio：必须是真的 Blob 或有 audioUri', () => {
  assert.equal(hasPlayableAudio({ audioBlob: new Blob(['x']) }), true);
  assert.equal(hasPlayableAudio({ audioBlob: {} }), false);   // 旧备份里的空对象
  assert.equal(hasPlayableAudio({ audioUri: 'content://x' }), true);
  assert.equal(hasPlayableAudio(null), false);
});

test('planZipImport：新增、同名重复跳过、已有课程补语音', () => {
  const existing = [
    { id: 1, lesson: 1, title: 'Lesson 1', audioBlob: new Blob(['a']) },   // 有语音 → 跳过
    { id: 2, lesson: 2, title: 'Lesson 2', audioBlob: {} }                 // 没语音 → 补回
  ];
  const paths = ['b/Lesson 1.mp3', 'b/Lesson 2.mp3', 'b/Lesson 3.mp3', 'b/Lesson 3 副本.mp3'];
  const plan = planZipImport(paths, [], existing, 'first');

  assert.equal(plan.audio[0].dup, true);
  assert.equal(plan.audio[0].fix, false);

  assert.equal(plan.audio[1].dup, false);
  assert.equal(plan.audio[1].fix, true);
  assert.equal(plan.audio[1].fixId, 2);

  assert.equal(plan.audio[2].dup, false);
  assert.equal(plan.audio[2].fix, false);
  assert.equal(plan.audio[2].lesson, 3);

  // 第 4 个文件标题不同（“Lesson 3 副本”），不算重复，按课号 3 新建
  assert.equal(plan.audio[3].dup, false);
  assert.equal(plan.audio[3].lesson, 3);

  assert.equal(plan.newCount, 2);
  assert.equal(plan.fixCount, 1);
  assert.equal(plan.dupCount, 1);
});

test('planZipImport：压缩包内同名语音去重', () => {
  const paths = ['x/Lesson 5.mp3', 'y/Lesson 5.mp3'];
  const plan = planZipImport(paths, [], [], 'first');
  assert.equal(plan.audio[0].dup, false);
  assert.equal(plan.audio[1].dup, true);
  assert.equal(plan.newCount, 1);
  assert.equal(plan.dupCount, 1);
});

test('planZipImport：文本能对应到本次将新建的虚拟课程', () => {
  const paths = ['Lesson 7.mp3'];
  const textFiles = [
    { name: 'Lesson 7 生词.txt', hint: '', text: '1. hello /həˈləʊ/' },
    { name: '07.lrc', hint: '', text: '[00:01.00]Hello' }
  ];
  const plan = planZipImport(paths, textFiles, [], 'first');
  assert.equal(plan.newCount, 1);
  assert.equal(plan.textPlan.counts.vocab, 1);
  assert.equal(plan.textPlan.counts.lyrics, 1);
  assert.equal(plan.textPlan.updates.length, 1);
  assert.equal(plan.textPlan.updates[0].id, 1e9);   // 虚拟课程 id
  assert.equal(plan.textPlan.rows.every(r => r.status === 'ok'), true);
});

test('planZipImport：已有课程优先于虚拟课程', () => {
  const existing = [{ id: 9, lesson: 4, title: 'Lesson 4', audioBlob: new Blob(['x']) }];
  const plan = planZipImport(['Lesson 4.mp3'], [{ name: '04-生词.txt', text: 'hi' }], existing, 'first');
  assert.equal(plan.dupCount, 1);
  assert.equal(plan.textPlan.updates[0].id, 9);
});

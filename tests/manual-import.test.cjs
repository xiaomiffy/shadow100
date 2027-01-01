const test = require('node:test');
const assert = require('node:assert/strict');
const { planAudioImport, planZipImport } = require('../js/core.js');

const audio = blob => ({ audioBlob: blob });
const none = () => ({ audioBlob: null, audioUri: null });

test('手动导入：首次新增，标题去扩展名、课号提取与递增', () => {
  const r = planAudioImport(['Lesson 01 - Hello.mp3', 'NoNumber.wav'], []);
  assert.equal(r.length, 2);
  assert.deepEqual(
    r.map(x => ({ title: x.title, lesson: x.lesson, dup: x.dup, fix: x.fix })),
    [
      { title: 'Lesson 01 - Hello', lesson: 1, dup: false, fix: false },
      { title: 'NoNumber', lesson: 2, dup: false, fix: false }
    ]
  );
});

test('手动导入：同名已有语音跳过，大小写与标点归一化', () => {
  const existing = [{ id: 7, title: 'Lesson 01 - Hello', ...audio(new Blob(['x'])) }];
  const r = planAudioImport(['lesson01hello.mp3', 'Lesson 01 - Hello.wav'], existing);
  assert.deepEqual(r.map(x => [x.dup, x.fix, x.fixId]), [[true, false, null], [true, false, null]]);
});

test('手动导入：课程在但语音缺失时补回语音，不新建课程', () => {
  const existing = [{ id: 13, title: 'Lesson 02', ...none() }];
  const r = planAudioImport(['Lesson 02.mp3'], existing);
  assert.equal(r[0].dup, false);
  assert.equal(r[0].fix, true);
  assert.equal(r[0].fixId, 13);
});

test('手动导入：同一批队列里重复音频只导一次', () => {
  const r = planAudioImport(['A.mp3', 'a.MP3', 'B.mp3', 'b.wav'], []);
  assert.deepEqual(r.map(x => x.dup), [false, true, false, true]);
});

test('手动导入：补回后同批再出现同名也判重复（dup 优先，只补回一次）', () => {
  const existing = [{ id: 5, title: 'Hello', ...none() }];
  const r = planAudioImport(['Hello.mp3', 'hello.wav'], existing);
  assert.deepEqual(r.map(x => [x.dup, x.fix]), [[false, true], [true, true]]);
});

test('手动导入：空归一化键不误判重复', () => {
  const r = planAudioImport(['♫.mp3', '♪.wav'], []);
  assert.deepEqual(r.map(x => x.dup), [false, false]);
});

test('手动导入与 ZIP 导入共用同一套去重决策', () => {
  const existing = [
    { id: 1, title: 'Lesson 01', ...audio(new Blob(['x'])) },
    { id: 2, title: 'Lesson 02', ...none() }
  ];
  const names = ['Lesson 01.mp3', 'Lesson 02.mp3', 'Lesson 03.mp3', 'lesson01.wav'];
  const manual = planAudioImport(names, existing);
  const zip = planZipImport(names, [], existing, 'auto').audio;
  assert.deepEqual(
    manual.map(x => ({ name: x.name, title: x.title, lesson: x.lesson, dup: x.dup, fix: x.fix, fixId: x.fixId })),
    zip.map(x => ({ name: x.name, title: x.title, lesson: x.lesson, dup: x.dup, fix: x.fix, fixId: x.fixId }))
  );
});

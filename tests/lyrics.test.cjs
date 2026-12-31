const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLyrics, lyricIndexAt, splitInlineBilingual } = require('../js/core.js');

test('无时间标签：按普通课文返回', () => {
  const r = parseLyrics('First line\nSecond line\n');
  assert.equal(r.synced, false);
  assert.deepEqual(r.lines, ['First line', 'Second line']);
});

test('基本 LRC：元信息、offset、一行多标签、逐词标签、小数秒', () => {
  const raw = [
    '[ti:Song]',
    '[offset:500]',
    '[00:01.50][00:10.000]Hello <00:02.00>world',
    '[00:20.25]Bye'
  ].join('\n');
  const r = parseLyrics(raw);
  assert.equal(r.synced, true);
  assert.equal(r.entries.length, 3);
  assert.equal(r.entries[0].time, 1.0);          // 1.5 - 0.5
  assert.equal(r.entries[0].text, 'Hello world'); // 逐词标签去掉、空格合并
  assert.equal(r.entries[1].time, 9.5);
  assert.equal(r.entries[2].time, 19.75);
});

test('offset：正数让歌词提前，且时间不会小于 0；负数整体延后', () => {
  assert.equal(parseLyrics('[offset:5000]\n[00:01.00]Hi').entries[0].time, 0);
  assert.equal(parseLyrics('[offset:-5000]\n[00:01.00]Hi').entries[0].time, 6);
});

test('同一时刻的一英一中合并，中文进 extra', () => {
  const r = parseLyrics('[00:05.00]Good morning\n[00:05.00]早上好');
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].text, 'Good morning');
  assert.deepEqual(r.entries[0].extra, ['早上好']);
});

test('中文在前、英文在后同一时刻：以英文为主', () => {
  const r = parseLyrics('[00:05.00]早上好\n[00:05.00]Good morning');
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].text, 'Good morning');
  assert.deepEqual(r.entries[0].extra, ['早上好']);
});

test('紧跟英文的纯中文行（12 秒内）并作翻译，超过则独立成句', () => {
  const near = parseLyrics('[00:05.00]Good morning\n[00:08.00]早上好');
  assert.equal(near.entries.length, 1);
  assert.deepEqual(near.entries[0].extra, ['早上好']);

  const far = parseLyrics('[00:05.00]Good morning\n[00:20.00]早上好');
  assert.equal(far.entries.length, 2);
});

test('行内中英混排自动拆开', () => {
  assert.deepEqual(splitInlineBilingual('Good morning 早上好'), ['Good morning', '早上好']);
  assert.deepEqual(splitInlineBilingual('a 中'), ['a 中']); // 太短不拆
  assert.deepEqual(splitInlineBilingual('plain english'), ['plain english']);

  const r = parseLyrics('[00:01.00]Good morning 早上好');
  assert.equal(r.entries[0].text, 'Good morning');
  assert.deepEqual(r.entries[0].extra, ['早上好']);
});

test('第一句之前的无时间行作为小标题，句子之后的并入上一句', () => {
  const r = parseLyrics('Title Line\n[00:01.00]One\nnote after');
  assert.deepEqual(r.head, ['Title Line']);
  assert.deepEqual(r.entries[0].extra, ['note after']);
});

test('一行多标签时 extra 互相独立', () => {
  const r = parseLyrics('[00:01.00][00:05.00]Hello\n[00:02.00]你好');
  // 00:02 的中文并到 00:01 的 Hello；00:05 的 Hello 不受影响
  assert.deepEqual(r.entries[0].extra, ['你好']);
  assert.deepEqual(r.entries[1].extra, []);
});

test('lyricIndexAt：二分查找 + 0.25s 提前量', () => {
  const entries = [{ time: 0 }, { time: 5 }, { time: 10 }];
  assert.equal(lyricIndexAt(entries, -1), -1);
  assert.equal(lyricIndexAt(entries, 0), 0);
  assert.equal(lyricIndexAt(entries, 4.7), 0);
  assert.equal(lyricIndexAt(entries, 4.8), 1);   // 4.8 + 0.25 >= 5
  assert.equal(lyricIndexAt(entries, 100), 2);
});

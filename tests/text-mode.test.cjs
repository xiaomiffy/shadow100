// 字幕模式：纯函数测试（normalizeTextMode / filterEnglishLines）
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const { normalizeTextMode, filterEnglishLines, parseLyrics } = core;

test('normalizeTextMode：合法模式原样返回，其余回退双语', () => {
  assert.equal(normalizeTextMode('bilingual'), 'bilingual');
  assert.equal(normalizeTextMode('en'), 'en');
  assert.equal(normalizeTextMode('blind'), 'blind');
  for (const bad of ['zh', 'EN', '', null, undefined, 0, {}, []]) {
    assert.equal(normalizeTextMode(bad), 'bilingual', `非法值 ${JSON.stringify(bad)} 应回退 bilingual`);
  }
});

test('filterEnglishLines：去掉纯中文行和纯符号行，保留英文与中英混排行', () => {
  const lines = ['Hello world', '你好世界', 'Second line', '——', 'Third line 第三句', '中文，标点。'];
  assert.deepEqual(filterEnglishLines(lines), ['Hello world', 'Second line', 'Third line 第三句']);
});

test('filterEnglishLines：全是中文时退回原文，不变成空白', () => {
  const lines = ['第一句', '第二句'];
  assert.deepEqual(filterEnglishLines(lines), ['第一句', '第二句']);
});

test('filterEnglishLines：空输入 / 非数组安全返回', () => {
  assert.deepEqual(filterEnglishLines([]), []);
  assert.deepEqual(filterEnglishLines(null), []);
  assert.deepEqual(filterEnglishLines(undefined), []);
  assert.deepEqual(filterEnglishLines(['', '   ']), ['', '   ']);   // 全被滤掉 → 原样退回
});

test('英文模式不改动歌词解析结果（中文译文仍挂在 extra，切回双语可恢复）', () => {
  const r = parseLyrics('[00:00.50]Hello world\n[00:00.50]你好世界\n[00:03.00]Second line');
  assert.equal(r.synced, true);
  assert.equal(r.entries.length, 2);
  assert.deepEqual(r.entries[0].extra, ['你好世界']);
  assert.deepEqual(r.entries[1].extra, []);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const { normalizeSearch, categoryMatches, lessonMatches, searchLibrary, filterLessons } = core;

const cats = [
  { id: 1, name: '新概念英语第一册', time: 10 },
  { id: 2, name: '新概念英语第二册', time: 20 },
  { id: 3, name: '口语 900 句', time: 5 }
];
const lessons = [
  { id: 11, categoryId: 1, book: 1, lesson: 1, title: 'Excuse me' },
  { id: 12, categoryId: 1, book: 1, lesson: 5, title: 'Nice to meet you' },
  { id: 21, categoryId: 2, book: 2, lesson: 3, title: 'Please send me a card' },
  { id: 31, categoryId: 3, book: 1, lesson: 12, title: 'Excuse me please' },
  { id: 41, categoryId: 99, book: 1, lesson: 7, title: '' }
];

test('normalizeSearch：去空白、转小写、全角空格当普通空格、空输入安全', () => {
  assert.equal(normalizeSearch('  Excuse  '), 'excuse');
  assert.equal(normalizeSearch('　Nice　MEET　'), 'nice meet');
  assert.equal(normalizeSearch(null), '');
  assert.equal(normalizeSearch(undefined), '');
  assert.equal(normalizeSearch(123), '123');
});

test('categoryMatches：按文件夹名模糊匹配，空关键词匹配全部', () => {
  assert.equal(categoryMatches(cats[0], '第一册'), true);
  assert.equal(categoryMatches(cats[0], '英语'), true);
  assert.equal(categoryMatches(cats[0], '第二'), false);
  assert.equal(categoryMatches(cats[2], '  '), true);
  assert.equal(categoryMatches(cats[0], '900'), false);
  assert.equal(categoryMatches(cats[2], '900'), true);
});

test('lessonMatches：按标题（忽略大小写）、册-课号、中文册课匹配', () => {
  assert.equal(lessonMatches(lessons[0], 'excuse'), true);
  assert.equal(lessonMatches(lessons[0], 'EXCUSE'), true);
  assert.equal(lessonMatches(lessons[0], 'meet'), false);
  assert.equal(lessonMatches(lessons[1], '1-05'), true);
  assert.equal(lessonMatches(lessons[1], '1-5'), true);
  assert.equal(lessonMatches(lessons[1], '第1册第5课'), true);
  assert.equal(lessonMatches(lessons[1], '第 1 册 第 5 课'), true);
  assert.equal(lessonMatches(lessons[3], '第1册第12课'), true);
  assert.equal(lessonMatches(lessons[1], ''), true);
  assert.equal(lessonMatches(null, 'x'), false);
});

test('searchLibrary：空关键词返回全部分类、不返回课程', () => {
  const r = searchLibrary(cats, lessons, '');
  assert.equal(r.query, '');
  assert.equal(r.categories.length, 3);
  assert.deepEqual(r.lessons, []);
  assert.equal(searchLibrary(cats, lessons, '   ').categories.length, 3);
});

test('searchLibrary：按标题跨文件夹搜索，结果带所属文件夹名并按分类/册/课排序', () => {
  const r = searchLibrary(cats, lessons, 'EXCUSE');
  assert.equal(r.categories.length, 0);
  assert.equal(r.lessons.length, 2);
  assert.equal(r.lessons[0].lesson.id, 11);
  assert.equal(r.lessons[0].categoryName, '新概念英语第一册');
  assert.equal(r.lessons[1].lesson.id, 31);
  assert.equal(r.lessons[1].categoryName, '口语 900 句');
});

test('searchLibrary：按文件夹名搜索只返回匹配文件夹', () => {
  const r = searchLibrary(cats, lessons, '第二册');
  assert.deepEqual(r.categories.map(c => c.id), [2]);
  assert.equal(r.lessons.length, 0);
});

test('searchLibrary：文件夹和课程同时命中；无匹配时两者都为空', () => {
  const r = searchLibrary(cats, lessons, '新概念');
  assert.equal(r.categories.length, 2);
  // 标题里没有“新概念”的课程，但文件夹名命中不自动带入下面的课程
  assert.equal(r.lessons.length, 0);

  const none = searchLibrary(cats, lessons, '不存在的关键词');
  assert.equal(none.categories.length, 0);
  assert.equal(none.lessons.length, 0);
});

test('searchLibrary：课程所属分类不存在时文件夹名为空串；非法入参不报错', () => {
  const r = searchLibrary(cats, lessons, '第1册第7课');
  assert.equal(r.lessons.length, 1);
  assert.equal(r.lessons[0].categoryName, '');
  assert.deepEqual(searchLibrary(null, null, 'x'), { query: 'x', categories: [], lessons: [] });
});

test('filterLessons：空关键词返回全部（副本），有关键词按标题/课号筛选', () => {
  const all = filterLessons(lessons, '');
  assert.equal(all.length, lessons.length);
  assert.notEqual(all, lessons);

  assert.deepEqual(filterLessons(lessons, 'meet').map(l => l.id), [12]);
  assert.deepEqual(filterLessons(lessons, '2-03').map(l => l.id), [21]);
  assert.deepEqual(filterLessons(lessons, 'zzz'), []);
  assert.deepEqual(filterLessons(null, 'a'), []);
});

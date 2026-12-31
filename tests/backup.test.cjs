const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBackup } = require('../js/core.js');

test('合法备份通过', () => {
  assert.equal(validateBackup({ version: 1, categories: [{ id: 1 }], lessons: [{ id: 2 }], records: [{ id: 3 }] }), null);
  assert.equal(validateBackup({ categories: [], lessons: [], records: [] }), null);
});

test('顶层不是对象 / 缺列表 / 列表类型错误', () => {
  assert.ok(validateBackup(null));
  assert.ok(validateBackup('text'));
  assert.ok(validateBackup([]));
  assert.ok(validateBackup({ categories: [], lessons: [] }));
  assert.ok(validateBackup({ categories: {}, lessons: [], records: [] }));
});

test('条目缺少有效 id', () => {
  assert.ok(validateBackup({ categories: [{ id: 1 }], lessons: [{ id: 'x' }], records: [] }));
  assert.ok(validateBackup({ categories: [null], lessons: [], records: [] }));
  assert.ok(validateBackup({ categories: [], lessons: [], records: [{}] }));
});

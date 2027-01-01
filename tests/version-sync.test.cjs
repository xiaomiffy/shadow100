const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseAppVersion, parseGradleVersion, checkVersionSync } = require('../scripts/check-version.cjs');

const ROOT = path.resolve(__dirname, '..');
const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
const gradleSrc = fs.readFileSync(path.join(ROOT, 'android', 'app', 'build.gradle'), 'utf8');

const APP = "const APP_VERSION = '3.32-offline.6'; // 注释\n";
const GRADLE = '        versionCode 37\n        versionName "3.32-offline.6"\n';

test('解析 app.js 与 build.gradle 的版本字段', () => {
  assert.equal(parseAppVersion(APP), '3.32-offline.6');
  assert.equal(parseAppVersion('// 没有版本'), null);
  assert.deepEqual(parseGradleVersion(GRADLE), { versionCode: 37, versionName: '3.32-offline.6' });
  assert.deepEqual(parseGradleVersion('android { }'), { versionCode: null, versionName: null });
});

test('当前仓库三处版本一致', () => {
  const r = checkVersionSync(appSrc, gradleSrc);
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.appVersion, r.versionName);
  assert.ok(Number.isInteger(r.versionCode) && r.versionCode > 0);
});

test('APP_VERSION 与 versionName 不一致时报错', () => {
  const r = checkVersionSync(APP.replace('3.32-offline.6', '3.32-offline.7'), GRADLE);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.includes('不一致')));
});

test('缺少字段或 versionCode 非法时报错', () => {
  const missing = checkVersionSync('// 空', 'android { }');
  assert.equal(missing.ok, false);
  assert.equal(missing.errors.length, 3);
  const badCode = checkVersionSync(APP, 'versionCode 0\nversionName "3.32-offline.6"\n');
  assert.equal(badCode.ok, false);
  assert.equal(badCode.errors.length, 1);
  assert.ok(badCode.errors[0].includes('正整数'));
});

test('支持 --expect / --code 指定预期发版版本', () => {
  assert.equal(checkVersionSync(APP, GRADLE, { version: '3.32-offline.6', code: 37 }).ok, true);
  const r1 = checkVersionSync(APP, GRADLE, { version: '3.32-offline.7', code: 37 });
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some(e => e.includes('APP_VERSION 期望')));
  const r2 = checkVersionSync(APP, GRADLE, { version: '3.32-offline.6', code: 38 });
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some(e => e.includes('versionCode 期望')));
});

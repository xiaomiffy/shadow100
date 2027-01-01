#!/usr/bin/env node
/**
 * 发版前版本号三处同步校验：
 *   1. js/app.js 的 APP_VERSION
 *   2. android/app/build.gradle 的 versionName
 *   3. android/app/build.gradle 的 versionCode
 *
 * 用法：
 *   npm run check:version
 *   node scripts/check-version.cjs --expect 3.32-offline.6 --code 37
 *
 * 一致时打印版本号并退出 0；不一致或参数不符时打印原因并退出 1。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function parseAppVersion(src) {
  const m = String(src).match(/^\s*const\s+APP_VERSION\s*=\s*'([^']+)'\s*;/m);
  return m ? m[1] : null;
}

function parseGradleVersion(src) {
  const code = String(src).match(/^\s*versionCode\s+(\d+)\s*$/m);
  const name = String(src).match(/^\s*versionName\s+"([^"]+)"\s*$/m);
  return {
    versionCode: code ? Number(code[1]) : null,
    versionName: name ? name[1] : null
  };
}

function checkVersionSync(appSrc, gradleSrc, expect) {
  const appVersion = parseAppVersion(appSrc);
  const gradle = parseGradleVersion(gradleSrc);
  const errors = [];
  if (!appVersion) errors.push('js/app.js 中找不到 const APP_VERSION = \'...\';');
  if (!gradle.versionName) errors.push('android/app/build.gradle 中找不到 versionName "..."');
  if (gradle.versionCode === null) errors.push('android/app/build.gradle 中找不到 versionCode <整数>');

  if (appVersion && gradle.versionName && appVersion !== gradle.versionName) {
    errors.push(`APP_VERSION (${appVersion}) 与 versionName (${gradle.versionName}) 不一致`);
  }
  if (gradle.versionCode !== null && (!Number.isInteger(gradle.versionCode) || gradle.versionCode <= 0)) {
    errors.push(`versionCode (${gradle.versionCode}) 必须是正整数`);
  }
  if (expect && expect.version) {
    if (appVersion !== expect.version) errors.push(`APP_VERSION 期望 ${expect.version}，实际 ${appVersion}`);
    if (gradle.versionName !== expect.version) errors.push(`versionName 期望 ${expect.version}，实际 ${gradle.versionName}`);
  }
  if (expect && expect.code !== undefined) {
    if (gradle.versionCode !== expect.code) errors.push(`versionCode 期望 ${expect.code}，实际 ${gradle.versionCode}`);
  }
  return {
    ok: errors.length === 0,
    errors,
    appVersion,
    versionName: gradle.versionName,
    versionCode: gradle.versionCode
  };
}

function main(argv) {
  const expect = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--expect' && argv[i + 1]) expect.version = argv[++i];
    else if (argv[i] === '--code' && argv[i + 1]) {
      const n = Number(argv[++i]);
      expect.code = Number.isInteger(n) ? n : NaN;
    } else {
      console.error('未知参数：' + argv[i]);
      return 1;
    }
  }
  const appJs = path.join(ROOT, 'js', 'app.js');
  const gradle = path.join(ROOT, 'android', 'app', 'build.gradle');
  const r = checkVersionSync(fs.readFileSync(appJs, 'utf8'), fs.readFileSync(gradle, 'utf8'), expect);
  if (!r.ok) {
    r.errors.forEach(e => console.error('版本校验失败：' + e));
    return 1;
  }
  console.log(`版本一致：${r.appVersion} / versionCode ${r.versionCode}`);
  return 0;
}

module.exports = { parseAppVersion, parseGradleVersion, checkVersionSync };

if (require.main === module) process.exit(main(process.argv.slice(2)));

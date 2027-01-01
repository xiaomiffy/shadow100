const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { dayKey, prevDayKey, computeStats } = require('../js/core.js');

// 用本地时间构造，避免时区差异
const at = (y, m, d, h = 10) => new Date(y, m - 1, d, h).getTime();

test('空记录', () => {
  const s = computeStats([], at(2026, 12, 31));
  assert.equal(s.totalDays, 0);
  assert.equal(s.streak, 0);
  assert.equal(s.best, 0);
  assert.equal(s.totalSeconds, 0);
  assert.equal(s.today.count, 0);
  assert.equal(s.today.seconds, 0);
});

test('今天练过：连续天数从今天往回数', () => {
  const records = [
    { time: at(2026, 12, 29), duration: 10 },
    { time: at(2026, 12, 30), duration: 20 },
    { time: at(2026, 12, 31, 9), duration: 30 },
    { time: at(2026, 12, 31, 20), duration: 40 }
  ];
  const s = computeStats(records, at(2026, 12, 31, 23));
  assert.equal(s.totalDays, 3);
  assert.equal(s.streak, 3);
  assert.equal(s.best, 3);
  assert.equal(s.totalSeconds, 100);
  assert.equal(s.today.count, 2);
  assert.equal(s.today.seconds, 70);
  assert.equal(s.dayMap[dayKey(at(2026, 12, 31))].count, 2);
});

test('今天还没练：从昨天往前数，不断链', () => {
  const records = [
    { time: at(2026, 12, 29), duration: 10 },
    { time: at(2026, 12, 30), duration: 20 }
  ];
  const s = computeStats(records, at(2026, 12, 31));
  assert.equal(s.streak, 2);
  assert.equal(s.today.count, 0);
});

test('昨天也没练：连续天数归零，但最长记录保留', () => {
  const records = [
    { time: at(2026, 12, 1), duration: 5 },
    { time: at(2026, 12, 2), duration: 5 },
    { time: at(2026, 12, 3), duration: 5 },
    { time: at(2026, 12, 2), duration: 5 }
  ];
  const s = computeStats(records, at(2026, 12, 31));
  assert.equal(s.totalDays, 3);
  assert.equal(s.streak, 0);
  assert.equal(s.best, 3);
});

test('中间断档：最长连续取历史最大值，duration 缺失按 0 计', () => {
  const records = [
    { time: at(2026, 11, 1) },
    { time: at(2026, 11, 2), duration: 30 },
    { time: at(2026, 11, 10), duration: 10 },
    { time: at(2026, 11, 11), duration: 10 },
    { time: at(2026, 11, 12), duration: 10 },
    { time: at(2026, 11, 13), duration: 10 }
  ];
  const s = computeStats(records, at(2026, 11, 20));
  assert.equal(s.totalDays, 6);
  assert.equal(s.best, 4);
  assert.equal(s.streak, 0);
  assert.equal(s.totalSeconds, 70);
});

test('同一天多次记录只算一天', () => {
  const records = [
    { time: at(2026, 12, 31, 8), duration: 5 },
    { time: at(2026, 12, 31, 12), duration: 5 },
    { time: at(2026, 12, 31, 22), duration: 5 }
  ];
  const s = computeStats(records, at(2026, 12, 31, 23));
  assert.equal(s.totalDays, 1);
  assert.equal(s.streak, 1);
  assert.equal(s.today.count, 3);
});

test('prevDayKey 返回前一个本地日历日零点', () => {
  const k = dayKey(at(2026, 12, 31));
  assert.equal(prevDayKey(k), dayKey(at(2026, 12, 30)));
});

test('夏令时切换日（23/25 小时）连续天数不断链', () => {
  // 用子进程设置 TZ=America/New_York 模拟夏令时切换（23/25 小时日）
  const corePath = path.resolve(__dirname, '../js/core.js');
  const code = `
    const { computeStats, dayKey } = require(${JSON.stringify(corePath)});
    const at = (y, m, d, h = 10) => new Date(y, m - 1, d, h).getTime();
    const spring = [at(2026, 3, 7), at(2026, 3, 8), at(2026, 3, 9)];
    const fall = [at(2026, 10, 31), at(2026, 11, 1), at(2026, 11, 2)];
    const out = {};
    for (const [label, recs, now, nowNext] of [
      ['spring', spring, at(2026, 3, 9, 23), at(2026, 3, 10, 10)],
      ['fall', fall, at(2026, 11, 2, 23), at(2026, 11, 3, 10)]
    ]) {
      const data = recs.map(t => ({ time: t, duration: 10 }));
      const s = computeStats(data, now);
      const s2 = computeStats(data, nowNext);
      out[label] = {
        streak: s.streak, best: s.best, streakNext: s2.streak,
        diff: dayKey(recs[2]) - dayKey(recs[1])
      };
    }
    console.log(JSON.stringify(out));
  `;
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code], {
    env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8'
  }));
  assert.equal(out.spring.diff, 23 * 3600000, '3/8→3/9 春令时切换只有 23 小时');
  assert.equal(out.fall.diff, 25 * 3600000, '11/1→11/2 秋令时切换有 25 小时');
  assert.equal(out.spring.streak, 3, '春令时切换日连续天数不应断链');
  assert.equal(out.spring.best, 3);
  assert.equal(out.spring.streakNext, 3, '今天没练时也应从昨天正确往前数');
  assert.equal(out.fall.streak, 3, '秋令时切换日连续天数不应断链');
  assert.equal(out.fall.best, 3);
  assert.equal(out.fall.streakNext, 3);
});

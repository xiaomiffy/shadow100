const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const { normalizeDailyGoal, dailyGoalProgress, dayKey } = core;

const NOW = new Date(2026, 11, 31, 15, 30, 0).getTime();
const todayAt = h => new Date(2026, 11, 31, h, 0, 0).getTime();
const yesterdayAt = h => new Date(2026, 11, 30, h, 0, 0).getTime();

const recs = [
  { time: todayAt(9), duration: 120 },
  { time: todayAt(10), duration: 90.5 },
  { time: todayAt(11), duration: 30 },       // 今天共 3 条、240.5 秒 ≈ 4 分钟
  { time: yesterdayAt(9), duration: 600 },   // 昨天的，不算
  { time: yesterdayAt(23), duration: 600 }   // 昨天深夜，也不跨到今天
];

test('normalizeDailyGoal：非法/负数/空当 0，数字字符串可用，做上限保护', () => {
  assert.deepEqual(normalizeDailyGoal({ sentences: 10, minutes: 20 }), { sentences: 10, minutes: 20 });
  assert.deepEqual(normalizeDailyGoal({ sentences: '5', minutes: ' 15 ' }), { sentences: 5, minutes: 15 });
  assert.deepEqual(normalizeDailyGoal({ sentences: -3, minutes: 0 }), { sentences: 0, minutes: 0 });
  assert.deepEqual(normalizeDailyGoal({ sentences: '', minutes: null }), { sentences: 0, minutes: 0 });
  assert.deepEqual(normalizeDailyGoal({ sentences: 2.9, minutes: NaN }), { sentences: 2, minutes: 0 });
  assert.deepEqual(normalizeDailyGoal(null), { sentences: 0, minutes: 0 });
  assert.deepEqual(normalizeDailyGoal(undefined), { sentences: 0, minutes: 0 });
  assert.deepEqual(normalizeDailyGoal({ sentences: Infinity, minutes: 99999 }), { sentences: 0, minutes: 1440 });
  assert.deepEqual(normalizeDailyGoal({ sentences: 5000, minutes: 1 }), { sentences: 1000, minutes: 1 });
});

test('未设置目标：hasGoal=false、percent=0、done=false，但仍统计今日数据', () => {
  const r = dailyGoalProgress(recs, {}, NOW);
  assert.equal(r.hasGoal, false);
  assert.equal(r.done, false);
  assert.equal(r.percent, 0);
  assert.equal(r.sentences, 3);
  assert.ok(Math.abs(r.seconds - 240.5) < 1e-9);
  assert.equal(r.minutesShown, 4);
  assert.equal(r.hasSentences, false);
  assert.equal(r.hasMinutes, false);
});

test('只设句数：按当天条数判定，不要求时长；跨天记录不计入', () => {
  const r = dailyGoalProgress(recs, { sentences: 4 }, NOW);
  assert.equal(r.hasGoal, true);
  assert.equal(r.hasSentences, true);
  assert.equal(r.hasMinutes, false);
  assert.equal(r.sentences, 3);
  assert.equal(r.sentencesDone, false);
  assert.equal(r.done, false);
  assert.equal(r.percent, 75);

  const r2 = dailyGoalProgress(recs, { sentences: 3 }, NOW);
  assert.equal(r2.sentencesDone, true);
  assert.equal(r2.done, true);
  assert.equal(r2.percent, 100);
});

test('只设时长：按当天录音秒数 / 60 判定（含小数分钟）', () => {
  const r = dailyGoalProgress(recs, { minutes: 5 }, NOW);
  assert.equal(r.minutesShown, 4);
  assert.equal(r.minutesDone, false);
  assert.equal(r.done, false);
  assert.equal(r.percent, 80);          // 240.5 / 300 ≈ 80.17% → 80

  const r2 = dailyGoalProgress(recs, { minutes: 4 }, NOW);
  assert.equal(r2.minutesDone, true);
  assert.equal(r2.done, true);
  assert.equal(r2.percent, 100);
});

test('两项都设：两项都达标才算完成，进度取两项比例的平均', () => {
  const r = dailyGoalProgress(recs, { sentences: 6, minutes: 8 }, NOW);
  // 句数 3/6 = 50%，时长 4.008/8 ≈ 50.1% → 平均 ≈ 50%
  assert.equal(r.sentencesDone, false);
  assert.equal(r.minutesDone, false);
  assert.equal(r.done, false);
  assert.equal(r.percent, 50);

  const r2 = dailyGoalProgress(recs, { sentences: 3, minutes: 5 }, NOW);
  assert.equal(r2.sentencesDone, true);
  assert.equal(r2.minutesDone, false);
  assert.equal(r2.done, false, '只达标一项不算完成');
  assert.equal(r2.percent, 90);         // (100 + 80) / 2

  const r3 = dailyGoalProgress(recs, { sentences: 2, minutes: 4 }, NOW);
  assert.equal(r3.done, true);
  assert.equal(r3.percent, 100);
});

test('超额完成：进度封顶 100，不因超出而溢出', () => {
  const r = dailyGoalProgress(recs, { sentences: 1, minutes: 1 }, NOW);
  assert.equal(r.done, true);
  assert.equal(r.percent, 100);
});

test('跨天自动重置：同一批记录换到第二天，今日计数归零、目标未完成', () => {
  const tomorrow = new Date(2026, 12, 1, 0, 0, 5).getTime();   // 次日 00:00:05
  const r = dailyGoalProgress(recs, { sentences: 1, minutes: 1 }, tomorrow);
  assert.equal(r.sentences, 0);
  assert.equal(r.seconds, 0);
  assert.equal(r.minutesShown, 0);
  assert.equal(r.sentencesDone, false);
  assert.equal(r.done, false);
  assert.equal(r.percent, 0);

  // 当天零点刚过时：前一天 23:59 的记录也不算今天
  const lateYesterday = new Date(2026, 11, 30, 23, 59, 0).getTime();
  const justAfterMidnight = new Date(2026, 11, 31, 0, 0, 30).getTime();
  const r2 = dailyGoalProgress([{ time: lateYesterday, duration: 999 }], { sentences: 1 }, justAfterMidnight);
  assert.equal(r2.sentences, 0);
  assert.equal(r2.done, false);
});

test('边界与异常输入：空记录、缺失/非法时间与时长不报错', () => {
  const goal = { sentences: 1, minutes: 1 };
  assert.equal(dailyGoalProgress([], goal, NOW).sentences, 0);
  assert.equal(dailyGoalProgress(null, goal, NOW).hasGoal, true);
  const odd = [
    { time: todayAt(9) },                 // 没有 duration → 句数照算，时长按 0
    { time: 'not-a-date', duration: 100 },// 时间非法 → 忽略
    { duration: 100 },                    // 没有 time → 忽略
    { time: todayAt(10), duration: -50 }, // 负时长不计
    null
  ];
  const r = dailyGoalProgress(odd, goal, NOW);
  assert.equal(r.sentences, 2);
  assert.equal(r.seconds, 0);
  assert.equal(r.minutesShown, 0);
  assert.equal(r.sentencesDone, true, '句数已达标');
  assert.equal(r.done, false, '时长未达标不算完成');
  // now 非法时回退当前时间，不抛错
  const r2 = dailyGoalProgress(recs, goal, NaN);
  assert.equal(r2.hasGoal, true);
  assert.equal(typeof r2.percent, 'number');
  // 与 dayKey 同口径
  assert.equal(r2.sentences, recs.filter(x => dayKey(x.time) === dayKey(Date.now())).length);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');
const {
  autoShadowStart, autoShadowNext, autoShadowRecordMs, autoShadowRange
} = core;

const entries = [
  { time: 0.5, text: 'A' },
  { time: 3.0, text: 'B' },
  { time: 6.0, text: 'C' }
];

test('autoShadowStart：默认从第 0 句开始，startIndex 越界回退到第 0 句', () => {
  assert.deepEqual(autoShadowStart(3, 0), { phase: 'play', index: 0 });
  assert.deepEqual(autoShadowStart(3, 2), { phase: 'play', index: 2 });
  assert.deepEqual(autoShadowStart(3, -1), { phase: 'play', index: 0 });
  assert.deepEqual(autoShadowStart(3, 3), { phase: 'play', index: 0 });
  assert.deepEqual(autoShadowStart(3, 1.5), { phase: 'play', index: 0 });
  assert.deepEqual(autoShadowStart(3, undefined), { phase: 'play', index: 0 });
});

test('autoShadowStart：没有歌词句 → done', () => {
  assert.deepEqual(autoShadowStart(0, 0), { phase: 'done', index: -1 });
  assert.deepEqual(autoShadowStart(NaN, 0), { phase: 'done', index: -1 });
});

test('autoShadowNext：完整走完三句：play → record → playback → 下一句，最后一句回放完 done', () => {
  let s = autoShadowStart(3, 0);
  const seen = [];
  while (s.phase !== 'done') {
    seen.push(`${s.index}:${s.phase}`);
    s = autoShadowNext(s, 3);
  }
  assert.deepEqual(seen, [
    '0:play', '0:record', '0:playback',
    '1:play', '1:record', '1:playback',
    '2:play', '2:record', '2:playback'
  ]);
  assert.deepEqual(s, { phase: 'done', index: 2 });
});

test('autoShadowNext：单句课程回放完即 done', () => {
  assert.deepEqual(autoShadowNext({ phase: 'play', index: 0 }, 1), { phase: 'record', index: 0 });
  assert.deepEqual(autoShadowNext({ phase: 'record', index: 0 }, 1), { phase: 'playback', index: 0 });
  assert.deepEqual(autoShadowNext({ phase: 'playback', index: 0 }, 1), { phase: 'done', index: 0 });
});

test('autoShadowNext：非法输入一律 done，不会卡住', () => {
  assert.deepEqual(autoShadowNext(null, 3), { phase: 'done', index: -1 });
  assert.deepEqual(autoShadowNext({ phase: 'play', index: 3 }, 3), { phase: 'done', index: -1 });
  assert.deepEqual(autoShadowNext({ phase: 'play', index: -1 }, 3), { phase: 'done', index: -1 });
  assert.deepEqual(autoShadowNext({ phase: 'play', index: 1.5 }, 3), { phase: 'done', index: -1 });
  assert.deepEqual(autoShadowNext({ phase: 'play', index: 0 }, 0), { phase: 'done', index: -1 });
  assert.deepEqual(autoShadowNext({ phase: 'other', index: 0 }, 3), { phase: 'done', index: -1 });
});

test('autoShadowRecordMs：至少 1.5 秒，按句长放大并封顶 15 秒', () => {
  assert.equal(autoShadowRecordMs(0), 1500);
  assert.equal(autoShadowRecordMs(NaN), 1500);
  assert.equal(autoShadowRecordMs(-100), 1500);
  assert.equal(autoShadowRecordMs(300), 1500);                 // 0.3*1.15+0.6 = 0.945 → 夹到 1.5s
  assert.equal(autoShadowRecordMs(1000), 1750);                // 1*1150+600
  assert.equal(autoShadowRecordMs(2500), 3475);
  assert.equal(autoShadowRecordMs(60000), 15000);              // 封顶
});

test('autoShadowRange：中间句到下一句句首，最后一句到音频结尾', () => {
  assert.deepEqual(autoShadowRange(entries, 0, 12), { start: 0.5, end: 3.0 });
  assert.deepEqual(autoShadowRange(entries, 1, 12), { start: 3.0, end: 6.0 });
  assert.deepEqual(autoShadowRange(entries, 2, 12), { start: 6.0, end: 12 });
});

test('autoShadowRange：时长未知时最后一句 end=Infinity，交给 ended 事件', () => {
  assert.deepEqual(autoShadowRange(entries, 2, NaN), { start: 6.0, end: Infinity });
  assert.deepEqual(autoShadowRange(entries, 2, undefined), { start: 6.0, end: Infinity });
  // 时长比最后一句起点还短：按未知处理
  assert.deepEqual(autoShadowRange(entries, 2, 5), { start: 6.0, end: Infinity });
});

test('autoShadowRange：两句同一时刻时至少留 0.5 秒；越界返回 null', () => {
  const same = [{ time: 1, text: 'A' }, { time: 1, text: 'B' }];
  assert.deepEqual(autoShadowRange(same, 0, 10), { start: 1, end: 1.5 });
  assert.equal(autoShadowRange(entries, -1, 12), null);
  assert.equal(autoShadowRange(entries, 3, 12), null);
  assert.equal(autoShadowRange([], 0, 12), null);
});

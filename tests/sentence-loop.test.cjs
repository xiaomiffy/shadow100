// 单句循环纯函数：sentenceAt / sentenceRange / sentenceLoopStep
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/core.js');

const { parseLyrics, sentenceAt, sentenceRange, sentenceLoopStep, nextSentenceLoop } = core;

const LRC = '[00:00.50]One\n[00:03.00]Two\n[00:06.00]Three\n[00:09.00]Four';
const entries = parseLyrics(LRC).entries;
const DUR = 12;   // 音频总时长

test('sentenceAt：按句首时间定位所在句', () => {
  assert.equal(sentenceAt(entries, 0), 0);       // 第一句前 → 归到第一句
  assert.equal(sentenceAt(entries, 0.4), 0);
  assert.equal(sentenceAt(entries, 0.5), 0);
  assert.equal(sentenceAt(entries, 2.9), 0);
  assert.equal(sentenceAt(entries, 3.0), 1);
  assert.equal(sentenceAt(entries, 5.9), 1);
  assert.equal(sentenceAt(entries, 6.0), 2);
  assert.equal(sentenceAt(entries, 50), 3);      // 超出最后一句 → 最后一句
  assert.equal(sentenceAt([], 1), -1);
  assert.equal(sentenceAt(entries, NaN), 0);
});

test('sentenceAt：时间刚好贴在句首边界（浮点误差 50ms 内）算下一句', () => {
  assert.equal(sentenceAt(entries, 2.99), 1);
  assert.equal(sentenceAt(entries, 5.97), 2);
});

test('sentenceRange：中间句到下一句句首，最后一句到音频结尾', () => {
  assert.deepEqual(sentenceRange(entries, 0, DUR), { start: 0.5, end: 3 });
  assert.deepEqual(sentenceRange(entries, 1, DUR), { start: 3, end: 6 });
  assert.deepEqual(sentenceRange(entries, 3, DUR), { start: 9, end: 12 });
  // 时长未知 → 最后一句没有上界，靠 ended 事件收尾
  assert.deepEqual(sentenceRange(entries, 3, NaN), { start: 9, end: Infinity });
  assert.deepEqual(sentenceRange(entries, 3, undefined), { start: 9, end: Infinity });
  // 时长异常（小于句首）也保底成无上界
  assert.equal(sentenceRange(entries, 3, 2).end, Infinity);
  // 越界序号
  assert.equal(sentenceRange(entries, -1, DUR), null);
  assert.equal(sentenceRange(entries, 4, DUR), null);
});

test('句子中间：无需处理', () => {
  const step = sentenceLoopStep(entries, 1, 4.0, 3.95, DUR);
  assert.equal(step.type, 'none');
});

test('连续播放越过句尾：跳回该句句首', () => {
  const step = sentenceLoopStep(entries, 1, 6.02, 5.95, DUR);
  assert.deepEqual(step, { type: 'loop', index: 1, time: 3 });
});

test('检查延迟（如后台限流）仍在允许范围内：照常循环', () => {
  const step = sentenceLoopStep(entries, 1, 6.2, 5.2, DUR);
  assert.equal(step.type, 'loop');
  assert.equal(step.time, 3);
});

test('最后一句有时长：播到音频结尾跳回最后一句句首', () => {
  const step = sentenceLoopStep(entries, 3, 12, 11.95, DUR);
  assert.deepEqual(step, { type: 'loop', index: 3, time: 9 });
});

test('最后一句时长未知：不循环也不乱跳（等 ended 事件）', () => {
  assert.equal(sentenceLoopStep(entries, 3, 12.05, 11.95, NaN).type, 'none');
  assert.equal(sentenceLoopStep(entries, 3, 99, 98.9, NaN).type, 'none');
});

test('拖动进度条到别的句子：改为循环所在句，不拉回原句', () => {
  const step = sentenceLoopStep(entries, 1, 8.0, 4.0, DUR);
  assert.deepEqual(step, { type: 'retarget', index: 2 });
});

test('拖动到句尾后 0.75 秒内（在容差里但明显是跳过来的）：不误判为循环', () => {
  const step = sentenceLoopStep(entries, 1, 6.3, 4.0, DUR);
  assert.equal(step.type, 'none');
});

test('拖动到目标句之前：重新定位到所在句', () => {
  const step = sentenceLoopStep(entries, 2, 1.0, 1.0, DUR);
  assert.deepEqual(step, { type: 'retarget', index: 0 });
});

test('还没定位目标（index = -1）：按当前位置定位', () => {
  const step = sentenceLoopStep(entries, -1, 4.2, 4.1, DUR);
  assert.deepEqual(step, { type: 'retarget', index: 1 });
});

test('没有歌词句：不处理', () => {
  assert.equal(sentenceLoopStep([], 0, 1, 0.9, 12).type, 'none');
  assert.equal(sentenceLoopStep(null, 0, 1, 0.9, 12).type, 'none');
});

test('带入解析后的歌词：第二句循环一整圈', () => {
  // 第 2 句 [3, 6)：模拟播放 3.0 → 4.5 → 5.95 → 6.01
  let index = 1, prev = 3.0;
  const times = [4.5, 5.95, 6.01];
  let last = null;
  for (const t of times) {
    last = sentenceLoopStep(entries, index, t, prev, DUR);
    prev = t;
  }
  assert.equal(last.type, 'loop');
  assert.equal(last.time, entries[1].time);
});

// ---------- 单句循环次数（nextSentenceLoop） ----------
test('无限循环：每播完一遍都重播本句，已播次数累加', () => {
  assert.deepEqual(nextSentenceLoop(entries, 1, 0, Infinity), { type: 'replay', index: 1, time: 3, done: 1 });
  assert.deepEqual(nextSentenceLoop(entries, 1, 1, Infinity), { type: 'replay', index: 1, time: 3, done: 2 });
  assert.deepEqual(nextSentenceLoop(entries, 3, 99, Infinity), { type: 'replay', index: 3, time: 9, done: 100 });
});

test('次数非正数 / 缺失按无限处理', () => {
  assert.equal(nextSentenceLoop(entries, 0, 0, 0).type, 'replay');
  assert.equal(nextSentenceLoop(entries, 0, 0, NaN).type, 'replay');
  assert.equal(nextSentenceLoop(entries, 0, 0, undefined).type, 'replay');
});

test('设 3 次：第 1、2 遍播完重播，第 3 遍播完进入下一句并重新计数', () => {
  // 第 2 句 [3, 6)，设每句 3 次
  const r1 = nextSentenceLoop(entries, 1, 0, 3);
  assert.deepEqual(r1, { type: 'replay', index: 1, time: 3, done: 1 });
  const r2 = nextSentenceLoop(entries, 1, r1.done, 3);
  assert.deepEqual(r2, { type: 'replay', index: 1, time: 3, done: 2 });
  const r3 = nextSentenceLoop(entries, 1, r2.done, 3);
  assert.deepEqual(r3, { type: 'advance', index: 2, time: 6, done: 0 });
});

test('设 5 次 / 10 次：循环满设定次数才进入下一句', () => {
  for (const plays of [5, 10]) {
    let done = 0, result = null, replays = 0;
    for (let i = 0; i < plays; i++) {
      result = nextSentenceLoop(entries, 0, done, plays);
      if (result.type === 'replay') { replays++; done = result.done; }
    }
    assert.equal(result.type, 'advance', `设 ${plays} 次应进入下一句`);
    assert.equal(result.index, 1);
    assert.equal(result.time, 3);
    assert.equal(replays, plays - 1, `前 ${plays - 1} 遍重播，第 ${plays} 遍换句`);
  }
});

test('最后一句播满次数：结束（不换句）', () => {
  assert.deepEqual(nextSentenceLoop(entries, 3, 0, 3), { type: 'replay', index: 3, time: 9, done: 1 });
  assert.deepEqual(nextSentenceLoop(entries, 3, 1, 3), { type: 'replay', index: 3, time: 9, done: 2 });
  assert.deepEqual(nextSentenceLoop(entries, 3, 2, 3), { type: 'finish' });
});

test('次数为 1：播完一遍直接进入下一句', () => {
  assert.deepEqual(nextSentenceLoop(entries, 0, 0, 1), { type: 'advance', index: 1, time: 3, done: 0 });
  assert.deepEqual(nextSentenceLoop(entries, 3, 0, 1), { type: 'finish' });
});

test('异常输入：空歌词 / 越界序号 → 结束；已播次数异常按 0 算', () => {
  assert.equal(nextSentenceLoop([], 0, 0, 3).type, 'finish');
  assert.equal(nextSentenceLoop(entries, -1, 0, 3).type, 'finish');
  assert.equal(nextSentenceLoop(entries, 4, 0, 3).type, 'finish');
  assert.deepEqual(nextSentenceLoop(entries, 0, NaN, 3), { type: 'replay', index: 0, time: 0.5, done: 1 });
  assert.deepEqual(nextSentenceLoop(entries, 0, -5, 3), { type: 'replay', index: 0, time: 0.5, done: 1 });
});

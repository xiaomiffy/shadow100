// 本地 AI 发音评分纯函数单测：与 Python 参考实现（validate.py + acoustic.analyse）逐项对齐
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ai = require('../js/ai-score.js');
const dictRaw = require('../js/ai-dict.js');
const modelData = require('../js/ai-model-data.js');

ai.aiSetDictionary(dictRaw);

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ai-score-fixture.json'), 'utf8'));

test('模型版本锁定：夹具与内置 vocab/模型哈希一致', () => {
  assert.equal(typeof modelData.modelSha256, 'string');
  assert.equal(modelData.modelSha256.length, 64);
  assert.equal(modelData.modelSha256, fixture.modelSha256, '模型包哈希应与生成夹具时一致');
  assert.equal(modelData.vocabSha256, fixture.vocabSha256, '词表哈希应与生成夹具时一致');
  assert.equal(Object.keys(modelData.vocab).length, 392);
});

test('aiTokenize：大小写/标点/连字符/数字/撇号', () => {
  assert.deepEqual(ai.aiTokenize('Hello, WORLD!'), ['hello', 'world']);
  assert.deepEqual(ai.aiTokenize("Don't stop"), ["don't", 'stop']);
  assert.deepEqual(ai.aiTokenize('well-known / self-study'), ['well', 'known', 'self', 'study']);
  assert.deepEqual(ai.aiTokenize('It costs 1,200 dollars'), ['it', 'costs', 'one', 'thousand', 'two', 'hundred', 'dollars']);
  assert.deepEqual(ai.aiTokenize('I have 2 cats'), ['i', 'have', 'two', 'cats']);
  assert.deepEqual(ai.aiTokenize('“Curly” quotes’'), ['curly', 'quotes']);
  assert.deepEqual(ai.aiTokenize('café naïve'), ['cafe', 'naive']);
  assert.deepEqual(ai.aiTokenize(''), []);
});

test('发音词典：词典优先、弱读形式、生词按拼写规则、忽略无可用音素的词', () => {
  const hello = ai.aiWordPronunciations('hello');
  assert.deepEqual(hello[0], ['h', 'ə', 'l', 'oʊ']);
  assert.ok(hello.some(p => p.join(' ') === 'h ɛ l oʊ'), 'hello 应保留词典里的两种读音');
  const either = ai.aiWordPronunciations('either');
  assert.ok(either.length >= 2 && either.some(p => p[0] === 'i') && either.some(p => p[0] === 'aɪ'), 'either 应保留两种读音');
  const to = ai.aiWordPronunciations('to');
  assert.ok(to.some(p => p.join(' ') === 't ʊ'), 'to 应带弱读 /tʊ/');
  const and = ai.aiWordPronunciations('and');
  assert.ok(and.length === 4 && and.filter(p => p.length === 2).length === 2, 'and 应带两种弱读（/ən/、/æn/）');
  const oov = ai.aiWordPronunciations('blorptastic');
  assert.ok(oov.length >= 1 && oov[0].length >= 3, '词典没有的词应能用拼写规则给出近似音素');
  // 规则发音抽查（与参考 rule_pronunciation 对应）
  assert.deepEqual(ai.aiRulePronunciation('bike'), ['b', 'aɪ', 'k']);
  assert.deepEqual(ai.aiRulePronunciation('vote'), ['v', 'oʊ', 't']);
  assert.deepEqual(ai.aiRulePronunciation('city'), ['s', 'ɪ', 't', 'i']);
  assert.deepEqual(ai.aiRulePronunciation('very'), ['v', 'ɛ', 'r', 'i']);
  assert.equal(ai.aiRulePronunciation('123'), null);
});

test('分类器校准与展示辅助', () => {
  assert.ok(Math.abs(ai.aiAcceptance(0) - 1 / (1 + Math.exp(-4.187))) < 1e-12);
  assert.equal(ai.aiAcceptance(-Infinity), 0);
  assert.equal(ai.aiScoreBand(95), 'high');
  assert.equal(ai.aiScoreBand(80), 'mid');
  assert.equal(ai.aiScoreBand(60), 'low');
  const res = {
    words: [
      { text: 'think', score: 63, phonemes: [{ phoneme: 'θ', probability: 0.63, alternative: 's' }, { phoneme: 'ɪ', probability: 0.99, alternative: 'i' }] },
      { text: 'so', score: 99, phonemes: [{ phoneme: 's', probability: 0.99, alternative: 'ʃ' }] }
    ]
  };
  const low = ai.aiLowPhonemes(res);
  assert.equal(low.length, 1);
  assert.equal(low[0].word, 'think');
  assert.equal(low[0].phoneme, 'θ');
  assert.equal(ai.aiAlternativeText('s'), '/s/');
  assert.equal(ai.aiAlternativeText(ai.OTHER), '听不清');
  assert.equal(ai.aiAlternativeText(ai.DELETED), '没发出来 / 漏读');
});

test('音频处理：响度归一化、PCM 编码解码、混声道重采样', () => {
  const quiet = new Float32Array(1600).fill(0.005);
  const norm = ai.aiNormalizeLoudness(quiet);
  let rms = 0;
  for (const v of norm) rms += v * v;
  rms = Math.sqrt(rms / norm.length);
  assert.ok(Math.abs(rms - 0.08) < 0.002, '极低音量最多放大 16 倍（+24dB）到 0.08，实际 ' + rms);
  const quiet2 = ai.aiNormalizeLoudness(new Float32Array(1600).fill(0.01));
  let rms2 = 0; for (const v of quiet2) rms2 += v * v; rms2 = Math.sqrt(rms2 / quiet2.length);
  assert.ok(Math.abs(rms2 - 0.1) < 0.003, '音量拉不到上限时应归一化到 -20dBFS，实际 ' + rms2);
  const spike = new Float32Array(10000); spike[50] = 10; spike[60] = -10;
  const loud = ai.aiNormalizeLoudness(spike);
  assert.ok(loud[50] > 0.9 && loud[50] <= 1.0 && loud[60] < -0.9 && loud[60] >= -1.0, '超过 0.9 的峰值应软限幅到 1 以内');

  const pcm = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const b64 = ai.aiPcmToBase64(pcm);
  const back = Buffer.from(b64, 'base64');
  assert.equal(back.length, 10);
  assert.equal(back.readInt16LE(0), 0);
  assert.equal(back.readInt16LE(2), Math.round(0.5 * 32767));
  assert.equal(back.readInt16LE(4), Math.round(-0.5 * 32768));
  assert.equal(back.readInt16LE(6), 32767);
  assert.equal(back.readInt16LE(8), -32768);

  const f32 = new Float32Array([0.25, -0.75, 1.5]);
  const b = Buffer.alloc(12);
  f32.forEach((v, i) => b.writeFloatLE(v, i * 4));
  const decoded = ai.aiBase64ToFloat32(b.toString('base64'));
  assert.deepEqual(Array.from(decoded), Array.from(f32));

  const mono8 = ai.aiMixAndResample([new Float32Array([0, 1, 0, -1]), new Float32Array([0, 1, 0, -1])], 8000, 4000);
  assert.equal(mono8.length, 2);
  assert.deepEqual(Array.from(mono8), [0, 0]);
  const same = ai.aiMixAndResample([new Float32Array([0.5, -0.5])], 16000, 16000);
  assert.deepEqual(Array.from(same), [0.5, -0.5]);
});

for (const c of fixture.cases) {
  test(`与 Python 参考实现对齐：${c.id}（${c.text}）`, () => {
    const tokens = ai.aiTokenize(c.text);
    assert.deepEqual(tokens, c.tokens);

    const lp = ai.aiBase64ToFloat32(c.logProbs);
    assert.equal(lp.length, c.frames * c.vocabSize);

    const inv = ai.aiCreateInventory(modelData.vocab);
    assert.equal(inv.K, 42, '41 个音素 + OTHER');
    const res = ai.aiAnalyse(tokens, lp, c.frames, c.vocabSize, modelData.vocab, inv);
    assert.ok(res, '应能打分');
    assert.equal(res.words.length, c.expected.words.length);

    const exp = c.expected;
    assert.ok(Math.abs(res.sentenceScore - exp.sentenceScore) < 1e-3,
      `句分 ${res.sentenceScore} != ${exp.sentenceScore}`);
    assert.ok(Math.abs(res.phoneMean - exp.phoneMean) < 1e-3,
      `音素均值 ${res.phoneMean} != ${exp.phoneMean}`);

    let maxProbDiff = 0, maxGopDiff = 0;
    for (let w = 0; w < exp.words.length; w++) {
      const got = res.words[w], want = exp.words[w];
      assert.equal(got.text, want.text);
      assert.ok(got.score !== null, `词 ${want.text} 应可评分`);
      assert.ok(Math.abs(got.score - want.score) < 2e-3, `${want.text} 词分 ${got.score} != ${want.score}`);
      assert.equal(got.phonemes.length, want.phonemes.length, `${want.text} 音素数`);
      for (let i = 0; i < want.phonemes.length; i++) {
        const g = got.phonemes[i], e = want.phonemes[i];
        assert.equal(g.phoneme, e.phoneme, `${want.text} 第${i}音素`);
        assert.equal(g.alternative, e.alternative, `${want.text}/${e.phoneme} 最可能替代`);
        maxProbDiff = Math.max(maxProbDiff, Math.abs(g.probability - e.probability));
        maxGopDiff = Math.max(maxGopDiff, Math.abs(g.gop - e.gop));
        assert.ok(Math.abs(g.probability - e.probability) < 2e-4, `${e.phoneme} 概率 ${g.probability} != ${e.probability}`);
        assert.ok(Math.abs(g.gop - e.gop) < 2e-3, `${e.phoneme} GOP ${g.gop} != ${e.gop}`);
        assert.ok(g.start >= 0 && g.end > g.start, '时间区间有效');
      }
    }
    console.log(`  ${c.id}: sentence=${res.sentenceScore.toFixed(2)} (ref ${exp.sentenceScore}) ` +
      `maxProbDiff=${maxProbDiff.toExponential(2)} maxGopDiff=${maxGopDiff.toExponential(2)}`);
  });
}

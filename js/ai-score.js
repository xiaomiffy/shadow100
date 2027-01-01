// ==========================================================================
// 本地 AI 发音评分（纯函数，离线运行；浏览器和 Node 测试通用）
//
// 算法来自 MIT 许可的 A.I-Pronunciation-Coach（backend/gop.py、acoustic.py、
// phonetics.py，Cao et al., Interspeech 2024 alignment-free GOP）：
//  1) 音素识别模型（wav2vec2-espeak ONNX int8，由原生层推理）输出每 20ms 一帧的 token log 概率
//  2) 把音素识别模型的 token 概率归并成 41 个音素 + 其他（OTHER）+ 静音（blank）
//  3) 对期望音素序列做 CTC 前后向，计算每个位置的 GOP = log P(期望) - log P(所有替代/漏读)
//  4) GOP 经 sigmoid 校准为 0..1 的“接受度”，词分为最弱音素×100，句分为词分均值
//
// 不联网；模型文件由用户从本地导入（见原生插件 AiScore），本文件只做数值计算。
// ==========================================================================
(function (global) {
  'use strict';

  const NEG_INF = -Infinity;
  const FRAME_SECONDS = 0.02;
  const GOP_SLOPE = 0.383;
  const GOP_OFFSET = 4.187;
  const BLANK_TOKEN = '<pad>';
  const SPECIAL_TOKENS = ['<pad>', '<s>', '</s>', '<unk>'];
  const OTHER = '?';
  const DELETED = '';
  const WORD_MIN_WEIGHT = 1.0;
  const LOW_PHONEME_THRESHOLD = 0.8;

  // 每个词典音素可接受的模型 token（与参考实现完全一致；顺序即音素编号）
  const PHONEME_TOKENS = {
    p: ['p', 'pʰ', 'ph'],
    b: ['b'],
    t: ['t', 'tʰ', 'th', 'ɾ', 'ʔ'],
    d: ['d', 'ɾ'],
    k: ['k', 'kʰ', 'kh'],
    g: ['ɡ'],
    f: ['f'],
    v: ['v'],
    θ: ['θ'],
    ð: ['ð'],
    s: ['s'],
    z: ['z'],
    ʃ: ['ʃ'],
    ʒ: ['ʒ'],
    h: ['h'],
    tʃ: ['tʃ'],
    dʒ: ['dʒ'],
    m: ['m'],
    n: ['n', 'n̩'],
    ŋ: ['ŋ'],
    l: ['l', 'ɫ', 'l̩', 'əl'],
    r: ['ɹ', 'r', 'ɻ', 'ɑːɹ', 'ɔːɹ', 'oːɹ', 'ɛɹ', 'ɪɹ', 'ʊɹ'],
    w: ['w'],
    j: ['j'],
    i: ['iː', 'i', 'iə', 'ɪɹ'],
    ɪ: ['ɪ', 'ᵻ', 'ɪɹ'],
    ɛ: ['ɛ', 'e', 'ɛɹ'],
    æ: ['æ', 'a'],
    ɑ: ['ɑː', 'ɑ', 'ɒ', 'ɑːɹ'],
    ɔ: ['ɔː', 'ɔ', 'ɒ', 'ɑː', 'ɑ', 'ɔːɹ', 'oːɹ'],
    ʊ: ['ʊ', 'ʊɹ'],
    u: ['uː', 'u'],
    ʌ: ['ʌ', 'ɐ', 'ə'],
    ə: ['ə', 'ɐ', 'ᵻ', 'ɪ', 'ʌ', 'əl'],
    ɝ: ['ɜː', 'ɜ', 'ɚ'],
    ɚ: ['ɚ', 'ɜ', 'ɜː', 'aɪɚ'],
    eɪ: ['eɪ', 'e', 'eː'],
    aɪ: ['aɪ', 'aɪɚ', 'aɪə'],
    ɔɪ: ['ɔɪ'],
    aʊ: ['aʊ'],
    oʊ: ['oʊ', 'o', 'oː', 'əʊ', 'oːɹ']
  };
  const PHONEME_LIST = Object.keys(PHONEME_TOKENS);

  const ARPABET_TO_IPA = {
    AA: 'ɑ', AE: 'æ', AH: 'ʌ', AO: 'ɔ', AW: 'aʊ', AY: 'aɪ',
    EH: 'ɛ', ER: 'ɝ', EY: 'eɪ', IH: 'ɪ', IY: 'i', OW: 'oʊ',
    OY: 'ɔɪ', UH: 'ʊ', UW: 'u',
    B: 'b', CH: 'tʃ', D: 'd', DH: 'ð', F: 'f', G: 'g', HH: 'h',
    JH: 'dʒ', K: 'k', L: 'l', M: 'm', N: 'n', NG: 'ŋ', P: 'p',
    R: 'r', S: 's', SH: 'ʃ', T: 't', TH: 'θ', V: 'v', W: 'w',
    Y: 'j', Z: 'z', ZH: 'ʒ'
  };
  const UNSTRESSED_IPA = { AH: 'ə', ER: 'ɚ' };

  // 常见虚词的弱读形式（连读时更自然，避免把正常弱读判成低分）
  const WEAK_FORMS = {
    to: ['T UH0'], and: ['AH0 N', 'AE1 N'], have: ['HH AH0 V'],
    from: ['F R AH0 M'], you: ['Y AH0'], your: ['Y ER0'],
    at: ['AH0 T'], as: ['AH0 Z'], but: ['B AH0 T']
  };

  const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
    'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

  // ---------- 数值小工具 ----------

  function logAddExp(a, b) {
    if (a === NEG_INF) return b;
    if (b === NEG_INF) return a;
    if (a < b) { const t = a; a = b; b = t; }
    return a + Math.log1p(Math.exp(b - a));
  }

  function lseIds(arr, base, ids) {
    if (!ids || !ids.length) return NEG_INF;
    let mx = NEG_INF;
    for (let j = 0; j < ids.length; j++) {
      const v = arr[base + ids[j]];
      if (v > mx) mx = v;
    }
    if (mx === NEG_INF) return NEG_INF;
    let sum = 0;
    for (let j = 0; j < ids.length; j++) sum += Math.exp(arr[base + ids[j]] - mx);
    return mx + Math.log(sum);
  }

  function round3(v) { return Math.round(v * 1000) / 1000; }
  function arrEq(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // ---------- 文本 → 词 ----------

  function numberToWords(n) {
    if (n < 20) return [ONES[n]];
    if (n < 100) {
      const tens = Math.floor(n / 10), ones = n % 10;
      return [TENS[tens]].concat(ones ? [ONES[ones]] : []);
    }
    if (n < 1000) {
      const h = Math.floor(n / 100), rest = n % 100;
      return [ONES[h], 'hundred'].concat(rest ? numberToWords(rest) : []);
    }
    if (n < 1000000) {
      const th = Math.floor(n / 1000), rest = n % 1000;
      return numberToWords(th).concat(['thousand'], rest ? numberToWords(rest) : []);
    }
    return String(n).split('').map(d => ONES[Number(d)]);
  }

  /** 文本 → 小写英文词列表（数字读成英文，连字符/斜杠拆词），与参考实现 tokenize 一致 */
  function aiTokenize(text) {
    let s = String(text == null ? '' : text).normalize('NFKC').toLowerCase()
      .replace(/[‘’]/g, "'");
    s = s.normalize('NFKD').replace(/\p{M}/gu, '');
    s = s.replace(/(\d),(\d)/g, '$1$2').replace(/[-–—/]/g, ' ');
    const re = /[A-Za-z0-9]+(?:'[A-Za-z0-9]+)*/g;
    const out = [];
    let m;
    while ((m = re.exec(s)) !== null) {
      const w = m[0];
      if (/^\d+$/.test(w)) {
        if (w.length <= 6) out.push(...numberToWords(parseInt(w, 10)));
        else out.push(...w.split('').map(d => ONES[Number(d)]));
      } else {
        out.push(w.toLowerCase());
      }
    }
    return out;
  }

  // ---------- 发音词典 ----------

  function fromArpabet(symbols) {
    const out = [];
    for (const sym of symbols) {
      const base = sym.replace(/[012]$/, '');
      const stress = /[012]$/.test(sym) ? Number(sym.slice(-1)) : null;
      const ipa = (stress === 0 && UNSTRESSED_IPA[base]) ? UNSTRESSED_IPA[base] : ARPABET_TO_IPA[base];
      if (ipa) out.push(ipa);
    }
    return out;
  }

  // 拼写→发音规则（词典里没有的生词，与参考实现 rule_pronunciation 一致）
  const GRAPHEME_RULES = [
    ['tch', ['tʃ']], ['dge', ['dʒ']], ['igh', ['aɪ']], ['eigh', ['eɪ']], ['augh', ['ɔ']],
    ['th', ['θ']], ['sh', ['ʃ']], ['ch', ['tʃ']], ['ph', ['f']], ['wh', ['w']], ['ck', ['k']],
    ['ng', ['ŋ']], ['nk', ['ŋ', 'k']], ['qu', ['k', 'w']], ['kn', ['n']], ['wr', ['r']],
    ['ee', ['i']], ['ea', ['i']], ['oo', ['u']], ['ou', ['aʊ']], ['ow', ['aʊ']], ['ai', ['eɪ']],
    ['ay', ['eɪ']], ['oi', ['ɔɪ']], ['oy', ['ɔɪ']], ['au', ['ɔ']], ['aw', ['ɔ']], ['ie', ['i']],
    ['ei', ['eɪ']], ['oa', ['oʊ']], ['ue', ['u']], ['ew', ['u']],
    ['ar', ['ɑ', 'r']], ['er', ['ɝ']], ['ir', ['ɝ']], ['ur', ['ɝ']], ['or', ['ɔ', 'r']]
  ].sort((a, b) => b[0].length - a[0].length);   // 稳定排序：同长度保持原顺序
  const WORD_INITIAL_ONLY = { kn: 1, wr: 1 };
  const SHORT_VOWEL = { a: 'æ', e: 'ɛ', i: 'ɪ', o: 'ɑ', u: 'ʌ' };
  const LONG_VOWEL = { a: 'eɪ', e: 'i', i: 'aɪ', o: 'oʊ', u: 'u' };
  const CONSONANT = {
    b: 'b', d: 'd', f: 'f', h: 'h', j: 'dʒ', k: 'k', l: 'l', m: 'm', n: 'n',
    p: 'p', q: 'k', r: 'r', s: 's', t: 't', v: 'v', w: 'w', z: 'z'
  };
  const VOICED_ENDINGS = 'bdglmnrvw';
  const R_COLORED = { ar: 1, er: 1, ir: 1, ur: 1, or: 1 };

  function aiRulePronunciation(word) {
    const w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!w || !/[aeiouy]/.test(w)) return null;
    const out = [];
    const n = w.length;
    let i = 0;
    while (i < n) {
      const ch = w[i];
      // 结尾不发音的 e 让前面的单元音变长（bike / vote）
      if (LONG_VOWEL[ch] && i + 2 === n - 1 && w[n - 1] === 'e' && !'aeiouwy'.includes(w[i + 1])) {
        out.push(LONG_VOWEL[ch]);
        i += 1;
        continue;
      }
      let rule = null;
      for (const r of GRAPHEME_RULES) {
        const g = r[0];
        if (!w.startsWith(g, i)) continue;
        if (WORD_INITIAL_ONLY[g] && i !== 0) continue;
        // "er" 在 very 里是 /ɛr/，只有后面是辅音或词尾才读卷舌 /ɝ/
        if (R_COLORED[g] && i + 2 < n && 'aeiouy'.includes(w[i + 2])) continue;
        rule = r;
        break;
      }
      if (rule) {
        const g = rule[0];
        if (g === 'ow' && i + 2 === n) out.push('oʊ');
        else out.push(...rule[1]);
        i += g.length;
        continue;
      }
      if (ch === 'e' && i === n - 1 && out.length) { i += 1; continue; }
      if (i > 0 && ch === w[i - 1] && !'aeiou'.includes(ch)) { i += 1; continue; }
      if (SHORT_VOWEL[ch]) out.push(SHORT_VOWEL[ch]);
      else if (ch === 'c') out.push((i + 1 < n && 'eiy'.includes(w[i + 1])) ? 's' : 'k');
      else if (ch === 'g') out.push((i > 0 && i < n - 1 && 'ei'.includes(w[i + 1])) ? 'dʒ' : 'g');
      else if (ch === 'x') out.push('k', 's');
      else if (ch === 'y') out.push(i === 0 ? 'j' : (i === n - 1 ? 'i' : 'ɪ'));
      else if (ch === 's' && i === n - 1 && i > 0 && (VOICED_ENDINGS.includes(w[i - 1]) || ['ie', 'ee'].includes(w.slice(i - 2, i)))) out.push('z');
      else out.push(CONSONANT[ch] || ch);
      i += 1;
    }
    return out.length ? out : null;
  }

  let _dictMap = null;

  /** 设置原始词典文本（来自 ai-dict.js）；不调用时自动用 global.SHADOW_AI_DICT */
  function aiSetDictionary(raw) {
    _dictMap = null;
    if (raw != null) global.SHADOW_AI_DICT = raw;
  }

  function getDictMap() {
    if (_dictMap) return _dictMap;
    const raw = global.SHADOW_AI_DICT || '';
    const map = new Map();
    let start = 0;
    while (start < raw.length) {
      let end = raw.indexOf('\n', start);
      if (end < 0) end = raw.length;
      const line = raw.slice(start, end);
      const tab = line.indexOf('\t');
      if (tab > 0) map.set(line.slice(0, tab), line.slice(tab + 1));
      start = end + 1;
    }
    _dictMap = map;
    return map;
  }

  /** 词 → 候选发音（音素符号数组）；词典优先，生词用拼写规则 */
  function aiWordPronunciations(word) {
    const map = getDictMap();
    const raw = map.get(word);
    const prons = [];
    if (raw !== undefined) {
      const parts = raw.split('|').slice(0, 3);
      for (const p of parts) {
        const arr = p.split(' ').filter(Boolean);
        if (arr.length) prons.push(arr);
      }
      for (const weak of (WEAK_FORMS[word] || [])) {
        const ph = fromArpabet(weak.split(' '));
        if (ph.length && !prons.some(q => arrEq(q, ph))) prons.push(ph);
      }
      return prons;
    }
    const rule = aiRulePronunciation(word);
    if (rule) prons.push(rule);
    return prons;   // 没有任何可用发音时返回空（与参考实现跳过 spelling 回退一致）
  }

  // ---------- 音素词表映射 ----------

  function aiCreateInventory(vocab) {
    const phonemes = PHONEME_LIST.slice();
    const index = {};
    phonemes.forEach((p, i) => { index[p] = i; });
    const special = new Set(SPECIAL_TOKENS);
    const tokenSets = [];
    const covered = new Set();
    for (const p of phonemes) {
      const ids = [];
      for (const t of PHONEME_TOKENS[p]) {
        if (Object.prototype.hasOwnProperty.call(vocab, t)) { ids.push(vocab[t]); covered.add(vocab[t]); }
      }
      tokenSets.push(Int32Array.from(ids));
    }
    const other = [];
    for (const t of Object.keys(vocab)) {
      const id = vocab[t];
      if (!special.has(t) && !covered.has(id)) other.push(id);
    }
    tokenSets.push(Int32Array.from(other));
    return {
      phonemes, index, tokenSets,
      labels: phonemes.concat([OTHER]),
      otherIndex: phonemes.length,
      K: phonemes.length + 1,
      blankId: vocab[BLANK_TOKEN]
    };
  }

  /** 把模型逐帧 token log 概率（T×V）归并成 42 个标签（41 音素 + OTHER）的 log 分数 */
  function aiEmissions(logProbs, T, V, inv) {
    const K = inv.K;
    const scores = new Float64Array(T * K);
    const blank = new Float64Array(T);
    for (let t = 0; t < T; t++) {
      const base = t * V;
      for (let k = 0; k < K; k++) scores[t * K + k] = lseIds(logProbs, base, inv.tokenSets[k]);
      blank[t] = logProbs[base + inv.blankId];
    }
    return { scores, blank };
  }

  function aiAcceptance(gop) {
    if (!Number.isFinite(gop)) return 0;
    return 1.0 / (1.0 + Math.exp(-(GOP_SLOPE * gop + GOP_OFFSET)));
  }

  // ---------- CTC 前后向 ----------

  function emitAt(t, s, labels, scores, blank, K) {
    return (s & 1) ? scores[t * K + labels[(s - 1) >> 1]] : blank[t];
  }

  function aiForwardBackward(labels, scores, blank, T, K) {
    const n = labels.length;
    const S = 2 * n + 1;
    const skip = new Uint8Array(S);
    for (let i = 1; i < n; i++) skip[2 * i + 1] = labels[i] !== labels[i - 1] ? 1 : 0;
    const alpha = new Float64Array(T * S).fill(NEG_INF);
    alpha[0] = emitAt(0, 0, labels, scores, blank, K);
    if (n) alpha[1] = emitAt(0, 1, labels, scores, blank, K);
    for (let t = 1; t < T; t++) {
      const row = t * S, prev = (t - 1) * S;
      for (let s = 0; s < S; s++) {
        let best = alpha[prev + s];
        if (s >= 1) best = logAddExp(best, alpha[prev + s - 1]);
        if (skip[s] && s >= 2) best = logAddExp(best, alpha[prev + s - 2]);
        alpha[row + s] = emitAt(t, s, labels, scores, blank, K) + best;
      }
    }
    let total;
    if (n) total = logAddExp(alpha[(T - 1) * S + S - 1], alpha[(T - 1) * S + S - 2]);
    else total = alpha[(T - 1) * S];
    const beta = new Float64Array(T * S).fill(NEG_INF);
    beta[(T - 1) * S + S - 1] = emitAt(T - 1, S - 1, labels, scores, blank, K);
    if (n) beta[(T - 1) * S + S - 2] = emitAt(T - 1, S - 2, labels, scores, blank, K);
    for (let t = T - 2; t >= 0; t--) {
      const row = t * S, next = (t + 1) * S;
      for (let s = 0; s < S; s++) {
        let best = beta[next + s];
        if (s + 1 < S) best = logAddExp(best, beta[next + s + 1]);
        if (s + 2 < S && skip[s + 2]) best = logAddExp(best, beta[next + s + 2]);
        beta[row + s] = emitAt(t, s, labels, scores, blank, K) + best;
      }
    }
    return { alpha, beta, total, states: S };
  }

  function aiSequenceLogLikelihood(labels, scores, blank, T, K) {
    return aiForwardBackward(labels, scores, blank, T, K).total;
  }

  // ---------- alignment-free GOP（逐音素） ----------

  function deletionLogLikelihood(i, labels, alpha, beta, blank, T, n) {
    const S = 2 * n + 1;
    if (n === 1) {
      let sum = 0;
      for (let t = 0; t < T; t++) sum += blank[t];
      return sum;
    }
    if (i === n - 1) {
      return logAddExp(alpha[(T - 1) * S + 2 * i - 1], alpha[(T - 1) * S + 2 * i]);
    }
    const target = 2 * i + 3;   // 标签 i+1 的状态
    let total = NEG_INF;
    for (let t = 0; t < T - 1; t++) {
      let source = alpha[t * S + 2 * i];
      if (i > 0 && labels[i + 1] !== labels[i - 1]) source = logAddExp(source, alpha[t * S + 2 * i - 1]);
      total = logAddExp(total, source + beta[(t + 1) * S + target]);
    }
    if (i === 0) total = logAddExp(total, beta[target]);
    return total;
  }

  function aiScoreSequence(labels, logProbs, T, V, inv, emissions) {
    const em = emissions || aiEmissions(logProbs, T, V, inv);
    const scores = em.scores, blank = em.blank;
    const K = inv.K, n = labels.length;
    if (!n || !T) return [];
    const fb = aiForwardBackward(labels, scores, blank, T, K);
    if (!Number.isFinite(fb.total)) {
      return labels.map(c => ({
        phoneme: inv.labels[c], gop: NEG_INF, alternative: DELETED, alternativeGop: NEG_INF,
        probability: 0, start: null, end: null
      }));
    }
    const alpha = fb.alpha, beta = fb.beta, total = fb.total, S = fb.states;

    // 只对句子里出现的期望音素准备“排他替代”token 集：替代音必须含有期望音素不接受的 token
    const uniqueLabels = Array.from(new Set(labels));
    const slot = new Map();
    const excl = [];
    uniqueLabels.forEach((c, u) => {
      slot.set(c, u);
      const row = [];
      const accepted = inv.tokenSets[c];
      for (let a = 0; a < K; a++) {
        if (a === c) { row.push(null); continue; }
        const toks = inv.tokenSets[a];
        const ids = [];
        for (let j = 0; j < toks.length; j++) if (accepted.indexOf(toks[j]) < 0) ids.push(toks[j]);
        row.push(Int32Array.from(ids));
      }
      excl.push(row);
    });

    const gamma = new Float64Array(n * K).fill(NEG_INF);
    const sub = new Float64Array(n * K).fill(NEG_INF);
    const exFrame = new Float64Array(uniqueLabels.length * K);
    const LOG_HALF = Math.log(0.5);

    for (let t = 0; t < T; t++) {
      const base = t * V;
      for (let u = 0; u < uniqueLabels.length; u++) {
        const row = excl[u];
        for (let a = 0; a < K; a++) {
          const ids = row[a];
          exFrame[u * K + a] = ids ? lseIds(logProbs, base, ids) : NEG_INF;
        }
      }
      for (let i = 0; i < n; i++) {
        const exBase = slot.get(labels[i]) * K;
        const off = i * K;
        const prevBlank = t > 0 ? alpha[(t - 1) * S + 2 * i] : NEG_INF;
        const prevLabel = t > 0 && i > 0 ? alpha[(t - 1) * S + 2 * i - 1] : NEG_INF;
        const nextBlank = t < T - 1 ? beta[(t + 1) * S + 2 * i + 2] : NEG_INF;
        const nextLabel = t < T - 1 && i < n - 1 ? beta[(t + 1) * S + 2 * i + 3] : NEG_INF;
        for (let a = 0; a < K; a++) {
          let enter;
          if (t === 0) enter = i === 0 ? 0 : NEG_INF;
          else if (i === 0 || a === labels[i - 1]) enter = prevBlank;
          else enter = logAddExp(prevBlank, prevLabel);
          const g = exFrame[exBase + a] + logAddExp(enter, gamma[off + a]);
          gamma[off + a] = g;
          let leave;
          if (t === T - 1) leave = i === n - 1 ? 0 : NEG_INF;
          else if (i === n - 1 || a === labels[i + 1]) leave = nextBlank;
          else leave = logAddExp(nextBlank, nextLabel);
          sub[off + a] = logAddExp(sub[off + a], g + leave);
        }
      }
    }

    const deletion = new Float64Array(n);
    for (let i = 0; i < n; i++) deletion[i] = deletionLogLikelihood(i, labels, alpha, beta, blank, T, n);

    const out = [];
    for (let i = 0; i < n; i++) {
      const off = i * K;
      const own = labels[i];
      sub[off + own] = total;
      let mx = deletion[i];
      for (let a = 0; a < K; a++) if (sub[off + a] > mx) mx = sub[off + a];
      let sum = 0;
      for (let a = 0; a < K; a++) sum += Math.exp(sub[off + a] - mx);
      sum += Math.exp(deletion[i] - mx);
      const denom = mx + Math.log(sum);
      const gop = Math.min(0, total - denom);
      let bestAlt = -1, bestSub = NEG_INF;
      for (let a = 0; a < K; a++) {
        if (a === own) continue;
        if (sub[off + a] > bestSub) { bestSub = sub[off + a]; bestAlt = a; }
      }
      const useDeletion = deletion[i] > bestSub;
      const altLabel = useDeletion ? DELETED : inv.labels[bestAlt];
      const altScore = Math.min(0, (useDeletion ? deletion[i] : bestSub) - denom);

      let first = -1, last = -1, bestT = 0, bestOcc = NEG_INF;
      for (let t = 0; t < T; t++) {
        const occ = alpha[t * S + 2 * i + 1] + beta[t * S + 2 * i + 1] - scores[t * K + own] - total;
        if (occ > LOG_HALF) { if (first < 0) first = t; last = t; }
        if (occ > bestOcc) { bestOcc = occ; bestT = t; }
      }
      if (first < 0) { first = bestT; last = bestT; }
      out.push({
        phoneme: inv.labels[own],
        gop,
        alternative: altLabel,
        alternativeGop: altScore,
        probability: aiAcceptance(gop),
        start: round3(first * FRAME_SECONDS),
        end: round3((last + 1) * FRAME_SECONDS)
      });
    }
    return out;
  }

  // ---------- 多音词选择 + 整句打分 ----------

  function aiChoosePronunciations(options, scores, blank, T, K) {
    const choice = options.map(o => (o.length ? 0 : null));
    let labels = [];
    for (const opts of options) if (opts.length) labels.push(...opts[0]);
    let best = aiSequenceLogLikelihood(labels, scores, blank, T, K);
    if (!Number.isFinite(best)) return null;
    let start = 0;
    for (let w = 0; w < options.length; w++) {
      const opts = options[w];
      if (!opts.length) continue;
      for (let k = 1; k < opts.length; k++) {
        const curLen = opts[choice[w]].length;
        const cand = labels.slice(0, start).concat(opts[k], labels.slice(start + curLen));
        const lh = aiSequenceLogLikelihood(cand, scores, blank, T, K);
        if (lh > best) { labels = cand; choice[w] = k; best = lh; }
      }
      start += opts[choice[w]].length;
    }
    return { choice, labels };
  }

  function aiWordOptions(word, inv) {
    const prons = aiWordPronunciations(word);
    const out = [];
    for (const ph of prons) {
      if (!ph.length) continue;
      const labels = new Array(ph.length);
      let ok = true;
      for (let i = 0; i < ph.length; i++) {
        const idx = inv.index[ph[i]];
        if (idx === undefined) { ok = false; break; }
        labels[i] = idx;
      }
      if (ok) out.push(labels);
    }
    return out;
  }

  /**
   * 对一句话的期望词表和模型逐帧 log 概率打分。
   * @param words 词列表（aiTokenize 的结果）
   * @param logProbs Float32Array 长度 T*V（原生返回）
   */
  function aiAnalyse(words, logProbs, T, V, vocab, inv) {
    const inventory = inv || aiCreateInventory(vocab);
    const options = words.map(w => aiWordOptions(w, inventory));
    const em = aiEmissions(logProbs, T, V, inventory);
    const chosen = aiChoosePronunciations(options, em.scores, em.blank, T, inventory.K);
    if (!chosen) return null;
    const results = aiScoreSequence(chosen.labels, logProbs, T, V, inventory, em);
    const out = [];
    let pos = 0, wordSum = 0, wordCnt = 0, phoneSum = 0, phoneCnt = 0;
    for (let w = 0; w < options.length; w++) {
      const k = chosen.choice[w];
      if (k === null) { out.push({ text: words[w], score: null, phonemes: [] }); continue; }
      const len = options[w][k].length;
      const ph = [];
      let weakest = Infinity, mean = 0;
      for (let j = 0; j < len; j++) {
        const r = results[pos + j];
        ph.push({ phoneme: r.phoneme, probability: r.probability, gop: r.gop, alternative: r.alternative, start: r.start, end: r.end });
        if (r.probability < weakest) weakest = r.probability;
        mean += r.probability;
        phoneSum += r.probability;
        phoneCnt++;
      }
      pos += len;
      const score = len ? 100.0 * (WORD_MIN_WEIGHT * weakest + (1 - WORD_MIN_WEIGHT) * (mean / len)) : 0;
      wordSum += score;
      wordCnt++;
      out.push({ text: words[w], score, phonemes: ph });
    }
    return {
      words: out,
      sentenceScore: wordCnt ? wordSum / wordCnt : null,
      phoneMean: phoneCnt ? 100.0 * phoneSum / phoneCnt : null
    };
  }

  // ---------- 展示辅助 ----------

  function aiScoreBand(score) {
    if (!Number.isFinite(score)) return 'none';
    if (score >= 90) return 'high';
    if (score >= 75) return 'mid';
    return 'low';
  }

  /** 低分音素提示：按概率从低到高取前 limit 个（只提示“可留意”，不直接判“错”） */
  function aiLowPhonemes(result, threshold, limit) {
    const th = threshold == null ? LOW_PHONEME_THRESHOLD : threshold;
    const lim = limit == null ? 3 : limit;
    if (!result || !Array.isArray(result.words)) return [];
    const all = [];
    for (const w of result.words) {
      if (!w || !Array.isArray(w.phonemes)) continue;
      for (const p of w.phonemes) {
        if (Number.isFinite(p.probability) && p.probability < th) {
          all.push({ word: w.text, phoneme: p.phoneme, probability: p.probability, alternative: p.alternative });
        }
      }
    }
    all.sort((a, b) => a.probability - b.probability);
    return all.slice(0, lim);
  }

  function aiAlternativeText(alt) {
    if (alt === DELETED || alt == null) return '没发出来 / 漏读';
    if (alt === OTHER) return '听不清';
    return '/' + alt + '/';
  }

  // ---------- 录音处理（响度归一化、PCM 编码、base64） ----------

  /** 响度归一化（-20dBFS 目标，最多 +24dB，0.9 以上软限幅），与验证脚本 normalize_loudness 一致 */
  function aiNormalizeLoudness(samples) {
    const n = samples.length;
    const out = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / Math.max(1, n) + 1e-12);
    const gain = Math.min(16.0, 0.1 / Math.max(rms, 1e-6));
    for (let i = 0; i < n; i++) {
      let v = samples[i] * gain;
      if (Math.abs(v) > 0.9) {
        const s = v < 0 ? -1 : 1;
        const a = Math.abs(v);
        v = s * (0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1));
      }
      out[i] = v;
    }
    return out;
  }

  /** 多声道混成单声道；线性插值重采样到目标采样率（与 WebAudio 解码配合） */
  function aiMixAndResample(channels, srcRate, targetRate) {
    const chCount = channels.length;
    const len = channels[0] ? channels[0].length : 0;
    const mono = new Float32Array(len);
    for (let c = 0; c < chCount; c++) {
      const ch = channels[c];
      for (let i = 0; i < len; i++) mono[i] += ch[i];
    }
    for (let i = 0; i < len; i++) mono[i] /= chCount;
    if (!srcRate || !targetRate || srcRate === targetRate) return mono;
    const ratio = srcRate / targetRate;
    const outLen = Math.max(1, Math.round(len / ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const x = i * ratio;
      const x0 = Math.floor(x);
      const x1 = Math.min(len - 1, x0 + 1);
      const f = x - x0;
      out[i] = x0 < len ? mono[x0] * (1 - f) + mono[x1] * f : 0;
    }
    return out;
  }

  function floatToInt16(samples) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      let v = samples[i];
      if (v > 1) v = 1; else if (v < -1) v = -1;
      out[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
    }
    return out;
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(s);
  }

  function base64ToBytes(b64) {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** 归一化后的 16k 单声道 float PCM → int16 小端 base64（传给原生 AiScore.score） */
  function aiPcmToBase64(samples) {
    const i16 = floatToInt16(samples);
    const bytes = new Uint8Array(i16.length * 2);
    const dv = new DataView(bytes.buffer);
    for (let i = 0; i < i16.length; i++) dv.setInt16(i * 2, i16[i], true);
    return bytesToBase64(bytes);
  }

  /** 原生返回的小端 float32 base64 → Float32Array */
  function aiBase64ToFloat32(b64) {
    const bytes = base64ToBytes(b64);
    const n = Math.floor(bytes.length / 4);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, n * 4);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = dv.getFloat32(i * 4, true);
    return out;
  }

  const api = {
    FRAME_SECONDS, GOP_SLOPE, GOP_OFFSET, OTHER, DELETED, LOW_PHONEME_THRESHOLD,
    PHONEME_TOKENS, PHONEME_LIST, WEAK_FORMS,
    aiTokenize, numberToWords,
    aiRulePronunciation, aiWordPronunciations, aiSetDictionary,
    aiCreateInventory, aiEmissions, aiAcceptance,
    aiForwardBackward, aiSequenceLogLikelihood, aiScoreSequence,
    aiChoosePronunciations, aiWordOptions, aiAnalyse,
    aiScoreBand, aiLowPhonemes, aiAlternativeText,
    aiNormalizeLoudness, aiMixAndResample, aiPcmToBase64, aiBase64ToFloat32,
    aiFloatToInt16: floatToInt16
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ShadowAiScore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

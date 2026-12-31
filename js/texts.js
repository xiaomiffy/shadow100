// ==========================================================================
// 课程文本：生词（核心 / 拓展 / 专有名词等放在同一个文件里）+ 歌词（课文原文，可随播放同步）
//   · 练习页两个按钮「生词」「歌词」，默认全部关闭，点开才显示，一次只开一个；录音时也可以看着歌词跟读
//   · 导入：首页「导入生词/歌词」，一次选多个 TXT，按文件名自动识别类型和课号
//   · 按句练习次数：带时间标签的歌词每句右侧显示已练次数（来自带 sentenceIndex 的逐句练习记录）
// 数据存在课程对象里：vocabText（字符串）、lyrics（字符串）
// 需要在 core.js、db.js、privacy.js（escHtml）之后、app.js 之前加载。
// ==========================================================================

const TEXT_SIZE_KEY = 'shadow_text_size';
const TEXT_SIZE_MIN = 14, TEXT_SIZE_MAX = 36, TEXT_SIZE_DEFAULT = 20;   // 默认就比较大
const TEXT_MAX_FILE = 1024 * 1024;                                       // 单个文本文件上限 1MB

let activeTextTab = null;     // null = 全部关闭（每次进入课程都重置）
let curLyrics = null;         // 当前已解析的歌词
let curLyricsKey = '';        // curLyrics 对应的课程内容标识（缓存用）
let lrcActive = -1;           // 当前高亮的歌词行
let lrcLockUntil = 0;         // 用户手动滑动后，暂停自动滚动到这个时间点
let sentenceCounts = {};      // 当前课程每句已练次数（{ 句序号: 次数 }），来自带 sentenceIndex 的练习记录

// ---------- 字号 ----------
function loadTextSize() {
  try {
    const v = parseInt(localStorage.getItem(TEXT_SIZE_KEY), 10);
    if (v >= TEXT_SIZE_MIN && v <= TEXT_SIZE_MAX) return v;
  } catch (e) {}
  return TEXT_SIZE_DEFAULT;
}
let textSize = loadTextSize();

function applyTextSize() {
  const panel = document.getElementById('text-panel');
  if (panel) panel.style.setProperty('--ts', textSize + 'px');
}
function changeTextSize(delta) {
  textSize = Math.max(TEXT_SIZE_MIN, Math.min(TEXT_SIZE_MAX, textSize + delta));
  try { localStorage.setItem(TEXT_SIZE_KEY, String(textSize)); } catch (e) {}
  applyTextSize();
}

// ---------- 字幕模式：双语（默认）/ 英文 / 盲听 ----------
let textMode = (typeof normalizeTextMode === 'function')
  ? normalizeTextMode(typeof getTextMode === 'function' ? getTextMode() : null)
  : 'bilingual';

function updateTextModeUI() {
  document.querySelectorAll('#text-mode-bar [data-text-mode]').forEach(b => {
    const active = b.dataset.textMode === textMode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
}

function setTextMode(mode) {
  const next = normalizeTextMode(mode);
  if (next === textMode) return;
  textMode = next;
  if (typeof saveTextMode === 'function') saveTextMode(textMode);
  updateTextModeUI();
  renderTextPanel();     // 内容没变时内部会跳过；模式变了 key 不同，立即重建
}

// 歌词解析（parseLyrics / lyricIndexAt 等纯函数见 core.js）

function lessonText(field) {
  const l = currentLesson;
  if (!l) return '';
  const v = l[field];
  if (typeof v === 'string' && v.trim()) return v;
  if (field === 'vocabText') {            // 兼容开发中曾用过的旧字段（生词精 / 生词详细），合并显示
    const parts = [];
    if (typeof l.vocabBrief === 'string' && l.vocabBrief.trim()) parts.push('【生词精】\n' + l.vocabBrief.trim());
    if (typeof l.vocabDetail === 'string' && l.vocabDetail.trim()) parts.push('【生词详细】\n' + l.vocabDetail.trim());
    return parts.join('\n\n');
  }
  return typeof v === 'string' ? v : '';
}

// ==========================================================================
// 生词排版：
//   【核心生词】          ← 分类标题（单独一行，全角方括号）→ 醒目的小节标题，顶部出现快速跳转
//   1. word /音标/ 词性 释义   ← 顶格、以“序号.”开头 → 词条行（加粗）
//      例：英文例句 中文翻译   ← 以空格缩进 → 说明行（小一号、灰色）
//   其他行按普通文字显示，所以没按这个格式写的 TXT 也能正常看。
// ==========================================================================
const V_SEC_RE = /^【(.+?)】$/;
const V_HEAD_RE = /^\d+\s*[.、)）]\s*\S/;

function setIpaFont(value, save = true) {
  const font = value === 'longman' ? 'longman' : 'oxford';
  document.documentElement.dataset.ipa = font;
  document.querySelectorAll('[data-ipa-choice]').forEach(button => {
    const active = button.dataset.ipaChoice === font;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  if (save) {
    try { localStorage.setItem('shadow_ipa', font); } catch (_) {}
  }
}

const POS_LABELS = {
  noun: 'noun n 名词', verb: 'verb v vi vt aux 动词',
  adjective: 'adjective adj 形容词', adverb: 'adverb adv 副词',
  preposition: 'preposition prep 介词', conjunction: 'conjunction conj 连词',
  phrase: 'phrase phr 短语', pronoun: 'pronoun pron 代词',
  other: 'abbr abbreviation article art determiner det number numeral num interjection interj exclamation exclam 感叹词 数词 冠词'
};
function vocabDefinition(line) {
  // Only split explicit labels. Free-form examples and unknown formats stay intact.
  const m = /^(out of breath|[^\s:：]+(?: (?:verb|phrase|pronoun))?)(?:\s*[:：]\s*|\s+)(.+)$/i.exec(line);
  if (!m) return null;
  let label = m[1].toLowerCase().replace(/\./g, '');
  if (label === 'out of breath') label = 'phrase';
  if (label === 'phrasal') label = 'phrasal verb';
  if (label === 'modal') label = 'modal verb';
  const parts = label.split('/');
  const types = parts.map(p => {
    if (p === 'possessive pronoun') return 'pronoun';
    if (p === 'verb（过去分词）') return 'verb';
    if (/^(phrasal|modal|auxiliary) verb$/.test(p)) return 'verb';
    if (/^(noun|verb|adverb|adjective|preposition|prepositional) phrase$/.test(p)) return 'phrase';
    return Object.keys(POS_LABELS).find(key => POS_LABELS[key].split(' ').includes(p));
  });
  if (types.some(t => !t)) return null;
  const meaning = m[2].replace(/\s+(?:\[Oxford(?:, adapted)?\]|\*)$/, '');
  return '<div class="v-meaning"><span class="v-pos pos-' + types[0] + '">' +
    escHtml(label) + '</span><div class="v-def">' + escHtml(meaning) + '</div></div>';
}

function vocabHeading(line) {
  const match = /^(.*?)\s+([/\[][\s\S]*[/\]](?:\s*\([^)]*\))?)$/.exec(line);
  if (!match) return escHtml(line);
  return escHtml(match[1]) + ' <span class="v-ipa">' + escHtml(match[2]) + '</span>';
}

function renderVocabBody(raw) {
  const secs = [];
  let html = '', blank = false, entry = false, phrases = false, structured = false;
  for (const line of String(raw || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) { blank = true; continue; }
    const sec = V_SEC_RE.exec(t);
    const indent = /^\s/.test(line);
    if (sec) {
      const id = 'vsec-' + secs.length;
      secs.push({ id, name: sec[1], count: 0 });
      html += '<div class="v-sec" id="' + id + '">' + escHtml(sec[1]) + '</div>';
      entry = false;
      phrases = /^(?:Phrases in context|常用短语)$/i.test(sec[1]);
    } else if (!indent && V_HEAD_RE.test(t)) {
      if (secs.length) secs[secs.length - 1].count++;
      html += '<div class="v-head">' + vocabHeading(t) + '</div>';
      entry = true;
    } else if (indent && structured && /^(?:(?:Unmarked definitions|Definitions): Longman |Oxford: Oxford Advanced |Phrase examples: NCEStudyFree|\* Supplementary explanation\.|词汇笔记来源：NCEStudyFree)/.test(t)) {
      continue;
    } else {
      const def = entry && !phrases ? vocabDefinition(t) : null;
      if (def) {
        html += def;
        structured = true;
      } else if (indent) {
        html += '<div class="v-sub">' + escHtml(t) + '</div>';
      } else {
        html += '<div class="v-line' + (blank && html ? ' gap' : '') + '">' + escHtml(t) + '</div>';
      }
    }
    blank = false;
  }
  return { html, secs };
}

// 点顶部的分类按钮，滚动到对应小节
function jumpVocabSec(id) {
  const body = document.getElementById('text-body');
  const el = document.getElementById(id);
  if (body && el) body.scrollTo({ top: Math.max(0, el.offsetTop - 6), behavior: 'smooth' });
}

// 歌词能否跟随主音频（跟读自己的录音 / 交替播放录音阶段 / 自动跟读时不同步）
function lyricsFollowsAudio() {
  if (shadowMode !== 'original') return false;
  if (typeof isAltRecordPhase === 'function' && isAltRecordPhase()) return false;
  if (typeof isAutoShadowActive === 'function' && isAutoShadowActive()) return false;
  return true;
}

function renderLyricsBody() {
  const lyr = getLessonLyrics();
  if (!lyr) return '';
  if (!lyr.synced) {
    const lines = textMode === 'en' ? filterEnglishLines(lyr.lines) : lyr.lines;
    return lines.map(t => `<div class="lrc-plain">${escHtml(t)}</div>`).join('');
  }
  let html = '';
  if (shadowMode !== 'original') {
    html += '<div class="lrc-note">正在跟读你自己的录音，歌词不同步，仅供阅读。</div>';
  }
  const clickable = lyricsFollowsAudio();   // 跟读录音 / 交替播放录音时不可点跳
  const showExtra = textMode === 'bilingual';   // 英文模式：隐藏中文翻译
  html += lyr.head.map(t => `<div class="lrc-head">${escHtml(t)}</div>`).join('');
  html += lyr.entries.map((e, i) => {
    const n = sentenceCounts[i] || 0;
    return `<div class="lrc-line${clickable ? ' clickable' : ''}" data-i="${i}"${clickable ? ' role="button" title="跳到这一句"' : ''}>`
      + `<div class="lrc-row"><span class="lrc-text">${escHtml(e.text)}</span>`
      + `<span class="lrc-count${n ? '' : ' zero'}" title="这一句已练 ${n} 次">${n} 次</span></div>`
      + (showExtra ? e.extra.map(x => `<div class="lrc-extra">${escHtml(x)}</div>`).join('') : '')
      + '</div>';
  }).join('');
  return html;
}

// 练习记录变化后刷新每句的已练次数（原地更新数字，不重建面板、不打断滚动）
function updateSentenceCounts(records) {
  sentenceCounts = (typeof sentencePracticeCounts === 'function') ? sentencePracticeCounts(records) : {};
  const body = document.getElementById('text-body');
  if (!body) return;
  body.querySelectorAll('.lrc-line').forEach(el => {
    const n = sentenceCounts[el.dataset.i] || 0;
    const badge = el.querySelector('.lrc-count');
    if (!badge) return;
    badge.textContent = `${n} 次`;
    badge.classList.toggle('zero', n === 0);
    badge.title = `这一句已练 ${n} 次`;
  });
}

// 当前课程的已解析歌词：歌词面板没打开时也能取到（单句循环要用），按内容缓存
function getLessonLyrics() {
  if (!currentLesson) { curLyrics = null; curLyricsKey = ''; lrcActive = -1; return null; }
  const raw = lessonText('lyrics');
  const key = [currentLesson.id, raw.length, raw.slice(0, 32), raw.slice(-32)].join('|');
  if (curLyrics && curLyricsKey === key) return curLyrics;
  curLyricsKey = key;
  curLyrics = parseLyrics(raw);
  lrcActive = -1;
  return curLyrics;
}

// 点歌词某一句：跳到该句起点（暂停时只跳转并高亮，播放时继续播；录音中同样生效）
function seekToLyricLine(i) {
  if (!lyricsFollowsAudio() || !curLyrics || !curLyrics.synced) return;
  const entry = curLyrics.entries[i];
  if (!entry || !hasPlayableAudio(currentLesson)) return;
  const audio = document.getElementById('audio');
  audio.currentTime = entry.time;
  if (typeof onLyricLineSeek === 'function') onLyricLineSeek(i);   // 单句循环：循环对象跟着换到这一句
  syncLyricsHighlight(true);
}

// 播放时同步高亮 + 自动滚动（用户手动滑动后 3.5 秒内不抢滚动）
function syncLyricsHighlight(force) {
  if (activeTextTab !== 'lyrics' || !curLyrics || !curLyrics.synced || textMode === 'blind') return;
  const body = document.getElementById('text-body');
  if (!body) return;
  const audio = document.getElementById('audio');
  const autoIdx = (typeof autoShadowLyricIndex === 'function') ? autoShadowLyricIndex() : -1;
  let idx = -1;
  if (autoIdx >= 0) {
    idx = autoIdx;                       // 自动跟读：高亮固定跟随当前处理的那一句
  } else if (lyricsFollowsAudio()) {
    idx = lyricIndexAt(curLyrics.entries, audio.currentTime || 0);
    // 单句循环时高亮锁定在循环句上，不让 0.25 秒提前量跳到下一句
    if (typeof currentLoopIndex === 'function') {
      const li = currentLoopIndex();
      if (li >= 0) idx = li;
    }
  }
  if (!force && idx === lrcActive) return;

  const prev = body.querySelector('.lrc-line.active');
  if (prev) prev.classList.remove('active');
  lrcActive = idx;
  if (idx < 0) return;
  const el = body.querySelector(`.lrc-line[data-i="${idx}"]`);
  if (!el) return;
  el.classList.add('active');
  if (force || Date.now() >= lrcLockUntil) {
    body.scrollTo({
      top: Math.max(0, el.offsetTop - body.clientHeight / 2 + el.offsetHeight / 2),
      behavior: force ? 'auto' : 'smooth'
    });
  }
}

// ==========================================================================
// 练习页：三个按钮 + 面板
// ==========================================================================
function toggleTextTab(tab) {
  activeTextTab = (activeTextTab === tab) ? null : tab;     // 录音中也可以打开/切换/关闭
  renderTextPanel();
}

// 面板内容没变就不重建，免得录音开始/结束时歌词滚动位置被重置
let panelKey = '';

// 录音时不隐藏文字：打开着的「生词 / 歌词」继续显示，歌词继续随播放同步，
// 另外在录音期间显示“录音中”提示条，并给页面加上 is-recording 标记（面板略微收矮，让停止按钮留在屏幕里）
// 盲听模式下歌词面板的占位内容（不显示任何歌词文字）
const BLIND_BODY = '<div class="text-blind">'
  + '<div class="blind-icon" aria-hidden="true">🙈</div>'
  + '<div class="blind-title">盲听模式</div>'
  + '<div class="blind-desc">歌词已隐藏，先专注听声音。<br>需要对照时切回「英文」或「双语」。</div>'
  + '<button type="button" onclick="setTextMode(\'en\')">显示英文歌词</button>'
  + '</div>';

function renderTextPanel() {
  const panel = document.getElementById('text-panel');
  const hint = document.getElementById('record-hint');

  document.querySelectorAll('#text-tabs button').forEach(b => {
    const t = b.dataset.tab;
    b.classList.toggle('active', t === activeTextTab);
    b.classList.toggle('empty', !lessonText(TEXT_TABS[t].field).trim());
  });

  // 只有这一课带歌词时才需要字幕模式切换
  const modeBar = document.getElementById('text-mode-bar');
  if (modeBar) modeBar.classList.toggle('hidden', !lessonText('lyrics').trim());

  hint.classList.toggle('hidden', !isRecording);
  document.body.classList.toggle('is-recording', !!isRecording);

  if (!activeTextTab || !currentLesson) { panel.style.display = 'none'; panelKey = ''; return; }

  const def = TEXT_TABS[activeTextTab];
  const raw = lessonText(def.field);
  const altLock = (typeof isAltRecordPhase === 'function' && isAltRecordPhase()) ? 'alt-rec' : '';
  const autoLock = (typeof isAutoShadowActive === 'function' && isAutoShadowActive()) ? 'auto' : '';
  const key = [activeTextTab, currentLesson.id, raw.length, raw.slice(0, 24), shadowMode, altLock, autoLock, textMode].join('|');
  if (panelKey === key && panel.style.display === 'block') return;   // 内容没变：保持现状（含滚动位置）
  const blind = activeTextTab === 'lyrics' && textMode === 'blind';
  let body, chips = '';
  if (!raw.trim()) {
    body = `<div class="text-empty">这一课还没有导入「${def.label}」。<br>回到首页，点「📝 导入生词/歌词」导入。</div>`;
  } else if (blind) {
    body = BLIND_BODY;
  } else if (activeTextTab === 'lyrics') {
    body = renderLyricsBody();
  } else {
    const v = renderVocabBody(raw);
    body = v.html;
    if (v.secs.length >= 2) {
      chips = '<div class="v-chips">' + v.secs.map(x =>
        `<button onclick="jumpVocabSec('${x.id}')">${escHtml(x.name)}${x.count ? ` <i>${x.count}</i>` : ''}</button>`).join('') + '</div>';
    }
  }

  panel.innerHTML =
    `<div class="text-head"><span>${def.icon} ${def.label}</span>`
    + (blind ? '' : `<span class="size-ctl"><button onclick="changeTextSize(-2)" aria-label="缩小字号">A−</button>`
      + `<button onclick="changeTextSize(2)" aria-label="放大字号">A+</button></span>`)
    + '</div>'
    + chips
    + `<div class="text-body" id="text-body">${body}</div>`;
  panel.style.display = 'block';
  panelKey = key;
  applyTextSize();
  if (activeTextTab === 'lyrics' && !blind) syncLyricsHighlight(true);
}

// 点“开始录音”时：打开着的面板回到开头（歌词从第一句开始跟），
// 并把页面滚到“按钮 + 歌词 + 停止录音按钮”刚好都能看到的位置
function onRecordStartTexts() {
  if (!activeTextTab || !currentLesson) return;
  const body = document.getElementById('text-body');
  if (body) {
    body.scrollTop = 0;
    const act = body.querySelector('.lrc-line.active');
    if (act) act.classList.remove('active');
  }
  lrcActive = -1;
  document.getElementById('text-tabs').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function setupTexts() {
  let font;
  try { font = localStorage.getItem('shadow_ipa'); } catch (_) {}
  setIpaFont(font, false);
  updateTextModeUI();
  // 播放进度 → 歌词高亮
  const audio = document.getElementById('audio');
  audio.addEventListener('timeupdate', () => syncLyricsHighlight(false));
  audio.addEventListener('seeked', () => syncLyricsHighlight(true));

  // 用户手动滑动歌词时，暂停自动滚动一会儿
  const panel = document.getElementById('text-panel');
  ['touchstart', 'wheel', 'mousedown'].forEach(ev =>
    panel.addEventListener(ev, () => { lrcLockUntil = Date.now() + 3500; }, { passive: true }));

  // 点击可跳转的歌词行 → 跳到该句起点
  panel.addEventListener('click', e => {
    const line = e.target.closest('.lrc-line.clickable');
    if (line) seekToLyricLine(parseInt(line.dataset.i, 10));
  });

  setupTextImport();
}

// ==========================================================================
// 导入：生词 / 歌词（TXT、LRC）
// 识别 / 匹配 / 计划等纯逻辑见 core.js（detectTextType、planTextImport 等）
// ==========================================================================

let textImp = { files: [], lookup: { byNum: {}, byTitle: new Map() } };

// 把一段字节解码成文本：UTF-16（带 BOM）→ UTF-8 → GBK（网上下载的 lrc / Windows 记事本常见）
function decodeTextBuffer(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf).replace(/^\uFEFF/, '');
  if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf).replace(/^\uFEFF/, '');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); }
  catch (e) {
    try { return new TextDecoder('gbk').decode(buf); }
    catch (e2) { return new TextDecoder('utf-8').decode(buf); }
  }
}

async function readTextFile(file) {
  if (file.size > TEXT_MAX_FILE) throw new Error(`「${file.name}」太大（超过 1MB）`);
  return decodeTextBuffer(await file.arrayBuffer());
}

async function loadTextFolderLessons() {
  const catId = parseInt(document.getElementById('text-category').value, 10);
  textImp.lookup = buildLessonLookup(await getLessonsByCategory(catId));
}

async function openTextImport() {
  const cats = await getAllCategories();
  const sel = document.getElementById('text-category');
  const keep = sel.value;
  sel.innerHTML = '';
  cats.forEach(c => {
    const o = document.createElement('option');
    o.value = c.id; o.textContent = c.name;
    sel.appendChild(o);
  });
  if (keep && cats.some(c => String(c.id) === keep)) sel.value = keep;
  textImp.files = [];
  document.getElementById('text-files').value = '';
  await loadTextFolderLessons();
  updateTextImportView();
  showView('texts');
}

function updateTextImportView() {
  const sumEl = document.getElementById('text-summary');
  const rowsEl = document.getElementById('text-rows');
  const btn = document.getElementById('btn-text-import');
  if (!textImp.files.length) { sumEl.innerHTML = ''; rowsEl.innerHTML = ''; btn.disabled = true; return; }

  const fallback = document.getElementById('text-fallback').value;
  const plan = planTextImport(textImp.files, textImp.lookup, fallback, document.getElementById('text-numrule').value);
  textImp.plan = plan;
  const ok = plan.rows.filter(r => r.status === 'ok').length;
  const bad = plan.rows.length - ok;

  const parts = ['vocab', 'lyrics'].filter(k => plan.counts[k]).map(k => `${TEXT_TYPE_NAME[k]} ${plan.counts[k]}`);
  sumEl.innerHTML = `共选择 <b>${plan.rows.length}</b> 个文件，可导入 <b>${ok}</b> 个`
    + (parts.length ? `（${parts.join(' · ')}）` : '')
    + (bad ? `，<span class="warn">${bad} 个无法导入</span>` : '')
    + (plan.overwrite ? `，其中 ${plan.overwrite} 项会覆盖已有内容` : '');

  const MSG = { notype: '未识别类型（请在上面选择「默认类型」）', nonum: '文件名里没有课号', empty: '文件内容为空', nolesson: null };
  const MAX_ROWS = 200;
  rowsEl.innerHTML = plan.rows.slice(0, MAX_ROWS).map(r => {
    let right;
    if (r.status === 'ok') right = `<span class="to">→ ${escHtml(labelOfLesson(r.lesson))}${r.how === 'name' ? '（名称相同）' : ''}</span>` + (r.note ? `<span class="note">${escHtml(r.note)}</span>` : '');
    else right = `<span class="warn">${r.status === 'nolesson' ? `这个文件夹里没有第 ${r.num} 课` : MSG[r.status]}</span>`;
    const tag = r.type ? `<span class="ttag t-${r.type}">${TEXT_TYPE_NAME[r.type]}</span>` : `<span class="ttag t-none">？</span>`;
    return `<div class="trow ${r.status === 'ok' ? '' : 'bad'}"><div class="tname">${escHtml(r.name)}</div><div class="tinfo">${tag}${right}</div></div>`;
  }).join('') + (plan.rows.length > MAX_ROWS ? `<div class="trow more">…还有 ${plan.rows.length - MAX_ROWS} 个文件未显示（都会参与导入）</div>` : '');

  btn.disabled = plan.updates.length === 0;
}

function setupTextImport() {
  document.getElementById('text-category').onchange = async () => { await loadTextFolderLessons(); updateTextImportView(); };
  document.getElementById('text-fallback').onchange = updateTextImportView;
  document.getElementById('text-numrule').onchange = updateTextImportView;
  document.getElementById('text-files').onchange = async (e) => {
    const picked = Array.from(e.target.files || []);
    for (const f of picked) {
      try {
        const text = await readTextFile(f);
        const i = textImp.files.findIndex(x => x.name === f.name);   // 同名文件：用后选的
        const item = { name: f.name, text };
        if (i >= 0) textImp.files[i] = item; else textImp.files.push(item);
      } catch (err) {
        alert('读取失败：' + (err && err.message ? err.message : err));
      }
    }
    e.target.value = '';
    updateTextImportView();
  };
}

function clearTextFiles() {
  textImp.files = [];
  updateTextImportView();
}

async function doTextImport() {
  const plan = textImp.plan;
  if (!plan || !plan.updates.length) return;
  try {
    await saveLessonFields(plan.updates);
  } catch (e) {
    alert('导入失败：' + (e && e.message ? e.message : e));
    return;
  }
  const c = plan.counts;
  const skipped = plan.rows.filter(r => r.status !== 'ok').length;
  alert(`导入完成！\n生词 ${c.vocab} 个 · 歌词 ${c.lyrics} 个`
    + (skipped ? `\n（${skipped} 个文件无法导入，已跳过）` : ''));
  textImp.files = [];
  await loadTextFolderLessons();     // 课程对象已更新，重新读取
  updateTextImportView();
}

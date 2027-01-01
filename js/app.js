/**
 * 影子100 APP v3.3 - 主逻辑
 * 分类（文件夹）+ 生词/歌词（可导入、歌词同步）+ 录音时可边看歌词边跟读
 */

const TARGET = 100;
const DEFAULT_CATEGORY = '新概念英语';
const DEFAULT_CATEGORY_SEEDED_KEY = 'shadow_default_category_seeded';
const APP_VERSION = '3.32-offline.6'; // 每次发新版就改这一处，首页底部会自动显示

let currentCategory = null;
let currentLesson = null;
let mediaRecorder = null;
let audioChunks = [];
let isRecording = false;
let recordStartTime = 0;
let recordTimer = null;
let recordAutoStopTimer = null;  // 播放完5秒自动停止
const RECORD_COLLAPSE_LIMIT = 7; // 练习记录默认只显示最近几条，多了收起
let showAllRecords = false;      // 当前是否展开查看全部练习记录
let recordById = new Map();      // 当前课程的练习记录索引（语速分析按 id 取记录）
let lessonAudioDuration = NaN;   // 当前课程原声总时长（秒）；算最后一句原声时长用

// ========== 初始化 ==========
async function init() {
  // 只在首次安装（从未初始化过默认分类、且库里还没有分类）时建「新概念英语」；
  // 用户主动删掉后不再自动补回，否则删了重开又会出现
  let seeded = false;
  try { seeded = !!localStorage.getItem(DEFAULT_CATEGORY_SEEDED_KEY); } catch (e) {}
  const cats = await getAllCategories();
  if (!cats.length && !seeded) await ensureCategory(DEFAULT_CATEGORY);
  try { localStorage.setItem(DEFAULT_CATEGORY_SEEDED_KEY, '1'); } catch (e) {}
  await renderHome();
  setupSearch();
  setupImport();
  setupTexts();
  setupZipImport();
  const audioEl = document.getElementById('audio');
  if (audioEl) {
    audioEl.addEventListener('loadedmetadata', () => {
      // 只听原声时记录本课原声总时长，供最后一句语速对比用（换到跟读录音时不要覆盖）
      if (shadowMode === 'original' && Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        lessonAudioDuration = audioEl.duration;
      }
      applySpeed();
    });
  }
  applySpeed();
  setupSentenceLoop();
  setupABLoop();
  setupAlternate();
  setupMediaKeys();
  setupAutoShadow();
  updateLoopUI();
  updateABUI();
  updateAltUI();
  updateAutoUI();
  syncTrimSilenceUI();
  const vEl = document.getElementById('app-version');
  if (vEl) vEl.textContent = `影子100 v${APP_VERSION}`;
  const sv = document.getElementById('settings-version');
  if (sv) sv.textContent = `v${APP_VERSION}`;
}

// ========== 视图 ==========
function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById('view-' + name).classList.add('active');
  // 每次切换页面都回到顶部：避免“继承”上一个页面的滚动位置，
  // 导致要先往上翻一下才能看到录音按钮等内容。
  window.scrollTo(0, 0);
}

// ========== 播放速度（慢速 0.5/0.7，倍速 1.3/1.5/1.7/2）==========
const SPEED_KEY = 'shadow_playback_rate';
const SPEED_OPTIONS = [0.5, 0.7, 1, 1.3, 1.5, 1.7, 2];
function getSavedSpeed() {
  try {
    const v = parseFloat(localStorage.getItem(SPEED_KEY));
    return SPEED_OPTIONS.includes(v) ? v : 1;
  } catch (e) { return 1; }
}
let currentSpeed = getSavedSpeed();

// 切换音频 src 会把 playbackRate 重置成 defaultPlaybackRate，所以两个都要设
function applySpeed() {
  const audio = document.getElementById('audio');
  if (!audio) return;
  audio.defaultPlaybackRate = currentSpeed;
  audio.playbackRate = currentSpeed;
  // 变速不变调（保持声音自然）
  audio.preservesPitch = true;
  audio.webkitPreservesPitch = true;
  audio.mozPreservesPitch = true;
  document.querySelectorAll('#speed-bar button').forEach(btn => {
    btn.classList.toggle('active', parseFloat(btn.dataset.rate) === currentSpeed);
  });
}

function setSpeed(rate) {
  if (!SPEED_OPTIONS.includes(rate)) return;
  currentSpeed = rate;
  try { localStorage.setItem(SPEED_KEY, String(rate)); } catch (e) {}
  applySpeed();
}

// ========== 单句循环：把当前这一句反复播放（可设每句重复次数） ==========
// 打开后只循环当前句（歌词高亮的那一句）：播到句尾自动跳回句首。
// 次数：3 / 5 / 10 / 无限（∞）。设了次数后，本句播满次数就自动进入下一句；
//       最后一句也播满 → 停止并关闭循环。
// 点歌词里的另一句 → 循环换到那一句并重新计数；拖进度条到别处 → 跟随到所在句并重新计数。
// 只对「原声 + 带时间标签的歌词」生效；录音中暂停（录音要整段播完自动停）。
const LOOP_KEY = 'shadow_sentence_loop';
const LOOP_PLAYS_KEY = 'shadow_sentence_loop_plays';
const LOOP_PLAYS_PRESETS = [3, 5, 10];
let sentenceLoopOn = false;
try { sentenceLoopOn = localStorage.getItem(LOOP_KEY) === '1'; } catch (e) {}
let loopPlays = Infinity;  // 每句循环次数：3/5/10 或 Infinity（不限）
try {
  const saved = parseFloat(localStorage.getItem(LOOP_PLAYS_KEY));
  if (LOOP_PLAYS_PRESETS.includes(saved)) loopPlays = saved;
} catch (e) {}
let loopIndex = -1;        // 正在循环的歌词句序号
let loopDone = 0;          // 当前句已经完整播完的次数（用于次数上限与界面显示）
let loopPrevTime = 0;      // 上一次检查时的播放时间（判断是连续播放越过句尾，还是拖动）
let loopTimer = null;      // 播放中的边界检查（40ms 一次，比 timeupdate 更贴句尾）

function loopEntries() {
  if (shadowMode !== 'original') return null;
  if (typeof getLessonLyrics !== 'function') return null;
  const lyr = getLessonLyrics();
  return lyr && lyr.synced && lyr.entries && lyr.entries.length ? lyr.entries : null;
}

// 供 texts.js 用：单句循环生效时返回循环句序号，否则 -1（高亮锁定，不提前跳到下一句）
function currentLoopIndex() {
  return (sentenceLoopOn && loopEntries() && loopIndex >= 0) ? loopIndex : -1;
}

function stopLoopWatch() {
  if (loopTimer) { clearInterval(loopTimer); loopTimer = null; }
}

function updateLoopUI() {
  const btn = document.getElementById('btn-loop');
  if (!btn) return;
  const recording = !!isRecording || autoShadowOn;
  btn.classList.toggle('active', sentenceLoopOn);
  btn.setAttribute('aria-pressed', String(sentenceLoopOn));
  btn.disabled = recording;
  const entries = loopEntries();
  const finite = Number.isFinite(loopPlays) && loopPlays > 0;
  if (sentenceLoopOn && entries && loopIndex >= 0 && loopIndex < entries.length) {
    btn.textContent = finite
      ? `🔂 第${loopIndex + 1}句 ${Math.min(loopDone + 1, loopPlays)}/${loopPlays}`
      : `🔂 循环第 ${loopIndex + 1} 句`;
  } else if (sentenceLoopOn && shadowMode !== 'original') {
    btn.textContent = '🔂 单句循环（跟读时暂停）';
  } else {
    btn.textContent = '🔂 单句循环';
  }
  document.querySelectorAll('#loop-count-bar button').forEach(b => {
    const v = b.dataset.plays;
    const on = v === 'inf' ? !finite : (finite && Number(v) === loopPlays);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
    b.disabled = recording;
  });
}

// 选每句循环次数（'3' / '5' / '10' / 'inf'）；当前句重新计数
function setLoopPlays(v) {
  const n = (v === 'inf' || v === Infinity || v === 0) ? Infinity : parseInt(v, 10);
  loopPlays = (Number.isFinite(n) && n > 0) ? n : Infinity;
  try { localStorage.setItem(LOOP_PLAYS_KEY, loopPlays === Infinity ? 'inf' : String(loopPlays)); } catch (e) {}
  loopDone = 0;
  updateLoopUI();
}

// 把循环目标定到当前播放位置所在句
function syncLoopTarget() {
  const entries = loopEntries();
  loopDone = 0;
  if (!sentenceLoopOn || !entries) { loopIndex = -1; return; }
  const audio = document.getElementById('audio');
  loopIndex = sentenceAt(entries, audio ? (audio.currentTime || 0) : 0);
}

function toggleSentenceLoop() {
  if (isRecording || autoShadowOn) return;   // 录音中 / 自动跟读中由当前流程接管
  if (!sentenceLoopOn && !loopEntries()) {
    alert('单句循环需要带时间标签的歌词（LRC）。\n请先在首页点「📝 导入生词/歌词」导入这一课的歌词，并在「🎧 原声」下播放。');
    return;
  }
  sentenceLoopOn = !sentenceLoopOn;
  try { localStorage.setItem(LOOP_KEY, sentenceLoopOn ? '1' : '0'); } catch (e) {}
  const audio = document.getElementById('audio');
  loopDone = 0;
  if (sentenceLoopOn) {
    if (altOn) stopAlternate();                          // 交替播放与循环互斥
    if (abLoopOn) { abLoopOn = false; stopABWatch(); }   // 两种循环互斥
    loopIndex = -1;
    syncLoopTarget();
    if (audio && !audio.paused) startLoopWatch();
  } else {
    stopLoopWatch();
  }
  updateLoopUI();
  updateABUI();
}

// 点歌词某一句（seekToLyricLine 调用）：循环对象立即换到这一句并重新计数
function onLyricLineSeek(i) {
  if (!sentenceLoopOn) return;
  const entries = loopEntries();
  if (!entries || i < 0 || i >= entries.length) return;
  loopIndex = i;
  loopDone = 0;
  updateLoopUI();
}

function startLoopWatch() {
  stopLoopWatch();
  if (!sentenceLoopOn || isRecording) return;
  const audio = document.getElementById('audio');
  if (!audio || audio.paused) return;
  loopPrevTime = audio.currentTime || 0;
  loopTimer = setInterval(tickSentenceLoop, 40);
}

function tickSentenceLoop() {
  const entries = loopEntries();
  if (!sentenceLoopOn || isRecording || !entries) return;
  const audio = document.getElementById('audio');
  if (!audio || audio.paused || audio.ended) return;
  const t = audio.currentTime || 0;
  const step = sentenceLoopStep(entries, loopIndex, t, loopPrevTime, audio.duration);
  loopPrevTime = t;
  if (step.type === 'loop') {
    // 越过句尾：按设定次数决定 重播本句 / 进入下一句 / 播满结束
    const decision = nextSentenceLoop(entries, step.index, loopDone, loopPlays);
    if (decision.type === 'finish') { finishSentenceLoop(); return; }
    loopIndex = decision.index;
    loopDone = decision.done;
    audio.currentTime = decision.time;
    loopPrevTime = decision.time;
    updateLoopUI();
    if (typeof syncLyricsHighlight === 'function') syncLyricsHighlight(true);
  } else if (step.type === 'retarget' && step.index !== loopIndex) {
    loopIndex = step.index;
    loopDone = 0;
    updateLoopUI();
  }
}

// 关闭单句循环（不清音频进度）
function stopSentenceLoop() {
  stopLoopWatch();
  sentenceLoopOn = false;
  loopIndex = -1;
  loopDone = 0;
  try { localStorage.setItem(LOOP_KEY, '0'); } catch (e) {}
  updateLoopUI();
}

// 播满设定次数且已是最后一句：停止播放并关闭循环（按钮恢复未开启）
function finishSentenceLoop() {
  stopSentenceLoop();
  const audio = document.getElementById('audio');
  if (audio && !audio.paused) audio.pause();
}

function setupSentenceLoop() {
  const audio = document.getElementById('audio');
  if (!audio) return;
  audio.addEventListener('play', () => {
    if (!sentenceLoopOn || isRecording) return;
    if (!loopEntries()) return;
    if (loopIndex < 0) syncLoopTarget();
    startLoopWatch();
  });
  audio.addEventListener('pause', stopLoopWatch);
  // 拖动进度条 / 点歌词跳转 / 循环自己跳回句首：
  //   换到别的句 → 目标跟随并重新计数；还在同一句（含自己跳回句首）→ 保留已播次数
  audio.addEventListener('seeked', () => {
    if (!sentenceLoopOn) return;
    const entries = loopEntries();
    if (!entries) return;
    const t = audio.currentTime || 0;
    const idx = sentenceAt(entries, t);
    if (idx !== loopIndex) {
      loopIndex = idx;
      loopDone = 0;
    }
    loopPrevTime = t;
    updateLoopUI();
  });
  // 播到音频结尾（最后一句 / 时长未知）：按设定次数重播、换句或结束
  audio.addEventListener('ended', () => {
    stopLoopWatch();
    if (!sentenceLoopOn || isRecording) return;
    const entries = loopEntries();
    if (!entries || loopIndex < 0 || loopIndex >= entries.length) return;
    const decision = nextSentenceLoop(entries, loopIndex, loopDone, loopPlays);
    if (decision.type === 'finish') { finishSentenceLoop(); return; }
    loopIndex = decision.index;
    loopDone = decision.done;
    audio.currentTime = decision.time;
    loopPrevTime = decision.time;
    updateLoopUI();
    Promise.resolve(audio.play()).catch(() => {});
  });
}

// ========== A-B 区间循环：在起点 A 和终点 B 之间反复播放 ==========
// 用法：播放到目标位置时点「A 起点」和「B 终点」，再点「A-B」开始循环。
// 只对「原声」生效；与单句循环互斥（开一个会自动关掉另一个）。
// 换课时清空；切到跟读自己的录音时清空；录音期间暂停并置灰。
let abLoopOn = false;
let abA = null;            // 起点（秒，一位小数）
let abB = null;            // 终点（秒，一位小数）
let abHint = '';           // 操作提示（如终点早于起点）
let abPrevTime = 0;        // 上一次检查时的播放位置
let abTimer = null;        // 播放中的区间检查（40ms 一次）

function fmtABSec(t) {
  if (!Number.isFinite(t)) return '--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function stopABWatch() {
  if (abTimer) { clearInterval(abTimer); abTimer = null; }
}

function resetABState() {
  abLoopOn = false;
  abA = null;
  abB = null;
  abHint = '';
  stopABWatch();
}

function abStatusText() {
  if (abHint) return abHint;
  const hasA = Number.isFinite(abA), hasB = Number.isFinite(abB);
  if (!hasA && !hasB) return '播放到目标位置，点「A 起点」「B 终点」，再点「A-B」循环';
  if (hasA && !hasB) return `起点 A ${fmtABSec(abA)} · 再点「B 终点」`;
  if (!hasA && hasB) return `终点 B ${fmtABSec(abB)} · 再点「A 起点」`;
  if (!abRangeValid(abA, abB)) return '终点 B 需要晚于起点 A';
  const len = (abB - abA).toFixed(1);
  return abLoopOn
    ? `循环中：${fmtABSec(abA)} → ${fmtABSec(abB)}（${len} 秒）`
    : `A ${fmtABSec(abA)} → B ${fmtABSec(abB)}（${len} 秒）`;
}

function updateABUI() {
  const aBtn = document.getElementById('btn-ab-a');
  if (!aBtn) return;
  const bBtn = document.getElementById('btn-ab-b');
  const lBtn = document.getElementById('btn-ab-loop');
  const cBtn = document.getElementById('btn-ab-clear');
  const status = document.getElementById('ab-status');
  const locked = !!isRecording || shadowMode !== 'original' || autoShadowOn;
  aBtn.textContent = Number.isFinite(abA) ? `A ${fmtABSec(abA)}` : 'A 起点';
  bBtn.textContent = Number.isFinite(abB) ? `B ${fmtABSec(abB)}` : 'B 终点';
  aBtn.classList.toggle('set', Number.isFinite(abA));
  bBtn.classList.toggle('set', Number.isFinite(abB));
  aBtn.disabled = locked;
  bBtn.disabled = locked;
  const valid = abRangeValid(abA, abB);
  lBtn.disabled = locked || !valid;
  lBtn.classList.toggle('active', abLoopOn);
  lBtn.setAttribute('aria-pressed', String(abLoopOn));
  lBtn.textContent = abLoopOn ? '🔁 循环中' : '🔁 A-B';
  if (cBtn) {
    cBtn.disabled = !!isRecording || autoShadowOn || (!Number.isFinite(abA) && !Number.isFinite(abB) && !abLoopOn);
  }
  if (status) status.textContent = abStatusText();
}

// 记录当前播放位置为 A 或 B
function setABPoint(which) {
  if (isRecording || autoShadowOn || shadowMode !== 'original') return;
  if (!hasPlayableAudio(currentLesson)) {
    alert('这一课还没有可播放的语音，无法设置 A-B 区间。');
    return;
  }
  const audio = document.getElementById('audio');
  const t = Math.max(0, Math.round((audio.currentTime || 0) * 10) / 10);
  abHint = '';
  if (which === 'a') {
    abA = t;
    if (Number.isFinite(abB) && !abRangeValid(abA, abB)) abB = null;  // 起点跑到终点后面：终点作废
    if (!abRangeValid(abA, abB) && abLoopOn) { abLoopOn = false; stopABWatch(); }
  } else if (which === 'b') {
    if (Number.isFinite(abA) && t <= abA) {
      abHint = `终点 B 需要晚于起点 A（${fmtABSec(abA)}）`;
      updateABUI();
      return;
    }
    abB = t;
  } else {
    return;
  }
  abPrevTime = audio.currentTime || 0;
  updateABUI();
}

function toggleABLoop() {
  if (isRecording || autoShadowOn || shadowMode !== 'original') return;
  if (abLoopOn) {
    abLoopOn = false;
    stopABWatch();
    updateABUI();
    return;
  }
  if (!hasPlayableAudio(currentLesson)) {
    alert('这一课还没有可播放的语音，无法使用 A-B 循环。');
    return;
  }
  if (!abRangeValid(abA, abB)) {
    alert('A-B 区间循环需要先设置起点 A 和终点 B（终点要晚于起点）。\n播放到想要的位置时，分别点「A 起点」和「B 终点」，再点「A-B」。');
    return;
  }
  if (sentenceLoopOn) stopSentenceLoop();   // 两种循环互斥
  if (altOn) stopAlternate();               // 交替播放与区间循环互斥
  const audio = document.getElementById('audio');
  abHint = '';
  abLoopOn = true;
  abPrevTime = audio.currentTime || 0;
  if (abPrevTime < abA || abPrevTime >= abB) {
    audio.currentTime = abA;
    abPrevTime = abA;
  }
  updateABUI();
  if (typeof syncLyricsHighlight === 'function') syncLyricsHighlight(true);
  if (audio.paused) Promise.resolve(audio.play()).catch(() => {});
  else startABWatch();
}

function clearABLoop() {
  resetABState();
  updateABUI();
}

function startABWatch() {
  stopABWatch();
  if (!abLoopOn || isRecording) return;
  const audio = document.getElementById('audio');
  if (!audio || audio.paused) return;
  abPrevTime = audio.currentTime || 0;
  abTimer = setInterval(tickABLoop, 40);
}

function tickABLoop() {
  if (!abLoopOn || isRecording) return;
  const audio = document.getElementById('audio');
  if (!audio || audio.paused || audio.ended) return;
  if (!abRangeValid(abA, abB)) return;
  const t = audio.currentTime || 0;
  const step = abLoopStep(abA, abB, t, abPrevTime);
  abPrevTime = t;
  if (step.type === 'loop') {
    audio.currentTime = step.time;
    abPrevTime = step.time;
    if (typeof syncLyricsHighlight === 'function') syncLyricsHighlight(true);
  }
}

function setupABLoop() {
  const audio = document.getElementById('audio');
  if (!audio) return;
  audio.addEventListener('play', () => {
    if (!abLoopOn || isRecording || sentenceLoopOn) return;
    if (!abRangeValid(abA, abB)) return;
    startABWatch();
  });
  audio.addEventListener('pause', stopABWatch);
  // 拖动进度条：区间内随意定位；拖到区间外则拉回起点 A
  audio.addEventListener('seeked', () => {
    if (!abLoopOn || !abRangeValid(abA, abB)) return;
    const t = audio.currentTime || 0;
    if (t < abA - 0.05 || t >= abB) {
      audio.currentTime = abA;
      abPrevTime = abA;
    } else {
      abPrevTime = t;
    }
    if (typeof syncLyricsHighlight === 'function') syncLyricsHighlight(true);
  });
  // 终点正好在音频结尾：播完从头（A 点）再来
  audio.addEventListener('ended', () => {
    stopABWatch();
    if (!abLoopOn || isRecording || sentenceLoopOn) return;
    if (!abRangeValid(abA, abB)) return;
    audio.currentTime = abA;
    abPrevTime = abA;
    Promise.resolve(audio.play()).catch(() => {});
  });
}

// ========== 原声 ⇄ 我的录音 交替播放 ==========
// 一键开始：原声播完自动播最新一条录音，录音播完再回到原声，循环往复，直到再点一次停止。
// 只从「原声」开始；开始时会切回原声，并停掉单句循环 / A-B 区间 / 录音列表播放。
// 录音阶段歌词不同步（isAltRecordPhase() 为 true），录音期间按钮置灰。
let altOn = false;
let altPhase = '';         // '' | 'original' | 'record'
let altRecId = null;       // 正在播的录音 id
let altRecAttempt = 0;     // 正在播的录音是第几次
let altRowId = null;       // 当前高亮（借用录音列表播放样式）的录音 id
let altBusy = false;       // 正在启动（查录音是异步的），防止连点

function isAltRecordPhase() { return altOn && altPhase === 'record'; }

function updateAltRowUI() {
  if (altRowId) {
    const row = document.getElementById(`rec-${altRowId}`);
    if (row) row.classList.remove('playing');
    const b = document.getElementById(`play-btn-${altRowId}`);
    if (b) { b.textContent = '▶'; b.classList.remove('playing'); }
    altRowId = null;
  }
  if (altOn && altPhase === 'record' && altRecId) {
    altRowId = altRecId;
    const row = document.getElementById(`rec-${altRecId}`);
    if (row) row.classList.add('playing');
    const b = document.getElementById(`play-btn-${altRecId}`);
    if (b) { b.textContent = '⏸'; b.classList.add('playing'); }
  }
}

function updateAltUI() {
  const btn = document.getElementById('btn-alternate');
  if (!btn) return;
  const recording = !!isRecording;
  btn.classList.toggle('active', altOn);
  btn.setAttribute('aria-pressed', String(altOn));
  btn.disabled = recording || autoShadowOn;
  btn.textContent = altOn ? '⏹ 停止交替' : '🔁 原声 ⇄ 我的上一次';
  const status = document.getElementById('alt-status');
  if (status) {
    status.classList.toggle('hidden', !altOn);
    if (altOn) {
      const audio = document.getElementById('audio');
      const paused = !audio || audio.paused;
      const where = altPhase === 'record'
        ? (altRecAttempt ? `我的第${altRecAttempt}次练习` : '我的录音')
        : '原声';
      const next = altPhase === 'record' ? '播完回到原声' : '播完切到我的录音';
      status.textContent = `交替播放（${paused ? '已暂停' : '播放中'}）：${where} · ${next}`;
    }
  }
  updateAltRowUI();
}

// 切到原声阶段：载入原声并从头播放
function startAltOriginalPhase() {
  if (!altOn || !currentLesson) return;
  const audio = document.getElementById('audio');
  altPhase = 'original';
  altRecId = null;
  altRecAttempt = 0;
  loadOriginalAudio();
  applySpeed();
  try { audio.currentTime = 0; } catch (e) {}
  updateAltUI();
  if (typeof renderTextPanel === 'function') renderTextPanel();
  Promise.resolve(audio.play()).catch(() => {});
}

// 切到录音阶段：取最新一条有音频的录音，从头播放
async function startAltRecordPhase() {
  if (!altOn || !currentLesson) return;
  const audio = document.getElementById('audio');
  altPhase = 'record';
  altRecId = null;
  altRecAttempt = 0;
  updateAltUI();
  const records = await getRecordsByLesson(currentLesson.id);
  if (!altOn || altPhase !== 'record') return;   // 加载期间用户已停止
  const rec = records.filter(r => r.blob instanceof Blob).sort((a, b) => b.time - a.time)[0];
  if (!rec) {
    stopAlternate();
    alert('这一课已经没有可以播放的录音，交替播放已停止。');
    return;
  }
  altRecId = rec.id;
  altRecAttempt = rec.attempt;
  const trim = recordTrimRange(rec);
  setAudioBlobSrc(rec.blob);
  startMainTrimWatch(trim);   // 交替播放录音：跳过首尾静音
  applySpeed();
  if (!trim) { try { audio.currentTime = 0; } catch (e) {} }
  updateAltUI();
  if (typeof renderTextPanel === 'function') renderTextPanel();
  Promise.resolve(audio.play()).catch(() => {});
}

async function toggleAlternate() {
  if (isRecording || altBusy || autoShadowOn) return;
  if (altOn) { stopAlternate(); return; }
  if (!currentLesson) return;
  if (!hasPlayableAudio(currentLesson)) {
    alert('这一课还没有可播放的原声，无法交替播放。\n请先导入语音。');
    return;
  }
  altBusy = true;
  try {
    const records = await getRecordsByLesson(currentLesson.id);
    if (!records.some(r => r.blob instanceof Blob)) {
      alert('还没有可以播放的录音。\n先点「● 开始录音」录一遍，就能和原声交替播放对比了。\n（已导出释放空间的录音不能再播放）');
      return;
    }
    if (altOn) return;
    stopPlayback();                       // 停掉录音列表里的播放
    if (sentenceLoopOn) stopSentenceLoop();
    if (abLoopOn) { abLoopOn = false; stopABWatch(); updateABUI(); }
    if (shadowMode !== 'original') {
      shadowMode = 'original';
      await applyShadowSource();          // 载入原声（同时更新跟读按钮）
      if (altOn) return;
    }
    altOn = true;
    startAltOriginalPhase();
  } finally {
    altBusy = false;
  }
}

// 停止交替播放。keepSource=true 时不恢复音频源（换课时调用，新课会自己载入）
function stopAlternate(keepSource) {
  if (!altOn && !altPhase) return;
  const wasRecord = altPhase === 'record';
  altOn = false;
  altPhase = '';
  altRecId = null;
  altRecAttempt = 0;
  const audio = document.getElementById('audio');
  if (audio) { try { audio.pause(); } catch (e) {} }
  if (!keepSource && wasRecord && currentLesson && shadowMode === 'original') {
    loadOriginalAudio();                  // 从录音阶段退出：主播放器恢复原声
    applySpeed();
  }
  updateAltUI();
  if (typeof renderTextPanel === 'function') renderTextPanel();
}

function setupAlternate() {
  const audio = document.getElementById('audio');
  if (!audio) return;
  audio.addEventListener('play', updateAltUI);
  audio.addEventListener('pause', updateAltUI);
  audio.addEventListener('ended', () => {
    if (!altOn || isRecording) return;
    if (altPhase === 'original') startAltRecordPhase();
    else if (altPhase === 'record') startAltOriginalPhase();
  });
}

// ========== 蓝牙耳机 / 线控媒体键（第 16 项） ==========
// Android 原生 MediaSession（plugins/MediaKeys.java）收到耳机按键后调用 window.__onMediaKey(action)：
//   play / pause / toggle → 控制主音频；next / prev → 跳到下一句 / 上一句（按有时轴歌词）
// 录音、自动跟读、交替播放进行时不抢控制，避免打断这些状态机；断开蓝牙后音频路由由系统自动切回外放。
function getMediaKeysPlugin() {
  const cap = window.Capacitor;
  const plugins = cap && cap.Plugins;
  return (plugins && plugins.MediaKeys) || null;
}

// 把当前播放状态与课程名同步给系统（决定按键发给谁，以及通知/锁屏显示什么）
function syncMediaKeyState() {
  const plugin = getMediaKeysPlugin();
  if (!plugin || typeof plugin.setPlayback !== 'function') return;
  const audio = document.getElementById('audio');
  const playing = !!(audio && !audio.paused && !audio.ended && currentLesson);
  const title = currentLesson
    ? (currentLesson.title || `第${currentLesson.book}册 第${currentLesson.lesson}课`)
    : '';
  const subtitle = shadowMode === 'original' ? '原声' : '跟读录音';
  try {
    Promise.resolve(plugin.setPlayback({ playing, title, subtitle })).catch(() => {});
  } catch (e) {}
}

function mediaKeyBlocked() {
  return !!isRecording || !!autoShadowOn || !!altOn;
}

// 切到下一句 / 上一句；到头不动。返回是否真的切了
function mediaKeyStepSentence(delta) {
  if (typeof getLessonLyrics !== 'function' || typeof seekToLyricLine !== 'function') return false;
  if (typeof lyricsFollowsAudio === 'function' && !lyricsFollowsAudio()) return false;
  const lyr = getLessonLyrics();
  if (!lyr || !lyr.synced || !lyr.entries || !lyr.entries.length) return false;
  const audio = document.getElementById('audio');
  if (!audio) return false;
  const idx = (typeof currentLoopIndex === 'function' && currentLoopIndex() >= 0)
    ? currentLoopIndex()
    : lyricIndexAt(lyr.entries, audio.currentTime || 0);
  const target = mediaKeyTargetIndex(idx, delta, lyr.entries.length);
  if (target < 0) return false;
  seekToLyricLine(target);
  return true;
}

// 原生层转过来的耳机按键；返回是否处理了（供调试/测试用）
function handleMediaKey(action) {
  if (!currentLesson) return false;
  const audio = document.getElementById('audio');
  if (!audio) return false;
  if (action === 'play' || action === 'pause' || action === 'toggle') {
    if (mediaKeyBlocked()) return false;
    if (action === 'toggle') {
      if (audio.paused) Promise.resolve(audio.play()).catch(() => {});
      else audio.pause();
      return true;
    }
    if (action === 'play') {
      if (audio.paused) Promise.resolve(audio.play()).catch(() => {});
      return true;
    }
    if (!audio.paused) audio.pause();
    return true;
  }
  if (action === 'next' || action === 'prev') {
    if (mediaKeyBlocked()) return false;
    return mediaKeyStepSentence(action === 'next' ? 1 : -1);
  }
  return false;
}

function setupMediaKeys() {
  if (window.__mediaKeysSetup) return;
  window.__mediaKeysSetup = true;
  window.__onMediaKey = handleMediaKey;   // 原生 MediaKeys 插件通过 evaluateJavascript 调这里
  const audio = document.getElementById('audio');
  if (!audio) return;
  ['play', 'pause', 'ended', 'emptied', 'loadedmetadata'].forEach(ev =>
    audio.addEventListener(ev, syncMediaKeyState));
}

// ========== 自动跟读：逐句「播放原声 → 录音 → 回放 → 下一句」 ==========
// 需要带时间标签的歌词（LRC）和可播放的原声；全程只用原声。
// 与手动录音、交替播放、单句循环、A-B 循环、跟读自己的录音互斥；离开课程或切到后台时自动停止，
// 已经录到的片段会保存，不会丢录，也不会卡在某个阶段。
let autoShadowOn = false;
let autoSession = 0;          // 每次开始/停止都 +1，异步回调据此判断是否过期
let autoPhase = '';           // '' | 'play' | 'record' | 'playback'
let autoIndex = -1;           // 当前句序号
let autoTotal = 0;            // 总句数
let autoEntries = null;       // 本次会话的歌词句快照（只保留时间）
let autoLessonId = null;      // 本次会话所属课程
let autoStream = null;        // 整个会话共用的麦克风流
let autoRecorder = null;      // 当前段的 MediaRecorder
let autoChunks = [];
let autoTimer = null;         // 播放边界检查 / 录音窗口计时
let autoRecordStart = 0;
let autoRange = null;         // 当前句 { start, end }
let autoLastSentenceMs = 0;   // 当前句时长（毫秒），决定录音窗口
let autoPendingBlob = null;   // 刚录好、等待回放的录音
let autoPendingTrim = null;   // 刚录好那一段的去静音区间（回放时跳首尾静音）
let autoPendingPeaks = null;  // 刚录好那一段的波形峰值（回放时画波形用）
let autoPlayUrl = null;       // 回放录音用的 blob URL
let autoSaved = 0;            // 本次已保存的录音条数
let autoLastMsg = '';         // 结束后留在状态栏里的说明
let autoBusy = false;         // 正在申请麦克风 / 启动
let autoSourceIsRecord = false; // 主播放器当前放的是回放录音（不是原声）

function isAutoShadowActive() { return autoShadowOn; }
// 歌词面板高亮用：自动跟读时固定高亮当前句（播放 / 录音 / 回放阶段都指同一句）
function autoShadowLyricIndex() { return (autoShadowOn && autoPhase) ? autoIndex : -1; }

function clearAutoTimer() {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
}

function autoPhaseLabel() {
  if (!autoShadowOn) return autoLastMsg || '';
  const head = `自动跟读 第${autoIndex + 1}/${autoTotal}句`;
  if (autoPhase === 'play') return `${head} · 正在播放原声`;
  if (autoPhase === 'record') return `${head} · 录音中…（第${autoSaved + 1}段）`;
  if (autoPhase === 'playback') return `${head} · 正在回放我的录音`;
  return head;
}

function updateAutoUI() {
  const btn = document.getElementById('btn-auto');
  if (!btn) return;
  btn.disabled = !!isRecording || autoBusy;
  btn.classList.toggle('active', autoShadowOn);
  btn.setAttribute('aria-pressed', String(autoShadowOn));
  btn.textContent = autoBusy ? '⏳ 准备中…' : (autoShadowOn ? '⏹ 停止自动跟读' : '▶ 自动跟读');
  const rbtn = document.getElementById('btn-record');
  if (rbtn) rbtn.disabled = autoShadowOn;
  const status = document.getElementById('auto-status');
  if (status) {
    const text = autoPhaseLabel();
    status.classList.toggle('hidden', !text);
    status.textContent = text;
  }
}

function toggleAutoShadow() {
  if (autoBusy) return;
  if (autoShadowOn) { stopAutoShadow('自动跟读已停止'); return; }
  if (isRecording) return;
  startAutoShadow();
}

async function startAutoShadow() {
  if (!currentLesson) return;
  const lyr = getLessonLyrics();
  const entries = lyr && lyr.synced && Array.isArray(lyr.entries) ? lyr.entries : null;
  if (!entries || !entries.length) {
    alert('自动跟读需要带时间标签的歌词（LRC）。\n请先在首页点「📝 导入生词/歌词」导入这一课的歌词，再来使用。');
    return;
  }
  if (!hasPlayableAudio(currentLesson)) {
    alert('这一课还没有可播放的原声，无法自动跟读。\n请先导入语音。');
    return;
  }

  let micExplained = false;
  try { micExplained = localStorage.getItem('shadow_mic_explained') === '1'; } catch (e) {}
  if (!micExplained) {
    if (!confirm('自动跟读需要使用麦克风录音。\n录音只保存在本机，不会上传。\n\n点“确定”后，系统会请求麦克风权限。')) return;
    try { localStorage.setItem('shadow_mic_explained', '1'); } catch (e) {}
  }

  const lessonId = currentLesson.id;
  autoBusy = true;
  autoLastMsg = '';
  updateAutoUI();

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true },
        autoGainControl: { ideal: true },
        channelCount: { ideal: 1 }
      }
    });
  } catch (e) {
    autoBusy = false;
    updateAutoUI();
    alert('无法使用麦克风：' + (e && e.message ? e.message : e) + '\n自动跟读需要麦克风权限，请在系统设置里允许后再试。');
    return;
  }
  if (!currentLesson || currentLesson.id !== lessonId) {
    try { stream.getTracks().forEach(t => t.stop()); } catch (e) {}
    autoBusy = false;
    updateAutoUI();
    return;
  }

  try {
    if (altOn) stopAlternate();
    stopPlayback();
    if (sentenceLoopOn) stopSentenceLoop();
    if (abLoopOn) { abLoopOn = false; stopABWatch(); updateABUI(); }
    if (shadowMode !== 'original') {
      shadowMode = 'original';
      await applyShadowSource();
    }
    if (!currentLesson || currentLesson.id !== lessonId) {
      try { stream.getTracks().forEach(t => t.stop()); } catch (e) {}
      autoBusy = false;
      updateAutoUI();
      return;
    }
    autoSession++;
    autoStream = stream;
    autoLessonId = lessonId;
    autoEntries = entries.map(e => ({ time: e.time }));
    autoTotal = autoEntries.length;
    autoSaved = 0;
    autoPendingBlob = null;
    autoPendingTrim = null;
    autoPendingPeaks = null;
    autoSourceIsRecord = false;
    autoLastMsg = '';
    autoShadowOn = true;
    autoBusy = false;
    updateLoopUI();
    updateABUI();
    updateAltUI();
    enterAutoState(autoShadowStart(autoTotal, 0), autoSession);
  } catch (e) {
    try { stream.getTracks().forEach(t => t.stop()); } catch (e2) {}
    autoBusy = false;
    autoShadowOn = false;
    updateAutoUI();
    alert('自动跟读启动失败：' + (e && e.message ? e.message : e));
  }
}

function enterAutoState(state, session) {
  if (session !== autoSession || !autoShadowOn) return;
  clearAutoTimer();
  if (!state || state.phase === 'done') { finishAutoShadow(); return; }
  autoPhase = state.phase;
  autoIndex = state.index;
  updateAutoUI();
  if (typeof renderTextPanel === 'function') renderTextPanel();
  if (typeof syncLyricsHighlight === 'function') syncLyricsHighlight(true);
  if (autoPhase === 'play') autoRunPlay(session);
  else if (autoPhase === 'record') autoRunRecord(session);
  else if (autoPhase === 'playback') autoRunPlayback(session);
}

function advanceAuto(session) {
  if (session !== autoSession || !autoShadowOn) return;
  const next = autoShadowNext({ phase: autoPhase, index: autoIndex }, autoTotal);
  if (!next || next.phase === 'done') { finishAutoShadow(); return; }
  enterAutoState(next, session);
}

// 本句在音频里的时长（毫秒），用于决定录音窗口
function autoSentenceMsFromRange(audio) {
  if (!autoRange) return 0;
  let end = autoRange.end;
  if (!Number.isFinite(end) && audio && Number.isFinite(audio.duration)) end = audio.duration;
  if (!Number.isFinite(end)) end = autoRange.start + 2;
  return Math.max(0, Math.round((end - autoRange.start) * 1000));
}

// 阶段 1：只播当前这一句原声
function autoRunPlay(session) {
  const audio = document.getElementById('audio');
  if (!audio) return;
  hideRecordWave();   // 播放原声时不显示录音波形
  autoSourceIsRecord = false;
  loadOriginalAudio();
  applySpeed();
  autoRange = autoShadowRange(autoEntries, autoIndex, NaN);
  if (!autoRange) { advanceAuto(session); return; }
  try { audio.currentTime = autoRange.start; } catch (e) {}
  Promise.resolve(audio.play()).catch(() => {});
  autoTimer = setInterval(() => {
    if (session !== autoSession || !autoShadowOn || autoPhase !== 'play') return;
    if (audio.paused || audio.ended) return;
    let end = autoRange ? autoRange.end : Infinity;
    if (!Number.isFinite(end) && Number.isFinite(audio.duration) && audio.duration > 0) end = audio.duration;
    if (!Number.isFinite(end)) return;
    const t = audio.currentTime || 0;
    if (t >= end - 0.03) {
      clearAutoTimer();
      try { audio.pause(); } catch (e) {}
      autoLastSentenceMs = autoSentenceMsFromRange(audio);
      advanceAuto(session);
    }
  }, 40);
}

// 阶段 2：录音，窗口按句子时长自动结束
function autoRunRecord(session) {
  const audio = document.getElementById('audio');
  if (audio) { try { audio.pause(); } catch (e) {} }
  if (!autoStream || !autoStream.active) {
    stopAutoShadow('麦克风已断开，自动跟读已停止');
    return;
  }
  let mimeType = '';
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(t)) { mimeType = t; break; }
  }
  let rec;
  try {
    rec = mimeType
      ? new MediaRecorder(autoStream, { mimeType, audioBitsPerSecond: 128000 })
      : new MediaRecorder(autoStream);
  } catch (e) {
    stopAutoShadow('无法开始录音，自动跟读已停止');
    return;
  }

  const mySession = session;
  const lessonId = autoLessonId;
  const sentenceIndex = autoIndex;    // 这一段属于哪一句（停止时 autoIndex 会被清空，先记下来）
  const startTime = Date.now();
  let finalized = false;
  let hadError = false;
  let waveState = null;
  autoRecorder = rec;
  autoChunks = [];
  autoRecordStart = startTime;

  const finalize = async () => {
    if (finalized) return;
    finalized = true;
    if (autoRecorder === rec) autoRecorder = null;
    const peaks = waveState ? stopLiveWaveCapture(waveState) : null;   // 停掉实时波形并取峰值
    const blob = autoChunks.length ? new Blob(autoChunks, { type: rec.mimeType || mimeType || 'audio/webm' }) : null;
    autoChunks = [];
    const duration = Math.max(0, (Date.now() - startTime) / 1000);
    if (blob && blob.size > 0) {
      const saved = await saveAutoRecord(lessonId, blob, duration, mySession, sentenceIndex, peaks);
      if (saved && saved.blob) {
        autoPendingBlob = saved.blob;
        autoPendingTrim = saved.trim || null;
        autoPendingPeaks = (peaks && peaks.length) ? peaks : null;
      }
    }
    if (mySession !== autoSession || !autoShadowOn) return;   // 期间已停止：已保存当前片段，不再继续
    if (hadError) {
      stopAutoShadow('录音被系统中断，自动跟读已停止（已录部分已保存）');
      return;
    }
    advanceAuto(mySession);
  };

  rec.ondataavailable = e => { if (e.data && e.data.size) autoChunks.push(e.data); };
  rec.onstop = () => { finalize(); };
  rec.onerror = () => {
    hadError = true;
    try { if (rec.state !== 'inactive') rec.stop(); } catch (e) { finalize(); }
  };

  try {
    rec.start();
  } catch (e) {
    finalized = true;
    autoRecorder = null;
    stopAutoShadow('无法开始录音，自动跟读已停止');
    return;
  }
  waveState = startLiveWaveCapture(autoStream);   // 这一句录音时实时画波形

  const windowMs = autoShadowRecordMs(autoLastSentenceMs);
  autoTimer = setInterval(() => {
    if (mySession !== autoSession || !autoShadowOn || autoPhase !== 'record') { clearAutoTimer(); return; }
    if (Date.now() - startTime < windowMs) return;
    clearAutoTimer();
    try { if (rec.state !== 'inactive') rec.stop(); } catch (e) { finalize(); }
  }, 40);
}

async function saveAutoRecord(lessonId, blob, duration, session, sentenceIndex, peaks) {
  try {
    const records = await getRecordsByLesson(lessonId);
    const attempt = records.reduce((m, r) => Math.max(m, r.attempt || 0), 0) + 1;
    const record = { lessonId, attempt, blob, duration, time: Date.now() };
    if (Number.isInteger(sentenceIndex) && sentenceIndex >= 0) record.sentenceIndex = sentenceIndex;   // 按句练习次数靠它统计
    if (Array.isArray(peaks) && peaks.length) {
      record.peaks = normalizeWavePeaks(peaks, WAVE_MAX_BUCKETS);
      applyTrimToRecord(record, detectRecordTrim(record.peaks));   // 自动跟读的逐句录音也去首尾静音
    }
    await addRecord(record);
    if (session === autoSession) autoSaved++;
    if (currentLesson && currentLesson.id === lessonId && typeof renderPractice === 'function') await renderPractice();
    return { blob, trim: recordTrimRange(record) };
  } catch (e) {
    return null;
  }
}

// 阶段 3：回放刚录好的这一段
function autoRunPlayback(session) {
  const audio = document.getElementById('audio');
  if (!audio) return;
  const blob = autoPendingBlob;
  autoPendingBlob = null;
  const pendingTrim = autoPendingTrim;
  autoPendingTrim = null;
  const peaks = autoPendingPeaks ? normalizeWavePeaks(autoPendingPeaks, WAVE_MAX_BUCKETS) : [];
  autoPendingPeaks = null;
  if (!blob) { hideRecordWave(); advanceAuto(session); return; }
  autoSourceIsRecord = true;
  if (autoPlayUrl) { try { URL.revokeObjectURL(autoPlayUrl); } catch (e) {} autoPlayUrl = null; }
  autoPlayUrl = URL.createObjectURL(blob);
  audio.src = autoPlayUrl;
  startMainTrimWatch(pendingTrim);   // 回放刚录的句子同样跳过首尾静音
  applySpeed();
  if (!normalizeTrimRange(pendingTrim && pendingTrim.start, pendingTrim && pendingTrim.end)) {
    try { audio.currentTime = 0; } catch (e) {}
  }
  Promise.resolve(audio.play()).catch(() => {});
  // 回放刚录的这一句时，在录音框里画它的波形（只画去静音后保留的那段）并随进度点亮
  const shownPeaks = trimmedWavePeaks(peaks, pendingTrim, WAVE_ROW_BUCKETS);
  const waveCanvas = document.getElementById('record-wave');
  const trimStartFrac = pendingTrim ? pendingTrim.start : 0;
  const trimEndFrac = pendingTrim ? pendingTrim.end : 1;
  if (waveCanvas && shownPeaks.length) {
    waveCanvas.classList.remove('hidden');
    drawWaveBars(waveCanvas, shownPeaks, 0);
  } else {
    hideRecordWave();
  }
  autoTimer = setInterval(() => {
    if (session !== autoSession || !autoShadowOn || autoPhase !== 'playback') { clearAutoTimer(); return; }
    if (waveCanvas && shownPeaks.length) {
      const d = Number(audio.duration);
      const c = Number(audio.currentTime) || 0;
      const prog = (Number.isFinite(d) && d > 0 && trimEndFrac > trimStartFrac)
        ? Math.max(0, Math.min(1, (c / d - trimStartFrac) / (trimEndFrac - trimStartFrac)))
        : 0;
      drawWaveBars(waveCanvas, shownPeaks, prog);
    }
    if (audio.ended || (Number.isFinite(audio.duration) && audio.duration > 0 && audio.currentTime >= audio.duration - 0.03)) {
      clearAutoTimer();
      advanceAuto(session);
    }
  }, 120);
}

function onAutoAudioEnded() {
  if (!autoShadowOn) return;
  if (autoPhase === 'play') {
    clearAutoTimer();
    autoLastSentenceMs = autoSentenceMsFromRange(document.getElementById('audio'));
    advanceAuto(autoSession);
  } else if (autoPhase === 'playback') {
    clearAutoTimer();
    advanceAuto(autoSession);
  }
}

function finishAutoShadow() {
  const total = autoTotal;
  const saved = autoSaved;
  stopAutoShadow(`自动跟读完成：共 ${total} 句，录了 ${saved} 段`);
}

function stopAutoShadow(message) {
  const wasActive = autoShadowOn || !!autoPhase || !!autoStream || !!autoRecorder;
  const stoppingRecorder = !!autoRecorder;
  autoShadowOn = false;
  autoSession++;
  clearAutoTimer();
  autoPhase = '';
  autoIndex = -1;
  autoEntries = null;
  autoRange = null;
  autoPendingBlob = null;
  autoPendingTrim = null;
  autoPendingPeaks = null;
  // 正在录音：停止；onstop 回调仍会把已录到的片段保存下来
  if (autoRecorder) {
    const rec = autoRecorder;
    autoRecorder = null;
    try { if (rec.state !== 'inactive') rec.stop(); } catch (e) {}
  }
  // 正在录音时把实时波形留给 onstop 回调取峰值；其他阶段直接清理
  if (!stoppingRecorder) stopLiveWaveCapture();
  hideRecordWave();
  if (autoStream) {
    try { autoStream.getTracks().forEach(t => t.stop()); } catch (e) {}
    autoStream = null;
  }
  const audio = document.getElementById('audio');
  if (audio) { try { audio.pause(); } catch (e) {} }
  if (autoPlayUrl) { try { URL.revokeObjectURL(autoPlayUrl); } catch (e) {} autoPlayUrl = null; }
  if (autoSourceIsRecord) {
    autoSourceIsRecord = false;
    if (currentLesson) { loadOriginalAudio(); applySpeed(); }
  }
  autoSaved = 0;
  autoLastMsg = message || '';
  if (wasActive || message) {
    updateLoopUI();
    updateABUI();
    updateAltUI();
    if (typeof renderTextPanel === 'function') renderTextPanel();
    if (typeof syncLyricsHighlight === 'function') syncLyricsHighlight(true);
  }
  updateAutoUI();
}

function setupAutoShadow() {
  const audio = document.getElementById('audio');
  if (audio) audio.addEventListener('ended', onAutoAudioEnded);
  // 切后台 / 锁屏：立即停止并保存已录部分，避免麦克风被系统掐断后卡在某一步
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && autoShadowOn) {
      stopAutoShadow('已切到后台，自动跟读已停止（已录部分已保存）');
    }
  });
}

// ========== 跟读对象：原声 / 我的上一次录音 / 指定某一条录音 ==========
// 把自己录的某一遍当作“母本”来跟读、再录，用来发现自己的不足。
let shadowMode = 'original';  // 'original' 原声 | 'last' 自动跟最新一次录音 | 'pick' 指定某一条
let shadowRecId = null;       // 当前作为母本的录音 id
let shadowRecAttempt = 0;     // 母本是第几次（用于显示）
let audioObjUrl = null;       // audio 元素当前使用的 blob URL，换源时释放

function setAudioBlobSrc(blob) {
  const audio = document.getElementById('audio');
  if (audioObjUrl) { try { URL.revokeObjectURL(audioObjUrl); } catch (e) {} audioObjUrl = null; }
  audioObjUrl = URL.createObjectURL(blob);
  audio.src = audioObjUrl;
}

// 主播放器去静音区间：跟读自己的录音 / 交替播放录音 / 自动跟读回放刚录的句子时生效。
// 按比例跳到保留段起点，播到保留段终点暂停并按“播完”处理（派发 ended 事件）。
let mainTrim = null;
let mainTrimTimer = null;

function stopMainTrimWatch() {
  if (mainTrimTimer) { clearInterval(mainTrimTimer); mainTrimTimer = null; }
  mainTrim = null;
}

function startMainTrimWatch(trim) {
  stopMainTrimWatch();
  const t = normalizeTrimRange(trim && trim.start, trim && trim.end);
  if (!t) return;
  const audio = document.getElementById('audio');
  if (!audio) return;
  mainTrim = t;
  const seekStart = () => {
    if (mainTrim !== t) return;
    const d = Number(audio.duration);
    if (Number.isFinite(d) && d > 0) {
      try { audio.currentTime = d * t.start; } catch (e) {}
    }
  };
  if (audio.readyState >= 1) seekStart();
  else audio.addEventListener('loadedmetadata', seekStart, { once: true });
  mainTrimTimer = setInterval(() => {
    if (mainTrim !== t) return;
    const d = Number(audio.duration);
    if (!Number.isFinite(d) || d <= 0) return;
    if ((audio.currentTime || 0) >= d * t.end - 0.02) {
      stopMainTrimWatch();
      try { audio.pause(); } catch (e) {}
      try { audio.dispatchEvent(new Event('ended')); } catch (e) {}
    }
  }, 40);
}

function loadOriginalAudio() {
  stopMainTrimWatch();   // 原声不裁剪
  const audio = document.getElementById('audio');
  if (!currentLesson) return;
  // 音频：优先 blob（导入时拷贝），其次 uri（文件夹导入，引用外部文件）
  if (currentLesson.audioBlob instanceof Blob) {
    setAudioBlobSrc(currentLesson.audioBlob);
  } else if (currentLesson.audioUri) {
    if (audioObjUrl) { try { URL.revokeObjectURL(audioObjUrl); } catch (e) {} audioObjUrl = null; }
    audio.src = currentLesson.audioUri; // content:// URI，WebView 可直接播放
  } else {
    // 没有可播放的语音（比如从备份恢复的课程：备份里不含课程语音）
    if (audioObjUrl) { try { URL.revokeObjectURL(audioObjUrl); } catch (e) {} audioObjUrl = null; }
    audio.removeAttribute('src');
    audio.load();
  }
}

async function applyShadowSource() {
  const audio = document.getElementById('audio');
  audio.pause();
  if (shadowMode === 'original' || !currentLesson) {
    shadowMode = 'original';
    loadOriginalAudio();
  } else {
    const records = await getRecordsByLesson(currentLesson.id);
    const usable = records.filter(r => r.blob instanceof Blob);
    let rec = null;
    if (shadowMode === 'pick') rec = usable.find(r => r.id === shadowRecId) || null;
    else rec = usable.sort((a, b) => b.time - a.time)[0] || null;   // 'last'
    if (!rec) {
      shadowMode = 'original';
      loadOriginalAudio();
    } else {
      shadowRecId = rec.id;
      shadowRecAttempt = rec.attempt;
      setAudioBlobSrc(rec.blob);
      startMainTrimWatch(recordTrimRange(rec));   // 跟读自己的录音：跳过首尾静音
    }
  }
  applySpeed();   // 换 src 后重新套用播放速度
  if (shadowMode !== 'original') resetABState();   // 跟读自己录音时时间轴不同，区间清空
  updateShadowUI();
  updateLoopUI(); // 跟读自己录音时单句循环暂停（只在原声有效）
  updateABUI();
}

function updateShadowUI() {
  document.querySelectorAll('#shadow-bar button').forEach(btn => {
    btn.classList.toggle('active',
      btn.dataset.mode === 'original' ? shadowMode === 'original' : shadowMode !== 'original');
  });
  const lastBtn = document.querySelector('#shadow-bar button[data-mode="last"]');
  if (lastBtn) lastBtn.textContent = shadowMode === 'pick' ? '🎯 指定的录音' : '🔁 我的上一次';
  const now = document.getElementById('shadow-now');
  if (now) {
    if (shadowMode === 'original') {
      now.classList.add('hidden');
    } else {
      now.classList.remove('hidden');
      now.textContent = `🎯 正在跟读你的第 ${shadowRecAttempt} 次练习`
        + (shadowMode === 'last' ? '（自动跟最新一次）' : '');
    }
  }
  document.querySelectorAll('.record-item').forEach(el => {
    el.classList.toggle('shadow-src', shadowMode !== 'original' && el.id === `rec-${shadowRecId}`);
  });
  renderTextPanel();   // 歌词只在播放原声时同步，切换跟读对象后刷新
  syncMediaKeyState(); // 跟读对象变了，同步给系统媒体会话（原声 / 跟读录音）
}

async function setShadowMode(mode) {
  if (isRecording) return;           // 录音中不允许换母本
  if (autoShadowOn) stopAutoShadow('自动跟读已停止');
  if (altOn) stopAlternate();
  stopPlayback();
  if (mode === 'last') {
    const records = await getRecordsByLesson(currentLesson.id);
    if (!records.some(r => r.blob instanceof Blob)) {
      alert('还没有可以跟读的录音。\n先录一遍，之后就能跟读自己的上一次了。\n（已导出释放空间的录音不能再跟读）');
      return;
    }
  }
  shadowMode = mode;
  await applyShadowSource();
}

async function pickShadow(id) {
  if (isRecording) return;
  if (autoShadowOn) stopAutoShadow('自动跟读已停止');
  if (altOn) stopAlternate();
  stopPlayback();
  shadowMode = 'pick';
  shadowRecId = id;
  await applyShadowSource();
  window.scrollTo({ top: 0, behavior: 'smooth' });  // 回到播放器，直接点“开始录音”
}

// ========== 记住“上次读到哪”==========
// 每个文件夹（分类）各自记一个“最后练习的课程”，切换文件夹互不影响。
const LAST_LESSONS_KEY = 'shadow_last_lessons';      // { 分类id: 课程id }
const LEGACY_LAST_LESSON_KEY = 'shadow_last_lesson_id'; // 旧版：全局只记一个
function readLastMap() {
  try { return JSON.parse(localStorage.getItem(LAST_LESSONS_KEY) || '{}') || {}; }
  catch (e) { return {}; }
}
function setLastLesson(id, categoryId) {
  try {
    const map = readLastMap();
    map[String(categoryId || 1)] = id;
    localStorage.setItem(LAST_LESSONS_KEY, JSON.stringify(map));
  } catch (e) {}
}
function getLastLesson(categoryId, lessonIds) {
  const v = readLastMap()[String(categoryId || 1)];
  if (v != null) return v;
  // 兼容旧版数据：旧版只记了一个全局“上次读到”，它属于这个文件夹就沿用
  try {
    const legacy = parseInt(localStorage.getItem(LEGACY_LAST_LESSON_KEY));
    if (legacy && lessonIds.includes(legacy)) return legacy;
  } catch (e) {}
  return null;
}

function goHome() { stopAutoShadow(''); stopAlternate(); clearABLoop(); resetSearchInputs(); showView('home'); renderHome(); }

function goCategory() {
  stopAutoShadow('');
  stopAlternate();
  clearABLoop();
  resetSearchInputs();
  if (currentCategory) {
    showView('category');
    renderCategory();
  } else {
    goHome();
  }
}

function openImport() { showView('import'); renderCategoryOptions(); }

// ========== 统计页 ==========
function openStats() { showView('stats'); renderStats(); }

let statsCat = 'all';   // 统计页当前查看的文件夹：'all' 或分类id
function setStatsCat(v) { statsCat = v; renderStats(); }

async function renderStats() {
  const { records: allRecords, lessons, categories } = await getStats();

  // 文件夹筛选条：全部 + 每个文件夹（只有一个文件夹时不显示）
  if (statsCat !== 'all' && !categories.some(c => c.id === statsCat)) statsCat = 'all';
  const filterEl = document.getElementById('stats-filter');
  filterEl.innerHTML = '';
  if (categories.length > 1) {
    const mk = (label, value) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = statsCat === value ? 'active' : '';
      b.onclick = () => setStatsCat(value);
      filterEl.appendChild(b);
    };
    mk('全部', 'all');
    categories.forEach(c => mk(c.name, c.id));
    filterEl.style.display = 'flex';
  } else {
    filterEl.style.display = 'none';
  }

  // 按文件夹统计：只算属于该文件夹下课程的录音
  let records = allRecords;
  const curCat = statsCat === 'all' ? null : categories.find(c => c.id === statsCat);
  if (curCat) {
    const ids = new Set(lessons.filter(l => (l.categoryId || 1) === curCat.id).map(l => l.id));
    records = allRecords.filter(r => ids.has(r.lessonId));
  }

  // 按天聚合 / 连续天数 / 最长连续 / 累计时长（纯计算见 core.js computeStats）
  const { dayMap, days, totalDays, streak, best, totalSeconds, todayKey, today }
    = computeStats(records, Date.now());
  const totalMinutes = Math.round(totalSeconds / 60);
  let hoursText;
  if (totalMinutes >= 60) {
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    hoursText = m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  } else {
    hoursText = `${totalMinutes} 分钟`;
  }

  // 起始日期（手动格式化，避免locale差异）
  const fmtCN = ts => `${new Date(ts).getFullYear()}年${new Date(ts).getMonth() + 1}月${new Date(ts).getDate()}日`;
  const sinceEl = document.getElementById('st-since');
  sinceEl.textContent = totalDays > 0
    ? `从 ${fmtCN(days[0])} 开始的坚持`
    : (curCat ? '这个文件夹还没有练习记录' : '还没有练习记录，今天开始吧！');

  document.getElementById('st-total-days').textContent = totalDays;
  document.getElementById('st-streak').textContent = streak;

  // 今日练习时长（自然日，按本地时区）
  const todayMinutes = Math.round(today.seconds / 60);
  document.getElementById('st-today').textContent =
    todayMinutes >= 60
      ? `${Math.floor(todayMinutes / 60)} 小时 ${todayMinutes % 60} 分钟`
      : `${todayMinutes} 分钟`;
  document.getElementById('st-today-count').textContent = today.count;
  document.getElementById('st-hours').textContent = hoursText;
  document.getElementById('st-count').textContent = records.length;
  document.getElementById('st-best').textContent = best;

  // 最近28天打卡条
  const strip = document.getElementById('st-strip');
  strip.innerHTML = '';
  const now = new Date();
  for (let i = 27; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const k = d.getTime();
    const cell = document.createElement('div');
    cell.className = 'cell' + (dayMap[k] ? ' hit' : '') + (i === 0 ? ' today' : '');
    cell.textContent = d.getDate();
    cell.title = `${d.getMonth() + 1}月${d.getDate()}日` + (dayMap[k] ? ` · 练${dayMap[k].count}次` : '');
    strip.appendChild(cell);
  }

  // 完成度：按课程（次数 / 达标 100，口径同分类页）与按句（带 sentenceIndex 的记录 + 带时间轴歌词）
  const compLessons = curCat
    ? lessons.filter(l => (l.categoryId || 1) === curCat.id)
    : lessons.slice();
  renderCompletion(completionOverview(compLessons, records, TARGET), streak, best);
}

// 完成度区块：汇总（达标课程 / 已练句子）+ 每课进度条；点课程展开逐句次数，可直达练习
function renderCompletion(ov, streak, best) {
  const sumEl = document.getElementById('st-comp-sum');
  const listEl = document.getElementById('st-comp-list');
  const streakEl = document.getElementById('st-comp-streak');
  if (!sumEl || !listEl) return;
  if (streakEl) streakEl.textContent = `连续练习 ${streak} 天 · 最长 ${best} 天`;

  if (!ov.lessonTotal) {
    sumEl.innerHTML = '';
    listEl.innerHTML = '<div class="comp-empty">还没有课程，导入内容后会按课程和句子显示完成度</div>';
    return;
  }

  const lessonPct = Math.round(ov.lessonDone / ov.lessonTotal * 100);
  const sum = [
    '<div class="comp-sum-row">'
    + `<div class="comp-sum-top"><span>课程达标（练满 ${TARGET} 次）</span><b>${ov.lessonDone} / ${ov.lessonTotal} 课</b></div>`
    + `<div class="comp-bar"><div class="comp-fill${ov.lessonDone === ov.lessonTotal ? ' green' : ''}" style="width:${lessonPct}%"></div></div>`
    + '</div>'
  ];
  if (ov.sentenceTotal > 0) {
    sum.push(
      '<div class="comp-sum-row">'
      + `<div class="comp-sum-top"><span>已练句子（练过至少 1 次）</span><b>${ov.sentencePracticed} / ${ov.sentenceTotal} 句</b></div>`
      + `<div class="comp-bar"><div class="comp-fill blue" style="width:${ov.sentencePercent}%"></div></div>`
      + '</div>'
    );
  }
  if (ov.sentenceTotal === 0) {
    sum.push('<div class="comp-hint">这些课程的歌词没有时间轴（或尚未导入歌词），暂只按整课次数统计</div>');
  } else if (ov.sentenceLessons < ov.lessonTotal) {
    sum.push(`<div class="comp-hint">另有 ${ov.lessonTotal - ov.sentenceLessons} 课未参与按句统计（歌词没有时间轴或尚未导入）</div>`);
  }
  sumEl.innerHTML = sum.join('');

  listEl.innerHTML = '';
  ov.items.forEach(it => {
    const l = it.lesson;
    const num = `${l.book}-${String(l.lesson).padStart(2, '0')}`;
    const title = l.title || `第${l.lesson}课`;
    const sentText = it.sentenceTotal > 0
      ? `练过 ${it.sentencePracticed}/${it.sentenceTotal} 句`
      : (it.hasLyrics ? '歌词无时间轴' : '未导入歌词');
    let lastText = '还没练过';
    if (it.lastTime > 0) {
      const d = new Date(it.lastTime);
      lastText = `${d.getMonth() + 1}月${d.getDate()}日`;
    }
    let detailHtml;
    if (it.sentenceTotal > 0) {
      detailHtml = '<div class="comp-sents">' + it.sentences.map((s, i) =>
        `<div class="comp-sent${s.count > 0 ? ' hit' : ''}">`
        + `<span class="cs-idx">${i + 1}</span>`
        + `<span class="cs-text">${escHtml(s.text)}</span>`
        + `<span class="cs-cnt">${s.count} 次</span></div>`
      ).join('') + '</div>';
    } else {
      detailHtml = `<div class="comp-nolyrics">${it.hasLyrics
        ? '这一课的歌词没有时间轴，按句统计只在带时间轴的歌词上生效；整课练习次数照常统计。'
        : '这一课还没有导入歌词，先按整课练习次数统计。'}</div>`;
    }

    const div = document.createElement('div');
    div.className = 'comp-item' + (it.done ? ' done' : '');
    div.dataset.lessonId = String(l.id);
    div.innerHTML =
      '<div class="comp-row" role="button" tabindex="0" aria-expanded="false">'
      + `<div class="comp-num">${escHtml(num)}</div>`
      + '<div class="comp-main">'
      + `<div class="comp-title">${escHtml(title)}${it.done ? '<span class="comp-badge">已达标</span>' : ''}</div>`
      + `<div class="comp-sub">整课 <b>${it.count}</b>/${it.target} 次 · ${sentText}</div>`
      + `<div class="comp-bar"><div class="comp-fill" style="width:${it.percent}%"></div></div>`
      + '</div>'
      + '<div class="comp-arrow">▾</div>'
      + '</div>'
      + `<div class="comp-detail" hidden>${detailHtml}`
      + `<div class="comp-foot"><span class="comp-last">最近练习：${lastText}</span>`
      + '<button type="button" class="comp-go">去练习 ›</button></div></div>';

    const row = div.querySelector('.comp-row');
    const det = div.querySelector('.comp-detail');
    const toggle = () => {
      const open = !div.classList.contains('open');
      listEl.querySelectorAll('.comp-item.open').forEach(o => {
        o.classList.remove('open');
        const d = o.querySelector('.comp-detail');
        if (d) d.hidden = true;
        const r = o.querySelector('.comp-row');
        if (r) r.setAttribute('aria-expanded', 'false');
      });
      if (open) {
        div.classList.add('open');
        det.hidden = false;
        row.setAttribute('aria-expanded', 'true');
      }
    };
    row.onclick = toggle;
    row.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    };
    div.querySelector('.comp-go').onclick = e => {
      e.stopPropagation();
      openPractice(l.id);
    };
    listEl.appendChild(div);
  });
}

let manageMode = false;

function toggleManage() {
  manageMode = !manageMode;
  document.getElementById('btn-manage').textContent = manageMode ? '✓ 完成' : '✎ 管理';
  renderCategory();
}

// ========== 每日学习目标（句数 / 时长） ==========
// 设置存 localStorage（和主题、速度一样属于本机偏好，不进备份）；进度只算当天记录，跨天自动归零。
const DAILY_GOAL_KEY = 'shadow_daily_goal';
function getDailyGoal() {
  try { return normalizeDailyGoal(JSON.parse(localStorage.getItem(DAILY_GOAL_KEY) || '{}')); }
  catch (e) { return normalizeDailyGoal(null); }
}
function saveDailyGoal(goal) {
  const g = normalizeDailyGoal(goal);
  try { localStorage.setItem(DAILY_GOAL_KEY, JSON.stringify(g)); } catch (e) {}
  return g;
}

// 首页目标卡片：未设置 → 提示去设置；已设置 → 进度条 + 每项进度，达标变绿
function renderGoalCard(records) {
  const box = document.getElementById('goal-card');
  if (!box) return;
  const p = dailyGoalProgress(records, getDailyGoal(), Date.now());
  box.classList.toggle('done', p.done);
  box.classList.toggle('unset', !p.hasGoal);
  if (!p.hasGoal) {
    box.innerHTML =
      '<div class="goal-head"><span class="goal-title">🎯 每日目标</span><span class="goal-edit">设置 ›</span></div>'
      + '<div class="goal-unset-text">还没有设置每日目标，点这里定下今天要练几句、几分钟</div>';
    return;
  }
  const items = [];
  if (p.hasSentences) {
    items.push(`<span class="goal-item${p.sentencesDone ? ' hit' : ''}">今日跟读 <b>${p.sentences}</b> / ${p.goal.sentences} 句${p.sentencesDone ? ' ✓' : ''}</span>`);
  }
  if (p.hasMinutes) {
    items.push(`<span class="goal-item${p.minutesDone ? ' hit' : ''}">今日时长 <b>${p.minutesShown}</b> / ${p.goal.minutes} 分钟${p.minutesDone ? ' ✓' : ''}</span>`);
  }
  box.innerHTML =
    `<div class="goal-head"><span class="goal-title">🎯 每日目标</span>`
    + `<span class="goal-edit">${p.done ? '🎉 今日已完成' : '调整 ›'}</span></div>`
    + `<div class="goal-bar"><div class="goal-fill" style="width:${p.percent}%"></div></div>`
    + `<div class="goal-items">${items.join('')}</div>`;
}

// 打开设置页时把已保存的目标回填到输入框
function syncGoalForm() {
  const g = getDailyGoal();
  const s = document.getElementById('goal-sentences');
  const m = document.getElementById('goal-minutes');
  if (s) s.value = g.sentences > 0 ? String(g.sentences) : '';
  if (m) m.value = g.minutes > 0 ? String(g.minutes) : '';
  const msg = document.getElementById('goal-save-msg');
  if (msg) msg.textContent = '';
}

// 保存设置页的目标；留空 / 0 表示不设该项；两项都空 = 关闭每日目标
function saveDailyGoalFromForm() {
  const s = document.getElementById('goal-sentences');
  const m = document.getElementById('goal-minutes');
  const g = saveDailyGoal({ sentences: s ? s.value : 0, minutes: m ? m.value : 0 });
  if (s) s.value = g.sentences > 0 ? String(g.sentences) : '';
  if (m) m.value = g.minutes > 0 ? String(g.minutes) : '';
  const msg = document.getElementById('goal-save-msg');
  if (msg) {
    const parts = [];
    if (g.sentences) parts.push(`每天 ${g.sentences} 句`);
    if (g.minutes) parts.push(`每天 ${g.minutes} 分钟`);
    msg.textContent = parts.length ? `已保存：${parts.join(' · ')}` : '已清空：没有每日目标';
  }
  renderHome();   // 首页目标卡片同步刷新（异步，不阻塞）
}

// ========== 首页（分类列表 + 搜索） ==========
// 搜索：文件夹按名称匹配；课程跨文件夹按标题/课号匹配（结果带所属文件夹，点开直接练）。
async function renderHome() {
  const { categories, lessons, records, countMap } = await getStats();

  document.getElementById('stat-cats').textContent = categories.length;
  document.getElementById('stat-lessons').textContent = lessons.length;
  document.getElementById('stat-records').textContent = records.length;
  renderGoalCard(records);

  const input = document.getElementById('home-search');
  const clearBtn = document.getElementById('home-search-clear');
  const query = normalizeSearch(input ? input.value : '');
  if (clearBtn) clearBtn.classList.toggle('hidden', !query);
  const res = searchLibrary(categories, lessons, query);

  const container = document.getElementById('category-list');
  container.innerHTML = '';

  res.categories.sort((a, b) => a.time - b.time).forEach(cat => {
    const catLessons = lessons.filter(l => (l.categoryId || 1) === cat.id);
    const totalPractice = catLessons.reduce((sum, l) => sum + (countMap[l.id] || 0), 0);
    const done = catLessons.filter(l => (countMap[l.id] || 0) >= TARGET).length;

    const div = document.createElement('div');
    div.className = 'category-item';
    div.innerHTML = `
      <div class="cat-icon">${catLessons.length ? '📁' : '📂'}</div>
      <div class="cat-info">
        <div class="cat-name">${escHtml(cat.name)}</div>
        <div class="cat-sub">${catLessons.length}课 · ${totalPractice}次练习${done ? ` · ${done}达标` : ''}</div>
      </div>
      <div class="cat-arrow">›</div>
    `;
    div.onclick = () => openCategory(cat.id);
    // 长按删除分类
    let pressTimer = null;
    div.ontouchstart = () => {
      pressTimer = setTimeout(() => {
        pressTimer = null;
        if (confirm(`长按操作：删除分类「${cat.name}」及其全部课程和录音？`)) {
          delCategory(cat.id);
        }
      }, 800);
    };
    div.ontouchend = div.ontouchmove = div.ontouchcancel = () => {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    };
    container.appendChild(div);
  });

  const resultBox = document.getElementById('home-search-results');
  resultBox.innerHTML = '';
  if (!query) return;

  if (res.lessons.length) {
    const head = document.createElement('div');
    head.className = 'search-head';
    head.textContent = `课程（${res.lessons.length}）`;
    resultBox.appendChild(head);
    res.lessons.forEach(({ lesson, categoryName }) => {
      const count = countMap[lesson.id] || 0;
      const num = `${lesson.book}-${String(lesson.lesson).padStart(2, '0')}`;
      const title = lesson.title || `第${lesson.lesson}课`;
      const div = document.createElement('div');
      div.className = 'search-lesson-item';
      div.innerHTML =
        `<div class="sli-num">${escHtml(num)}</div>` +
        `<div class="sli-info"><div class="sli-title">${escHtml(title)}</div>` +
        `<div class="sli-sub">${escHtml(categoryName || '未分类')} · 已练 ${count}/${TARGET}</div></div>` +
        `<div class="cat-arrow">›</div>`;
      div.onclick = () => openPractice(lesson.id);
      resultBox.appendChild(div);
    });
  }

  if (!res.categories.length && !res.lessons.length) {
    const empty = document.createElement('div');
    empty.className = 'search-empty';
    const kw = input ? input.value.trim() : '';
    empty.textContent = `没有找到和「${kw}」匹配的文件夹或课程`;
    resultBox.appendChild(empty);
  }
}

// 清空首页搜索 / 分类页筛选
function clearHomeSearch() {
  const inp = document.getElementById('home-search');
  if (inp) inp.value = '';
  renderHome();
}
function clearCatSearch() {
  const inp = document.getElementById('cat-search');
  if (inp) inp.value = '';
  renderCategory();
}
// 离开页面时清掉搜索词，回来看到完整列表（不影响每个文件夹各自记住的上次课程）
function resetSearchInputs() {
  const h = document.getElementById('home-search');
  const c = document.getElementById('cat-search');
  if (h) h.value = '';
  if (c) c.value = '';
}
function setupSearch() {
  const h = document.getElementById('home-search');
  const c = document.getElementById('cat-search');
  [h, c].forEach(inp => {
    if (!inp) return;
    inp.addEventListener('input', () => {
      if (inp === h) renderHome(); else renderCategory();
    });
    inp.addEventListener('keydown', e => {
      if (e.key === 'Escape') { inp.value = ''; inp.dispatchEvent(new Event('input')); inp.blur(); }
    });
  });
}

function openCategory(catId) {
  currentCategory = catId;
  resetSearchInputs();
  showView('category');
  renderCategory();
}

// ========== 分类页（课程网格 + 按标题筛选） ==========
async function renderCategory() {
  const cats = await getAllCategories();
  const cat = cats.find(c => c.id === currentCategory);
  if (!cat) { goHome(); return; }

  const lessons = await getLessonsByCategory(cat.id);
  const { countMap } = await getStats();

  const input = document.getElementById('cat-search');
  const clearBtn = document.getElementById('cat-search-clear');
  const query = normalizeSearch(input ? input.value : '');
  if (clearBtn) clearBtn.classList.toggle('hidden', !query);
  const shown = filterLessons(lessons, query);

  document.getElementById('cat-title').textContent = cat.name;
  document.getElementById('cat-sub').textContent = query
    ? `筛选到 ${shown.length} / ${lessons.length} 个课程`
    : `${lessons.length} 个课程`;

  const container = document.getElementById('lesson-list');
  container.innerHTML = '';

  if (lessons.length === 0) {
    container.innerHTML = '<p class="search-empty" style="grid-column:1/-1;">这个分类还没有课程，点首页的「导入新内容」</p>';
    return;
  }
  if (shown.length === 0) {
    const p = document.createElement('div');
    p.className = 'search-empty';
    p.style.gridColumn = '1/-1';
    p.textContent = `没有找到和「${input ? input.value.trim() : ''}」匹配的课程`;
    container.appendChild(p);
    return;
  }

  const lastId = getLastLesson(cat.id, lessons.map(l => l.id));

  shown.sort((a, b) => a.book - b.book || a.lesson - b.lesson).forEach(lesson => {
    const count = countMap[lesson.id] || 0;
    const isLast = lesson.id === lastId;
    const div = document.createElement('div');
    div.className = 'lesson-item' + (count >= TARGET ? ' done' : '') + (manageMode ? ' managing' : '') + (isLast ? ' last' : '');
    div.title = lesson.title || `第${lesson.book}册 第${lesson.lesson}课`;
    div.innerHTML = `
      <div class="num">${lesson.book}-${String(lesson.lesson).padStart(2, '0')}</div>
      <div class="cnt">${count}/${TARGET}</div>
      ${manageMode ? `<button class="del-btn" onclick="event.stopPropagation(); delLesson(${lesson.id})">✕</button>` : ''}
    `;
    div.onclick = () => { if (!manageMode) openPractice(lesson.id); };
    container.appendChild(div);
  });

  // 自动滚动到“上次读到”的课程，不用自己往下翻着找（筛选时不滚动，免得跳位置）
  const lastEl = container.querySelector('.lesson-item.last');
  if (lastEl && !query) lastEl.scrollIntoView({ behavior: 'auto', block: 'center' });
}

// ========== 删除 ==========
async function delLesson(id) {
  const lesson = await getLesson(id);
  const name = lesson ? (lesson.title || `第${lesson.lesson}课`) : '该课程';
  if (!confirm(`确定删除「${name}」？\n该课程的全部练习录音也会一起删除，不可恢复。`)) return;
  await deleteLesson(id);
  renderCategory();
}

async function delCategory(catId) {
  const cats = await getAllCategories();
  const cat = cats.find(c => c.id === catId);
  if (!cat) return;
  const lessons = await getLessonsByCategory(catId);
  const msg = lessons.length
    ? `确定删除分类「${cat.name}」？\n包含 ${lessons.length} 个课程及全部练习录音，不可恢复。`
    : `确定删除空分类「${cat.name}」？`;
  if (!confirm(msg)) return;
  for (const l of lessons) await deleteLesson(l.id);
  await deleteCategory(catId);
  currentCategory = null;
  goHome();
}

// ========== 练习页 ==========
async function openPractice(id) {
  stopAutoShadow('');   // 换课前先停掉自动跟读（已录部分照常保存）
  stopPlayback();       // 换课停止列表里的录音回放（连同回放波形）
  resetSearchInputs();  // 从搜索结果/筛选进入课程后，回到上一页看到完整列表
  currentLesson = await getLesson(id);
  if (!currentLesson) return;
  stopAlternate(true);   // 换课停止交替播放（不恢复旧课音频源）

  setLastLesson(id, currentLesson.categoryId); // 记住这个文件夹里最近读的一篇，方便下次快速找到
  showAllRecords = false; // 每次进入课程都先收起，只看最近几条

  document.getElementById('p-title').textContent =
    currentLesson.title || `第${currentLesson.book}册 第${currentLesson.lesson}课`;
  document.getElementById('p-subtitle').textContent = currentLesson.subtitle || '';

  // 每次进入课程都默认跟读原声
  shadowMode = 'original';
  shadowRecId = null;
  lessonAudioDuration = NaN;   // 换课后原声时长重新量
  loadOriginalAudio();
  applySpeed();
  if (!hasPlayableAudio(currentLesson)) {
    setTimeout(() => alert('这一课还没有语音（可能是从备份恢复的，备份里不包含课程语音）。\n请回首页点「一键导入压缩包」重新导入语音：同名的语音会自动补回，歌词、生词、录音和统计都不受影响。'), 300);
  }

  // 生词：默认关闭，用户打开后会记住
  activeTextTab = null;   // 生词 / 歌词：每次进入课程都是关闭的

  // 单句循环：换课重新定位（开关保留，按新课的歌词）
  stopLoopWatch();
  loopIndex = -1;
  if (sentenceLoopOn) syncLoopTarget();
  // A-B 区间：换课清空
  clearABLoop();

  await renderPractice();
  renderTextPanel();
  updateShadowUI();
  updateLoopUI();
  updateABUI();
  updateAltUI();
  showView('practice');
}

async function renderPractice() {
  if (!currentLesson) return;

  const records = await getRecordsByLesson(currentLesson.id);
  recordById = new Map(records.map(r => [r.id, r]));
  const count = records.length;
  if (typeof updateSentenceCounts === 'function') updateSentenceCounts(records);   // 刷新每句已练次数

  document.getElementById('p-count').textContent = count;
  document.getElementById('p-target').textContent = TARGET;
  document.getElementById('p-next').textContent = count + 1;
  document.getElementById('p-rec-count').textContent = count;
  document.getElementById('p-progress').style.width = Math.min(100, count / TARGET * 100) + '%';

  const list = document.getElementById('record-list');
  const toggleBtn = document.getElementById('btn-toggle-records');
  list.innerHTML = '';

  if (records.length === 0) {
    list.innerHTML = '<p style="text-align:center;color:#64748b;padding:20px;">还没有录音</p>';
    toggleBtn.style.display = 'none';
    updateAltRowUI();
    return;
  }

  const sorted = records.slice().sort((a, b) => (Number(b.time) || 0) - (Number(a.time) || 0) || (Number(b.id) || 0) - (Number(a.id) || 0));
  const visibleIds = showAllRecords ? null : new Set(sorted.slice(0, RECORD_COLLAPSE_LIMIT).map(r => r.id));
  const lyr = (typeof getLessonLyrics === 'function') ? getLessonLyrics() : null;
  const entries = lyr && lyr.synced ? lyr.entries : [];
  const groups = recordingGroups(records, entries);
  const esc = (typeof escHtml === 'function') ? escHtml : (s => String(s));

  const makeRow = (rec, titleHtml) => {
    const div = document.createElement('div');
    div.className = 'record-item' + (shadowMode !== 'original' && rec.id === shadowRecId ? ' shadow-src' : '');
    div.id = `rec-${rec.id}`;
    const hasBlob = rec.blob instanceof Blob;
    const dur = Number(rec.duration);
    const durTxt = Number.isFinite(dur) && dur > 0 ? ` · ${formatTime(Math.round(dur))}` : '';
    const trimmed = hasBlob && !!recordTrimRange(rec);
    // 语速 / 停顿分析（纯本地）：有保存的峰值直接算；旧录音给按钮，点开时临时补算
    let speechSum = '', speechDet = '', needPeaks = false;
    if (Array.isArray(rec.peaks) && rec.peaks.length >= 3) {
      const a = speechForRecord(rec);
      if (a) { speechSum = speechSummaryText(a); speechDet = speechDetailHtml(a); }
      else { speechSum = '💬 未检测到有效语音'; speechDet = speechDetailHtml(null); }
    } else if (hasBlob) {
      speechSum = '📊 点击分析语速 / 停顿';
      needPeaks = true;
    }
    const speechHtml = speechSum
      ? `<button type="button" id="speech-sum-${rec.id}" class="rec-speech-sum" aria-expanded="false" onclick="toggleSpeechDetail(${rec.id})">${speechSum}</button>`
        + `<div id="speech-detail-${rec.id}" class="rec-speech-detail hidden"${needPeaks ? ' data-need-peaks="1"' : ''}>${speechDet}</div>`
      : '';
    // AI 发音评分（第 18 项，本地离线）：只有逐句录音、且歌词里有对应句子时才显示
    let aiHtml = '';
    const aiText = (hasBlob && typeof sentenceTextForRecord === 'function') ? sentenceTextForRecord(rec) : '';
    if (aiText) {
      if (rec.ai && Number.isFinite(Number(rec.ai.score))) {
        const band = (typeof ShadowAiScore !== 'undefined') ? ShadowAiScore.aiScoreBand(Number(rec.ai.score)) : 'mid';
        aiHtml = `<button type="button" id="ai-sum-${rec.id}" class="rec-ai-sum ai-band-${band}" aria-expanded="false" onclick="toggleAiDetail(${rec.id})">🗣 AI 发音 ${Math.round(Number(rec.ai.score))} 分</button>`
          + `<div id="ai-detail-${rec.id}" class="rec-ai-detail hidden">${aiDetailHtml(rec.ai)}</div>`;
      } else {
        aiHtml = `<button type="button" id="ai-btn-${rec.id}" class="rec-ai-sum rec-ai-btn" onclick="scoreRecordAi(${rec.id})">✨ AI 发音评分</button>`;
      }
    }
    div.innerHTML = `
      <div class="info">
        <div>${titleHtml}${trimmed ? ' <span class="rec-trim-tag" title="回放时自动跳过首尾静音">已去静音</span>' : ''}</div>
        <div class="time">${new Date(rec.time).toLocaleString()}${durTxt}</div>
        ${speechHtml}
      </div>
      <div class="btns">
        ${hasBlob ? `
          <button class="shadow-pick" title="跟读这一条" onclick="pickShadow(${rec.id})">🎯</button>
          <button id="play-btn-${rec.id}" title="回放这一条" onclick="togglePlayRecord(${rec.id})">▶</button>
          <button title="下载这一条" onclick="downloadRecord(${rec.id})">⬇</button>
        ` : `<span class="exported-tag">已导出</span>`}
        <button title="删除这一条" onclick="delRecord(${rec.id})">🗑</button>
      </div>
      ${aiHtml ? `<div class="rec-ai-wrap">${aiHtml}</div>` : ''}
    `;
    return div;
  };

  const visibleTakes = (list) => visibleIds ? list.filter(x => visibleIds.has(x.rec.id)) : list;

  // 逐句录音：同一句的多次录音都保留，归在句下，可选择回放 / 跟读 / 删除任意一遍
  let renderedAny = false;
  groups.sentences.forEach(g => {
    const takes = visibleTakes(g.takes);
    if (!takes.length) return;
    const wrap = document.createElement('div');
    wrap.className = 'rec-group';
    wrap.dataset.sentence = String(g.index);
    const text = g.text ? esc(g.text) : '（歌词里没有这一句）';
    wrap.innerHTML = `<div class="rec-group-head">`
      + `<span class="rec-group-title">第 ${g.index + 1} 句</span>`
      + `<span class="rec-group-text">${text}</span>`
      + `<span class="rec-group-count">${g.count} 遍</span></div>`;
    takes.forEach(t => {
      const title = `第${t.take}遍` + (t.latest && g.count > 1 ? ' <span class="rec-latest">最新</span>' : '');
      wrap.appendChild(makeRow(t.rec, title));
    });
    list.appendChild(wrap);
    renderedAny = true;
  });

  // 整课录音 / 旧记录（没有 sentenceIndex）：保持原样显示
  const whole = visibleTakes(groups.whole.map(rec => ({ rec }))).map(x => x.rec);
  if (whole.length) {
    const wrap = document.createElement('div');
    wrap.className = 'rec-group';
    wrap.dataset.whole = '1';
    if (groups.sentences.length) {
      wrap.innerHTML = `<div class="rec-group-head">`
        + `<span class="rec-group-title">整课录音</span>`
        + `<span class="rec-group-text">整课录音或旧版录音</span>`
        + `<span class="rec-group-count">${groups.whole.length} 条</span></div>`;
    }
    whole.forEach(rec => wrap.appendChild(makeRow(rec, `第${rec.attempt}次练习`)));
    list.appendChild(wrap);
    renderedAny = true;
  }

  if (!renderedAny) {
    list.innerHTML = '<p style="text-align:center;color:#64748b;padding:20px;">还没有录音</p>';
    toggleBtn.style.display = 'none';
    updateAltRowUI();
    return;
  }

  if (sorted.length > RECORD_COLLAPSE_LIMIT) {
    toggleBtn.style.display = 'block';
    toggleBtn.textContent = showAllRecords
      ? '收起 ∧'
      : `展开全部 ${sorted.length} 条 ∨`;
  } else {
    toggleBtn.style.display = 'none';
  }
  updateAltRowUI();   // 列表重绘后恢复交替播放的高亮
}

function toggleRecordsView() {
  showAllRecords = !showAllRecords;
  renderPractice();
}

// ========== 自动去除首尾静音（设置开关 + 记录读写） ==========
// 默认开启：新录音保存时按峰值找开口/收尾，把首尾空白比例存进记录（trimStart/trimEnd，0..1）。
// 录音文件本身不改动；回放 / 交替 / 跟读时按比例跳过首尾，旧录音没有这两个字段，照旧整段播放。
const TRIM_SILENCE_KEY = 'shadow_trim_silence';
function isTrimSilenceOn() {
  try { return localStorage.getItem(TRIM_SILENCE_KEY) !== '0'; } catch (e) { return true; }
}
function syncTrimSilenceUI() {
  const row = document.getElementById('trim-toggle-row');
  const val = document.getElementById('trim-toggle-val');
  const on = isTrimSilenceOn();
  if (row) row.setAttribute('aria-checked', String(on));
  if (val) {
    val.textContent = on ? '已开启' : '已关闭';
    val.classList.toggle('on', on);
  }
}
function toggleTrimSilence() {
  const next = !isTrimSilenceOn();
  try { localStorage.setItem(TRIM_SILENCE_KEY, next ? '1' : '0'); } catch (e) {}
  syncTrimSilenceUI();
}
// 记录里存的裁剪区间（比例 0..1）；旧记录 / 未裁 / 非法返回 null
function recordTrimRange(rec) {
  if (!rec) return null;
  return normalizeTrimRange(rec.trimStart, rec.trimEnd);
}
// 新录音保存时计算裁剪区间：开关关闭 / 峰值不足 / 不值得裁都返回 null
function detectRecordTrim(peaks) {
  if (!isTrimSilenceOn()) return null;
  return detectSilenceTrim(peaks);
}
function applyTrimToRecord(record, trim) {
  if (record && trim) { record.trimStart = trim.start; record.trimEnd = trim.end; }
}

// ========== 本地语速和停顿分析（第 17 项，纯本地计算，不联网） ==========
// 用保存的波形峰值 + 去静音区间 + 原声句时长，算：有效用时、出声占比、停顿次数/位置/最长停顿。
// 只用于展示，不改录音、不写数据库；旧录音没有峰值时点「分析」再临时算一次。
function sentenceDurationFor(sentenceIndex) {
  if (!Number.isInteger(sentenceIndex) || sentenceIndex < 0) return null;
  if (typeof getLessonLyrics !== 'function' || typeof sentenceRange !== 'function') return null;
  const lyr = getLessonLyrics();
  if (!lyr || !lyr.synced || !lyr.entries || sentenceIndex >= lyr.entries.length) return null;
  const range = sentenceRange(lyr.entries, sentenceIndex, lessonAudioDuration);
  if (!range) return null;
  const d = range.end - range.start;
  return Number.isFinite(d) && d > 0 ? d : null;
}

// 单条录音的分析结果；没有可用峰值 / 全是静音返回 null
function speechForRecord(rec, peaksOverride) {
  if (!rec || typeof analyzeSpeech !== 'function') return null;
  const peaks = (Array.isArray(peaksOverride) && peaksOverride.length) ? peaksOverride : rec.peaks;
  if (!Array.isArray(peaks) || peaks.length < 3) return null;
  const idx = Number.isInteger(rec.sentenceIndex) ? rec.sentenceIndex : -1;
  return analyzeSpeech(peaks, rec.duration, {
    trim: recordTrimRange(rec),
    sentenceDur: sentenceDurationFor(idx)
  });
}

function speechSummaryText(a) {
  if (!a) return '';
  const parts = [`${a.duration.toFixed(1)}s`];
  parts.push(a.pauseCount ? `停顿 ${a.pauseCount} 次` : '无停顿');
  const cmp = (typeof speechCompareText === 'function') ? speechCompareText(a.timeRatio) : '';
  if (cmp) parts.push(cmp);
  return `💬 ${parts.join(' · ')}`;
}

function speechDetailHtml(a) {
  const esc = (typeof escHtml === 'function') ? escHtml : (s => String(s));
  if (!a) return '<div class="rec-speech-empty">录音大部分是静音，无法分析语速和停顿</div>';
  const lines = [];
  if (a.sentenceDur) {
    lines.push(`原声 ${a.sentenceDur.toFixed(1)}s · 我的有效用时 ${a.duration.toFixed(1)}s（${speechCompareText(a.timeRatio)}）`);
  } else {
    lines.push(`我的有效用时 ${a.duration.toFixed(1)}s（整课录音没有单句原声时长可对比）`);
  }
  lines.push(`出声 ${a.voicedSec.toFixed(1)}s（占 ${Math.round(a.voicedRatio * 100)}%）· 停顿 ${a.pauseCount} 次`
    + (a.pauseCount ? `，共 ${a.pauseTotal.toFixed(1)}s，最长 ${a.longestPause.toFixed(1)}s` : ''));
  if (a.pauseCount) {
    lines.push(`停顿位置：${a.pauses.map(p => `${p.at.toFixed(1)}s`).join('、')}`);
  }
  return lines.map(t => `<div>${esc(t)}</div>`).join('');
}

async function toggleSpeechDetail(id) {
  const det = document.getElementById(`speech-detail-${id}`);
  const sum = document.getElementById(`speech-sum-${id}`);
  if (!det) return;
  if (!det.classList.contains('hidden')) {
    det.classList.add('hidden');
    if (sum) sum.setAttribute('aria-expanded', 'false');
    return;
  }
  if (det.dataset.needPeaks === '1') {
    if (det.dataset.pending === '1') return;
    det.dataset.pending = '1';
    if (sum) sum.textContent = '📊 正在分析…';
    const rec = recordById.get(id);
    let peaks = null;
    if (rec) {
      const cached = recordPeaksCache.get(id);
      if (Array.isArray(rec.peaks) && rec.peaks.length) peaks = rec.peaks;
      else if (cached && cached.length) peaks = cached;
      else if (rec.blob instanceof Blob) {
        peaks = await computeOldRecordPeaks(rec.blob);
        if (peaks && peaks.length) cacheRecordPeaks(id, peaks);
      }
    }
    delete det.dataset.needPeaks;
    det.dataset.pending = '';
    if (peaks && peaks.length) {
      const a = speechForRecord(rec, peaks);
      if (a) {
        if (sum) sum.textContent = speechSummaryText(a);
        det.innerHTML = speechDetailHtml(a);
      } else {
        if (sum) sum.textContent = '💬 未检测到有效语音';
        det.innerHTML = speechDetailHtml(null);
      }
    } else {
      if (sum) sum.textContent = '📊 无法读取录音波形';
      det.innerHTML = '<div class="rec-speech-empty">这段录音没有保存波形，也无法临时计算（文件过大或不可用）</div>';
    }
  }
  det.classList.remove('hidden');
  if (sum) sum.setAttribute('aria-expanded', 'true');
}

// ========== 本地 AI 发音评分（第 18 项，离线） ==========
// 模型包由用户在设置页从本地导入（原生插件 AiScore 解压校验）；音频在手机上解码、重采样到 16kHz、
// 归一化后交给原生 ONNX Runtime 推理，返回逐帧音素概率；GOP 和分数聚合在 ai-score.js 里算。
// 不联网、不上传；结果存进录音记录 rec.ai（只存分数与音素，不存音频副本）。
let aiDictPromise = null;
let aiInvCache = null;
let aiImporting = false;
const AI_LOW_THRESHOLD = 0.8;

function getAiPlugin() {
  try {
    const cap = window.Capacitor;
    const plug = cap && cap.Plugins && cap.Plugins.AiScore;
    return plug || null;
  } catch (e) { return null; }
}

function loadAiDictionary() {
  const S = window.ShadowAiScore;
  if (!S) return Promise.reject(new Error('评分模块未加载'));
  if (window.SHADOW_AI_DICT && window.SHADOW_AI_DICT.length) {
    S.aiSetDictionary(window.SHADOW_AI_DICT);
    return Promise.resolve();
  }
  if (aiDictPromise) return aiDictPromise;
  aiDictPromise = new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = './js/ai-dict.js';
    sc.onload = () => {
      try { S.aiSetDictionary(window.SHADOW_AI_DICT); resolve(); }
      catch (e) { aiDictPromise = null; reject(e); }
    };
    sc.onerror = () => { aiDictPromise = null; reject(new Error('本地发音词典加载失败')); };
    document.head.appendChild(sc);
  });
  return aiDictPromise;
}

function getAiInventory() {
  if (!aiInvCache) aiInvCache = window.ShadowAiScore.aiCreateInventory(window.SHADOW_AI_MODEL.vocab);
  return aiInvCache;
}

async function readAiModelStatus() {
  const plugin = getAiPlugin();
  if (!plugin) return { hasPlugin: false, installed: false, compatible: false, runtimeAvailable: false };
  let raw = null;
  try { raw = await plugin.getStatus(); }
  catch (e) { return { hasPlugin: true, error: (e && e.message) ? e.message : String(e), installed: false, compatible: false, runtimeAvailable: false }; }
  const meta = window.SHADOW_AI_MODEL || {};
  const installed = !!(raw && raw.installed);
  const compatible = installed && raw.modelSha256 === meta.modelSha256 && raw.vocabSha256 === meta.vocabSha256;
  return {
    hasPlugin: true, installed, compatible,
    runtimeAvailable: !!(raw && raw.runtimeAvailable),
    importing: !!(raw && raw.importing),
    progress: raw ? (raw.progress | 0) : 0,
    phase: (raw && raw.phase) || '',
    sizeBytes: (raw && raw.sizeBytes) || 0,
    sessionLoaded: !!(raw && raw.sessionLoaded),
    raw
  };
}

async function syncAiDiagnostics() {
  const el = document.getElementById('ai-model-diag');
  if (!el) return;
  const plugin = getAiPlugin();
  if (!plugin || !plugin.getDiagnostics) { el.textContent = ''; return; }
  try {
    const d = await plugin.getDiagnostics();
    const parts = [];
    if (Number.isFinite(Number(d.totalPssKb))) parts.push(`当前内存 ${Math.round(Number(d.totalPssKb) / 1024)} MB`);
    if (Number.isFinite(Number(d.availMemMb))) parts.push(`系统可用 ${Math.round(Number(d.availMemMb))} MB`);
    if (d.sessionLoaded) parts.push(`模型已加载${d.lastLoadMs ? `（${Math.round(Number(d.lastLoadMs))}ms）` : ''}`);
    else parts.push('模型未加载（第一次评分时加载）');
    el.textContent = '本地推理状态：' + parts.join(' · ');
  } catch (e) { el.textContent = ''; }
}

async function syncAiSettingsUI() {
  const statusEl = document.getElementById('ai-model-status');
  const importBtn = document.getElementById('btn-ai-import');
  const delBtn = document.getElementById('btn-ai-delete');
  const diag = document.getElementById('ai-model-diag');
  if (!statusEl) return;
  const st = await readAiModelStatus();
  if (!st.hasPlugin) {
    statusEl.textContent = '仅 Android 可用';
    statusEl.classList.remove('on');
    if (importBtn) importBtn.disabled = true;
    if (delBtn) delBtn.style.display = 'none';
    if (diag) diag.textContent = '';
    return;
  }
  if (importBtn) importBtn.disabled = false;
  if (st.importing) {
    statusEl.textContent = `导入中 ${st.progress}%`;
    statusEl.classList.remove('on');
    if (delBtn) delBtn.style.display = 'none';
    if (diag) diag.textContent = '';
    return;
  }
  if (st.installed && st.compatible) {
    statusEl.textContent = `已安装 · ${Math.round(st.sizeBytes / 1048576)} MB`;
    statusEl.classList.add('on');
    if (importBtn) importBtn.textContent = '📦 重新导入模型包（.zip）';
    if (delBtn) delBtn.style.display = 'block';
    syncAiDiagnostics();
  } else if (st.installed && !st.compatible) {
    statusEl.textContent = '版本不匹配，请重新导入';
    statusEl.classList.remove('on');
    if (importBtn) importBtn.textContent = '📦 重新导入模型包（.zip）';
    if (delBtn) delBtn.style.display = 'block';
    if (diag) diag.textContent = '';
  } else {
    statusEl.textContent = st.error ? '检测失败' : '未安装';
    statusEl.classList.remove('on');
    if (importBtn) importBtn.textContent = '📦 导入模型包（.zip）';
    if (delBtn) delBtn.style.display = 'none';
    if (diag) diag.textContent = st.error ? String(st.error) : '';
  }
}

async function importAiModel() {
  const plugin = getAiPlugin();
  if (!plugin) { alert('AI 发音评分仅 Android 版支持'); return; }
  if (aiImporting) return;
  aiImporting = true;
  const statusEl = document.getElementById('ai-model-status');
  let poll = null;
  try {
    if (statusEl) { statusEl.textContent = '请选择模型包 .zip…'; statusEl.classList.remove('on'); }
    poll = setInterval(async () => {
      try {
        const st = await plugin.getStatus();
        if (st && st.importing && statusEl) statusEl.textContent = `导入中 ${st.progress | 0}%`;
      } catch (e) {}
    }, 400);
    const res = await plugin.importModel();
    clearInterval(poll); poll = null;
    if (!(res && res.cancelled)) alert('模型包导入成功，可以开始 AI 发音评分了');
  } catch (e) {
    if (poll) clearInterval(poll);
    alert('模型包导入失败：' + ((e && e.message) ? e.message : e));
  } finally {
    if (poll) clearInterval(poll);
    aiImporting = false;
    await syncAiSettingsUI();
  }
}

async function deleteAiModel() {
  const plugin = getAiPlugin();
  if (!plugin) return;
  if (!confirm('删除本地 AI 模型包？\n删除后需要重新导入才能继续评分；已经生成的评分结果会保留。')) return;
  try {
    await plugin.deleteModel();
    alert('已删除模型包');
  } catch (e) {
    alert('删除失败：' + ((e && e.message) ? e.message : e));
  }
  await syncAiSettingsUI();
}

function sentenceTextForRecord(rec) {
  if (!rec || !Number.isInteger(rec.sentenceIndex)) return '';
  const lyr = (typeof getLessonLyrics === 'function') ? getLessonLyrics() : null;
  const entries = (lyr && lyr.synced && Array.isArray(lyr.entries)) ? lyr.entries : [];
  const e = entries[rec.sentenceIndex];
  const text = (typeof e === 'string') ? e : (e && typeof e.text === 'string' ? e.text : '');
  return text && text.trim() ? text : '';
}

function aiWordChipHtml(w) {
  const esc = escHtml;
  if (!w || w.score === null || !Number.isFinite(Number(w.score))) {
    return `<span class="ai-word ai-band-none">${esc(w ? w.text : '')} <i>未收录</i></span>`;
  }
  const band = ShadowAiScore.aiScoreBand(Number(w.score));
  return `<span class="ai-word ai-band-${band}">${esc(w.text)} <b>${Math.round(Number(w.score))}</b></span>`;
}

function aiLowText(low) {
  const esc = escHtml;
  const pct = Math.round(low.probability * 100);
  if (low.alternative === ShadowAiScore.DELETED || low.alternative == null) {
    return `${esc(low.word)} 的 /${esc(low.phoneme)}/ 没发出来（约 ${pct}%）`;
  }
  if (low.alternative === ShadowAiScore.OTHER) {
    return `${esc(low.word)} 的 /${esc(low.phoneme)}/ 听不清（约 ${pct}%）`;
  }
  return `${esc(low.word)} 的 /${esc(low.phoneme)}/ 约 ${pct}%，听起来像 /${esc(low.alternative)}/`;
}

function aiDetailHtml(ai) {
  const esc = escHtml;
  const words = Array.isArray(ai.words) ? ai.words : [];
  const low = ShadowAiScore.aiLowPhonemes(ai, AI_LOW_THRESHOLD, 4);
  const wordsHtml = words.length
    ? `<div class="ai-words">${words.map(aiWordChipHtml).join('')}</div>`
    : '';
  const lowHtml = low.length
    ? `<div class="ai-low">可留意：${low.map(aiLowText).join('；')}</div>`
    : '<div class="ai-low ai-low-ok">各音素都在线，没有明显偏低的音素</div>';
  const meta = [];
  if (Number.isFinite(Number(ai.inferMs))) meta.push(`本地推理 ${Math.round(Number(ai.inferMs))}ms`);
  if (Number(ai.loadMs) > 0) meta.push(`首次加载模型 ${Math.round(Number(ai.loadMs))}ms`);
  meta.push('0.8 以下才提示，仅供参考');
  return wordsHtml + lowHtml + `<div class="ai-meta">${esc(meta.join(' · '))}</div>`;
}

function toggleAiDetail(id) {
  const det = document.getElementById(`ai-detail-${id}`);
  const sum = document.getElementById(`ai-sum-${id}`);
  if (!det) return;
  const show = det.classList.contains('hidden');
  det.classList.toggle('hidden', !show);
  if (sum) sum.setAttribute('aria-expanded', String(show));
}

async function openAiDetail(id) {
  const det = document.getElementById(`ai-detail-${id}`);
  const sum = document.getElementById(`ai-sum-${id}`);
  if (!det) return;
  det.classList.remove('hidden');
  if (sum) sum.setAttribute('aria-expanded', 'true');
  try { det.scrollIntoView({ block: 'center' }); } catch (e) {}
}

function restoreAiBtn(id) {
  const btn = document.getElementById(`ai-btn-${id}`);
  if (btn) { btn.disabled = false; btn.textContent = '✨ AI 发音评分'; }
}

async function decodeRecordingTo16k(blob) {
  const ab = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('当前环境不支持音频解码');
  let ctx = null, decoded = null;
  try {
    ctx = new AC({ sampleRate: 16000 });
    decoded = await ctx.decodeAudioData(ab.slice(0));
  } catch (e) {
    if (ctx) { try { ctx.close(); } catch (_) {} }
    ctx = null;
  }
  if (!decoded) {
    try {
      ctx = new AC();
      decoded = await ctx.decodeAudioData(ab.slice(0));
    } catch (e2) {
      if (ctx) { try { ctx.close(); } catch (_) {} }
      throw new Error('无法解码这条录音');
    }
  }
  const rate = decoded.sampleRate;
  const channels = [];
  for (let c = 0; c < decoded.numberOfChannels; c++) channels.push(decoded.getChannelData(c));
  try { ctx.close(); } catch (e) {}
  const mono = ShadowAiScore.aiMixAndResample(channels, rate, 16000);
  return ShadowAiScore.aiNormalizeLoudness(mono);
}

async function computeAiScore(rec, text, plugin) {
  await loadAiDictionary();
  const S = ShadowAiScore;
  const tokens = S.aiTokenize(text);
  if (!tokens.length) throw new Error('这句话里没有可评分的英文单词');
  if (tokens.length > 60) throw new Error('这句话太长（超过 60 个词），暂不支持单句评分');
  const mono = await decodeRecordingTo16k(rec.blob);
  if (mono.length < 3200) throw new Error('录音太短（至少 0.2 秒）');
  if (mono.length > 16000 * 60) throw new Error('单条录音超过 60 秒，暂不支持评分');
  const pcmB64 = S.aiPcmToBase64(mono);
  const resp = await plugin.score({ pcmBase64: pcmB64 });
  if (!resp || !resp.logProbs) throw new Error('本地推理没有返回结果');
  const V = resp.vocab | 0, T = resp.frames | 0;
  if (V !== Object.keys(window.SHADOW_AI_MODEL.vocab).length || T <= 0) throw new Error('模型输出维度异常');
  const lp = S.aiBase64ToFloat32(resp.logProbs);
  if (lp.length !== T * V) throw new Error('模型输出长度异常');
  const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  const raw = S.aiAnalyse(tokens, lp, T, V, window.SHADOW_AI_MODEL.vocab, getAiInventory());
  const jsMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
  if (!raw || !raw.words.some(w => w.score !== null)) throw new Error('这段录音没检测到可评分的语音');
  const words = raw.words.map(w => ({
    text: w.text,
    score: (w.score === null) ? null : Math.round(w.score * 10) / 10,
    phonemes: w.phonemes.map(p => ({
      phoneme: p.phoneme,
      probability: Math.round(p.probability * 1000) / 1000,
      gop: Math.round(p.gop * 1000) / 1000,
      alternative: p.alternative
    }))
  }));
  return {
    v: 1,
    score: Math.round(raw.sentenceScore * 10) / 10,
    phoneMean: Math.round(raw.phoneMean * 10) / 10,
    words,
    inferMs: Number(resp.inferMs) || 0,
    loadMs: Number(resp.loadMs) || 0,
    elapsedMs: Number(resp.elapsedMs) || 0,
    jsMs,
    time: Date.now()
  };
}

async function scoreRecordAi(id) {
  const rec = recordById.get(id);
  if (!rec || !(rec.blob instanceof Blob)) return;
  const btn = document.getElementById(`ai-btn-${id}`);
  if (btn && btn.disabled) return;
  const text = sentenceTextForRecord(rec);
  if (!text) { alert('这一条没有对应的句子文本，无法评分'); return; }
  const plugin = getAiPlugin();
  if (!plugin) { alert('AI 发音评分仅 Android 版支持'); return; }
  if (btn) { btn.disabled = true; btn.textContent = '⏳ AI 评分中…'; }
  try {
    const st = await readAiModelStatus();
    if (!st.installed) {
      alert('还没有安装 AI 模型包。\n请先到「设置 → AI 发音评分」导入模型包（约 339MB，完全离线）。');
      restoreAiBtn(id); return;
    }
    if (!st.compatible) {
      alert('AI 模型包版本不匹配，请到「设置 → AI 发音评分」重新导入。');
      restoreAiBtn(id); return;
    }
    if (!st.runtimeAvailable) {
      alert('当前设备不支持本地 AI 推理（缺少对应 CPU 架构的运行库）。');
      restoreAiBtn(id); return;
    }
    const result = await computeAiScore(rec, text, plugin);
    const updated = Object.assign({}, rec, { ai: result });
    await putRecord(updated);
    recordById.set(id, updated);
    await renderPractice();
    if (!document.getElementById(`ai-detail-${id}`)) {
      showAllRecords = true;
      await renderPractice();
    }
    await openAiDetail(id);
  } catch (e) {
    alert('AI 评分失败：' + ((e && e.message) ? e.message : e));
    restoreAiBtn(id);
  }
}

// ========== 录音 / 回放波形 ==========
// 录音时：用 AnalyserNode 按固定时间片采峰值，画在 #record-wave 上（只保留固定数量点，长录音不涨内存）。
// 回放时：画在正在播放的那条录音行里；新录音直接用保存的 peaks，旧录音没有 peaks 时按需补算（仅限小文件）。
const WAVE_LIVE_BARS = 72;                   // 实时画布显示的柱数（只画最近一段）
const WAVE_ROW_BUCKETS = 96;                 // 回放画布的柱数 / 旧录音补算桶数
const WAVE_OLD_MAX_BYTES = 5 * 1024 * 1024;  // 旧录音超过 5MB 不补算，避免长音频解码占用内存
let liveWave = null;                         // 当前正在采集的实时波形状态
const recordPeaksCache = new Map();          // 旧录音补算出的峰值缓存（有上限）

function waveColors() {
  const cs = getComputedStyle(document.documentElement);
  return {
    accent: cs.getPropertyValue('--accent-text').trim() || '#c2740a',
    dim: cs.getPropertyValue('--text-faint').trim() || '#94a3b8'
  };
}

function clearWaveCanvas(canvas) {
  if (!canvas) return;
  try {
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  } catch (e) {}
}

function drawWaveBars(canvas, peaks, progress) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 1) return;   // 还没显示出来（hidden）时不用画
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(rect.width * dpr));
  const H = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  const arr = (Array.isArray(peaks) && peaks.length) ? peaks : [];
  if (!arr.length) return;
  const colors = waveColors();
  const n = arr.length;
  const step = W / n;
  const bw = Math.max(1, step * 0.62);
  const pad = Math.max(1 * dpr, H * 0.08);
  const maxH = Math.max(1, H - pad * 2);
  const pr = Math.max(0, Math.min(1, Number(progress) || 0));
  for (let i = 0; i < n; i++) {
    const v = Math.max(0, Math.min(1, Number(arr[i]) || 0));
    const h = Math.max(2 * dpr, Math.min(maxH, v * maxH));
    const x = i * step + (step - bw) / 2;
    const y = (H - h) / 2;
    const played = pr >= 1 || (pr > 0 && (i + 0.5) / n <= pr);
    ctx.globalAlpha = played ? 1 : 0.45;
    ctx.fillStyle = played ? colors.accent : colors.dim;
    ctx.fillRect(x, y, bw, h);
  }
  ctx.globalAlpha = 1;
}

function drawLiveWave(canvas, peaks) {
  if (!canvas || !peaks || !peaks.length) {
    clearWaveCanvas(canvas);
    return;
  }
  const shown = peaks.slice(-WAVE_LIVE_BARS);
  let mx = 0.02;
  shown.forEach(v => { if (v > mx) mx = v; });
  drawWaveBars(canvas, shown.map(v => Math.min(1, v / mx)), 1);
}

function startLiveWaveCapture(stream) {
  if (liveWave) stopLiveWaveCapture();
  const canvas = document.getElementById('record-wave');
  if (!canvas || !stream) return null;
  let ctx = null, source = null, analyser = null;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
  } catch (e) {
    try { source && source.disconnect(); } catch (e2) {}
    try { ctx && ctx.close(); } catch (e2) {}
    return null;
  }
  const st = {
    ctx, source, analyser,
    data: new Uint8Array(analyser.fftSize),
    peaks: [], timer: null, canvas
  };
  liveWave = st;
  canvas.classList.remove('hidden');
  const sample = () => {
    if (liveWave !== st) return;
    try {
      analyser.getByteTimeDomainData(st.data);
      let peak = 0;
      for (let i = 0; i < st.data.length; i++) {
        const v = Math.abs(st.data[i] - 128) / 128;
        if (v > peak) peak = v;
      }
      st.peaks = appendWavePeak(st.peaks, peak, WAVE_MAX_BUCKETS);
      drawLiveWave(canvas, st.peaks);
    } catch (e) {}
  };
  sample();
  st.timer = setInterval(sample, 50);
  try { Promise.resolve(ctx.resume()).catch(() => {}); } catch (e) {}
  return st;
}

// 停止采集并返回归一化峰值数组；传 expected 时只会停自己那一次采集（避免旧回调误停新录音）
function stopLiveWaveCapture(expected) {
  const st = liveWave;
  if (!st) return null;
  if (expected !== undefined && st !== expected) return null;
  liveWave = null;
  if (st.timer) clearInterval(st.timer);
  try { st.source && st.source.disconnect(); } catch (e) {}
  try { st.analyser && st.analyser.disconnect(); } catch (e) {}
  try { st.ctx && st.ctx.close(); } catch (e) {}
  const peaks = normalizeWavePeaks(st.peaks, WAVE_MAX_BUCKETS);
  if (st.canvas) {
    st.canvas.classList.add('hidden');
    clearWaveCanvas(st.canvas);
  }
  return peaks;
}

function hideRecordWave() {
  const canvas = document.getElementById('record-wave');
  if (canvas) {
    canvas.classList.add('hidden');
    clearWaveCanvas(canvas);
  }
}

// --- 回放波形（画在正在播放的录音行里）---
let playWaveTimer = null;
let playWaveCanvas = null;
let playWavePeaks = null;
let playWaveRecId = null;

function cacheRecordPeaks(id, peaks) {
  if (!peaks || !peaks.length) return;
  recordPeaksCache.set(id, peaks);
  if (recordPeaksCache.size > 120) {
    const oldest = recordPeaksCache.keys().next().value;
    recordPeaksCache.delete(oldest);
  }
}

function clearPlayWave() {
  if (playWaveTimer) { clearInterval(playWaveTimer); playWaveTimer = null; }
  document.querySelectorAll('.rec-wave-wrap').forEach(el => el.remove());
  playWaveCanvas = null;
  playWavePeaks = null;
  playWaveRecId = null;
}

function drawPlayWaveProgress() {
  if (!playWaveCanvas || !playWavePeaks || !playAudio || playWaveRecId !== playingId) return;
  if (!playWaveCanvas.isConnected) { clearPlayWave(); return; }
  const dur = Number(playAudio.duration);
  const cur = Number(playAudio.currentTime) || 0;
  let prog = 0;
  if (Number.isFinite(dur) && dur > 0) {
    const s = playTrim ? dur * playTrim.start : 0;
    const e = playTrim ? dur * playTrim.end : dur;
    prog = e > s ? Math.max(0, Math.min(1, (cur - s) / (e - s))) : 0;
  }
  drawWaveBars(playWaveCanvas, playWavePeaks, prog);
}

function attachPlayWave(recId, peaks) {
  if (playingId !== recId) return;
  const row = document.getElementById(`rec-${recId}`);
  if (!row) return;
  clearPlayWave();
  const p = normalizeWavePeaks(peaks, WAVE_ROW_BUCKETS);
  if (!p.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'rec-wave-wrap';
  const canvas = document.createElement('canvas');
  canvas.className = 'rec-wave-canvas';
  canvas.setAttribute('aria-label', '录音波形');
  wrap.appendChild(canvas);
  row.appendChild(wrap);
  playWaveCanvas = canvas;
  playWavePeaks = p;
  playWaveRecId = recId;
  drawPlayWaveProgress();
  playWaveTimer = setInterval(drawPlayWaveProgress, 100);
}

async function computeOldRecordPeaks(blob) {
  if (!(blob instanceof Blob) || !blob.size || blob.size > WAVE_OLD_MAX_BYTES) return null;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  let ctx = null;
  try {
    ctx = new AC();
    const buf = await blob.arrayBuffer();
    const audioBuf = await ctx.decodeAudioData(buf);
    if (!audioBuf || !audioBuf.numberOfChannels) return null;
    return wavePeaksFromSamples(audioBuf.getChannelData(0), WAVE_ROW_BUCKETS);
  } catch (e) {
    return null;
  } finally {
    try { ctx && ctx.close(); } catch (e) {}
  }
}

function showRecordPeaksWave(rec) {
  const trim = recordTrimRange(rec);
  const saved = rec.peaks && rec.peaks.length ? trimmedWavePeaks(rec.peaks, trim, WAVE_ROW_BUCKETS) : [];
  if (saved.length) { attachPlayWave(rec.id, saved); return; }
  const cached = recordPeaksCache.get(rec.id);
  if (cached && cached.length) {
    const sub = trimmedWavePeaks(cached, trim, WAVE_ROW_BUCKETS);
    if (sub.length) { attachPlayWave(rec.id, sub); return; }
  }
  if (!(rec.blob instanceof Blob)) return;
  computeOldRecordPeaks(rec.blob).then(peaks => {
    if (!peaks || !peaks.length) return;
    cacheRecordPeaks(rec.id, peaks);
    if (playingId === rec.id) {
      const sub = trimmedWavePeaks(peaks, trim, WAVE_ROW_BUCKETS);
      if (sub.length) attachPlayWave(rec.id, sub);
    }
  }).catch(() => {});
}

// ========== 录音 ==========
async function toggleRecord() {
  if (isRecording) {
    stopRecord();
    return;
  }
  if (autoShadowOn) return;   // 自动跟读进行中：先点「停止自动跟读」

  // 首次使用麦克风前先说明用途；系统权限弹窗在这之后、真正使用时才出现
  let micExplained = false;
  try { micExplained = localStorage.getItem('shadow_mic_explained') === '1'; } catch (e) {}
  if (!micExplained) {
    if (!confirm('录音需要使用麦克风。\n仅用于录制你的跟读练习，录音只保存在本机，不会上传。\n\n点“确定”后，系统会请求麦克风权限。')) return;
    try { localStorage.setItem('shadow_mic_explained', '1'); } catch (e) {}
  }

  if (altOn) stopAlternate();   // 录音与交替播放互斥

  try {
    // 回声消除：只录人声，去掉扬声器播的原声（解决断断续续）
    const constraints = {
      audio: {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true },
        autoGainControl: { ideal: true },
        channelCount: { ideal: 1 }
      }
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    // Opus 编码，音质更好
    let mimeType = '';
    for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']) {
      if (MediaRecorder.isTypeSupported(t)) { mimeType = t; break; }
    }
    mediaRecorder = mimeType
      ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128000 })
      : new MediaRecorder(stream);
    audioChunks = [];
    let waveState = null;

    mediaRecorder.ondataavailable = e => audioChunks.push(e.data);

    // 麦克风被系统掐断（如息屏/后台）时，立即保存已录部分，别全丢
    mediaRecorder.onerror = () => {
      if (isRecording) stopRecord();
    };

    mediaRecorder.onstop = async () => {
      const peaks = waveState ? stopLiveWaveCapture(waveState) : null;   // 顺带停掉实时波形采集
      // 按实际录制格式保存（WebView 可能回落成 audio/mp4），不要写死 webm
      const mimeType = (mediaRecorder && mediaRecorder.mimeType) || 'audio/webm';
      const blob = new Blob(audioChunks, { type: mimeType });
      const duration = (Date.now() - recordStartTime) / 1000;

      const records = await getRecordsByLesson(currentLesson.id);
      const record = {
        lessonId: currentLesson.id,
        // 删除过记录后 length+1 会和已有序号重复，这里取当前最大序号 +1
        attempt: records.reduce((m, r) => Math.max(m, r.attempt || 0), 0) + 1,
        blob: blob,
        duration: duration,
        time: Date.now()
      };
      if (peaks && peaks.length) record.peaks = peaks;   // 保存波形峰值（固定长度，不随录音时长增长）
      applyTrimToRecord(record, detectRecordTrim(peaks));   // 去首尾静音：只存裁剪比例，不改录音文件

      await addRecord(record);
      stream.getTracks().forEach(t => t.stop());

      alert(`第${record.attempt}次练习已保存！`);
      await renderPractice();
      if (shadowMode === 'last') await applyShadowSource();  // 自动换成刚录的这一遍
      // 录音结束：刷新面板和提示条
      renderTextPanel();
    };

    // 开始录音
    mediaRecorder.start();
    isRecording = true;
    recordStartTime = Date.now();
    waveState = startLiveWaveCapture(stream);   // 实时波形（拿不到 AudioContext 时自动降级为不显示）
    stopLoopWatch();     // 录音期间单句循环暂停：原声要整段播完才能自动停录音
    stopABWatch();       // A-B 循环同样暂停
    updateLoopUI();
    updateABUI();
    updateAltUI();       // 录音期间交替按钮置灰
    updateAutoUI();      // 录音期间自动跟读按钮置灰

    // 录音期间保持屏幕常亮（防止约1分钟息屏把录音掐断）
    const nat = getNativeUtils();
    if (nat) { try { Promise.resolve(nat.keepAwake()).catch(() => {}); } catch (e) {} }

    // 播放原声（跟读自己的录音时从去静音后的起点开始）
    const audio = document.getElementById('audio');
    {
      const startFrac = (shadowMode !== 'original' && mainTrim) ? mainTrim.start : 0;
      const dNow = Number(audio.duration);
      audio.currentTime = (startFrac > 0 && Number.isFinite(dNow) && dNow > 0) ? dNow * startFrac : 0;
    }
    applySpeed();
    // 播放结束2秒后自动停止录音（随时可手动按停止）
    audio.onended = () => {
      if (isRecording) {
        recordAutoStopTimer = setTimeout(() => {
          if (isRecording) stopRecord();
        }, 2000);
      }
    };
    audio.play();

    // 录音时不隐藏生词/歌词：打开着的面板继续显示（歌词继续同步），并显示“录音中”提示条
    renderTextPanel();
    onRecordStartTexts();

    // UI
    const btn = document.getElementById('btn-record');
    btn.textContent = '■ 停止录音';
    btn.classList.add('recording');

    const timeEl = document.getElementById('record-time');
    timeEl.style.display = 'block';
    recordTimer = setInterval(() => {
      const sec = Math.floor((Date.now() - recordStartTime) / 1000);
      timeEl.textContent = formatTime(sec);
    }, 1000);

  } catch (e) {
    alert('录音失败: ' + e.message);
  }
}

function stopRecord() {
  if (mediaRecorder && isRecording) {
    try { mediaRecorder.stop(); } catch (e) { /* 已自动停止，忽略 */ }
    isRecording = false;
    const nat = getNativeUtils();
    if (nat) { try { Promise.resolve(nat.allowSleep()).catch(() => {}); } catch (e) {} }
    clearInterval(recordTimer);
    if (recordAutoStopTimer) { clearTimeout(recordAutoStopTimer); recordAutoStopTimer = null; }
    updateLoopUI();      // 录音结束后恢复单句循环按钮
    updateABUI();        // 恢复 A-B 区间按钮
    updateAltUI();       // 恢复交替播放按钮
    updateAutoUI();      // 恢复自动跟读按钮

    document.getElementById('btn-record').textContent = '● 开始录音';
    document.getElementById('btn-record').classList.remove('recording');
    document.getElementById('record-time').style.display = 'none';
    document.getElementById('audio').pause();
    renderTextPanel();   // 立刻去掉“录音中”提示条（保存录音时会先弹提示，不等它）
  }
}

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ========== 原生保存通道（存到手机 Download/影子100/） ==========
function getNativeUtils() {
  try {
    return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.NativeUtils) || null;
  } catch (e) { return null; }
}

function blobToBase64(blob) {
  return new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => {
      const u8 = new Uint8Array(r.result);
      let s = '';
      const STEP = 0x8000; // 每次转 32KB，避免栈溢出
      for (let i = 0; i < u8.length; i += STEP) {
        s += String.fromCharCode.apply(null, u8.subarray(i, i + STEP));
      }
      ok(btoa(s));
    };
    r.onerror = no;
    r.readAsArrayBuffer(blob);
  });
}

// 保存 blob：有原生插件→写进 Download/影子100/，返回完整路径；
// 没有（浏览器打开）→回退老下载方式，返回 null
async function nativeSaveBlob(blob, filename, mimeType) {
  const nat = getNativeUtils();
  if (!nat) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 1000);
    return null;
  }
  await nat.saveBegin({ filename, mimeType: mimeType || blob.type || 'application/octet-stream' });
  const CHUNK = 512 * 1024; // 512KB 一块
  for (let off = 0; off < blob.size; off += CHUNK) {
    const b64 = await blobToBase64(blob.slice(off, off + CHUNK));
    await nat.saveChunk({ base64: b64 });
  }
  const done = await nat.saveEnd();
  return done && done.path;
}

// ========== 录音操作（单实例播放器） ==========
let playAudio = null;      // 当前播放的 Audio 对象
let playUrl = null;        // 当前播放使用的 blob URL，停止时释放
let playingId = null;      // 正在播放的记录 id
let playTrim = null;       // 正在播放录音的去静音区间（比例 0..1）

function resetPlayUI() {
  // 所有按钮复位 ▶，所有行去掉高亮
  document.querySelectorAll('.record-item').forEach(el => el.classList.remove('playing'));
  document.querySelectorAll('[id^="play-btn-"]').forEach(el => { el.textContent = '▶'; el.classList.remove('playing'); });
  playingId = null;
}

function stopPlayback() {
  if (playAudio) {
    playAudio.pause();
    playAudio.currentTime = 0;
    playAudio = null;
  }
  if (playUrl) {
    try { URL.revokeObjectURL(playUrl); } catch (e) {}
    playUrl = null;
  }
  playTrim = null;
  clearPlayWave();
  resetPlayUI();
}

async function togglePlayRecord(id) {
  if (autoShadowOn) stopAutoShadow('自动跟读已停止');
  if (altOn) stopAlternate();   // 手动播放某条录音：停止交替
  // 正在播放的就是它 -> 停止
  if (playingId === id) {
    stopPlayback();
    return;
  }

  // 换曲目：先停掉前一个（自动暂停）
  stopPlayback();

  const records = await getRecordsByLesson(currentLesson.id);
  const rec = records.find(r => r.id === id);
  if (!rec || !rec.blob) return;

  playUrl = URL.createObjectURL(rec.blob);
  playAudio = new Audio(playUrl);
  playingId = id;
  playTrim = recordTrimRange(rec);

  // 高亮当前行 + 按钮变 ⏸
  const row = document.getElementById(`rec-${id}`);
  const btn = document.getElementById(`play-btn-${id}`);
  if (row) row.classList.add('playing');
  if (btn) { btn.textContent = '⏸'; btn.classList.add('playing'); }
  showRecordPeaksWave(rec);   // 有保存的峰值直接画；旧录音按需补算（只画去静音后保留段）

  // 去首尾静音：跳到保留段起点，播到保留段终点即停
  playAudio.onloadedmetadata = () => {
    if (!playAudio || !playTrim) return;
    const d = Number(playAudio.duration);
    if (Number.isFinite(d) && d > 0) {
      try { playAudio.currentTime = d * playTrim.start; } catch (e) {}
    }
  };
  playAudio.ontimeupdate = () => {
    if (!playAudio || !playTrim) return;
    const d = Number(playAudio.duration);
    if (!Number.isFinite(d) || d <= 0) return;
    if ((playAudio.currentTime || 0) >= d * playTrim.end - 0.02) stopPlayback();
  };
  playAudio.onended = stopPlayback;
  playAudio.onerror = stopPlayback;
  Promise.resolve(playAudio.play()).catch(() => {});   // 快速点暂停时 play() 会被打断，忽略这个拒绝
}

async function downloadRecord(id) {
  const records = await getRecordsByLesson(currentLesson.id);
  const rec = records.find(r => r.id === id);
  if (rec && rec.blob) {
    try {
      // 兼容旧记录（可能是 webm）；新记录按实际 blob 类型取扩展名
      const ext = ((rec.blob.type || '').split('/')[1] || 'webm').split(';')[0];
      const fname = `${currentLesson.title || '练习'}-第${rec.attempt}次.${ext}`;
      const path = await nativeSaveBlob(rec.blob, fname, rec.blob.type || 'audio/webm');
      if (path) alert(`已保存到：${path}`);
    } catch (e) {
      alert('保存失败: ' + (e && e.message ? e.message : e));
    }
  }
}

async function delRecord(id) {
  if (!confirm('确定删除？')) return;
  if (autoShadowOn) stopAutoShadow('自动跟读已停止');
  if (altOn) stopAlternate();
  if (playingId === id) stopPlayback();   // 正在回放的这一遍被删：先停止播放
  await deleteRecord(id);
  if (shadowMode !== 'original') await applyShadowSource();   // 母本被删则自动回退
  await renderPractice();
  updateShadowUI();
}

// ========== 导入（累加式批量队列） ==========
let audioQueue = [];   // [{name, file}]

function setupImport() {
  const audioInput = document.getElementById('audio-input');

  // 只认音频文件
  const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|opus|flac|amr|webm|mp4)$/i;

  const addFiles = files => {
    let audioAdded = 0, skipped = 0;
    for (const f of files) {
      if (AUDIO_EXT.test(f.name) || (f.type && f.type.startsWith('audio/'))) {
        if (!audioQueue.some(q => q.name === f.name && q.file.size === f.size)) {
          audioQueue.push({ name: f.name, file: f });
          audioAdded++;
        }
      } else {
        skipped++;
      }
    }
    if (skipped) alert(`已跳过 ${skipped} 个不支持的文件（只支持音频）`);
    renderQueue();
  };

  audioInput.onchange = () => { addFiles(audioInput.files); audioInput.value = ''; };
  setupBackup();
}

function removeQueueItem(type, name) {
  audioQueue = audioQueue.filter(q => q.name !== name);
  renderQueue();
}

function clearQueue() {
  audioQueue = [];
  renderQueue();
}

function renderQueue() {
  const queue = document.getElementById('import-queue');
  const clearBtn = document.getElementById('btn-clear-queue');
  const importBtn = document.getElementById('btn-import');

  let html = '';
  if (audioQueue.length) {
    html += `<div class="queue-title">🎵 音频清单（${audioQueue.length}）</div>`;
    audioQueue.forEach(q => {
      const size = q.file ? (q.file.size / 1024 / 1024).toFixed(1) + 'M' : ((q.size || 0) / 1024 / 1024).toFixed(1) + 'M';
      html += `<div class="queue-item">
        <span class="q-name">${escHtml(q.name)}</span>
        <span class="q-size">${size}</span>
        <button class="q-del" data-name="${escHtml(q.name)}" onclick="removeQueueItem('audio', this.dataset.name)">✕</button>
      </div>`;
    });
  }

  queue.innerHTML = html;
  clearBtn.style.display = audioQueue.length ? 'block' : 'none';
  importBtn.disabled = audioQueue.length === 0;
  importBtn.textContent = audioQueue.length ? `确认导入（${audioQueue.length} 个音频）` : '确认导入';
}

function renderCategoryOptions() {
  const select = document.getElementById('import-category');
  getAllCategories().then(cats => {
    cats.sort((a, b) => a.time - b.time);
    select.innerHTML =
      `<option value="__new__">➕ 新建分类…</option>` +
      cats.map(c => `<option value="${c.id}" ${c.name === DEFAULT_CATEGORY ? 'selected' : ''}>${escHtml(c.name)}</option>`).join('');
    // 默认选中「新建分类」时显示输入框
    toggleNewCategoryBox();
  });
  select.onchange = toggleNewCategoryBox;
}

function toggleNewCategoryBox() {
  const select = document.getElementById('import-category');
  const box = document.getElementById('new-category-box');
  if (select.value === '__new__') {
    box.style.display = 'block';
  } else {
    box.style.display = 'none';
  }
}

// 文件名去扩展名
function baseName(name) {
  return name.replace(/\.[^.]+$/, '');
}

async function doImport() {
  if (audioQueue.length === 0) return;

  // 确定分类
  const select = document.getElementById('import-category');
  let catId;
  if (select.value === '__new__') {
    const name = document.getElementById('new-category').value.trim();
    if (!name) { alert('请输入新分类名称'); return; }
    const cat = await ensureCategory(name);
    catId = cat.id;
  } else {
    catId = parseInt(select.value);
  }

  // 导入中状态
  const btn = document.getElementById('btn-import');
  btn.disabled = true;
  btn.textContent = '导入中…';

  try {
    // 与一键 ZIP 导入共用同一套去重规则：同名已有语音跳过，课程在但缺语音则只补回
    const existing = await getLessonsByCategory(catId);
    const plan = planAudioImport(audioQueue.map(q => q.name), existing);
    let added = 0, fixed = 0, skipped = 0;
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i], aq = audioQueue[i];
      btn.textContent = `导入中… ${i + 1}/${plan.length}`;
      if (p.dup) { skipped++; continue; }
      if (p.fix) {
        await saveLessonAudio(p.fixId, aq.file);
        fixed++;
        continue;
      }
      await addLesson({
        categoryId: catId,
        book: 1,
        lesson: p.lesson,
        title: p.title,
        subtitle: '',
        lyrics: null,
        audioBlob: aq.file || null,
        audioUri: aq.uri || null,
        time: Date.now()
      });
      added++;
    }
    const msg = (added || fixed)
      ? `已导入 ${added} 个课程` + (fixed ? `，补回 ${fixed} 个语音` : '') + (skipped ? `，跳过 ${skipped} 个重复` : '')
      : `没有新增：${skipped} 个音频已存在（同名已有语音自动跳过）`;
    alert(msg);
  } catch (e) {
    alert('导入失败：' + ((e && e.message) ? e.message : e));
  } finally {
    btn.disabled = false;
    renderQueue();
  }

  // 清空队列并返回
  clearQueue();
  document.getElementById('new-category').value = '';
  goHome();
}

// ========== 备份 / 换机迁移 ==========
function setupBackup() {
  const input = document.getElementById('backup-input');
  if (!input) return;
  input.onchange = async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    if (!confirm('导入备份会覆盖现有全部数据（分类、课程、录音），确定继续？')) return;
    try {
      const zip = await JSZip.loadAsync(file);
      const dataFile = zip.file('backup.json');
      if (!dataFile) { alert('这不是有效的备份文件（缺少 backup.json）'); return; }
      const data = JSON.parse(await dataFile.async('string'));
      const invalid = validateBackup(data);
      if (invalid) { alert('这不是有效的备份文件：' + invalid); return; }

      await clearAll();
      for (const cat of data.categories || []) await putCategory(cat);
      let noAudio = 0;
      for (const lesson of data.lessons || []) {
        if (!(lesson.audioBlob instanceof Blob)) lesson.audioBlob = null;   // 旧备份里是无意义的 {}
        if (!lesson.audioBlob && !lesson.audioUri) noAudio++;
        await putLesson(lesson);
      }
      // 录音文件在 records/ 目录下，按文件名回填 blob
      const recObjs = [];
      for (const rec of data.records || []) {
        if (rec.blobFile) {
          const f = zip.file('records/' + rec.blobFile);
          if (f) rec.blob = await f.async('blob');
        }
        delete rec.blobFile;
        recObjs.push(rec);
      }
      for (const rec of recObjs) await putRecord(rec);

      alert(`导入完成：${data.categories.length} 个分类、${data.lessons.length} 个课程、${recObjs.length} 条录音`
        + (noAudio ? `\n\n其中 ${noAudio} 个课程没有语音（备份不含课程语音）。\n请回首页点「一键导入压缩包」重新导入语音，同名的会自动补回。` : ''));
      goHome();
    } catch (e) {
      alert('导入失败: ' + e.message);
    }
  };
}

// ========== 流式 ZIP 导出（低内存） ==========
// 旧实现把所有录音 Blob 和整份 zip 一次性塞进 JSZip.generateAsync({type:'blob'})，
// 录音多时内存峰值≈全部录音体积 + 压缩缓冲，中低端机容易 OOM。
// 现改为逐条从 IndexedDB 分页读取、按 256KB 分块流式写入输出：
// 原生端 saveBegin/saveChunk/saveEnd 分块落盘，浏览器端收集块后触发下载。
async function streamZipExport(filename, writeFn) {
  const nat = getNativeUtils();
  const Z = window.ShadowZipStream;
  if (!Z) throw new Error('流式打包模块未加载');
  if (nat) {
    await nat.saveBegin({ filename, mimeType: 'application/zip' });
    const writer = Z.createZipStreamWriter(async u8 => {
      await nat.saveChunk({ base64: Z.bytesToBase64(u8) });
    });
    try {
      await writeFn(writer);
      await writer.finish();
      const done = await nat.saveEnd();
      return { path: done && done.path, native: true };
    } catch (e) {
      try { await nat.saveAbort(); } catch (_) {}
      throw e;
    }
  }
  const parts = [];
  const writer = Z.createZipStreamWriter(u8 => { parts.push(new Uint8Array(u8)); });
  await writeFn(writer);
  await writer.finish();
  const blob = new Blob(parts, { type: 'application/zip' });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 1000);
  return { path: null, native: false };
}

async function exportBackup() {
  if (!confirm('把全部分类、课程和录音打包成一个 zip 文件？\n（录音多的话需要一点时间）\n\n注意：课程的语音文件不包含在备份里（体积太大）。换机后请用「一键导入压缩包」重新导入语音，同名的会自动补回；歌词、生词、录音和统计都会随备份恢复。')) return;
  try {
    const { categories, lessons } = await getBackupMetadata();
    const first = await getRecordsPage(null, 1);
    if (!categories.length && !lessons.length && !first.length) { alert('还没有任何数据可备份'); return; }

    const data = { version: 1, exportTime: Date.now(), categories, lessons, records: [] };
    let n = 0;
    const d = new Date();
    const pad = x => String(x).padStart(2, '0');
    const fname = `影子100备份_${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}.zip`;
    const res = await streamZipExport(fname, async writer => {
      const PAGE = 4;
      let afterId = null;
      while (true) {
        const batch = await getRecordsPage(afterId, PAGE);
        if (!batch.length) break;
        for (const rec of batch) {
          const item = { ...rec };
          if (item.blob instanceof Blob) {
            const ext = (item.blob.type.split('/')[1] || 'webm').split(';')[0];
            const bf = `rec_${item.id}.${ext}`;
            await writer.addBlob('records/' + bf, item.blob);
            item.blobFile = bf;
            delete item.blob;  // blob不能JSON序列化
            n++;
          }
          data.records.push(item);
        }
        afterId = batch[batch.length - 1].id;
        if (batch.length < PAGE) break;
      }
      await writer.addText('backup.json', JSON.stringify(data));
    });
    alert(`备份完成：${categories.length} 个分类、${lessons.length} 个课程、${n} 条录音` + (res.path ? `\n已保存到：${res.path}` : '') + '\n（课程语音不在备份里，换机后用「一键导入压缩包」重新导入即可）');
  } catch (e) {
    alert('备份失败: ' + e.message);
  }
}

function importBackup() {
  document.getElementById('backup-input').click();
}

// ========== 导出录音文件并释放空间（保留统计历史）==========
// 把所有练习录音打包导出成音频文件，然后清掉App内的音频数据（最占空间的部分），
// 只保留 attempt/time/duration 等信息，所以统计页的坚持天数/连续天数/累计时长完全不变。
async function exportRecordingsAndFree() {
  const PAGE = 4;
  // 先分页统计条数，不在内存里保留全部录音对象
  let total = 0;
  let scanId = null;
  while (true) {
    const batch = await getRecordsPage(scanId, PAGE);
    if (!batch.length) break;
    for (const r of batch) if (r.blob instanceof Blob) total++;
    scanId = batch[batch.length - 1].id;
    if (batch.length < PAGE) break;
  }

  if (!total) {
    alert('没有可导出的录音文件（可能已经导出过，或者还没有录音）');
    return;
  }

  if (!confirm(
    `共 ${total} 条练习录音含有音频文件。\n` +
    `将导出为音频文件保存到手机，并从App内删除这些音频数据以释放空间。\n` +
    `练习次数、时长、打卡天数等统计记录不会受影响，仍然完整保留。\n\n确定继续？`
  )) return;

  if (autoShadowOn) stopAutoShadow('自动跟读已停止');
  if (altOn) stopAlternate();   // 导出释放空间前先停掉交替播放

  const btn = document.getElementById('btn-export-recordings');
  const originalText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '导出中…'; }

  try {
    const { lessons } = await getBackupMetadata();
    const lessonMap = {};
    lessons.forEach(l => { lessonMap[l.id] = l; });
    const pad = x => String(x).padStart(2, '0');
    const d = new Date();
    const zipName = `影子100录音导出_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.zip`;
    const ids = [];

    const res = await streamZipExport(zipName, async writer => {
      let afterId = null;
      while (true) {
        const batch = await getRecordsPage(afterId, PAGE);
        if (!batch.length) break;
        for (const rec of batch) {
          if (!(rec.blob instanceof Blob)) continue;
          const lesson = lessonMap[rec.lessonId];
          const lessonName = lesson ? (lesson.title || `第${lesson.lesson}课`) : `课程${rec.lessonId}`;
          const safeName = lessonName.replace(/[\\/:*?"<>|]/g, '_') || '课程';
          const rd = new Date(rec.time);
          const ext = ((rec.blob.type || '').split('/')[1] || 'webm').split(';')[0];
          const fname = `第${rec.attempt}次_${rd.getFullYear()}${pad(rd.getMonth() + 1)}${pad(rd.getDate())}_${pad(rd.getHours())}${pad(rd.getMinutes())}.${ext}`;
          await writer.addBlob(`${safeName}/${fname}`, rec.blob);
          ids.push(rec.id);
        }
        afterId = batch[batch.length - 1].id;
        if (batch.length < PAGE) break;
      }
    });

    // 只有 zip 完整落盘后才清除 App 内音频，避免失败导致数据丢失
    for (const id of ids) {
      await clearRecordBlob(id);
    }

    alert(
      `导出完成：${ids.length} 条录音已保存` + (res.path ? `到：${res.path}` : '') +
      `\n已从App内清除对应音频数据，释放空间。\n练习统计保持不变。`
    );

    // 刷新当前可能显示录音列表的页面
    if (currentLesson) {
      if (shadowMode !== 'original') { shadowMode = 'original'; await applyShadowSource(); }
      await renderPractice();
    }
  } catch (e) {
    alert('导出失败: ' + (e && e.message ? e.message : e));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = originalText; }
  }
}

// 启动：先过隐私政策这一关，用户同意之后才初始化应用（见 js/privacy.js）
startWithPrivacy(init);
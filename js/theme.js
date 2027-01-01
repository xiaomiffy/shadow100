// ==========================================================================
// 主题：暗色（默认）/ 浅色。选择保存在本机，下次启动自动应用。
// 同时通知原生层调整状态栏/导航栏的颜色与图标深浅（否则浅色主题下状态栏图标会看不清）。
// ==========================================================================
const THEME_KEY = 'shadow_theme';
const THEME_COLORS = { dark: '#0a0e16', light: '#f3f5f9' };

function getTheme() {
  try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; }
  catch (e) { return 'dark'; }
}

function updateThemeUI() {
  const cur = getTheme();
  document.querySelectorAll('.theme-opt[data-theme]').forEach(b => {
    b.classList.toggle('active', b.dataset.theme === cur);
  });
}

function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[t]);
  try {
    const nat = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.NativeUtils;
    if (nat && nat.setSystemBars) {
      Promise.resolve(nat.setSystemBars({ light: t === 'light', color: THEME_COLORS[t] })).catch(() => {});
    }
  } catch (e) {}
  updateThemeUI();
}

function setTheme(t) {
  try { localStorage.setItem(THEME_KEY, t); } catch (e) {}
  applyTheme(t);
}

function openSettings() {
  showView('settings');
  updateThemeUI();
  if (typeof syncGoalForm === 'function') syncGoalForm();   // 回填已保存的每日目标（app.js）
  if (typeof syncTrimSilenceUI === 'function') syncTrimSilenceUI();   // 回填去静音开关（app.js）
  if (typeof syncAiSettingsUI === 'function') syncAiSettingsUI();   // 刷新 AI 模型包状态（app.js）
}

applyTheme(getTheme());
// 原生桥有时在页面脚本执行之后才就绪，稍后再同步一次
document.addEventListener('DOMContentLoaded', () => setTimeout(() => applyTheme(getTheme()), 300));

// 字幕显示模式（双语 / 英文 / 盲听）：这里只负责持久化，界面逻辑在 texts.js
const TEXT_MODE_KEY = 'shadow_text_mode';
function getTextMode() {
  try { return localStorage.getItem(TEXT_MODE_KEY); } catch (e) { return null; }
}
function saveTextMode(mode) {
  try { localStorage.setItem(TEXT_MODE_KEY, mode); } catch (e) {}
}

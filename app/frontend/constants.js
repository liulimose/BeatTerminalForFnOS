// ==================== bestTerminal 前端模块 ====================
// constants.js — 配置、主题色板
'use strict';

// ==================== 配置 ====================
const ts = () => new Date().toISOString().slice(11, 23);
const log = (...a) => console.log(`[${ts()}] [app]`, ...a);
const WS_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
const HEARTBEAT_MS = 25000;
const SNAPSHOT_MAX_LINES = 3000;
const SNAPSHOT_DEBOUNCE_MS = 5000;
const SNAPSHOT_MAX_INTERVAL_MS = 60000;
const TERMINAL_FONT_FAMILY = '"Cascadia Mono", "Cascadia Code", "Consolas", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", "Fira Code", "Menlo", monospace';


// ==================== 终端外观模式 ====================
// 'solid': 纯色模式，无透明度，使用主题色
// 'image': 图片模式，有遮罩，可调透明度
let terminalMode = localStorage.getItem('bt-terminal-mode') || 'solid';

// 纯色模式各自记住的主题
let solidThemeDark = localStorage.getItem('bt-solid-theme-dark') || '0d1117';
let solidThemeLight = localStorage.getItem('bt-solid-theme-light') || 'ffffff';

// 6 个纯色主题（dark / light 变体）
const THEMES = [
  { id: '0d1117', dark: { bg: '#0d1117', surface: '#161b22', surface2: '#21262d', border: '#30363d', text: '#e6edf3', textDim: '#7d8590', accent: '#4a90d9', accentHover: '#6aabff', tabActiveBg: '#0d1117', tabActiveBorder: '#58a6ff', inputBg: '#0d1117', inputBorder: '#30363d', shadow: '0 8px 24px rgba(0,0,0,.4)' }, light: { bg: '#ffffff', surface: '#f6f8fa', surface2: '#eaeef2', border: '#d0d7de', text: '#1f2328', textDim: '#656d76', accent: '#0969da', accentHover: '#0550ae', tabActiveBg: '#ffffff', tabActiveBorder: '#0969da', inputBg: '#f6f8fa', inputBorder: '#d0d7de', shadow: '0 8px 24px rgba(0,0,0,.12)' }, name: '经典' },
  { id: '0d1b2a', dark: { bg: '#0d1b2a', surface: '#1b2838', surface2: '#1e3a5f', border: '#2d4a6f', text: '#e0e6ed', textDim: '#7d9ab5', accent: '#4a90d9', accentHover: '#6aabff', tabActiveBg: '#0d1b2a', tabActiveBorder: '#58a6ff', inputBg: '#0d1b2a', inputBorder: '#2d4a6f', shadow: '0 8px 24px rgba(0,0,0,.5)' }, light: { bg: '#e3eaf2', surface: '#d0dce9', surface2: '#c0d0e0', border: '#a0b8cc', text: '#1a2a3a', textDim: '#4a6a8a', accent: '#0969da', accentHover: '#0550ae', tabActiveBg: '#e3eaf2', tabActiveBorder: '#0969da', inputBg: '#e3eaf2', inputBorder: '#a0b8cc', shadow: '0 8px 24px rgba(0,0,0,.1)' }, name: '蓝色系' },
  { id: '0f1f15', dark: { bg: '#0f1f15', surface: '#1a2e1f', surface2: '#223d28', border: '#2d5030', text: '#c8e6c9', textDim: '#81c784', accent: '#4caf50', accentHover: '#66bb6a', tabActiveBg: '#0f1f15', tabActiveBorder: '#4caf50', inputBg: '#0f1f15', inputBorder: '#2d5030', shadow: '0 8px 24px rgba(0,0,0,.5)' }, light: { bg: '#e8f5f0', surface: '#d4ece0', surface2: '#c0e0cc', border: '#a0ccb0', text: '#1a2e1f', textDim: '#3a6a4f', accent: '#2e7d32', accentHover: '#1b5e20', tabActiveBg: '#e8f5f0', tabActiveBorder: '#2e7d32', inputBg: '#e8f5f0', inputBorder: '#a0ccb0', shadow: '0 8px 24px rgba(0,0,0,.1)' }, name: '森林绿' },
  { id: '1a1425', dark: { bg: '#1a1425', surface: '#251e35', surface2: '#302845', border: '#3d3555', text: '#d8c8f0', textDim: '#a890d8', accent: '#bb86fc', accentHover: '#d0a8ff', tabActiveBg: '#1a1425', tabActiveBorder: '#bb86fc', inputBg: '#1a1425', inputBorder: '#3d3555', shadow: '0 8px 24px rgba(0,0,0,.5)' }, light: { bg: '#eee8f5', surface: '#e0d8ed', surface2: '#d0c8e0', border: '#b0a8c8', text: '#2a1a3a', textDim: '#5a4a7a', accent: '#7b1fa2', accentHover: '#9c27b0', tabActiveBg: '#eee8f5', tabActiveBorder: '#7b1fa2', inputBg: '#eee8f5', inputBorder: '#b0a8c8', shadow: '0 8px 24px rgba(0,0,0,.1)' }, name: '暗紫' },
  { id: '1e1e1e', dark: { bg: '#1e1e1e', surface: '#2a2a2a', surface2: '#363636', border: '#444444', text: '#d4d4d4', textDim: '#909090', accent: '#808080', accentHover: '#a0a0a0', tabActiveBg: '#1e1e1e', tabActiveBorder: '#808080', inputBg: '#1e1e1e', inputBorder: '#444444', shadow: '0 8px 24px rgba(0,0,0,.6)' }, light: { bg: '#f5f0e8', surface: '#e8e0d8', surface2: '#ddd5c8', border: '#c0b8a8', text: '#2e2418', textDim: '#6a5a48', accent: '#8b6914', accentHover: '#a07828', tabActiveBg: '#f5f0e8', tabActiveBorder: '#8b6914', inputBg: '#f5f0e8', inputBorder: '#c0b8a8', shadow: '0 8px 24px rgba(0,0,0,.1)' }, name: '巧克力' },
  { id: '1f1210', dark: { bg: '#1f1210', surface: '#2a1a14', surface2: '#35221a', border: '#452820', text: '#f0d8c8', textDim: '#c09080', accent: '#d04a20', accentHover: '#e86030', tabActiveBg: '#1f1210', tabActiveBorder: '#d04a20', inputBg: '#1f1210', inputBorder: '#452820', shadow: '0 8px 24px rgba(0,0,0,.5)' }, light: { bg: '#f5efe8', surface: '#e8e0d5', surface2: '#ddd5c8', border: '#c0b8a8', text: '#2a1a10', textDim: '#6a4a38', accent: '#bf4000', accentHover: '#a03500', tabActiveBg: '#f5efe8', tabActiveBorder: '#bf4000', inputBg: '#f5efe8', inputBorder: '#c0b8a8', shadow: '0 8px 24px rgba(0,0,0,.1)' }, name: '深红棕' },
];




// 从服务端加载主题偏好
async function loadPreferencesFromServer() {
  try {
    const res = await fetch('/api/preferences');
    if (!res.ok) return;
    const prefs = await res.json();
    if (['default', 'two-line', 'compact', 'minimal'].includes(prefs.promptStyle)) {
      defaultPromptStyle = prefs.promptStyle;
      if (typeof syncCustomSelectValue === 'function') {
        syncCustomSelectValue('default-prompt-style-select', defaultPromptStyle);
      }
    }
    if (prefs.theme && !localStorage.getItem('bt-theme')) {
      currentTheme = prefs.theme;
      localStorage.setItem('bt-theme', currentTheme);
    }
    applyTerminalMode(terminalMode);
    applyTheme(currentTheme);
    updateEmptyHint();
  } catch (_) {
    applyTerminalMode(terminalMode);
    applyTheme(currentTheme);
    updateEmptyHint();
  }
}

// 保存偏好到服务端（主题切换时）
let preferencesSavePromise = Promise.resolve();
function savePreferencesToServer(patch) {
  preferencesSavePromise = preferencesSavePromise.catch(() => {}).then(() => fetch('/api/preferences', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })).catch(() => {});
  return preferencesSavePromise;
}

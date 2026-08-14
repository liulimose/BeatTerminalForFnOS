// state.js — 全局状态 + DOM 引用

// ==================== 状态 ====================
let ws = null;
let isKicked = false;
let heartbeatTimer = null;
let sessions = {};        // { sessionId: { name, term, fitAddon, panelEl, cols, rows, type } }
let activeSessionId = null;
let isLoggedIn = false;  // 登录成功后置 true，toast 等提示只在登录后显示
let sessionCounter = { terminal: 0, ssh: 0 };
let currentTheme = localStorage.getItem('bt-theme') || 'dark';
let fontSize = parseInt(localStorage.getItem('bt-font-size') || '14', 10);
let cursorStyle = localStorage.getItem('bt-cursor-style') || 'block';
let scrollback = parseInt(localStorage.getItem('bt-scrollback') || '10000', 10);
let defaultPromptStyle = 'default';
let scrollbackLoadedLines = {}; // sessionId -> 已加载行数
let bgOpacity = Math.max(10, parseInt(localStorage.getItem('bt-opacity') || '85', 10));
let bgPositionX = parseInt(localStorage.getItem('bt-bg-position-x') || '50', 10);
let bgPositionY = parseInt(localStorage.getItem('bt-bg-position-y') || '50', 10);
let bgImage = localStorage.getItem('bt-bg-image') || '';
const _effectiveBgImage = () => (terminalMode === 'image' || terminalMode === 'online') ? '/api/bg-image' : '';
const _overlayOpacity = value => Math.min(0.62, Math.max(10, value) * 0.0062);
const _overlayBlur = value => Math.round(Math.min(100, Math.max(0, value)) * 0.24) + 'px';

function _applyOverlayEffect() {
  const root = document.documentElement;
  if (terminalMode === 'solid') {
    root.style.setProperty('--overlay-opacity', 1);
    root.style.setProperty('--overlay-blur', '0px');
  } else {
    root.style.setProperty('--overlay-opacity', _overlayOpacity(bgOpacity));
    root.style.setProperty('--overlay-blur', _overlayBlur(bgBlur));
  }
}

function _applyBgPosition() {
  document.documentElement.style.setProperty('--bg-position', `${bgPositionX}% ${bgPositionY}%`);
}

// 强制刷新背景图片（用于模式切换时立即生效）
function _refreshBgImage() {
  _applyBgPosition();
  const effective = _effectiveBgImage();
  if (effective) {
    const url = `url(${effective}?v=${Date.now()})`;
    document.body.style.setProperty('--bg-img', url);
    document.body.style.backgroundImage = url;
  } else {
    document.body.style.removeProperty('--bg-img');
    document.body.style.backgroundImage = '';
  }
}

let bgBlur = parseInt(localStorage.getItem('bt-blur') || '0', 10);


// ==================== DOM ====================
const $tabsContainer = document.getElementById('tabs-container');
const $sessionsContainer = document.getElementById('sessions-container');
const $btnNewSession = document.getElementById('btn-new-session');
const $btnTheme = document.getElementById('btn-theme');
const $btnSettings = document.getElementById('btn-settings');
let $modalNewSession = document.getElementById('modal-new-session');
const $modalSettings = document.getElementById('modal-settings');
const $toast = document.getElementById('toast');

// keybar.js — 虚拟键盘：悬浮球、拖拽、功能区、字母区

// ==================== 功能键悬浮球 ====================
let ctrlActive = false;
let altActive = false;

const $keyball = document.getElementById('keyball');
const $keybar = document.getElementById('keybar');
$keybar.style.display = 'none'; // 默认隐藏

// 点击悬浮球：弹起/收起按键栏
let keybarVisible = false;
$keyball.addEventListener('click', (e) => {
  e.stopPropagation();
  keybarVisible = !keybarVisible;
  $keybar.style.display = keybarVisible ? 'flex' : 'none';
  $keyball.classList.toggle('active', keybarVisible);
  if (!keybarVisible) {
    // 收起键盘时重置修饰键和模式
    ctrlActive = false;
    altActive = false;
    $keybar.querySelector('[data-mod="ctrl"]')?.classList.remove('mod-active');
    $keybar.querySelector('[data-mod="alt"]')?.classList.remove('mod-active');
    showKeybar('func');
  }
});

// 点击空白处关闭
document.addEventListener('click', (e) => {
  if (!document.getElementById('keyball-wrapper')?.contains(e.target)) {
    keybarVisible = false;
    $keybar.style.display = '';
    $keyball.classList.remove('active');
    // 重置修饰键和键盘模式
    ctrlActive = false;
    altActive = false;
    $keybar.querySelector('[data-mod="ctrl"]')?.classList.remove('mod-active');
    $keybar.querySelector('[data-mod="alt"]')?.classList.remove('mod-active');
    showKeybar('func');
  }
});

// 拖拽悬浮球（只能上下拖动）
let dragging = false;
let dragY = 0;
let hasMoved = false;
let dragStartY = 0;
const $keyballWrapper = document.getElementById('keyball-wrapper');

$keyball.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  dragging = true;
  hasMoved = false;
  dragStartY = e.clientY;
  dragY = e.clientY - $keyballWrapper.getBoundingClientRect().top;
});

$keyball.addEventListener('touchstart', (e) => {
  dragging = true;
  hasMoved = false;
  dragStartY = e.touches[0].clientY;
  dragY = e.touches[0].clientY - $keyballWrapper.getBoundingClientRect().top;
}, { passive: true });

document.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  if (!hasMoved && Math.abs(e.clientY - dragStartY) > 5) hasMoved = true;
  const top = e.clientY - dragY;
  const minTop = 80;
  const maxTop = window.innerHeight - $keyballWrapper.offsetHeight - 20;
  $keyballWrapper.style.top = Math.max(minTop, Math.min(maxTop, top)) + 'px';
});

document.addEventListener('touchmove', (e) => {
  if (!dragging) return;
  if (!hasMoved && Math.abs(e.touches[0].clientY - dragStartY) > 5) hasMoved = true;
  const top = e.touches[0].clientY - dragY;
  const minTop = 80;
  const maxTop = window.innerHeight - $keyballWrapper.offsetHeight - 20;
  $keyballWrapper.style.top = Math.max(minTop, Math.min(maxTop, top)) + 'px';
}, { passive: true });

document.addEventListener('mouseup', () => { dragging = false; });
document.addEventListener('touchend', () => { dragging = false; });

// 发送按键到当前会话（统一走 WebSocket，让服务器转发到 PTY）
function sendKey(sessionId, keyStr) {
  if (!sessionId) return;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'data', sessionId, data: keyStr }));
  }
}

// 修饰键 + 方向键的特殊 CSI 序列（xterm 规范）
// Ctrl: 1;5  Alt: 1;3  Shift: 1;4  Ctrl+Shift: 1;6
function modArrow(dir, ctrl, alt) {
  let m = '1';
  if (ctrl) m += ';5';
  if (alt)  m += ';3';
  const map = { Up: 'A', Down: 'B', Right: 'C', Left: 'D' };
  return '\x1b[' + m + map[dir];
}

// 虚拟键盘模式：func=功能键区，alpha=字母区
let keybarMode = 'func';
const $keybarFunc  = document.getElementById('keybar-func');
const $keybarAlpha = document.getElementById('keybar-alpha');

function showKeybar(mode) {
  keybarMode = mode;
  $keybarFunc.classList.toggle('hidden', mode !== 'func');
  $keybarAlpha.classList.toggle('hidden', mode !== 'alpha');
}

// Ctrl/Alt 点一下 → 切换到字母区，激活对应修饰键
$keybar.querySelectorAll('.key-btn[data-mod]').forEach(btn => {
  btn.addEventListener('click', () => {
    const mod = btn.dataset.mod;
    if (mod === 'ctrl') {
      ctrlActive = !ctrlActive;
      btn.classList.toggle('mod-active', ctrlActive);
      if (ctrlActive) showKeybar('alpha');
    } else if (mod === 'alt') {
      altActive = !altActive;
      btn.classList.toggle('mod-active', altActive);
      if (altActive) showKeybar('alpha');
    }
  });
});

// 字母区按钮：发送后自动回到功能区，并清除修饰键
$keybarAlpha.querySelectorAll('.key-btn.alpha').forEach(btn => {
  btn.addEventListener('click', () => {
    const code = btn.dataset.code;  // e.g. "KeyC"
    const letter = btn.dataset.key;  // e.g. "C"
    let payload;
    if (ctrlActive) {
      // Ctrl+字母 → 控制字符: A→\x01, B→\x02 ... Z→\x1A
      payload = String.fromCharCode(letter.charCodeAt(0) - 64);
    } else if (altActive) {
      // Alt+字母 → ESC + 字母
      payload = '\x1b' + letter;
    } else {
      payload = letter;
    }
    sendKey(activeSessionId, payload);
    // 清除修饰键状态，切换回功能区
    ctrlActive = false;
    altActive = false;
    $keybar.querySelector('[data-mod="ctrl"]')?.classList.remove('mod-active');
    $keybar.querySelector('[data-mod="alt"]')?.classList.remove('mod-active');
    showKeybar('func');
  });
});

// 功能区按钮（方向/Esc/Tab/Enter）
$keybarFunc.querySelectorAll('.key-btn:not([data-mod])').forEach(btn => {
  btn.addEventListener('click', () => {
    const code = btn.dataset.code;
    const hasCtrl = ctrlActive && code !== 'Control';
    const hasAlt  = altActive  && code !== 'Alt';
    let payload;
    if (hasCtrl && code.startsWith('Arrow')) {
      payload = modArrow(code.replace('Arrow', ''), hasCtrl, hasAlt);
    } else {
      let prefix = '';
      if (hasCtrl) prefix += '\x01';
      if (hasAlt)  prefix += '\x1b';
      const keyMap = {
        'Escape': '\x1b', 'Tab': '\t', 'Enter': '\r',
        'ArrowUp': '\x1b[A', 'ArrowDown': '\x1b[B', 'ArrowLeft': '\x1b[D', 'ArrowRight': '\x1b[C',
      };
      payload = prefix + (keyMap[code] || btn.dataset.key);
    }
    sendKey(activeSessionId, payload);
    if (ctrlActive && code !== 'Control') {
      ctrlActive = false;
      $keybar.querySelector('[data-mod="ctrl"]')?.classList.remove('mod-active');
    }
    if (altActive && code !== 'Alt') {
      altActive = false;
      $keybar.querySelector('[data-mod="alt"]')?.classList.remove('mod-active');
    }
  });

});

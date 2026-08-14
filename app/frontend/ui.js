// ui.js — Toast、无会话提示、Tab 管理、弹窗通用逻辑

// ==================== Toast ====================
function showToast(msg, type = 'info', duration = 3000) {
  $toast.textContent = msg;
  $toast.className = `toast toast-${type}`;
  $toast.classList.remove('hidden');
  clearTimeout($toast._timer);
  $toast._timer = setTimeout(() => $toast.classList.add('hidden'), duration);
}

// ==================== 无会话提示 ====================
function updateEmptyHint() {
  const hint = document.getElementById('empty-hint') || createEmptyHint();
  if (Object.keys(sessions).length === 0) {
    hint.classList.remove('hidden');
    const textEl = hint.querySelector('.hint-text');
    const btnEl = hint.querySelector('.hint-btn-new');
    if (textEl) textEl.textContent = '还没有会话';
    if (btnEl) btnEl.textContent = '新建会话';
  } else {
    hint.classList.add('hidden');
  }
}

function createEmptyHint() {
  const el = document.createElement('div');
  el.id = 'empty-hint';
  el.innerHTML = `
    <div class="hint-icon">🖥️</div>
    <div class="hint-text">还没有会话</div>
    <div class="hint-btn hint-btn-new">新建会话</div>
  `;
  document.getElementById('terminal-area').appendChild(el);
  el.querySelector('.hint-btn-new').addEventListener('click', () => showNewSessionModal());
  return el;
}


// ==================== Tab 管理 ====================
// 服务端返回 persistentChanged 时调用，更新 dot 颜色与 title
function updateTabDot(sessionId, persistent) {
  const tab = document.querySelector(`[data-session-id="${sessionId}"]`);
  if (!tab) return;
  const dot = tab.querySelector('.tab-dot');
  if (!dot) return;
  dot.style.background = persistent ? '#4caf50' : '#ff9800';
  dot.title = persistent ? '永久会话（点击切换为临时）' : '临时会话（点击切换为永久）';
}

function createTab(sessionId, name, persistent) {
  const tab = document.createElement('div');
  tab.className = 'session-tab' + (Object.keys(sessions).length === 0 ? ' active' : '');
  tab.dataset.sessionId = sessionId;
  tab.title = '双击修改标签名称';
  const isPersistent = persistent !== false;
  const dotColor = isPersistent ? '#4caf50' : '#ff9800';
  const dot = document.createElement('span');
  dot.className = 'tab-dot';
  dot.style.background = dotColor;
  dot.title = isPersistent ? '永久会话（点击切换为临时）' : '临时会话（点击切换为永久）';
  dot.addEventListener('click', (e) => {
    e.stopPropagation();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'togglePersistent',
        sessionId,
        persistent: !(sessions[sessionId]?.persistent === true),
      }));
    }
  });
  const nameEl = document.createElement('span');
  nameEl.className = 'tab-name';
  nameEl.textContent = name;
  const close = document.createElement('span');
  close.className = 'tab-close';
  close.textContent = '✕';
  tab.append(dot, nameEl, close);
  tab.addEventListener('click', (e) => {
    if (!e.target.classList.contains('tab-close')) switchSession(sessionId);
  });
  nameEl.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    beginRenameTab(sessionId, nameEl);
  });
  tab.querySelector('.tab-close').addEventListener('click', (e) => {
    e.stopPropagation();
    requestCloseSession(sessionId);
  });
  $tabsContainer.appendChild(tab);
  // 拖拽排序（简化版：只记录顺序，不做动画）
  makeTabsSortable();
}

function beginRenameTab(sessionId, nameEl) {
  const session = sessions[sessionId];
  if (!session || nameEl.querySelector('input')) return;
  const oldName = session.name || 'Terminal';
  const input = document.createElement('input');
  input.className = 'tab-name-input';
  input.value = oldName;
  input.maxLength = 40;
  nameEl.textContent = '';
  nameEl.appendChild(input);

  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const newName = input.value.trim();
    if (save && newName && newName !== oldName) {
      session.name = newName;
      nameEl.textContent = newName;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'rename', sessionId, name: newName }));
      }
    } else {
      nameEl.textContent = oldName;
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function switchSession(sessionId) {
  // 取消旧 tab
  document.querySelectorAll('.session-tab').forEach(t => t.classList.remove('active'));
  // 激活新 tab
  document.querySelector(`[data-session-id="${sessionId}"]`)?.classList.add('active');
  // 显示对应终端
  Object.entries(sessions).forEach(([id, s]) => {
    if (s.panelEl) s.panelEl.classList.toggle('hidden', id !== sessionId);
  });
  activeSessionId = sessionId;
  // 切换后自动聚焦终端（等面板可见后再聚焦）
  requestAnimationFrame(() => {
    sessions[sessionId]?.term?.focus();
  });
}

function makeTabsSortable() {
  // 简化实现：暂不做拖拽，后续可加 HTML5 drag API 或 Sortable.js
}


// ==================== 弹窗 ====================
function openModal(el) { el.classList.remove('hidden'); }
function closeModal(el) {
  if (!el) return;
  if (el.id === 'modal-new-session') {
    el.remove();
    $modalNewSession = null;
    return;
  }
  el.classList.add('hidden');
  if (el === $modalSettings && typeof resetBackgroundDraft === 'function') resetBackgroundDraft();
}

let pendingCloseSessionId = null;

function requestCloseSession(sessionId) {
  if (!sessions[sessionId]) return;
  pendingCloseSessionId = sessionId;
  const nameEl = document.getElementById('close-session-name');
  if (nameEl) nameEl.textContent = sessions[sessionId].name || '未命名会话';
  openModal(document.getElementById('modal-close-session'));
}

function cancelCloseSession() {
  pendingCloseSessionId = null;
  closeModal(document.getElementById('modal-close-session'));
}

function confirmCloseSession() {
  const sessionId = pendingCloseSessionId;
  pendingCloseSessionId = null;
  closeModal(document.getElementById('modal-close-session'));
  if (sessionId && sessions[sessionId]) closeSession(sessionId);
}

document.getElementById('btn-cancel-close-session')?.addEventListener('click', cancelCloseSession);
document.getElementById('btn-confirm-close-session')?.addEventListener('click', confirmCloseSession);

document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => closeModal(document.getElementById(btn.dataset.close)));
});

document.querySelectorAll('.modal').forEach(modal => {
  modal.addEventListener('click', (e) => {
    if (modal.classList.contains('modal-blocking')) return;
    if (e.target === modal) closeModal(modal);
  });
});

// 新建会话弹窗 Tab 切换（终端 / SSH）
// 设置弹窗左侧导航切换
document.querySelectorAll('[data-settings-tab]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-settings-tab]').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.settings-body').forEach(b => b.classList.add('hidden'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.settingsTab)?.classList.remove('hidden');
  });
});

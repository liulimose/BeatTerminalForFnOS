// sessions.js — 会话创建/恢复/关闭、xterm 管理

// ==================== 会话管理 ====================
function generateId() {
  return Math.random().toString(36).slice(2, 10);
}

function normalizeSnapshotLines(lines) {
  const normalized = [];
  let previousBlank = false;
  for (const line of lines) {
    const blank = line.trim().length === 0;
    if (blank && previousBlank) continue;
    normalized.push(line);
    previousBlank = blank;
  }
  while (normalized.length > 0 && normalized[normalized.length - 1].trim().length === 0) {
    normalized.pop();
  }
  return normalized;
}

function getTerminalSnapshot(sessionId) {
  const s = sessions[sessionId];
  if (!s || !s.term) return '';
  const lines = [];
  try {
    const buf = s.term.buffer.active;
    const start = Math.max(0, buf.length - SNAPSHOT_MAX_LINES);
    for (let i = start; i < buf.length; i++) {
      const line = buf.getLine(i);
      if (line) lines.push(line.translateToString(true));
    }
  } catch (_) {}
  return normalizeSnapshotLines(lines).join('\r\n');
}

function runWhenBrowserIdle(callback) {
  if (typeof requestIdleCallback === 'function') {
    return { type: 'idle', id: requestIdleCallback(callback, { timeout: 2000 }) };
  }
  return { type: 'timer', id: setTimeout(callback, 100) };
}

function cancelBrowserIdle(handle) {
  if (!handle) return;
  if (handle.type === 'idle' && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(handle.id);
  } else {
    clearTimeout(handle.id);
  }
}

function saveSessionSnapshot(sessionId) {
  const s = sessions[sessionId];
  if (!s) return;
  s.snapshotIdleHandle = null;
  const content = getTerminalSnapshot(sessionId);
  if (!content || !ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'saveSnapshot', sessionId, content }));
  s.snapshotDirty = false;
  s.lastSnapshotAt = Date.now();
}

function scheduleSnapshotSave(sessionId) {
  const s = sessions[sessionId];
  if (!s) return;
  s.snapshotDirty = true;
  const now = Date.now();
  if (s.lastSnapshotAt && now - s.lastSnapshotAt >= SNAPSHOT_MAX_INTERVAL_MS) {
    if (!s.snapshotIdleHandle) {
      s.snapshotIdleHandle = runWhenBrowserIdle(() => saveSessionSnapshot(sessionId));
    }
    return;
  }

  if (s.snapshotDebounceTimer) clearTimeout(s.snapshotDebounceTimer);
  s.snapshotDebounceTimer = setTimeout(() => {
    s.snapshotDebounceTimer = null;
    if (!s.snapshotIdleHandle) {
      s.snapshotIdleHandle = runWhenBrowserIdle(() => saveSessionSnapshot(sessionId));
    }
  }, SNAPSHOT_DEBOUNCE_MS);
}

// PTY 输出常常被拆成很多很小的 WebSocket 消息。逐条 write 会让 xterm
// 重复解析和重绘；合并到一帧内写入可显著改善流式长回复时的输入响应。
function queueTerminalWrite(sessionId, data, callback) {
  const s = sessions[sessionId];
  if (!s || !s.term || !data) return;
  s.pendingOutput = (s.pendingOutput || '') + data;
  // 同一帧内相同用途的回调只需要执行一次，避免流式输出时堆积数百个定时器。
  if (callback) s.pendingWriteCallback = callback;
  if (s.outputFrame) return;
  s.outputFrame = requestAnimationFrame(() => {
    s.outputFrame = null;
    if (!sessions[sessionId] || !s.pendingOutput) return;
    const output = s.pendingOutput;
    const writeCallback = s.pendingWriteCallback;
    s.pendingOutput = '';
    s.pendingWriteCallback = null;
    s.term.write(output, () => {
      if (writeCallback) writeCallback();
    });
  });
}

function writeOfflineNotice(sessionId) {
  const s = sessions[sessionId];
  if (!s || !s.term || !s.offlineNotice) return;
  s.term.write(s.offlineNotice);
  s.offlineNotice = '';
}

function normalizeTerminalPaste(text) {
  return String(text || '').replace(/\r?\n/g, '\r');
}

function sendTerminalInput(sessionId, text) {
  const data = normalizeTerminalPaste(text);
  if (!data || !ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify({ type: 'data', sessionId, data }));
  return true;
}

function bindMiddleMousePaste(sessionId, term) {
  const el = term.element;
  if (!el) return;

  el.addEventListener('mousedown', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
  });

  el.addEventListener('auxclick', async (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();

    if (term.hasSelection()) {
      const selected = term.getSelection();
      if (selected) {
        navigator.clipboard?.writeText(selected).catch(() => {});
        sendTerminalInput(sessionId, selected);
      }
      return;
    }

    if (!navigator.clipboard?.readText) {
      showToast('浏览器不允许读取剪贴板', 'error');
      return;
    }

    try {
      const text = await navigator.clipboard.readText();
      if (!sendTerminalInput(sessionId, text)) showToast('剪贴板为空', 'info');
    } catch (_) {
      showToast('读取剪贴板失败，请检查浏览器权限', 'error');
    }
  });
}

// 从持久化数据恢复会话 UI（不重建 PTY，只恢复前端）
function restoreSessionUI(meta, isLive) {
  const id = meta.sessionId;
  log('[restoreSessionUI] START, id:', id, '| isLive:', isLive, '| sessions[id]:', !!sessions[id], '| ws:', !!ws, '| ws.readyState:', ws?.readyState);
  if (sessions[id]) return; // 已有则跳过

  log('[restoreSessionUI] 继续创建 DOM panel...');

  // 创建 DOM panel
  const panel = document.createElement('div');
  panel.className = 'session-panel';  // 不加 hidden，让面板先可见
  panel.id = `panel-${id}`;
  $sessionsContainer.appendChild(panel);

  // 先隐藏所有其他面板
  Object.entries(sessions).forEach(([sid, s]) => {
    if (s.panelEl && sid !== id) s.panelEl.classList.add('hidden');
  });

  // 创建 xterm（面板已可见，xterm.js 能正确初始化 viewport）
  const term = new Terminal({
    fontSize, fontFamily: TERMINAL_FONT_FAMILY,
    letterSpacing: 1, lineHeight: 1.15,
    cursorBlink: true, cursorStyle, scrollback, convertEol: true,
    theme: getTermTheme(),
  });

  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(panel);  // 面板可见，viewport 正确初始化
  try { fitAddon.fit(); } catch (_) {}  // 立刻 fit，尺寸正确
  term.focus();
  bindMiddleMousePaste(id, term);

  term.onData((data) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'data', sessionId: id, data }));
    }
  });

  const ro = new ResizeObserver(() => {
    if (!panel.classList.contains('hidden')) {
      requestAnimationFrame(() => {
        try { fitAddon.fit(); } catch (_) {}
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', sessionId: id, cols: term.cols, rows: term.rows }));
        }
      });
    }
  });
  ro.observe(panel);

  sessions[id] = {
    name: meta.name || 'Terminal',
    type: meta.type || 'terminal',
    term, fitAddon,
    panelEl: panel,
    cols: meta.cols || 80,
    rows: meta.rows || 24,
    persistent: meta.persistent !== false,
    resizeObserver: ro,
    live: isLive,
  };
  if (!isLive) {
    sessions[id].offlineNotice = '\r\n\x1b[33m[会话已断开，请关闭后新建会话]\x1b[0m\r\n' +
      `\x1b[90m上次活动: ${meta.createdAt || '未知'}\x1b[0m\r\n`;
  }

  // 离线会话：先加载滚动历史内容恢复显示，再显示断开提示
  log('[restoreSessionUI] isLive:', isLive, '| ws.readyState:', ws?.readyState);
  if (!isLive && ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'loadScrollback', sessionId: id }));
    log('[restoreSessionUI] loadScrollback 请求已发送');
  }

  createTab(id, sessions[id].name, sessions[id].persistent);

  if (!isLive) {
    // 已死会话：显示面板，但显示离线提示
    switchSession(id);
    setTimeout(() => { try { fitAddon.fit(); } catch (_) {} }, 50);
    if (!ws || ws.readyState !== WebSocket.OPEN) writeOfflineNotice(id);
  } else {
    // 活着的会话：切换到该面板
    switchSession(id);
    setTimeout(() => { try { fitAddon.fit(); } catch (_) {} }, 50);
  }
}

function createSession(opts = {}) {
  const { type = 'terminal', name: customName, ssh: sshConfig } = opts;
  const id = generateId();
  const counterKey = type;
  sessionCounter[counterKey] = (sessionCounter[counterKey] || 0) + 1;
  // customName 有值 → 用户自定义名称，传给服务端保留
  // customName 为 undefined → 使用 __AUTO__，让服务端按 seqId 生成名称
  const name = customName !== undefined ? customName : '__AUTO__';
  const isPersistent = opts.persistent === true;

  // 创建 DOM panel
  const panel = document.createElement('div');
  panel.className = 'session-panel hidden';
  panel.id = `panel-${id}`;
  $sessionsContainer.appendChild(panel);

  // 创建 xterm
  const term = new Terminal({
    fontSize, fontFamily: TERMINAL_FONT_FAMILY,
    letterSpacing: 1, lineHeight: 1.15,
    cursorBlink: true, cursorStyle, scrollback, convertEol: true,
    theme: getTermTheme(),
  });

  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(panel);
  // fit 等面板可见后 ResizeObserver 自动处理
  term.focus(); // 确保终端可接收 IME 输入
  bindMiddleMousePaste(id, term);

  term.onData((data) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'data', sessionId: id, data }));
    }
  });

  // 监听 resize
  const ro = new ResizeObserver(() => {
    if (!panel.classList.contains('hidden')) {
      requestAnimationFrame(() => {
        try { fitAddon.fit(); } catch (_) {}
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', sessionId: id, cols: term.cols, rows: term.rows }));
        }
      });
    }
  });
  ro.observe(panel);

  sessions[id] = { name, type, term, fitAddon, panelEl: panel, cols: term.cols, rows: term.rows, persistent: isPersistent, resizeObserver: ro };

  // 创建 tab
  createTab(id, name, isPersistent);

  // 切换到新 tab（面板变可见）
  switchSession(id);

  // 隐藏空提示
  const hint = document.getElementById('empty-hint');
  if (hint) hint.classList.add('hidden');

  // 有会话时显示悬浮球
  document.body.classList.add('has-session');

  // 等面板布局完成后 fit 获取真实尺寸，再通知服务器创建 PTY
  // fit 和 create 放在同一个 setTimeout 里，确保 PTY 从创建起就用正确的 cols/rows
  setTimeout(() => {
    try { fitAddon.fit(); } catch (_) {}
    if (ws && ws.readyState === WebSocket.OPEN) {
      const msg = { type: 'create', sessionId: id, cols: term.cols, rows: term.rows, persistent: isPersistent, name };
      if (opts.initialCwd) msg.initialCwd = opts.initialCwd;
      if (opts.promptStyle && opts.promptStyle !== 'default') msg.promptStyle = opts.promptStyle;
      if (sshConfig) msg.ssh = sshConfig;
      ws.send(JSON.stringify(msg));
    }
  }, 50);

  return id;
}

function closeSession(sessionId) {
  const s = sessions[sessionId];
  if (!s) return;

  saveSessionSnapshot(sessionId);
  if (s.snapshotDebounceTimer) clearTimeout(s.snapshotDebounceTimer);
  cancelBrowserIdle(s.snapshotIdleHandle);
  if (s.outputFrame) cancelAnimationFrame(s.outputFrame);

  // 保存滚动历史内容（所有 scrollback + 当前可见行）
  if (s.term) {
    const lines = [];
    try {
      const buf = s.term.buffer.active;
      for (let i = 0; i < buf.length; i++) {
        const line = buf.getLine(i);
        if (line) lines.push(line.translateToString());
      }
      if (lines.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'saveScrollback', sessionId, content: lines.join('\r\n') }));
      }
    } catch (_) {}
  }

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'close', sessionId }));
  }

  // 清理 terminal
  s.term.dispose();
  s.resizeObserver.disconnect();
  s.panelEl.remove();

  // 移除 tab
  document.querySelector(`[data-session-id="${sessionId}"]`)?.remove();

  delete sessions[sessionId];

  // 切换到其他 tab
  const ids = Object.keys(sessions);
  if (ids.length > 0) {
    switchSession(ids[ids.length - 1]);
  } else {
    activeSessionId = null;
    document.body.classList.remove('has-session');
    updateEmptyHint();
  }
}

// 页面关闭/刷新前保存所有会话的滚动历史
window.addEventListener('beforeunload', () => {
  for (const sessionId of Object.keys(sessions)) {
    saveSessionSnapshot(sessionId);
  }
});

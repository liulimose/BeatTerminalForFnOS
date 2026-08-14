// websocket.js — WebSocket 连接、消息分发

// ==================== WebSocket ====================
function connect() {
  isKicked = false;
  ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    console.log('[WS] connected');
    // 用户需手动点"新建会话"，不自动重建旧 session
    heartbeatTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
    }, HEARTBEAT_MS);
  };

  ws.onmessage = (evt) => {
    let msg;
    try { msg = JSON.parse(evt.data); } catch { return; }
    switch (msg.type) {
      case 'auth':
        if (!msg.success) {
          // 密码错误：在登录界面显示，不弹 toast
          const errEl = document.getElementById('login-error');
          if (errEl) {
            errEl.textContent = msg.error || '密码错误';
            errEl.classList.remove('hidden');
          }
          break;
        }
        // 登录成功，显示终端界面
        isLoggedIn = true;
        document.getElementById('login-screen').classList.add('hidden');
        document.getElementById('topbar').classList.remove('hidden');
        document.getElementById('terminal-area').classList.remove('hidden');
        document.getElementById('login-error').classList.add('hidden');
        closeModal($modalNewSession);  // 恢复会话时确保新建弹窗已关闭
        applyTheme(currentTheme);
                log('[auth] 收到 auth 成功, sessions:', msg.sessions.length, '| liveSessionIds:', msg.liveSessionIds);
        // 恢复所有持久化会话（临时会话不需要重建，直接跳过）
        if (msg.sessions) {
          const hasPersistent = msg.sessions.some(s => s.persistent);
          msg.sessions.forEach(sess => {
            // 只恢复持久化会话；临时会话即使有 scrollback 也不展示（PTY 已死）
            if (!sess.persistent) { log('[auth] 跳过临时会话:', sess.sessionId); return; }
            const isLive = msg.liveSessionIds && msg.liveSessionIds.includes(sess.sessionId);
            log('[auth] 恢复会话:', sess.sessionId, '| isLive:', isLive, '| name:', sess.name);
            restoreSessionUI(sess, isLive);
            // 活着的会话：通知服务器重建 PTY
            if (isLive && ws.readyState === WebSocket.OPEN) {
              log('[auth] 发送 create 重建 PTY, sessionId:', sess.sessionId, '| name:', sess.name);
              ws.send(JSON.stringify({
                type: 'create',
                sessionId: sess.sessionId,
                cols: sess.cols || 80,
                rows: sess.rows || 24,
                name: sess.name || 'Terminal',
                persistent: sess.persistent,
              }));
            }
          });
          if (hasPersistent) {
            document.body.classList.add('has-session');
            // 有会话了，隐藏空提示
            const hint = document.getElementById('empty-hint');
            if (hint) hint.classList.add('hidden');
          }
        }
        break;
      case 'data':
        if (sessions[msg.sessionId]?.term) {
          queueTerminalWrite(msg.sessionId, msg.data, () => scheduleSnapshotSave(msg.sessionId));
        }
        break;
      case 'scrollbackLines':
        break;
      case 'scrollback': {
        // 离线会话恢复时一次性加载的历史内容
        const content = msg.snapshot || msg.scrollback;
        log('[msg.scrollback] 收到, sessionId:', msg.sessionId, 'snapshot length:', msg.snapshot ? msg.snapshot.length : 0, 'scrollback length:', msg.scrollback ? msg.scrollback.length : 0);
        if (content && sessions[msg.sessionId]) {
          log('[msg.scrollback] 写入终端');
          queueTerminalWrite(msg.sessionId, content);
        } else {
          log('[msg.scrollback] 未执行: content=', !!content, 'sessions[sessionId]=', !!sessions[msg.sessionId]);
        }
        writeOfflineNotice(msg.sessionId);
        break;
      }
      case 'exit':
        if (sessions[msg.sessionId]?.term) {
          sessions[msg.sessionId].term.write('\r\n\x1b[33m[进程已退出]\x1b[0m\r\n');
        }
        break;
      case 'error':
        showToast(msg.message || '连接失败', 'error');
        if (sessions[msg.sessionId]?.term) {
          sessions[msg.sessionId].term.write('\r\n\x1b[31m[错误] ' + (msg.message || '未知错误') + '\x1b[0m\r\n');
        }
        break;
      case 'created':
        log('[msg] created sessionId:', msg.sessionId, '| name:', msg.name, '| snapshot len:', msg.snapshot ? msg.snapshot.length : 0, '| scrollback len:', msg.scrollback ? msg.scrollback.length : 0);
        // 更新会话名称
        if (msg.sessionId && sessions[msg.sessionId] && msg.name) {
          sessions[msg.sessionId].name = msg.name;
          const tab = document.querySelector(`[data-session-id="${msg.sessionId}"] .tab-name`);
          if (tab) tab.textContent = msg.name;
        }
        if (msg.sessionId && sessions[msg.sessionId]) {
          switchSession(msg.sessionId);
          // 新建的 PTY，恢复 scrollback
          const content = msg.snapshot || msg.scrollback;
          if (content && content.length > 0) {
            queueTerminalWrite(msg.sessionId, content);
            // 记录已加载行数（用于动态加载更早的历史）
            scrollbackLoadedLines[msg.sessionId] = (content.match(/\n/g) || []).length;
            log('[msg] 已恢复 snapshot/scrollback, 长度:', content.length, '行数:', scrollbackLoadedLines[msg.sessionId]);
          }
        }
        break;
      case 'attached':
        log('[msg] attached sessionId:', msg.sessionId, '| name:', msg.name, '| snapshot len:', msg.snapshot ? msg.snapshot.length : 0, '| scrollback len:', msg.scrollback ? msg.scrollback.length : 0);
        // 更新会话名称
        if (msg.sessionId && sessions[msg.sessionId] && msg.name) {
          sessions[msg.sessionId].name = msg.name;
          const tab = document.querySelector(`[data-session-id="${msg.sessionId}"] .tab-name`);
          if (tab) tab.textContent = msg.name;
        }
        // 重新 attach 已有 PTY，恢复历史内容
        if (msg.sessionId && sessions[msg.sessionId]) {
          switchSession(msg.sessionId);
          // 恢复 scrollback（PTY 还活着，新输出会实时过来，但旧的要写入）
          const content = msg.snapshot || msg.scrollback;
          if (content && content.length > 0) {
            queueTerminalWrite(msg.sessionId, content);
            // 记录已加载行数（用于动态加载更早的历史）
            scrollbackLoadedLines[msg.sessionId] = (content.match(/\n/g) || []).length;
            log('[msg] attached 已恢复 snapshot/scrollback, 长度:', content.length, '行数:', scrollbackLoadedLines[msg.sessionId]);
          }
        }
        break;
      case 'closed':
        // 服务器通知关闭
        if (sessions[msg.sessionId]) closeSession(msg.sessionId);
        break;
      case 'renamed':
        if (sessions[msg.sessionId] && msg.name) {
          sessions[msg.sessionId].name = msg.name;
          const nameEl = document.querySelector(`[data-session-id="${msg.sessionId}"] .tab-name`);
          if (nameEl) nameEl.textContent = msg.name;
        }
        break;
      case 'persistentChanged':
        log('[msg] persistentChanged sessionId:', msg.sessionId, 'persistent:', msg.persistent);
        if (sessions[msg.sessionId]) {
          sessions[msg.sessionId].persistent = msg.persistent === true;
          updateTabDot(msg.sessionId, msg.persistent === true);
        }
        break;
      case 'orphanStatus': {
        const ptyCount = Number(msg.ptyCount) || 0;
        const historyCount = Number(msg.historyCount) || 0;
        const ptyCountEl = document.getElementById('orphan-pty-count');
        const historyCountEl = document.getElementById('orphan-history-count');
        const cleanupButton = document.getElementById('btn-cleanup-orphans');
        if (ptyCountEl) ptyCountEl.textContent = String(ptyCount);
        if (historyCountEl) historyCountEl.textContent = String(historyCount);
        if (cleanupButton) {
          cleanupButton.disabled = ptyCount + historyCount === 0;
          cleanupButton.textContent = '一键清理';
        }
        if (msg.cleaned) {
          showToast(`已清理 ${msg.deletedPtyCount || 0} 个孤儿会话、${msg.deletedHistoryCount || 0} 组历史记录`, 'success');
        }
        break;
      }
      case 'kicked':
        if (isLoggedIn && !isKicked) {
          isKicked = true;
          isLoggedIn = false;
          clearInterval(heartbeatTimer);
          closeModal($modalNewSession);  // 关闭新建弹窗
          // 切换到登录界面，再显示错误提示
          document.getElementById('topbar').classList.add('hidden');
          document.getElementById('terminal-area').classList.add('hidden');
          document.getElementById('login-screen').classList.remove('hidden');
          document.getElementById('login-password').value = '';
          // 关闭旧 WS，立刻建立新连接（确保点登录时 WS 在线）
          if (ws) { ws.onclose = null; ws.close(); }
          connect();
          const errEl = document.getElementById('login-error');
          if (errEl) {
            errEl.textContent = '当前账号在另一处登录，会话已断开';
            errEl.classList.remove('hidden');
          }
        }
        break;
      case 'pong':
        break;
    }
  };

  ws.onclose = () => {
    clearInterval(heartbeatTimer);
    if (!isKicked) setTimeout(connect, 3000);
  };

  ws.onerror = (err) => console.error('[WS] error:', err);
}

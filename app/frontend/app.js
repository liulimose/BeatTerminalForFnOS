// app.js — 入口：启动、登录、重连、顶层事件

// ==================== 顶部栏按钮 ====================
$btnTheme.addEventListener('click', () => {
  applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
});



// ==================== 启动 ====================
// 页面加载时先隐藏 terminal，确保在 auth 之前不显示
document.getElementById('topbar').classList.add('hidden');
document.getElementById('terminal-area').classList.add('hidden');
// 登录界面也要同步主题（并从服务端加载用户偏好）
loadPreferencesFromServer();

/**
 * 立即断开旧 WS，清空会话，切换回登录界面，并发起新连接
 */
function forceReconnect() {
  if (ws) { ws.onclose = null; ws.close(); }
  ws = null;
  isKicked = false;
  isLoggedIn = false;
  clearInterval(heartbeatTimer);
  closeModal($modalNewSession);  // 关闭新建弹窗
  Object.keys({ ...sessions }).forEach(id => closeSession(id));
  activeSessionId = null;
  document.getElementById('topbar').classList.add('hidden');
  document.getElementById('terminal-area').classList.add('hidden');
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('login-password').value = '';
  connect();
}


// 登录按钮
document.getElementById('btn-login').addEventListener('click', () => {
  const pwd = document.getElementById('login-password').value;
  if (!pwd) return;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'auth', password: pwd }));
  }
});

// 回车登录
document.getElementById('login-password').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    document.getElementById('btn-login').click();
  }
});

// 页面刷新/关闭时关闭 WS（不清 PTY，允许重连恢复）
window.addEventListener('beforeunload', () => {
  if (ws) {
    ws.onclose = null;  // 防止自动重连
    ws.close();
  }
});

// 启动时先连接 WS，等 auth 结果再决定显示哪个界面
connect();


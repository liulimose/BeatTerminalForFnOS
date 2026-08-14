'use strict';

const pty = require('./pty');
const ssh = require('./ssh');
const auth = require('./auth');

// 日志辅助：带时间戳
const ts = () => new Date().toISOString().slice(11, 23);
const log = (...args) => console.log(`[${ts()}]`, ...args);

// 主动 socket（当前已认证的连接）
let activeSocket = null;

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function kickActive() {
  if (!activeSocket) return;
  try {
    send(activeSocket, { type: 'kicked' });
    activeSocket.close();
  } catch (_) {}
}

function getOrphans(visibleSessionIds) {
  const visible = new Set(Array.isArray(visibleSessionIds)
    ? visibleSessionIds.filter(id => typeof id === 'string').slice(0, 1000)
    : []);
  const persistent = new Set(pty.loadAllSessions().map(session => session.sessionId).filter(Boolean));
  const livePty = pty.liveSessionIds();
  const liveSsh = ssh.liveSessionIds();
  const orphanPty = livePty.filter(id => !visible.has(id));
  const orphanSsh = liveSsh.filter(id => !visible.has(id));
  const protectedIds = new Set([...visible, ...persistent, ...livePty, ...liveSsh]);
  const history = pty.orphanHistoryIds([...protectedIds]);
  return { orphanPty, orphanSsh, history };
}

function orphanStatus(orphans) {
  return {
    type: 'orphanStatus',
    ptyCount: orphans.orphanPty.length + orphans.orphanSsh.length,
    historyCount: orphans.history.length,
  };
}

function handleConnection(ws) {
  let state = 'waiting'; // 'waiting' | 'active'

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    // 阶段 1: 等待认证
    if (state === 'waiting') {
      if (msg.type === 'auth') {
        log('[auth] 收到认证请求, password 长度:', msg.password ? msg.password.length : 0);
        if (!auth.hasPassword()) {
          log('[auth] ❌ 密码未设置');
          send(ws, { type: 'auth', success: false, error: '密码未设置' });
          return;
        }
        if (!auth.check(msg.password)) {
          log('[auth] ❌ 密码错误');
          send(ws, { type: 'auth', success: false, error: '密码错误' });
          return;
        }
        state = 'active';
        if (activeSocket) {
          log('[auth] 踢掉旧连接:', activeSocket === ws ? 'self' : 'other');
          kickActive();
        }
        activeSocket = ws;
        pty.setActiveWs(ws);

        // 认证成功：发送 persisted sessions 列表 + 当前活着的 sessionId 列表
        const persisted = pty.loadAllSessions();
        const livePty = pty.liveSessionIds();
        const liveSsh = ssh.liveSessionIds();
        const live = [...livePty, ...liveSsh];
        log('[auth] ✅ 认证成功, persisted sessions:', persisted.length, '| live PTYs:', livePty.length, '| live SSH:', liveSsh.length, '| live ids:', live);

        send(ws, {
          type: 'auth',
          success: true,
          sessions: persisted,
          liveSessionIds: live,
        });
        return;
      }
    }

    // 阶段 2: 已认证
    if (state === 'active' && activeSocket === ws) {
      switch (msg.type) {
        case 'create': {
          const sessionId = msg.sessionId;
          const cols = msg.cols || 80;
          const rows = msg.rows || 24;
          const isSsh = !!(msg.ssh && msg.ssh.host);
          log('[create] sessionId:', sessionId, 'cols:', cols, 'rows:', rows, 'persistent:', msg.persistent, '| type:', isSsh ? 'ssh' : 'terminal', '| hasSession pty:', pty.hasSession(sessionId), '| hasSession ssh:', ssh.hasSession(sessionId));

          if (isSsh) {
            // SSH 会话
            if (ssh.hasSession(sessionId)) {
              // SSH 连接已存在，attach 到新 WS
              log('[create] attach 已有 SSH, sessionId:', sessionId);
              ssh.attach(sessionId, ws);
              const entryMeta = ssh.getSessionMeta(sessionId);
              send(ws, { type: 'attached', sessionId, name: entryMeta ? entryMeta.name : undefined });
            } else {
              // 新建 SSH 连接
              const { host, port, user, auth, password, privateKey, passphrase } = msg.ssh;
              if (!host) {
                send(ws, { type: 'error', sessionId, message: 'SSH 主机地址不能为空' });
                return;
              }
              ssh.create(sessionId, ws, cols, rows, {
                host, port, user,
                auth: auth || 'password',
                password,
                privateKey,
                passphrase,
              }, { name: msg.name, persistent: msg.persistent });
              log('[create] SSH 创建中, sessionId:', sessionId, '| live SSH now:', ssh.liveSessionIds());
            }
          } else {
            // 本地 PTY 会话
            if (pty.hasSession(sessionId)) {
              log('[create] attach 已有 PTY, sessionId:', sessionId);
              pty.attach(sessionId, ws);
              const entryMeta = pty.getSessionMeta(sessionId);
              const snapshot = pty.loadSnapshot(sessionId);
              const scrollback = snapshot ? null : pty.loadScrollback(sessionId);
              log('[create] attached, snapshot length:', snapshot ? snapshot.length : 0, 'scrollback length:', scrollback ? scrollback.length : 0);
              send(ws, { type: 'attached', sessionId, name: entryMeta ? entryMeta.name : undefined, snapshot, scrollback });
            } else {
              pty.create(sessionId, ws, cols, rows, {
                name: msg.name,
                persistent: msg.persistent,
                initialCwd: msg.initialCwd,
                promptStyle: msg.promptStyle,
              });
              log('[create] ✅ 新建 PTY, live now:', pty.liveSessionIds());
              const entryMeta = pty.getSessionMeta(sessionId);
              const snapshot = pty.loadSnapshot(sessionId);
              const scrollback = snapshot ? null : pty.loadScrollback(sessionId);
              log('[create] snapshot length:', snapshot ? snapshot.length : 0, 'scrollback length:', scrollback ? scrollback.length : 0);
              send(ws, { type: 'created', sessionId, name: entryMeta ? entryMeta.name : undefined, snapshot, scrollback });
            }
          }
          break;
        }
        case 'data': {
          // 不打印 data 内容，只打印 sessionId
          log('[data] sessionId:', msg.sessionId, 'len:', msg.data ? msg.data.length : 0);
          if (pty.hasSession(msg.sessionId)) {
            pty.write(msg.sessionId, msg.data);
          } else if (ssh.hasSession(msg.sessionId)) {
            ssh.write(msg.sessionId, msg.data);
          }
          break;
        }
        case 'resize': {
          log('[resize] sessionId:', msg.sessionId, 'cols:', msg.cols, 'rows:', msg.rows);
          if (pty.hasSession(msg.sessionId)) {
            pty.resize(msg.sessionId, msg.cols, msg.rows);
          } else if (ssh.hasSession(msg.sessionId)) {
            ssh.resize(msg.sessionId, msg.cols, msg.rows);
          }
          break;
        }
        case 'rename': {
          const sessionId = msg.sessionId;
          const name = String(msg.name || '').trim().slice(0, 40);
          if (!sessionId || !name) break;
          if (pty.hasSession(sessionId)) {
            pty.updateMeta(sessionId, { name });
          } else if (ssh.hasSession(sessionId)) {
            ssh.updateMeta(sessionId, { name });
          }
          send(ws, { type: 'renamed', sessionId, name });
          break;
        }
        case 'togglePersistent': {
          const sessionId = msg.sessionId;
          const target = msg.persistent === true;
          log('[togglePersistent] sessionId:', sessionId, '→', target);
          if (pty.hasSession(sessionId)) {
            const newVal = pty.setPersistent(sessionId, target);
            send(ws, { type: 'persistentChanged', sessionId, persistent: newVal });
          }
          break;
        }
        case 'scanOrphans': {
          send(ws, orphanStatus(getOrphans(msg.sessionIds)));
          break;
        }
        case 'cleanupOrphans': {
          const orphans = getOrphans(msg.sessionIds);
          for (const id of orphans.orphanPty) pty.kill(id);
          for (const id of orphans.orphanSsh) ssh.destroy(id);
          const historyDeleted = pty.deleteHistory(orphans.history);
          log('[cleanupOrphans] PTY/SSH:', orphans.orphanPty.length + orphans.orphanSsh.length, '| history:', historyDeleted);
          send(ws, {
            ...orphanStatus(getOrphans(msg.sessionIds)),
            cleaned: true,
            deletedPtyCount: orphans.orphanPty.length + orphans.orphanSsh.length,
            deletedHistoryCount: historyDeleted,
          });
          break;
        }
        case 'saveScrollback': {
          // 前端关闭会话时把滚动历史追加保存到文件（滚动，超100K行截断旧行）
          const content = msg.content || '';
          const lines = content.split('\n').length;
          log('[saveScrollback] sessionId:', msg.sessionId, 'content len:', content.length, 'lines:', lines);
          pty.saveScrollback(msg.sessionId, content);
          break;
        }
        case 'saveSnapshot': {
          if (msg.sessionId) {
            pty.saveSnapshot(msg.sessionId, msg.content || '');
          }
          break;
        }
        case 'appendScrollback': {
          // 前端把终端收到的实时数据追加写入滚动文件（实时保存所有输出）
          if (msg.sessionId && msg.data) {
            pty.appendScrollback(msg.sessionId, msg.data);
          }
          break;
        }
        case 'loadScrollback': {
          // 前端恢复离线会话时一次性加载最近的历史内容
          log('[loadScrollback] 请求, sessionId:', msg.sessionId);
          const snapshot = pty.loadSnapshot(msg.sessionId);
          const scrollback = snapshot ? null : pty.loadScrollback(msg.sessionId);
          log('[loadScrollback] snapshot 长度:', snapshot ? snapshot.length : 0, 'scrollback 长度:', scrollback ? scrollback.length : 0);
          send(ws, { type: 'scrollback', sessionId: msg.sessionId, snapshot, scrollback });
          break;
        }
        case 'loadScrollbackLines': {
          // 前端动态加载更早的历史记录
          const result = pty.loadScrollbackAfterOffset(msg.sessionId, msg.skipLines || 0, 500);
          send(ws, { type: 'scrollbackLines', sessionId: msg.sessionId, ...result });
          break;
        }
        case 'close': {
          log('[close] sessionId:', msg.sessionId);
          if (pty.hasSession(msg.sessionId)) {
            pty.kill(msg.sessionId);
            log('[close] kill PTY 后 live:', pty.liveSessionIds());
          } else if (ssh.hasSession(msg.sessionId)) {
            ssh.destroy(msg.sessionId);
            log('[close] destroy SSH 后 live:', ssh.liveSessionIds());
          }
          send(ws, { type: 'closed', sessionId: msg.sessionId });
          break;
        }
        case 'ping':
          break;
        default:
          log('[msg] unknown type:', msg.type);
      }
    } else {
      log('[msg] 未授权消息 type:', msg.type, 'state:', state, 'activeSocket===ws:', activeSocket === ws);
    }
  });

  ws.on('close', () => {
    log('[ws] 连接关闭, was activeSocket:', activeSocket === ws);
    if (activeSocket === ws) {
      // 清理临时 PTY 会话
      const tempPty = pty.getNonPersistentSessionIds();
      for (const id of tempPty) {
        log('[ws] 清理临时 PTY:', id);
        pty.kill(id);
      }
      // 清理临时 SSH 会话
      const tempSsh = ssh.getNonPersistentSessionIds();
      for (const id of tempSsh) {
        log('[ws] 清理临时 SSH:', id);
        ssh.destroy(id);
      }
      pty.setActiveWs(null);
      activeSocket = null;
      log('[ws] activeSocket 已清除, live PTY:', pty.liveSessionIds(), '| live SSH:', ssh.liveSessionIds());
    }
  });

  ws.on('error', (err) => {
    console.error(`[${ts()}] [WS] error:`, err.message);
  });

  log('[ws] 新连接');
}

function setupPassword(pwd) {
  auth.setPassword(pwd);
}

function verifyPassword(pwd) {
  return auth.check(pwd);
}

function changePassword(newPwd) {
  auth.setPassword(newPwd);
}

module.exports = { handleConnection, setupPassword, verifyPassword, changePassword };

'use strict';

const { Client } = require('ssh2');
const crypto = require('crypto');

// 日志
const ts = () => new Date().toISOString().slice(11, 23);
const log = (...args) => console.log(`[${ts()}] [ssh]`, ...args);
const plog = (...args) => console.log(`[${ts()}] [pty]`, ...args);

// 顺序 ID 管理（同 pty.js）
let nextId = 1;
const usedIds = new Set();

function allocId() {
  let id = nextId;
  while (usedIds.has(id)) id++;
  usedIds.add(id);
  nextId = id + 1;
  return id;
}

function freeId(id) {
  usedIds.delete(id);
  if (id < nextId) nextId = id;
}

// SSH 会话: sessionId -> { client, stream, meta }
const activeSsh = new Map();

function sendToWs(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

// 连接 SSH
function create(sessionId, ws, cols, rows, { host, port = 22, user, auth = 'password', password, privateKey, passphrase } = {}, extraMeta = {}) {
  log('[create] sessionId:', sessionId, 'host:', host, 'port:', port, 'user:', user, 'auth:', auth);

  // 分配顺序 ID
  const seqId = allocId();

  // 清理旧连接（防止重复 sessionId）
  if (activeSsh.has(sessionId)) {
    destroy(sessionId);
  }

  const client = new Client();
  const meta = {
    sessionId, seqId,
    type: 'ssh',
    host, port, user,
    name: extraMeta.name || `SSH ${host}`,
    cols, rows,
    createdAt: new Date().toISOString(),
    ...extraMeta,
  };

  client.on('ready', () => {
    log('[create] SSH connected, requesting shell...');
    client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (err) {
        log('[create] shell error:', err.message);
        sendToWs(ws, { type: 'exit', sessionId });
        sendToWs(ws, { type: 'error', sessionId, message: 'Shell 请求失败: ' + err.message });
        return;
      }
      log('[create] shell opened, sessionId:', sessionId);
      activeSsh.set(sessionId, { client, stream, meta, ws });

      stream.on('data', (data) => {
        const entry = activeSsh.get(sessionId);
        if (entry) sendToWs(entry.ws, { type: 'data', sessionId, data: data.toString('utf8') });
      });

      stream.stderr.on('data', (data) => {
        const entry = activeSsh.get(sessionId);
        if (entry) sendToWs(entry.ws, { type: 'data', sessionId, data: data.toString('utf8') });
      });

      stream.on('close', () => {
        log('[create] stream closed, sessionId:', sessionId);
        const entry = activeSsh.get(sessionId);
        if (entry) {
          sendToWs(entry.ws, { type: 'exit', sessionId });
          sendToWs(entry.ws, { type: 'closed', sessionId });
          entry.client.end();
          activeSsh.delete(sessionId);
          freeId(entry.meta.seqId);
        }
      });

      // 通知前端创建成功
      sendToWs(ws, { type: 'created', sessionId, name: meta.name });
    });
  });

  client.on('error', (err) => {
    log('[create] SSH error:', err.message);
    const entry = activeSsh.get(sessionId);
    if (entry) {
      sendToWs(entry.ws, { type: 'exit', sessionId });
      sendToWs(entry.ws, { type: 'error', sessionId, message: 'SSH 连接失败: ' + err.message });
      sendToWs(entry.ws, { type: 'closed', sessionId });
      activeSsh.delete(sessionId);
      freeId(entry.meta.seqId);
    }
  });

  client.on('close', () => {
    log('[create] SSH connection closed');
  });

  // 构建连接配置
  const connConfig = {
    host,
    port,
    username: user,
    readyTimeout: 15000,
    keepaliveInterval: 25000,
  };

  if (auth === 'password') {
    connConfig.password = password || '';
  } else if (auth === 'key') {
    try {
      connConfig.privateKey = privateKey || '';
      if (passphrase) {
        // 如果私钥有密码，用 passphrase 解密
        // ssh2 会自动处理有无 passphrase 的情况
      }
    } catch (e) {
      log('[create] key parse error:', e.message);
      sendToWs(ws, { type: 'error', sessionId, message: '密钥格式错误: ' + e.message });
      return;
    }
  }

  log('[create] connecting to', host + ':' + port, '...');
  client.connect(connConfig);

  // 记录（连接中，未完成）
  activeSsh.set(sessionId, { client, stream: null, meta, ws });
  return client;
}

function write(sessionId, data) {
  const entry = activeSsh.get(sessionId);
  if (entry && entry.stream) {
    entry.stream.write(data);
  }
}

function resize(sessionId, cols, rows) {
  const entry = activeSsh.get(sessionId);
  if (entry && entry.stream) {
    try { entry.stream.setWindow(rows, cols, 0, 0); } catch (_) {}
    entry.meta.cols = cols;
    entry.meta.rows = rows;
  }
}

function updateMeta(sessionId, metaUpdate) {
  const entry = activeSsh.get(sessionId);
  if (!entry) return;
  entry.meta = { ...entry.meta, ...metaUpdate };
}

function destroy(sessionId) {
  const entry = activeSsh.get(sessionId);
  if (entry) {
    log('[destroy] sessionId:', sessionId);
    if (entry.stream) {
      try { entry.stream.close(); } catch (_) {}
    }
    try { entry.client.end(); } catch (_) {}
    activeSsh.delete(sessionId);
    freeId(entry.meta.seqId);
  }
}

function hasSession(sessionId) {
  return activeSsh.has(sessionId);
}

function liveSessionIds() {
  return [...activeSsh.keys()];
}

function getSessionMeta(sessionId) {
  const entry = activeSsh.get(sessionId);
  return entry ? entry.meta : null;
}

function getNonPersistentSessionIds() {
  const ids = [];
  for (const [sessionId, entry] of activeSsh) {
    if (entry.meta && entry.meta.persistent !== true) ids.push(sessionId);
  }
  return ids;
}

// attach 已有 SSH 到新 WebSocket（重连时不杀连接）
function attach(sessionId, ws) {
  const entry = activeSsh.get(sessionId);
  if (!entry) return null;
  entry.ws = ws;
  log('[attach] SSH sessionId:', sessionId, 'WS updated');
  return entry;
}

module.exports = { create, write, resize, updateMeta, destroy, hasSession, liveSessionIds, getSessionMeta, getNonPersistentSessionIds, attach };

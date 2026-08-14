'use strict';

const pty = require('node-pty');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ts = () => new Date().toISOString().slice(11, 23);
const plog = (...args) => console.log(`[${ts()}] [pty]`, ...args);

// 顺序 ID 管理（类似文件描述符）
let nextId = 1;       // 下一个可分配 ID
const usedIds = new Set(); // 当前正在使用的 ID 集合

function allocId() {
  let id = nextId;
  // 跳过已使用的 ID，找最小可用
  while (usedIds.has(id)) id++;
  usedIds.add(id);
  nextId = id + 1;  // 下次从下一个开始找
  plog('allocId:', id, '| nextId now:', nextId, '| usedIds:', [...usedIds]);
  return id;
}

function freeId(id) {
  usedIds.delete(id);
  if (id < nextId) nextId = id;  // 回收的 ID 比当前小，下次从这里开始找
  plog('freeId:', id, '| nextId now:', nextId, '| usedIds now:', [...usedIds]);
}

// 多会话管理: sessionId -> { pty }
const activePtys = new Map();

// 全局 active WS（单点登录模型）
let currentWs = null;
function setActiveWs(ws) { plog('setActiveWs', ws ? 'set' : 'null'); currentWs = ws; }
function getActiveWs() { return currentWs; }

// 数据目录
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');

function ensureSessionsDir() {
  if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

function sessionFile(sessionId) {
  return path.join(SESSIONS_DIR, sessionId + '.json');
}

// 滚动历史记录文件
const MAX_SCROLLBACK_LINES = 100000;
const RESTORE_LINES = 10000;
const scrollbackWriteQueues = new Map();

function scrollbackFile(sessionId) {
  return path.join(SESSIONS_DIR, 'scrollback_' + sessionId + '.log');
}

function snapshotFile(sessionId) {
  return path.join(SESSIONS_DIR, 'snapshot_' + sessionId + '.txt');
}

function orphanHistoryIds(protectedSessionIds = []) {
  ensureSessionsDir();
  const protectedIds = new Set(protectedSessionIds);
  const historyIds = new Set();
  try {
    for (const filename of fs.readdirSync(SESSIONS_DIR)) {
      let match = filename.match(/^scrollback_(.+)\.log$/);
      if (!match) match = filename.match(/^snapshot_(.+)\.txt$/);
      if (match && !protectedIds.has(match[1])) historyIds.add(match[1]);
    }
  } catch (_) {}
  return [...historyIds];
}

function deleteHistory(sessionIds = []) {
  let deleted = 0;
  for (const sessionId of new Set(sessionIds)) {
    let removed = false;
    for (const file of [scrollbackFile(sessionId), snapshotFile(sessionId)]) {
      try {
        if (fs.existsSync(file)) {
          fs.unlinkSync(file);
          removed = true;
        }
      } catch (_) {}
    }
    if (removed) deleted++;
  }
  return deleted;
}

function stripClearSequences(data) {
  if (!data) return data;
  return data
    .replace(/\x1b\[H\x1b\[(?:2|3)J/g, '')
    .replace(/\x1b\[(?:2|3)J/g, '')
    .replace(/\x1b\[H/g, '');
}

function stripTerminalProtocolSequences(data) {
  if (!data) return data;
  return stripClearSequences(data)
    // DA/DA2 queries and responses.
    .replace(/\x1b\[(?:\?|>)[0-9;]*c/g, '')
    .replace(/\x1b\[c/g, '')
    // OSC color queries and responses, terminated by ST or BEL.
    .replace(/\x1b\](?:10|11|12);(?:\?|rgb:[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4})(?:\x1b\\|\x07)/g, '')
    // Clean up fragments already persisted by older versions.
    .replace(/\]?(?:10|11|12);rgb:0000\/0000\/0000/g, '')
    .replace(/rgb:0000\/0000\/0000/g, '');
}

function normalizeSnapshotContent(content) {
  const normalized = [];
  let previousBlank = false;
  for (const line of (content || '').split(/\r?\n/)) {
    const blank = line.trim().length === 0;
    if (blank && previousBlank) continue;
    normalized.push(line);
    previousBlank = blank;
  }
  while (normalized.length > 0 && normalized[normalized.length - 1].trim().length === 0) {
    normalized.pop();
  }
  return normalized.join('\n');
}

function normalizeFrontendClearSequences(data, rows = 24) {
  if (!data) return data;
  const softClear = '\r\n'.repeat(Math.max(1, Math.min(200, rows))) + '\x1b[H';
  return data
    .replace(/\x1b\[H\x1b\[(?:2|3)J/g, softClear)
    .replace(/\x1b\[(?:2|3)J\x1b\[H/g, softClear)
    .replace(/\x1b\[(?:2|3)J/g, softClear);
}

// 追加保存滚动历史内容（滚动写入，超100K行则从头截断旧行）
function saveScrollback(sessionId, content) {
  try {
    const file = scrollbackFile(sessionId);
    content = stripTerminalProtocolSequences(content);
    if (!content || content.length === 0) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return;
    }
    const lines = content.split('\n');
    let existingLines = [];
    if (fs.existsSync(file)) {
      const existing = fs.readFileSync(file, 'utf8');
      existingLines = existing.split('\n');
    }
    const allLines = [...existingLines, ...lines].slice(-MAX_SCROLLBACK_LINES);
    fs.writeFileSync(file, allLines.join('\n'), 'utf8');
    plog('saveScrollback: saved', allLines.length, 'lines for', sessionId);
  } catch (_) {}
}

function saveSnapshot(sessionId, content) {
  try {
    ensureSessionsDir();
    const file = snapshotFile(sessionId);
    content = stripTerminalProtocolSequences(content || '');
    if (!content) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return;
    }
    content = normalizeSnapshotContent(content).split('\n').slice(-RESTORE_LINES).join('\n');
    fs.writeFileSync(file, content, 'utf8');
  } catch (_) {}
}

function loadSnapshot(sessionId) {
  try {
    const file = snapshotFile(sessionId);
    if (!fs.existsSync(file)) return null;
    return normalizeSnapshotContent(stripTerminalProtocolSequences(fs.readFileSync(file, 'utf8'))) || null;
  } catch (_) { return null; }
}

function flushScrollbackQueue(sessionId) {
  const queued = scrollbackWriteQueues.get(sessionId);
  if (!queued || queued.writing) return;
  clearTimeout(queued.timer);
  queued.timer = null;
  const content = queued.chunks.splice(0).join('');
  if (!content) return;
  queued.writing = true;
  ensureSessionsDir();
  const file = scrollbackFile(sessionId);
  fs.appendFile(file, content, 'utf8', (err) => {
    queued.writing = false;
    if (queued.chunks.length) {
      queued.timer = setTimeout(() => flushScrollbackQueue(sessionId), 50);
    } else {
      scrollbackWriteQueues.delete(sessionId);
    }
    if (err) return;
    fs.stat(file, (statErr, stats) => {
      if (statErr || stats.size / 80 <= MAX_SCROLLBACK_LINES * 1.5) return;
      fs.readFile(file, 'utf8', (readErr, existing) => {
        if (readErr) return;
        const lines = existing.split('\n').slice(-MAX_SCROLLBACK_LINES);
        fs.writeFile(file, lines.join('\n'), 'utf8', () => {});
      });
    });
  });
}

// 实时输出先短暂合并再异步落盘，避免每个 PTY 小数据块都阻塞 Node 事件循环。
function appendScrollback(sessionId, data) {
  data = stripTerminalProtocolSequences(data);
  if (!data || data.length === 0) return;
  const queued = scrollbackWriteQueues.get(sessionId);
  if (queued) {
    queued.chunks.push(data);
    if (!queued.writing && !queued.timer) {
      queued.timer = setTimeout(() => flushScrollbackQueue(sessionId), 50);
    }
    return;
  }
  const entry = { chunks: [data], timer: null, writing: false };
  entry.timer = setTimeout(() => flushScrollbackQueue(sessionId), 50);
  scrollbackWriteQueues.set(sessionId, entry);
}

// 加载最后 N 行（恢复时用）
function loadScrollback(sessionId, count = RESTORE_LINES) {
  plog('[loadScrollback] sessionId:', sessionId, 'count:', count);
  try {
    const file = scrollbackFile(sessionId);
    plog('[loadScrollback] file:', file);
    if (!fs.existsSync(file)) { plog('[loadScrollback] 文件不存在'); return null; }
    const content = stripTerminalProtocolSequences(fs.readFileSync(file, 'utf8'));
    const allLines = content.split('\n');
    const start = Math.max(0, allLines.length - count);
    const result = allLines.slice(start).join('\n') || null;
    plog('[loadScrollback] 返回, lines:', allLines.length, '| content length:', result ? result.length : 0);
    return result;
  } catch (e) { plog('[loadScrollback] 错误:', e.message); return null; }
}

// 从开头跳过 N 行后读取下一批（动态加载）
function loadScrollbackAfterOffset(sessionId, skipLines, count = 500) {
  try {
    const file = scrollbackFile(sessionId);
    if (!fs.existsSync(file)) return { lines: null, totalLines: 0, hasMore: false };
    const content = stripTerminalProtocolSequences(fs.readFileSync(file, 'utf8'));
    const allLines = content.split('\n');
    const start = Math.min(skipLines, allLines.length);
    const end = Math.min(start + count, allLines.length);
    const lines = allLines.slice(start, end);
    return {
      lines: lines.join('\n') || null,
      totalLines: allLines.length,
      hasMore: end < allLines.length,
    };
  } catch (_) { return { lines: null, totalLines: 0, hasMore: false }; }
}

// 删除滚动历史文件
function deleteScrollback(sessionId) {
  try {
    const file = scrollbackFile(sessionId);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch (_) {}
}

function resolveUser() {
  try {
    const passwd = execSync('getent passwd', { encoding: 'utf8' });
    const lines = passwd.split('\n');
    for (const line of lines) {
      if (!line) continue;
      const parts = line.split(':');
      if (parts.length < 7) continue;
      const username = parts[0];
      const uid = parseInt(parts[2], 10);
      const gid = parseInt(parts[3], 10);
      const shell = parts[6];
      const home = parts[5];
      // fnOS 第一个普通用户 uid=1000
      if (uid !== 1000) continue;
      if (shell.includes('nologin') || shell === '/bin/false') continue;
      try { require('fs').accessSync(home); } catch { continue; }
      return { username, uid, gid, home };
    }
  } catch (_) {}
  return null;
}

// ==================== 终端查询拦截器 ====================
// vi/vim 启动时会发送终端查询（DA1、DA2、颜色查询等）。
// xterm.js 的响应需要经过 WebSocket 往返，延迟导致 vi 读不到响应，
// 残留数据被 bash 当命令执行（乱码）。在 PTY 层同步响应，消除延迟。
const ESC = '\x1b';
const QUERY_PATTERNS = [
  { re: /\x1b\[c$/,                name: 'DA1',  response: ESC + '[?62;22c' },
  { re: /\x1b\[>c$/,               name: 'DA2',  response: ESC + '[>0;276;0c' },
  { re: /\x1b\[>0c$/,              name: 'DA2',  response: ESC + '[>0;276;0c' },
  { re: /\x1b\]10;\?\x1b\\$/,  name: 'FG?',  response: ESC + ']10;rgb:0000/0000/0000' + ESC + '\\' },
  { re: /\x1b\]11;\?\x1b\\$/,  name: 'BG?',  response: ESC + ']11;rgb:0000/0000/0000' + ESC + '\\' },
  { re: /\x1b\]12;\?\x1b\\$/,  name: 'CUR?', response: ESC + ']12;rgb:0000/0000/0000' + ESC + '\\' },
  // OSC 格式: ESC ] Ps ; Pt BEL (\x07) — 部分终端用 BEL 代替 ST
  { re: /\x1b\]10;\?\x07$/,       name: 'FG?',  response: ESC + ']10;rgb:0000/0000/0000' + ESC + '\\' },
  { re: /\x1b\]11;\?\x07$/,       name: 'BG?',  response: ESC + ']11;rgb:0000/0000/0000' + ESC + '\\' },
  { re: /\x1b\]12;\?\x07$/,       name: 'CUR?', response: ESC + ']12;rgb:0000/0000/0000' + ESC + '\\' },
];

function interceptQuery(sessionId, data) {
  for (const { re, name, response } of QUERY_PATTERNS) {
    if (re.test(data)) {
      plog(`[intercept] ${name} query for ${sessionId}, responding synchronously`);
      return response;
    }
  }
  return null;
}

function sendToWs(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

// 持久化会话元数据
function persistSession(sessionId, meta) {
  ensureSessionsDir();
  const file = sessionFile(sessionId);
  try {
    fs.writeFileSync(file, JSON.stringify(meta, null, 2));
  } catch (_) {}
}

function unpersistSession(sessionId) {
  try {
    const file = sessionFile(sessionId);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    const scrollback = scrollbackFile(sessionId);
    if (fs.existsSync(scrollback)) fs.unlinkSync(scrollback);
    const snapshot = snapshotFile(sessionId);
    if (fs.existsSync(snapshot)) fs.unlinkSync(snapshot);
  } catch (_) {}
}

// 更新已存在会话的元数据（不重启 PTY）
// metaUpdate 中的 name 为 "__AUTO__" 时，用 seqId 生成自动名称
function updateMeta(sessionId, metaUpdate) {
  const entry = activePtys.get(sessionId);
  if (!entry) return;
  const updated = { ...entry.meta, ...metaUpdate };
  if (metaUpdate.name === '__AUTO__') {
    updated.name = `终端 ${entry.meta.seqId}`;
    metaUpdate.name = updated.name;
  }
  entry.meta = updated;
  persistSession(sessionId, updated);
  plog('updateMeta: sessionId:', sessionId, '| updated:', metaUpdate);
}

// 启动时加载所有存活会话（PTY 肯定已死，只返回元数据供前端重建 UI）
function loadAllSessions() {
  ensureSessionsDir();
  try {
    const files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.json'));
    plog('loadAllSessions: found', files.length, 'session files');
    return files
      .map(f => {
        try { return JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, f), 'utf8')); }
        catch (_) { return null; }
      })
      .filter(Boolean);
  } catch (_) { return []; }
}

// 创建 PTY 并持久化
function create(sessionId, ws, cols = 80, rows = 24, extraMeta = {}) {
  plog('create START, sessionId:', sessionId, '| existing:', activePtys.has(sessionId));

  // 分配顺序 ID（类似文件描述符）
  const seqId = allocId();

  // 杀掉该 sessionId 已有 PTY
  if (activePtys.has(sessionId)) {
    const old = activePtys.get(sessionId);
    try { old.pty.kill(); } catch (_) {}
    activePtys.delete(sessionId);
    unpersistSession(sessionId);
    plog('create: 旧 PTY 已清理');
  }

  const user = resolveUser();
  // 以 root 启动，然后 su 切换用户（模拟 SSH 的 setuid 行为）
  // root su 不需要密码，切完后 sudo 需要密码
  const shell = user ? '/bin/su' : '/bin/bash';
  const shellArgs = user ? ['-', user.username] : ['-l'];
  const env = { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' };

  const p = pty.spawn(shell, shellArgs, {
    name: 'xterm-256color',
    cols, rows,
    cwd: '/',  // su - 会自动切到用户 HOME
    env,
  });



  // 把 __AUTO__ 替换成实际名称（如果需要）
  const resolvedName = (extraMeta.name === '__AUTO__') ? `终端 ${seqId}` : (extraMeta.name || 'Terminal');

  const meta = {
    sessionId,
    seqId,
    type: 'terminal',
    ...extraMeta,
    name: resolvedName,
    cols, rows,
    createdAt: new Date().toISOString(),
  };
  // 非持久会话不写文件
  if (extraMeta.persistent !== false) {
    persistSession(sessionId, meta);
    plog('create: meta 已持久化, createdAt:', meta.createdAt);
  } else {
    plog('create: 临时会话，不持久化');
  }

  p.onData((data) => {
    // 拦截终端查询，同步响应给 PTY（不经过 WebSocket 往返）
    const response = interceptQuery(sessionId, data);
    if (response) {
      try { p.write(response); } catch (_) {}
      // 从数据中去掉查询序列，防止 xterm.js 重复响应
      for (const { re } of QUERY_PATTERNS) {
        data = data.replace(re, '');
      }
      if (!data) return;  // 数据只剩查询序列，不再转发
    }
    // Ctrl+L/clear 和终端查询响应要实时显示/处理，但不能进入历史文件；
    // 否则恢复历史时会被 xterm 再次执行或显示为 rgb:0000/0000/0000 这类碎片。
    appendScrollback(sessionId, data);
    const entry = activePtys.get(sessionId);
    const targetWs = entry?.ws || currentWs;
    if (targetWs) sendToWs(targetWs, { type: 'data', sessionId, data: normalizeFrontendClearSequences(data, entry?.meta?.rows || rows) });
  });
  p.onExit(() => {
    plog('create: PTY onExit, sessionId:', sessionId, '| activePtys before:', activePtys.size);
    // 退出前把历史记录 flush 到文件（同步写入 PTY）
    try { p.write('history -a\r'); } catch (_) {}
    const entry = activePtys.get(sessionId);
    const targetWs = entry?.ws || currentWs;
    if (targetWs) { sendToWs(targetWs, { type: 'exit', sessionId }); sendToWs(targetWs, { type: 'closed', sessionId }); }
    if (entry) freeId(entry.meta.seqId);
    activePtys.delete(sessionId);
    unpersistSession(sessionId);
    plog('create: PTY onExit cleanup done, live now:', [...activePtys.keys()]);
  });

  activePtys.set(sessionId, { pty: p, meta, ws });
  const startupCommands = [];
  const promptStyle = ['two-line', 'compact', 'minimal'].includes(extraMeta.promptStyle)
    ? extraMeta.promptStyle
    : 'default';
  const loginShell = path.basename(user?.shell || 'bash');
  const bashPrompts = {
    'two-line': "export PS1='\\u@\\h:\\w\\n\\$ '",
    compact: "export PS1='\\u:\\W\\$ '",
    minimal: "export PS1='\\W \\$ '",
  };
  const zshPrompts = {
    'two-line': "export PS1=$'%n@%m:%~\\n%# '",
    compact: "export PS1='%n:%1~%# '",
    minimal: "export PS1='%1~ %# '",
  };
  if (promptStyle !== 'default') {
    const promptCommand = loginShell === 'zsh' ? zshPrompts[promptStyle] : bashPrompts[promptStyle];
    if (promptCommand) startupCommands.push(promptCommand);
  }

  const initialCwd = typeof extraMeta.initialCwd === 'string' ? extraMeta.initialCwd.trim() : '';
  if (initialCwd && !/[\0\r\n]/.test(initialCwd)) {
    try {
      if (path.isAbsolute(initialCwd) && fs.statSync(initialCwd).isDirectory()) {
        const quotedPath = "'" + initialCwd.replace(/'/g, "'\"'\"'") + "'";
        startupCommands.push(`cd -- ${quotedPath}`);
      } else {
        plog('initialCwd ignored: not an existing absolute directory:', initialCwd);
      }
    } catch (e) {
      plog('initialCwd ignored:', initialCwd, '|', e.message);
    }
  }
  // 稍等登录 shell 就绪；通过 PTY 输入，让初始化命令像手工输入一样回显。
  if (startupCommands.length > 0) {
    setTimeout(() => {
      if (activePtys.get(sessionId)?.pty === p) p.write(startupCommands.join('\r') + '\r');
    }, 150);
  }
  plog('create ✅ DONE, sessionId:', sessionId, '| seqId:', seqId, '| activePtys size:', activePtys.size, '| live ids:', [...activePtys.keys()]);
  return p;
}



// attach 已有 PTY 到新 WebSocket（重连时不杀 PTY）
function attach(sessionId, ws) {
  const entry = activePtys.get(sessionId);
  if (!entry) {
    plog('[attach] sessionId:', sessionId, '| not found');
    return null;
  }
  entry.ws = ws;
  plog('[attach] sessionId:', sessionId, '| WS 已更新');
  return entry;
}
function write(sessionId, data) {
  const entry = activePtys.get(sessionId);
  if (entry) entry.pty.write(data);
}

function resize(sessionId, cols, rows) {
  const entry = activePtys.get(sessionId);
  if (entry) {
    entry.pty.resize(cols, rows);
    entry.meta.cols = cols;
    entry.meta.rows = rows;
    persistSession(sessionId, entry.meta);
  }
}

function kill(sessionId) {
  plog('kill called, sessionId:', sessionId, '| was active:', activePtys.has(sessionId));
  const entry = activePtys.get(sessionId);
  if (entry) {
    if (entry.meta.seqId) freeId(entry.meta.seqId);
    try { entry.pty.kill(); } catch (_) {}
    activePtys.delete(sessionId);
    unpersistSession(sessionId);
    plog('kill DONE, sessionId:', sessionId, '| live now:', [...activePtys.keys()]);
  }
}

// 动态切换会话持久化状态（运行时切换，不杀 PTY）
// persistent=true: 写 metadata 文件（重启后会话还在）
// persistent=false: 删 metadata 文件（重启后会话消失，PTY 在 WS 关闭时被清理）
// 返回切换后的实际状态
function setPersistent(sessionId, persistent) {
  const entry = activePtys.get(sessionId);
  if (!entry) return false;
  entry.meta.persistent = persistent === true;
  if (entry.meta.persistent) {
    persistSession(sessionId, entry.meta);
    plog('setPersistent:', sessionId, '→ true (wrote meta)');
  } else {
    // 临时化：只删 metadata 文件，scrollback/snapshot 保留（PTY 仍活着，WS 关时被 killAll 带走）
    const file = sessionFile(sessionId);
    try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (_) {}
    plog('setPersistent:', sessionId, '→ false (deleted meta)');
  }
  return entry.meta.persistent;
}

function killAll() {
  plog('killAll called, will kill', activePtys.size, 'ptys');
  for (const [id, entry] of activePtys) {
    if (entry.meta.seqId) freeId(entry.meta.seqId);
    try { entry.pty.kill(); } catch (_) {}
    activePtys.delete(id);
    unpersistSession(id);
  }
  plog('killAll done, activePtys size:', activePtys.size);
}

// 列出所有存活 PTY 的 sessionId 列表（给 reconnect 用）
function liveSessionIds() {
  const ids = [...activePtys.keys()];
  plog('liveSessionIds:', ids.length, ids.length ? ids : '(none)');
  return ids;
}

function hasSession(sessionId) { return activePtys.has(sessionId); }

// 获取所有非持久会话的 sessionId（供 WS 关闭时清理临时会话）
function getNonPersistentSessionIds() {
  const ids = [];
  for (const [sessionId, entry] of activePtys) {
    if (entry.meta && entry.meta.persistent !== true) ids.push(sessionId);
  }
  return ids;
}

// 获取会话 meta（供 socket.js 回复 created 时带名称）
function getSessionMeta(sessionId) {
  const entry = activePtys.get(sessionId);
  return entry ? entry.meta : null;
}

module.exports = { create, attach, write, resize, kill, killAll, setActiveWs, getActiveWs, loadAllSessions, liveSessionIds, hasSession, updateMeta, setPersistent, getNonPersistentSessionIds, getSessionMeta, saveScrollback, loadScrollback, loadScrollbackAfterOffset, deleteScrollback, appendScrollback, saveSnapshot, loadSnapshot, orphanHistoryIds, deleteHistory };

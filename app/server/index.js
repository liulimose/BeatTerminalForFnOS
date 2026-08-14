'use strict';

const http = require('http');
const https = require('https');
const express = require('express');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');

const socketHandler = require('./socket');

const PORT = process.env.PORT || 8899;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const PREFERENCES_FILE = path.join(DATA_DIR, 'preferences.json');
const BG_IMAGE_FILE = path.join(DATA_DIR, 'bg-image');

// 从环境变量读取版本号（fnOS 启动时从 manifest 注入）
const APP_VERSION = process.env.TRIM_APPVER || '2.0.0';
console.log('[version] 应用版本:', APP_VERSION);

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// 启动时检测背景图，不存在则生成纯黑图片
function ensureBgImage() {
  const exts = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  for (const ext of exts) {
    if (fs.existsSync(BG_IMAGE_FILE + ext)) return;
  }
  // 生成 1x1 纯黑 PNG（最小有效文件，CSS cover 会拉伸）
  const png = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010100000000376ef9240000000a' +
    '49444154789c6260000000020001e221bc330000000049454e44ae426082', 'hex'
  );
  try {
    fs.writeFileSync(BG_IMAGE_FILE + '.png', png);
    console.log('[bg] 已生成默认纯黑背景图');
  } catch (e) {
    console.error('[bg] 生成默认背景图失败:', e.message);
  }
}
ensureBgImage();

let password = '';
let preferences = { theme: 'dark', lang: 'zh', promptStyle: 'default' };
try {
  if (fs.existsSync(CONFIG_FILE)) {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    password = cfg.password || '';
  }
  if (fs.existsSync(PREFERENCES_FILE)) {
    preferences = { ...preferences, ...JSON.parse(fs.readFileSync(PREFERENCES_FILE, 'utf8')) };
  }
} catch (_) {}

if (password) {
  socketHandler.setupPassword(password);
  console.log('[auth] 密码已加载');
} else {
  console.log('[auth] 警告：未设置密码，请访问 /api/password 设置');
}

const app = express();
const server = http.createServer(app);

const wss = new WebSocket.Server({ server });
wss.on('connection', (ws) => {
  console.log('[WS] 新连接');
  socketHandler.handleConnection(ws);
});

// 静态文件服务：拦截 index.html 请求走版本注入路由
const frontendDir = path.join(__dirname, '..', 'frontend');
app.get('/', (req, res) => {
  const indexPath = path.join(frontendDir, 'index.html');
  let html = fs.readFileSync(indexPath, 'utf8');
  html = html.replace(/{{VERSION}}/g, APP_VERSION);
  res.type('html').send(html);
});
app.use((req, res, next) => {
  if (req.path === '/index.html') {
    const indexPath = path.join(frontendDir, 'index.html');
    let html = fs.readFileSync(indexPath, 'utf8');
    html = html.replace(/{{VERSION}}/g, APP_VERSION);
    return res.type('html').send(html);
  }
  next();
});
// fnOS 官方 SDK 以 ESM 形式提供，只暴露它的浏览器产物，不对外开放 node_modules。
app.get('/lib/trim-web-app.js', (_, res) => {
  res.sendFile(path.join(__dirname, '..', 'node_modules', '@trimjs', 'web-app', 'dist', 'index.js'));
});
app.use(express.static(frontendDir, { index: false }));
app.use(express.json());

app.get('/api/health', (_, res) => res.json({ ok: true }));
app.get('/api/version', (_, res) => res.json({ version: APP_VERSION }));

// 获取背景图片
app.get('/api/bg-image', (req, res) => {
  const exts = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  for (const ext of exts) {
    const filePath = BG_IMAGE_FILE + ext;
    if (fs.existsSync(filePath)) {
      const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' };
      res.type(mime[ext] || 'image/jpeg');
      return fs.createReadStream(filePath).pipe(res);
    }
  }
  // 理论上不会走到这（启动时已生成）
  res.status(404).json({ error: 'no background image' });
});

// 上传背景图片（multipart/form-data，字段名 file）
const multer = require('multer');
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, DATA_DIR),
    filename: (req, file, cb) => {
      // 清理旧文件
      const exts = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
      for (const ext of exts) {
        const p = BG_IMAGE_FILE + ext;
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
      // 用原扩展名保存
      const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
      cb(null, 'bg-image' + ext);
    }
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, true)
});

app.post('/api/bg-image', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no file uploaded' });
  res.json({ ok: true, filename: req.file.filename });
});

// 通过URL获取图片（代理，绕过浏览器CORS）
app.get('/api/bg-image-proxy', (req, res) => {
  const url = req.query.url;
  if (!url) return res.status(400).json({ error: 'missing url' });
  const client = url.startsWith('https') ? https : http;
  client.get(url, { headers: { 'User-Agent': 'bestTerminal/2.0' } }, (upstream) => {
    // 跟随重定向
    if ([301, 302, 303, 307, 308].includes(upstream.statusCode) && upstream.headers.location) {
      return res.redirect('/api/bg-image-proxy?url=' + encodeURIComponent(upstream.headers.location));
    }
    if (upstream.statusCode !== 200) {
      return res.status(upstream.statusCode).json({ error: 'upstream returned ' + upstream.statusCode });
    }
    const contentType = upstream.headers['content-type'] || 'image/jpeg';
    res.type(contentType);
    upstream.pipe(res);
  }).on('error', (err) => {
    res.status(500).json({ error: err.message });
  });
});

// 通过URL下载图片并保存到服务端
app.post('/api/bg-image-url', express.json(), (req, res) => {
  const url = req.body.url;
  if (!url) return res.status(400).json({ error: 'missing url' });
  const client = url.startsWith('https') ? https : http;
  client.get(url, { headers: { 'User-Agent': 'bestTerminal/2.0' } }, (upstream) => {
    if ([301, 302, 303, 307, 308].includes(upstream.statusCode) && upstream.headers.location) {
      // 跟随重定向
      const redirClient = upstream.headers.location.startsWith('https') ? https : http;
      redirClient.get(upstream.headers.location, { headers: { 'User-Agent': 'bestTerminal/2.0' } }, (redirRes) => {
        if (redirRes.statusCode !== 200) return res.status(redirRes.statusCode).json({ error: 'redirect failed' });
        saveImageFromStream(redirRes, req, res);
      }).on('error', (e) => res.status(500).json({ error: e.message }));
      return;
    }
    if (upstream.statusCode !== 200) return res.status(upstream.statusCode).json({ error: 'upstream returned ' + upstream.statusCode });
    saveImageFromStream(upstream, req, res);
  }).on('error', (err) => {
    res.status(500).json({ error: err.message });
  });
});

function saveImageFromStream(stream, req, res) {
  const contentType = stream.headers['content-type'] || 'image/jpeg';
  const extMap = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };
  const ext = extMap[contentType] || '.jpg';
  // 清理旧文件
  const exts = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  for (const e of exts) {
    const p = BG_IMAGE_FILE + e;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  const filePath = BG_IMAGE_FILE + ext;
  const ws = fs.createWriteStream(filePath);
  stream.pipe(ws);
  ws.on('finish', () => res.json({ ok: true }));
  ws.on('error', (e) => res.status(500).json({ error: e.message }));
}

// 删除背景图片
app.delete('/api/bg-image', (req, res) => {
  const exts = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  let deleted = false;
  for (const ext of exts) {
    const p = BG_IMAGE_FILE + ext;
    if (fs.existsSync(p)) { fs.unlinkSync(p); deleted = true; }
  }
  res.json({ ok: deleted });
});

// 设置/修改密码（支持旧密码验证）
app.post('/api/password', (req, res) => {
  const { oldPassword, password: newPwd } = req.body;

  // 如果还没设置过密码，不需要旧密码
  if (socketHandler.verifyPassword && !socketHandler._noPassword) {
    if (oldPassword !== undefined && !socketHandler.verifyPassword(oldPassword)) {
      return res.status(403).json({ error: '原密码错误' });
    }
  }

  if (!newPwd || newPwd.length < 6) {
    return res.status(400).json({ error: '新密码至少 6 位' });
  }

  try {
    socketHandler.changePassword(newPwd);
    console.log('[auth] 密码已更新');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// 获取 / 设置主题和语言偏好
function getPreferences() { return preferences; }
function savePreferences(p) {
  preferences = { ...preferences, ...p };
  try { fs.writeFileSync(PREFERENCES_FILE, JSON.stringify(preferences, null, 2)); } catch (_) {}
}

app.get('/api/preferences', (_, res) => res.json(getPreferences()));

app.post('/api/preferences', (req, res) => {
  const allowed = ['theme', 'lang', 'promptStyle'];
  const updates = {};
  for (const key of allowed) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }
  if (updates.promptStyle !== undefined &&
      !['default', 'two-line', 'compact', 'minimal'].includes(updates.promptStyle)) {
    delete updates.promptStyle;
  }
  savePreferences(updates);
  res.json(getPreferences());
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`bestTerminal V2 running on http://0.0.0.0:${PORT}`);
});

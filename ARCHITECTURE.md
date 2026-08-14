# bestTerminal V2 软件架构说明

> 版本：2.0.44 | 飞牛 NAS Web 终端模拟器

---

## 1. 项目概述

bestTerminal V2 是一款运行在飞牛 NAS（fnOS）上的 Web 终端模拟器，基于 WebSocket + node-pty 实现多会话持久化终端，支持密码认证、主题定制、滚动历史、虚拟键盘等功能。

- **前端**：xterm.js + 原生 JS（单文件 app.js），无框架依赖
- **后端**：Node.js + Express + WebSocket（模块化 auth/pty/socket/preferences）
- **通信**：WebSocket 全双工，JSON 消息协议
- **终端**：node-pty 调用系统 shell（`/bin/su - <user>` 以 root 启动后切换到 fnOS 第一个用户）

---

## 2. 架构图

```
┌─────────────────────────────────────────────────────────┐
│                     Browser (Client)                     │
│  ┌──────────┐  ┌──────────────────────────────────────┐ │
│  │  xterm.js │  │           app.js (单文件 1616 行)      │ │
│  │  Terminal  │  │  状态管理 / DOM 操作 / WS 消息处理     │ │
│  └──────────┘  └──────────────────────────────────────┘ │
│         ↕ WebSocket (JSON)                               │
└─────────────────────────────────────────────────────────┘
                          ↕
┌─────────────────────────────────────────────────────────┐
│                     fnOS (Server)                        │
│  ┌──────────────────────────────────────────────────┐  │
│  │              Express + WebSocket Server           │  │
│  │                    :8899                           │  │
│  └──────────────────────────────────────────────────┘  │
│           ↕                        ↕                     │
│  ┌─────────────┐  ┌──────────────────────────────┐     │
│  │  auth.js    │  │        socket.js             │     │
│  │  密码验证    │  │  消息路由 / 会话分发 / 踢人   │     │
│  └─────────────┘  └──────────────────────────────┘     │
│                          ↕                              │
│  ┌──────────────────────────────────────────────────┐  │
│  │                    pty.js                         │  │
│  │  node-pty 多会话管理 / scrollback / seqId 分配    │  │
│  └──────────────────────────────────────────────────┘  │
│                          ↕                              │
│  ┌──────────┐  ┌────────────────┐  ┌────────────────┐  │
│  │ preferences│  │  HTTP REST    │  │  scrollback   │  │
│  │  主题/语言  │  │  /api/password │  │  .log 文件    │  │
│  │  持久化    │  │  /api/prefs    │  │               │  │
│  └──────────┘  └────────────────┘  └────────────────┘  │
│                                                      │
│  ┌──────────────────────────────────────────────────┐ │
│  │              node-pty 进程池                      │ │
│  │  PTY A (sessionId A) → /bin/su - <fnOS-user>     │ │
│  │  PTY B (sessionId B) → /bin/su - <fnOS-user>     │ │
│  │  ...                                             │ │
│  └──────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

---

## 3. 后端模块（app/server/）

### 3.1 index.js — 入口 & HTTP 服务

```
职责：
- 加载配置（密码、用户偏好）
- 创建 HTTP 服务器（Express）
- 创建 WebSocket 服务器（ws）
- 提供 REST API：/api/health、/api/password、/api/preferences
- 初始化 auth 模块的密码
```

**关键逻辑：**
- 密码存储在 `DATA_DIR/config.json`，偏好存储在 `DATA_DIR/preferences.json`
- 第一次安装时未设置密码，访问 `/api/password` 设置
- 静态文件服务指向 `app/frontend/`，直接用 `http://host:8899/` 访问

**REST API：**
| 端点 | 方法 | 说明 |
|------|------|------|
| `/api/health` | GET | 健康检查 |
| `/api/password` | POST | 设置/修改密码（支持旧密码验证）|
| `/api/preferences` | GET/POST | 获取/保存主题、语言偏好 |

---

### 3.2 auth.js — 密码验证

```
职责：纯函数，存储和验证密码
```

```js
setPassword(pwd)   // 设置密码
check(pwd)         // 验证密码，返回 boolean
hasPassword()      // 是否已设置密码
```

- 密码以明文存储（适合内网使用）
- 仅校验密码是否相等，无加密

---

### 3.3 socket.js — WebSocket 路由核心

```
职责：连接管理、消息路由、单点登录（踢人）
```

**状态机：**
```
waiting → (收到 auth 成功) → active → (WS 关闭) → 清理临时会话
```

**消息类型（client → server）：**

| type | 用途 | 响应 |
|------|------|------|
| `auth` | 密码认证 | `{ type: 'auth', success, error, sessions, liveSessionIds }` |
| `create` | 新建/重建 PTY | `{ type: 'created', sessionId, name, scrollback }` |
| `data` | 终端输入数据 | 无（透传给 PTY）|
| `resize` | 终端尺寸变化 | 无 |
| `close` | 关闭会话 | `{ type: 'closed', sessionId }` |
| `saveScrollback` | 前端关闭时保存滚动历史 | 无 |
| `appendScrollback` | 前端实时追加滚动数据 | 无 |
| `loadScrollback` | 恢复离线会话时加载历史 | `{ type: 'scrollback', scrollback }` |
| `loadScrollbackLines` | 动态加载更早历史 | `{ type: 'scrollbackLines', lines, totalLines, hasMore }` |
| `ping` | 心跳保活 | 无 |

**单点登录（踢人）模型：**
- 新连接认证成功后，若已有活跃连接，踢掉旧连接（发送 `kicked`）
- WS 正常关闭时，清理所有临时会话（`persistent !== true`），保留持久会话
- 异地登录场景：旧连接收到 `kicked` 消息，切换回登录界面

---

### 3.4 pty.js — PTY 会话管理（核心模块）

```
职责：多会话 PTY 生命周期管理、滚动历史持久化、seqId 分配
```

**seqId（顺序 ID）分配机制：**
- 类似文件描述符，递增分配，最小复用
- `allocId()` 扫描 usedIds 找最小可用值
- `freeId(id)` 回收，nextId 回退到最小值
- seqId 用于自动命名：`终端 1`、`终端 2`...

**create 创建流程：**
```
1. 分配 seqId（allocId）
2. 杀掉已有 sessionId 的旧 PTY（防止重复）
3. 以 root 启动 /bin/su - <username>（模拟 SSH setuid 行为）
4. 分配 LC_ALL=en_US.UTF-8 环境变量
5. 监听 onData → 实时追加 scrollback + 转发给 WS
6. 监听 onExit → 发送 closed 通知 + 清理
7. 持久化 meta 到 DATA_DIR/sessions/<sessionId>.json
```

**attach vs create：**
- `create`：新建 PTY（sessionId 不存在或已死）
- `attach`：断线重连时，PTYs 还活着，直接把新 WS 绑定到已有 PTY，不杀不重建

**滚动历史三层架构：**

| 层 | 触发 | 方式 |
|----|------|------|
| `appendScrollback` | PTY 收到数据时实时追加 | `fs.appendFileSync`，无重复读文件 |
| `saveScrollback` | 前端关闭会话时一次性保存 | 全量内容覆写，超 100K 行截断旧行 |
| `loadScrollback` | 恢复离线会话时加载 | 读文件末尾 1000 行 |
| `loadScrollbackAfterOffset` | 滚动到顶部动态加载更早记录 | 跳过前 N 行读 500 行 |

**resolveUser 逻辑：**
- 读取 `getent passwd` 输出
- 找 uid=1000 且 shell 非 nologin 的第一个用户
- 该用户即为登录用户，PTY 以该用户身份运行

---

## 4. 前端模块（app/frontend/）

### 4.1 app.js — 主逻辑（1616 行，单文件）

所有前端逻辑集中在一个文件，按功能块组织（无模块化打包）：

```
配置 / 状态 / 主题 / 语言 / DOM 引用 / Toast
→ 主题 applyTheme / getTermTheme
→ 语言 applyLang / refreshI18n
→ 无会话提示 updateEmptyHint
→ Tab 管理 createTab / switchSession / makeTabsSortable
→ 会话管理 generateId / restoreSessionUI / createSession / closeSession
→ WebSocket connect / WS 消息处理（auth/created/attached/data/closed/kicked/...)
→ 弹窗 openModal / closeModal
→ 新建会话弹窗 Tab 切换（终端/SSH，密码/密钥）
→ 设置弹窗 字体/光标/滚动缓冲/主题/透明度/背景图
→ 密码修改 / 检查更新
→ 退出登录 / 强制重连 forceReconnect
→ 顶部栏按钮（主题切换/语言切换）
→ 启动初始化
→ 虚拟键盘（悬浮球 $keyball / 功能区 / 字母区 / Ctrl/Alt 修饰键）
```

**关键全局状态：**

```js
ws                  // WebSocket 实例
isKicked            // 是否被踢
isLoggedIn          // 登录成功标志
sessions            // { sessionId: { name, type, term, fitAddon, panelEl, cols, rows, persistent, resizeObserver, live } }
activeSessionId     // 当前激活的会话 ID
sessionCounter      // { terminal: N, ssh: N } 自动命名计数器
currentTheme        // 'dark' | 'light'
currentLang         // 'zh' | 'en'
terminalMode        // 'solid' | 'image'（纯色/图片）
scrollbackLoadedLines  // sessionId → 已动态加载行数（防重复加载）
```

---

### 4.2 index.html — 页面结构

```html
登录界面（#login-screen）
  └── 密码输入框 + 登录按钮 + 语言切换

顶部栏（#topbar）
  ├── Tab 栏（#tab-bar）
  │   ├── 会话 Tab（.session-tab）可切换/关闭
  │   └── 新建按钮（#btn-new-session）
  └── 操作按钮区（#topbar-actions）
      ├── 主题切换（#btn-theme）
      ├── 语言切换（#btn-lang）
      ├── 设置（#btn-settings）
      └── 退出登录（#btn-logout）

终端区域（#terminal-area）
  ├── 背景遮罩（#bg-overlay）
  ├── 会话容器（#sessions-container）
  │   └── 会话面板（.session-panel）每个会话一个
  └── 空提示（#empty-hint）

新建会话弹窗（#modal-new-session）
  ├── 终端 Tab（#tab-terminal）：名称 + 临时/持久单选 + 创建按钮
  └── SSH Tab（#tab-ssh）：名称 + 主机/端口/用户名 + 密码或密钥 + 连接按钮

设置弹窗（#modal-settings）
  ├── 外观（#tab-settings-appearance）：字体/光标/缓冲/主题网格/透明度/背景图
  ├── 密码（#tab-settings-password）：原密码/新密码/确认密码
  └── 关于（#tab-settings-about）：版本/开源协议/开发者

虚拟键盘（#keyball-wrapper + #keybar）
  ├── 悬浮球（#keyball）
  └── 按键栏（#keybar）
      ├── 功能区（#keybar-func）：方向/Esc/Tab/Enter/Ctrl/Alt
      └── 字母区（#keybar-alpha）：A~Z + 修饰键激活

Toast（#toast）
```

---

### 4.3 style.css — 样式系统

**CSS 变量主题系统：**
```css
:root {
  --bg, --surface, --surface2, --border, --text, --text-dim
  --accent, --accent-hover, --danger, --success
  --tab-active-bg, --tab-active-border
  --input-bg, --input-border, --shadow, --radius
  --overlay-color, --overlay-opacity, --overlay-blur
}
```

**两种外观模式：**
- `body.mode-solid`：纯色模式，遮罩完全不透明（`--overlay-opacity: 1`），终端背景透明
- `body.mode-image`：图片模式，遮罩可调透明度，终端背景透明，显示背景图

**6 个内置纯色主题：**

| ID | 名称 | 风格 |
|----|------|------|
| 0d1117 | 经典 | GitHub 深色风 |
| 0d1b2a | 蓝色系 | 蓝色渐变 |
| 0f1f15 | 森林绿 | 绿色护眼 |
| 1a1425 | 暗紫 | 紫色系 |
| 1e1e1e | 巧克力 | 中性灰棕 |
| 1f1210 | 深红棕 | 暖色复古 |

每个主题有 `dark` / `light` 两套色板，独立记忆日/夜选择。

---

## 5. WebSocket 消息协议详解

### 5.1 认证流程

```
Client                              Server
  |--- { type: 'auth', password } --->  |
  |                                     | 验证密码
  |<-- { type: 'auth', success,       <--|
  |       sessions: [...],               |
  |       liveSessionIds: [...] }        |
```

`sessions`：持久化会话元数据列表（从 `DATA_DIR/sessions/*.json` 读取）

`liveSessionIds`：当前还在运行的 PTY sessionId 列表

### 5.2 会话创建流程

**新建（sessionId 不存在）：**
```
Client: { type: 'create', sessionId, cols, rows, name, persistent }
Server: { type: 'created', sessionId, name, scrollback? }
```

**重连附身（sessionId 存在且 PTY 活着）：**
```
Client: { type: 'create', sessionId, ... }
Server: { type: 'attached', sessionId, name, scrollback? }
```

**自动命名：** 客户端传 `name: '__AUTO__'` → 服务端替换为 `终端 N`（N = seqId）

### 5.3 异地登录（踢人）流程

```
1. 新连接认证成功，activeSocket 已有旧连接
2. 服务器向旧连接发送 { type: 'kicked' }，然后关闭 WS
3. 旧连接收到 kicked：
   - 标记 isKicked = true
   - 切换回登录界面，显示"当前账号在另一处登录"
   - 关闭旧 WS，立刻建立新 WS 连接
4. 新连接开始使用
```

---

## 6. 会话生命周期

```
┌─────────────────────────────────────────────────────────┐
│  新建会话                                               │
│  createSession() → DOM panel + xterm.js                 │
│  → WS 发送 create → 服务器 spawn PTY                   │
│  → 服务器回复 created → 前端恢复 scrollback             │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│  断线重连（WS 断，但 PTY 活着）                          │
│  浏览器刷新 → connect() → auth                          │
│  → 服务端 attached（不杀 PTY）→ 前端 attach 已有 PTY     │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│  页面刷新（关闭标签页/崩溃/关机）                         │
│  beforeunload 事件 → 通过 sync XHR 保存 scrollback       │
│  → WS close → 服务器不杀 PTY（PTY 保持运行）             │
│  → 重新打开页面 → auth → 服务器 attached                │
│  → 前端 restoreSessionUI 恢复历史                       │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│  关闭会话（用户主动点 ×）                                │
│  closeSession() → 保存 scrollback 到文件                 │
│  → WS 发送 close → 服务器 kill PTY                      │
│  → 清理 DOM/terminal/resizeObserver                     │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│  WS 意外断开（临时会话）                                 │
│  WS onclose → 清理所有临时会话 PTY                       │
│  持久会话保留，PTY 保持运行（等待重连）                   │
└─────────────────────────────────────────────────────────┘
```

---

## 7. 滚动历史恢复策略

```
恢复时机：
- auth 成功后，活的会话：一次性 loadScrollback（末尾 1000 行）恢复显示
- 离线会话（PTY 已死）：loadScrollback + 显示断开提示

动态加载（滚动到顶部）：
- wheel 事件触发（比 xterm onScroll 更可靠）
- 发送 loadScrollbackLines{ skipLines, count: 500 }
- 追加到终端显示，打印"--- 更早 N 行 ---"分隔符
- 记录已加载行数，防止重复触发

beforeunload 保护：
- sync XMLHttpRequest 确保请求发出
- 所有终端内容一次性写入文件
```

---

## 8. 主题系统详解

```
terminalMode = 'solid' | 'image'

solid（纯色模式）：
  - 遮罩完全不透明（opacity=1）
  - 终端背景透明，直接显示遮罩色
  - 6 个主题各有一套 dark/light 变体
  - 用户切换日/夜时记忆各自选中主题

image（图片模式）：
  - 遮罩透明度可调（10~90%，默认 85%）
  - 可叠加高斯模糊（0~20px）
  - 终端文字颜色可单独自定义
  - 遮罩颜色可自定义（颜色选择器）
  - 不显示日/夜切换按钮
```

---

## 9. i18n（国际化）

语言包硬编码在 app.js 顶部（I18N 对象），zh/en 两套：

```js
I18N = { zh: { newSession, terminal, ssh, ... }, en: { ... } }
t('key')  // currentLang 对应翻译，默认中文
```

`refreshI18n()` 函数动态替换所有 DOM 文案，支持：
- 顶部栏按钮
- 新建会话弹窗（终端 tab + SSH tab + 认证 tab）
- 设置弹窗三页（外观/密码/关于）
- 空会话提示
- Toast 提示

---

## 10. 虚拟键盘

移动端/触屏场景下的按键替代方案：

```
悬浮球（$keyball）
  └─ 点击弹出 #keybar

keybar 两套布局：
  ├─ 功能区（func）默认显示
  │   ├─ Ctrl / Alt（修饰键，点击激活字母区）
  │   ├─ 方向键（CSI 序列，带修饰键前缀）
  │   ├─ Esc / Tab / Enter
  │   └─ ← / →（切换到字母区/功能区）
  │
  └─ 字母区（alpha）
      ├─ 26 个字母按钮
      ├─ Ctrl+字母 → 控制字符（A→\x01, B→\x02...）
      └─ Alt+字母 → ESC + 字母

修饰键状态：
  - Ctrl 点击：切换激活 + 切换到字母区
  - Alt 点击：切换激活 + 切换到字母区
  - 字母按钮点击：发送后自动清除修饰键 + 切回功能区
```

---

## 11. 关键设计决策

### 单点登录
- 同一时间只允许一个 WebSocket 连接活跃
- 新连接认证后踢掉旧连接，避免多端状态混乱
- 临时会话在 WS 关闭时清理，持久会话保留

### seqId 顺序分配
- 类似 Linux 文件描述符，递增分配、最小复用
- 用于自动命名（`终端 1`），用户可见且稳定

### PTY 以 root 运行 + su 切换
- 绕过权限问题（飞牛 NAS 的 shell 环境限制）
- `history -a` 在 PTY 退出前同步写入历史记录

### 三层 scrollback
- `appendScrollback`：实时追加（PTY onData），无文件重复读取
- `saveScrollback`：前端关闭时全量保存（覆写，超 100K 行截断）
- `loadScrollback`：恢复时读末尾 1000 行

---

## 12. 版本历史（V2 主分支 — 全部 56 条 commit）

按时间正序排列，从最初的链接持久化到最新 2.0.44。

| # | Commit | 变更说明 |
|---|--------|----------|
| 1 | `62cfc3c` | **feat(v2.0.1)**：链接持久化 — WS 断开不掉 session，支持重连 reattach，关闭 tab 才杀 PTY |
| 2 | `8c3f9e9` | **fix(v2.0.1)**：browserId 持久化 — WS 断开会话不丢失，reattach 基于 browserId 追踪所有权 |
| 3 | `b158b65` | **v2.0.2**：修复 browserId 持久化导致重连 session 丢失问题 |
| 4 | `06b2790` | **fix(v2.0.2)**：reconcileSessions 改为先等 sessions_list，有 session 才 reattach，无 session 才创建新 tab |
| 5 | `751c51e` | **v2.0.3**：推送修复版 |
| 6 | `61ede53` | **v2.0.4**：createTerminalShell 添加 term.onData 输入处理 |
| 7 | `b9db442` | **v2.0.5**：防重复注册 term.onData — 每个 terminal 只注册一次输入处理 |
| 8 | `b0d6ea9` | **v2.0.6**：beforeunload 关闭 WS + createTerminalShell 防重复创建 |
| 9 | `766d09e` | **v2.0.7**：修复 double output，增加防抖与 beforeunload |
| 10 | `3007436` | **v2.0.8**：完整修复三处 term.onData 防抖，beforeunload 关闭 WS，防止重复注册 |
| 11 | `5cfaab2` | **v2.1.0**：写入层去重（term.write 之前）+ 发送层内容级去重，修复显示重复问题 |
| 12 | `98a7cfe` | **v2.1.1**：取消发送去重，保留写入层去重 |
| 13 | `07cd1f1` | **v2.0.12**：取消所有去重（发送+写入），用于排查显示重复根源 |
| 14 | `db680f5` | **v2.0.13**：还原输入到 v2.0.1，仅保留 _btDataRegistered 防重复注册 |
| 15 | `a8eb07d` | **v2.0.14**：添加 browserId 支持（会话恢复/重连追踪）|
| 16 | `d4885a9` | **V2**：重写完整前后端代码，server/{auth,pty,socket,index}.js + frontend/{index,app,style} + xterm.js，cmd/main 改用 server/index.js |
| 17 | `e1617af` | **V2**：UI 大改版，多会话 Tab 管理 + 新建会话弹窗 + 设置弹窗 + 多会话 PTY 管理 |
| 18 | `3cfedae` | fix: UI 修复，设置弹窗改为左侧导航+右侧内容布局，SSH Tab 表单完善 |
| 19 | `2c51b54` | fix: 主题/语言切换按钮绑定事件，SSH 支持密码和密钥文件二选一，补充 i18n 文本 |
| 20 | `739ba90` | fix: 中英文切换刷新所有 UI 文本，SSH 认证改为密码/密钥 Tab 切换，密钥支持上传+文本填写+密钥密码 |
| 21 | `bf56f1d` | fix: updateEmptyHint 恢复创建提示逻辑，确保空会话时显示空状态提示 |
| 22 | `e71f549` | fix: 新建会话重置逻辑兼容新 HTML 结构，补全语言切换：终端单选、SSH 字段、外观页所有标签 |
| 23 | `2e55e2f` | fix: 语言切换时更新顶部栏按钮文字、关于页版本/名称/图标 |
| 24 | `f8a9392` | feat: 滚动缓冲区改为下拉选择框（1K/5K/10K/25K/50K/100K），移除 number-input 样式 |
| 25 | `976ebfc` | feat: 设置按钮旁添加退出登录按钮，点击断开 WS 重连回登录状态，i18n 支持退出登录/已断开 |
| 26 | `37b00e5` | refactor: 退出登录按钮移到设置右边，emoji 改为 🔌 电源，设置改为纯 ⚙️ |
| 27 | `dbe66ee` | fix: 退出登录按钮移到设置右边 |
| 28 | `5fd1635` | fix: 退出登录 emoji 改为 ⏻ 电源开关 |
| 29 | `24216c3` | fix: 修复 scrollback 事件监听器多余括号导致所有按钮失效的语法错误 |
| 30 | `b680748` | feat: 完成基本功能 — 自定义下拉框/登录提示/顺序 ID/自动名称/session 修复等 |
| 31 | `7dbf9b0` | fix: 终端默认用户改为 fnOS 首个普通用户（uid=1000） |
| 32 | `524fabc` | **v2.0.32**：**会话持久化 + 历史恢复核心功能** |
| 33 | `0a0675a` | **v2.0.35**：终端权限与 SSH 一致，PTY 以 root 启动 + su 切换用户 |
| 34 | `e80a025` | **v2.0.36**：resolveUser() 改为按 uid=1000 查找（通用化）|
| 35 | `9a0c5af` | **v2.0.37**：修复滚动动态加载历史 |
| 36 | `3811a0f` | **v2.0.38**：用 DOM wheel 事件触发滚动加载（比 xterm onScroll 更可靠）|
| 37 | `ed29834` | **v2.0.39**：修复动态加载循环触发 |
| 38 | `b327102` | **v2.0.40**：恢复加载 1000 行 scrollback |
| 39 | `b2e5fe6` | **v2.0.41**：修复新建终端半屏问题 |
| 40 | `463977f` | **v2.0.42**：setTimeout 50ms 双重 fit，保障新建终端尺寸正确 |
| 41 | `bfdfd0e` | fix: 异地登录时主动切换到登录界面 |
| 42 | `a447f9c` | fix: 异地登录后清空密码、建立新 WS 连接，确保登录按钮可用 |
| 43 | `a41f618` | feat: 设置页新增背景图片输入框，支持自定义终端背景图 |
| 44 | `9cba5fe` | feat: 终端背景改为透明+遮罩层方案，支持背景图片+颜色透明度 |
| 45 | `5bd4949` | fix: 强制 xterm 内部元素背景透明，覆盖 lib 默认黑色背景 |
| 46 | `0561a39` | fix: 遮罩层移入 sessions-container 内，随终端区域自适应大小 |
| 47 | `6f5147c` | feat: 透明度调节范围改为 10~90，默认 85 |
| 48 | `d6d7496` | fix: 日间模式遮罩颜色统一使用夜间深灰，不随主题切换 |
| 49 | `227d719` | feat: 设置页新增遮罩颜色选择器，支持自定义遮罩颜色 |
| 50 | `254a2c8` | fix: 日间模式遮罩默认颜色改为深灰，与夜间模式一致 |
| 51 | `a576f6e` | feat: 重构外观系统为纯色/图片双模式，支持 6 个纯色主题独立记忆日/夜选择 |
| 52 | `c2961f2` | fix: 修复 refreshI18n 中模式切换按钮文案被深色浅色覆盖的问题 |
| 53 | `7dcfbff` | feat: 图片模式隐藏日/夜切换按钮，新增终端文字颜色自定义 |
| 54 | `a1bcd38` | fix: 设置弹窗遮罩改为透明，主题卡片点击时主动切换对应日/夜模式 |
| 55 | `4299a49` | fix: 纯色模式遮罩用主题纯色背景+完全不透明，终端背景改为主题色（非透明）|
| 56 | `a3fef9c` | fix: 终端背景始终透明，纯色模式通过遮罩颜色实现纯色背景（opacity=1不透）|
| 57 | `d1a3db0` | fix: 纯色模式遮罩层改为 display:block，背景色通过遮罩颜色实现 |
| 58 | `91f49f9` | fix: 纯色模式遮罩透明度强制=1，图片模式才用滑块值 |
| 59 | `619bb12` | fix: accent 按钮白字加 text-shadow 增对比度，深色 accent 稍加深 |
| 60 | `2f2ce4b` | fix: 新建会话弹窗透明，显示下方主题遮罩色 |
| 61 | `165f430` | fix: 空状态提示移到终端区域上方透明显示，弹窗背景还原 |
| 62 | `afeabe1` | refactor: 主题设置简化为两个大按钮，点击直接切换日/夜主题，移除主题网格 |
| 63 | `16d80b6` | fix: 恢复主题网格，点击夜间/日间按钮切面板，选主题后同步切换对应日夜模式 |
| 64 | `64c4b23` | fix: 点击夜间/日间按钮直接切换主题（跟顶部 tab 栏同步），选主题卡片也同步切换 |
| 65 | `b5cb7b7` | fix: 修复 applyTheme 中重复注释导致的语法问题，选主题后正确更新选中框 |
| 66 | `86d3c89` | feat: 图片模式遮罩新增高斯模糊滑块（0~20px），实时预览 |
| 67 | `d4ac07b` | **v2.0.43**：虚拟键盘修复 Esc 键；新增 Ctrl/Alt 切换字母区模式；4×6 字母布局支持 Ctrl+A~Z 组合键 |
| 68 | `de3cde5` | **chore**: bump version to 2.0.43 |
| 69 | `9fd4b44` | fix: 修复恢复会话时临时会话被错误恢复；临时会话不再重建 PTY；正确隐藏空提示和新建按钮 |
| 70 | `621bbde` | **chore**: bump version to **2.0.44**（当前最新）|

### V1 时代（1.4.x）— 早期版本（位于 V2 分支前）

| 版本 | 变更说明 |
|------|----------|
| **1.4.8** | 虚拟键盘按钮使用 touchend 直接发送，防止重复 |
| **1.4.7** | 修复虚拟键盘按钮 touchend 行为，preventDefault + keyJustTouched guard |
| **1.4.6** | 修复 PBKDF2 salt 编码（必须先 hex 解码为 bytes 再 pbkdf2Sync）|
| — | 添加 [VK] 调试日志；密码编码 hex 调试 |
| — | 安装脚本清理所有残留数据（data/config/temp/home/log）|
| — | 默认密码改为 123456（wizard_password 为空时）|
| — | 适配 FnOS 目录结构（TRIM_APPDEST/target 代码，TRIM_APPDEST/var 数据）|
| — | wizard password 字段改为 text 类型；修复环境变量 / install_callback |
| **v1.0.1** | 安装向导注册 |
| **v1.0.0** | 可用版本，从运行包提取 |

### 项目初始化（Step 1~7）

| 步骤 | 说明 |
|------|------|
| Step 7 | 打包 .fpk，更新 cmd 脚本，添加 wizard 和 .gitignore |
| Step 6 | 用户设置 + 生命周期管理（install/upgrade/uninstall）|
| Step 5 | 响应式布局 + 深色主题 + 自适应尺寸 + fit addon |
| Step 4 | 多标签页支持（创建/关闭/切换，独立 PTY）|
| Step 3 | 认证系统（注册/登录/token/改密码）|
| Step 2 | Web 终端基础功能（xterm.js + WebSocket + node-pty）|
| Step 1 | 项目初始化 + 基本框架 |

---

## 13. 目录结构

```
bestTerminal/
├── app/
│   ├── frontend/
│   │   ├── index.html          # 页面入口（所有 UI 结构）
│   │   ├── app.js              # 主逻辑（1616 行）
│   │   ├── style.css           # 样式 + CSS 变量主题
│   │   └── xterm/              # xterm.js 库文件
│   └── server/
│       ├── index.js            # 入口（HTTP + WS 服务器）
│       ├── auth.js             # 密码验证模块
│       ├── socket.js           # WS 消息路由 + 踢人逻辑
│       ├── pty.js              # PTY 会话管理 + scrollback
│       └── preferences.js      # 用户偏好（主题/语言）
├── cmd/
│   ├── main                     # fnOS 应用生命周期脚本
│   ├── start
│   └── stop
└── data/                       # 运行时数据（Git 忽略）
    ├── sessions/
    │   ├── <sessionId>.json     # 持久会话元数据
    │   └── scrollback_<id>.log  # 滚动历史记录
    ├── config.json              # 密码
    └── preferences.json         # 主题/语言偏好
```

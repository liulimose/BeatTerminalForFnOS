# Best Terminal for fnOS

> 当前版本：3.1.9

Best Terminal 是面向飞牛 NAS（fnOS）的 Web 终端应用，使用 xterm.js、WebSocket 和 node-pty 提供本地多会话终端，并支持 SSH 远程连接。

## 主要功能

- 本地 PTY 与 SSH 多会话管理
- 临时会话和持久会话运行时切换
- 会话标签重命名、拖动排序与关闭确认
- 服务端滚动历史、终端快照与会话恢复
- 新建会话时选择启动目录
- 原始、两行、紧凑和极简命令提示符
- 服务端保存默认提示符偏好
- fnOS 原生目录选择器集成
- 深色/浅色主题、本地或在线背景图片
- 字体、光标和滚动缓冲区设置
- 中文、东亚字符和 Emoji 显示优化
- 虚拟键盘及移动端辅助按键
- 数据管理：统计并清理孤儿 PTY/SSH 与历史记录
- 单点登录和密码认证

## 技术栈

| 组件 | 技术 |
| --- | --- |
| 前端 | xterm.js、原生 JavaScript、CSS |
| 服务端 | Node.js、Express、WebSocket |
| 本地终端 | node-pty |
| SSH | ssh2 |
| fnOS 集成 | `@trimjs/web-app`、fnpack |

## 项目结构

```text
bestTerminal/
├── app/
│   ├── frontend/       # 页面、终端和设置界面
│   ├── server/         # HTTP、WebSocket、PTY 和 SSH 服务
│   ├── package.json
│   └── package-lock.json
├── cmd/                # fnOS 生命周期脚本
├── config/             # fnOS 权限与资源配置
├── wizard/             # 安装/卸载向导
├── manifest            # fnOS 应用清单
├── build.sh
└── compile-node-pty-on-fnos.sh
```

## 开发与打包

项目依赖 Node.js 22。node-pty 包含原生模块，建议在目标 fnOS 环境中安装依赖或重新编译。

```bash
cd app
PATH=/var/apps/nodejs_v22/target/bin:$PATH npm install
cd ..

# 如需重新编译 node-pty
./compile-node-pty-on-fnos.sh

# 生成 bestTerminal.fpk
fnpack build
```

`*.fpk`、`node_modules/`、运行数据和 `.codegraph/` 均不会提交到 Git。

## 安装

使用 fnOS 应用中心安装 `bestTerminal.fpk`，然后从 fnOS 桌面打开应用。端口和初始密码由安装向导填写；公开示例配置中的密码仅为占位值，部署时必须修改。

应用所需权限包括用户目录选择能力：

```text
trim.file.userAccess
```

## 会话与历史记录

服务端数据默认位于 `$DATA_DIR/sessions/`：

```text
<sessionId>.json                 # 持久会话元数据
scrollback_<sessionId>.log       # 实时滚动历史
snapshot_<sessionId>.txt         # 终端画面快照
```

- 临时 → 持久：写入元数据，不重启 PTY，不清空历史。
- 持久 → 临时：删除元数据，当前 PTY 和历史继续保留到连接结束。
- 关闭网页：临时会话被清理，持久会话继续运行并可重新连接。
- 点击会话 Tab 的关闭按钮：服务端结束对应 PTY/SSH，并删除该会话的持久化数据。
- 数据管理只清理当前界面中不存在的后台会话，以及没有会话关联的历史文件。

## 安全说明

- 不要提交运行时的 `data/`、`config.json`、`preferences.json`、日志、私钥或 `.fpk` 文件。
- SSH 密码和私钥只用于创建连接，不应写入日志或源码。
- 建议仅在可信局域网中使用，并配置高强度登录密码。
- 发布前可执行敏感信息扫描，并确认 Git 工作树不包含本机索引数据库。

## GitHub 发布

开发历史保留在本地 `terminal-history-3.0.0` 分支。阶段性发布通过独立 orphan 分支生成单个根提交，并 force push 到 GitHub `main`，因此公开仓库不会包含本地开发历史。

## 许可证

MIT

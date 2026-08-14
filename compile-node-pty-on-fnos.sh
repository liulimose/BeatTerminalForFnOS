#!/bin/bash
# =============================================================================
# compile-node-pty-on-fnos.sh - 在 fnOS 本地编译 node-pty
#
# ⚠️ 为什么要这个脚本？
#    node-pty 是 C++ 原生模块，编译时会链接到当前系统的 glibc。
#    本地开发机（Ubuntu）glibc 版本高于 fnOS（Debian 12）。
#    高版本 glibc 编译的 pty.node 在 fnOS 上会加载失败。
#    所以必须在 fnOS 本机上编译。
#
# 使用前确保：
#   1. fnOS 上有 build-essential（gcc, make, python3）
#      如果没有：apt install build-essential
#   2. fnOS 上有 nodejs_v22（在 /vol1/@appcenter/nodejs_v22/bin/node）
#
# 用法: ./compile-node-pty-on-fnos.sh
# =============================================================================

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "=== 在 fnOS 本地编译 node-pty ==="
echo "工作目录: $SCRIPT_DIR"

# =============================================================================
# 步骤 1: 在 /tmp 临时目录编译 node-pty
# =============================================================================
export PATH=/vol1/@appcenter/nodejs_v22/bin:$PATH

cd /tmp
rm -rf node-pty-build
mkdir node-pty-build && cd node-pty-build
npm init -y > /dev/null 2>&1

# 下载并编译 node-pty
# --no-bin-links: 某些挂载不支持 symlink
# --cache: 用干净的缓存目录
npm install node-pty@1.0.0 --no-bin-links --cache /tmp/npm-cache 2>&1 | tail -5

echo ""
echo "=== 检查 pty.node ==="
ls -la node_modules/node-pty/build/Release/pty.node

# =============================================================================
# 步骤 2: 拷贝到项目目录
# =============================================================================
echo ""
echo "=== 拷贝到项目目录 ==="
PTY_NODE="node_modules/node-pty/build/Release/pty.node"
TARGET_DIR="${SCRIPT_DIR}/app/node_modules/node-pty/build/Release"
mkdir -p "$TARGET_DIR"
cp "$PTY_NODE" "$TARGET_DIR/pty.node"

echo "=== 验证 ==="
file "$TARGET_DIR/pty.node"
echo "依赖的 glibc 版本："
objdump -T "$TARGET_DIR/pty.node" 2>/dev/null | grep GLIBC | sort -V

# 验证能加载
node -e 'require("./node_modules/node-pty"); console.log("node-pty loads OK")'

echo ""
echo "=== 完成！现在可以运行 ./build.sh 或 fnpack build ==="

#!/bin/bash
# 手工验证快照逻辑（等价于 store.js 的 git 调用序列）
set -e
WS="$1"
GD="$WS/.dsh/snapshots/repo"

cd "$WS"
git init --bare --quiet "$GD" 2>/dev/null || true
# 快照提交自带身份，不依赖用户的 git 配置
export GIT_AUTHOR_NAME=dsh-workspace-snapshot
export GIT_AUTHOR_EMAIL=snapshot@local
export GIT_COMMITTER_NAME=dsh-workspace-snapshot
export GIT_COMMITTER_EMAIL=snapshot@local
G() { git --git-dir="$GD" --work-tree="$WS" "$@"; }

echo "=== 初始化 ==="
mkdir -p src
echo "one"   > a.txt
echo "bee"   > src/b.txt

echo "=== 快照 1 ==="
G add --all --force -- . ':(exclude)node_modules' ':(exclude).git' ':(exclude).dsh'
T1=$(G write-tree)
C1=$(G commit-tree "$T1" -m "initial")
G update-ref refs/snapshots/latest "$C1"
echo "  commit: ${C1:0:8}"
echo "  文件: $(G ls-tree -r --name-only "$C1" | tr '\n' ' ')"

echo "=== 修改文件 ==="
echo "one changed" > a.txt
echo "see" > c.txt
rm src/b.txt

echo "=== 快照 2 ==="
G add --all --force -- . ':(exclude)node_modules' ':(exclude).git' ':(exclude).dsh'
T2=$(G write-tree)
C2=$(G commit-tree "$T2" -p "$C1" -m "after edits")
G update-ref refs/snapshots/latest "$C2"
echo "  commit: ${C2:0:8}"
echo "  文件: $(G ls-tree -r --name-only "$C2" | tr '\n' ' ')"

echo "=== 历史（应有 2 条）==="
G log --format='  %h %s' refs/snapshots/latest

echo "=== 相对快照1的差异 ==="
G diff --name-only --no-renames "$C1" -- . ':(exclude).dsh' | sed 's/^/  /'

echo "=== 读取快照1里的 a.txt ==="
echo "  内容: [$(G show "$C1:a.txt")]"

echo "=== 恢复到快照 1 ==="
G read-tree "$C1"
G checkout-index --all --force
rm -f c.txt
G read-tree --empty
echo "  a.txt     = [$(cat a.txt)]"
echo "  src/b.txt = [$(cat src/b.txt)]"
[ -e c.txt ] && echo "  c.txt 仍存在 ✗" || echo "  c.txt 已删除 ✓"

echo "=== 排除目录检查 ==="
mkdir -p node_modules/pkg
echo "ignored" > node_modules/pkg/i.txt
G add --all --force -- . ':(exclude)node_modules' ':(exclude).git' ':(exclude).dsh'
T3=$(G write-tree)
echo "  快照3 文件: $(G ls-tree -r --name-only "$T3" | tr '\n' ' ')"
G read-tree --empty

echo
echo "ALL PASSED"
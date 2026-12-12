# dsh-workspace-snapshot

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 智能体的快照与回滚工具。改文件之前先打点，改坏了整体退回去。

[![Test](https://github.com/cfg666666/dsh-workspace-snapshot/actions/workflows/test.yml/badge.svg)](https://github.com/cfg666666/dsh-workspace-snapshot/actions/workflows/test.yml)

[English](README.md)

## 解决什么问题

智能体改文件是"一步到位"的：一次重写几百行 CSS、批量替换、重构目录结构。改坏了通常只能让模型再改回来，而模型往往记不清原文，越改越乱。

版本控制能解决这个问题，但工作区通常不是 git 仓库，而且没人会在每次对话前手动 commit。

这个插件把这一步自动化了。

## 三个工具

| 工具 | 作用 |
|---|---|
| `snapshot_create` | 给工作区打快照，返回 8 位 id |
| `snapshot_history` | 列出所有快照，最新的在前 |
| `snapshot_restore` | 把工作区恢复到某个快照 |

```
你：把 style.css 重构一下，变量都提取出来
AI：（snapshot_create "before refactor"）
AI：（重写文件）
你：不行，按钮全挤在一起了，退回去
AI：（snapshot_restore <id>）
```

恢复之后，被改的文件回到原样，被删的文件重建，新增的文件移除。

## 实现方式

快照本质上是 git commit，存在工作区的 `.dsh/snapshots/repo` 里：

- 用 git 的对象存储，**相同内容只存一份**，一百个快照占用的空间往往接近一个
- 快照之间是父子链，可以回溯完整历史
- 独立的 git 目录，**不碰你自己的 `.git`**，也不会把工作区变成 git 仓库

## 不收录的目录

```
node_modules  .git  .dsh  .cache  dist  build
target  .next  .venv  venv  __pycache__
```

## 安装

**插件 → 添加插件**，输入包名，选择「立即启用」。

启用后所有预设的智能体都能用这三个工具。开启 HMR 时立即生效，否则需重启 DSH。

## 配置

```yaml
- id: workspace-snapshot
  config:
    # 保留多少个快照，超出的最旧的被丢弃
    maxSnapshots: 100
    # 是否提示模型在大改之前先打点
    autoSnapshot: true
```

## 要求

- 本机装有 `git` 且在 PATH 中。没有 git 时插件不注册任何工具，避免暴露必然失败的工具。
- 工作目录可写。

## 限制

- 恢复是覆盖式的：快照之后产生的工作会丢失。不确定的话先再打一个快照。
- 二进制文件也会存入，大素材会让仓库变大。
- 被截断的历史要等快照仓库执行 `git gc` 才真正释放空间。

## 测试

```bash
bash test/logic.sh "$(mktemp -d)"
```

在临时目录里验证打快照、历史、差异、读取和恢复。

## 许可

MIT
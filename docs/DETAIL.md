# 工作区快照

给智能体一套版本控制工具，让它在改文件之前先打点，改坏了能退回去。

## 解决什么问题

智能体改文件是"一步到位"的：一次重写几百行 CSS、批量替换、重构目录结构。改坏了通常只能靠模型自己再改回来，而模型往往记不清原文，越改越乱。

传统版本控制能解决这个问题，但工作区里通常没有 `git init`，而且就算有，也没人会在每次对话前手动 commit。

这个插件把这一步自动化了。

## 三个工具

| 工具 | 作用 |
|---|---|
| `snapshot_create` | 给当前工作区打一个快照，返回 8 位 id |
| `snapshot_history` | 列出所有快照，最新的在前 |
| `snapshot_restore` | 把工作区恢复到某个快照 |

## 典型用法

```
你：把 style.css 重构一下，变量都提取出来
AI：（先调用 snapshot_create，标签写 "before refactor"）
AI：（重写文件）
你：不行，按钮全挤在一起了，退回去
AI：（调用 snapshot_restore，传那个 id）
```

恢复之后，被改的文件回到原样，被删除的文件会重建，新增的文件会被移除。

## 实现方式

快照本质上是 git 的 commit，存在工作区的 `.dsh/snapshots/repo` 里：

- 用 git 的对象存储，**相同内容只存一份**，一百个快照占用的空间往往接近一个
- 快照之间是父子链，所以能回溯完整历史
- 用独立的 git 目录，**不会碰你自己的 `.git`**，也不会把工作区变成 git 仓库

## 不收录的内容

以下目录永远不进快照，避免快照变成几个 GB：

```
node_modules  .git  .dsh  .cache  dist  build
target  .next  .venv  venv  __pycache__
```

## 限制

- 需要本机装有 `git`；没有 git 时插件不会注册任何工具
- 恢复是覆盖式的：快照之后产生的工作会丢失，建议先 `snapshot_create` 再恢复
- 二进制大文件会一并存入，注意仓库体积
- 自动清理按 `maxSnapshots` 截断历史，被截断的提交要等 git gc 才释放空间

## 配置

```yaml
- id: workspace-snapshot
  config:
    # 保留多少个快照，超出的最旧的被丢弃
    maxSnapshots: 100
    # 是否在工具描述里提示"改之前先打点"
    autoSnapshot: true
```
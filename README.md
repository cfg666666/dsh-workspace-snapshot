# dsh-workspace-snapshot

Snapshot and rollback tools for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) agents. Let the agent checkpoint your workspace before it edits, and undo the whole change if it goes wrong.

[![Test](https://github.com/cfg666666/dsh-workspace-snapshot/actions/workflows/test.yml/badge.svg)](https://github.com/cfg666666/dsh-workspace-snapshot/actions/workflows/test.yml)

[中文](README.zh.md)

## Why

An agent edits files in one shot: it rewrites three hundred lines of CSS, replaces strings across a tree, restructures a directory. When the result is wrong, the usual recovery is asking the model to change it back — which works poorly, because the model no longer has the original text in front of it.

Version control fixes this, but a working directory usually is not a git repository, and nobody commits before every conversation turn.

This plugin automates that step.

## Tools

| Tool | Purpose |
|---|---|
| `snapshot_create` | Capture the workspace, return an 8-character id |
| `snapshot_history` | List snapshots, newest first |
| `snapshot_restore` | Put the workspace back to a snapshot |

```
You:  Refactor style.css and pull the values into variables.
AI:   (snapshot_create "before refactor")
AI:   (rewrites the file)
You:  No, the buttons are overlapping now. Undo it.
AI:   (snapshot_restore <id>)
```

Restoring rewrites changed files, recreates deleted ones and removes files created after the snapshot.

## How it works

A snapshot is a git commit stored under `.dsh/snapshots/repo` in your workspace:

- Content-addressed storage means unchanged files are stored once, so a hundred snapshots cost little more than one.
- Snapshots chain as parents, so the full history stays walkable.
- The repository is separate from yours: it never touches your own `.git` and never turns your workspace into a repository.

## Never captured

```
node_modules  .git  .dsh  .cache  dist  build
target  .next  .venv  venv  __pycache__
```

## Install

Add the bundle in **Plugins → Add plugin**, entering this package name, then choose to enable it immediately.

Enabling it registers three tools for every agent preset. With HMR on, the change is live in the running Host; otherwise restart DSH.

## Configuration

```yaml
- id: workspace-snapshot
  config:
    # Snapshots to keep; the oldest are dropped beyond this.
    maxSnapshots: 100
    # Prompt the model to snapshot before a large edit.
    autoSnapshot: true
```

## Requirements

- `git` on `PATH`. Without it the plugin registers nothing rather than exposing tools that always fail.
- A writable workspace directory.

## Limitations

- Restoring overwrites: work done after the snapshot is lost. Snapshot again before restoring if unsure.
- Binary files are stored too; large assets grow the repository.
- Pruned snapshots free their space only after a `git gc` in the snapshot repository.

## Test

```bash
bash test/logic.sh "$(mktemp -d)"
```

Verifies capture, history, diff, read and restore against a temporary directory.

## License

MIT
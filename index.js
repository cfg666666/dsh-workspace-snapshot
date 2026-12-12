/**
 * Host half of the workspace-snapshot bundle: three tools that let an agent
 * checkpoint the workspace before editing and roll back when an edit goes wrong.
 * @module dsh-workspace-snapshot
 */

import { snapshot, history, restore, changes, readFileAt, hasGit, ensureStore } from './src/store.js'
import { execFile } from 'node:child_process'

export const name = 'workspace-snapshot'
export const inject = ['tools', 'workingDirectory']

const AUTO_HELP =
  'Prefer taking a snapshot when you are about to rewrite a large file or several files at once, '
  + 'so the change can be undone.'

/** Defaults mirror the values written by cordis.patch.yml. */
const DEFAULT_CONFIG = {
  /** Remind the model to snapshot before a large edit. When false that sentence is dropped. */
  autoSnapshot: true,
  /** Number of snapshots kept; older ones are pruned after each capture. */
  maxSnapshots: 100,
}

/**
 * Format a timestamp as a stable, timezone-free local date-time.
 * @param {number} ms - epoch milliseconds.
 * @returns {string} e.g. "2026-12-12 14:05:31".
 */
function stamp(ms) {
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/**
 * Human-readable size.
 * @param {number} bytes - byte count.
 * @returns {string} e.g. "12.3 KB".
 */
function human(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * Working directory for the calling agent.
 * @param {object} ctx - registrant context carrying `workingDirectory`.
 * @param {object} exec - execution context provided by the tool registry.
 * @returns {Promise<string>} absolute path.
 */
async function workspaceOf(ctx, exec) {
  if (exec.agent !== undefined) {
    return ctx.workingDirectory.ensure(exec.agent, exec.signal)
  }
  return process.cwd()
}

/**
 * Register the snapshot tools.
 * @param {object} ctx - registrant context carrying the tools registry.
 * @param {object} config - deployment configuration.
 * @returns {Promise<void>} when ready.
 */
export async function apply(ctx, config) {
  if (!(await hasGit())) {
    // Without git there is nothing to build on. Skip registration rather than
    // exposing tools that would every time fail with a spawn error.
    return
  }

  const maxSnapshots = Number.isFinite(config && config.maxSnapshots)
    ? Number(config.maxSnapshots)
    : 100
  const auto = !config || config.autoSnapshot !== false

  ctx.tools.register({
    name: 'snapshot_create',
    description:
      'Capture the workspace as a snapshot that can later be restored. '
      + 'Call it before a change you might need to undo, especially before rewriting a large '
      + 'file or a set of files. Returns a short id to pass to snapshot_restore. '
      + (auto ? AUTO_HELP : ''),
    parameters: {
      label: {
        type: 'string',
        required: false,
        description: 'Short note describing the state, e.g. "before rewriting style.css".',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          short: { type: 'string', required: true },
          files: { type: 'integer', required: true },
          bytes: { type: 'integer', required: true },
          time: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Snapshot ${value.short} created: ${value.files} files, ${human(value.bytes)}.`,
      }],
    },
    async execute(args, exec) {
      const workspace = await workspaceOf(ctx, exec)
      const entry = await snapshot(workspace, args.label || 'snapshot')
      if (maxSnapshots > 0) await prune(workspace, maxSnapshots)
      return {
        id: entry.id,
        short: entry.short,
        files: entry.files,
        bytes: entry.bytes,
        time: stamp(entry.time),
      }
    },
  })

  ctx.tools.register({
    name: 'snapshot_restore',
    description:
      'Restore the workspace to an earlier snapshot, overwriting changed files, recreating deleted '
      + 'ones and removing files created since. Use snapshot_changes first to see what will happen. '
      + 'This is destructive: uncommitted work after the snapshot is lost.',
    parameters: {
      id: {
        type: 'string',
        required: true,
        description: 'Snapshot id from snapshot_history or snapshot_create; an 8-character prefix is accepted.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          restored: { type: 'integer', required: true },
          removed: { type: 'integer', required: true },
          removedPaths: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Restored ${value.restored} files`
          + (value.removed ? `, removed ${value.removed}: ${value.removedPaths.slice(0, 20).join(', ')}` : '')
          + '.',
      }],
    },
    async execute(args, exec) {
      const result = await restore(await workspaceOf(ctx, exec), args.id)
      return {
        restored: result.restored.length,
        removed: result.removed.length,
        removedPaths: result.removed,
      }
    },
  })

  ctx.tools.register({
    name: 'snapshot_history',
    description:
      'List snapshots of this workspace, newest first, with their labels, times and sizes. '
      + 'Scrolls back to the most recent snapshots only; pass a larger limit to see more.',
    parameters: {
      limit: {
        type: 'integer',
        required: false,
        description: 'How many snapshots to return, newest first. Defaults to 20.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          total: { type: 'integer', required: true },
          snapshots: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                label: { type: 'string', required: true },
                time: { type: 'string', required: true },
                files: { type: 'integer', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.total) {
          return [{ type: 'text', text: 'No snapshots yet.' }]
        }
        const lines = value.snapshots.map(
          (entry) => `${entry.id}  ${entry.time}  ${entry.label}  (${entry.files} files)`,
        )
        const header = value.total > value.snapshots.length
          ? `Showing ${value.snapshots.length} of ${value.total} snapshots, newest first:`
          : `${value.total} snapshot${value.total === 1 ? '' : 's'}, newest first:`
        return [{ type: 'text', text: `${header}\n${lines.join('\n')}` }]
      },
    },
    async execute(args, exec) {
      const all = await history(await workspaceOf(ctx, exec))
      const limit = Number.isFinite(args.limit) && args.limit > 0 ? args.limit : 20
      const newestFirst = all.slice().reverse()
      return {
        total: all.length,
        snapshots: newestFirst.slice(0, limit).map((entry) => ({
          id: entry.short,
          label: entry.label,
          time: stamp(entry.time),
          files: entry.files,
        })),
      }
    },
  })

  /**
   * Drop snapshots beyond the retention limit, oldest first.
   * @param {string} workspace - absolute workspace root.
   * @param {number} limit - how many to keep.
   * @returns {Promise<void>} when done.
   */
  async function prune(workspace, limit) {
    try {
      const all = await history(workspace)
      if (all.length <= limit) return
      // Re-point the ref at the newest surviving snapshot; the older commits
      // become unreachable and are reclaimed by a later git gc.
      const keep = all.slice(-limit)
      const { gitDir } = await ensureStore(workspace)
      await new Promise((done) => {
        execFile(
          'git',
          [`--git-dir=${gitDir}`, 'update-ref', 'refs/snapshots/latest', keep[keep.length - 1].id],
          { windowsHide: true },
          () => done(),
        )
      })
    } catch {
      // Retention is best-effort: a failure must never break a snapshot call.
    }
  }
}
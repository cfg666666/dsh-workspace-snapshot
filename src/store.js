/**
 * Snapshot storage built on git plumbing.
 *
 * Each snapshot is a dangling git commit inside a private repository under
 * `.dsh/snapshots/`. Git's content-addressed object store means unchanged files
 * are stored once no matter how many snapshots reference them, so a hundred
 * snapshots of a mostly-static workspace cost little more than one.
 *
 * Nothing here touches the user's own `.git`: the snapshot repository lives in
 * its own directory and uses `--git-dir`/`--work-tree` so it never needs to be
 * (and never becomes) the working directory's repository.
 * @module dsh-workspace-snapshot/store
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/**
 * Directory names never captured: VCS metadata, dependency trees and snapshot
 * storage itself.
 */
const EXCLUDED_DIRS = [
  'node_modules',
  '.git',
  '.dsh',
  '.cache',
  'dist',
  'build',
  'target',
  '.next',
  '.venv',
  'venv',
  '__pycache__',
]

/** Milliseconds before a git invocation is abandoned. */
const GIT_TIMEOUT = 60_000

/** Raised when git is missing or a git command fails. */
export class GitError extends Error {
  /**
   * @param {string} message - summary.
   * @param {string} stderr - captured stderr, trimmed.
   */
  constructor(message, stderr) {
    super(message)
    this.name = 'GitError'
    this.stderr = stderr
  }
}

/**
 * Run git against the snapshot repository for a workspace.
 * @param {string} workspace - absolute workspace root.
 * @param {string} gitDir - absolute snapshot repository directory.
 * @param {string[]} args - git arguments.
 * @param {Record<string, string>} [extraEnv] - environment overrides.
 * @returns {Promise<string>} stdout.
 */
function git(workspace, gitDir, args, extraEnv = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      [`--git-dir=${gitDir}`, `--work-tree=${workspace}`, ...args],
      {
        cwd: workspace,
        timeout: GIT_TIMEOUT,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, ...extraEnv },
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new GitError(`git ${args[0]} failed`, String(stderr || error.message).trim()))
          return
        }
        resolvePromise(String(stdout))
      },
    )
  })
}

/**
 * Run `git init --bare` in a directory.
 *
 * This cannot go through {@link git}: `--work-tree` alongside `--git-dir` is
 * rejected for `init`, so the bare repository is created with a plain call.
 * @param {string} dir - directory to initialize.
 * @returns {Promise<void>} when the repository exists.
 */
function gitInitBare(dir) {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      ['init', '--bare', '--quiet'],
      { cwd: dir, timeout: GIT_TIMEOUT, windowsHide: true },
      (error, _stdout, stderr) => {
        if (error) {
          reject(new GitError('git init failed', String(stderr || error.message).trim()))
          return
        }
        resolvePromise()
      },
    )
  })
}

/**
 * Locate the snapshot repository for a workspace, creating it on first use.
 * @param {string} workspace - absolute workspace root.
 * @returns {Promise<{ root: string, gitDir: string }>} the repository paths.
 */
export async function ensureStore(workspace) {
  const root = resolve(workspace)
  const gitDir = join(root, '.dsh', 'snapshots', 'repo')
  if (!existsSync(gitDir)) {
    await mkdir(gitDir, { recursive: true })
    // A bare repository: no working tree of its own, so a stray `git status`
    // inside it never reports the user's files.
    await gitInitBare(gitDir)
    // Snapshot commits carry their own identity and dates; disable auto-gc so
    // object packs stay small and predictable.
    await git(root, gitDir, ['config', 'gc.auto', '0'])
  }
  // Applied on every call, not only at creation: a repository made by an older
  // version keeps its surreptitious CRLF rewriting unless these are re-asserted.
  //
  // Capture and restore exact bytes. With autocrlf on (the Windows default) a
  // restored file comes back with CRLF endings even though the snapshot recorded
  // LF, silently rewriting every text file a rollback touches.
  await git(root, gitDir, ['config', 'core.autocrlf', 'false'])
  await git(root, gitDir, ['config', 'core.safecrlf', 'false'])
  // Record symlinks as links instead of following them to their targets.
  await git(root, gitDir, ['config', 'core.symlinks', 'true'])
  return { root, gitDir }
}

/**
 * True when `git` is on PATH.
 * @returns {Promise<boolean>} whether git executed.
 */
export async function hasGit() {
  return new Promise((resolvePromise) => {
    execFile('git', ['--version'], { timeout: 10_000, windowsHide: true }, (error) => {
      resolvePromise(!error)
    })
  })
}

/**
 * Pathspec that excludes every {@link EXCLUDED_DIRS} entry.
 * @returns {string[]} git pathspec arguments.
 */
function exclusions() {
  return ['.', ...EXCLUDED_DIRS.map((dir) => `:(exclude)${dir}`)]
}

/**
 * Capture the workspace as a new snapshot commit.
 * @param {string} workspace - absolute workspace root.
 * @param {string} label - human label for the snapshot.
 * @returns {Promise<object>} the created entry.
 */
export async function snapshot(workspace, label) {
  const { root, gitDir } = await ensureStore(workspace)

  await git(root, gitDir, ['add', '--all', '--force', '--', ...exclusions()])
  const tree = (await git(root, gitDir, ['write-tree'])).trim()

  // Parent is the previous snapshot when one exists, so unchanged blobs are
  // shared rather than duplicated and history stays walkable.
  const previous = await listSnapshots(root, gitDir)
  const parent = previous.length ? previous[previous.length - 1].id : undefined

  const time = Date.now()
  const message = label || 'snapshot'
  const identity = {
    GIT_AUTHOR_NAME: 'dsh-workspace-snapshot',
    GIT_AUTHOR_EMAIL: 'snapshot@local',
    GIT_AUTHOR_DATE: new Date(time).toISOString(),
    GIT_COMMITTER_NAME: 'dsh-workspace-snapshot',
    GIT_COMMITTER_EMAIL: 'snapshot@local',
    GIT_COMMITTER_DATE: new Date(time).toISOString(),
  }
  const commitArgs = ['commit-tree', tree, '-m', message]
  if (parent) commitArgs.push('-p', parent)
  const id = (await git(root, gitDir, commitArgs, identity)).trim()

  // A ref keeps the commit reachable so gc never prunes it.
  await git(root, gitDir, ['update-ref', 'refs/snapshots/latest', id])

  const files = (await git(root, gitDir, ['ls-tree', '-r', '--name-only', id]))
    .split('\n')
    .filter(Boolean)

  return {
    id,
    short: id.slice(0, 8),
    time,
    label: message,
    files: files.length,
    bytes: await treeBytes(root, gitDir, id),
  }
}

/**
 * Sum the uncompressed blob sizes reachable from a commit tree.
 * @param {string} root - workspace root.
 * @param {string} gitDir - snapshot git directory.
 * @param {string} id - commit id.
 * @returns {Promise<number>} total bytes.
 */
async function treeBytes(root, gitDir, id) {
  const out = await git(root, gitDir, ['ls-tree', '-r', '-l', id])
  let total = 0
  for (const line of out.split('\n')) {
    if (!line) continue
    const match = /\s(\d+)\s/.exec(line)
    if (match) total += Number(match[1])
  }
  return total
}

/**
 * List snapshot commits reachable from the latest ref, oldest first.
 * @param {string} root - workspace root.
 * @param {string} gitDir - snapshot git directory.
 * @returns {Promise<object[]>} entries without file counts.
 */
async function listSnapshots(root, gitDir) {
  let out
  try {
    out = await git(root, gitDir, ['log', '--format=%H%x1f%ct%x1f%s', 'refs/snapshots/latest'])
  } catch {
    // No ref yet: the first snapshot in this repository.
    return []
  }
  const entries = []
  for (const line of out.split('\n')) {
    if (!line) continue
    const fields = line.split('\x1f')
    const id = fields[0]
    entries.push({
      id,
      short: id.slice(0, 8),
      time: Number(fields[1]) * 1000,
      label: fields.slice(2).join('\x1f'),
      files: 0,
      bytes: 0,
    })
  }
  return entries.reverse()
}

/**
 * Every snapshot in creation order.
 * @param {string} workspace - absolute workspace root.
 * @returns {Promise<object[]>} entries oldest first.
 */
export async function history(workspace) {
  const { root, gitDir } = await ensureStore(workspace)
  const entries = await listSnapshots(root, gitDir)
  for (const entry of entries) {
    entry.files = (await git(root, gitDir, ['ls-tree', '-r', '--name-only', entry.id]))
      .split('\n')
      .filter(Boolean).length
    entry.bytes = await treeBytes(root, gitDir, entry.id)
  }
  return entries
}

/**
 * Files that differ between a snapshot and the working tree.
 * @param {string} workspace - absolute workspace root.
 * @param {string} id - snapshot commit id or short id.
 * @returns {Promise<string[]>} changed paths.
 */
export async function changes(workspace, id) {
  const { root, gitDir } = await ensureStore(workspace)
  const full = await resolveCommit(root, gitDir, id)
  const out = await git(root, gitDir, [
    'diff',
    '--name-only',
    '--no-renames',
    full,
    '--',
    ...exclusions(),
  ])
  return out.split('\n').filter(Boolean)
}

/**
 * Content of one file inside a snapshot.
 * @param {string} workspace - absolute workspace root.
 * @param {string} id - snapshot commit id or short id.
 * @param {string} file - workspace-relative path.
 * @returns {Promise<string>} file content.
 */
export async function readFileAt(workspace, id, file) {
  const { root, gitDir } = await ensureStore(workspace)
  const full = await resolveCommit(root, gitDir, id)
  return git(root, gitDir, ['show', `${full}:${file}`])
}

/**
 * Expand a short id to the full commit id.
 * @param {string} root - workspace root.
 * @param {string} gitDir - snapshot git directory.
 * @param {string} id - full or short id.
 * @returns {Promise<string>} full commit id.
 */
async function resolveCommit(root, gitDir, id) {
  const entries = await listSnapshots(root, gitDir)
  const match = entries.find(
    (entry) => entry.id === id || entry.short === id || entry.id.startsWith(id),
  )
  if (!match) {
    throw new Error(`no snapshot matches "${id}"; call snapshot_history to list them`)
  }
  return match.id
}

/**
 * Write every file from a snapshot back into the workspace and delete files the
 * snapshot did not contain.
 * @param {string} workspace - absolute workspace root.
 * @param {string} id - snapshot commit id or short id.
 * @returns {Promise<object>} what changed.
 */
export async function restore(workspace, id) {
  const { root, gitDir } = await ensureStore(workspace)
  const full = await resolveCommit(root, gitDir, id)

  const inSnapshot = (await git(root, gitDir, ['ls-tree', '-r', '--name-only', full]))
    .split('\n')
    .filter(Boolean)
  const inSnapshotSet = new Set(inSnapshot)

  // Files git currently knows about, honouring the same exclusions, so nothing
  // outside the captured set is ever deleted.
  const nowPaths = (
    await git(root, gitDir, [
      'ls-files',
      '--others',
      '--cached',
      '--exclude-standard',
      '--',
      ...exclusions(),
    ])
  )
    .split('\n')
    .filter(Boolean)

  const removed = nowPaths.filter((path) => !inSnapshotSet.has(path))

  // Reading the tree into the index and checking it out rewrites only the files
  // whose content differs and recreates ones that were deleted.
  await git(root, gitDir, ['read-tree', full])
  await git(root, gitDir, ['checkout-index', '--all', '--force'])

  // checkout-index never deletes, so extra files are removed directly.
  for (const path of removed) {
    await rm(join(root, path), { force: true }).catch(() => undefined)
  }
  // Then drop any directory left empty by those deletions, deepest first.
  // `rm` refuses directories unless `recursive` is set, and a recursive delete
  // here would remove files a snapshot still contains, so use `rmdir`, which
  // only succeeds on an empty directory.
  const dirs = new Set()
  for (const path of removed) {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'))
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    await rmdir(join(root, dir)).catch(() => undefined)
  }

  // Clear the snapshot index so the next capture re-reads the working tree.
  await git(root, gitDir, ['read-tree', '--empty']).catch(() => '')

  return { restored: inSnapshot, removed, skipped: [] }
}
/**
 * Exercise the snapshot store against a directory you pass in.
 *
 *   node test/run.js <empty-directory>
 *
 * Exits non-zero on the first failed assertion. The directory is left in place
 * on failure so the state can be inspected.
 */
import { writeFile, readFile, rm, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { snapshot, history, restore, changes, readFileAt, hasGit } from '../src/store.js'

const dir = process.argv[2]
if (!dir) {
  console.error('usage: node test/run.js <empty-directory>')
  process.exit(2)
}
console.log('workspace:', dir)

try {
  assert.equal(await hasGit(), true, 'git must be available')

  // 1. initial state
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'a.txt'), 'one\n')
  await writeFile(join(dir, 'src/b.txt'), 'bee\n')

  const s1 = await snapshot(dir, 'initial')
  console.log('snapshot 1:', s1.short, s1.files, 'files', s1.bytes, 'bytes')
  assert.equal(s1.files, 2)

  // 2. modify, add, then snapshot again
  await writeFile(join(dir, 'a.txt'), 'one changed\n')
  await writeFile(join(dir, 'c.txt'), 'see\n')
  await rm(join(dir, 'src/b.txt'))
  const s2 = await snapshot(dir, 'after edits')
  console.log('snapshot 2:', s2.short, s2.files, 'files')
  assert.equal(s2.files, 2)

  // 3. history lists both, oldest first
  const list = await history(dir)
  console.log('history:', list.map((e) => `${e.short}:${e.label}`).join(', '))
  assert.equal(list.length, 2)
  assert.equal(list[0].id, s1.id)
  assert.equal(list[1].id, s2.id)

  // 4. changes relative to snapshot 1
  const diff = await changes(dir, s1.short)
  console.log('changes vs #1:', diff.sort())
  assert.deepEqual(diff.sort(), ['a.txt', 'c.txt', 'src/b.txt'])

  // 5. read a file at a snapshot
  const oldA = await readFileAt(dir, s1.short, 'a.txt')
  assert.equal(oldA, 'one\n')
  console.log('readFileAt ok')

  // 6. restore snapshot 1
  const r = await restore(dir, s1.short)
  console.log('restored:', r.restored.sort(), 'removed:', r.removed.sort())
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n')
  assert.equal(await readFile(join(dir, 'src/b.txt'), 'utf8'), 'bee\n')
  await assert.rejects(readFile(join(dir, 'c.txt')), 'c.txt should be gone')

  // 7. restore snapshot 2 again
  await restore(dir, s2.short)
  assert.equal(await readFile(join(dir, 'c.txt'), 'utf8'), 'see\n')
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one changed\n')

  // 8. excluded directories are never captured
  await mkdir(join(dir, 'node_modules/pkg'), { recursive: true })
  await writeFile(join(dir, 'node_modules/pkg/i.txt'), 'ignored\n')
  const s3 = await snapshot(dir, 'with node_modules')
  console.log('snapshot 3 files:', s3.files)
  assert.equal(s3.files, 2, 'node_modules must not be captured')

  // 9. a directory that only exists after the snapshot is removed on restore,
  //    including the now-empty directory itself (regression: fs.rm refuses dirs
  //    without `recursive`, which silently left the empty folder behind).
  await mkdir(join(dir, 'later-dir'), { recursive: true })
  await writeFile(join(dir, 'later-dir/deep.txt'), 'deep\n')
  await snapshot(dir, 'with later directory')
  await restore(dir, s2.short)
  const afterRestore = await readdir(dir)
  assert.ok(!afterRestore.includes('later-dir'), 'later-dir must be removed on restore')
  console.log('empty directory cleanup ok')

  // 10. nested paths survive a round trip
  await mkdir(join(dir, 'a/b/c'), { recursive: true })
  await writeFile(join(dir, 'a/b/c/nested.txt'), 'nested\n')
  const s4 = await snapshot(dir, 'nested')
  assert.deepEqual(await changes(dir, s4.short), [])
  assert.equal(await readFileAt(dir, s4.short, 'a/b/c/nested.txt'), 'nested\n')
  console.log('nested path round trip ok')

  console.log('\nALL PASSED')
} catch (error) {
  console.error('\nFAILED:', error.message)
  process.exit(1)
}
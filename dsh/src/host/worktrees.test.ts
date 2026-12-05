import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorktreeMemory } from './worktrees.ts'

test('a worktree whose directory is gone is remembered; one still on disk is not', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-graph-worktrees-')))
  const lifetime = new AbortController()
  try {
    const file = join(dir, 'home', 'worktrees.json')
    const key = join(dir, 'main', '.git')
    const main = join(dir, 'main')
    const feat = join(dir, 'feat')
    const stale = join(dir, 'stale')
    for (const path of [main, feat, stale]) mkdirSync(path)
    const memory = new WorktreeMemory(file, () => undefined, lifetime.signal)
    assert.deepEqual(await memory.load(), [])
    assert.deepEqual(await memory.observe(key, [main, feat, stale]), [])

    // Removed by hand: its directory is gone.
    rmSync(feat, { recursive: true, force: true })
    assert.deepEqual(await memory.observe(key, [main, stale]), [feat])
    // `stale` is no longer checked out, but its directory is still there: nothing to say about it.
    assert.deepEqual(await memory.observe(key, [main]), [feat])
    // Checked out again at the same path: it is back.
    mkdirSync(feat)
    assert.deepEqual(await memory.observe(key, [main, feat]), [])

    // What it learned outlives the plugin.
    await memory.save()
    rmSync(feat, { recursive: true, force: true })
    const later = new WorktreeMemory(file, () => undefined, lifetime.signal)
    assert.deepEqual(await later.load(), [key])
    assert.deepEqual(await later.observe(key, [main, stale]), [feat])
  } finally {
    lifetime.abort()
    rmSync(dir, { recursive: true, force: true })
  }
})

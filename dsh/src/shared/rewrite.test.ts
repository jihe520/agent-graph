import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickSuccessor, samePaths, type RewriteCommit } from './rewrite.ts'

const commit = (patch: Partial<RewriteCommit> & { id: string }): RewriteCommit => ({
  time: 1_000, email: 'you@example.com', subject: 'feat: work', pathsHash: 'p1', committed: 10, ...patch,
})

test('a copy has the same author time and email; nothing else counts', () => {
  const origin = commit({ id: 'old' })
  assert.equal(pickSuccessor(origin, []), null)
  assert.equal(pickSuccessor(origin, [commit({ id: 'other-time', time: 2_000 })]), null)
  assert.equal(pickSuccessor(origin, [commit({ id: 'other-author', email: 'someone@example.com' })]), null)
  assert.equal(pickSuccessor(origin, [commit({ id: 'old' })]), null, 'the commit itself is not its copy')
  assert.equal(pickSuccessor(origin, [commit({ id: 'unrelated', subject: 'main: moves on', pathsHash: 'p2' })]), null)
})

test('a rebase keeps the subject; a reword keeps the changed paths', () => {
  const origin = commit({ id: 'old' })
  const rebased = commit({ id: 'rebased', committed: 20 })
  const reworded = commit({ id: 'reworded', subject: 'feat: work, reworded', committed: 30 })
  // The copy that kept the message is the surest; among copies of one kind, the newest.
  assert.equal(pickSuccessor(origin, [reworded, rebased])?.id, 'rebased')
  assert.equal(pickSuccessor(origin, [reworded])?.id, 'reworded')
  assert.equal(pickSuccessor(origin, [rebased])?.id, 'rebased')
  assert.equal(pickSuccessor(origin, [commit({ id: 'older', committed: 5 }), rebased])?.id, 'rebased')
  // Neither the subject nor the paths in common: a squash leaves no copy to point at.
  assert.equal(pickSuccessor(origin, [commit({ id: 'squashed', subject: 'feat: work (squashed)', pathsHash: 'p9' })]), null)
})

test('unknown changed paths never match', () => {
  assert.equal(samePaths('', ''), false)
  assert.equal(samePaths('p1', ''), false)
  assert.equal(samePaths('p1', 'p1'), true)
  const origin = commit({ id: 'old', pathsHash: '' })
  assert.equal(pickSuccessor(origin, [commit({ id: 'copy', subject: 'feat: work, reworded', pathsHash: 'p1' })]), null)
})

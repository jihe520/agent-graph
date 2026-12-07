import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignLanes, laneLabel, mergedBranchName } from './lanes.ts'

// History, newest first:
//   m3  Merge branch 'feat/old'   (parents m2, o2)
//   f2  feat: two                 (parent f1)        <- branch feat, still exists
//   o2  old: two                  (parent o1)        <- branch feat/old, deleted after the merge
//   m2  main two                  (parent m1)
//   f1  feat: one                 (parent m1)
//   o1  old: one                  (parent m1)
//   m1  root
const commits = [
  { id: 'm3', parents: ['m2', 'o2'], subject: "Merge branch 'feat/old'" },
  { id: 'f2', parents: ['f1'], subject: 'feat: two' },
  { id: 'o2', parents: ['o1'], subject: 'old: two' },
  { id: 'm2', parents: ['m1'], subject: 'main two' },
  { id: 'f1', parents: ['m1'], subject: 'feat: one' },
  { id: 'o1', parents: ['m1'], subject: 'old: one' },
  { id: 'm1', parents: [], subject: 'root' },
]

test('trunk claims its first-parent chain, branches claim what is left of theirs', () => {
  const lanes = assignLanes(commits, [{ key: 'main', tip: 'm3' }, { key: 'feat', tip: 'f2' }])
  assert.equal(lanes.get('m3'), 'main')
  assert.equal(lanes.get('m2'), 'main')
  assert.equal(lanes.get('m1'), 'main')
  assert.equal(lanes.get('f2'), 'feat')
  assert.equal(lanes.get('f1'), 'feat')
})

test('history of a deleted branch is named after its merge commit', () => {
  const lanes = assignLanes(commits, [{ key: 'main', tip: 'm3' }, { key: 'feat', tip: 'f2' }])
  assert.equal(lanes.get('o2'), '~feat/old')
  assert.equal(lanes.get('o1'), '~feat/old')
  assert.equal(laneLabel('~feat/old'), 'feat/old')
})

test('every commit gets a lane even without heads, and synthetic keys stay unique', () => {
  const lanes = assignLanes(commits, [])
  assert.equal(lanes.size, commits.length)
  const keys = new Set(lanes.values())
  assert.ok([...keys].every(key => key.startsWith('~')))
  assert.equal(laneLabel('~feat/old#2'), 'feat/old')
})

test('merge subjects from git and GitHub name their branch', () => {
  assert.equal(mergedBranchName("Merge branch 'feat/x' into main"), 'feat/x')
  assert.equal(mergedBranchName("Merge remote-tracking branch 'origin/fix'"), 'fix')
  assert.equal(mergedBranchName('Merge pull request #12 from someone/feat/y'), 'feat/y')
  assert.equal(mergedBranchName('fix: typo'), null)
})

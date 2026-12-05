import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BranchInfo, Operation, ProjectGraph, WorktreeInfo } from '../shared/protocol.ts'
import { notesFor } from './session-notes.ts'

const branch = (name: string, merged: boolean): BranchInfo => ({
  name, tip: name, upstream: null, upstreamAhead: 0, upstreamBehind: 0, upstreamGone: false, ahead: 0, behind: 0, merged,
})
const worktree = (path: string, name: string, primary = false): WorktreeInfo => ({
  path, primary, branch: name, head: name, locked: false, prunable: false, changes: null,
})
const op = (action: Operation['action'], at: number, sessions: string[], worktree: string | null = '/w/feat'): Operation => ({
  at, action, branch: 'feat', worktree, trunk: 'main', detail: null, sessions,
})

function project(worktrees: WorktreeInfo[], branches: BranchInfo[], operations: Operation[]): ProjectGraph {
  return {
    key: '/w/main/.git', rev: 1, workspaceIds: ['w'], title: 'main', path: '/w/main', problem: null, operations,
    repo: { trunk: 'main', worktrees, branches, tags: [], commits: [], more: false, user: { name: null, email: null }, remotes: [] },
  }
}

test('a session in a merged worktree has ended; the merge is its reason, not one more line', () => {
  const operations = [op('merge', 30, ['a']), op('rebase', 20, ['a']), op('commit', 10, ['b'])]
  const graph = [project([worktree('/w/main', 'main', true), worktree('/w/feat', 'feat')], [branch('main', false), branch('feat', true)], operations)]
  assert.deepEqual(notesFor('a', '/w/feat/src', graph), {
    status: { kind: 'merged', branch: 'feat', trunk: 'main', at: 30 },
    operations: [operations[1]],
  })
  // Merged outside the graph: still over, with no time to show.
  assert.deepEqual(notesFor('c', '/w/feat', [project(graph[0]!.repo!.worktrees, graph[0]!.repo!.branches, [])]).status,
    { kind: 'merged', branch: 'feat', trunk: 'main', at: 0 })
  // Work on a branch that is not merged: only the operations it was part of.
  assert.deepEqual(notesFor('b', '/w/main', graph), { status: null, operations: [operations[2]] })
})

test('a session whose worktree was removed has no working directory; one elsewhere has no status', () => {
  const operations = [op('remove-worktree', 40, []), op('merge', 30, ['a'])]
  const graph = [project([worktree('/w/main', 'main', true)], [branch('main', false), branch('feat', true)], operations)]
  assert.deepEqual(notesFor('a', '/w/feat', graph), {
    status: { kind: 'removed', worktree: '/w/feat', branch: 'feat', at: 40 },
    operations: [operations[1]],
  })
  assert.deepEqual(notesFor('a', '/elsewhere', graph), { status: null, operations: [operations[1]] })
  assert.deepEqual(notesFor('a', null, graph), { status: null, operations: [operations[1]] })
})

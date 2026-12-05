import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandLine, gitActions, type ActionKind, type ActionState } from './actions.ts'
import type { BranchInfo, RepoGraph, WorktreeInfo } from './protocol.ts'

const clean = { files: 0, added: 0, deleted: 0, untracked: 0 }

function branch(name: string, patch: Partial<BranchInfo> = {}): BranchInfo {
  return { name, tip: `${name}-tip`, upstream: null, upstreamAhead: 0, upstreamBehind: 0, upstreamGone: false, ahead: 0, behind: 0, merged: false, ...patch }
}

function worktree(path: string, branchName: string | null, patch: Partial<WorktreeInfo> = {}): WorktreeInfo {
  return { path, primary: false, branch: branchName, head: `${branchName ?? 'detached'}-tip`, locked: false, prunable: false, changes: clean, ...patch }
}

function repo(patch: Partial<RepoGraph> = {}): RepoGraph {
  return {
    trunk: 'main',
    worktrees: [worktree('/r', 'main', { primary: true }), worktree('/r-feat', 'feat')],
    branches: [branch('main', { upstream: 'origin/main' }), branch('feat', { ahead: 2, behind: 1 })],
    tags: [],
    commits: [],
    more: false,
    user: { name: null, email: null },
    remotes: ['origin'],
    removedWorktrees: [],
    ...patch,
  }
}

const idle = { writing: 0, trunkWriting: 0 }

function action(states: ActionState[], kind: ActionKind): ActionState {
  const found = states.find(s => s.kind === kind)
  assert.ok(found, `no ${kind} action`)
  return found
}

test('a clean feature branch can merge, rebase, push for the first time and remove its worktree, but not commit', () => {
  const states = gitActions({ repo: repo(), branch: 'feat', facts: idle })
  assert.deepEqual(states.map(s => s.kind), ['commit', 'push', 'merge', 'rebase', 'remove-worktree'])
  assert.equal(action(states, 'commit').reason?.key, 'reason.no-changes')
  assert.deepEqual(action(states, 'push').hint, { key: 'hint.first-push' })
  assert.deepEqual(action(states, 'push').steps, [{ cwd: '/r-feat', args: ['push', '-u', 'origin', 'feat'] }])
  assert.deepEqual(action(states, 'merge').steps, [{ cwd: '/r', args: ['merge', '--no-ff', '--no-edit', 'feat'] }])
  assert.deepEqual(action(states, 'rebase').steps, [{ cwd: '/r-feat', args: ['rebase', 'main'] }])
  const remove = action(states, 'remove-worktree')
  assert.equal(remove.confirm, true)
  assert.deepEqual(remove.steps, [{ cwd: '/r', args: ['worktree', 'remove', '/r-feat'] }])
})

test('an agent at work blocks merge, rebase and worktree removal, with that as the reason', () => {
  const states = gitActions({ repo: repo(), branch: 'feat', facts: { writing: 1, trunkWriting: 0 } })
  assert.equal(action(states, 'merge').reason?.key, 'reason.agent-writing')
  assert.equal(action(states, 'rebase').reason?.key, 'reason.agent-writing')
  assert.equal(action(states, 'remove-worktree').reason?.key, 'reason.agent-working')
})

test('uncommitted changes allow a commit, staging new files first, and block merge', () => {
  const dirty = repo({ worktrees: [worktree('/r', 'main', { primary: true }), worktree('/r-feat', 'feat', { changes: { files: 1, added: 3, deleted: 1, untracked: 2 } })] })
  const states = gitActions({ repo: dirty, branch: 'feat', facts: idle, message: 'feat: search' })
  const commit = action(states, 'commit')
  assert.equal(commit.available, true)
  assert.deepEqual(commit.steps.map(s => s.args), [['add', '-A'], ['commit', '-m', 'feat: search']])
  assert.equal(action(states, 'merge').reason?.key, 'reason.dirty')
  assert.equal(commandLine(commit.steps[1] as { cwd: string; args: string[] }), 'git -C /r-feat commit -m "feat: search"')
})

test('a merged branch only offers what still makes sense, and says it is merged', () => {
  const merged = repo({ branches: [branch('main'), branch('feat', { merged: true })] })
  const states = gitActions({ repo: merged, branch: 'feat', facts: idle })
  for (const kind of ['commit', 'push', 'merge', 'rebase'] as const) assert.equal(action(states, kind).reason?.key, 'reason.merged', kind)
  assert.equal(action(states, 'remove-worktree').available, true)
})

test('push follows the upstream: in sync, ahead, diverged', () => {
  const at = (patch: Partial<BranchInfo>): ActionState => action(gitActions({
    repo: repo({ branches: [branch('main'), branch('feat', { upstream: 'origin/feat', ...patch })] }), branch: 'feat', facts: idle,
  }), 'push')
  assert.equal(at({}).reason?.key, 'reason.in-sync')
  assert.deepEqual(at({ upstreamAhead: 3 }).hint, { key: 'hint.ahead', params: { count: 3 } })
  const diverged = at({ upstreamAhead: 3, upstreamBehind: 2 })
  assert.equal(diverged.confirm, true)
  assert.deepEqual(diverged.steps[0]?.args, ['push', '--force-with-lease', 'origin', 'feat'])
  assert.equal(at({ upstreamBehind: 2 }).reason?.key, 'reason.behind-upstream')
  assert.equal(action(gitActions({ repo: repo({ remotes: [] }), branch: 'feat', facts: idle }), 'push').reason?.key, 'reason.no-remote')
})

test('the trunk cannot merge or rebase into itself; a branch without a worktree can be deleted unless another is based on it', () => {
  const trunk = gitActions({ repo: repo(), branch: 'main', facts: idle })
  assert.deepEqual(trunk.map(s => s.kind), ['commit', 'push', 'remove-worktree'])
  assert.equal(action(trunk, 'remove-worktree').reason?.key, 'reason.primary')

  const loose = repo({
    branches: [branch('main'), branch('feat', { ahead: 2 }), branch('old', { ahead: 1 }), branch('child', { ahead: 1 })],
    commits: [
      { id: 'c1', parents: ['o1'], subject: 'child', author: '', email: '', time: 0, coAuthors: [], lane: 'child' },
      { id: 'o1', parents: ['m1'], subject: 'old', author: '', email: '', time: 0, coAuthors: [], lane: 'old' },
      { id: 'm1', parents: [], subject: 'root', author: '', email: '', time: 0, coAuthors: [], lane: 'main' },
    ],
  })
  const old = action(gitActions({ repo: loose, branch: 'old', facts: idle }), 'delete-branch')
  assert.deepEqual(old.reason, { key: 'reason.based-on', params: { count: 1 } })
  const child = action(gitActions({ repo: loose, branch: 'child', facts: idle }), 'delete-branch')
  assert.equal(child.available, true)
  assert.equal(child.confirm, true)
  assert.deepEqual(child.hint, { key: 'hint.unmerged-commits', params: { count: 1 } })
})

test('merging needs the trunk checked out, clean, and nobody writing in it', () => {
  const noTrunkWt = repo({ worktrees: [worktree('/r', 'dev', { primary: true }), worktree('/r-feat', 'feat')] })
  assert.equal(action(gitActions({ repo: noTrunkWt, branch: 'feat', facts: idle }), 'merge').reason?.key, 'reason.trunk-not-checked-out')
  assert.equal(action(gitActions({ repo: repo(), branch: 'feat', facts: { writing: 0, trunkWriting: 1 } }), 'merge').reason?.key, 'reason.trunk-busy')
})

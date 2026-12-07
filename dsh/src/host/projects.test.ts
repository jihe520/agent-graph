import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitRunner } from './git.ts'
import { Operations } from './operations.ts'
import { git, subprocess } from './testing.ts'
import { Projects } from './projects.ts'

test('quick actions re-check the repository, run through git, and leave it clean when a merge fails', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-graph-act-')))
  const lifetime = new AbortController()
  try {
    const repo = join(dir, 'proj')
    git(dir, 'init', '-q', '-b', 'main', repo)
    for (const [key, value] of Object.entries({ 'user.name': 'You', 'user.email': 'you@example.com' })) git(repo, 'config', key, value)
    writeFileSync(join(repo, 'a.txt'), 'one\n')
    git(repo, 'add', 'a.txt')
    git(repo, 'commit', '-q', '-m', 'root')
    const feat = join(dir, 'proj-feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'feat', feat)
    writeFileSync(join(feat, 'b.txt'), 'new file from an agent\n')

    const projects = new Projects({
      git: async () => new GitRunner(subprocess, 'git'),
      workspaces: () => [{ id: 'w1', path: repo, title: 'proj', sessionIds: [] }],
      warn: () => undefined,
      lifetime: lifetime.signal,
      operations: new Operations(null, () => undefined, lifetime.signal),
    })
    const signal = lifetime.signal
    const [project] = await projects.snapshot(signal)
    assert.ok(project?.repo)
    const key = project.key
    const idle = { writing: 0, trunkWriting: 0 }

    // An agent still at work: refused, nothing runs.
    assert.deepEqual(await projects.act({ key, action: 'commit', branch: 'main', facts: idle }, signal),
      { status: 'refused', reason: { key: 'reason.no-changes' } })
    const busy = await projects.act({ key, action: 'merge', branch: 'feat', facts: { writing: 1, trunkWriting: 0 } }, signal)
    assert.equal(busy.status, 'refused')

    const commit = await projects.act({ key, action: 'commit', branch: 'feat', message: 'feat: b', facts: idle }, signal)
    assert.equal(commit.status, 'done', JSON.stringify(commit))
    assert.deepEqual(commit.status === 'done' && commit.steps.map(s => s.args), [['add', '-A'], ['commit', '-m', 'feat: b']])
    assert.equal(git(feat, 'log', '-1', '--format=%s').trim(), 'feat: b')

    const merge = await projects.act({ key, action: 'merge', branch: 'feat', facts: idle }, signal)
    assert.equal(merge.status, 'done', JSON.stringify(merge))
    assert.equal(git(repo, 'log', '-1', '--format=%P').trim().split(' ').length, 2)
    assert.deepEqual(await projects.act({ key, action: 'merge', branch: 'feat', facts: idle }, signal),
      { status: 'refused', reason: { key: 'reason.merged' } })

    const remove = await projects.act({ key, action: 'remove-worktree', branch: 'feat', facts: idle, sessions: ['agent', 'sub'] }, signal)
    assert.equal(remove.status, 'done', JSON.stringify(remove))
    assert.equal(existsSync(feat), false)
    assert.match(git(repo, 'branch', '--list', 'feat'), /feat/)

    // What ran is remembered for the conversations it concerns, newest first; refusals are not.
    const [after] = await projects.snapshot(signal)
    assert.deepEqual(after?.operations.map(op => [op.action, op.branch, op.worktree, op.trunk, op.detail, op.sessions]), [
      ['remove-worktree', 'feat', feat, 'main', null, ['agent', 'sub']],
      ['merge', 'feat', feat, 'main', null, []],
      ['commit', 'feat', feat, 'main', 'feat: b', []],
    ])

    // A conflicting branch: the merge fails and is aborted, main stays as it was.
    git(repo, 'branch', 'clash')
    writeFileSync(join(repo, 'a.txt'), 'main side\n')
    git(repo, 'commit', '-q', '-am', 'main: edit a')
    const clash = join(dir, 'proj-clash')
    git(repo, 'worktree', 'add', '-q', clash, 'clash')
    writeFileSync(join(clash, 'a.txt'), 'clash side\n')
    git(clash, 'commit', '-q', '-am', 'clash: edit a')
    const before = git(repo, 'rev-parse', 'HEAD').trim()
    const failed = await projects.act({ key, action: 'merge', branch: 'clash', facts: idle }, signal)
    assert.equal(failed.status, 'failed', JSON.stringify(failed))
    assert.equal(git(repo, 'rev-parse', 'HEAD').trim(), before)
    assert.equal(existsSync(join(repo, '.git', 'MERGE_HEAD')), false)
    assert.equal(git(repo, 'status', '--porcelain').trim(), '')
  } finally {
    lifetime.abort()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a commit a rebase or a reword left behind is still found by id, with the commit it became', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-graph-resolve-')))
  const lifetime = new AbortController()
  try {
    const repo = join(dir, 'proj')
    git(dir, 'init', '-q', '-b', 'main', repo)
    const commit = (message: string): string => {
      writeFileSync(join(repo, `${message.replace(/\W+/g, '-')}.txt`), `${message}\n`)
      git(repo, 'add', '-A')
      git(repo, 'commit', '-q', '-m', message)
      return git(repo, 'rev-parse', 'HEAD').trim()
    }
    commit('root')
    git(repo, 'checkout', '-q', '-b', 'feat')
    const old = commit('feat: work')
    git(repo, 'checkout', '-q', 'main')
    commit('main: moves on')
    git(repo, 'checkout', '-q', 'feat')
    git(repo, 'rebase', '-q', 'main')

    const projects = new Projects({
      git: async () => new GitRunner(subprocess, 'git'),
      workspaces: () => [{ id: 'w1', path: repo, title: 'proj', sessionIds: [] }],
      warn: () => undefined,
      lifetime: lifetime.signal,
    })
    const signal = lifetime.signal
    const [project] = await projects.snapshot(signal)
    assert.ok(project?.repo)
    assert.equal(project.repo.commits.some(c => c.id === old), false)

    // A rebase: the copy kept the message.
    const rebased = await projects.resolve(old.slice(0, 9), signal)
    assert.equal(rebased.commit?.id, old)
    assert.equal(rebased.commit?.key, project.key)
    assert.equal(rebased.successor?.id, git(repo, 'rev-parse', 'feat').trim())
    assert.equal(rebased.successor?.subject, 'feat: work')

    // A reword: only the files it changed tie the copy to the old commit.
    git(repo, 'commit', '-q', '--amend', '-m', 'feat: work, reworded')
    const reworded = await projects.resolve(old, signal)
    assert.equal(reworded.successor?.id, git(repo, 'rev-parse', 'feat').trim())
    assert.equal(reworded.successor?.subject, 'feat: work, reworded')

    // A commit still in history has no successor: it is found by its id.
    const reachable = await projects.resolve(git(repo, 'rev-parse', 'main').trim().slice(0, 9), signal)
    assert.equal(reachable.commit?.subject, 'main: moves on')
    assert.equal(reachable.successor, null)

    // No repository has it.
    assert.deepEqual(await projects.resolve('0123456789abcdef', signal), { commit: null, successor: null })
  } finally {
    lifetime.abort()
    rmSync(dir, { recursive: true, force: true })
  }
})

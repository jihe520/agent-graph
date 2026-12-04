import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubprocessRuntime } from './dsh.ts'
import { GitRunner } from './git.ts'
import { Projects } from './projects.ts'

const subprocess: SubprocessRuntime = {
  resolveExecutable: async () => 'git',
  spawn(spec) {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries({ ...process.env, ...spec.env })) if (value !== undefined) env[key] = value
    const child = spawn(spec.argv[0] as string, spec.argv.slice(1), { cwd: spec.cwd, env, signal: spec.signal })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    return {
      stdout: undefined,
      collected: { stdout: { readFrom: () => ({ text: stdout, lossy: false }) }, stderr: { readFrom: () => ({ text: stderr }) } },
      done: new Promise(resolve => child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))),
    }
  },
}

const identity = { GIT_AUTHOR_NAME: 'You', GIT_AUTHOR_EMAIL: 'you@example.com', GIT_COMMITTER_NAME: 'You', GIT_COMMITTER_EMAIL: 'you@example.com' }

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...identity } })
}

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

    const projects = new Projects(
      async () => new GitRunner(subprocess, 'git'),
      () => [{ id: 'w1', path: repo, title: 'proj', sessionIds: [] }],
      () => undefined,
      lifetime.signal,
    )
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

    const remove = await projects.act({ key, action: 'remove-worktree', branch: 'feat', facts: idle }, signal)
    assert.equal(remove.status, 'done', JSON.stringify(remove))
    assert.equal(existsSync(feat), false)
    assert.match(git(repo, 'branch', '--list', 'feat'), /feat/)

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

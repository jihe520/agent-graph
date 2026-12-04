import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubprocessRuntime } from './dsh.ts'
import { GitRunner } from './git.ts'
import { locateRepo, readRepo } from './repo.ts'

/** dsh's subprocess seam, backed by child_process for the test. */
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

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'You', GIT_AUTHOR_EMAIL: 'you@example.com', GIT_COMMITTER_NAME: 'You', GIT_COMMITTER_EMAIL: 'you@example.com' },
  })
}

test('reads worktrees, branches, history, lanes and changes of a real repository', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-graph-test-')))
  try {
    const repo = join(dir, 'proj')
    git(dir, 'init', '-q', '-b', 'main', repo)
    git(repo, 'config', 'user.name', 'You')
    git(repo, 'config', 'user.email', 'you@example.com')
    const commit = (message: string, file: string, ...trailers: string[]): void => {
      writeFileSync(join(repo, file), `${message}\n`)
      git(repo, 'add', file)
      git(repo, 'commit', '-q', '-m', message, ...trailers.flatMap(trailer => ['-m', trailer]))
    }
    commit('root', 'a.txt')
    git(repo, 'checkout', '-q', '-b', 'old')
    commit('old: one', 'old.txt')
    git(repo, 'checkout', '-q', 'main')
    commit('main: two', 'b.txt', 'Co-authored-by: Claude <noreply@anthropic.com>')
    git(repo, 'merge', '-q', '--no-ff', 'old', '-m', "Merge branch 'old'")
    git(repo, 'branch', '-q', '-D', 'old')
    git(repo, 'tag', 'v1')
    const feature = join(dir, 'proj-feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'feat', feature)
    writeFileSync(join(feature, 'f.txt'), 'feat\n')
    git(feature, 'add', 'f.txt')
    git(feature, 'commit', '-q', '-m', 'feat: one')
    writeFileSync(join(feature, 'f.txt'), 'feat\nmore\nlines\n')
    writeFileSync(join(feature, 'new.txt'), 'untracked\n')

    const runner = new GitRunner(subprocess, 'git')
    const signal = new AbortController().signal
    const location = await locateRepo(runner, feature, signal)
    assert.equal(location?.toplevel, feature)
    assert.equal(location?.commonDir, join(repo, '.git'))
    assert.equal(await locateRepo(runner, dir, signal), null)

    const graph = await readRepo(runner, feature, 300, signal)
    assert.equal(graph.trunk, 'main')
    assert.deepEqual(graph.worktrees.map(wt => [wt.path, wt.primary, wt.branch]), [[repo, true, 'main'], [feature, false, 'feat']])
    assert.deepEqual(graph.worktrees[1]?.changes, { files: 1, added: 2, deleted: 0, untracked: 1 })
    assert.deepEqual(graph.worktrees[0]?.changes, { files: 0, added: 0, deleted: 0, untracked: 0 })

    const feat = graph.branches.find(branch => branch.name === 'feat')
    assert.equal(feat?.ahead, 1)
    assert.equal(feat?.behind, 0)
    assert.equal(feat?.merged, false)

    // Topological order keeps a merged branch's commits next to its merge, so siblings may come in either order.
    assert.deepEqual(Object.fromEntries(graph.commits.map(c => [c.subject, c.lane])), {
      'feat: one': 'feat',
      "Merge branch 'old'": 'main',
      'main: two': 'main',
      'old: one': '~old',
      'root': 'main',
    })
    assert.equal(graph.commits[0]?.subject, 'feat: one')
    assert.equal(graph.commits.at(-1)?.subject, 'root')
    assert.deepEqual(graph.commits.find(c => c.subject === 'main: two')?.coAuthors, ['Claude <noreply@anthropic.com>'])
    assert.equal(graph.commits.find(c => c.subject.startsWith('Merge'))?.parents.length, 2)
    assert.deepEqual(graph.tags.map(tag => tag.name), ['v1'])
    assert.deepEqual(graph.user, { name: 'You', email: 'you@example.com' })
    assert.equal(graph.more, false)

    const limited = await readRepo(runner, repo, 2, signal)
    assert.equal(limited.commits.length, 2)
    assert.equal(limited.more, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

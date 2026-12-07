import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Attribution, commitFingerprint, type SessionRef } from './attribution.ts'
import { changedPathsHash } from './changed-paths.ts'
import type { SessionEvent } from './dsh.ts'
import { GitRunner } from './git.ts'
import { readRepo } from './repo.ts'
import { git, gitWith, subprocess } from './testing.ts'

test('commits made during a session\'s tool calls are credited to it, and stay so through rewrites', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-graph-credit-')))
  const lifetime = new AbortController()
  try {
    const repo = join(dir, 'proj')
    git(dir, 'init', '-q', '-b', 'main', repo)
    const runner = new GitRunner(subprocess, 'git')
    const file = join(dir, 'home', 'attribution.json')
    const changed: string[] = []
    const make = (signal: AbortSignal): Attribution => new Attribution({
      git: async () => runner, file, changed: commonDir => changed.push(commonDir), warn: () => undefined, lifetime: signal,
    })
    const attribution = make(lifetime.signal)

    let seq = 0
    const event = (type: string, data: unknown, time = Date.now()): SessionEvent => ({ type, seq: seq++, time, data })
    const call = (session: SessionRef, id: string, time?: number): void => attribution.observe(session, event('tool/call', { callId: id, name: 'bash', arguments: '{}' }, time))
    const result = async (session: SessionRef, id: string, time?: number): Promise<void> => {
      attribution.observe(session, event('tool/result', { message: { toolCallId: id, source: { kind: 'tool', callId: id } } }, time))
      await attribution.idle()
    }
    /** Commit a new file; `at` sets both dates (seconds since the epoch). */
    const commit = (message: string, at?: number): void => {
      writeFileSync(join(repo, `${message.replace(/\W+/g, '-')}.txt`), `${message}\n`)
      git(repo, 'add', '-A')
      gitWith(at === undefined ? {} : { GIT_AUTHOR_DATE: `@${String(at)}`, GIT_COMMITTER_DATE: `@${String(at)}` }, repo, 'commit', '-q', '-m', message)
    }
    const credits = async (): Promise<Record<string, string | null>> => {
      const { commits } = await readRepo(runner, repo, 50, lifetime.signal)
      return Object.fromEntries(commits.map(c => [c.subject, attribution.sessionOf(join(repo, '.git'), c) ?? null]))
    }

    const hour = Math.floor(Date.now() / 1000) - 3600
    commit('yours: root', hour)
    const agent: SessionRef = { id: 'agent', parent: undefined, dir: repo }
    const child: SessionRef = { id: 'child', parent: 'agent', dir: repo }

    // A past call of the agent's, an hour ago, in which it committed.
    call(agent, 'c1', (hour + 10) * 1000)
    await attribution.idle()
    await new Promise(resolve => setTimeout(resolve, 100))
    commit('agent: first', hour + 11)
    await result(agent, 'c1', (hour + 12) * 1000)

    // Yours, between calls.
    commit('yours: between', hour + 20)

    // A subagent inside the agent's `subagent` call: its commit is its own.
    call(agent, 'c2')
    await new Promise(resolve => setTimeout(resolve, 100))
    call(child, 'c3')
    await new Promise(resolve => setTimeout(resolve, 100))
    commit('child: work')
    await result(child, 'c3')
    await result(agent, 'c2')

    // A background subagent: its parent's call ends first and claims the commit; the subagent takes it over.
    call(agent, 'c4')
    call(child, 'c5')
    await new Promise(resolve => setTimeout(resolve, 100))
    commit('child: background')
    await result(agent, 'c4')
    assert.equal((await credits())['child: background'], 'agent')
    await result(child, 'c5')

    // The agent rewords its first commit and rebases: rewritten commits keep their owner, yours stay yours.
    call(agent, 'c6')
    await new Promise(resolve => setTimeout(resolve, 100))
    const first = git(repo, 'log', '--format=%H', '--grep=agent: first').trim()
    git(repo, 'rebase', '-q', '--force-rebase', `${first}~1`)
    await result(agent, 'c6')

    assert.deepEqual(await credits(), {
      'child: background': 'child',
      'child: work': 'child',
      'yours: between': null,
      'agent: first': 'agent',
      'yours: root': null,
    })

    // An amend with a new message (it keeps the old author date) stays with the agent.
    git(repo, 'checkout', '-q', '-b', 'side', first)
    call(agent, 'c7')
    await new Promise(resolve => setTimeout(resolve, 100))
    git(repo, 'commit', '-q', '--amend', '-m', 'agent: first, reworded')
    await result(agent, 'c7')
    assert.equal((await credits())['agent: first, reworded'], 'agent')
    assert.ok(changed.length > 0 && changed.every(commonDir => commonDir === join(repo, '.git')))

    // A reword outside any tool call (yours, in an editor): nothing saw it happen, so only the files
    // it changed tie it to the agent.
    const commonDir = join(repo, '.git')
    const pathsHash = (id: string): Promise<string> => changedPathsHash(runner, repo, id, lifetime.signal)
    git(repo, 'commit', '-q', '--amend', '-m', 'agent: first, reworded by hand')
    const byHand = (await readRepo(runner, repo, 50, lifetime.signal)).commits.find(c => c.subject === 'agent: first, reworded by hand')
    assert.ok(byHand !== undefined)
    assert.equal(attribution.sessionOf(commonDir, byHand), undefined)
    assert.equal(await attribution.credit(commonDir, byHand, pathsHash), 'agent')

    // Your own commit at the same second, touching other files, stays yours.
    const second = git(repo, 'log', '-1', '--format=%at', byHand.id).trim()
    writeFileSync(join(repo, 'yours-same-second.txt'), 'yours\n')
    git(repo, 'add', '-A')
    gitWith({ GIT_AUTHOR_DATE: `@${second}`, GIT_COMMITTER_DATE: `@${second}` }, repo, 'commit', '-q', '-m', 'yours: same second')
    const yours = (await readRepo(runner, repo, 50, lifetime.signal)).commits.find(c => c.subject === 'yours: same second')
    assert.ok(yours !== undefined)
    assert.equal(await attribution.credit(commonDir, yours, pathsHash), undefined)

    // The record outlives the plugin, changed paths and all.
    await attribution.save()
    const later = make(lifetime.signal)
    await later.load()
    assert.equal(await later.credit(commonDir, byHand, pathsHash), 'agent')

    // A record kept before the changed paths were stored still credits by its fingerprint.
    const known = (await readRepo(runner, repo, 50, lifetime.signal)).commits.find(c => c.subject === 'child: work')
    assert.ok(known !== undefined)
    const legacyFile = join(dir, 'home', 'legacy.json')
    writeFileSync(legacyFile, JSON.stringify({ version: 1, repos: { [commonDir]: { [commitFingerprint(known)]: 'child' } } }))
    const legacy = new Attribution({ git: async () => runner, file: legacyFile, changed: () => undefined, warn: () => undefined, lifetime: lifetime.signal })
    await legacy.load()
    assert.equal(legacy.sessionOf(commonDir, known), 'child')
    assert.equal(await legacy.credit(commonDir, known, pathsHash), 'child')
  } finally {
    lifetime.abort()
    rmSync(dir, { recursive: true, force: true })
  }
})

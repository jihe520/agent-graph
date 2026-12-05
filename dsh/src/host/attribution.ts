/**
 * Which session made which commit (DESIGN.md "数据": the host's own record comes first, then
 * trailers and author names). dsh agents commit with your git identity, so the log alone cannot
 * tell their commits from yours.
 *
 * Every tool call is bracketed: when it starts, the HEAD of the directory the session works in is
 * noted; when its result comes back, the commits that appeared on that HEAD in between, written
 * and committed during the call, are recorded as the session's. Calls settle one at a time in event
 * order, so a subagent, whose calls end inside its parent's `subagent` call, claims its commits
 * first; it also takes a commit over from an ancestor that claimed it first (a background subagent).
 *
 * A commit is recorded by its author time, author email and subject, which a rebase, a cherry-pick
 * or an amend that keeps the message carry over, and by the paths it changed, which a reword or an
 * amend outside a tool call also keep. Kept per repository, newest entries only, in a JSON file
 * under the dsh home.
 */
import type { CommitInfo } from '../shared/protocol.ts'
import { changedPathsHash } from './changed-paths.ts'
import type { SessionEvent } from './dsh.ts'
import type { GitRunner } from './git.ts'
import { JsonFile } from './json-file.ts'
import { locateRepo } from './repo.ts'

const FILE_VERSION = 2
/** Records from before the changed paths were kept: session ids by fingerprint. */
const LEGACY_VERSION = 1
const KEEP_PER_REPO = 5_000
/** Commits a single tool call can be credited with. */
const MAX_PER_CALL = 50
/** Commit dates have whole seconds, and hooks take time. */
const SLACK_MS = 3_000
/** Sessions call tools often; the repository a directory is in rarely changes. */
const LOCATE_TTL_MS = 60_000
/** Calls whose result never came (a session that went away) are dropped past this many. */
const MAX_OPEN_CALLS = 500

/** What identifies a commit across history rewrites. */
export function fingerprint(authorSeconds: number, email: string, subject: string): string {
  return `${String(authorSeconds)}\x1f${email}\x1f${subject}`
}

export function commitFingerprint(commit: CommitInfo): string {
  return fingerprint(Math.round(commit.time / 1000), commit.email, commit.subject)
}

/** A recorded commit: who made it, and the hash of the paths it changed (empty when unknown). */
interface Credit {
  session: string
  pathsHash: string
}

export interface SessionRef {
  id: string
  /** The session that spawned it, for a subagent. */
  parent: string | undefined
  /** Where it works now. */
  dir: string
}

export interface AttributionOptions {
  git: () => Promise<GitRunner | null>
  /** JSON file the record is kept in; null keeps it in memory only. */
  file: string | null
  /** Commits of this repository were credited to a session. */
  changed: (commonDir: string) => void
  warn: (...args: unknown[]) => void
  lifetime: AbortSignal
}

interface CallStart {
  dir: string
  commonDir: string
  /** Empty for an unborn branch. */
  head: string
  at: number
}

export class Attribution {
  /** commonDir → commit fingerprint → credit, oldest first. */
  private repos: Record<string, Record<string, Credit>> = {}
  /** commonDir → "author time \x1f email \x1f" → the fingerprints recorded under it. */
  private byAuthor = new Map<string, Map<string, Set<string>>>()
  private readonly calls = new Map<string, Promise<CallStart | null>>()
  private readonly parents = new Map<string, string>()
  private readonly located = new Map<string, { commonDir: string | null; at: number }>()
  private queue: Promise<void> = Promise.resolve()
  private readonly store: JsonFile
  private readonly options: AttributionOptions

  constructor(options: AttributionOptions) {
    this.options = options
    this.store = new JsonFile(options.file, options.warn, options.lifetime)
  }

  /** Read the record kept by earlier runs. */
  async load(): Promise<void> {
    const raw = await this.store.read() as { version?: unknown; repos?: unknown } | undefined
    if ((raw?.version !== LEGACY_VERSION && raw?.version !== FILE_VERSION) || typeof raw.repos !== 'object' || raw.repos === null) return
    for (const [commonDir, entries] of Object.entries(raw.repos)) {
      if (typeof entries !== 'object' || entries === null) continue
      for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
        const credit = readCredit(value)
        // What was recorded since this run started is newer.
        if (credit === null || this.repos[commonDir]?.[key] !== undefined) continue
        this.put(commonDir, key, credit)
      }
      this.options.changed(commonDir)
    }
  }

  /** Resolves once every call that has finished is settled. */
  idle(): Promise<void> {
    return this.queue
  }

  /** The session that made a commit, if one is known to have. */
  sessionOf(commonDir: string, commit: CommitInfo): string | undefined {
    return this.repos[commonDir]?.[commitFingerprint(commit)]?.session
  }

  /**
   * The session that made a commit: its record, or, when its message changed without a tool call
   * seeing it (a reword or an amend of your own), the record with the same author time, email and
   * changed paths.
   * @param pathsHash - reads what a commit changed; asked only when a record could match.
   */
  async credit(commonDir: string, commit: CommitInfo, pathsHash: (id: string) => Promise<string>): Promise<string | undefined> {
    const known = this.sessionOf(commonDir, commit)
    if (known !== undefined) return known
    const keys = this.byAuthor.get(commonDir)?.get(authorPrefix(commitFingerprint(commit)))
    if (keys === undefined || keys.size === 0) return undefined
    return this.sessionOfPaths(commonDir, commit, await pathsHash(commit.id))
  }

  /** The record with this author time and email that changed the same files; ambiguous records do not count. */
  sessionOfPaths(commonDir: string, commit: CommitInfo, pathsHash: string): string | undefined {
    if (pathsHash === '') return undefined
    const keys = this.byAuthor.get(commonDir)?.get(authorPrefix(commitFingerprint(commit)))
    const owners = new Set<string>()
    for (const key of keys ?? []) {
      const credit = this.repos[commonDir]?.[key]
      if (credit?.pathsHash === pathsHash) owners.add(credit.session)
    }
    return owners.size === 1 ? [...owners][0] : undefined
  }

  /** Follow one event of a session. */
  observe(session: SessionRef, event: SessionEvent): void {
    if (session.parent !== undefined) this.parents.set(session.id, session.parent)
    switch (event.type) {
      case 'tool/call': {
        const callId = (event.data as { callId?: unknown } | null)?.callId
        if (typeof callId !== 'string') return
        if (this.calls.size >= MAX_OPEN_CALLS) this.calls.delete(this.calls.keys().next().value as string)
        const { dir } = session
        const at = event.time
        this.calls.set(`${session.id}\n${callId}`, this.head(dir).then(found => found === null ? null : { ...found, dir, at }))
        return
      }
      case 'tool/result': {
        const message = (event.data as { message?: { toolCallId?: unknown; source?: { callId?: unknown } } } | null)?.message
        const callId = message?.source?.callId ?? message?.toolCallId
        if (typeof callId === 'string') this.finish(session.id, `${session.id}\n${callId}`, event.time)
        return
      }
      case 'turn/end':
        // Calls an interrupted turn left without a result.
        for (const key of [...this.calls.keys()]) if (key.startsWith(`${session.id}\n`)) this.finish(session.id, key, event.time)
        return
      default:
    }
  }

  private put(commonDir: string, key: string, credit: Credit): void {
    this.drop(commonDir, key)
    const repo = this.repos[commonDir] ?? {}
    repo[key] = credit
    this.repos[commonDir] = repo
    const authors = this.byAuthor.get(commonDir) ?? new Map<string, Set<string>>()
    const prefix = authorPrefix(key)
    const keys = authors.get(prefix) ?? new Set<string>()
    keys.add(key)
    authors.set(prefix, keys)
    this.byAuthor.set(commonDir, authors)
  }

  private drop(commonDir: string, key: string): void {
    const repo = this.repos[commonDir]
    if (repo?.[key] === undefined) return
    delete repo[key]
    const authors = this.byAuthor.get(commonDir)
    const prefix = authorPrefix(key)
    const keys = authors?.get(prefix)
    if (keys === undefined) return
    keys.delete(key)
    if (keys.size === 0) authors?.delete(prefix)
  }

  private finish(sessionId: string, key: string, at: number): void {
    const start = this.calls.get(key)
    if (start === undefined) return
    this.calls.delete(key)
    this.queue = this.queue
      .then(() => this.settle(sessionId, start, at))
      .catch((error: unknown) => { if (!this.options.lifetime.aborted) this.options.warn('agent-graph: crediting commits failed:', error) })
  }

  private async settle(sessionId: string, started: Promise<CallStart | null>, endAt: number): Promise<void> {
    const start = await started
    const git = await this.options.git()
    if (start === null || git === null || this.options.lifetime.aborted) return
    const signal = this.options.lifetime
    const head = await git.run(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: start.dir, signal })
    const end = head.exitCode === 0 ? head.stdout.trim() : ''
    if (end === '' || end === start.head) return
    const range = start.head === '' ? end : `${start.head}..${end}`
    const log = await git.run(['log', '--format=%H%x1f%ct%x1f%at%x1f%ae%x1f%s', `--max-count=${String(MAX_PER_CALL)}`, range, '--'], { cwd: start.dir, signal })
    if (log.exitCode !== 0) return
    const from = (start.at - SLACK_MS) / 1000
    const to = (endAt + SLACK_MS) / 1000
    let added = 0
    const within = (seconds: number): boolean => seconds >= from && seconds <= to
    for (const line of log.stdout.split('\n')) {
      const [id = '', committed, authored, email, ...subject] = line.split('\x1f')
      const authoredAt = Number(authored)
      if (id === '' || email === undefined || !within(Number(committed))) continue
      const key = fingerprint(authoredAt, email, subject.join('\x1f'))
      let owner = sessionId
      let pathsHash: string | undefined
      if (!within(authoredAt)) {
        // Rewritten during the call (a rebase, a cherry-pick, an amend), so it keeps an older author
        // date: it stays with whoever wrote it. Only a new message needs recording: an amend's.
        if (this.repos[start.commonDir]?.[key] !== undefined) continue
        pathsHash = await changedPathsHash(git, start.dir, id, signal)
        const before = this.rewrittenFrom(start.commonDir, authoredAt, email, pathsHash)
        if (before === undefined) continue
        owner = before.credit.session
        this.drop(start.commonDir, before.key)
      } else {
        const claimed = this.repos[start.commonDir]?.[key]?.session
        if (claimed === sessionId || (claimed !== undefined && !this.isAncestor(claimed, sessionId))) continue
      }
      this.put(start.commonDir, key, { session: owner, pathsHash: pathsHash ?? await changedPathsHash(git, start.dir, id, signal) })
      added++
    }
    if (added === 0) return
    const repo = this.repos[start.commonDir] ?? {}
    for (const key of Object.keys(repo).slice(0, Math.max(0, Object.keys(repo).length - KEEP_PER_REPO))) this.drop(start.commonDir, key)
    this.options.changed(start.commonDir)
    this.store.schedule(() => ({ version: FILE_VERSION, repos: this.repos }))
  }

  /**
   * The record a commit rewritten during a call comes from: the one with the same changed paths,
   * else the last one this author wrote at that time.
   */
  private rewrittenFrom(commonDir: string, authorSeconds: number, email: string, pathsHash: string): { key: string; credit: Credit } | undefined {
    const keys = this.byAuthor.get(commonDir)?.get(fingerprint(authorSeconds, email, ''))
    let fallback: { key: string; credit: Credit } | undefined
    for (const key of keys ?? []) {
      const credit = this.repos[commonDir]?.[key]
      if (credit === undefined) continue
      if (pathsHash !== '' && credit.pathsHash === pathsHash) return { key, credit }
      fallback = { key, credit }
    }
    return fallback
  }

  /** The repository and HEAD of a directory; null outside a repository. Never throws. */
  private async head(dir: string): Promise<{ commonDir: string; head: string } | null> {
    try {
      const git = await this.options.git()
      if (git === null || this.options.lifetime.aborted) return null
      const signal = this.options.lifetime
      let known = this.located.get(dir)
      if (known === undefined || Date.now() - known.at > LOCATE_TTL_MS) {
        if (this.located.size > 200) this.located.clear()
        known = { commonDir: (await locateRepo(git, dir, signal))?.commonDir ?? null, at: Date.now() }
        this.located.set(dir, known)
      }
      if (known.commonDir === null) return null
      const head = await git.run(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: dir, signal })
      return { commonDir: known.commonDir, head: head.exitCode === 0 ? head.stdout.trim() : '' }
    } catch {
      return null
    }
  }

  private isAncestor(candidate: string, sessionId: string): boolean {
    let id = this.parents.get(sessionId)
    for (let depth = 0; id !== undefined && depth < 16; depth++) {
      if (id === candidate) return true
      id = this.parents.get(id)
    }
    return false
  }

  /** Write the record now if it changed; otherwise it is written shortly after each change. */
  save(): Promise<void> {
    return this.store.save()
  }
}

/** Everything up to the subject of a fingerprint: the author time and email. */
function authorPrefix(key: string): string {
  const second = key.indexOf('\x1f', key.indexOf('\x1f') + 1)
  return second === -1 ? key : key.slice(0, second + 1)
}

function readCredit(value: unknown): Credit | null {
  if (typeof value === 'string') return { session: value, pathsHash: '' }
  if (typeof value !== 'object' || value === null) return null
  const { session, pathsHash } = value as Partial<Credit>
  return typeof session === 'string' ? { session, pathsHash: typeof pathsHash === 'string' ? pathsHash : '' } : null
}

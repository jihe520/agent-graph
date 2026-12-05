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
 * or an amend that keeps the message carry over, so the record follows a commit when history is
 * rewritten. Kept per repository, newest entries only, in a JSON file under the dsh home.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CommitInfo } from '../shared/protocol.ts'
import type { SessionEvent } from './dsh.ts'
import type { GitRunner } from './git.ts'
import { locateRepo } from './repo.ts'

const FILE_VERSION = 1
const KEEP_PER_REPO = 5_000
/** Commits a single tool call can be credited with. */
const MAX_PER_CALL = 50
/** Commit dates have whole seconds, and hooks take time. */
const SLACK_MS = 3_000
/** Sessions call tools often; the repository a directory is in rarely changes. */
const LOCATE_TTL_MS = 60_000
const SAVE_DELAY_MS = 1_000
/** Calls whose result never came (a session that went away) are dropped past this many. */
const MAX_OPEN_CALLS = 500

/** What identifies a commit across history rewrites. */
export function fingerprint(authorSeconds: number, email: string, subject: string): string {
  return `${String(authorSeconds)}\x1f${email}\x1f${subject}`
}

export function commitFingerprint(commit: CommitInfo): string {
  return fingerprint(Math.round(commit.time / 1000), commit.email, commit.subject)
}

/** The dsh home, resolved like dsh does: `$DSH_HOME`, else `~/.dsh`. */
export function dshHome(): string {
  const configured = process.env.DSH_HOME?.trim() ?? ''
  if (configured === '') return join(homedir(), '.dsh')
  return configured === '~' || configured.startsWith('~/') ? join(homedir(), configured.slice(1)) : configured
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
  /** commonDir → commit fingerprint → session id, oldest first. */
  private repos: Record<string, Record<string, string>> = {}
  private readonly calls = new Map<string, Promise<CallStart | null>>()
  private readonly parents = new Map<string, string>()
  private readonly located = new Map<string, { commonDir: string | null; at: number }>()
  private queue: Promise<void> = Promise.resolve()
  private saving: ReturnType<typeof setTimeout> | null = null
  private unsaved = false
  private readonly options: AttributionOptions

  constructor(options: AttributionOptions) {
    this.options = options
    options.lifetime.addEventListener('abort', () => { void this.save() }, { once: true })
  }

  /** Read the record kept by earlier runs. */
  async load(): Promise<void> {
    if (this.options.file === null) return
    let raw: { version?: unknown; repos?: unknown } | null
    try {
      raw = JSON.parse(await readFile(this.options.file, 'utf8')) as typeof raw
    } catch {
      return
    }
    if (raw?.version !== FILE_VERSION || typeof raw.repos !== 'object' || raw.repos === null) return
    for (const [commonDir, entries] of Object.entries(raw.repos)) {
      if (typeof entries !== 'object' || entries === null) continue
      const kept = Object.entries(entries as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      // What was recorded since this run started is newer.
      this.repos[commonDir] = { ...Object.fromEntries(kept), ...this.repos[commonDir] }
      this.options.changed(commonDir)
    }
  }

  /** Resolves once every call that has finished is settled. */
  idle(): Promise<void> {
    return this.queue
  }

  /** The session that made a commit, if one is known to have. */
  sessionOf(commonDir: string, commit: CommitInfo): string | undefined {
    return this.repos[commonDir]?.[commitFingerprint(commit)]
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
    const log = await git.run(['log', '--format=%ct%x1f%at%x1f%ae%x1f%s', `--max-count=${String(MAX_PER_CALL)}`, range, '--'], { cwd: start.dir, signal })
    if (log.exitCode !== 0) return
    const from = (start.at - SLACK_MS) / 1000
    const to = (endAt + SLACK_MS) / 1000
    const repo = this.repos[start.commonDir] ?? {}
    let added = 0
    const within = (seconds: number): boolean => seconds >= from && seconds <= to
    for (const line of log.stdout.split('\n')) {
      const [committed, authored, email, ...subject] = line.split('\x1f')
      const authoredAt = Number(authored)
      if (email === undefined || !within(Number(committed))) continue
      const key = fingerprint(authoredAt, email, subject.join('\x1f'))
      let owner: string | undefined = sessionId
      if (!within(authoredAt)) {
        // Rewritten during the call (a rebase, a cherry-pick, an amend), so it keeps an older author
        // date: it stays with whoever wrote it. Only a new message needs recording: an amend's.
        const prefix = fingerprint(authoredAt, email, '')
        owner = repo[key] === undefined ? Object.entries(repo).findLast(([known]) => known.startsWith(prefix))?.[1] : undefined
        if (owner === undefined) continue
      } else {
        const claimed = repo[key]
        if (claimed === sessionId || (claimed !== undefined && !this.isAncestor(claimed, sessionId))) continue
      }
      delete repo[key]
      repo[key] = owner
      added++
    }
    if (added === 0) return
    const keys = Object.keys(repo)
    for (const key of keys.slice(0, Math.max(0, keys.length - KEEP_PER_REPO))) delete repo[key]
    this.repos[start.commonDir] = repo
    this.options.changed(start.commonDir)
    this.unsaved = true
    this.saving ??= setTimeout(() => { void this.save() }, SAVE_DELAY_MS)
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
  async save(): Promise<void> {
    if (this.saving !== null) clearTimeout(this.saving)
    this.saving = null
    const { file } = this.options
    if (file === null || !this.unsaved) return
    this.unsaved = false
    try {
      await mkdir(dirname(file), { recursive: true })
      const temp = `${file}.${String(process.pid)}.tmp`
      await writeFile(temp, JSON.stringify({ version: FILE_VERSION, repos: this.repos }), { mode: 0o600 })
      await rename(temp, file)
    } catch (error) {
      // Without the record, these commits fall back to their author on the next start.
      this.options.warn('agent-graph: cannot save', file, error)
    }
  }
}

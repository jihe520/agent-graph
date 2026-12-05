/**
 * The project registry: dsh workspaces grouped by the git repository they belong to, each
 * repository's graph cached and kept fresh while a page is watching.
 *
 * Freshness comes from three sources, all only while some page has asked within ACTIVE_MS:
 *   - a recursive watch on the repository's common git directory (refs, HEAD, worktrees, index),
 *   - agent activity reported by the plugin (tool results and finished turns in a project),
 *   - a slow re-read, for edits made outside dsh (an editor changing files in a worktree).
 */
import { watch as watchFiles, type FSWatcher } from 'node:fs'
import { access } from 'node:fs/promises'
import { basename } from 'node:path'
import { gitActions } from '../shared/actions.ts'
import { isInside, WATCH_TIMEOUT_MS, type ActRequest, type ActResponse, type CommitInfo, type ProjectGraph, type ProjectProblem, type RanStep, type ResolvedCommit, type ResolveResponse, type WatchResponse } from '../shared/protocol.ts'
import { pickSuccessor } from '../shared/rewrite.ts'
import { changedPathsHash } from './changed-paths.ts'
import type { Workspace } from './dsh.ts'
import type { GitRunner } from './git.ts'
import type { Operations } from './operations.ts'
import { locateRepo, readRepo, type RepoLocation } from './repo.ts'
import type { WorktreeMemory } from './worktrees.ts'

const ACTIVE_MS = 90_000
const STALE_MS = 10_000
const TICK_MS = 2_500
const SETTLE_MS = 350
const HISTORY_STEP = 300
const HISTORY_MAX = 3_000
/** Commits searched for the copy of a rewritten one (shared/rewrite.ts). */
const REWRITE_SCAN = 20_000
/** Hooks and remotes can be slow; a write command gets longer than a read. */
const WRITE_TIMEOUT_MS = 120_000

interface Entry {
  key: string
  workspaces: Workspace[]
  location: RepoLocation | null
  problem: ProjectProblem | null
  graph: ProjectGraph | null
  /** The graph's JSON without its rev, to tell real changes from re-reads. */
  body: string
  rev: number
  dirty: boolean
  readAt: number
  reading: Promise<void> | null
  historyLimit: number
  watcher: FSWatcher | null
  settle: ReturnType<typeof setTimeout> | null
}

export interface ProjectsOptions {
  git: () => Promise<GitRunner | null>
  workspaces: () => readonly Workspace[]
  warn: (...args: unknown[]) => void
  lifetime: AbortSignal
  /** The session that made a commit, when one is known to have (host/attribution.ts). */
  credit?: (commonDir: string, commit: CommitInfo, pathsHash: (id: string) => Promise<string>) => Promise<string | undefined> | string | undefined
  /** Where the quick actions run here are remembered (host/operations.ts). */
  operations?: Operations
  /** The worktrees each repository has had (host/worktrees.ts). */
  worktrees?: WorktreeMemory
}

export class Projects {
  private readonly entries = new Map<string, Entry>()
  private readonly waiters = new Set<() => void>()
  private revs = 0
  private activeAt = 0
  private ticker: ReturnType<typeof setInterval> | null = null
  private readonly git: () => Promise<GitRunner | null>
  private readonly workspaces: () => readonly Workspace[]
  private readonly warn: (...args: unknown[]) => void
  private readonly lifetime: AbortSignal
  private readonly credit: (commonDir: string, commit: CommitInfo, pathsHash: (id: string) => Promise<string>) => Promise<string | undefined> | string | undefined
  private readonly operations: Operations | undefined
  private readonly worktrees: WorktreeMemory | undefined

  constructor(options: ProjectsOptions) {
    this.git = options.git
    this.workspaces = options.workspaces
    this.warn = options.warn
    this.lifetime = options.lifetime
    this.credit = options.credit ?? (() => undefined)
    this.operations = options.operations
    this.worktrees = options.worktrees
    this.lifetime.addEventListener('abort', () => this.dispose(), { once: true })
  }

  /** Every project, re-reading the ones that are stale. */
  async snapshot(signal: AbortSignal): Promise<ProjectGraph[]> {
    this.touch()
    await this.sync(signal)
    await Promise.all([...this.entries.values()].map(entry => entry.graph === null || entry.dirty ? this.read(entry) : undefined))
    return this.graphs()
  }

  /**
   * Answer as soon as some project differs from the caller's revisions, or with nothing after WATCH_TIMEOUT_MS.
   * @param revs - the caller's revision of each project it has.
   */
  async watch(revs: Readonly<Record<string, number>>, signal: AbortSignal): Promise<WatchResponse> {
    this.touch()
    await this.sync(signal)
    for (const entry of this.entries.values()) if (entry.graph === null || entry.dirty) void this.read(entry)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(WATCH_TIMEOUT_MS)])
    for (;;) {
      const graphs = this.graphs()
      const keys = graphs.map(graph => graph.key)
      const changed = graphs.filter(graph => revs[graph.key] !== graph.rev)
      const removed = Object.keys(revs).some(key => !this.entries.has(key))
      if (changed.length > 0 || removed || deadline.aborted) return { changed, keys }
      await this.changed(deadline)
      this.touch()
    }
  }

  /** Load older history for one project. */
  async more(key: string, signal: AbortSignal): Promise<ProjectGraph | null> {
    const entry = this.entries.get(key)
    if (entry === undefined) return null
    entry.historyLimit = Math.min(HISTORY_MAX, entry.historyLimit + HISTORY_STEP)
    entry.dirty = true
    await this.read(entry)
    signal.throwIfAborted()
    return entry.graph
  }

  /**
   * Run one git quick action. The menu that asked may be stale, so the action is checked again
   * against a fresh read of the repository first (DESIGN.md: re-check on click, refuse if changed).
   * A merge or rebase that fails half way is aborted, leaving the repository as it was.
   */
  async act(request: ActRequest, signal: AbortSignal): Promise<ActResponse> {
    const entry = this.entries.get(request.key)
    const git = await this.git()
    if (entry === undefined || entry.location === null) return { status: 'refused', reason: { key: 'reason.gone' } }
    if (git === null) return { status: 'refused', reason: { key: 'reason.git-unavailable' } }
    const repo = await readRepo(git, entry.location.toplevel, entry.historyLimit, signal)
    const action = gitActions({ repo, branch: request.branch, facts: request.facts, ...(request.message === undefined ? {} : { message: request.message }) })
      .find(candidate => candidate.kind === request.action)
    if (action === undefined) return { status: 'refused', reason: { key: 'reason.gone' } }
    if (!action.available) return { status: 'refused', reason: action.reason ?? { key: 'reason.gone' } }
    const steps: RanStep[] = []
    try {
      for (const step of action.steps) {
        const result = await git.run(step.args, { cwd: step.cwd, signal, timeoutMs: WRITE_TIMEOUT_MS })
        const output = tail(`${result.stdout}\n${result.stderr}`)
        steps.push({ cwd: step.cwd, args: step.args, exitCode: result.exitCode, output })
        if (result.exitCode !== 0) {
          if (request.action === 'merge' || request.action === 'rebase') {
            await git.run([request.action, '--abort'], { cwd: step.cwd, signal: this.lifetime }).catch(() => undefined)
          }
          return { status: 'failed', steps, error: tail(result.stderr || result.stdout) || `exit ${String(result.exitCode)}` }
        }
      }
      this.operations?.record(entry.key, {
        at: Date.now(),
        action: request.action,
        branch: request.branch,
        worktree: repo.worktrees.find(wt => wt.branch === request.branch)?.path ?? null,
        trunk: repo.trunk,
        detail: request.action === 'commit' ? action.steps.at(-1)?.args.at(-1) ?? null
          : request.action === 'push' ? action.steps[0]?.args.at(-2) ?? null : null,
        sessions: request.sessions ?? [],
      })
      return { status: 'done', steps }
    } finally {
      this.soon(entry)
    }
  }

  /**
   * Find a commit object by (a prefix of) its id in any project's repository, and the commit it
   * became when history was rewritten.
   * @param sha - hexadecimal, already validated: it reaches git as a revision.
   */
  async resolve(sha: string, signal: AbortSignal): Promise<ResolveResponse> {
    const git = await this.git()
    if (git === null) return { commit: null, successor: null }
    for (const entry of this.entries.values()) {
      if (entry.location === null) continue
      const cwd = entry.location.toplevel
      const found = await git.run(['log', '-1', '--no-walk', '--format=%H%x1f%at%x1f%ae%x1f%s', `${sha}^{commit}`, '--'], { cwd, signal })
      const [id = '', authored = '0', email = '', ...subject] = found.exitCode === 0 ? found.stdout.trim().split('\x1f') : []
      if (id === '') continue
      const commit: ResolvedCommit = { key: entry.key, id, time: Number(authored) * 1000, email, subject: subject.join('\x1f') }
      return { commit, successor: await this.successorOf(git, cwd, commit, signal) }
    }
    return { commit: null, successor: null }
  }

  /**
   * The copy of a rewritten commit that still exists (shared/rewrite.ts).
   * @returns null when a ref still reaches the commit (it is found by its id), or when nothing is a copy of it.
   */
  private async successorOf(git: GitRunner, cwd: string, origin: ResolvedCommit, signal: AbortSignal): Promise<ResolvedCommit | null> {
    const reached = await git.run(['for-each-ref', '--contains', origin.id, '--count=1', 'refs/heads', 'refs/remotes', 'refs/tags'], { cwd, signal })
    if (reached.exitCode !== 0 || reached.stdout.trim() !== '') return null
    const log = await git.run(['log', '--all', `--max-count=${String(REWRITE_SCAN)}`, '--format=%H%x1f%ct%x1f%at%x1f%ae%x1f%s', '--'], { cwd, signal, maxBytes: 32 * 1024 * 1024 })
    if (log.exitCode !== 0) return null
    // The author time and email survive a rewrite; only a handful of commits have both, so reading
    // what each changed costs next to nothing.
    const sameAuthor = log.stdout.split('\n').flatMap((line) => {
      const [id = '', committed = '0', authored = '0', email = '', ...subject] = line.split('\x1f')
      if (id === '' || email !== origin.email || Number(authored) * 1000 !== origin.time) return []
      return [{ id, committed: Number(committed) * 1000, time: origin.time, email, subject: subject.join('\x1f'), pathsHash: '' }]
    })
    if (sameAuthor.length === 0) return null
    const pathsHash = (id: string): Promise<string> => changedPathsHash(git, cwd, id, signal)
    const candidates = await Promise.all(sameAuthor.map(async candidate => ({ ...candidate, pathsHash: await pathsHash(candidate.id) })))
    const picked = pickSuccessor({ ...origin, pathsHash: await pathsHash(origin.id), committed: 0 }, candidates)
    return picked === null ? null : { key: origin.key, id: picked.id, time: picked.time, email: picked.email, subject: picked.subject }
  }

  /** Agent activity happened in these directories: re-read the projects they belong to, soon. */
  activity(dirs: readonly string[]): void {
    if (Date.now() - this.activeAt > ACTIVE_MS) return
    for (const entry of this.entries.values()) {
      const roots = [...entry.workspaces.map(ws => ws.path), ...(entry.graph?.repo?.worktrees.map(wt => wt.path) ?? [])]
      if (dirs.some(dir => roots.some(root => isInside(dir, root)))) this.soon(entry)
    }
  }

  /** Something the graph shows of a project changed outside git (credits, operations): re-read it, now if a page is watching. */
  changedOutside(key: string): void {
    const entry = this.entries.get(key)
    if (entry === undefined) return
    if (Date.now() - this.activeAt > ACTIVE_MS) entry.dirty = true
    else this.soon(entry)
  }

  private graphs(): ProjectGraph[] {
    return [...this.entries.values()].flatMap(entry => entry.graph === null ? [] : [entry.graph])
  }

  private touch(): void {
    this.activeAt = Date.now()
    this.ticker ??= setInterval(() => this.tick(), TICK_MS)
    for (const entry of this.entries.values()) this.startWatcher(entry)
  }

  /** Background refresh while active; once idle, stop watching until the next request. */
  private tick(): void {
    if (Date.now() - this.activeAt > ACTIVE_MS) {
      if (this.ticker !== null) clearInterval(this.ticker)
      this.ticker = null
      for (const entry of this.entries.values()) this.stopWatcher(entry)
      return
    }
    for (const entry of this.entries.values()) {
      if (entry.dirty || Date.now() - entry.readAt > STALE_MS) void this.read(entry)
    }
  }

  private changed(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        this.waiters.delete(done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      this.waiters.add(done)
      signal.addEventListener('abort', done, { once: true })
    })
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter()
  }

  /** Group the current workspaces by repository and reconcile the entries with them. */
  private async sync(signal: AbortSignal): Promise<void> {
    const git = await this.git()
    const groups = new Map<string, { workspaces: Workspace[]; location: RepoLocation | null; problem: ProjectProblem | null }>()
    await Promise.all(this.workspaces().map(async (workspace) => {
      let location: RepoLocation | null = null
      let problem: ProjectProblem | null = null
      if (!await exists(workspace.path)) problem = { kind: 'missing-dir' }
      else if (git === null) problem = { kind: 'git-unavailable' }
      else {
        location = await locateRepo(git, workspace.path, signal).catch(() => null)
        if (location === null) problem = { kind: 'not-git' }
      }
      const key = location === null ? `ws:${workspace.id}` : location.commonDir
      const group = groups.get(key) ?? { workspaces: [], location, problem }
      group.workspaces.push(workspace)
      groups.set(key, group)
    }))
    for (const [key, entry] of this.entries) {
      if (groups.has(key)) continue
      this.stopWatcher(entry)
      this.entries.delete(key)
    }
    for (const [key, group] of groups) {
      const entry = this.entries.get(key)
      if (entry === undefined) {
        const created: Entry = {
          key, ...group, graph: null, body: '', rev: 0, dirty: true, readAt: 0, reading: null,
          historyLimit: HISTORY_STEP, watcher: null, settle: null,
        }
        this.entries.set(key, created)
        this.startWatcher(created)
        continue
      }
      const ids = (list: readonly Workspace[]): string => list.map(ws => ws.id).sort().join()
      if (ids(entry.workspaces) !== ids(group.workspaces) || entry.problem?.kind !== group.problem?.kind) entry.dirty = true
      Object.assign(entry, group)
    }
  }

  /** Re-read one project; concurrent calls share the read in flight. */
  private read(entry: Entry): Promise<void> {
    entry.reading ??= this.readNow(entry).finally(() => { entry.reading = null })
    return entry.reading
  }

  private async readNow(entry: Entry): Promise<void> {
    entry.dirty = false
    const workspace = entry.workspaces[0]
    let graph: Omit<ProjectGraph, 'rev'>
    const base = { key: entry.key, workspaceIds: entry.workspaces.map(ws => ws.id), operations: this.operations?.of(entry.key) ?? [] }
    if (entry.location === null || workspace === undefined) {
      graph = { ...base, title: workspace?.title ?? entry.key, path: workspace?.path ?? '', repo: null, problem: entry.problem }
    } else {
      const git = await this.git()
      try {
        if (git === null) throw new Error('git is unavailable')
        const cwd = entry.location.toplevel
        const read = await readRepo(git, cwd, entry.historyLimit, this.lifetime)
        const pathsHash = (id: string): Promise<string> => changedPathsHash(git, cwd, id, this.lifetime)
        const commits: CommitInfo[] = []
        for (const commit of read.commits) {
          const session = await this.credit(entry.key, commit, pathsHash)
          commits.push(session === undefined ? commit : { ...commit, session })
        }
        const removedWorktrees = await this.worktrees?.observe(entry.key, read.worktrees.map(wt => wt.path)) ?? []
        const repo = { ...read, commits, removedWorktrees }
        const main = repo.worktrees.find(wt => wt.primary)?.path ?? entry.location.toplevel
        graph = { ...base, title: basename(main), path: main, repo, problem: null }
      } catch (error) {
        if (this.lifetime.aborted) return
        this.warn('agent-graph: reading', entry.location.toplevel, 'failed:', error)
        graph = {
          ...base, title: workspace.title, path: workspace.path, repo: entry.graph?.repo ?? null,
          problem: { kind: 'error', message: error instanceof Error ? error.message : String(error) },
        }
      }
    }
    entry.readAt = Date.now()
    const body = JSON.stringify(graph)
    if (body === entry.body && entry.graph !== null) return
    entry.body = body
    entry.rev = ++this.revs
    entry.graph = { ...graph, rev: entry.rev }
    this.notify()
  }

  /** Re-read after things settle: git writes several files per operation. */
  private soon(entry: Entry): void {
    entry.dirty = true
    if (entry.settle !== null) clearTimeout(entry.settle)
    entry.settle = setTimeout(() => {
      entry.settle = null
      void this.read(entry)
    }, SETTLE_MS)
  }

  private startWatcher(entry: Entry): void {
    if (entry.watcher !== null || entry.location === null) return
    try {
      entry.watcher = watchFiles(entry.location.commonDir, { recursive: true, persistent: false }, (_event, file) => {
        const name = typeof file === 'string' ? file : ''
        // Object and reflog writes always come with a ref or index change; the lock files come and go.
        if (/^(objects|logs)\//.test(name) || name.endsWith('.lock')) return
        this.soon(entry)
      })
      entry.watcher.on('error', () => this.stopWatcher(entry))
    } catch (error) {
      // Without a watch, the periodic re-read still notices changes, only later.
      this.warn('agent-graph: cannot watch', entry.location.commonDir, error)
      entry.watcher = null
    }
  }

  private stopWatcher(entry: Entry): void {
    entry.watcher?.close()
    entry.watcher = null
    if (entry.settle !== null) clearTimeout(entry.settle)
    entry.settle = null
  }

  private dispose(): void {
    if (this.ticker !== null) clearInterval(this.ticker)
    this.ticker = null
    for (const entry of this.entries.values()) this.stopWatcher(entry)
    this.entries.clear()
    this.notify()
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** The last few lines of command output. */
function tail(text: string, lines = 6): string {
  return text.trim().split('\n').slice(-lines).join('\n')
}

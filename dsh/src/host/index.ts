/**
 * Host half of dsh-agent-graph.
 *   - Reads the git repository behind every workspace and serves it to the owner's browser:
 *       POST /api/agent-graph/snapshot              every project
 *       POST /api/agent-graph/watch { revs }        long poll: answers as soon as a project changes, or after 25 s
 *       POST /api/agent-graph/more { key }          load older history for one project
 *       POST /api/agent-graph/act { key, action, … } run a git quick action the owner clicked (re-checked first)
 *       POST /api/agent-graph/resolve { sha }       find a commit object by id, even one no branch reaches any more, and the commit it became
 *   - Registers the `agentGraphActivity` session projection (current step of every session).
 *   - Notes which session made which commit (host/attribution.ts), so agents' commits are told from yours.
 *   - Remembers the worktrees each repository has had (host/worktrees.ts), so a removal by hand ends its sessions.
 * Only `act` writes to a repository, and only the command the owner chose in the graph's menu,
 * through dsh's subprocess service like every other git command here.
 */
import { join } from 'node:path'
import { API_ROOT, type ActRequest } from '../shared/protocol.ts'
import { activityProjection } from './activity.ts'
import { Attribution } from './attribution.ts'
import type { HostContext, HostSession } from './dsh.ts'
import { GitRunner, resolveGit } from './git.ts'
import { dshHome } from './json-file.ts'
import { Operations } from './operations.ts'
import { Projects } from './projects.ts'
import { WorktreeMemory } from './worktrees.ts'

export const name = 'agent-graph'
export const inject = ['connection', 'subprocess', 'workspaceRegistry', 'sessionProjections']

export function apply(ctx: HostContext): void {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'agent-graph: lifetime')

  let runner: Promise<GitRunner | null> | undefined
  const git = (): Promise<GitRunner | null> => {
    runner ??= resolveGit(ctx.subprocess, lifetime.signal).then((executable) => {
      if (executable === null) ctx.logger.warn('agent-graph: git is unavailable; projects show without their graph')
      return executable === null ? null : new GitRunner(ctx.subprocess, executable)
    })
    return runner
  }
  const warn = (...args: unknown[]): void => ctx.logger.warn(...args)
  const home = join(dshHome(), 'agent-graph')
  const attribution = new Attribution({
    git,
    file: join(home, 'attribution.json'),
    changed: commonDir => projects.changedOutside(commonDir),
    warn,
    lifetime: lifetime.signal,
  })
  const operations = new Operations(join(home, 'operations.json'), warn, lifetime.signal)
  const worktrees = new WorktreeMemory(join(home, 'worktrees.json'), warn, lifetime.signal)
  const projects = new Projects({
    git,
    workspaces: () => ctx.workspaceRegistry.list(),
    warn,
    lifetime: lifetime.signal,
    credit: (commonDir, commit, pathsHash) => attribution.credit(commonDir, commit, pathsHash),
    operations,
    worktrees,
  })
  void attribution.load()
  void operations.load().then(keys => { for (const key of keys) projects.changedOutside(key) })
  void worktrees.load().then(keys => { for (const key of keys) projects.changedOutside(key) })

  Promise.resolve(ctx.sessionProjections.register(activityProjection)).catch((error: unknown) => {
    ctx.logger.warn('agent-graph: activity projection unavailable:', error)
  })

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'tool/call' && event.type !== 'tool/result' && event.type !== 'turn/end') return
    const dirs = sessionDirs(ctx, session)
    if (event.type !== 'tool/call') projects.activity(dirs)
    const dir = dirs.at(-1)
    if (dir !== undefined) attribution.observe({ id: session.id, parent: session.header.parentSession, dir }, event)
  })

  route(ctx, 'snapshot', async (_body, signal) => ({ projects: await projects.snapshot(signal) }))
  route(ctx, 'watch', (body, signal) => projects.watch(readRevs(body), signal))
  route(ctx, 'act', (body, signal) => projects.act(readAct(body), signal))
  route(ctx, 'resolve', async (body, signal) => {
    const sha = (body as { sha?: unknown } | null)?.sha
    if (typeof sha !== 'string' || !/^[0-9a-f]{4,40}$/i.test(sha)) throw new BadRequest('resolve needs a commit id')
    return projects.resolve(sha.toLowerCase(), signal)
  })
  route(ctx, 'more', async (body, signal) => {
    const key = (body as { key?: unknown } | null)?.key
    if (typeof key !== 'string') throw new BadRequest('more needs a project key')
    return { project: await projects.more(key, signal) }
  })
}

class BadRequest extends Error {}

/** One JSON endpoint. The request is aborted when the browser goes away, which ends a pending watch. */
function route(ctx: HostContext, endpoint: string, run: (body: unknown, signal: AbortSignal) => Promise<unknown>): void {
  ctx.connection.fetch.register({
    path: `${API_ROOT}/${endpoint}`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body: unknown
      try {
        body = await request.json()
      } catch {
        return json(400, { message: 'The request body must be JSON.' })
      }
      try {
        return json(200, await run(body, request.signal))
      } catch (error) {
        if (request.signal.aborted) return json(503, { message: 'The request was cancelled.' })
        const message = error instanceof Error ? error.message : String(error)
        return json(error instanceof BadRequest ? 400 : 500, { message })
      }
    },
  })
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
}

/** Where a session works: the directory it was started in, then the one it is in now (a worktree it entered). */
function sessionDirs(ctx: HostContext, session: HostSession): string[] {
  const dirs = session.header.cwd === undefined ? [] : [session.header.cwd]
  const workingDirectory = ctx.get('workingDirectory') as { get(session: HostSession): string | undefined } | undefined
  try {
    const current = workingDirectory?.get(session)
    if (current !== undefined && current !== dirs[0]) dirs.push(current)
  } catch {
    // A session that has no working directory yet works where it started.
  }
  return dirs
}

const ACTIONS = new Set(['commit', 'push', 'merge', 'rebase', 'remove-worktree', 'delete-branch'])

function readAct(body: unknown): ActRequest {
  const value = (body ?? {}) as Record<string, unknown>
  const facts = (value.facts ?? {}) as Record<string, unknown>
  if (typeof value.key !== 'string' || typeof value.branch !== 'string' || typeof value.action !== 'string' || !ACTIONS.has(value.action)) {
    throw new BadRequest('act needs a project key, a branch and a known action')
  }
  if (value.message !== undefined && typeof value.message !== 'string') throw new BadRequest('message must be a string')
  const sessions = Array.isArray(value.sessions) ? value.sessions.filter((id): id is string => typeof id === 'string').slice(0, 64) : []
  return {
    key: value.key,
    branch: value.branch,
    action: value.action as ActRequest['action'],
    ...(typeof value.message === 'string' ? { message: value.message } : {}),
    facts: {
      writing: typeof facts.writing === 'number' ? facts.writing : 0,
      trunkWriting: typeof facts.trunkWriting === 'number' ? facts.trunkWriting : 0,
    },
    sessions,
  }
}

function readRevs(body: unknown): Record<string, number> {
  const revs = (body as { revs?: unknown } | null)?.revs
  if (typeof revs !== 'object' || revs === null) return {}
  return Object.fromEntries(Object.entries(revs).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
}

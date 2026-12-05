/** Read one git repository into the RepoGraph the browser draws. Read-only git commands only. */
import { basename } from 'node:path'
import type { BranchInfo, ChangeStat, CommitInfo, RepoGraph, TagInfo, WorktreeInfo } from '../shared/protocol.ts'
import { assignLanes, type LaneHead } from '../shared/lanes.ts'
import type { GitRunner } from './git.ts'

export interface RepoLocation {
  /** Top level of the worktree the directory is in. */
  toplevel: string
  /** The repository's common git directory, shared by all its worktrees: the project identity. */
  commonDir: string
}

/**
 * Find the repository a directory belongs to.
 * @returns null when the directory is not inside a (non-bare) git work tree.
 */
export async function locateRepo(git: GitRunner, dir: string, signal: AbortSignal): Promise<RepoLocation | null> {
  const result = await git.run(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { cwd: dir, signal })
  if (result.exitCode !== 0) return null
  const [toplevel, commonDir] = result.stdout.split('\n')
  if (!toplevel || !commonDir) return null
  return { toplevel, commonDir: commonDir.replace(/\/$/, '') }
}

interface RefRow {
  name: string
  tip: string
  time: number
  upstream: string | null
  track: string
}

/**
 * Read the whole graph of a repository.
 * @param cwd - any work tree of the repository.
 * @param historyLimit - newest commits to load.
 */
export async function readRepo(git: GitRunner, cwd: string, historyLimit: number, signal: AbortSignal): Promise<RepoGraph> {
  const opts = { cwd, signal }
  const [worktreeOut, refOut, tagOut, userName, userEmail, remoteOut] = await Promise.all([
    git.ok(['worktree', 'list', '--porcelain', '-z'], opts),
    git.ok(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(symref)',
      'refs/heads', 'refs/remotes/origin/HEAD'], opts),
    git.ok(['for-each-ref', '--format=%(refname:short)%00%(objectname)%00%(*objectname)', 'refs/tags'], opts),
    git.run(['config', '--get', 'user.name'], opts),
    git.run(['config', '--get', 'user.email'], opts),
    git.run(['remote'], opts),
  ])

  const worktrees = parseWorktrees(worktreeOut)
  const refs: RefRow[] = []
  let originHead: string | null = null
  for (const line of refOut.split('\n')) {
    if (line === '') continue
    const [ref = '', tip = '', time = '0', upstream = '', track = '', symref = ''] = line.split('\0')
    if (ref === 'refs/remotes/origin/HEAD') {
      originHead = symref.replace(/^refs\/remotes\/origin\//, '') || null
      continue
    }
    if (!ref.startsWith('refs/heads/')) continue
    refs.push({ name: ref.slice('refs/heads/'.length), tip, time: Number(time) * 1000, upstream: upstream || null, track })
  }
  const names = new Set(refs.map(ref => ref.name))
  const primary = worktrees.find(wt => wt.primary)
  const trunk = [originHead, 'main', 'master', primary?.branch ?? null, refs[0]?.name ?? null]
    .find((name): name is string => name !== null && names.has(name)) ?? null
  const trunkTip = refs.find(ref => ref.name === trunk)?.tip ?? null

  const divergence = trunk === null ? new Map<string, [number, number]>() : await aheadBehind(git, opts, trunk, refs)

  // Lanes in priority order: the trunk, branches checked out somewhere, other branches by recency,
  // and finally detached worktrees, whose HEAD may carry commits no branch holds.
  const checkedOut = new Set(worktrees.flatMap(wt => wt.branch === null ? [] : [wt.branch]))
  const byRecency = [...refs].sort((a, b) => b.time - a.time)
  const heads: LaneHead[] = []
  const push = (key: string, tip: string | null): void => {
    if (tip !== null && !heads.some(head => head.key === key)) heads.push({ key, tip })
  }
  if (trunk !== null) push(trunk, trunkTip)
  for (const wt of worktrees) if (wt.branch !== null) push(wt.branch, refs.find(ref => ref.name === wt.branch)?.tip ?? null)
  for (const ref of byRecency) if ((divergence.get(ref.name)?.[0] ?? 1) > 0) push(ref.name, ref.tip)
  for (const ref of byRecency) push(ref.name, ref.tip)
  for (const wt of worktrees) if (wt.branch === null && wt.head !== null) push(`~HEAD@${basename(wt.path)}`, wt.head)

  // History: everything the trunk, the unmerged branches, and the worktrees reach.
  const logRefs = [...new Set([
    ...(trunk === null ? [] : [`refs/heads/${trunk}`]),
    ...refs.filter(ref => checkedOut.has(ref.name) || (divergence.get(ref.name)?.[0] ?? 1) > 0).map(ref => `refs/heads/${ref.name}`),
    ...worktrees.flatMap(wt => wt.head === null ? [] : [wt.head]),
  ])]
  const raw = logRefs.length === 0 ? [] : parseLog(await git.ok([
    'log', '--topo-order', '-z', `--max-count=${String(historyLimit + 1)}`,
    '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d)',
    ...logRefs, '--',
  ], { ...opts, maxBytes: 32 * 1024 * 1024 }))
  const more = raw.length > historyLimit
  const loaded = more ? raw.slice(0, historyLimit) : raw
  const lanes = assignLanes(loaded, heads)
  const commits: CommitInfo[] = loaded.map(commit => ({ ...commit, lane: lanes.get(commit.id) ?? (trunk ?? '~') }))
  const inHistory = new Set(commits.map(commit => commit.id))

  const branches: BranchInfo[] = refs.map((ref) => {
    const [ahead, behind] = divergence.get(ref.name) ?? [0, 0]
    const track = parseTrack(ref.track)
    return {
      name: ref.name,
      tip: ref.tip,
      upstream: ref.upstream,
      upstreamAhead: track.ahead,
      upstreamBehind: track.behind,
      upstreamGone: track.gone,
      ahead,
      behind,
      // Merged through a merge commit: nothing of its own left, and its tip came in from the side
      // rather than sitting on the trunk's own line (where a branch that never moved also sits).
      merged: ref.name !== trunk && ahead === 0 && ref.tip !== trunkTip && inHistory.has(ref.tip) && lanes.get(ref.tip) !== trunk,
    }
  })

  const tags: TagInfo[] = []
  for (const line of tagOut.split('\n')) {
    if (line === '') continue
    const [name = '', object = '', peeled = ''] = line.split('\0')
    const target = peeled || object
    if (inHistory.has(target)) tags.push({ name, target })
  }

  await forEachLimited(worktrees, 4, async (wt) => {
    if (!wt.prunable && wt.head !== null) wt.changes = await readChanges(git, wt.path, signal).catch(() => null)
  })

  return {
    trunk,
    worktrees,
    branches,
    tags,
    commits,
    more,
    user: {
      name: userName.exitCode === 0 ? userName.stdout.trim() || null : null,
      email: userEmail.exitCode === 0 ? userEmail.stdout.trim() || null : null,
    },
    remotes: remoteOut.stdout.split('\n').map(r => r.trim()).filter(Boolean).sort((a, b) => Number(b === 'origin') - Number(a === 'origin')),
    // Filled in by the registry, which remembers the worktrees a repository has had (host/worktrees.ts).
    removedWorktrees: [],
  }
}

/** Commits ahead of and behind the trunk, for every branch. */
async function aheadBehind(git: GitRunner, opts: { cwd: string; signal: AbortSignal }, trunk: string, refs: readonly RefRow[]): Promise<Map<string, [number, number]>> {
  const result = new Map<string, [number, number]>()
  // git ≥ 2.41 answers for every branch in one call.
  const fast = await git.run(['for-each-ref', `--format=%(refname:short)%00%(ahead-behind:refs/heads/${trunk})`, 'refs/heads'], opts)
  if (fast.exitCode === 0) {
    for (const line of fast.stdout.split('\n')) {
      const [name = '', counts = ''] = line.split('\0')
      const [ahead, behind] = counts.split(' ').map(Number)
      if (name !== '' && Number.isFinite(ahead) && Number.isFinite(behind)) result.set(name, [ahead ?? 0, behind ?? 0])
    }
    return result
  }
  await forEachLimited(refs, 4, async (ref) => {
    const out = await git.run(['rev-list', '--left-right', '--count', `refs/heads/${trunk}...refs/heads/${ref.name}`], opts)
    const [behind, ahead] = out.stdout.trim().split(/\s+/).map(Number)
    if (out.exitCode === 0) result.set(ref.name, [ahead ?? 0, behind ?? 0])
  })
  return result
}

/** Tracked changes against HEAD, plus untracked files that are not ignored. */
async function readChanges(git: GitRunner, cwd: string, signal: AbortSignal): Promise<ChangeStat> {
  const [stat, untracked] = await Promise.all([
    git.ok(['diff', 'HEAD', '--shortstat'], { cwd, signal }),
    git.run(['ls-files', '--others', '--exclude-standard', '-z'], { cwd, signal, maxBytes: 1024 * 1024 }),
  ])
  const match = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(stat)
  return {
    files: Number(match?.[1] ?? 0),
    added: Number(match?.[2] ?? 0),
    deleted: Number(match?.[3] ?? 0),
    untracked: untracked.exitCode === 0 ? untracked.stdout.split('\0').filter(Boolean).length : 0,
  }
}

/** Parse `git worktree list --porcelain -z`; the first record is the main worktree. Bare entries are dropped. */
export function parseWorktrees(out: string): WorktreeInfo[] {
  const list: WorktreeInfo[] = []
  let current: (WorktreeInfo & { bare?: boolean }) | null = null
  const flush = (): void => {
    if (current !== null && current.bare !== true) {
      const { bare: _bare, ...info } = current
      list.push(info)
    }
    current = null
  }
  let index = 0
  for (const field of out.split('\0')) {
    if (field === '') { flush(); continue }
    const space = field.indexOf(' ')
    const key = space < 0 ? field : field.slice(0, space)
    const value = space < 0 ? '' : field.slice(space + 1)
    if (key === 'worktree') {
      flush()
      current = { path: value, primary: index === 0, branch: null, head: null, locked: false, prunable: false, changes: null }
      index++
      continue
    }
    if (current === null) continue
    if (key === 'HEAD') current.head = /^0+$/.test(value) ? null : value
    else if (key === 'branch') current.branch = value.replace(/^refs\/heads\//, '')
    else if (key === 'bare') current.bare = true
    else if (key === 'locked') current.locked = true
    else if (key === 'prunable') current.prunable = true
  }
  flush()
  return list
}

interface RawCommit {
  id: string
  parents: string[]
  author: string
  email: string
  time: number
  subject: string
  coAuthors: string[]
}

/** Parse the `-z` log format above. */
export function parseLog(out: string): RawCommit[] {
  const commits: RawCommit[] = []
  for (const record of out.split('\0')) {
    const fields = record.replace(/^\n/, '').split('\x1f')
    if (fields.length < 6) continue
    const [id = '', parents = '', author = '', email = '', time = '0', subject = '', trailers = ''] = fields
    commits.push({
      id,
      parents: parents === '' ? [] : parents.split(' '),
      author,
      email,
      time: Number(time) * 1000,
      subject,
      coAuthors: trailers.split('\x1d').map(value => value.trim()).filter(Boolean),
    })
  }
  return commits
}

/** Parse `%(upstream:track,nobracket)`: "ahead 2, behind 1", "gone", or empty. */
export function parseTrack(track: string): { ahead: number; behind: number; gone: boolean } {
  return {
    ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
    gone: track.includes('gone'),
  }
}

async function forEachLimited<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++] as T
      await run(item)
    }
  })
  await Promise.all(workers)
}

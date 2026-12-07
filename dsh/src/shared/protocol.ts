/**
 * Wire contract between the Host half (git reads) and the browser half (rendering).
 * Everything here is plain JSON.
 */

/**
 * Prefix of the Host half's routes: `POST /api/agent-graph/<endpoint>` with a JSON body. They are
 * exact routes on dsh's shared `/api` channel (`ctx.connection.fetch.register`), which only the
 * owner's authenticated browser reaches. (dsh 0.2.2's `ctx.connection.rpc.handle` cannot be used
 * from a third-party plugin: it reads `webServer` through the Connection plugin's own injections.)
 */
export const API_ROOT = '/api/agent-graph'

/** Session projection key of the per-session activity fold (see host/activity.ts). */
export const ACTIVITY_KEY = 'agentGraphActivity'

/** How long a `watch` call may stay open before it answers "nothing changed". */
export const WATCH_TIMEOUT_MS = 25_000

/** One project: a git repository, or a workspace that is not one. */
export interface ProjectGraph {
  /** Stable identity: the repository's common git directory, or `ws:<workspaceId>`. */
  key: string
  /** Bumped whenever anything in this project changes. */
  rev: number
  /** dsh workspaces whose directory lies in this repository. */
  workspaceIds: string[]
  /** Display name: the main worktree's directory name. */
  title: string
  /** Main worktree path, or the workspace path when there is no repository. */
  path: string
  repo: RepoGraph | null
  /** Why `repo` is missing. */
  problem: ProjectProblem | null
  /** Quick actions you ran here recently, newest first. */
  operations: Operation[]
}

export interface ProjectProblem {
  kind: 'not-git' | 'missing-dir' | 'git-unavailable' | 'error'
  message?: string
}

export interface RepoGraph {
  /** The main line every other branch is compared with (main, master, …); null in a repository without branches. */
  trunk: string | null
  worktrees: WorktreeInfo[]
  branches: BranchInfo[]
  tags: TagInfo[]
  /** Newest first, in topological order. */
  commits: CommitInfo[]
  /** Older history exists beyond `commits`. */
  more: boolean
  /** Your git identity in this repository, for telling your commits apart. */
  user: { name: string | null; email: string | null }
  /** Configured remotes, `origin` first when present. */
  remotes: string[]
  /**
   * Worktree paths this repository used to have checked out whose directory is gone (removed from
   * the graph or by hand): the sessions that worked in them have ended.
   */
  removedWorktrees: string[]
}

export interface WorktreeInfo {
  path: string
  /** The repository's own directory, as opposed to a linked worktree. */
  primary: boolean
  /** Checked-out branch; null when HEAD is detached or unborn. */
  branch: string | null
  /** HEAD commit; null for an unborn branch. */
  head: string | null
  locked: boolean
  /** Its directory is gone; `git worktree prune` would remove the entry. */
  prunable: boolean
  /** Uncommitted changes; null when they could not be read. */
  changes: ChangeStat | null
}

export interface ChangeStat {
  /** Tracked files that differ from HEAD. */
  files: number
  added: number
  deleted: number
  /** Untracked files that are not ignored. */
  untracked: number
}

export interface BranchInfo {
  name: string
  tip: string
  /** Upstream branch such as `origin/feat`, when one is configured. */
  upstream: string | null
  /** Commits not yet pushed to the upstream. */
  upstreamAhead: number
  /** Upstream commits not in the branch. */
  upstreamBehind: number
  /** The configured upstream no longer exists. */
  upstreamGone: boolean
  /** Commits the branch has that the trunk does not. */
  ahead: number
  /** Trunk commits the branch does not have. */
  behind: number
  /** Merged into the trunk through a merge commit. */
  merged: boolean
}

export interface TagInfo {
  name: string
  /** The commit the tag points at (peeled for annotated tags). */
  target: string
}

export interface CommitInfo {
  id: string
  parents: string[]
  subject: string
  author: string
  email: string
  /** Author time, ms since the epoch. */
  time: number
  /** `Co-authored-by` trailer values, `Name <email>`. */
  coAuthors: string[]
  /**
   * The lane the commit is drawn on: a branch name, or, for history whose branch no
   * longer exists, a synthetic key starting with `~` (a character git forbids in branch names).
   */
  lane: string
  /** The dsh session that made it, when the Host saw that happen (see host/attribution.ts). */
  session?: string
}

/**
 * A commit object found by its id in one of the repositories, whether or not a branch still
 * reaches it: after a rebase, the commit a conversation mentions is only an object. Its author
 * time, email and subject find the commit it became.
 */
export interface ResolvedCommit {
  /** The project whose repository has it. */
  key: string
  id: string
  /** Author time, ms since the epoch. */
  time: number
  email: string
  subject: string
}

/** What the Host found for a commit id the loaded history does not have. */
export interface ResolveResponse {
  /** The commit object, in the project whose repository has it; null when none has it. */
  commit: ResolvedCommit | null
  /**
   * The commit it became when history was rewritten (rebase, amend, cherry-pick), when no ref
   * reaches the old one any more; null otherwise.
   */
  successor: ResolvedCommit | null
}

export interface SnapshotResponse {
  projects: ProjectGraph[]
}

export interface WatchRequest {
  /** Revision of every project the caller already has, by key. */
  revs: Record<string, number>
}

export interface WatchResponse {
  /** Projects that are new or changed relative to the request's revisions. */
  changed: ProjectGraph[]
  /** Every current project key, so the caller can drop removed ones. */
  keys: string[]
}

/** Per-session activity fold published as the `agentGraphActivity` projection. */
export interface ActivityView {
  /** The open turn, if the agent is in one. */
  turn: { start: number } | null
  /** The latest tool call of the open turn. */
  tool: { name: string; detail: string; at: number } | null
  /** First sentence of the latest reply in the open turn. */
  reply: string | null
  /** How the last finished turn ended, and the first sentence of its final reply (the result summary). */
  end: { at: number; reason: string; summary: string | null } | null
}

/** Is `child` the same path as `parent` or inside it? Both absolute, `/`-separated. */
export function isInside(child: string, parent: string): boolean {
  if (child === parent) return true
  const base = parent.endsWith('/') ? parent : `${parent}/`
  return child.startsWith(base)
}

/** Run one git quick action (see shared/actions.ts). */
export interface ActRequest {
  key: string
  action: 'commit' | 'push' | 'merge' | 'rebase' | 'remove-worktree' | 'delete-branch'
  branch: string
  message?: string
  facts: { writing: number; trunkWriting: number }
  /** Sessions working on the branch: the conversations the action concerns. */
  sessions?: string[]
}

/** A quick action you ran from the graph, remembered for the conversations it concerns (host/operations.ts). */
export interface Operation {
  at: number
  action: ActRequest['action']
  branch: string
  /** The worktree the branch was checked out in, when it was. */
  worktree: string | null
  /** The trunk at the time. */
  trunk: string | null
  /** The commit message, for a commit; the remote, for a push. */
  detail: string | null
  /** Sessions working on the branch at the time. */
  sessions: string[]
}

export interface RanStep {
  cwd: string
  args: string[]
  exitCode: number | null
  /** The last lines git printed. */
  output: string
}

export type ActResponse =
  /** Every step ran and succeeded. */
  | { status: 'done'; steps: RanStep[] }
  /** A step failed; an interrupted merge or rebase was aborted. */
  | { status: 'failed'; steps: RanStep[]; error: string }
  /** Checked again with a fresh read and no longer available: nothing ran. */
  | { status: 'refused'; reason: { key: string; params?: Record<string, string | number> } }


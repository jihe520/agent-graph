/**
 * What the graph did to a session's branch: its worktree merged or removed (its work is over), and
 * the quick actions run on it. Pure; shown by notes.tsx beside the session's conversation.
 */
import { deepestWorktree, goneWorktreePath } from '../shared/path.ts'
import type { Operation, ProjectGraph } from '../shared/protocol.ts'

export type SessionStatus =
  | { kind: 'merged'; branch: string; trunk: string; at: number }
  /** `branch` is null when the removal left no record of the branch (it was not done from the graph). */
  | { kind: 'removed'; worktree: string; branch: string | null; at: number }

export interface SessionNotes {
  /** Its worktree was merged or removed: its work is over. `at` is 0 when the graph did not do it. */
  status: SessionStatus | null
  /** Quick actions run on its branch, newest first, other than the one in `status`. */
  operations: Operation[]
}

interface Ended {
  status: SessionStatus
  /** The operation that ended it, when the graph did. */
  cause: Operation | undefined
}

/**
 * The notes of one session.
 * @param dir - where the session works now.
 */
export function notesFor(sessionId: string, dir: string | null, projects: readonly ProjectGraph[]): SessionNotes {
  const mine = projects
    .flatMap(project => project.operations)
    .filter(operation => operation.sessions.includes(sessionId))
    .sort((a, b) => b.at - a.at)
  if (dir !== null) {
    for (const project of projects) {
      const ended = endedIn(project, dir)
      if (ended !== null) return { status: ended.status, operations: mine.filter(operation => operation !== ended.cause) }
    }
  }
  return { status: null, operations: mine }
}

/** Why the work of a session in `dir` is over in this project, when it is. */
function endedIn(project: ProjectGraph, dir: string): Ended | null {
  const repo = project.repo
  if (repo === null) return null
  const operations = project.operations
  // Its worktree is gone: removed from the graph, or one this repository used to have.
  const removed = operations.flatMap(operation => operation.action === 'remove-worktree' && operation.worktree !== null ? [operation.worktree] : [])
  const gone = goneWorktreePath(dir, [...removed, ...repo.removedWorktrees], repo.worktrees)
  if (gone !== null) {
    const cause = operations.find(operation => operation.action === 'remove-worktree' && operation.worktree === gone)
    return { status: { kind: 'removed', worktree: gone, branch: cause?.branch ?? null, at: cause?.at ?? 0 }, cause }
  }
  // It is still there, but its branch is merged into the trunk.
  const worktree = deepestWorktree(dir, repo.worktrees)
  const branch = repo.branches.find(candidate => candidate.name === worktree?.branch)
  if (branch?.merged !== true) return null
  const cause = operations.find(operation => operation.action === 'merge' && operation.branch === branch.name)
  return { status: { kind: 'merged', branch: branch.name, trunk: repo.trunk ?? 'main', at: cause?.at ?? 0 }, cause }
}

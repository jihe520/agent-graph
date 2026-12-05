/**
 * What the graph did to a session's branch: its worktree merged or removed (its work is over), and
 * the quick actions run on it. Pure; shown by notes.tsx beside the session's conversation.
 */
import { isInside, type Operation, type ProjectGraph } from '../shared/protocol.ts'

export type SessionStatus =
  | { kind: 'merged'; branch: string; trunk: string; at: number }
  | { kind: 'removed'; worktree: string; branch: string; at: number }

export interface SessionNotes {
  /** Its worktree was merged or removed: its work is over. `at` is 0 when the graph did not do it. */
  status: SessionStatus | null
  /** Quick actions run on its branch, newest first, other than the one in `status`. */
  operations: Operation[]
}

/**
 * The notes of one session.
 * @param dir - where the session works now.
 */
export function notesFor(sessionId: string, dir: string | null, projects: readonly ProjectGraph[]): SessionNotes {
  const all = projects.flatMap(project => project.operations).sort((a, b) => b.at - a.at)
  let status: SessionStatus | null = null
  let cause: Operation | undefined
  if (dir !== null) {
    let home: { repo: NonNullable<ProjectGraph['repo']>; path: string; branch: string | null } | undefined
    for (const project of projects) {
      const wt = project.repo?.worktrees.filter(w => isInside(dir, w.path)).sort((a, b) => b.path.length - a.path.length)[0]
      if (project.repo != null && wt !== undefined) home = { repo: project.repo, path: wt.path, branch: wt.branch }
      if (home !== undefined) break
    }
    if (home !== undefined) {
      const branch = home.repo.branches.find(b => b.name === home.branch)
      if (branch?.merged === true) {
        cause = all.find(op => op.action === 'merge' && op.branch === branch.name)
        status = { kind: 'merged', branch: branch.name, trunk: home.repo.trunk ?? 'main', at: cause?.at ?? 0 }
      }
    } else {
      cause = all.find(op => op.action === 'remove-worktree' && op.worktree !== null && isInside(dir, op.worktree))
      if (cause?.worktree != null) status = { kind: 'removed', worktree: cause.worktree, branch: cause.branch, at: cause.at }
    }
  }
  return { status, operations: all.filter(op => op !== cause && op.sessions.includes(sessionId)) }
}

/**
 * Finding what a rewritten commit became, shared by the Host (locating an old sha) and the tests.
 *
 * A rebase, a cherry-pick or an amend keeps the author time and the author email of a commit; a
 * reword keeps those and the files it touched, and changes the subject; a rebase changes the tree
 * but not the files it touched. So a copy is one that has the same author time and email and, in
 * order of preference, the same subject and changed paths, the same subject, or the same changed
 * paths.
 */
export interface RewriteCommit {
  id: string
  /** Author time, ms since the epoch. */
  time: number
  email: string
  subject: string
  /** Hash of the paths it changed (host/changed-paths.ts); empty when unknown. */
  pathsHash: string
  /** Committer time, ms since the epoch: a copy is newer than another copy of the same commit. */
  committed: number
}

/** Do two commits change the same files? Unknown hashes never match. */
export function samePaths(a: string, b: string): boolean {
  return a !== '' && a === b
}

/**
 * The commit `origin` became, among the commits that still exist.
 * @returns null when nothing in `candidates` is a copy of it.
 */
export function pickSuccessor<T extends RewriteCommit>(origin: RewriteCommit, candidates: readonly T[]): T | null {
  const same = candidates.filter(candidate => candidate.id !== origin.id && candidate.time === origin.time && candidate.email === origin.email)
  const tiers = [
    same.filter(candidate => candidate.subject === origin.subject && samePaths(candidate.pathsHash, origin.pathsHash)),
    same.filter(candidate => candidate.subject === origin.subject),
    same.filter(candidate => samePaths(candidate.pathsHash, origin.pathsHash)),
  ]
  for (const tier of tiers) {
    if (tier.length > 0) return tier.reduce((newest, candidate) => candidate.committed > newest.committed ? candidate : newest)
  }
  return null
}

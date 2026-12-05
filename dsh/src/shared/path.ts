/** Path helpers usable in the browser, where node:path is not available. Paths are `/`-separated. */
import { isInside } from './protocol.ts'

export function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed
}

/** The worktree a directory is in: the deepest one containing it (a worktree nested in another wins). */
export function deepestWorktree<T extends { path: string }>(dir: string, worktrees: readonly T[]): T | undefined {
  let found: T | undefined
  for (const worktree of worktrees) {
    if (isInside(dir, worktree.path) && (found === undefined || worktree.path.length > found.path.length)) found = worktree
  }
  return found
}

/**
 * The worktree a directory was in before it was removed, when it was.
 * @param gone - paths that used to be worktrees and are removed now.
 * @param worktrees - the worktrees that exist now: a path checked out again is not gone.
 * @returns the deepest such path, or null when the directory is not in one.
 */
export function goneWorktreePath(dir: string, gone: readonly string[], worktrees: readonly { path: string }[]): string | null {
  let found: string | null = null
  for (const path of gone) {
    if (!isInside(dir, path)) continue
    if (worktrees.some(worktree => isInside(worktree.path, path))) continue
    if (found === null || path.length > found.length) found = path
  }
  return found
}

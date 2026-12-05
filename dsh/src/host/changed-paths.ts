/**
 * What a commit changed, as a stable short hash: the sorted paths it touched.
 *
 * It survives what a rewrite keeps. The commit id does not; the tree does not (a rebase puts the
 * change on another base); the subject does not (a reword changes it). Together with the author
 * time and email it tells a rewritten commit from another one by the same author.
 */
import { createHash } from 'node:crypto'
import type { GitRunner } from './git.ts'

/**
 * @returns the hash, or an empty string when git could not say (unknown hashes never match).
 */
export async function changedPathsHash(git: GitRunner, cwd: string, id: string, signal: AbortSignal): Promise<string> {
  // `-m` lists a merge's changes against each parent; `--root` lists a first commit's files.
  const found = await git.run(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', '-m', id, '--'], { cwd, signal })
  if (found.exitCode !== 0) return ''
  const paths = [...new Set(found.stdout.split('\n').filter(line => line !== ''))].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
  return createHash('sha1').update(paths.join('\0')).digest('hex').slice(0, 16)
}

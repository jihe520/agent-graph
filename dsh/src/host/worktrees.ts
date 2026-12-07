/**
 * The worktree paths each repository has had checked out, remembered in a JSON file under the dsh
 * home. A worktree removed by hand leaves nothing behind in git, so without this the sessions that
 * worked in it would still look like they are working (DESIGN.md "移除 worktree": they end).
 */
import { access } from 'node:fs/promises'
import { JsonFile } from './json-file.ts'

const FILE_VERSION = 1
const KEEP_GONE_PER_PROJECT = 100

export class WorktreeMemory {
  /** Project key → the worktrees checked out now, then the ones remembered as gone, oldest first. */
  private projects: Record<string, string[]> = {}
  private readonly store: JsonFile

  /** @param file - where they are kept; null keeps them in memory only. */
  constructor(file: string | null, warn: (...args: unknown[]) => void, lifetime: AbortSignal) {
    this.store = new JsonFile(file, warn, lifetime)
  }

  /** Read what earlier runs kept. @returns the keys of the projects that have some. */
  async load(): Promise<string[]> {
    const raw = await this.store.read() as { version?: unknown; projects?: unknown } | undefined
    if (raw?.version !== FILE_VERSION || typeof raw.projects !== 'object' || raw.projects === null) return []
    const keys: string[] = []
    for (const [key, list] of Object.entries(raw.projects)) {
      if (!Array.isArray(list)) continue
      const known = this.projects[key] ?? []
      this.projects[key] = [...known, ...list.filter((path): path is string => typeof path === 'string' && !known.includes(path))]
      keys.push(key)
    }
    return keys
  }

  /**
   * Remember the worktrees checked out in a project now.
   * @returns the paths it used to have whose directory no longer exists.
   */
  async observe(key: string, current: readonly string[]): Promise<string[]> {
    const known = this.projects[key] ?? []
    const now = new Set(current)
    const gone = known.filter(path => !now.has(path)).slice(-KEEP_GONE_PER_PROJECT)
    const next = [...current, ...gone]
    if (next.length !== known.length || next.some((path, index) => path !== known[index])) {
      this.projects[key] = next
      this.store.schedule(() => ({ version: FILE_VERSION, projects: this.projects }))
    }
    const missing: string[] = []
    for (const path of gone) if (!await exists(path)) missing.push(path)
    return missing
  }

  save(): Promise<void> {
    return this.store.save()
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

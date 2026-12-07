/**
 * The git quick actions you ran from the graph, remembered per project for the conversations they
 * concern (DESIGN.md: a git operation on the graph shows in the related agent's conversation).
 * dsh does not let a plugin write into a session's log, so the browser shows them beside the
 * conversation instead. Kept in a JSON file under the dsh home: the newest few per project, for
 * two weeks.
 */
import type { Operation } from '../shared/protocol.ts'
import { JsonFile } from './json-file.ts'

const FILE_VERSION = 1
const KEEP_PER_PROJECT = 30
const KEEP_MS = 14 * 24 * 60 * 60 * 1000

export class Operations {
  /** Project key → operations, newest first. */
  private projects: Record<string, Operation[]> = {}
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
      const kept = list.filter(isOperation)
      this.projects[key] = [...this.projects[key] ?? [], ...kept].slice(0, KEEP_PER_PROJECT)
      keys.push(key)
    }
    return keys
  }

  record(key: string, operation: Operation): void {
    this.projects[key] = [operation, ...this.projects[key] ?? []].slice(0, KEEP_PER_PROJECT)
    this.store.schedule(() => ({ version: FILE_VERSION, projects: this.projects }))
  }

  /** The recent operations of a project, newest first. */
  of(key: string, now = Date.now()): Operation[] {
    return (this.projects[key] ?? []).filter(operation => now - operation.at < KEEP_MS)
  }

  save(): Promise<void> {
    return this.store.save()
  }
}

function isOperation(value: unknown): value is Operation {
  const op = value as Partial<Operation> | null
  return typeof op === 'object' && op !== null && typeof op.at === 'number' && typeof op.action === 'string'
    && typeof op.branch === 'string' && Array.isArray(op.sessions) && op.sessions.every(id => typeof id === 'string')
}

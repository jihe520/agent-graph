/** A JSON document the Host keeps in a file under the dsh home: written whole, atomically, at most once a second. */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const SAVE_DELAY_MS = 1_000

/** The dsh home, resolved like dsh does: `$DSH_HOME`, else `~/.dsh`. */
export function dshHome(): string {
  const configured = process.env.DSH_HOME?.trim() ?? ''
  if (configured === '') return join(homedir(), '.dsh')
  return configured === '~' || configured.startsWith('~/') ? join(homedir(), configured.slice(1)) : configured
}

export class JsonFile {
  private saving: ReturnType<typeof setTimeout> | null = null
  private pending: (() => unknown) | null = null
  private readonly file: string | null
  private readonly warn: (...args: unknown[]) => void

  /** @param file - where the document lives; null keeps it in memory only. */
  constructor(file: string | null, warn: (...args: unknown[]) => void, lifetime: AbortSignal) {
    this.file = file
    this.warn = warn
    lifetime.addEventListener('abort', () => { void this.save() }, { once: true })
  }

  /** The stored document, or undefined when there is none yet (or it is unreadable). */
  async read(): Promise<unknown> {
    if (this.file === null) return undefined
    try {
      return JSON.parse(await readFile(this.file, 'utf8')) as unknown
    } catch {
      return undefined
    }
  }

  /** Write the document soon; `value` is called when writing, so later changes are included. */
  schedule(value: () => unknown): void {
    if (this.file === null) return
    this.pending = value
    this.saving ??= setTimeout(() => { void this.save() }, SAVE_DELAY_MS)
  }

  /** Write a scheduled document now. */
  async save(): Promise<void> {
    if (this.saving !== null) clearTimeout(this.saving)
    this.saving = null
    const { file, pending } = this
    this.pending = null
    if (file === null || pending === null) return
    try {
      await mkdir(dirname(file), { recursive: true })
      const temp = `${file}.${String(process.pid)}.tmp`
      await writeFile(temp, JSON.stringify(pending()), { mode: 0o600 })
      await rename(temp, file)
    } catch (error) {
      this.warn('agent-graph: cannot save', file, error)
    }
  }
}

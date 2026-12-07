/** Runs git through dsh's subprocess service, the same way dsh's own workspace-changes plugin does. */
import { homedir } from 'node:os'
import type { SubprocessRuntime } from './dsh.ts'

const TERMINATE_GRACE_MS = 2_000
const STDERR_TAIL_BYTES = 16 * 1024

/** Settled command facts; a nonzero exit is a result, not an exception. */
export interface GitResult {
  exitCode: number | null
  stdout: string
  stderr: string
  /** stdout exceeded its cap and lost its head. */
  truncated: boolean
}

export interface GitOptions {
  cwd: string
  signal: AbortSignal
  /** stdout cap in bytes. */
  maxBytes?: number
  /** Override the runner's timeout, for commands that may run hooks or reach a remote. */
  timeoutMs?: number
}

export class GitRunner {
  private readonly subprocess: SubprocessRuntime
  private readonly executable: string
  private readonly timeoutMs: number

  constructor(subprocess: SubprocessRuntime, executable: string, timeoutMs = 20_000) {
    this.subprocess = subprocess
    this.executable = executable
    this.timeoutMs = timeoutMs
  }

  /**
   * Run `git <args>` to completion. Never interpreted by a shell; never takes optional locks,
   * so reading status does not rewrite the index (which would wake our own .git watcher).
   * @throws when the command times out, is aborted, or cannot start.
   */
  async run(args: readonly string[], options: GitOptions): Promise<GitResult> {
    const limit = options.timeoutMs ?? this.timeoutMs
    const timeout = AbortSignal.timeout(limit)
    const signal = AbortSignal.any([options.signal, timeout])
    const handle = this.subprocess.spawn({
      argv: [this.executable, '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'color.ui=false', ...args],
      cwd: options.cwd,
      stdio: { stdin: 'ignore', stdout: { maxBytes: options.maxBytes ?? 8 * 1024 * 1024 }, stderr: { maxBytes: STDERR_TAIL_BYTES } },
      graceMs: TERMINATE_GRACE_MS,
      signal,
      env: {
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        LC_ALL: 'C',
        // Inherited selectors would point every command at some other repository.
        GIT_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_INDEX_FILE: undefined,
        GIT_COMMON_DIR: undefined,
        GIT_CEILING_DIRECTORIES: undefined,
      },
    })
    const outcome = await handle.done
    if (signal.aborted) {
      throw new Error(`git ${args.join(' ')} ${timeout.aborted ? `timed out after ${String(limit)}ms` : 'was aborted'}`)
    }
    const stdout = handle.collected.stdout?.readFrom(0) ?? { text: '', lossy: false }
    const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
    return { exitCode: outcome.exitCode, stdout: stdout.text, stderr, truncated: stdout.lossy }
  }

  /** Like {@link run}, but a nonzero exit throws with git's own message. */
  async ok(args: readonly string[], options: GitOptions): Promise<string> {
    const result = await this.run(args, options)
    if (result.exitCode !== 0) throw new Error(`git ${args[0] ?? ''} failed: ${result.stderr.trim() || `exit ${String(result.exitCode)}`}`)
    return result.stdout
  }
}

/**
 * Find git. On macOS `/usr/bin/git` is an installer stub until the developer tools are
 * selected, so it only counts when `xcode-select -p` succeeds.
 * @returns the executable path, or null when git is unavailable.
 */
export async function resolveGit(subprocess: SubprocessRuntime, signal: AbortSignal): Promise<string | null> {
  let executable: string
  try {
    executable = await subprocess.resolveExecutable('git', undefined, signal)
  } catch {
    return null
  }
  if (process.platform !== 'darwin' || executable !== '/usr/bin/git') return executable
  const probe = subprocess.spawn({
    argv: ['/usr/bin/xcode-select', '-p'],
    cwd: homedir(),
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
    graceMs: 1_000,
    signal,
  })
  const outcome = await probe.done.catch(() => ({ exitCode: null }))
  return outcome.exitCode === 0 ? executable : null
}

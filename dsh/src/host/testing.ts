/** Test helpers: dsh's subprocess seam backed by child_process, and a git that commits as "You". */
import { execFileSync, spawn } from 'node:child_process'
import type { SubprocessRuntime } from './dsh.ts'

export const subprocess: SubprocessRuntime = {
  resolveExecutable: async () => 'git',
  spawn(spec) {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries({ ...process.env, ...spec.env })) if (value !== undefined) env[key] = value
    const child = spawn(spec.argv[0] as string, spec.argv.slice(1), { cwd: spec.cwd, env, signal: spec.signal })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    return {
      stdout: undefined,
      collected: { stdout: { readFrom: () => ({ text: stdout, lossy: false }) }, stderr: { readFrom: () => ({ text: stderr }) } },
      done: new Promise(resolve => child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))),
    }
  },
}

const identity = { GIT_AUTHOR_NAME: 'You', GIT_AUTHOR_EMAIL: 'you@example.com', GIT_COMMITTER_NAME: 'You', GIT_COMMITTER_EMAIL: 'you@example.com' }

export function git(cwd: string, ...args: string[]): string {
  return gitWith({}, cwd, ...args)
}

/** git with extra environment, such as `GIT_AUTHOR_DATE`. */
export function gitWith(env: Record<string, string>, cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...identity, ...env } })
}

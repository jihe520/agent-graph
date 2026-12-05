/**
 * The slice of the dsh Host API this plugin uses, declared locally instead of importing dsh's
 * type packages. Checked against dsh 0.2.2-rc.5 sources:
 *   connection   packages/client/connection/src/rpc-host.ts (registerFetchRoute), rpc.ts
 *   subprocess   packages/subprocess/subprocess/src/{index,types}.ts
 *   workspaces   packages/workspace/workspace/src/{index,types}.ts
 *   projections  packages/session/session-projection/src/index.ts
 *   sessions     packages/core/session/src/types.ts, packages/session/working-directory/src/index.ts
 */
import type { Readable } from 'node:stream'

export interface HostContext {
  effect(execute: () => (() => void | Promise<void>) | void, label?: string): () => Promise<void>
  on(name: 'session/event', listener: (session: HostSession, event: SessionEvent) => void): () => void
  get(name: string): unknown
  logger: { info(...args: unknown[]): void; warn(...args: unknown[]): void }
  connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
  subprocess: SubprocessRuntime
  workspaceRegistry: { list(): readonly Workspace[] }
  sessionProjections: { register(definition: ProjectionDefinition<unknown>): unknown }
}

/** One exact route below `/api`; only owner peers reach it (packages/client/connection/src/rpc.ts). */
export interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
  readonly requestBody: 'buffered' | 'streaming'
  readonly fetch: (request: Request) => Promise<Response>
}

export interface Workspace {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly sessionIds: readonly string[]
}

export interface SubprocessRuntime {
  resolveExecutable(command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string>
  spawn(spec: {
    argv: readonly string[]
    cwd: string
    stdio: {
      stdin: 'ignore' | { readonly data: string }
      stdout: { maxBytes: number }
      stderr: { maxBytes: number }
    }
    graceMs: number
    signal?: AbortSignal
    env?: Record<string, string | undefined>
  }): SubprocessHandle
}

export interface SubprocessHandle {
  readonly stdout: Readable | undefined
  readonly collected: {
    readonly stdout?: { readFrom(fromByte: number): { text: string; lossy: boolean } }
    readonly stderr?: { readFrom(fromByte: number): { text: string } }
  }
  readonly done: Promise<{ exitCode: number | null; signal: string | null }>
}

export interface HostSession {
  readonly id: string
  readonly header: { readonly cwd?: string; readonly origin?: string; readonly parentSession?: string }
}

export interface SessionEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: unknown
}

/** A per-session fold the framework drives over committed events (see the projection reference). */
export interface ProjectionDefinition<S> {
  key: string
  stateSchema: { parse(value: unknown): S }
  init(): S
  apply(state: S, event: SessionEvent): S
  wire?: { viewSchema: { parse(value: unknown): unknown }; view(state: S): unknown; summary?: boolean }
  stateVersion: number
}

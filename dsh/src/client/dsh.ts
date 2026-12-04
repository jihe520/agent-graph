/**
 * The slice of the dsh browser API this plugin uses, declared locally instead of importing dsh's
 * Client packages (which out-of-tree plugins must not load at runtime). Checked against
 * dsh 0.2.2-rc.5 sources:
 *   slots            packages/client/ui-slots, docs/subsystems/slots.md, the generated slot catalog
 *   layout           packages/client/ui-layout/src/client/service.ts
 *   uiWorkspace      packages/client/ui-workspace/src/client/navigation.ts
 *   sessions         packages/api/session-controller/src/client/{contract/sessions,sessions/service}.ts
 *   session status   packages/client/ui-session/src/client/index.ts
 *   approvals        packages/client/ui-approval/src/client/contract/slots.ts
 *   locale           packages/client/locale/src/client/index.ts
 */
import type { ComponentType } from 'react'
import type { ActivityView } from '../shared/protocol.ts'

export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** `useX(selector, equal?)`: the shape of every standard and injected hook prop. */
export type SelectorHook<T> = <S>(select: (value: T) => S, equal?: (a: S, b: S) => boolean) => S

export type Translate = (key: string, params?: Record<string, unknown>) => string

export interface ClientContext {
  effect(execute: () => (() => void) | void, label?: string): () => void
  /** Run `callback` in a scope where these optional services are available, and undo it when they go. */
  inject(names: readonly string[], callback: (scope: ClientContext) => void): unknown
  uiConversation: {
    interactions: { register(definition: TextInteractionDefinition): () => void }
  }
  on(name: string, listener: (...args: never[]) => void): () => void
  slots: {
    inject(name: string, contribute: () => unknown): unknown
    register(options: Record<string, unknown>, component: ComponentType<never>): unknown
  }
  locale: {
    register(ns: string, dictionaries: Record<string, Record<string, string>>): () => void
    bind(ns: string): Translate
    /** Pick the active locale's text from `{ en, zh, … }`. */
    resolveText(text: { readonly en: string; readonly [locale: string]: string }): string
  }
  layout: {
    readonly panelInfo: Observable<{ readonly activePanelId: string | null }>
    selectPanel(panelId: string | null): void
  }
  uiWorkspace: { openSession(sessionId: string): void }
  sessions: {
    readonly list: Observable<SessionListState>
    /** Hold one session generation (history, scope) until `release()`; `source` labels the holder. */
    retain(target: string, options: { source: string; signal?: AbortSignal }): { readonly sessionId: string; release(): void }
    /** Read a session's projections without opening it (a cold session is folded from its log on the Host). */
    refreshProjections(sessionId: string): Promise<void>
  }
}

export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

/** The projection values this plugin reads from a session row. */
export interface ProjectionValues {
  title?: string | null
  workingDirectory?: string | null
  modelSelection?: { lastUsed: ModelSelection | null; next: ModelSelection | null }
  agentPreset?: string | null
  agentGraphActivity?: ActivityView
  /** A subagent session's identity: how it was spawned and the label its parent gave it. */
  subagent?: { mode: string; label?: string } | null
}

export interface SessionSummary {
  id: string
  title?: string
  displayTitle: string
  cwd?: string
  parentId?: string
  origin?: 'subagent'
  running: boolean
  blank: boolean
  updatedAt: number
  retainedBy?: Readonly<Partial<Record<string, number>>>
  projectionValues?: Readonly<ProjectionValues>
}

export interface SessionListState {
  ids: string[]
  byId: Record<string, SessionSummary>
  phase: string
}

/** One request awaiting the user. `kind: 'approval'` objects are dsh's PendingApproval. */
export interface PendingInteraction {
  readonly key: string
  readonly kind: string
  readonly sessionId: string
}

export interface PendingApproval extends PendingInteraction {
  readonly kind: 'approval'
  readonly toolName: string
  readonly reason: string | undefined
  readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
  readonly answerable: boolean
  answer(outcome: 'allowed-once' | 'rejected'): Promise<void>
}

export interface SessionStatus {
  readonly running: boolean | undefined
  readonly pendingInteraction: PendingInteraction | undefined
  readonly completionUnread: boolean
}

export type SessionStatusSnapshot = ReadonlyMap<string, SessionStatus>

export interface WorkspaceView {
  readonly workspaceId: string
  readonly path: string
  readonly title: string
  readonly sessionIds: readonly string[]
}

export interface WorkspaceSnapshot {
  readonly items: readonly WorkspaceView[]
  readonly archivedSessionIds: readonly string[]
  readonly phase: string
}

/** Standard props every root-scoped slot component receives (see the slot catalog). */
export interface RootStandardProps {
  useSessions: SelectorHook<SessionListState>
  useSessionStatus: SelectorHook<SessionStatusSnapshot>
  useWorkspaces: SelectorHook<WorkspaceSnapshot>
  usePanelInfo: SelectorHook<{ readonly activePanelId: string | null }>
}

export function isApproval(interaction: PendingInteraction | null | undefined): interaction is PendingApproval {
  return interaction?.kind === 'approval' && typeof (interaction as PendingApproval).answer === 'function'
}

/** dsh's chat text gestures (packages/client/ui-conversation/src/client/contract/text-interaction.ts). */
export interface TextInteractionRequest {
  readonly trigger: 'selection' | 'contextmenu'
  readonly hasSelection: boolean
  readonly sessionId: string
  readText(): string | null
  preventDefault(): void
  /** Show this plugin's surface for the gesture. */
  open(): void
}

export interface TextInteractionDefinition {
  readonly id: string
  onInteraction(request: TextInteractionRequest): void
}

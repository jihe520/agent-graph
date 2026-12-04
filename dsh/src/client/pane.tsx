/**
 * The conversation pane: dsh's own Conversation, embedded beside the graph for one session.
 * Same composition as dsh's subagent sidebar chat (packages/client/ui-subagent/src/client/sidebar-chat):
 * the page binds a SessionProvider around the `agentGraph.conversation` slot it declares, and the
 * component in that slot renders the shared `conversation.content` factory. Transcript, composer,
 * approval and question cards are all dsh's; nothing here re-implements them.
 */
import type { ReactNode } from 'react'
import type { SelectorHook } from './dsh.ts'

export const CONVERSATION_SLOT = 'agentGraph.conversation'

interface SessionSnapshot {
  blank: boolean
  awaitingFirstTurn: boolean
  running: boolean
  promptAttempted: boolean
  openState: string
}

interface ConversationPanelProps {
  sessionId: string
  useSession: SelectorHook<SessionSnapshot>
  useConversation: SelectorHook<{ activeTargets: { size: number } }>
  useSessions: SelectorHook<{ byId: Record<string, { blank?: boolean } | undefined> }>
  renderFactorySlot: (name: string, props: object, overrides?: object) => ReactNode
}

/** Chat only: the embedded occurrence has no room for the view tabs. */
function ChatOnly(props: { renderSlot: (name: string, props: object) => ReactNode }) {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

/** Registered in the `agentGraph.conversation` slot (session scope). */
export function ConversationPanel({ sessionId, useSession, useConversation, useSessions, renderFactorySlot }: ConversationPanelProps) {
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const active = conversation.activeTargets.size > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running
  const shellPhase = active ? 'active' : session.promptAttempted ? 'engaging' : 'blank'
  const summaryBlank = useSessions(state => state.byId[sessionId]?.blank)
  const settling = shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true
  const hero = shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true)
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'
  return <>{renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }, { slots: { views: ChatOnly } })}</>
}

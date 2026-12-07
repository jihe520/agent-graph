/**
 * Browser half of dsh-agent-graph: the Agent graph page in the main column, its left-sidebar
 * entry, and landing on it when the app starts.
 */
import type { ClientContext } from './dsh.ts'
import { createGraphStore, passive, type GraphState } from './graph-store.ts'
import { dictionaries, NS } from './i18n.ts'
import { SidebarIcon } from './marks.tsx'
import { GraphPage, type PageActions } from './page.tsx'
import { commitIdIn, createLocateStore, LOCATE_ID, LocateAction } from './locate.tsx'
import { createDismissStore, NotesDock } from './notes.tsx'
import { CONVERSATION_SLOT, ConversationPanel } from './pane.tsx'
import { createPrefsStore } from './prefs.ts'
import { createSeenStore } from './seen.ts'

const PANEL_ID = 'agent-graph'

export const name = 'agent-graph'
export const inject = ['slots', 'locale', 'layout', 'uiWorkspace', 'sessions']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, dictionaries), 'agent-graph: dictionaries')
  const t = ctx.locale.bind(NS)
  const graph = createGraphStore()
  const seen = createSeenStore(ctx)
  const prefs = createPrefsStore()
  const locate = createLocateStore()
  const dismissed = createDismissStore()
  const hydrated = new Set<string>()
  const actions: PageActions = {
    setPrefs: patch => prefs.set(patch),
    openInMain(sessionId) {
      seen.mark(sessionId)
      ctx.uiWorkspace.openSession(sessionId)
    },
    retain: sessionId => ctx.sessions.retain(sessionId, { source: 'agentGraph' }),
    more: key => graph.more(key),
    markSeen: sessionId => seen.mark(sessionId),
    locateRetry: () => locate.retry(),
    locateClear: () => locate.clear(),
    locate: sha => locate.request(sha),
    locateResolve(sha) {
      graph.resolve(sha).then(origin => locate.resolved(sha, origin), () => locate.resolved(sha, null))
    },
    act: request => graph.act(request),
    // Sessions that have not been loaded since this plugin's projection was registered (or bumped)
    // have no activity yet; reading their projections folds it from the log once.
    hydrate(sessionIds) {
      for (const id of sessionIds) {
        if (hydrated.has(id)) continue
        hydrated.add(id)
        ctx.sessions.refreshProjections(id).catch(() => { hydrated.delete(id) })
      }
    },
    // dsh's approval card shows the localized display reason when the asker supplies one.
    reasonText: pending => pending.displayReason === undefined ? pending.reason ?? '' : ctx.locale.resolveText(pending.displayReason),
  }

  // A cold page load lands on the graph (DESIGN.md: open the app, see the graph first). Selecting
  // a panel cancels a pending navigation, so this only happens before dsh has started restoring
  // the last session; that restore keeps whichever panel is showing. A hot reload of this plugin
  // finds the session list already loaded and leaves the view alone.
  let land = prefs.getSnapshot().openAtStart && ctx.sessions.list.getSnapshot().phase !== 'ready'

  ctx.slots.inject('main', () => {
    const registration = ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      locale: NS,
      inject: () => ({ hooks: { graph, seen, prefs, locate }, actions }),
      // The pane binds a SessionProvider around this child and renders dsh's Conversation in it.
      children: { [CONVERSATION_SLOT]: { kind: 'single', scope: 'session' } },
    }, GraphPage)
    if (land) {
      land = false
      select(ctx, PANEL_ID, 20)
    }
    return registration
  })

  ctx.slots.inject(CONVERSATION_SLOT, () => ctx.slots.register({ name: CONVERSATION_SLOT }, ConversationPanel))

  // Locate a commit from any conversation: right-click a selected commit id.
  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(() => scope.uiConversation.interactions.register({
      id: LOCATE_ID,
      onInteraction(request) {
        if (request.trigger !== 'contextmenu') return
        const sha = commitIdIn(request.readText())
        if (sha === null || !hasRepositories(graph.getSnapshot())) return
        request.preventDefault()
        request.open()
      },
    }), 'agent-graph: locate commits from conversations')
  })
  ctx.slots.inject('conversation.chat.text-interaction', () => ctx.slots.register({
    name: 'conversation.chat.text-interaction',
    key: LOCATE_ID,
    locale: NS,
    inject: () => ({
      onLocate(sha: string) {
        locate.request(sha)
        select(ctx, PANEL_ID, 0)
      },
    }),
  }, LocateAction))

  // What the graph did to a session's branch, above its composer in every view of its conversation.
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'agent-graph',
    order: 30,
    locale: NS,
    inject: (sessionId: string) => ({
      sessionId,
      hooks: { graph: passive(graph), sessionList: ctx.sessions.list, dismissed },
      dismiss: (id: string) => dismissed.dismiss(id),
    }),
  }, NotesDock))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 20,
    locale: NS,
    label: () => t('panel'),
  }, SidebarIcon))
}

/**
 * Could a commit id be looked up? Unknown until the graph has loaded once. Any repository may have
 * it: in older history, or as an object a rebase left behind.
 */
function hasRepositories(state: GraphState): boolean {
  return state.projects.length === 0 || state.projects.some(project => project.repo !== null)
}

/** The panel key must be registered before it can be selected; registration may settle a moment later. */
function select(ctx: ClientContext, panelId: string, attempts: number): void {
  try {
    ctx.layout.selectPanel(panelId)
  } catch {
    if (attempts > 0) setTimeout(() => select(ctx, panelId, attempts - 1), 50)
  }
}

/**
 * The `agentGraphActivity` session projection: for every session, when its open turn started,
 * the latest tool call in it (with a one-line description), and how the last turn ended.
 * dsh has no projection with the current step, and the graph's agent rows need one.
 * A pure fold over committed events, so it is cached and replayed by the framework like any other.
 */
import { z } from 'zod'
import { ACTIVITY_KEY, type ActivityView } from '../shared/protocol.ts'
import type { ProjectionDefinition, SessionEvent } from './dsh.ts'

const activitySchema = z.object({
  turn: z.object({ start: z.number() }).nullable(),
  tool: z.object({ name: z.string(), detail: z.string(), at: z.number() }).nullable(),
  reply: z.string().nullable(),
  end: z.object({ at: z.number(), reason: z.string(), summary: z.string().nullable() }).nullable(),
})

const EMPTY: ActivityView = Object.freeze({ turn: null, tool: null, reply: null, end: null })

/** The first sentence of a reply, without Markdown decoration, at most 140 characters. */
export function firstSentence(text: string): string | null {
  const line = text.split('\n').map(l => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').trim()).find(l => l !== '') ?? ''
  if (line === '') return null
  const end = line.search(/[。！？!?]|\.(\s|$)/)
  const sentence = end < 0 ? line : line.slice(0, end + 1)
  return sentence.length > 140 ? `${sentence.slice(0, 139)}…` : sentence
}

function replyText(data: unknown): string {
  const content = (data as { message?: { content?: unknown } } | null)?.message?.content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string'
    ? [(block as { text: string }).text] : []).join('\n')
}

/** Argument fields worth showing for a tool call, in order of preference. */
const DETAIL_FIELDS = ['command', 'cmd', 'path', 'file_path', 'filePath', 'paths', 'pattern', 'query', 'queries', 'url', 'urls',
  'description', 'title', 'name', 'task', 'prompt']

export function describeToolCall(argumentsJson: unknown): string {
  if (typeof argumentsJson !== 'string' || argumentsJson === '') return ''
  let args: unknown
  try {
    args = JSON.parse(argumentsJson)
  } catch {
    return ''
  }
  if (typeof args !== 'object' || args === null) return ''
  const record = args as Record<string, unknown>
  for (const field of DETAIL_FIELDS) {
    let value = record[field]
    if (Array.isArray(value)) value = value.find(item => typeof item === 'string')
    if (typeof value !== 'string') continue
    const line = value.trim().split('\n', 1)[0]?.trim() ?? ''
    if (line !== '') return line.length > 140 ? `${line.slice(0, 139)}…` : line
  }
  return ''
}

function apply(state: ActivityView, event: SessionEvent): ActivityView {
  switch (event.type) {
    case 'turn/start':
      return { turn: { start: event.time }, tool: null, reply: null, end: state.end }
    case 'tool/call': {
      if (state.turn === null) return state
      const data = event.data as { name?: unknown; arguments?: unknown }
      const name = typeof data.name === 'string' ? data.name : 'tool'
      return { ...state, tool: { name, detail: describeToolCall(data.arguments), at: event.time } }
    }
    case 'assistant/message': {
      if (state.turn === null) return state
      const reply = firstSentence(replyText(event.data))
      return reply === null || reply === state.reply ? state : { ...state, reply }
    }
    case 'turn/end': {
      const reason = (event.data as { reason?: { kind?: unknown } }).reason?.kind
      return {
        turn: null,
        tool: null,
        reply: null,
        end: { at: event.time, reason: typeof reason === 'string' ? reason : 'completed', summary: state.reply },
      }
    }
    default:
      return state
  }
}

export const activityProjection: ProjectionDefinition<ActivityView> = {
  key: ACTIVITY_KEY,
  stateVersion: 2,
  stateSchema: activitySchema,
  init: () => EMPTY,
  apply,
  wire: { viewSchema: activitySchema, view: state => state },
}

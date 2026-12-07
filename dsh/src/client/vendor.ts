/**
 * The "harness" of a session. dsh runs only its own agent, so sessions are told apart by the model
 * family they run on instead: each family has a name, a series color, and a letter avatar.
 */
import type { ModelSelection, SessionSummary } from './dsh.ts'

export interface Vendor {
  id: string
  name: string
  /** One or two characters drawn in the avatar. */
  mark: string
  /** Index into the six-color series (1-based), see `--ag-series-*` in styles.css. */
  series: number
}

const KNOWN: readonly (Vendor & { test: RegExp })[] = [
  { id: 'deepseek', name: 'DeepSeek', mark: 'D', series: 1, test: /deepseek/ },
  { id: 'claude', name: 'Claude', mark: 'C', series: 2, test: /claude|anthropic|opus|sonnet|haiku/ },
  { id: 'gpt', name: 'GPT', mark: 'O', series: 3, test: /gpt|openai|\bo[134]\b|o[134]-|codex/ },
  { id: 'glm', name: 'GLM', mark: 'Z', series: 4, test: /glm|zhipu|chatglm|bigmodel/ },
  { id: 'qwen', name: 'Qwen', mark: 'Q', series: 5, test: /qwen|qwq|dashscope/ },
  { id: 'kimi', name: 'Kimi', mark: 'K', series: 6, test: /kimi|moonshot/ },
  { id: 'gemini', name: 'Gemini', mark: 'G', series: 1, test: /gemini|gemma/ },
  { id: 'grok', name: 'Grok', mark: 'X', series: 3, test: /grok|xai/ },
  { id: 'minimax', name: 'MiniMax', mark: 'M', series: 6, test: /minimax|abab/ },
  { id: 'doubao', name: 'Doubao', mark: 'B', series: 5, test: /doubao|volcengine/ },
]

export const UNKNOWN_VENDOR: Vendor = { id: 'unknown', name: '—', mark: '·', series: 0 }

/** The model a session ran last, or will run next if it has not run yet. */
export function sessionModel(summary: SessionSummary): ModelSelection | null {
  const selection = summary.projectionValues?.modelSelection
  return selection?.lastUsed ?? selection?.next ?? null
}

/** A model id without routing prefixes: `auto/deepseek-v4.1-flash` → `deepseek-v4.1-flash`. */
export function modelLabel(model: ModelSelection | null): string | null {
  if (model === null) return null
  return model.model.split('/').pop() ?? model.model
}

export function vendorOf(model: ModelSelection | null): Vendor {
  if (model === null) return UNKNOWN_VENDOR
  const id = `${model.model} ${model.provider}`.toLowerCase()
  const known = KNOWN.find(vendor => vendor.test.test(id))
  if (known !== undefined) return known
  const name = modelLabel(model) ?? model.provider
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return { id: `other:${name}`, name, mark: name.slice(0, 1).toUpperCase(), series: 1 + (hash % 6) }
}

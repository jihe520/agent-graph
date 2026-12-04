import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activityProjection, describeToolCall, firstSentence } from './activity.ts'
import type { SessionEvent } from './dsh.ts'

let seq = 0
const event = (type: string, time: number, data: unknown): SessionEvent => ({ type, seq: seq++, time, data })

test('a turn records its start, latest tool call and reply, and ends with the reply as its summary', () => {
  let state = activityProjection.init()
  state = activityProjection.apply(state, event('turn/start', 1000, { turn: 1 }))
  assert.deepEqual(state.turn, { start: 1000 })
  state = activityProjection.apply(state, event('tool/call', 1100, { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: JSON.stringify({ command: 'npm test\n--verbose' }) }))
  assert.deepEqual(state.tool, { name: 'bash', detail: 'npm test', at: 1100 })
  state = activityProjection.apply(state, event('assistant/message', 1200, {
    turn: 1, step: 2, message: { content: [{ type: 'reasoning', text: 'hmm' }, { type: 'text', text: '## Done\nAll **42** tests pass. Next I would refactor.' }] },
  }))
  assert.equal(state.reply, 'Done')
  state = activityProjection.apply(state, event('turn/end', 1300, { turn: 1, reason: { kind: 'completed' } }))
  assert.deepEqual(state, { turn: null, tool: null, reply: null, end: { at: 1300, reason: 'completed', summary: 'Done' } })
  // The view validates as its own schema, the way the framework publishes it.
  assert.deepEqual(activityProjection.wire?.viewSchema.parse(activityProjection.wire.view(state)), state)
})

test('events outside a turn and unrelated events keep the same state object', () => {
  const state = activityProjection.init()
  assert.equal(activityProjection.apply(state, event('tool/call', 1, { name: 'bash', arguments: '{}' })), state)
  assert.equal(activityProjection.apply(state, event('user/message', 1, {})), state)
})

test('tool calls and replies are described in one line', () => {
  assert.equal(describeToolCall(JSON.stringify({ path: 'src/a.ts', content: 'x' })), 'src/a.ts')
  assert.equal(describeToolCall(JSON.stringify({ queries: ['dsh plugins', 'cordis'] })), 'dsh plugins')
  assert.equal(describeToolCall('not json'), '')
  assert.equal(firstSentence('- 已修复登录问题。另外还更新了文档。'), '已修复登录问题。')
  assert.equal(firstSentence('Tests pass. Ship it.'), 'Tests pass.')
  assert.equal(firstSentence('\n\n'), null)
})

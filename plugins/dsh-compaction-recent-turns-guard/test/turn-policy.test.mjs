import test from 'node:test'
import assert from 'node:assert/strict'
import { RECENT_TURN_LIMIT, chooseRecentTurnBoundary, chooseRecentTurnRetention } from '../lib/turn-policy.mjs'

/** Build a small session log with one user turn per group plus the tool steps inside it. */
function buildLog(turnCount) {
  const events = [{ seq: 0, type: 'system/message', data: {} }]
  const seqs = [0]
  let seq = 1
  for (let turn = 1; turn <= turnCount; turn += 1) {
    events.push({ seq: seq++, type: 'turn/start', data: { turn } })
    events.push({ seq: seq++, type: 'user/message', data: { source: { kind: 'user' } } }); seqs.push(seq - 1)
    events.push({ seq: seq++, type: 'step/start', data: { turn, step: 1 } })
    events.push({ seq: seq++, type: 'assistant/message', data: {} }); seqs.push(seq - 1)
    events.push({ seq: seq++, type: 'tool/result', data: {} }); seqs.push(seq - 1)
    events.push({ seq: seq++, type: 'step/end', data: { turn, step: 1 } })
    events.push({ seq: seq++, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  }
  return { events, nodes: seqs.map((s, i) => ({ seq: s, tokens: i === 0 ? 100 : 10 })) }
}

test('the boundary for N turns is the first surface node of the Nth-last turn, not an isolated message pair', () => {
  const { events, nodes } = buildLog(5)
  // Each turn has three surface nodes: user, assistant, tool result.
  assert.equal(chooseRecentTurnBoundary(nodes, events, 1), nodes.length - 3)
  assert.equal(chooseRecentTurnBoundary(nodes, events, 2), nodes.length - 6)
  assert.equal(chooseRecentTurnBoundary(nodes, events, 3), nodes.length - 9)
  assert.equal(chooseRecentTurnBoundary(nodes, events, 4), nodes.length - 12)
  assert.equal(RECENT_TURN_LIMIT, 3)
})

test('a turn that covers the whole surface cannot be kept because there is no older range to compact', () => {
  const { events, nodes } = buildLog(3)
  assert.equal(chooseRecentTurnBoundary(nodes, events, 3), null)
  assert.equal(chooseRecentTurnBoundary(nodes, events, 2), 4)
})

test('a compaction checkpoint is old history, not a recent user turn, and does not anchor the boundary', () => {
  const { events, nodes } = buildLog(3)
  const checkpointSeq = events.at(-1).seq + 1
  events.push({ type: 'compaction/summary', seq: checkpointSeq - 1, data: {} })
  events.push({ type: 'user/message', seq: checkpointSeq, data: { source: { kind: 'compact-checkpoint' } } })
  // The checkpoint is a replacement at the old head in the surface order; its seq is the newest in the log.
  const surface = [nodes[0], { seq: checkpointSeq, tokens: 40 }, ...nodes.slice(1)]
  const boundary = chooseRecentTurnBoundary(surface, events, 3)
  assert.equal(boundary, 2, 'keeps exactly the three real turns and leaves the checkpoint in the compactable prefix')
  assert.equal(chooseRecentTurnRetention(surface, events, 3).retainTokens, 90)
})

test('the fallback sequence naturally exposes 2, then 1, then no candidate after each summary replaces older turns', () => {
  const { events, nodes } = buildLog(3)
  assert.equal(chooseRecentTurnBoundary(nodes, events, 3), null)
  assert.equal(chooseRecentTurnBoundary(nodes, events, 2), 4)
  assert.equal(chooseRecentTurnBoundary(nodes, events, 1), 7)
})

test('turnless / missing logs return null rather than inventing recent turns', () => {
  assert.equal(chooseRecentTurnBoundary([{ seq: 0, tokens: 1 }], [{ seq: 0, type: 'system/message' }], 1), null)
  assert.equal(chooseRecentTurnBoundary([], [], 1), null)
  assert.equal(chooseRecentTurnBoundary([{ seq: 0, tokens: 1 }, { seq: 1, tokens: 1 }], [], 1), null)
})

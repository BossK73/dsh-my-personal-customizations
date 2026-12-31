import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { apply } from '../index.js'

const anchor = join(process.env.DSH_INSTALL_DIR, 'package.json')
const basic = await import(pathToFileURL(createRequire(anchor).resolve('@deepseek-ai/dsh-compaction-basic')).href)
const proto = basic.BasicCompactionEngine.prototype

function buildLog(turnCount) {
  const events = [{ seq: 0, type: 'system/message', data: {} }]
  const nodes = [{ seq: 0, tokens: 100 }]
  let seq = 1
  for (let turn = 1; turn <= turnCount; turn += 1) {
    events.push({ seq: seq++, type: 'turn/start', data: { turn } })
    for (const type of ['user/message', 'assistant/message', 'tool/result']) {
      const data = type === 'user/message' ? { source: { kind: 'user' } }
        : type === 'assistant/message' ? { message: { content: [{ type: 'tool-call' }] } } : {}
      events.push({ seq, type, data })
      nodes.push({ seq, tokens: 10 }); seq += 1
    }
    events.push({ seq: seq++, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  }
  return { events, nodes, nextSeq: seq }
}

test('pressure compaction tries to keep 3 turns, then 2, and stops when below the current threshold', async () => {
  const state = buildLog(5)
  let nextSeq = state.nextSeq
  const calls = []
  const header = { config: { provider: 'test-provider', model: 'test-model', maxTokens: 0 } }
  const signal = new AbortController().signal
  const measure = () => ({ nodes: state.nodes.map(node => ({ ...node })), totalTokens: state.nodes.reduce((sum, node) => sum + node.tokens, 0), logRevision: 0 })
  const session = { async readEvents() { return state.events }, requestHeader() { return header }, surface: { replaceGeneration: 0, get nodes() { return state.nodes.map(node => node.seq) } }, eventAt(seq) { return state.events.find(event => event.seq === seq) }, deriveEventMessage(event) { return { role: event.type === 'assistant/message' ? 'assistant' : event.type === 'tool/result' ? 'tool' : 'user', content: [] } } }
  const agent = { session }
  const fake = Object.assign(Object.create(proto), {
    config: { thresholdRatio: 0.64, headroomTokens: 0, retainRatio: 0.16, maxTokens: 20000, summarizationProvider: '', summarizationModel: '', modelPolicies: [], maxOverflowRetries: 1, auto: true, summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 }, maxSummaryOmissions: 3, quoteBeforeSummary: true, includeFailedToolCalls: true, minSummaryTokens: 1, maxPressureFailures: 3, quoteRatio: 0.16, quoteTokens: 32768 }, pressureFailures: new Map(), routedBudgets() { return { quoteTokens: 0, quoteBeforeSummary: true, includeFailedToolCalls: true, maxSummaryOmissions: 3, toolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 } } },
    ctx: {
      tokenMeter: { measure },
      llm: { async resolveModelInfo() { return { context: { contextWindow: 300 }, defaultMaxTokens: 0 } } },
      get() { return undefined },
      logger: { info() {}, warn() {} },
    },
    async compactRange(start, end, owner, options, abortSignal) {
      const startIdx = state.nodes.findIndex(node => node.seq === start)
      const endIdx = state.nodes.findIndex(node => node.seq === end)
      calls.push({ start, end, startIdx, endIdx })
      assert.ok(startIdx >= 0 && endIdx >= startIdx)
      state.nodes.splice(startIdx, endIdx - startIdx + 1, { seq: nextSeq, tokens: 5 })
      state.events.push({ seq: nextSeq, type: 'user/message', data: { source: { kind: 'compact-checkpoint' } } })
      nextSeq += 1
      assert.equal(abortSignal, signal)
      return { shadowedRange: { start, end }, shadowedSeqs: [], shadowedTokenCount: 0 }
    },
  })
  const cleanups = []
  const ctx = {
    profileContext: { installAnchor: anchor },
    logger() { return { info() {} } },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose) },
  }
  await apply(ctx)
  try {
    await proto.compactIfNeeded.call(fake, agent, 'pressure', signal)
    assert.equal(calls.length, 2, 'keeping 3 still leaves 195 >= 192; the guard retries with 2 turns and succeeds')
    assert.equal(state.nodes.reduce((sum, node) => sum + node.tokens, 0), 165)
    // With 5 turns initially: k=3 range is turns 1-2; after it, k=2 range is the checkpoint + turn 3.
    assert.equal(calls[0].startIdx, 1)
    assert.equal(calls[1].startIdx, 1, 'the second attempt also starts after the protected system message')
    assert.ok(calls[0].endIdx >= calls[1].endIdx + 1, 'the boundary moved earlier so that only 2 recent turns remain verbatim')
    assert.equal(calls[0].endIdx, 6)
    assert.equal(calls[1].endIdx, 4)
  } finally {
    for (const dispose of cleanups.splice(0).reverse()) dispose()
  }
})

test('context-overflow recovery also falls back from 3 to 2 turns when keeping 3 is still over the threshold', async () => {
  const state = buildLog(5)
  let nextSeq = state.nextSeq
  const calls = []
  const header = { config: { provider: 'test-provider', model: 'test-model', maxTokens: 0 } }
  const signal = new AbortController().signal
  const measure = () => ({ nodes: state.nodes.map(node => ({ ...node })), totalTokens: state.nodes.reduce((sum, node) => sum + node.tokens, 0), logRevision: 0 })
  const session = {
    async readEvents() { return state.events }, requestHeader() { return header },
    surface: { replaceGeneration: 0, get nodes() { return state.nodes.map(node => node.seq) } },
    eventAt(seq) { return state.events.find(event => event.seq === seq) }, deriveEventMessage(event) { return { role: event.type === 'assistant/message' ? 'assistant' : event.type === 'tool/result' ? 'tool' : 'user', content: [] } },
  }
  const fake = Object.assign(Object.create(proto), {
    config: { thresholdRatio: 0.64, headroomTokens: 0, retainRatio: 0.16, maxTokens: 20000, summarizationProvider: '', summarizationModel: '', modelPolicies: [], maxOverflowRetries: 1, auto: true, summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 }, maxSummaryOmissions: 3, quoteBeforeSummary: true, includeFailedToolCalls: true, minSummaryTokens: 1, maxPressureFailures: 3, quoteRatio: 0.16, quoteTokens: 32768 }, pressureFailures: new Map(), routedBudgets() { return { quoteTokens: 0, quoteBeforeSummary: true, includeFailedToolCalls: true, maxSummaryOmissions: 3, toolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 } } },
    ctx: {
      tokenMeter: { measure },
      llm: { async resolveModelInfo() { return { context: { contextWindow: 300 }, defaultMaxTokens: 0 } } },
      get() { return undefined },
    },
    async compactRange(start, end, owner, options, abortSignal) {
      const startIdx = state.nodes.findIndex(node => node.seq === start)
      const endIdx = state.nodes.findIndex(node => node.seq === end)
      calls.push({ startIdx, endIdx })
      state.nodes.splice(startIdx, endIdx - startIdx + 1, { seq: nextSeq, tokens: 5 })
      state.events.push({ seq: nextSeq, type: 'user/message', data: { source: { kind: 'compact-checkpoint' } } })
      nextSeq += 1
      return { shadowedSeqs: [], shadowedTokenCount: 0 }
    },
  })
  const cleanups = []
  await apply({ profileContext: { installAnchor: anchor }, logger() { return { info() {} } }, effect(fn) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose) } })
  try {
    await proto.compactIfNeeded.call(fake, { session }, 'context-overflow', signal)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].endIdx, 6)
    assert.equal(calls[1].endIdx, 4)
  } finally {
    for (const dispose of cleanups.splice(0).reverse()) dispose()
  }
})

test('when even keeping one turn is too large, pressure falls through to full compaction', async () => {
  const state = buildLog(5)
  let nextSeq = state.nextSeq
  const calls = []
  const header = { config: { provider: 'test-provider', model: 'test-model', maxTokens: 0 } }
  const signal = new AbortController().signal
  const measure = () => ({ nodes: state.nodes.map(node => ({ ...node })), totalTokens: state.nodes.reduce((sum, node) => sum + node.tokens, 0), logRevision: 0 })
  const session = { async readEvents() { return state.events }, requestHeader() { return header }, surface: { replaceGeneration: 0, get nodes() { return state.nodes.map(node => node.seq) } }, eventAt(seq) { return state.events.find(event => event.seq === seq) }, deriveEventMessage(event) { return { role: event.type === 'assistant/message' ? 'assistant' : event.type === 'tool/result' ? 'tool' : 'user', content: [] } } }
  const agent = { session }
  const fake = Object.assign(Object.create(proto), {
    config: { thresholdRatio: 0.52, headroomTokens: 0, retainRatio: 0.16, maxTokens: 20000, summarizationProvider: '', summarizationModel: '', modelPolicies: [], maxOverflowRetries: 1, auto: true, summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 }, maxSummaryOmissions: 3, quoteBeforeSummary: true, includeFailedToolCalls: true, minSummaryTokens: 1, maxPressureFailures: 3, quoteRatio: 0.16, quoteTokens: 32768 }, pressureFailures: new Map(), routedBudgets() { return { quoteTokens: 0, quoteBeforeSummary: true, includeFailedToolCalls: true, maxSummaryOmissions: 3, toolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 } } },
    ctx: {
      tokenMeter: { measure },
      llm: { async resolveModelInfo() { return { context: { contextWindow: 250 }, defaultMaxTokens: 0 } } },
      get() { return undefined },
      logger: { info() {}, warn() {} },
    },
    async compactRange(start, end, owner, options, abortSignal) {
      const startIdx = state.nodes.findIndex(node => node.seq === start)
      const endIdx = state.nodes.findIndex(node => node.seq === end)
      calls.push({ start, end, startIdx, endIdx })
      assert.ok(startIdx >= 0 && endIdx >= startIdx)
      state.nodes.splice(startIdx, endIdx - startIdx + 1, { seq: nextSeq, tokens: 5 })
      state.events.push({ seq: nextSeq, type: 'user/message', data: { source: { kind: 'compact-checkpoint' } } })
      nextSeq += 1
      assert.equal(abortSignal, signal)
      return { shadowedRange: { start, end }, shadowedSeqs: [], shadowedTokenCount: 0 }
    },
  })
  const cleanups = []
  const ctx = {
    profileContext: { installAnchor: anchor },
    logger() { return { info() {} } },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose) },
  }
  await apply(ctx)
  try {
    await proto.compactIfNeeded.call(fake, agent, 'pressure', signal)
    assert.equal(calls.length, 4, '3 -> 2 -> 1 all remain >= 130, so the guard takes one full-compaction fallback attempt')
    assert.equal(calls[0].endIdx, 6)
    assert.equal(calls[1].endIdx, 4)
    assert.equal(calls[2].endIdx, 4)
    assert.equal(calls[3].endIdx, 4, 'the final pass uses the built-in zero-retention (full) selector')
    assert.equal(state.nodes.reduce((sum, node) => sum + node.tokens, 0), 105)
  } finally {
    for (const dispose of cleanups.splice(0).reverse()) dispose()
  }
})


/**
 * Recent-turn compaction guard (DSH Desktop).
 *
 * DSH compaction is token-budget based and its overflow and /compact paths
 * bypass retention entirely. This bundle plugs a turn-aware guard around the
 * installed BasicCompactionEngine without editing DSH files:
 *
 *   keep the last 3 complete user turns; if that cannot reduce enough, try 2;
 *   then 1; finally fall back to a full compaction.
 *
 * A turn boundary comes from turn/start and turn/end in the session log. The
 * boundary always leaves the whole turn (including every step/tool call) and
 * never uses a compaction checkpoint as a user turn. The guard is independent
 * from the PTC threshold bundle: it reads the current engine configuration
 * only to decide whether a compaction result is still above that threshold.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { RECENT_TURN_LIMIT, chooseRecentTurnRetention } from './lib/turn-policy.mjs'

export const name = 'compaction-recent-turns-guard'
export const inject = ['profileContext']

const GUARD_STATE = Symbol.for('@local/dsh-compaction-recent-turns-guard.state')

function messageOf(error) {
  const text = error instanceof Error ? error.message : String(error)
  return text.length > 500 ? text.slice(0, 499) + '…' : text
}

/** The compiled module is an ES module in the installed DSH tree. Resolve its
 * bare imports from the installation anchor, then expose the selected helpers
 * from the very same module source (a local copy must not import another copy
 * of the service classes). */
function exposeCompactionInternals(requireFromAnchor) {
  const entry = requireFromAnchor.resolve('@deepseek-ai/dsh-compaction-basic')
  const source = readFileSync(entry, 'utf8')
  const rewritten = source.replace(/(\bfrom\s*["'])([^"']+)(["'])/g, (whole, before, specifier, after) => {
    if (specifier.startsWith('node:')) return whole
    try { return before + pathToFileURL(requireFromAnchor.resolve(specifier)).href + after }
    catch { return whole }
  })
  const additions = [
    'selectCompactableRange', 'compactSurfaceRegion', 'resolveTargetPolicy',
    'resolveCompactSpec', 'assertNoActiveCompaction', 'TargetPressureConfigError',
  ]
  const augmented = rewritten + '\nexport { ' + additions.join(', ') + ' };\n'
  const url = 'data:text/javascript;base64,' + Buffer.from(augmented).toString('base64')
  return import(url)
}

function isRouted(session) {
  const config = session.requestHeader()?.config
  return !!(config && typeof config.provider === 'string' && config.provider.length > 0
    && typeof config.model === 'string' && config.model.length > 0)
}

export async function apply(ctx) {
  const anchor = ctx.profileContext?.installAnchor
  if (typeof anchor !== 'string' || anchor.length === 0) throw new Error('profileContext.installAnchor is unavailable')
  const requireFromAnchor = createRequire(anchor)
  const [basic, helpers, compaction] = await Promise.all([
    import(pathToFileURL(requireFromAnchor.resolve('@deepseek-ai/dsh-compaction-basic')).href),
    exposeCompactionInternals(requireFromAnchor),
    import(pathToFileURL(requireFromAnchor.resolve('@deepseek-ai/dsh-compaction')).href),
  ])
  const BasicCompactionEngine = basic.BasicCompactionEngine ?? basic.default
  if (typeof BasicCompactionEngine !== 'function' || !BasicCompactionEngine.prototype) throw new Error('BasicCompactionEngine is unavailable')
  const { selectCompactableRange, compactSurfaceRegion, resolveTargetPolicy, resolveCompactSpec, assertNoActiveCompaction, TargetPressureConfigError } = helpers
  const { ManualCompactionError } = compaction
  const logger = (() => { try { return ctx.logger('compaction-recent-turns-guard') } catch { return null } })()
  const proto = BasicCompactionEngine.prototype

  // A faster HMR generation may arrive before the old context's effect cleanup.
  try { proto[GUARD_STATE]?.restore?.() } catch { /* best effort */ }

  /**
   * Compact one selected range through the installed engine. DSH 0.4 routes
   * automatic pressure and overflow through compactRange(start, end, agent,
   * options, signal) and expects the routed budgets (quote/recent-dialogue
   * settings); older engines only expose compactRegion. Keep both working.
   */
  async function compactSelected(engine, agent, start, end, signal, options) {
    const session = agent.session
    if (typeof engine.compactRange === 'function') {
      const budget = typeof engine.routedBudgets === 'function' ? engine.routedBudgets(session) : {}
      return engine.compactRange(start, end, agent, {
        owner: 'current-turn',
        stability: 'whole-surface',
        ...budget,
        ...(options || {}),
      }, signal)
    }
    return engine.compactRegion(start, end, agent, signal)
  }

  async function recentRange(engine, session, measurement, keepTurns, header, keepUnread) {
    const events = await session.readEvents()
    if (header) measurement = engine.ctx.tokenMeter.measure(session, header)
    else measurement = engine.ctx.tokenMeter.measure(session)
    const choice = chooseRecentTurnRetention(measurement.nodes, events, keepTurns)
    if (choice === null) return null
    const range = selectCompactableRange(session, measurement, choice.retainTokens, keepUnread === true)
    if (range === null) return null
    const endIndex = measurement.nodes.findIndex(node => node.seq === range.end)
    if (endIndex < 0 || endIndex >= choice.boundaryIndex) return null
    return range
  }

  async function compactPressure(agent, header, signal, requireBelowThreshold) {
    const engine = this
    const target = header.config
    const policy = resolveTargetPolicy(engine.config, target)
    const meter = engine.ctx.tokenMeter
    let measurement = meter.measure(agent.session, header)
    const prune = engine.ctx.get('toolResultPruner')
    const info = await engine.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    assertNoActiveCompaction(agent.session, 'automatic pressure compaction')
    const targetKey = target.provider + '/' + target.model
    if (info.context === undefined) {
      throw new TargetPressureConfigError(targetKey,
        'compaction-basic: no context capacity for ' + targetKey + '; configure contextWindow on that adapter model')
    }
    const spec = resolveCompactSpec(policy, info.context.contextWindow, header.config.maxTokens ?? info.defaultMaxTokens ?? 0)
    if (measurement.totalTokens < spec.thresholdTokens) return null
    if (prune !== undefined) {
      prune.pruneSession(agent.session)
      measurement = meter.measure(agent.session, header)
    }
    if (measurement.totalTokens < spec.thresholdTokens) return null
    let result = null
    for (let keep = RECENT_TURN_LIMIT; keep >= 1; keep -= 1) {
      const range = await recentRange(engine, agent.session, measurement, keep, header, true)
      if (range === null) continue
      logger?.info?.('recent-turn guard: trying to keep the last ' + keep + ' turn(s)')
      result = await compactSelected(engine, agent, range.start, range.end, signal, {
        checkpointLimitTokens: spec.thresholdTokens - (measurement.totalTokens - range.tokens),
      })
      measurement = meter.measure(agent.session, header)
      if (measurement.totalTokens < spec.thresholdTokens) return result
    }
    const retries = Number.isInteger(spec.compactionRetries) ? spec.compactionRetries : 0
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const range = selectCompactableRange(agent.session, measurement, 0, false)
      if (range === null) {
        if (result === null && !requireBelowThreshold) return null
        throw new Error('no safe compaction range can reduce context below threshold '
          + '(' + measurement.totalTokens + ' estimated tokens >= threshold ' + spec.thresholdTokens + ')')
      }
      logger?.info?.('recent-turn guard: full compaction fallback attempt ' + (attempt + 1))
      result = await compactSelected(engine, agent, range.start, range.end, signal, null)
      measurement = meter.measure(agent.session, header)
      if (measurement.totalTokens < spec.thresholdTokens) return result
    }
    throw new Error('compaction still above threshold after ' + (spec.compactionRetries + 1) + ' compaction attempts '
      + '(' + measurement.totalTokens + ' estimated tokens >= threshold ' + spec.thresholdTokens + ')')
  }

  async function compactOverflow(agent, signal) {
    const engine = this
    const session = agent.session
    engine.ctx.get('toolResultPruner')?.pruneSession(session)
    let measurement = engine.ctx.tokenMeter.measure(session)
    const header = session.requestHeader()
    let thresholdTokens = null
    try {
      const target = header.config
      const policy = resolveTargetPolicy(engine.config, target)
      const info = await engine.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
      if (info.context !== undefined) {
        thresholdTokens = resolveCompactSpec(policy, info.context.contextWindow, header.config.maxTokens ?? info.defaultMaxTokens ?? 0).thresholdTokens
      }
    } catch (error) {
      if (signal.aborted) throw error
      // A missing capacity reading must not disable the original overflow recovery.
    }
    let result = null
    for (let keep = RECENT_TURN_LIMIT; keep >= 1; keep -= 1) {
      const range = await recentRange(engine, session, measurement, keep, undefined, false)
      if (range === null) continue
      logger?.info?.('recent-turn guard: overflow recovery tries to keep the last ' + keep + ' turn(s)')
      result = await compactSelected(engine, agent, range.start, range.end, signal, null)
      measurement = engine.ctx.tokenMeter.measure(session)
      if (thresholdTokens === null || measurement.totalTokens < thresholdTokens) return result
    }
    const range = selectCompactableRange(session, measurement, 0, false)
    if (range === null) return result
    logger?.info?.('recent-turn guard: overflow recovery uses a full compaction fallback')
    return compactSelected(engine, agent, range.start, range.end, signal, null)
  }

  async function compactNow(agent, signal, sourceCommandId) {
    const engine = this
    signal.throwIfAborted()
    try {
      return await agent.runMaintenance(async (agentSignal) => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        try {
          operationSignal.throwIfAborted()
          let measurement = engine.ctx.tokenMeter.measure(agent.session)
          let range = null
          for (let keep = RECENT_TURN_LIMIT; keep >= 1; keep -= 1) {
            range = await recentRange(engine, agent.session, measurement, keep, undefined, true)
            if (range !== null) break
          }
          if (range === null) range = selectCompactableRange(agent.session, measurement, 0, true)
          if (range === null) return null
          return await compactSurfaceRegion(engine.regionDependencies(), agent.session, range.start, range.end, agent,
            {
              owner: null, stability: 'selected-span',
              ...(typeof engine.routedBudgets === 'function' ? engine.routedBudgets(agent.session) : {}),
              ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
              flush: async () => { await engine.ctx.sessions.flush(agent.session) },
            }, operationSignal)
        } catch (error) {
          if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) {
            throw new ManualCompactionError('cancelled', 'manual compaction was cancelled', { cause: error })
          }
          operationSignal.throwIfAborted()
          throw error
        }
      })
    } catch (error) {
      throw new ManualCompactionError('busy', 'manual compaction requires an idle agent with no waking queued work', { cause: error })
    }
  }

  const originals = { compactIfNeeded: proto.compactIfNeeded, compactPressure: proto.compactPressure, compactNow: proto.compactNow }
  if (typeof originals.compactIfNeeded !== 'function' || typeof originals.compactPressure !== 'function' || typeof originals.compactNow !== 'function') {
    throw new Error('dsh-compaction-basic internals changed: expected compactIfNeeded, compactPressure and compactNow')
  }
  const wrappers = {
    compactPressure,
    compactIfNeeded(agent, trigger, signal) {
      if (trigger === 'context-overflow') {
        if (!isRouted(agent.session)) return null
        return compactOverflow.call(this, agent, signal)
      }
      return originals.compactIfNeeded.call(this, agent, trigger, signal)
    },
    compactNow,
  }
  const descriptors = {}
  for (const key of Object.keys(wrappers)) {
    descriptors[key] = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...descriptors[key], value: wrappers[key] })
  }
  const state = { restore() {
    for (const key of Object.keys(wrappers)) {
      if (proto[key] === wrappers[key]) Object.defineProperty(proto, key, descriptors[key])
    }
    if (proto[GUARD_STATE] === state) delete proto[GUARD_STATE]
  } }
  Object.defineProperty(proto, GUARD_STATE, { value: state, configurable: true, writable: true })
  ctx.effect(() => () => state.restore())
  logger?.info?.('recent-turn compaction guard installed (keep up to ' + RECENT_TURN_LIMIT + ' turns, then 2, 1, full)')
}

/**
 * Turn-boundary selection for the recent-turn compaction guard.
 *
 * A DSH turn starts at turn/start and includes every step, assistant message,
 * tool call/result, injected context and steering message until turn/end.
 * Compaction checkpoints are synthesised user-role messages: they are old
 * history and deliberately do not count as a recent user-submitted turn.
 */

export const RECENT_TURN_LIMIT = 3

/**
 * Find the surface index that starts the last `keepTurns` user turns.
 * The search only accepts a contiguous suffix of current surface nodes: earlier
 * nodes with a recycled turn label (e.g. a compaction checkpoint written in
 * the current turn) must not anchor the boundary. A null checkpoint label or
 * any turn-unassigned node stops the suffix search.
 *
 * @param nodes current priced surface nodes in positional head-to-tail order ({ seq, tokens })
 * @param events the session log in sequence order (turn/start, turn/end and surface events)
 * @param keepTurns how many recent turns must stay verbatim
 * @returns the boundary index (first node to keep), or null when that many turns
 *          cannot be kept while leaving an older range to compact
 */
export function chooseRecentTurnBoundary(nodes, events, keepTurns) {
  if (!Number.isInteger(keepTurns) || keepTurns < 1) return null
  if (!Array.isArray(nodes) || nodes.length < 2 || !Array.isArray(events)) return null
  const eventBySeq = new Map()
  for (const event of events) if (event && event.seq !== undefined) eventBySeq.set(event.seq, event)
  const nodeSeqs = new Set(nodes.map(node => node.seq))
  const labels = new Map()
  let activeTurn = null
  for (const event of events) {
    if (!event) continue
    if (event.type === 'turn/start') activeTurn = event.seq
    else if (event.type === 'turn/end') activeTurn = null
    if (!nodeSeqs.has(event.seq)) continue
    const checkpoint = event.type === 'user/message' && event.data?.source?.kind === 'compact-checkpoint'
    labels.set(event.seq, checkpoint ? null : activeTurn)
  }
  const firstEvent = eventBySeq.get(nodes[0]?.seq)
  const firstIdx = firstEvent?.type === 'system/message' ? 1 : 0
  const seen = new Set()
  let boundaryIdx = null
  for (let i = nodes.length - 1; i >= firstIdx; i -= 1) {
    const label = labels.get(nodes[i].seq)
    if (label === null || label === undefined) break
    if (!seen.has(label)) {
      if (seen.size >= keepTurns) { boundaryIdx = i + 1; break }
      seen.add(label)
    }
    boundaryIdx = i
  }
  if (seen.size < keepTurns || boundaryIdx === null || boundaryIdx <= firstIdx) return null
  return boundaryIdx
}

/**
 * The recent tail's exact token budget. Passing this to
 * selectCompactableRange makes its backward accumulation stop at our turn
 * boundary (it may back up slightly more to avoid splitting a tool pair).
 */
export function chooseRecentTurnRetention(nodes, events, keepTurns) {
  const boundaryIndex = chooseRecentTurnBoundary(nodes, events, keepTurns)
  if (boundaryIndex === null) return null
  let retainTokens = 0
  for (let i = boundaryIndex; i < nodes.length; i += 1) {
    const tokens = nodes[i].tokens
    if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0) retainTokens += tokens
  }
  return { boundaryIndex, retainTokens }
}

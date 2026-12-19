/** Pure helpers for the post-upgrade review-wrap compatibility check of DSH Plugin Update Watch. */

/**
 * Whether the served review client still exposes the DOM contract
 * dsh-review-wrap-default selects on: [data-changes-review] [data-review-tool="wrap"][aria-pressed="false"].
 * The client is minified, so the wrap attribute may quote its value with a backtick.
 * @param {string} text contents of the dsh-client-ui-deliverables client bundle
 */
export function analyzeReviewWrapMarkers(text) {
  const container = typeof text === 'string' && text.includes('data-changes-review')
  const wrap = typeof text === 'string' && /data-review-tool[^A-Za-z0-9]{0,16}wrap/.test(text)
  return { container, wrap, ok: container && wrap }
}

/** Read the current threshold from our preset-ptc override snapshot. */
export function extractPtcThresholdRatio(text) {
  if (typeof text !== 'string') return null
  const match = /(?:^|\n)\s*thresholdRatio:\s*([0-9]+(?:\.[0-9]+)?)\s*(?:#.*)?(?=\n|$)/.exec(text)
  if (!match) return null
  const value = Number(match[1])
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * Rebuild the PTC threshold bundle's cordis.patch.yml from the preset-ptc
 * definition shipped by the newly installed DSH. The shipped file is an
 * insertion patch; this turns its preset-ptc row into a top-level id override
 * (Loader config is whole replacement) and inserts our threshold into
 * compaction-basic.config. The text is transformed rather than reserialised so
 * !!js scalars and comments survive verbatim.
 * @param {string} defaultText shipped @deepseek-ai/dsh-web-app/presets/ptc.patch.yml text
 * @param {number} thresholdRatio threshold to set
 * @returns {string} a complete threshold-bundle cordis.patch.yml
 */
export function rebuildThresholdPatchFromShipped(defaultText, thresholdRatio) {
  if (typeof defaultText !== 'string') throw new TypeError('default preset patch text is required')
  if (!(Number.isFinite(thresholdRatio) && thresholdRatio > 0)) throw new TypeError('thresholdRatio must be positive')
  const lines = defaultText.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex(line => /^\s*- id: preset-ptc\s*$/.test(line))
  if (start < 0) throw new Error('shipped preset-ptc entry was not found')
  const indent = lines[start].match(/^\s*/)[0].length
  let end = start + 1
  while (end < lines.length) {
    const line = lines[end]
    if (line.trim() !== '' && line.match(/^\s*/)[0].length <= indent) break
    end += 1
  }
  let block = lines.slice(start, end).map(line => line.slice(indent)).join('\n')
  const blockLines = block.split('\n')
  const compaction = blockLines.findIndex(line => /^\s*- id: compaction-basic\s*$/.test(line))
  if (compaction < 0) throw new Error('shipped preset-ptc has no compaction-basic entry')
  const compactionIndent = blockLines[compaction].match(/^\s*/)[0].length
  let blockEnd = compaction + 1
  while (blockEnd < blockLines.length
    && (blockLines[blockEnd].trim() === '' || blockLines[blockEnd].match(/^\s*/)[0].length > compactionIndent)) blockEnd += 1
  if (!blockLines.slice(compaction, blockEnd).some(line => /name:\s*['"]?@deepseek-ai\/dsh-compaction-basic['"]?\s*$/.test(line))) {
    throw new Error('shipped preset-ptc compaction-basic has no dsh-compaction-basic name line')
  }
  const config = blockLines.findIndex((line, index) => index > compaction && index < blockEnd
    && line.match(/^\s*/)[0].length === compactionIndent + 2 && /^\s*config\s*:/.test(line))
  if (config >= 0) {
    let thresholdLine = -1
    for (let index = config + 1; index < blockEnd; index += 1) {
      if (blockLines[index].match(/^\s*/)[0].length === compactionIndent + 4 && /^\s*thresholdRatio\s*:/.test(blockLines[index])) { thresholdLine = index; break }
    }
    if (thresholdLine >= 0) blockLines[thresholdLine] = ' '.repeat(compactionIndent + 4) + 'thresholdRatio: ' + thresholdRatio
    else blockLines.splice(config + 1, 0, ' '.repeat(compactionIndent + 4) + 'thresholdRatio: ' + thresholdRatio)
  } else {
    blockLines.splice(blockEnd, 0, ' '.repeat(compactionIndent + 2) + 'config:', ' '.repeat(compactionIndent + 4) + 'thresholdRatio: ' + thresholdRatio)
  }
  block = blockLines.join('\n')
  const header = [
    '# DSH Desktop PTC preset override: thresholdRatio ' + thresholdRatio + '.',
    '# Rebuilt from the DSH shipped preset-ptc during upgrade maintenance.',
    '# The whole preset config is a Loader patch (config replaces wholesale).',
  ].join('\n')
  const self = '- insert:\n    - id: ptc-compaction-threshold\n      name: \'@local/dsh-ptc-compaction-threshold\''
  return header + '\n' + self + '\n' + block + '\n'
}

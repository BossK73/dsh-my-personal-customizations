import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeReviewWrapMarkers, extractPtcThresholdRatio, rebuildThresholdPatchFromShipped } from '../lib/maintenance.mjs'

test('review marker detection accepts the minified backtick form and reports missing attributes', () => {
  const good = '...,"data-changes-review":!0,..."data-review-tool":`split`,..."data-review-tool":`wrap`,onClick:()=>{}'
  assert.deepEqual(analyzeReviewWrapMarkers(good), { container: true, wrap: true, ok: true })
  assert.deepEqual(analyzeReviewWrapMarkers('<div data-changes-review></div>'), { container: true, wrap: false, ok: false })
  assert.deepEqual(analyzeReviewWrapMarkers('data-review-tool: "wrap"'), { container: false, wrap: true, ok: false })
  assert.equal(analyzeReviewWrapMarkers(null).ok, false)
})


const shippedPtc = [
  '# shipped comment',
  '- insert:',
  '    - id: preset-ptc',
  "      name: '@deepseek-ai/dsh-agent-preset'",
  '      config:',
  '        id: ptc',
  '        order: 3',
  '        plugins:',
  '          - id: tool-bash',
  "            disabled: !!js process.platform === 'win32'",
  '          - id: compaction',
  '            name: cordis:group',
  '            group: true',
  '            config:',
  '              - id: compaction-basic',
  "                name: '@deepseek-ai/dsh-compaction-basic'",
  '              - id: command-compact',
  "                name: '@deepseek-ai/dsh-command-compact'",
  '',
].join('\n')

test('rebuildThresholdPatchFromShipped turns the shipped insert into a threshold override and preserves !!js text', () => {
  const rebuilt = rebuildThresholdPatchFromShipped(shippedPtc, 0.65)
  assert.match(rebuilt, /^\s*- insert:\n {4}- id: ptc-compaction-threshold\n {6}name: '@local\/dsh-ptc-compaction-threshold'/m)
  assert.match(rebuilt, /^- id: preset-ptc\n {2}name: '@deepseek-ai\/dsh-agent-preset'\n {2}config:/m)
  assert.match(rebuilt, /- id: compaction-basic\n\s+name: '@deepseek-ai\/dsh-compaction-basic'\n\s+config:\n\s+thresholdRatio: 0\.65/)
  assert.ok(rebuilt.includes("disabled: !!js process.platform === 'win32'"), '!!js scalar survives')
  assert.ok(!rebuilt.includes('- insert:\n    - id: preset-ptc'), 'the old insert row is not kept as an insertion')
  assert.equal(extractPtcThresholdRatio(rebuilt), 0.65)
  assert.equal(extractPtcThresholdRatio(shippedPtc), null)
})

test('rebuildThresholdPatchFromShipped replaces an existing threshold instead of adding a duplicate', () => {
  const withConfig = shippedPtc.replace(
    "                name: '@deepseek-ai/dsh-compaction-basic'\n",
    "                name: '@deepseek-ai/dsh-compaction-basic'\n                config:\n                  thresholdRatio: 0.8\n                  other: 7\n",
  )
  const rebuilt = rebuildThresholdPatchFromShipped(withConfig, 0.55)
  assert.equal((rebuilt.match(/thresholdRatio:/g) || []).length, 1)
  assert.ok(rebuilt.includes('thresholdRatio: 0.55'))
  assert.ok(rebuilt.includes('other: 7'))
})

test('rebuildThresholdPatchFromShipped refuses a shipped preset without compaction-basic', () => {
  assert.throws(() => rebuildThresholdPatchFromShipped('- insert:\n    - id: preset-ptc\n      config:\n        plugins: []\n', 0.65), /compaction-basic/)
  assert.throws(() => rebuildThresholdPatchFromShipped('- insert: []\n', 0.65), /preset-ptc/)
})

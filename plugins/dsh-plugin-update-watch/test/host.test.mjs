import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { rebuildThresholdPatchFromShipped } from '../lib/maintenance.mjs'

globalThis.__dshTestRuntime = '0.3.0-rc.1'
const plugin = await import('../index.js')
const hmrContext = new AsyncLocalStorage()
const originalFetch = globalThis.fetch
let activeFetch = null
globalThis.fetch = (input, init) => activeFetch === null ? originalFetch(input, init) : activeFetch(input, init)

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const registry = (name, extra = {}) => ({
  name, version: '1.0.0', enabled: true, installed: true, availability: 'profile',
  update: 'registry', source: name + '@1.0.0', ...extra,
})
const noEngine = extra => manifest => ({ ...manifest, ...extra })
const manifest = (name, version, extra = {}) => ({
  name, version, engines: { dsh: '*' }, dsh: { bundle: { patch: './cordis.patch.yml' } }, ...extra,
})
const packument = (name, versions) => ({ name, versions: Object.fromEntries(versions.map(v => [v.version, v])) })
const REVIEW_WRAP = {
  name: '@local/dsh-review-wrap-default', version: '1.0.0', enabled: true, installed: true,
  availability: 'profile', source: 'link:C:/tmp/dsh-review-wrap-default',
  rows: [{ rowId: 'review-wrap-default', moduleName: '@local/dsh-review-wrap-default', entryId: 'include:review-wrap-default' }],
}
const REVIEW_CLIENT_TEXT = 'const b = { "data-changes-review": true, "data-review-tool": `wrap` }\n'
const REGISTRY = { registry: 'https://registry.test/', fallbackRegistries: [], resolved: null }

function ptcConfig(runtime, threshold = false) {
  const compaction = { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' }
  if (threshold) compaction.config = { thresholdRatio: 0.65 }
  const plugins = [
    { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'You are a coding agent.' } },
    { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: { __jsExpr: "process.platform === 'win32'" } },
    { id: 'compaction', name: 'cordis:group', group: true, config: [compaction] },
  ]
  if (runtime === '0.3.0-rc.2') plugins.push({ id: 'tool-new', name: '@deepseek-ai/dsh-tool-new' })
  return { id: 'ptc', order: 3, plugins }
}

const stateFileOf = dir => join(dir, '.plugin-update-watch', 'state.json')
async function readState(dir) {
  try { return JSON.parse(await readFile(stateFileOf(dir), 'utf8')) } catch { return null }
}
async function waitFor(check, timeout = 8000) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const value = await check()
    if (value) return value
    await sleep(30)
  }
  throw new Error('timed out waiting for state')
}
async function poke(fixture) {
  const route = fixture.routes.find(route => route.path.endsWith('.state'))
  const response = await route.fetch(new Request('http://localhost/api/plugin-update-watch.state'))
  return response.json()
}

function writeReviewClientFixture(dir, text) {
  const pkgDir = join(dir, 'node_modules', '@deepseek-ai', 'dsh-client-ui-deliverables')
  mkdirSync(join(pkgDir, 'lib'), { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-client-ui-deliverables',
    exports: { './client': { types: './lib/types.d.ts', default: './lib/client.js' }, './package.json': './package.json' },
  }))
  writeFileSync(join(pkgDir, 'lib', 'client.js'), text)
}

function makeCtx(dir, dataset, options = {}) {
  const anchor = join(dir, 'install-anchor.json')
  writeFileSync(anchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: globalThis.__dshTestRuntime }))
  writeReviewClientFixture(dir, options.reviewClientText ?? REVIEW_CLIENT_TEXT)
  const routes = []
  const cleanups = []
  const calls = { listBundles: 0, fetches: [], listVersionsOriginal: 0 }
  const listeners = new Map()
  const editorState = {
    calls: 0,
    current: structuredClone(options.currentPtc ?? ptcConfig(globalThis.__dshTestRuntime, true)),
    pwsh: structuredClone(options.currentPwsh ?? { maxOutputBytes: 8000 }),
    inherited: null,
  }
  const configEditor = options.noEditor ? undefined : {
    entries() {
      return [
        { options: { id: 'preset-ptc', config: editorState.current } },
        { options: { id: 'pwsh-sandbox', config: editorState.pwsh } },
      ]
    },
    async edit(entry, change) {
      if (hmrContext.getStore() === true) throw new Error('HMR transactions cannot be nested')
      editorState.calls += 1
      const inherited = structuredClone(options.inheritedPtc ?? ptcConfig(globalThis.__dshTestRuntime))
      editorState.inherited = inherited
      const next = change(structuredClone(entry.options.config), inherited)
      editorState.current = next
      entry.options.config = next
    },
  }
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input))
    const name = decodeURIComponent(url.pathname.replace(/^\//, ''))
    calls.fetches.push(name)
    if (options.failFetch && options.failFetch(name)) throw new Error('network down')
    const doc = dataset.packuments[name]
    if (doc === undefined) return { ok: false, status: 404, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => doc }
  }
  const previousFetch = activeFetch
  activeFetch = fetchImpl
  const ctx = {
    profileContext: { name: 'desktop', dir, installAnchor: anchor },
    pluginManager: {
      async listBundles() { calls.listBundles += 1; return dataset.bundles },
      ...(typeof options.listPlugins === 'function' ? { async listPlugins() { return options.listPlugins(dataset) } } : {}),
      async listVersions(name) {
        calls.listVersionsOriginal += 1
        if (typeof options.originalListVersions === 'function') return options.originalListVersions(name)
        return { status: 'refused', problem: 'not-updatable', reason: 'test original fallback', attempts: [] }
      },
      versionListLimit: 20,
      registries() { return dataset.registry ?? REGISTRY },
      listVersionExemptions() { return { exemptions: dataset.exemptions ?? {}, warnings: [] } },
    },
    connection: { fetch: { register(route) { routes.push(route); return async () => {} } } },
    get(name) { return name === 'configEditor' ? configEditor : undefined },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(listener)
      return () => listeners.get(name)?.delete(listener)
    },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose); return dispose },
    logger() { return { info() {}, warn() {}, error() {} } },
  }
  return {
    ctx, routes, calls, editor: editorState, dataset,
    emit(name, payload) { for (const listener of listeners.get(name) ?? []) listener(payload) },
    dispose() {
      for (const dispose of cleanups.splice(0)) dispose()
      if (activeFetch === fetchImpl) activeFetch = previousFetch
    },
  }
}

test('first start: fast parallel registry lookup, config summary, review-wrap check, routes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [
      registry('good'),
      registry('blocked', { error: { code: 'incompatible-version', incompatible: [{ name: 'blocked', version: '1.0.0', runtimeVersion: '0.3.0-rc.1', requirements: { 'engines.dsh': '^0.2.0' } }] } }),
      registry('current'),
      registry('fail'),
      { name: 'local-one', version: '1.0.0', enabled: true, installed: true, availability: 'profile', source: 'link:C:/tmp/local-one' },
      REVIEW_WRAP,
      { name: 'shipped', version: '0.3.0-rc.1', installed: false, enabled: true, availability: 'installation', official: true },
    ],
    packuments: {
      good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]),
      blocked: packument('blocked', [manifest('blocked', '1.0.0')]),
      current: packument('current', [manifest('current', '1.0.0')]),
    },
    failFetch: name => name === 'fail',
  }
  const fixture = makeCtx(dir, dataset, {
    originalListVersions: name => name === 'fail'
      ? { status: 'refused', problem: 'not-found', reason: 'pnpm could not find fail', attempts: [] }
      : { status: 'listed', installed: '1.0.0', registry: 'https://registry.test/', attempts: [], versions: [], omitted: 0 },
  })
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    assert.equal(fixture.routes.length, 4)
    assert.deepEqual(fixture.routes.map(route => route.path).sort(), ['/api/plugin-update-watch.check', '/api/plugin-update-watch.ignore', '/api/plugin-update-watch.state', '/api/plugin-update-watch.unignore'])
    const firstPoll = await poke(fixture)
    assert.equal(firstPoll.checking, true)
    assert.equal(firstPoll.checkingTrigger, 'first-run')
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(state.schema, 1)
    assert.equal(state.runtimeVersion, '0.3.0-rc.1')
    assert.equal(state.check.trigger, 'first-run')
    assert.equal(state.check.ok, false)
    assert.deepEqual(state.check.summary, { updates: 1, blocked: 1, failed: 1, current: 1, skipped: 2 })
    assert.deepEqual(fixture.calls.fetches.sort(), ['blocked', 'current', 'fail', 'good'])
    assert.ok(state.check.timings && state.check.timings.totalMs >= 0)
    assert.deepEqual(state.check.listVersionsHook, { ok: true, detail: null })
    const byName = Object.fromEntries(state.check.findings.map(finding => [finding.name, finding]))
    assert.equal(byName.good.candidate, '1.1.0')
    assert.equal(byName.blocked.blocked, true)
    assert.equal(byName.blocked.candidate, null)
    assert.equal(byName.fail.failure.problem, 'not-found', 'after the fast lookup failed the original pnpm path supplied the result')
    assert.equal(fixture.calls.listVersionsOriginal, 1, 'only the failed fast lookup fell back to pnpm')
    assert.equal(byName['local-one'].kind, 'local')
    assert.equal(byName.shipped, undefined)
    assert.equal(state.check.findings[0].name, 'good')
    const maintenance = state.upgradeMaintenance
    assert.equal(maintenance.runtimeVersion, '0.3.0-rc.1')
    assert.equal(maintenance.ok, true)
    assert.deepEqual(maintenance.listVersionsHook, { ok: true, detail: null })
    assert.deepEqual(maintenance.reviewWrap, { ok: true, code: 'ok', detail: null })
    assert.deepEqual(state.check.settings, { thresholdRatio: 0.65, maxOutputBytes: 8000, error: null })
    assert.equal(fixture.editor.calls, 0, 'update-watch no longer rewrites the preset config')
    assert.equal(fixture.editor.current.plugins.find(plugin => plugin.id === 'compaction').config[0].config.thresholdRatio, 0.65)
    assert.equal(fixture.editor.current.plugins.find(plugin => plugin.id === 'tool-bash').disabled.__jsExpr, "process.platform === 'win32'")
    const payload = await (await fixture.routes.find(route => route.path.endsWith('.state')).fetch(new Request('http://localhost/api/plugin-update-watch.state'))).json()
    assert.equal(payload.state.check.id, state.check.id)
    assert.equal(payload.state.upgradeMaintenance.ok, true)
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('every startup checks again; a runtime change runs upgrade maintenance exactly once; manual recheck does not repeat it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), registry('other'), REVIEW_WRAP],
    packuments: {
      good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]),
      other: packument('other', [manifest('other', '1.0.0'), manifest('other', '1.1.0', { engines: { dsh: '^0.2.0' } })]),
    },
  }
  const first = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(first.ctx))
    await poke(first)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(state.check.trigger, 'first-run')
    assert.equal(state.check.ok, true)
    assert.equal(state.check.summary.updates, 1)
    assert.equal(state.check.summary.current, 1)
    first.dispose()

    const second = makeCtx(dir, dataset)
    await hmrContext.run(true, () => plugin.apply(second.ctx))
    assert.equal((await poke(second)).checking, true)
    const again = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== state.check.id ? value : null })
    assert.equal(again.check.trigger, 'startup')
    assert.equal(again.check.summary.updates, 1)
    assert.equal(again.check.timings.reused, true, 'unchanged plugin set reuses the last findings')
    assert.equal(second.calls.fetches.length, 0, 'the unchanged fast path does not call the npm registry again')
    assert.equal(second.editor.calls, 0, 'maintenance is not repeated on a same-runtime startup')
    second.dispose()

    globalThis.__dshTestRuntime = '0.3.0-rc.2'
    const upgraded = makeCtx(dir, dataset)
    await hmrContext.run(true, () => plugin.apply(upgraded.ctx))
    await poke(upgraded)
    const changed = await waitFor(async () => { const value = await readState(dir); return value && value.runtimeVersion === '0.3.0-rc.2' ? value : null })
    assert.equal(changed.check.trigger, 'runtime-change')
    assert.equal(changed.upgradeMaintenance.runtimeVersion, '0.3.0-rc.2')
    assert.equal(changed.upgradeMaintenance.ok, true)
    assert.equal(upgraded.editor.calls, 0, 'maintenance does not edit configuration')
    assert.equal(changed.check.settings.thresholdRatio, 0.65)
    upgraded.dispose()

    const afterUpgrade = makeCtx(dir, dataset)
    await hmrContext.run(true, () => plugin.apply(afterUpgrade.ctx))
    await poke(afterUpgrade)
    const later = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== changed.check.id ? value : null })
    assert.equal(later.check.trigger, 'startup')
    assert.equal(afterUpgrade.editor.calls, 0, 'maintenance is gone after its one upgrade run')
    afterUpgrade.dispose()

    const manual = makeCtx(dir, dataset)
    await hmrContext.run(true, () => plugin.apply(manual.ctx))
    await poke(manual)
    const beforeManual = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== later.check.id ? value : null })
    const route = manual.routes.find(route => route.path.endsWith('.check'))
    const response = await route.fetch(new Request('http://localhost/api/plugin-update-watch.check', { method: 'POST' }))
    assert.equal(response.status, 200)
    const checked = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== beforeManual.check.id ? value : null })
    assert.equal(checked.check.trigger, 'manual')
    assert.equal(manual.editor.calls, 0)
    manual.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a failed check retries on the next startup; a config-setting read error is reported without blocking the check', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.5.0'
  const dataset = {
    bundles: [registry('good'), REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0')]) },
  }
  let fail = true
  const first = makeCtx(dir, dataset, { failFetch: () => fail, noEditor: true })
  try {
    await hmrContext.run(true, () => plugin.apply(first.ctx))
    await poke(first)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(state.check.ok, false)
    assert.equal(state.check.trigger, 'first-run')
    assert.match(state.check.settings.error, /configEditor/)
    assert.equal(state.check.settings.thresholdRatio, null)
    first.dispose()

    fail = false
    const retry = makeCtx(dir, dataset)
    await hmrContext.run(true, () => plugin.apply(retry.ctx))
    await poke(retry)
    const checked = await waitFor(async () => { const value = await readState(dir); return value && value.check.ok === true ? value : null })
    assert.equal(checked.check.trigger, 'startup')
    assert.equal(checked.check.summary.current, 1)
    assert.equal(checked.check.settings.error, null)
    assert.equal(retry.editor.calls, 0, 'settings are read-only; update-watch never edits them')
    retry.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('missing review-UI markers are reported; same-runtime startup checks continue without repeating maintenance', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0')]) },
  }
  const first = makeCtx(dir, dataset, { reviewClientText: '<div data-changes-review></div>' })
  try {
    await hmrContext.run(true, () => plugin.apply(first.ctx))
    await poke(first)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(state.upgradeMaintenance.reviewWrap.ok, false)
    assert.equal(state.upgradeMaintenance.reviewWrap.code, 'markers-missing')
    assert.ok(state.upgradeMaintenance.reviewWrap.detail.includes('wrap=false'))
    assert.equal(state.upgradeMaintenance.ok, false)
    assert.equal(state.check.ok, true)
    first.dispose()

    const again = makeCtx(dir, dataset)
    await hmrContext.run(true, () => plugin.apply(again.ctx))
    await poke(again)
    const checked = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== state.check.id ? value : null })
    assert.equal(checked.check.trigger, 'startup')
    assert.equal(again.editor.calls, 0)
    assert.equal(checked.upgradeMaintenance.runtimeVersion, '0.3.0-rc.1')
    again.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a live plugin-manager change triggers a fresh check showing a new incompatible plugin and later clearing it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const good = registry('good')
  const dataset = {
    bundles: [good, REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0')]) },
  }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(initial.check.summary.blocked, 0)

    dataset.packuments['new-bad'] = packument('new-bad', [manifest('new-bad', '1.0.0')])
    dataset.bundles = [good, REVIEW_WRAP, registry('new-bad', { error: { code: 'incompatible-version', incompatible: [{ name: 'new-bad', version: '1.0.0', runtimeVersion: '0.3.0-rc.1', requirements: { 'engines.dsh': '^0.1.0' } }] } })]
    fixture.emit('plugin-manager/changed', { reason: 'install' })
    const afterInstall = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null })
    assert.equal(afterInstall.check.trigger, 'plugin-change')
    assert.equal(afterInstall.check.summary.blocked, 1)
    assert.equal(afterInstall.check.findings.find(finding => finding.name === 'new-bad').blocked, true)

    dataset.bundles = [good, REVIEW_WRAP]
    fixture.emit('plugin-manager/changed', { reason: 'remove' })
    const afterRemove = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== afterInstall.check.id ? value : null })
    assert.equal(afterRemove.check.summary.blocked, 0)
    fixture.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the check records whether the Windows PowerShell 5.1 syntax precheck bundle is enabled and updates on a plugin change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const syntaxBundle = {
    name: '@local/dsh-windows-powershell-5.1-syntax-precheck', version: '1.0.0', enabled: true, installed: true,
    availability: 'profile', source: 'link:C:/tmp/dsh-windows-powershell-5.1-syntax-precheck',
    rows: [{ rowId: 'windows-powershell-5.1-syntax-precheck', moduleName: '@local/dsh-windows-powershell-5.1-syntax-precheck', entryId: 'include:windows-powershell-5.1-syntax-precheck' }],
  }
  const dataset = { bundles: [registry('good'), REVIEW_WRAP, syntaxBundle], packuments: { good: packument('good', [manifest('good', '1.0.0')]) } }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(initial.check.syntaxPrecheckEnabled, true, 'enabled + live rows is recorded as enabled')
    syntaxBundle.enabled = false
    fixture.emit('plugin-manager/changed', { reason: 'set_bundle' })
    const after = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null })
    assert.equal(after.check.syntaxPrecheckEnabled, false, 'a fresh check sees the disabled bundle')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
test('the check records whether the recent-turn compaction guard bundle is enabled and updates on a plugin change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const guardBundle = {
    name: '@local/dsh-compaction-recent-turns-guard', version: '1.0.0', enabled: true, installed: true,
    availability: 'profile', source: 'link:C:/tmp/dsh-compaction-recent-turns-guard',
    rows: [{ rowId: 'compaction-recent-turns-guard', moduleName: '@local/dsh-compaction-recent-turns-guard', entryId: 'include:compaction-recent-turns-guard' }],
  }
  const dataset = { bundles: [registry('good'), REVIEW_WRAP, guardBundle], packuments: { good: packument('good', [manifest('good', '1.0.0')]) } }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(initial.check.recentTurnsGuardEnabled, true, 'enabled + live rows is recorded as enabled')
    guardBundle.enabled = false
    fixture.emit('plugin-manager/changed', { reason: 'set_bundle' })
    const after = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null })
    assert.equal(after.check.recentTurnsGuardEnabled, false, 'a fresh check sees the disabled bundle')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
test('the check records whether the on-demand zword control bundle is enabled and updates on a plugin change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const zwordBundle = {
    name: '@local/dsh-zword-control', version: '1.0.0', enabled: true, installed: true,
    availability: 'profile', source: 'link:C:/tmp/dsh-zword-control',
    rows: [{ rowId: 'zword-control', moduleName: '@local/dsh-zword-control', entryId: 'include:zword-control' }],
  }
  const dataset = { bundles: [registry('good'), REVIEW_WRAP, zwordBundle], packuments: { good: packument('good', [manifest('good', '1.0.0')]) } }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(initial.check.zwordControlEnabled, true, 'enabled + live rows is recorded as enabled')
    zwordBundle.enabled = false
    fixture.emit('plugin-manager/changed', { reason: 'set_bundle' })
    const after = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null })
    assert.equal(after.check.zwordControlEnabled, false, 'a fresh check sees the disabled bundle')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
test('check.settings reads current threshold/maxOutput and falls back to DSH defaults without tuning', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = { bundles: [registry('good'), REVIEW_WRAP], packuments: { good: packument('good', [manifest('good', '1.0.0')]) } }
  const fixture = makeCtx(dir, dataset, { currentPtc: ptcConfig('0.3.0-rc.1'), currentPwsh: {} })
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.deepEqual(initial.check.settings, { thresholdRatio: 0.9, maxOutputBytes: 64000, error: null })
    fixture.editor.current.plugins.find(plugin => plugin.id === 'compaction').config[0].config = { thresholdRatio: 0.65 }
    fixture.editor.pwsh.maxOutputBytes = 8000
    fixture.emit('plugin-manager/changed', { reason: 'set_bundle' })
    const tuned = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null })
    assert.deepEqual(tuned.check.settings, { thresholdRatio: 0.65, maxOutputBytes: 8000, error: null })
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
test('the fingerprint poller notices a change made outside Plugin Manager events', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0')]) },
  }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    dataset.bundles = [registry('good', { enabled: false }), REVIEW_WRAP]
    const changed = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null }, 8000)
    assert.equal(changed.check.trigger, 'plugin-change')
    assert.equal(changed.check.findings.find(finding => finding.name === 'good').enabled, false)
    fixture.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ignore is persisted for compatible updates only, survives startup checks, and resets on the next runtime', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), registry('bad'), REVIEW_WRAP],
    packuments: {
      good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]),
      bad: packument('bad', [manifest('bad', '1.0.0')]),
    },
  }
  dataset.bundles[1] = registry('bad', { error: { code: 'incompatible-version', incompatible: [{ name: 'bad', version: '1.0.0', runtimeVersion: '0.3.0-rc.1', requirements: { 'engines.dsh': '^0.1.0' } }] } })
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    const ignoreRoute = fixture.routes.find(route => route.path.endsWith('.ignore'))
    const request = name => ignoreRoute.fetch(new Request('http://localhost/api/plugin-update-watch.ignore', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }),
    }))
    const refused = await request('bad')
    assert.equal(refused.status, 400, 'blocked findings cannot be ignored')
    const ignored = await request('good')
    assert.equal(ignored.status, 200)
    const afterIgnore = await readState(dir)
    assert.deepEqual(afterIgnore.ignoredUpdates, { runtimeVersion: '0.3.0-rc.1', names: ['good'] })
    fixture.dispose()

    const restarted = makeCtx(dir, dataset)
    await hmrContext.run(true, () => plugin.apply(restarted.ctx))
    await poke(restarted)
    const still = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null })
    assert.equal(still.check.trigger, 'startup')
    assert.deepEqual(still.ignoredUpdates, { runtimeVersion: '0.3.0-rc.1', names: ['good'] })
    restarted.dispose()

    globalThis.__dshTestRuntime = '0.3.0-rc.2'
    const upgraded = makeCtx(dir, dataset)
    await hmrContext.run(true, () => plugin.apply(upgraded.ctx))
    await poke(upgraded)
    const cleared = await waitFor(async () => { const value = await readState(dir); return value && value.runtimeVersion === '0.3.0-rc.2' ? value : null })
    assert.equal(cleared.ignoredUpdates, null)
    upgraded.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('unignore removes the name, restores the update finding, and rejects names that are not ignored', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]) },
  }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    const post = (suffix, name) => fixture.routes.find(route => route.path.endsWith(suffix)).fetch(new Request('http://localhost/api/plugin-update-watch' + suffix, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }),
    }))
    assert.equal((await post('.ignore', 'good')).status, 200)
    assert.deepEqual((await readState(dir)).ignoredUpdates, { runtimeVersion: '0.3.0-rc.1', names: ['good'] })
    assert.equal((await post('.unignore', 'missing')).status, 404)
    assert.equal((await post('.unignore', 'good')).status, 200)
    assert.equal((await readState(dir)).ignoredUpdates, null)
    const findings = (await readState(dir)).check.findings
    assert.equal(findings.find(finding => finding.name === 'good').candidate, '1.1.0', 'the update becomes actionable again')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
test('the Host watcher is inert outside the DSH Desktop profile', async () => {
  let touched = false
  const guard = new Proxy({ profileContext: { name: 'web' } }, {
    get(target, key) {
      if (key === 'profileContext') return target.profileContext
      touched = true
      throw new Error('unexpected context access: ' + String(key))
    },
  })
  await plugin.apply(guard)
  assert.equal(touched, false)
})

test('manual listVersions uses DSH original pnpm path; the post-refresh check reads current state fresh', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]) },
  }
  const originalResult = {
    status: 'listed', installed: '1.0.0', registry: 'https://registry.test/', attempts: [], omitted: 0,
    versions: [{ version: '1.1.0', bundle: true, tags: [], prerelease: false }],
  }
  let originalCalls = 0
  const fixture = makeCtx(dir, dataset, {
    originalListVersions: name => {
      originalCalls += 1
      return name === 'good' ? originalResult : { status: 'refused', problem: 'not-updatable', reason: 'not for this test', attempts: [] }
    },
  })
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    assert.equal(originalCalls, 0)
    const list = await fixture.ctx.pluginManager.listVersions('good', {})
    assert.equal(originalCalls, 1, 'a manual Refresh call goes to the original pnpm-backed listVersions')
    assert.equal(list, originalResult, 'the original PluginVersionList is returned untouched')
    assert.equal(fixture.calls.fetches.length, 0, 'manual Refresh does not use the fast packument fetch')
    const revealed = await waitFor(async () => {
      const value = await readState(dir)
      return value && value.check && value.check.trigger === 'manual' ? value : null
    })
    assert.equal(revealed.check.summary.updates, 1)
    assert.equal(revealed.check.findings.find(finding => finding.name === 'good').candidate, '1.1.0')
    assert.equal(originalCalls, 1, 'the post-refresh check does not call pnpm again')
    assert.deepEqual(fixture.calls.fetches, ['good'], 'the post-refresh check uses a fresh fast lookup based on the current listBundles')
    assert.equal(revealed.check.timings.reused, undefined, 'the post-refresh check starts explicitly')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
test('a plugin version change during manual Refresh is not overwritten by stale listVersions results', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]) },
  }
  const fixture = makeCtx(dir, dataset, {
    originalListVersions: name => {
      // A plugin-related change lands between the manual listVersions response and our result check.
      if (name === 'good') dataset.bundles[0].version = '2.0.0'
      return name === 'good' ? {
        status: 'listed', installed: '1.0.0', registry: 'https://registry.test/', attempts: [], omitted: 0,
        versions: [{ version: '1.1.0', bundle: true, tags: [], prerelease: false }],
      } : { status: 'refused', problem: 'not-updatable', reason: 'not for this test', attempts: [] }
    },
  })
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    await fixture.ctx.pluginManager.listVersions('good', {})
    const fresh = await waitFor(async () => {
      const value = await readState(dir)
      return value && value.check.id !== initial.check.id && value.check.trigger === 'manual' ? value : null
    })
    const finding = fresh.check.findings.find(item => item.name === 'good')
    assert.equal(finding.version, '2.0.0')
    assert.equal(finding.candidate, null, 'the stale 1.1.0 candidate from before the change is not shown')
    assert.equal(fresh.check.summary.updates, 0)
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
test('listBundles fills review-wrap display meta from its new locale files when DSH metadata has no title yet', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const reviewDir = join(dir, 'review-wrap-default')
  mkdirSync(join(reviewDir, 'locale'), { recursive: true })
  writeFileSync(join(reviewDir, 'locale', 'zh.json'), JSON.stringify({ meta: { title: '变更评审预览换行', description: '适用 profile：desktop、web。测试简述。' } }))
  writeFileSync(join(reviewDir, 'locale', 'en.json'), JSON.stringify({ meta: { title: 'Review preview line wrap', description: 'Profiles: desktop, web. Test description.' } }))
  const dataset = {
    bundles: [{ ...REVIEW_WRAP, source: 'link:' + reviewDir }, registry('good')],
    packuments: { good: packument('good', [manifest('good', '1.0.0')]) },
  }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    const bundles = await fixture.ctx.pluginManager.listBundles()
    const review = bundles.find(item => item.name === REVIEW_WRAP.name)
    assert.deepEqual(review.meta.title, { en: 'Review preview line wrap', zh: '变更评审预览换行' })
    assert.equal(review.meta.description.zh, '适用 profile：desktop、web。测试简述。')
    assert.equal(review.meta.description.en, 'Profiles: desktop, web. Test description.')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('listVersions exposes immediate Refresh progress before the manual check starts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), registry('other'), REVIEW_WRAP],
    packuments: {
      good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]),
      other: packument('other', [manifest('other', '1.0.0')]),
    },
  }
  const fixture = makeCtx(dir, dataset, {
    originalListVersions: name => ({
      status: 'listed', installed: '1.0.0', registry: 'https://registry.test/', attempts: [], omitted: 0,
      versions: name === 'good' ? [{ version: '1.1.0', bundle: true, tags: [], prerelease: false }] : [],
    }),
  })
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    const stateRoute = fixture.routes.find(route => route.path.endsWith('.state'))
    const snap = async () => await (await stateRoute.fetch(new Request('http://localhost/api/plugin-update-watch.state'))).json()
    const pending = fixture.ctx.pluginManager.listVersions('good', {})
    const during = await snap()
    assert.equal(during.checking, true, 'clicking Refresh shows checking immediately')
    assert.equal(during.checkingTrigger, 'manual')
    assert.equal(during.checkingPhase, 'refresh')
    assert.equal(during.checkingDone, 0)
    const list = await pending
    assert.equal(list.status, 'listed')
    const mid = await snap()
    assert.equal(mid.checking, true)
    assert.equal(mid.checkingPhase, 'refresh')
    assert.equal(mid.checkingDone, 1, 'progress counts each listVersions result')
    assert.equal(mid.checkingTotal, 2)
    const list2 = await fixture.ctx.pluginManager.listVersions('other', {})
    assert.equal(list2.status, 'listed')
    assert.equal(fixture.calls.listVersionsOriginal, 2, 'both manual calls use the original pnpm-backed path')
    const after = await waitFor(async () => {
      const value = await readState(dir)
      return value && value.check.id !== initial.check.id && value.check.trigger === 'manual' ? value : null
    }, 5000)
    assert.equal(after.check.summary.updates, 1)
    assert.equal((await snap()).checking, false)
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a per-plugin network failure is an explicit unknown with a short category', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), registry('flaky'), REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]) },
  }
  const fixture = makeCtx(dir, dataset, {
    failFetch: name => name === 'flaky',
    originalListVersions: name => ({ status: 'refused', problem: 'network', reason: 'pnpm could not reach the registry for ' + name, attempts: [] }),
  })
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(state.check.ok, false)
    assert.equal(state.check.summary.updates, 1)
    assert.equal(state.check.summary.failed, 1)
    assert.equal(state.check.summary.skipped, 1, 'only the link plugin is a local skip')
    const byName = Object.fromEntries(state.check.findings.map(finding => [finding.name, finding]))
    assert.equal(byName.flaky.candidate, null)
    assert.equal(byName.flaky.failure.problem, 'network')
    assert.equal(byName.good.candidate, '1.1.0')
    assert.equal(fixture.calls.listVersionsOriginal, 1, 'the failed fast lookup fell back to the original pnpm path')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a prepare-stage network failure still lists every registry plugin as unknown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = { bundles: [registry('alpha'), registry('beta'), REVIEW_WRAP] }
  const fixture = makeCtx(dir, dataset, {
    originalListVersions: name => ({ status: 'refused', problem: 'network', reason: 'pnpm fallback for ' + name, attempts: [] }),
  })
  try {
    fixture.ctx.pluginManager.registries = async () => { throw new Error('request timed out') }
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(state.check.ok, false)
    assert.equal(state.check.summary.failed, 2)
    assert.equal(state.check.findings.filter(finding => finding.kind === 'registry').length, 2)
    for (const name of ['alpha', 'beta']) {
      const finding = state.check.findings.find(item => item.name === name)
      assert.equal(finding.failure.problem, 'network', 'the original pnpm fallback result is used after the fast path fails')
    }
    assert.equal(fixture.calls.listVersionsOriginal, 2, 'both registry plugins fell back to the original pnpm path')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('with no network plugins the check performs no registry lookup and reports no failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = { bundles: [REVIEW_WRAP, { name: 'local-only', version: '1.0.0', enabled: true, installed: true, availability: 'profile', source: 'link:C:/tmp/local-only' }] }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(state.check.summary.failed, 0)
    assert.equal(state.check.summary.skipped, 2)
    assert.equal(state.check.ok, true)
    assert.deepEqual(fixture.calls.fetches, [], 'no registry lookup for a local-only profile')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a Git-sourced network plugin is listed as unknown, not as a local skip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const gitBundle = { name: 'git-plugin', version: '1.0.0', enabled: true, installed: true, availability: 'profile', update: 'git', source: 'git+https://github.com/example/dsh-git-plugin.git#abcdef0123456789' }
  const dataset = { bundles: [gitBundle, REVIEW_WRAP] }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(state.check.summary.failed, 1)
    assert.equal(state.check.summary.skipped, 1)
    assert.equal(state.check.ok, false)
    const finding = state.check.findings.find(item => item.name === 'git-plugin')
    assert.equal(finding.kind, 'git')
    assert.equal(finding.failure.problem, 'git-source')
    assert.equal(finding.webUrl, 'https://github.com/example/dsh-git-plugin', 'the Git finding carries the browser page URL')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('automatic network checks go through DSH pluginManager.listVersions()', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = {
    bundles: [registry('good'), REVIEW_WRAP],
    packuments: { good: packument('good', [manifest('good', '1.0.0'), manifest('good', '1.1.0')]) },
  }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    const listVersions = fixture.ctx.pluginManager.listVersions
    const called = []
    fixture.ctx.pluginManager.listVersions = async function (...args) {
      called.push(args[0])
      return listVersions.apply(this, args)
    }
    await poke(fixture)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.deepEqual(called, ['good'], 'only the registry target goes to listVersions; local link does not')
    assert.equal(state.check.findings.find(finding => finding.name === 'good').candidate, '1.1.0')
    assert.equal(fixture.calls.listVersionsOriginal, 0, 'a successful automatic fast lookup does not touch pnpm')
    const after = await poke(fixture)
    assert.equal(after.checking, false, 'an internal listVersions call is not misreported as a user Refresh')
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('runtime self-check flags an enabled feature bundle whose Loader row is not active', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const syntaxBundle = {
    name: '@local/dsh-windows-powershell-5.1-syntax-precheck', version: '1.0.0', enabled: true, installed: true,
    availability: 'profile', source: 'link:C:/tmp/dsh-windows-powershell-5.1-syntax-precheck',
    rows: [{ rowId: 'windows-powershell-5.1-syntax-precheck', moduleName: '@local/dsh-windows-powershell-5.1-syntax-precheck', entryId: 'include:windows-powershell-5.1-syntax-precheck' }],
  }
  const dataset = { bundles: [registry('good'), REVIEW_WRAP, syntaxBundle], packuments: { good: packument('good', [manifest('good', '1.0.0')]) } }
  let phase = 'active'
  const fixture = makeCtx(dir, dataset, { listPlugins: () => [{ entryId: 'include:windows-powershell-5.1-syntax-precheck', fiberPhase: phase, enabled: true }] })
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(initial.check.runtimeSelfCheck.checked, true)
    assert.equal(initial.check.runtimeSelfCheck.ok, true)
    phase = 'loading'
    fixture.emit('plugin-manager/changed', { reason: 'set_bundle' })
    const after = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null })
    assert.equal(after.check.runtimeSelfCheck.ok, false)
    assert.equal(after.check.runtimeSelfCheck.issues[0].feature, 'syntax-precheck')
    assert.equal(after.check.runtimeSelfCheck.issues[0].code, 'not-active')
    assert.match(after.check.runtimeSelfCheck.issues[0].detail, /fiberPhase=loading/)
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})


test('on a DSH runtime change, update-watch rebuilds the threshold bundle snapshot from the newly shipped preset', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const shippedLines = [
    '- insert:',
    '    - id: preset-ptc',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    '        id: ptc',
    '        order: 3',
    '        plugins:',
    '          - id: compaction',
    '            name: cordis:group',
    '            group: true',
    '            config:',
    '              - id: compaction-basic',
    "                name: '@deepseek-ai/dsh-compaction-basic'",
    '              - id: command-compact',
    "                name: '@deepseek-ai/dsh-command-compact'",
    '          - id: brand-new-tool',
    "            name: '@deepseek-ai/dsh-brand-new-tool'",
    '',
  ].join('\n')
  const thresholdDir = join(dir, 'threshold-bundle')
  mkdirSync(thresholdDir, { recursive: true })
  const oldShipped = shippedLines.replace("          - id: brand-new-tool\n            name: '@deepseek-ai/dsh-brand-new-tool'\n", '')
  const oldPatch = rebuildThresholdPatchFromShipped(oldShipped, 0.65)
  writeFileSync(join(thresholdDir, 'cordis.patch.yml'), oldPatch)
  const webAppDir = join(dir, 'node_modules', '@deepseek-ai', 'dsh-web-app')
  mkdirSync(join(webAppDir, 'presets'), { recursive: true })
  writeFileSync(join(webAppDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-web-app', exports: { './presets/*.patch.yml': './presets/*.patch.yml', './package.json': './package.json' } }))
  writeFileSync(join(webAppDir, 'presets', 'ptc.patch.yml'), shippedLines)
  const thresholdBundle = {
    name: '@local/dsh-ptc-compaction-threshold', version: '1.0.0', enabled: true, installed: true,
    availability: 'profile', source: 'link:' + thresholdDir,
    rows: [{ rowId: 'ptc-compaction-threshold', moduleName: '@local/dsh-ptc-compaction-threshold', entryId: 'include:ptc-compaction-threshold' }],
  }
  const dataset = { bundles: [registry('good'), REVIEW_WRAP, thresholdBundle], packuments: { good: packument('good', [manifest('good', '1.0.0')]) } }
  const fixture = makeCtx(dir, dataset)
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const state = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    const newPatch = await readFile(join(thresholdDir, 'cordis.patch.yml'), 'utf8')
    assert.ok(newPatch.includes('brand-new-tool'), 'the snapshot includes the new DSH tool added by the upgrade')
    assert.ok(newPatch.includes('thresholdRatio: 0.65'), 'the threshold value is preserved')
    assert.equal(state.upgradeMaintenance.maintenanceRevision, 2)
    assert.equal(state.upgradeMaintenance.preset.changed, true)
    assert.equal(state.upgradeMaintenance.preset.ok, true)
    assert.equal(state.upgradeMaintenance.preset.thresholdRatio, 0.65)
    assert.equal(state.upgradeMaintenance.ok, true)
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})


test('a plugin-change check refreshes review-wrap status after a toggle or UI repair', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-puw-'))
  globalThis.__dshTestRuntime = '0.3.0-rc.1'
  const dataset = { bundles: [registry('good'), REVIEW_WRAP], packuments: { good: packument('good', [manifest('good', '1.0.0')]) } }
  const fixture = makeCtx(dir, dataset, { reviewClientText: '<div data-changes-review></div>' })
  try {
    await hmrContext.run(true, () => plugin.apply(fixture.ctx))
    await poke(fixture)
    const initial = await waitFor(async () => { const value = await readState(dir); return value && value.check ? value : null })
    assert.equal(initial.upgradeMaintenance.reviewWrap.ok, false)
    writeReviewClientFixture(dir, REVIEW_CLIENT_TEXT)
    fixture.emit('plugin-manager/changed', { reason: 'set_bundle' })
    const fixed = await waitFor(async () => { const value = await readState(dir); return value && value.check.id !== initial.check.id ? value : null })
    assert.equal(fixed.upgradeMaintenance.reviewWrap.ok, true)
    assert.equal(fixed.upgradeMaintenance.ok, true)
  } finally {
    fixture.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * Host half of DSH Plugin Update Watch.
 *
 * After a DSH upgrade: check dsh-review-wrap-default compatibility once.
 * After every start (and live plugin changes): report incompatible plugins, or
 * newer compatible plugin versions. Network-plugin results come from DSH's
 * official pluginManager.listVersions() API (its fast implementation builds the
 * official PluginVersionList from npm packument with DSH's compatibility
 * evaluator). It never installs or updates a plugin.
 */
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { buildFinding, summarizeFindings, sortFindings, classifyLookupError } from './lib/analysis.mjs'
import { analyzeReviewWrapMarkers, extractPtcThresholdRatio, rebuildThresholdPatchFromShipped } from './lib/maintenance.mjs'
import { normalizeRegistryUrl, packumentUrl, pluginVersionListFromPackument, registryBases } from './lib/fast-lookup.mjs'

export const name = 'plugin-update-watch'
export const inject = ['pluginManager', 'profileContext', 'connection']

const SCHEMA = 1
const STATE_DIR = '.plugin-update-watch'
const STATE_FILE = 'state.json'
const STATE_API = '/api/plugin-update-watch.state'
const CHECK_API = '/api/plugin-update-watch.check'
const IGNORE_API = '/api/plugin-update-watch.ignore'
const UNIGNORE_API = '/api/plugin-update-watch.unignore'
const METADATA_TIMEOUT_MS = 8000
const CHANGE_POLL_MS = 2000

/** The local bundle whose client half relies on the review UI's data attributes. */
const REVIEW_WRAP_BUNDLE = '@local/dsh-review-wrap-default'
/** The independent syntax-precheck bundle shown at the end of the compatibility notice. */
const SYNTAX_PRECHECK_BUNDLE = '@local/dsh-windows-powershell-5.1-syntax-precheck'
const RECENT_TURNS_GUARD_BUNDLE = '@local/dsh-compaction-recent-turns-guard'
const ZWORD_CONTROL_BUNDLE = '@local/dsh-zword-control'
const PTC_THRESHOLD_BUNDLE = '@local/dsh-ptc-compaction-threshold'
const MAINTENANCE_REVISION = 2
const REVIEW_CLIENT_PACKAGE = '@deepseek-ai/dsh-client-ui-deliverables'

function messageOf(error) {
  const text = error instanceof Error ? error.message : String(error)
  return text.length > 500 ? text.slice(0, 499) + '…' : text
}

/*
 * The CLI package manifest is this process's installation anchor. Its version is
 * the same DSH version app-boot uses for engines.dsh checks. We read it from
 * profileContext because a profile-installed bundle cannot resolve a bare
 * @deepseek-ai/* package from its own directory (Node ESM has no such fallback).
 */
function runtimeVersionOf(profileContext) {
  const anchor = profileContext?.installAnchor
  if (typeof anchor === 'string' && anchor !== '') {
    const parsed = JSON.parse(readFileSync(anchor, 'utf8'))
    if (typeof parsed?.version === 'string' && parsed.version !== '') return parsed.version
  }
  const installDir = process.env.DSH_INSTALL_DIR
  if (typeof installDir === 'string' && installDir !== '') {
    const parsed = JSON.parse(readFileSync(join(installDir, 'package.json'), 'utf8'))
    if (typeof parsed?.version === 'string' && parsed.version !== '') return parsed.version
  }
  throw new Error('cannot read the running DSH version from profileContext.installAnchor or DSH_INSTALL_DIR')
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readableState(value) {
  return isRecord(value) && value.schema === SCHEMA && typeof value.runtimeVersion === 'string'
    && (value.check === null || value.check === undefined || isRecord(value.check))
}

/** Stable summary of installed plugin state, used to notice live plugin changes. */
function fingerprintOf(bundles) {
  if (!Array.isArray(bundles)) return ''
  return JSON.stringify(bundles
    .filter(bundle => bundle && (bundle.installed === true || bundle.enabled === true))
    .map(bundle => [bundle.name, bundle.version ?? null, bundle.enabled === true,
      bundle.availability ?? null, bundle.update ?? null, bundle.error?.code ?? null,
      Array.isArray(bundle.rows) ? bundle.rows.length : null])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)))
}

/** Pick the first file path out of a Node package `exports` value. */
function exportPath(value) {
  if (typeof value === 'string') return value
  if (isRecord(value)) {
    for (const key of ['default', 'import', 'node', 'require']) {
      const found = exportPath(value[key])
      if (found !== null) return found
    }
  }
  return null
}

/**
 * Read the review Client half actually served by this DSH installation. Node's
 * package resolution from the installation anchor finds it without guessing paths.
 */
function readReviewClientText(profileContext) {
  const manifestPath = createRequire(profileContext.installAnchor).resolve(REVIEW_CLIENT_PACKAGE + '/package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const manifestDir = dirname(manifestPath)
  const relative = exportPath(manifest.exports?.['./client'] ?? null)
  const file = relative === null ? join(manifestDir, 'lib', 'client.js') : join(manifestDir, relative)
  return readFileSync(file, 'utf8')
}

/**
 * Check whether the local review-wrap plugin can still work after an upgrade:
 * its bundle is enabled and live, and the served review Client still contains
 * the DOM contract its selector relies on.
 * @returns {{ ok: boolean, code: string, detail: string | null }}
 */
function evaluateReviewWrap(bundles, profileContext) {
  if (!Array.isArray(bundles)) return { ok: false, code: 'unknown', detail: null }
  const bundle = bundles.find(item => item && (item.name === REVIEW_WRAP_BUNDLE || item.name === 'dsh-review-wrap-default'))
  if (!bundle) return { ok: false, code: 'not-installed', detail: null }
  if (bundle.enabled !== true) return { ok: false, code: 'disabled', detail: null }
  const live = Array.isArray(bundle.rows) && bundle.rows.some(row => row && row.entryId !== undefined)
  if (!live) return { ok: false, code: 'not-live', detail: bundle.error?.code ?? null }
  try {
    const markers = analyzeReviewWrapMarkers(readReviewClientText(profileContext))
    if (!markers.ok) {
      return { ok: false, code: 'markers-missing',
        detail: 'data-changes-review=' + markers.container + '; data-review-tool=wrap=' + markers.wrap }
    }
    return { ok: true, code: 'ok', detail: null }
  } catch (error) {
    return { ok: false, code: 'error', detail: messageOf(error) }
  }
}

/** Whether a bundle is enabled and has live rows. */
function bundleEnabledAndLive(bundles, bundleName) {
  if (!Array.isArray(bundles)) return false
  const bundle = bundles.find(item => item && item.name === bundleName)
  if (!bundle || bundle.enabled !== true) return false
  return Array.isArray(bundle.rows) && bundle.rows.some(row => row && row.entryId !== undefined)
}

/** Whether the independent syntax-precheck bundle is enabled and has live rows. */
function evaluateSyntaxPrecheck(bundles) {
  return bundleEnabledAndLive(bundles, SYNTAX_PRECHECK_BUNDLE)
}

/** Whether the independent recent-turn compaction guard bundle is enabled and has live rows. */
function evaluateRecentTurnsGuard(bundles) {
  return bundleEnabledAndLive(bundles, RECENT_TURNS_GUARD_BUNDLE)
}

/** Whether the independent on-demand zword control bundle is enabled and has live rows. */
function evaluateZwordControl(bundles) {
  return bundleEnabledAndLive(bundles, ZWORD_CONTROL_BUNDLE)
}


/** Directory of a profile link bundle, when listBundles exposes its local source. */
function bundleDirectoryOf(bundle) {
  if (!bundle || typeof bundle.source !== 'string') return null
  const source = bundle.source.trim()
  if (!/^link:/i.test(source)) return null
  const directory = source.slice(5).trim()
  return directory.length > 0 ? directory : null
}

/** Bundles whose loaded code must be active after a DSH upgrade. */
const SELF_CHECK_FEATURES = [
  { feature: 'syntax-precheck', name: SYNTAX_PRECHECK_BUNDLE },
  { feature: 'recent-turns-guard', name: RECENT_TURNS_GUARD_BUNDLE },
]

export async function apply(ctx) {
  /* Only DSH Desktop's reserved 'desktop' profile runs this watcher. */
  if (ctx.profileContext?.name !== 'desktop') return
  const runtimeVersion = runtimeVersionOf(ctx.profileContext)
  const stateDir = join(ctx.profileContext.dir, STATE_DIR)
  const stateFile = join(stateDir, STATE_FILE)
  const logger = (() => { try { return ctx.logger('plugin-update-watch') } catch { return null } })()

  let state = null
  let listVersionsHook = { ok: false, detail: 'not installed yet' }
  try {
    const parsed = JSON.parse(await readFile(stateFile, 'utf8'))
    if (readableState(parsed)) {
      const ignored = isRecord(parsed.ignoredUpdates) && parsed.ignoredUpdates.runtimeVersion === runtimeVersion
        && Array.isArray(parsed.ignoredUpdates.names)
        ? { runtimeVersion, names: parsed.ignoredUpdates.names.filter(name => typeof name === 'string') }
        : null
      state = {
        schema: SCHEMA, runtimeVersion: parsed.runtimeVersion, check: parsed.check ?? null,
        upgradeMaintenance: isRecord(parsed.upgradeMaintenance) ? parsed.upgradeMaintenance : null,
        ignoredUpdates: ignored,
        fingerprint: typeof parsed.fingerprint === 'string' ? parsed.fingerprint : null,
      }
    }
  } catch { /* missing or unreadable state is the first run */ }

  const lifetime = new AbortController()
  let disposed = false
  let inFlight = null
  let live = null
  let lastFingerprint = null
  let pendingChange = false
  let changeTimer = null
  let refreshLive = null
  let refreshIdleTimer = null
  /* Marks our own listVersions calls so they do not impersonate the user's Refresh button. */
  const internalListVersions = new AsyncLocalStorage()

  ctx.effect(() => () => {
    disposed = true
    lifetime.abort(new Error('plugin-update-watch disposed'))
  }, 'plugin-update-watch: lifetime')

  async function persist(next) {
    state = next
    try {
      await mkdir(stateDir, { recursive: true })
      const temporary = stateFile + '.' + process.pid + '.tmp'
      await writeFile(temporary, JSON.stringify(next, null, 2) + '\n', 'utf8')
      await rename(temporary, stateFile)
    } catch (error) {
      logger?.warn?.('could not persist state: ' + messageOf(error))
    }
  }

  /* Resolve the officially installed semver and compatibility evaluator once. */
  let fastKitPromise = null
  function getFastKit() {
    if (fastKitPromise === null) {
      const loading = (async () => {
        const anchors = []
        if (typeof ctx.profileContext?.installAnchor === 'string') anchors.push(ctx.profileContext.installAnchor)
        if (typeof process.env.DSH_INSTALL_DIR === 'string' && process.env.DSH_INSTALL_DIR !== '') {
          anchors.push(join(process.env.DSH_INSTALL_DIR, 'package.json'))
        }
        let failure = null
        for (const anchor of anchors) {
          try {
            const resolver = createRequire(anchor)
            const semverFile = resolver.resolve('semver')
            const evaluatorFile = resolver.resolve('@deepseek-ai/dsh-app-boot')
            const [semverModule, evaluatorModule] = await Promise.all([
              import(pathToFileURL(semverFile).href),
              import(pathToFileURL(evaluatorFile).href),
            ])
            if (typeof evaluatorModule.evaluatePluginCompatibility !== 'function') {
              throw new Error('installed app-boot has no evaluatePluginCompatibility')
            }
            return { semver: semverModule.default ?? semverModule, evaluateCompatibility: evaluatorModule.evaluatePluginCompatibility }
          } catch (error) { failure = error }
        }
        throw failure ?? new Error('cannot resolve the compatibility evaluator')
      })()
      fastKitPromise = loading.catch(error => { fastKitPromise = null; throw error })
    }
    return fastKitPromise
  }

  let registryInfoCache = null
  let packumentCache = new Map()
  const PACKUMENT_CACHE_TTL_MS = 15000
  async function getRegistryInfo() {
    if (registryInfoCache !== null) return registryInfoCache
    if (typeof ctx.pluginManager.registries !== 'function') {
      return { registry: null, fallbackRegistries: ['https://registry.npmmirror.com/'], resolved: 'https://registry.npmjs.org/' }
    }
    registryInfoCache = await ctx.pluginManager.registries()
    return registryInfoCache
  }

  /* Fetch full metadata from every planned registry at once; the first winner is used. */
  async function fetchPackument(name, bases, callerSignal) {
    if (callerSignal && callerSignal.aborted) throw callerSignal.reason instanceof Error ? callerSignal.reason : new Error('request aborted')
    const cacheKey = bases.join('\n') + '\n' + name
    const cached = packumentCache.get(cacheKey)
    if (cached !== undefined && cached.expires > Date.now()) return cached.value
    const control = new AbortController()
    const forward = () => control.abort(lifetime.signal.reason)
    if (lifetime.signal.aborted) control.abort(lifetime.signal.reason)
    lifetime.signal.addEventListener('abort', forward, { once: true })
    try {
      const attempt = async base => {
        const requestSignal = callerSignal
          ? AbortSignal.any([control.signal, AbortSignal.timeout(METADATA_TIMEOUT_MS), callerSignal])
          : AbortSignal.any([control.signal, AbortSignal.timeout(METADATA_TIMEOUT_MS)])
        const response = await fetch(packumentUrl(base, name), {
          headers: { accept: 'application/json' },
          signal: requestSignal,
        })
        if (!response.ok) throw new Error('HTTP ' + response.status + ' from ' + base)
        const doc = await response.json()
        return { doc, registry: base }
      }
      try {
        const value = await Promise.any(bases.map(attempt))
        packumentCache.set(cacheKey, { value, expires: Date.now() + PACKUMENT_CACHE_TTL_MS })
        return value
      } catch (error) {
        const details = Array.isArray(error?.errors) ? error.errors.map(item => messageOf(item)).join('; ') : messageOf(error)
        throw new Error('no registry answered for ' + name + ': ' + details)
      }
    } finally {
      control.abort(new Error('other registries are no longer needed'))
      lifetime.signal.removeEventListener('abort', forward)
    }
  }

  /** Whether this runtime has not yet received its once-per-upgrade maintenance. */
  function needsMaintenance() {
    const done = state?.upgradeMaintenance
    return !isRecord(done) || done.runtimeVersion !== runtimeVersion
      || done.maintenanceRevision !== MAINTENANCE_REVISION
  }

  /**
   * After a DSH runtime change, regenerate the PTC threshold bundle's preset-ptc
   * snapshot from the newly shipped DSH default. The threshold value (normally
   * 0.65) and the bundle's enable/disable semantics are preserved: only this
   * bundle's own patch file is rewritten. Writing is atomic enough for the small
   * file (write to a temp sibling then rename), then an HMR profile recomposition
   * applies the new patch through the normal Loader path when the service exists.
   */
  async function rebuildThresholdBundle(bundles) {
    const bundle = Array.isArray(bundles) ? bundles.find(item => item && item.name === PTC_THRESHOLD_BUNDLE) : undefined
    if (!bundle || bundle.installed !== true) {
      return { ok: true, changed: false, skipped: 'not-installed', thresholdRatio: null, error: null }
    }
    const directory = bundleDirectoryOf(bundle)
    if (!directory) return { ok: false, changed: false, error: 'threshold bundle directory is unavailable', thresholdRatio: null }
    const patchPath = join(directory, 'cordis.patch.yml')
    const tempPath = patchPath + '.upgrade-' + process.pid + '.tmp'
    let wroteTemp = false
    try {
      const oldText = await readFile(patchPath, 'utf8')
      const thresholdRatio = extractPtcThresholdRatio(oldText) ?? 0.65
      const defaultPath = createRequire(ctx.profileContext.installAnchor).resolve('@deepseek-ai/dsh-web-app/presets/ptc.patch.yml')
      const nextText = rebuildThresholdPatchFromShipped(await readFile(defaultPath, 'utf8'), thresholdRatio)
      if (nextText === oldText) {
        return { ok: true, changed: false, thresholdRatio, error: null, reload: null }
      }
      await writeFile(tempPath, nextText, 'utf8')
      wroteTemp = true
      await rename(tempPath, patchPath)
      wroteTemp = false
      let reload = { attempted: false, ok: false, detail: 'hmr service unavailable' }
      const hmr = ctx.get('hmr')
      if (hmr && typeof hmr.runExclusive === 'function' && typeof hmr.reconcileProfile === 'function') {
        reload = { attempted: true, ok: false, detail: null }
        try {
          await hmr.runExclusive(() => hmr.reconcileProfile())
          reload.ok = true
        } catch (error) {
          reload.detail = messageOf(error)
        }
      }
      return { ok: reload.ok || !reload.attempted, changed: true, thresholdRatio, error: reload.ok ? null : reload.detail, reload }
    } catch (error) {
      if (wroteTemp) await unlink(tempPath).catch(() => {})
      return { ok: false, changed: false, thresholdRatio: null, error: messageOf(error) }
    }
  }

  /**
   * Confirm that enabled feature bundles really have their Loader row active
   * after a runtime change. listBundles only shows declaration rows; listPlugins
   * exposes fiberPhase. A bundle that failed activation is reported as a runtime
   * self-check failure (and is rendered as an incompatible runtime condition).
   */
  async function evaluateRuntimeSelfCheck(bundles) {
    if (!Array.isArray(bundles)) return { ok: true, checked: false, issues: [] }
    const listPlugins = ctx.pluginManager?.listPlugins
    if (typeof listPlugins !== 'function') return { ok: true, checked: false, issues: [] }
    let plugins
    try { plugins = await listPlugins.call(ctx.pluginManager) } catch (error) {
      return { ok: false, checked: false, issues: [{ feature: 'runtime', code: 'list-plugins-failed', detail: messageOf(error) }] }
    }
    const byEntryId = new Map()
    for (const plugin of Array.isArray(plugins) ? plugins : []) if (plugin && typeof plugin.entryId === 'string') byEntryId.set(plugin.entryId, plugin)
    const issues = []
    for (const { feature, name } of SELF_CHECK_FEATURES) {
      const bundle = bundles.find(item => item && item.name === name)
      if (!bundle || bundle.enabled !== true) continue
      const row = Array.isArray(bundle.rows) ? bundle.rows.find(item => item && item.entryId !== undefined) : undefined
      if (!row) { issues.push({ feature, code: 'missing-live-row', detail: 'no live Loader entry' }); continue }
      const live = byEntryId.get(row.entryId)
      if (!live) { issues.push({ feature, code: 'missing-live-row', detail: 'entry missing from listPlugins' }); continue }
      if (live.fiberPhase !== 'active') issues.push({ feature, code: 'not-active', detail: 'fiberPhase=' + String(live.fiberPhase) })
    }
    return { ok: issues.length === 0, checked: true, issues }
  }


  /**
   * The automatic work a DSH upgrade triggers: rebuild the PTC threshold
   * bundle's preset-ptc snapshot from the new shipped default (preserving its
   * current threshold value), then check that dsh-review-wrap-default still
   * finds its review-UI markers and the listVersions bridge is installed.
   * Each maintenanceRevision runs once per runtime version; failures are
   * recorded, never thrown.
   */
  async function runUpgradeMaintenance(bundles) {
    const startedAt = new Date().toISOString()
    const preset = await rebuildThresholdBundle(bundles)
    const reviewWrap = evaluateReviewWrap(bundles, ctx.profileContext)
    const hook = { ok: listVersionsHook.ok, detail: listVersionsHook.detail }
    return {
      runtimeVersion, maintenanceRevision: MAINTENANCE_REVISION, startedAt, finishedAt: new Date().toISOString(),
      ok: preset.ok && reviewWrap.ok && hook.ok, preset, reviewWrap, listVersionsHook: hook,
    }
  }

  const DEFAULT_PTC_THRESHOLD_RATIO = 0.9
  const DEFAULT_PWSH_MAX_OUTPUT_BYTES = 64000

  function findCompactionBasic(node, depth = 0) {
    if (depth > 12) return null
    if (Array.isArray(node)) {
      for (const item of node) { const found = findCompactionBasic(item, depth + 1); if (found) return found }
      return null
    }
    if (!isRecord(node)) return null
    if (node.id === 'compaction-basic' && node.name === '@deepseek-ai/dsh-compaction-basic') return node
    for (const child of Object.values(node)) { const found = findCompactionBasic(child, depth + 1); if (found) return found }
    return null
  }

  /**
   * Read the current PTC threshold and pwsh max output from the live composition.
   * They are configuration (optionally supplied by independent tuning bundles),
   * not values this plugin should rewrite. Missing overrides show the DSH defaults.
   */
  function readConfigSettings() {
    try {
      const editor = ctx.get('configEditor')
      if (!editor) throw new Error('configEditor service is unavailable')
      const entries = editor.entries()
      const preset = entries.find(item => item.options?.id === 'preset-ptc')
      if (!preset) throw new Error('preset-ptc entry not found')
      const compaction = findCompactionBasic(preset.options.config)
      const ratio = compaction?.config?.thresholdRatio
      const pwsh = entries.find(item => item.options?.id === 'pwsh-sandbox')
      const maxOutput = pwsh?.options?.config?.maxOutputBytes
      return {
        thresholdRatio: typeof ratio === 'number' && Number.isFinite(ratio) ? ratio : DEFAULT_PTC_THRESHOLD_RATIO,
        maxOutputBytes: typeof maxOutput === 'number' && Number.isFinite(maxOutput) ? maxOutput : DEFAULT_PWSH_MAX_OUTPUT_BYTES,
        error: null,
      }
    } catch (error) {
      return { thresholdRatio: null, maxOutputBytes: null, error: messageOf(error) }
    }
  }

  /**
   * Run one check and publish its record. A second request joins the live run.
   * @param {'first-run' | 'runtime-change' | 'startup' | 'plugin-change' | 'manual'} trigger
   */
  function startCheck(trigger) {
    if (inFlight) return inFlight
    clearRefreshIdleTimer()
    refreshLive = null
    const id = randomUUID()
    const startedAt = Date.now()
    live = { trigger, startedAt: new Date(startedAt).toISOString(), phase: 'listing', done: 0, total: 0 }
    const task = (async () => {
      const timings = {}
      let findings = []
      let fatal = null
      let bundles = null
      let maintenance = state?.upgradeMaintenance ?? null
      let settings = { thresholdRatio: null, maxOutputBytes: null, error: null }
      let runtimeSelfCheck = { ok: true, checked: false, issues: [] }
      let currentFingerprint = state?.fingerprint ?? null
      let reused = false
      try {
        const began = Date.now()
        bundles = await ctx.pluginManager.listBundles()
        timings.listBundlesMs = Date.now() - began
        currentFingerprint = fingerprintOf(bundles)
        lastFingerprint = currentFingerprint
        reused = trigger === 'startup' && state !== null && state.fingerprint === currentFingerprint
          && state.check !== null && state.check.ok === true
      } catch (error) {
        fatal = messageOf(error)
      }
      settings = readConfigSettings()
      runtimeSelfCheck = await evaluateRuntimeSelfCheck(bundles)
      if (needsMaintenance()) {
        maintenance = await runUpgradeMaintenance(bundles)
        logger?.info?.('upgrade maintenance: preset=' + (maintenance.preset?.ok ? 'ok' : 'failed')
          + ', reviewWrap=' + maintenance.reviewWrap.code)
      } else if (maintenance && bundles !== null) {
        // Review-wrap and the listVersions bridge are live states: refresh them
        // on every check instead of keeping the runtime-change snapshot stale.
        const reviewWrap = evaluateReviewWrap(bundles, ctx.profileContext)
        const hook = { ok: listVersionsHook.ok, detail: listVersionsHook.detail }
        maintenance = { ...maintenance, reviewWrap, listVersionsHook: hook,
          ok: maintenance.preset?.ok !== false && reviewWrap.ok && hook.ok }
      }
      if (disposed) return null

      let targets = []
      if (bundles !== null) {
        targets = bundles.filter(bundle => bundle && bundle.installed === true
          && bundle.availability === 'profile' && bundle.official !== true)
        if (reused && state && Array.isArray(state.check.findings)) {
          /* Same runtime, same plugin fingerprint and a last check without failed lookups:
           * reuse its findings after the fresh listBundles() compatibility read. */
          findings = structuredClone(state.check.findings)
          timings.reused = true
        } else {
        const registryTargets = targets.filter(bundle => bundle.update === 'registry')
        live.total = registryTargets.length
        live.phase = registryTargets.length === 0 ? 'evaluating' : 'metadata'
        const lookups = new Map()
        if (registryTargets.length > 0) {
          const lookupBegan = Date.now()
          const results = await Promise.all(registryTargets.map(async bundle => {
            try {
              const list = await internalListVersions.run(true, () => ctx.pluginManager.listVersions(bundle.name, {}))
              return { bundle, list, failure: null }
            } catch (error) {
              return { bundle, list: null, failure: classifyLookupError(error) }
            } finally {
              live.done += 1
            }
          }))
          timings.lookupMs = Date.now() - lookupBegan
          for (const result of results) lookups.set(result.bundle.name, result)
        }
        live.phase = 'evaluating'
        for (const bundle of targets) {
          if (disposed) return null
          if (bundle.update !== 'registry') {
            findings.push(buildFinding(bundle, null, null))
            continue
          }
          const result = lookups.get(bundle.name)
          findings.push(buildFinding(bundle, result?.list ?? null, result?.failure ?? null))
        }
        }
      }
      if (disposed) return null
      const sorted = sortFindings(findings)
      const summary = summarizeFindings(sorted)
      timings.totalMs = Date.now() - startedAt
      const check = {
        syntaxPrecheckEnabled: evaluateSyntaxPrecheck(bundles),
        recentTurnsGuardEnabled: evaluateRecentTurnsGuard(bundles),
        zwordControlEnabled: evaluateZwordControl(bundles),
        runtimeSelfCheck,
        settings,
        id, trigger, runtimeVersion,
        startedAt: new Date(startedAt).toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        ok: fatal === null && sorted.every(finding => finding.failure === null),
        error: fatal, summary, findings: sorted, timings,
        listVersionsHook: { ok: listVersionsHook.ok, detail: listVersionsHook.detail },
      }
      await persist({
        schema: SCHEMA, runtimeVersion, check, upgradeMaintenance: maintenance,
        ignoredUpdates: state?.ignoredUpdates ?? null, fingerprint: currentFingerprint,
      })
      logger?.info?.('checked ' + targets.length + ' profile bundles for DSH ' + runtimeVersion
        + ' in ' + check.durationMs + 'ms (updates: ' + summary.updates + ', blocked: ' + summary.blocked
        + ', failed: ' + summary.failed + ')')
      return check
    })().catch(error => {
      logger?.error?.('check failed: ' + messageOf(error))
      return null
    }).finally(() => {
      inFlight = null
      live = null
      if (pendingChange && !disposed) schedulePluginChange()
    })
    inFlight = task
    return task
  }

  /** What the Client polls. `checking` carries the trigger and progress of the live run. */
  function publicState() {
    let activity = live
    if (activity === null && refreshLive !== null) {
      activity = { trigger: 'manual', startedAt: refreshLive.startedAt, phase: 'refresh', done: refreshLive.done, total: refreshLive.total }
    }
    return {
      schema: SCHEMA,
      currentRuntime: runtimeVersion,
      checking: activity !== null,
      checkingTrigger: activity?.trigger ?? null,
      checkingStartedAt: activity?.startedAt ?? null,
      checkingPhase: activity?.phase ?? null,
      checkingDone: activity?.done ?? null,
      checkingTotal: activity?.total ?? null,
      listVersionsHook: { ok: listVersionsHook.ok, detail: listVersionsHook.detail },
      state,
    }
  }


  /*
   * The startup check is started from this HTTP handler when the Client first
   * polls, not from apply(). This keeps HMR's runExclusive() apply context out
   * of the async check and lets the UI show the opening check immediately.
   */
  /* ---------- On-demand fast listVersions (the real Refresh button) ---------- */
  /* A DSH/profile reload reruns apply(), so the wrapper is reinstalled. The marker
   * token lets post-upgrade maintenance prove the assignment is still visible. */
  const LIST_VERSIONS_HOOK = Symbol.for('@local/dsh-plugin-update-watch.listVersionsHook')
  function listVersionsLimit() {
    try {
      const limit = ctx.pluginManager.versionListLimit
      if (Number.isInteger(limit) && limit > 0) return limit
    } catch { /* default */ }
    return 20
  }
  function listVersionsBases(info, requested) {
    const base = registryBases(info)
    if (requested === undefined || requested === null) return base
    const normalized = normalizeRegistryUrl(requested)
    if (normalized === null) return null
    return [normalized, ...base.filter(item => item !== normalized)]
  }
  if (typeof ctx.pluginManager.listVersions === 'function') {
    const originalListVersions = ctx.pluginManager.listVersions
    const token = {}
    /* The built-in Refresh button gets DSH's original pnpm-backed implementation.
     * We only observe its calls to show our immediate progress and then reveal
     * our result. Automatic checks use the internal fast implementation below;
     * if that path throws, they fall back to the original pnpm implementation. */
    const fastListVersions = async function (...args) {
      const [name, options, signal] = args
      if (typeof name !== 'string') return originalListVersions.apply(this, args)
      if (signal && signal.aborted) return originalListVersions.apply(this, args)
      const [kit, info] = await Promise.all([getFastKit(), getRegistryInfo()])
      const bases = listVersionsBases(info, options && options.registry)
      if (bases === null) return originalListVersions.apply(this, args)
      const bundles = await ctx.pluginManager.listBundles()
      const bundle = Array.isArray(bundles) ? bundles.find(item => item && item.name === name) : undefined
      if (!bundle || bundle.installed !== true || bundle.update !== 'registry' || typeof bundle.version !== 'string') {
        return originalListVersions.apply(this, args)
      }
      let exemptions = {}
      try { exemptions = ctx.pluginManager.listVersionExemptions?.()?.exemptions ?? {} } catch { /* none */ }
      const { doc, registry } = await fetchPackument(name, bases, signal)
      return pluginVersionListFromPackument(doc, bundle.version, runtimeVersion, exemptions,
        kit.evaluateCompatibility, kit.semver, {
          name, limit: listVersionsLimit(), registry, attempts: [{ registry }],
        })
    }

    /* Manual calls (the real Refresh button, detail-page version checks) get
     * DSH's original pnpm-backed listVersions. We wrap them only to observe
     * progress. Automatic checks mark their call via AsyncLocalStorage: they
     * try the fast implementation and fall back to the original pnpm path. */
    const listVersionsBridge = async function (...args) {
      if (internalListVersions.getStore() === true) {
        try { return await fastListVersions.apply(this, args) }
        catch (error) {
          logger?.warn?.('automatic listVersions fast path fell back to the original: ' + messageOf(error))
          return originalListVersions.apply(this, args)
        }
      }
      const [name] = args
      noteListVersionsStart()
      try {
        const bundles = await ctx.pluginManager.listBundles()
        if (Array.isArray(bundles)) {
          noteListVersionsTotal(bundles.filter(item => item && item.installed === true && item.availability === 'profile'
            && item.official !== true && item.update === 'registry').length)
        }
        const result = await originalListVersions.apply(this, args)
        noteListVersionsSuccess()
        return result
      } catch (error) {
        finishRefreshProgress()
        throw error
      }
    }
    listVersionsBridge[LIST_VERSIONS_HOOK] = token
    try {
      ctx.pluginManager.listVersions = listVersionsBridge
      const readBack = ctx.pluginManager.listVersions
      if (readBack && readBack[LIST_VERSIONS_HOOK] === token) listVersionsHook = { ok: true, detail: null }
      else listVersionsHook = { ok: false, detail: 'the listVersions bridge was not visible after assignment' }
    } catch (error) {
      listVersionsHook = { ok: false, detail: messageOf(error) }
    }
    ctx.effect(() => () => {
      try {
        const current = ctx.pluginManager.listVersions
        if (current && current[LIST_VERSIONS_HOOK] === token) delete ctx.pluginManager.listVersions
      } catch { /* the service may be gone already */ }
    }, 'plugin-update-watch: listVersions fast hook')
  } else {
    listVersionsHook = { ok: false, detail: 'pluginManager.listVersions is unavailable' }
  }

  /* After adding locale/*.json to the linked review-wrap bundle, the running Node
   * resolver still serves its old export map. Fill the missing display meta from
   * the bundle's locale files until the next DSH restart refreshes that cache. */
  function withLocalBundleMeta(bundle) {
    if (!bundle || bundle.name !== REVIEW_WRAP_BUNDLE || bundle.meta !== undefined) return bundle
    try {
      const dir = typeof bundle.source === 'string' && bundle.source.startsWith('link:') ? bundle.source.slice(5) : null
      if (dir === null) return bundle
      const zh = JSON.parse(readFileSync(join(dir, 'locale', 'zh.json'), 'utf8')).meta
      const en = JSON.parse(readFileSync(join(dir, 'locale', 'en.json'), 'utf8')).meta
      return { ...bundle, meta: { title: { en: en.title, zh: zh.title }, description: { en: en.description, zh: zh.description } } }
    } catch { return bundle }
  }
  const LIST_BUNDLES_META_HOOK = Symbol.for('@local/dsh-plugin-update-watch.listBundlesMetaHook') 
  const originalListBundles = ctx.pluginManager.listBundles
  const bundledToken = {}
  const bundledListBundles = async function (...args) {
    const got = await originalListBundles.apply(this, args)
    return Array.isArray(got) ? got.map(withLocalBundleMeta) : got
  }
  bundledListBundles[LIST_BUNDLES_META_HOOK] = bundledToken
  ctx.pluginManager.listBundles = bundledListBundles
  ctx.effect(() => () => {
    try {
      const current = ctx.pluginManager.listBundles
      if (current && current[LIST_BUNDLES_META_HOOK] === bundledToken) delete ctx.pluginManager.listBundles
    } catch { /* service gone */ }
  }, 'plugin-update-watch: review-wrap display meta')
  let pendingTrigger = decideTrigger()

  function startPendingCheck() {
    if (pendingTrigger === null || inFlight !== null || disposed) return
    const trigger = pendingTrigger
    pendingTrigger = null
    void startCheck(trigger)
  }

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: STATE_API,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        startPendingCheck()
        return jsonResponse(publicState())
      },
    })
    return () => { void dispose() }
  }, 'plugin-update-watch: state route')

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: CHECK_API,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try { await request.text() } catch { /* no body is fine */ }
        if (!inFlight) {
          pendingTrigger = null
          void startCheck('manual')
        }
        return jsonResponse({ ok: true, state: publicState() })
      },
    })
    return () => { void dispose() }
  }, 'plugin-update-watch: check route')

  /* Ignore one compatible update-available plugin until the next DSH upgrade. */
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: IGNORE_API,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = null
        try { body = await request.json() } catch { /* invalid JSON */ }
        const name = isRecord(body) && typeof body.name === 'string' ? body.name : null
        if (name === null) return jsonResponse({ ok: false, error: 'name is required' }, 400)
        if (inFlight !== null) return jsonResponse({ ok: false, error: 'check is running' }, 409)
        if (!state || !state.check) return jsonResponse({ ok: false, error: 'no check result' }, 409)
        const finding = state.check.findings.find(item => item.name === name)
        if (!finding) return jsonResponse({ ok: false, error: 'not a finding' }, 404)
        if (finding.candidate === null || finding.blocked || finding.failure !== null) {
          return jsonResponse({ ok: false, error: 'only compatible update-available plugins can be ignored' }, 400)
        }
        const prior = state.ignoredUpdates?.runtimeVersion === runtimeVersion ? state.ignoredUpdates.names : []
        if (!prior.includes(name)) {
          await persist({ ...state, ignoredUpdates: { runtimeVersion, names: [...prior, name] } })
        }
        return jsonResponse({ ok: true, state: publicState() })
      },
    })
    return () => { void dispose() }
  }, 'plugin-update-watch: ignore route')

  /* Undo an ignore; the update becomes visible again (including future startup reminders). */
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: UNIGNORE_API,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = null
        try { body = await request.json() } catch { /* invalid JSON */ }
        const name = isRecord(body) && typeof body.name === 'string' ? body.name : null
        if (name === null) return jsonResponse({ ok: false, error: 'name is required' }, 400)
        if (inFlight !== null) return jsonResponse({ ok: false, error: 'check is running' }, 409)
        if (!state) return jsonResponse({ ok: false, error: 'no check result' }, 409)
        const prior = state.ignoredUpdates?.runtimeVersion === runtimeVersion ? state.ignoredUpdates.names : []
        if (!prior.includes(name)) return jsonResponse({ ok: false, error: 'not ignored' }, 404)
        const names = prior.filter(item => item !== name)
        await persist({ ...state, ignoredUpdates: names.length === 0 ? null : { runtimeVersion, names } })
        return jsonResponse({ ok: true, state: publicState() })
      },
    })
    return () => { void dispose() }
  }, 'plugin-update-watch: unignore route')

  function decideTrigger() {
    if (state === null) return 'first-run'
    if (state.runtimeVersion !== runtimeVersion) return 'runtime-change'
    return 'startup'
  }

  /** Clear the live "refresh button" progress when no more listVersions calls arrive. */
  function clearRefreshIdleTimer() {
    if (refreshIdleTimer !== null) { clearTimeout(refreshIdleTimer); refreshIdleTimer = null }
  }
  function finishRefreshProgress() {
    clearRefreshIdleTimer()
    if (refreshLive === null) return
    refreshLive = null
    if (!disposed && inFlight === null) void startCheck('manual')
  }
  function armRefreshIdle() {
    clearRefreshIdleTimer()
    if (refreshLive === null) return
    refreshIdleTimer = setTimeout(() => {
      refreshIdleTimer = null
      if (disposed || refreshLive === null) return
      finishRefreshProgress()
    }, 1200)
  }
  /** The built-in Refresh calls listVersions after its inventory read; show our UI from here on. */
  function noteListVersionsStart() {
    if (disposed) return
    if (refreshLive === null) refreshLive = { startedAt: new Date().toISOString(), done: 0, total: 0 }
    /* Manual listVersions can take several seconds per package. Do not let the
     * idle timer finish the progress while one of those calls is still in flight;
     * only the gap after a completed result decides whether another one follows. */
    clearRefreshIdleTimer()
  }
  function noteListVersionsTotal(total) {
    if (refreshLive !== null && Number.isInteger(total) && total > 0) refreshLive.total = total
  }
  function noteListVersionsSuccess() {
    if (refreshLive === null) return
    refreshLive.done += 1
    if (refreshLive.total > 0 && refreshLive.done >= refreshLive.total) finishRefreshProgress()
    else armRefreshIdle()
  }
  ctx.effect(() => () => { clearRefreshIdleTimer(); refreshLive = null }, 'plugin-update-watch: refresh-progress timer')

  /** Coalesce manager events and state fingerprints into one plugin-change check. */
  function schedulePluginChange() {
    if (disposed) return
    pendingChange = true
    if (changeTimer !== null) return
    changeTimer = setTimeout(() => {
      changeTimer = null
      if (disposed || inFlight !== null) return
      pendingChange = false
      void startCheck('plugin-change')
    }, 250)
  }

  ctx.effect(() => ctx.on('plugin-manager/changed', () => schedulePluginChange()),
    'plugin-update-watch: plugin manager changes')

  /* Fallback for changes made outside Plugin Manager (e.g. a hand edit picked up by HMR). */
  const changePoller = setInterval(async () => {
    if (disposed || inFlight !== null || lastFingerprint === null) return
    try {
      const bundles = await ctx.pluginManager.listBundles()
      if (fingerprintOf(bundles) !== lastFingerprint) schedulePluginChange()
    } catch { /* next poll retries */ }
  }, CHANGE_POLL_MS)
  ctx.effect(() => () => clearInterval(changePoller), 'plugin-update-watch: plugin change poller')
}

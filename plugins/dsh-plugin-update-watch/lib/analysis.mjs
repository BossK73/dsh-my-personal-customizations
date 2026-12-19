/** Pure analysis for the plugin update watch. No DSH imports, so tests can load it anywhere. */

/**
 * The unmet DSH requirements of the bundle's own manifest when the installed
 * version is refused by the running DSH, else null.
 * @param {object} bundle one BundleInfo from pluginManager.listBundles()
 * @returns {Record<string, string> | null}
 */
export function blockedRequirements(bundle) {
  const error = bundle?.error
  if (!error || error.code !== 'incompatible-version') return null
  const requirements = {}
  for (const issue of Array.isArray(error.incompatible) ? error.incompatible : []) {
    if (!issue || typeof issue.requirements !== 'object' || issue.requirements === null) continue
    for (const [key, value] of Object.entries(issue.requirements)) requirements[key] = String(value)
  }
  return requirements
}

/**
 * How the bundle was installed. Registry copies can be checked with npm
 * metadata; Git copies are a network source but a pinned-commit update target
 * is not a registry version list; local links cannot be updated by the manager.
 * Anything else is kept as 'other' and reported as undetermined, never as a
 * silent local skip.
 * @param {object} bundle
 * @returns {'registry' | 'git' | 'remote' | 'local' | 'other'}
 */
export function bundleKind(bundle) {
  if (bundle?.update === 'registry') return 'registry'
  if (bundle?.update === 'git') return 'git'
  if (typeof bundle?.source === 'string') {
    if (/^(link|file):/i.test(bundle.source)) return 'local'
    if (/^(git\+|git:|https?:|ssh:)/i.test(bundle.source)) return 'remote'
  }
  return 'other'
}

/** Anything that is not a local link is treated as a network-source plugin for reporting. */
export function isNetworkFinding(finding) {
  return finding?.kind !== 'local'
}

/**
 * Turn a Git install spec into the repository's browseable https page.
 * Accepts github:owner/repo shorthand, git+https URLs, git:// and scp-like
 * git@host:path specs. Commit/path fragments and credentials are stripped.
 * @param {unknown} source bundle.source
 * @returns {string | null}
 */
export function gitWebUrl(source) {
  if (typeof source !== 'string') return null
  let spec = source.trim()
  if (spec === '') return null
  const hash = spec.indexOf('#')
  if (hash !== -1) spec = spec.slice(0, hash)
  const shorthand = /^(github|gitlab|bitbucket|gist):(.+)$/i.exec(spec)
  const scp = /^[^@\s]+@([^:/\s]+):(.+)$/.exec(spec)
  let host = null
  let pathname = null
  try {
    if (shorthand) {
      host = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org', gist: 'gist.github.com' }[shorthand[1].toLowerCase()]
      pathname = '/' + shorthand[2].replace(/^\/+/, '')
    } else if (scp) {
      host = scp[1]
      pathname = '/' + scp[2].replace(/^\/+/, '')
    } else {
      const url = new URL(spec.replace(/^git\+/i, ''))
      if (!['http:', 'https:', 'git:', 'ssh:'].includes(url.protocol)) return null
      host = url.host
      pathname = url.pathname
    }
    if (!host || !pathname) return null
    pathname = pathname.replace(/\/+$/, '').replace(/\.git$/i, '')
    if (!pathname) return null
    return new URL('https://' + host + pathname).href
  } catch { return null }
}

/**
 * Turn an npm-metadata lookup exception into a short, stable problem kind.
 * The original diagnostic stays in reason for the state file; the UI maps the
 * kind to a localized one-line reason and never prints a stack trace.
 * @param {unknown} error
 * @returns {{problem: string, reason: string, status?: number}}
 */
export function classifyLookupError(error) {
  const chunks = []
  const queue = [error]
  const seen = new Set()
  while (queue.length > 0 && chunks.length < 50) {
    const item = queue.shift()
    if (item === null || item === undefined) continue
    if (typeof item === 'string') { chunks.push(item); continue }
    if (typeof item !== 'object') { chunks.push(String(item)); continue }
    if (seen.has(item)) continue
    seen.add(item)
    if (typeof item.name === 'string' && item.name !== 'Error') chunks.push(item.name)
    if (typeof item.message === 'string') chunks.push(item.message)
    if (item.code !== undefined) chunks.push(String(item.code))
    if (item.cause !== undefined) queue.push(item.cause)
    if (Array.isArray(item.errors)) queue.push(...item.errors)
  }
  const text = chunks.join(' | ')
  const lower = text.toLowerCase()
  const statusMatch = text.match(/\bHTTP\s+(\d{3})\b/i)
  const status = statusMatch ? Number(statusMatch[1]) : null
  if (/\b(timeout|timed out|etimedout|und_err_connect_timeout)\b/i.test(text) || lower.includes('timeouterror')) {
    return { problem: 'timeout', reason: shortenReason(text) }
  }
  if (status !== null) return { problem: status === 404 ? 'not-found' : 'http', status, reason: shortenReason(text) }
  if (/\b(enotfound|eai_again|econnrefused|econnreset|econnaborted|ehostunreach|enetunreach|und_err_socket)\b/i.test(text)
      || /fetch failed|network|offline|getaddrinfo|socket hang up|certificate|tls/i.test(lower)) {
    return { problem: 'network', reason: shortenReason(text) }
  }
  if (error instanceof SyntaxError || /unexpected token|invalid json|json at position|no versions document|not valid json/i.test(lower)) {
    return { problem: 'invalid-data', reason: shortenReason(text) }
  }
  return { problem: 'unknown', reason: shortenReason(text) }
}

/**
 * The same candidate rule the shipped Plugins page uses (updateCandidate):
 * the first/newest version that declares a bundle, accepts the running DSH,
 * and is neither deprecated nor a prerelease.
 * @param {object | null | undefined} list PluginVersionList
 * @returns {string | null}
 */
export function pickCandidate(list) {
  if (!list || list.status !== 'listed' || !Array.isArray(list.versions)) return null
  const found = list.versions.find(version => version
    && version.bundle === true
    && version.incompatible === undefined
    && version.deprecated === undefined
    && version.prerelease !== true)
  return typeof found?.version === 'string' ? found.version : null
}

/** Keep transport diagnostics readable in a small toast. */
export function shortenReason(value, limit = 400) {
  const text = typeof value === 'string' ? value : value instanceof Error ? value.message : String(value)
  return text.length > limit ? text.slice(0, limit) + '…' : text
}

/**
 * One finding per installed profile bundle.
 * @param {object} bundle BundleInfo
 * @param {object | null | undefined} versionList PluginVersionList, or null when not asked
 * @param {{problem: string, reason: string} | null} [failure] a thrown lookup, if any
 */
export function buildFinding(bundle, versionList, failure = null) {
  const kind = bundleKind(bundle)
  const requirements = blockedRequirements(bundle)
  const candidate = kind === 'registry' ? pickCandidate(versionList) : null
  let trouble = null
  if (failure) trouble = { problem: String(failure.problem ?? 'unknown'), reason: shortenReason(failure.reason ?? '') }
  else if (versionList && versionList.status === 'refused') {
    trouble = { problem: String(versionList.problem ?? 'unknown'), reason: shortenReason(versionList.reason ?? '') }
  } else if (kind === 'git' || kind === 'remote') {
    trouble = { problem: 'git-source', reason: 'Git source: update compatibility cannot be checked automatically' }
  } else if (kind === 'other') {
    trouble = { problem: 'unknown-source', reason: 'plugin source cannot be classified automatically' }
  }
  if (trouble && failure && Number.isInteger(failure.status)) trouble = { ...trouble, status: failure.status }
  return {
    name: String(bundle.name),
    version: typeof bundle.version === 'string' ? bundle.version : null,
    enabled: bundle.enabled === true,
    kind,
    blocked: requirements !== null,
    requirements,
    candidate,
    failure: trouble,
    webUrl: (kind === 'git' || kind === 'remote') ? gitWebUrl(bundle.source) : null,
  }
}

/** Coarse status used for summary counts and display order. */
export function findingStatus(finding) {
  if (finding.candidate !== null) return 'update'
  /* The installed version's incompatibility is a certain result from DSH and
   * stays visible even when npm metadata could not be read. */
  if (finding.blocked) return 'blocked'
  if (finding.kind === 'local') return 'skipped'
  if (finding.failure !== null) return 'failed'
  /* Old state or an unexpected shape without a failure reason is still
   * undetermined, never silently up to date. */
  if (finding.kind !== 'registry') return 'failed'
  return 'current'
}

export function summarizeFindings(findings) {
  const summary = { updates: 0, blocked: 0, failed: 0, current: 0, skipped: 0 }
  for (const finding of findings) {
    const status = findingStatus(finding)
    if (status === 'update') summary.updates += 1
    else if (status === 'blocked') summary.blocked += 1
    else if (status === 'failed') summary.failed += 1
    else if (status === 'current') summary.current += 1
    else summary.skipped += 1
  }
  return summary
}

/** Actionable findings first, then up-to-date entries, then skipped ones. */
export function sortFindings(findings) {
  const order = { update: 0, blocked: 1, failed: 2, current: 3, skipped: 4 }
  return [...findings].sort((a, b) => order[findingStatus(a)] - order[findingStatus(b)] || a.name.localeCompare(b.name))
}

/** Fast, read-only npm metadata lookup for plugin update candidates. */

export const NPMJS_REGISTRY = 'https://registry.npmjs.org/'
export const NPMMIRROR_REGISTRY = 'https://registry.npmmirror.com/'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Return the registry URL with a trailing slash, or null for anything unusable. */
export function normalizeRegistryUrl(value) {
  if (typeof value !== 'string' || value === '') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.pathname.endsWith('/')) url.pathname += '/'
    return url.href
  } catch { return null }
}

/**
 * The registry bases worth asking for the profile, derived from pluginManager.registries().
 * `registry: null` means pnpm's own registry, which is carried in `<info>.resolved`.
 */
export function registryBases(info) {
  const out = []
  const add = value => {
    const normalized = normalizeRegistryUrl(value)
    if (normalized !== null && !out.includes(normalized)) out.push(normalized)
  }
  if (info && (typeof info.registry === 'string' || info.registry === null)) {
    if (info.registry === null) add(info.resolved)
    else add(info.registry)
  } else {
    add(info?.resolved)
  }
  for (const fallback of info?.fallbackRegistries ?? []) add(fallback)
  if (out.length === 0) out.push(NPMJS_REGISTRY)
  return out
}

/** URL of one package's full (non-abbreviated) metadata document. */
export function packumentUrl(base, name) {
  const encoded = name.startsWith('@') ? '@' + encodeURIComponent(name.slice(1)) : encodeURIComponent(name)
  return base.endsWith('/') ? base + encoded : base + '/' + encoded
}

/**
 * First/n ewes t non-prerelease, non-deprecated newer version that declares a
 * bundle and passes DSH's own compatibility evaluation. The rule mirrors the
 * Plugins page: sorted newest first by semver, require dsh.bundle object,
 * no deprecation message, no prerelease, and evaluatePluginCompatibility
 * with the profile's exemptions and the running runtime version.
 *
 * @param {unknown} packument full npm registry document
 * @param {string} installed installed semver
 * @param {string} runtimeVersion running DSH version
 * @param {Record<string, string[]>} exemptions profile exemptions
 * @param {(manifest: object, exemptions: object, runtimeVersion: string) => object | undefined} evaluate
 * @param {{ valid(v: string): string | null, gt(a: string, b: string): boolean, rcompare(a: string, b: string): number, prerelease(v: string): unknown }} semver
 * @returns {string | null}
 */
export function candidateFromPackument(packument, installed, runtimeVersion, exemptions, evaluate, semver) {
  if (!isRecord(packument) || !isRecord(packument.versions)) throw new Error('npm registry returned no versions document')
  if (semver.valid(installed) === null) throw new Error('installed version is not semver: ' + installed)
  const newer = Object.keys(packument.versions)
    .filter(version => semver.valid(version) !== null && semver.gt(version, installed))
    .sort(semver.rcompare)
  for (const version of newer) {
    const manifest = packument.versions[version]
    if (!isRecord(manifest)) continue
    if (semver.prerelease(version) !== null) continue
    if (typeof manifest.deprecated === 'string' && manifest.deprecated !== '') continue
    const dsh = manifest.dsh
    if (!isRecord(dsh) || !isRecord(dsh.bundle)) continue
    let issue
    try { issue = evaluate(manifest, exemptions, runtimeVersion) } catch { continue }
    if (issue !== undefined && issue !== null && issue.exempted !== true) continue
    return version
  }
  return null
}


/**
 * Build the complete PluginVersionList for pluginManager.listVersions from the
 * full npm packument (all version metadata comes in one response).
 *
 * Mirrors the shipped listVersions:
 * - every valid newer semver, newest first, sliced to the manager's limit;
 * - publishedAt from packument.time, tags from dist-tags;
 * - bundle flag from dsh.bundle, deprecated message, prerelease;
 * - incompatible produced by DSH's own evaluatePluginCompatibility, with a
 *   matching exemption considered compatible (no incompatible field).
 *
 * @param {unknown} packument full npm metadata document
 * @param {string} installed installed semver
 * @param {string} runtimeVersion running DSH version
 * @param {Record<string, string[]>} exemptions profile exact-version exemptions
 * @param {(manifest: object, exemptions: object, runtimeVersion: string) => any} evaluate DSH evaluator
 * @param {any} semver installed semver module
 * @param {{ name?: string, limit?: number, registry?: string | null, attempts?: any[] }} [options]
 * @returns {object} a PluginVersionList with status 'listed'
 */
export function pluginVersionListFromPackument(packument, installed, runtimeVersion, exemptions, evaluate, semver, options = {}) {
  if (!isRecord(packument) || !isRecord(packument.versions)) throw new Error('npm registry returned no versions document')
  if (semver.valid(installed) === null) throw new Error('installed version is not semver: ' + installed)
  const name = typeof options.name === 'string' && options.name !== '' ? options.name : String(packument.name ?? '')
  const allNewer = Object.keys(packument.versions)
    .filter(version => semver.valid(version) !== null && semver.gt(version, installed))
    .sort(semver.rcompare)
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 20
  const selected = allNewer.slice(0, limit)
  const time = isRecord(packument.time) ? packument.time : {}
  const distTags = isRecord(packument['dist-tags']) ? Object.entries(packument['dist-tags']) : []
  const versions = []
  for (const version of selected) {
    const fields = isRecord(packument.versions[version]) ? packument.versions[version] : {}
    const manifest = {
      name: typeof fields.name === 'string' ? fields.name : name,
      version: typeof fields.version === 'string' ? fields.version : version,
    }
    if (Object.hasOwn(fields, 'engines')) manifest.engines = fields.engines
    if (Object.hasOwn(fields, 'peerDependencies')) manifest.peerDependencies = fields.peerDependencies
    const compatibility = evaluate(manifest, exemptions, runtimeVersion)
    const dsh = isRecord(fields.dsh) ? fields.dsh : undefined
    const deprecated = typeof fields.deprecated === 'string' && fields.deprecated !== '' ? fields.deprecated : undefined
    const entry = {
      version,
      ...(typeof time[version] === 'string' ? { publishedAt: time[version] } : {}),
      tags: distTags.filter(([, tagged]) => tagged === version).map(([tag]) => tag),
      prerelease: semver.prerelease(version) !== null,
      ...(deprecated === undefined ? {} : { deprecated }),
      bundle: isRecord(dsh) && isRecord(dsh.bundle),
    }
    if (compatibility && compatibility.exempted !== true) {
      entry.incompatible = {
        name: compatibility.name, version: compatibility.version,
        runtimeVersion: compatibility.runtimeVersion, requirements: compatibility.requirements,
      }
    }
    versions.push(entry)
  }
  return {
    status: 'listed', installed, registry: options.registry ?? null,
    attempts: Array.isArray(options.attempts) ? options.attempts : [],
    versions, omitted: allNewer.length - selected.length,
  }
}

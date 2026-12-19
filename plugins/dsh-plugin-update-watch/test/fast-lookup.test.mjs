import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { candidateFromPackument, normalizeRegistryUrl, packumentUrl, pluginVersionListFromPackument, registryBases } from '../lib/fast-lookup.mjs'

const anchor = process.env.DSH_TEST_ANCHOR
if (!anchor) throw new Error('set DSH_TEST_ANCHOR to the DSH installation package.json')
const semverModule = await import(pathToFileURL(createRequire(anchor).resolve('semver')).href)
const semver = semverModule.default ?? semverModule

const evaluate = (manifest, exemptions, runtime) => {
  // minimal stand-in for DSH's evaluator, using the same semver includePrerelease rule
  const range = manifest.engines?.dsh
  if (range === undefined) return undefined
  return semver.satisfies(runtime, range, { includePrerelease: true }) ? undefined : { requirements: { 'engines.dsh': range }, exempted: false }
}
const manifest = (version, extra = {}) => ({ name: 'p', version, dsh: { bundle: { patch: './cordis.patch.yml' } }, ...extra })
const doc = entries => ({ name: 'p', versions: Object.fromEntries(entries.map(v => [v.version, v])) })
const runtime = '0.3.0-rc.3'

test('candidateFromPackument selects the first compatible stable bundle version newest-first', () => {
  const packument = doc([
    manifest('1.0.0'),
    manifest('1.1.0'),
    manifest('1.2.0', { prerelease: true }),
    manifest('1.3.0', { deprecated: 'bad release' }),
    manifest('1.4.0', { engines: { dsh: '^0.2.0' } }),
    manifest('1.5.0', { dsh: { patch: './x.yml' } }),
    manifest('1.6.0'),
  ])
  assert.equal(candidateFromPackument(packument, '1.0.0', runtime, {}, evaluate, semver), '1.6.0')
})

test('candidateFromPackument ignores incompatible, deprecated, prerelease, non-bundle versions and old versions', () => {
  const packument = doc([
    manifest('1.0.0'),
    manifest('1.1.0', { engines: { dsh: '^0.2.0' } }),
    manifest('1.2.0', { deprecated: 'old' }),
    manifest('1.3.0-rc.1'),
    manifest('1.4.0', { dsh: { client: {} } }),
  ])
  assert.equal(candidateFromPackument(packument, '1.0.0', runtime, {}, evaluate, semver), null)
})

test('candidateFromPackument accepts a matching exact-version exemption and ignores malformed manifests', () => {
  const packument = doc([
    manifest('1.1.0', { engines: { dsh: '^0.2.0' } }),
    manifest('1.2.0'),
  ])
  const ex = { 'p@1.1.0': ['0.3.0-rc.3'] }
  assert.equal(candidateFromPackument(packument, '1.0.0', runtime, ex, (m, ex2, r) => (m.version === '1.1.0' ? { requirements: {}, exempted: true } : undefined), semver), '1.2.0')
})

test('registry helpers normalise bases, handle null own registry, de-duplicate and encode scoped names', () => {
  assert.equal(normalizeRegistryUrl('https://registry.npmjs.org'), 'https://registry.npmjs.org/')
  assert.equal(normalizeRegistryUrl('ftp://bad'), null)
  assert.equal(normalizeRegistryUrl(null), null)
  assert.deepEqual(registryBases({ registry: null, resolved: 'https://registry.npmjs.org/', fallbackRegistries: ['https://registry.npmmirror.com'] }),
    ['https://registry.npmjs.org/', 'https://registry.npmmirror.com/'])
  assert.deepEqual(registryBases({ registry: 'https://npm.example/', resolved: null, fallbackRegistries: [] }), ['https://npm.example/'])
  assert.deepEqual(registryBases({ resolved: null, fallbackRegistries: [] }), ['https://registry.npmjs.org/'])
  assert.equal(packumentUrl('https://registry.npmjs.org/', '@scope/pkg'), 'https://registry.npmjs.org/@scope%2Fpkg')
  assert.equal(packumentUrl('https://registry.npmjs.org/', 'pkg'), 'https://registry.npmjs.org/pkg')
})


test('pluginVersionListFromPackument builds the complete official PluginVersionList shape', () => {
  const versions = {
    '1.0.0': manifest('1.0.0'),
    '1.1.0': manifest('1.1.0'),
    '1.2.0-rc.1': manifest('1.2.0-rc.1'),
    '1.3.0': manifest('1.3.0', { deprecated: 'old release' }),
    '1.4.0': manifest('1.4.0', { engines: { dsh: '^0.2.0' } }),
    '1.5.0': manifest('1.5.0', { dsh: { client: {} } }),
    '1.6.0': manifest('1.6.0', { engines: { dsh: '^0.2.0' } }),
    '1.7.0': manifest('1.7.0'),
  }
  const packument = {
    name: 'p', versions,
    time: { '1.1.0': '2025-01-01T00:00:00Z', '1.7.0': '2025-02-01T00:00:00Z' },
    'dist-tags': { latest: '1.7.0', old: '1.1.0', next: '1.2.0-rc.1' },
  }
  const strictEvaluate = (m, ex, rt) => {
    if (m.engines?.dsh && !semver.satisfies(rt, m.engines.dsh, { includePrerelease: true })) {
      return { name: m.name, version: m.version, runtimeVersion: rt, requirements: { 'engines.dsh': m.engines.dsh }, exempted: ex[m.name + '@' + m.version]?.includes(rt) === true }
    }
    return undefined
  }
  const out = pluginVersionListFromPackument(packument, '1.0.0', runtime, { 'p@1.6.0': [runtime] }, strictEvaluate, semver,
    { name: 'p', limit: 20, registry: 'https://registry.test/', attempts: [{ registry: 'https://registry.test/' }] })
  assert.equal(out.status, 'listed')
  assert.equal(out.installed, '1.0.0')
  assert.equal(out.registry, 'https://registry.test/')
  assert.deepEqual(out.attempts, [{ registry: 'https://registry.test/' }])
  assert.deepEqual(out.versions.map(v => v.version), ['1.7.0', '1.6.0', '1.5.0', '1.4.0', '1.3.0', '1.2.0-rc.1', '1.1.0'])
  const by = Object.fromEntries(out.versions.map(v => [v.version, v]))
  assert.equal(by['1.7.0'].publishedAt, '2025-02-01T00:00:00Z')
  assert.deepEqual(by['1.7.0'].tags, ['latest'])
  assert.equal(by['1.1.0'].tags.includes('old'), true)
  assert.equal(by['1.2.0-rc.1'].prerelease, true)
  assert.equal(by['1.2.0-rc.1'].tags.includes('next'), true)
  assert.equal(by['1.3.0'].deprecated, 'old release')
  assert.equal(by['1.5.0'].bundle, false)
  assert.deepEqual(by['1.4.0'].incompatible, { name: 'p', version: '1.4.0', runtimeVersion: runtime, requirements: { 'engines.dsh': '^0.2.0' } })
  assert.equal(by['1.6.0'].incompatible, undefined, 'exact-version exempted incompatibility is treated as compatible')
  assert.equal(out.omitted, 0)
  const limited = pluginVersionListFromPackument(packument, '1.0.0', runtime, {}, strictEvaluate, semver, { name: 'p', limit: 2, registry: 'https://registry.test/' })
  assert.equal(limited.versions.length, 2)
  assert.equal(limited.omitted, 5)
  assert.throws(() => pluginVersionListFromPackument({ name: 'p' }, '1.0.0', runtime, {}, strictEvaluate, semver), /versions document/)
})

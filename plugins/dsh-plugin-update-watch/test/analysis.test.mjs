import test from 'node:test'
import assert from 'node:assert/strict'
import {
  blockedRequirements, bundleKind, pickCandidate, buildFinding, findingStatus,
  summarizeFindings, sortFindings, classifyLookupError, gitWebUrl,
} from '../lib/analysis.mjs'

const listed = (versions) => ({
  status: 'listed', installed: '1.0.0', registry: null, attempts: [], versions, omitted: 0,
})
const blockedBundle = (name = 'bad-plugin', requirements = { 'engines.dsh': '^0.2.0' }) => ({
  name,
  version: '1.0.0',
  installed: true,
  enabled: true,
  availability: 'profile',
  update: 'registry',
  source: name + '@1.0.0',
  error: {
    code: 'incompatible-version',
    incompatible: [{ name, version: '1.0.0', runtimeVersion: '0.3.0-rc.3', requirements }],
  },
})
const healthyBundle = (name = 'good-plugin') => ({
  name, version: '1.0.0', installed: true, enabled: true, availability: 'profile',
  update: 'registry', source: name + '@1.0.0',
})

test('pickCandidate uses the Plugins page rule', () => {
  const verdict = listed([
    { version: '2.0.0', bundle: true, prerelease: true, tags: [] },
    { version: '1.9.0', bundle: true, incompatible: { requirements: {} }, tags: [] },
    { version: '1.8.0', bundle: true, deprecated: 'superseded', tags: [] },
    { version: '1.7.0', bundle: false, tags: [] },
    { version: '1.6.0', bundle: true, tags: [] },
  ])
  assert.equal(pickCandidate(verdict), '1.6.0')
})

test('pickCandidate returns null for a refusal or no list', () => {
  assert.equal(pickCandidate(null), null)
  assert.equal(pickCandidate({ status: 'refused', problem: 'network', reason: 'offline', attempts: [] }), null)
  assert.equal(pickCandidate(listed([])), null)
})

test('blockedRequirements reads only incompatible-version errors', () => {
  assert.deepEqual(blockedRequirements(blockedBundle()), { 'engines.dsh': '^0.2.0' })
  assert.equal(blockedRequirements(healthyBundle()), null)
  assert.equal(blockedRequirements({ error: { code: 'operation-error' } }), null)
})

test('buildFinding marks a blocked bundle with a compatible newer candidate as an update', () => {
  const finding = buildFinding(blockedBundle(), listed([
    { version: '1.1.0', bundle: true, tags: [] },
  ]))
  assert.equal(finding.blocked, true)
  assert.equal(finding.candidate, '1.1.0')
  assert.equal(finding.failure, null)
  assert.equal(findingStatus(finding), 'update')
})

test('buildFinding distinguishes blocked with no candidate, current, failed and skipped', () => {
  const blocked = buildFinding(blockedBundle(), listed([]))
  assert.equal(findingStatus(blocked), 'blocked')
  assert.equal(blocked.candidate, null)
  const current = buildFinding(healthyBundle(), listed([]))
  assert.equal(findingStatus(current), 'current')
  const failed = buildFinding(healthyBundle(), {
    status: 'refused', problem: 'network', reason: 'offline', attempts: [],
  })
  assert.equal(findingStatus(failed), 'failed')
  assert.deepEqual(failed.failure, { problem: 'network', reason: 'offline' })
  const skipped = buildFinding({ name: 'local-one', version: '1.0.0', installed: true, enabled: true,
    availability: 'profile', source: 'link:C:/tmp/local-one' }, null)
  assert.equal(findingStatus(skipped), 'skipped')
  assert.equal(skipped.kind, 'local')
})

test('buildFinding keeps a thrown lookup as a failure', () => {
  const finding = buildFinding(healthyBundle(), null, { problem: 'exception', reason: 'timeout' })
  assert.equal(finding.failure.problem, 'exception')
  assert.equal(findingStatus(finding), 'failed')
})

test('bundleKind recognises registry, git, local and other sources', () => {
  assert.equal(bundleKind({ update: 'registry' }), 'registry')
  assert.equal(bundleKind({ update: 'git' }), 'git')
  assert.equal(bundleKind({ source: 'link:C:/project/x' }), 'local')
  assert.equal(bundleKind({ source: 'file:C:/project/x' }), 'local')
  assert.equal(bundleKind({ source: 'https://github.com/example/plugin' }), 'remote')
  assert.equal(bundleKind({ source: 'git+https://github.com/example/plugin.git#abc' }), 'remote')
  assert.equal(bundleKind({}), 'other')
})

test('summary counts each finding once and sorting puts actionable ones first', () => {
  const findings = [
    buildFinding(healthyBundle('zzz-current'), listed([])),
    buildFinding(healthyBundle('aaa-update'), listed([{ version: '1.1.0', bundle: true, tags: [] }])),
    buildFinding(blockedBundle('bbb-blocked'), listed([])),
    buildFinding(healthyBundle('ccc-failed'), { status: 'refused', problem: 'network', reason: 'offline', attempts: [] }),
    buildFinding({ name: 'ddd-local', version: '1.0.0', enabled: true, installed: true, availability: 'profile', source: 'link:C:/tmp/ddd-local' }, null),
  ]
  assert.deepEqual(summarizeFindings(findings), { updates: 1, blocked: 1, failed: 1, current: 1, skipped: 1 })
  assert.deepEqual(sortFindings(findings).map(f => findingStatus(f)), ['update', 'blocked', 'failed', 'current', 'skipped'])
})

test('findings without a version or unknown shapes do not throw', () => {
  const finding = buildFinding({ name: 'odd' }, undefined)
  assert.equal(finding.kind, 'other')
  assert.equal(finding.status, undefined)
  assert.equal(findingStatus(finding), 'failed', 'an unclassifiable source must be listed, not silently skipped')
  assert.equal(finding.failure.problem, 'unknown-source')
})

test('network sources without registry data are explicitly unknown, not local skips', () => {
  const git = buildFinding({ name: 'git-one', version: '1.0.0', installed: true, enabled: true,
    availability: 'profile', update: 'git', source: 'git+https://github.com/example/plugin.git#abc' }, null)
  assert.equal(git.kind, 'git')
  assert.equal(findingStatus(git), 'failed')
  assert.equal(git.failure.problem, 'git-source')
  assert.equal(git.webUrl, 'https://github.com/example/plugin')
  const remote = buildFinding({ name: 'remote-one', version: '1.0.0', installed: true, enabled: true,
    availability: 'profile', source: 'https://example.test/plugin.tgz' }, null)
  assert.equal(remote.kind, 'remote')
  assert.equal(findingStatus(remote), 'failed')
  assert.equal(remote.failure.problem, 'git-source')
})

test('a blocked installed version stays blocked when npm lookup also failed', () => {
  const finding = buildFinding(blockedBundle(), null, { problem: 'network', reason: 'offline' })
  assert.equal(findingStatus(finding), 'blocked')
  assert.equal(finding.blocked, true)
  assert.equal(finding.failure.problem, 'network')
})

test('classifyLookupError makes short stable failure categories', () => {
  assert.equal(classifyLookupError(new Error('network down')).problem, 'network')
  const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
  assert.equal(classifyLookupError(timeout).problem, 'timeout')
  const notFound = classifyLookupError(new Error('HTTP 404 from https://registry.test/foo'))
  assert.equal(notFound.problem, 'not-found')
  assert.equal(notFound.status, 404)
  const http = classifyLookupError(new Error('HTTP 503 from https://registry.test/foo'))
  assert.equal(http.problem, 'http')
  assert.equal(http.status, 503)
  assert.equal(classifyLookupError(new SyntaxError('Unexpected token < in JSON')).problem, 'invalid-data')
  assert.equal(classifyLookupError(new Error('npm registry returned no versions document')).problem, 'invalid-data')
  const nested = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND registry.test'), { code: 'ENOTFOUND' }) })
  assert.equal(classifyLookupError(nested).problem, 'network')
  assert.equal(classifyLookupError(new Error('odd happenstance')).problem, 'unknown')
})

test('gitWebUrl derives a browser page from Git install specs and strips credentials/fragments', () => {
  assert.equal(gitWebUrl('github:owner/repo#0123456789abcdef0123456789abcdef01234567'), 'https://github.com/owner/repo')
  assert.equal(gitWebUrl('git+https://github.com/owner/repo.git#abc'), 'https://github.com/owner/repo')
  assert.equal(gitWebUrl('git@github.com:owner/repo.git'), 'https://github.com/owner/repo')
  assert.equal(gitWebUrl('git+ssh://git@gitlab.com/group/sub/repo.git'), 'https://gitlab.com/group/sub/repo')
  assert.equal(gitWebUrl('https://user:secret@github.com/owner/repo.git#readme'), 'https://github.com/owner/repo')
  assert.equal(gitWebUrl('link:C:/tmp/plugin'), null)
  assert.equal(gitWebUrl('not a repository'), null)
})

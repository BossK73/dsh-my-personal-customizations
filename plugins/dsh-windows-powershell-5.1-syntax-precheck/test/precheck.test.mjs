import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as plugin from '../index.js'
import { PowerShellSyntaxParser, isWindowsPowerShell51, describeSyntaxErrors } from '../lib/precheck.mjs'

const PS51 = join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const hasPS51 = existsSync(PS51)

test('manifest and localization exist', async () => {
  const listed = plugin.name
  assert.equal(listed, 'windows-powershell-5.1-syntax-precheck')
  assert.deepEqual(plugin.inject, ['shell', 'connection', 'tools'])
  assert.equal(isWindowsPowerShell51({ major: 5, minor: 1 }), true)
  assert.equal(isWindowsPowerShell51({ major: 7, minor: 4 }), false)
  const text = describeSyntaxErrors([{ line: 3, column: 2, message: 'bad' }, { line: 4, column: 1, message: 'also bad' }])
  assert.match(text, /第 3 行第 2 列/)
  assert.match(text, /另有 1 个语法错误/)
})

test('the Windows PowerShell 5.1 parser accepts valid syntax and reports 5.1-incompatible grammar', { skip: !hasPS51 }, async (t) => {
  const parser = new PowerShellSyntaxParser(PS51)
  t.after(() => parser.dispose())
  const good = await parser.check('if ($true) { Write-Output 1 } else { Write-Output 2 }\nGet-ChildItem | Measure-Object')
  assert.equal(good.major, 5)
  assert.equal(good.minor, 1)
  assert.deepEqual(good.errors, [])
  const and = await parser.check('foo && bar')
  assert.ok(and.errors.length >= 1)
  assert.equal(and.errors[0].line, 1)
  assert.equal(and.errors[0].column, 5)
  assert.match(and.errors[0].message, /&&/)
  const co = await parser.check('$x = $null; $x ?? 2')
  assert.ok(co.errors.length >= 1)
  assert.match(co.errors[0].message, /\?\?/)
  const ternary = await parser.check('$true ? 1 : 2')
  assert.ok(ternary.errors.length >= 1)
  const multiline = await parser.check('Write-Output one\nif ($true) {\n  $x = 1\n  $y = $x ?? 2\n}')
  assert.equal(multiline.errors[0].line, 4)
  const semantic = await parser.check('Get-ChildItem | ForEach-Object -Parallel { $_ }')
  assert.deepEqual(semantic.errors, [], 'parameter availability is not a syntax error in the 5.1 parser')
})

test('parser requests are concurrent and later checks do not rescan from a cold process', { skip: !hasPS51 }, async (t) => {
  const parser = new PowerShellSyntaxParser(PS51)
  t.after(() => parser.dispose())
  const first = await parser.check('Write-Output first')
  assert.deepEqual(first.errors, [])
  const started = Date.now()
  const checks = await Promise.all([
    parser.check('foo && bar'),
    parser.check('Write-Output okay'),
    parser.check('$true ? 1 : 2'),
    parser.check('Write-Output 中文'),
  ])
  assert.deepEqual(checks.map((result) => result.errors.length), [1, 0, 1, 0])
  assert.ok(Date.now() - started < 5000, 'the persistent parser should handle concurrent checks promptly')
  parser.dispose()
  await assert.rejects(() => parser.check('Write-Output after dispose'), /disposed/)
})

function makeHostFixture() {
  const routes = []
  const disposers = []
  const listeners = new Map()
  const warnings = []
  const guards = []
  const ctx = {
    shell: { program: { executable: PS51 } },
    tools: { guard(guard) { guards.push(guard); return () => {} } },
    connection: { fetch: { register(route) { routes.push(route); return () => {} } } },
    logger() { return { info() {}, warn(message) { warnings.push(String(message)) }, error() {} } },
    on(name, listener) { listeners.set(name, listener); return () => { if (listeners.get(name) === listener) listeners.delete(name) } },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
  }
  plugin.apply(ctx)
  return { routes, disposers, listeners, warnings, guards, ctx }
}

test('the Host guard denies only failed pwsh syntax checks and exposes the result state', { skip: !hasPS51 }, async (t) => {
  const fixture = makeHostFixture()
  t.after(() => { for (const dispose of fixture.disposers.reverse()) dispose() })
  assert.equal(fixture.routes.length, 1)
  assert.equal(fixture.routes[0].path, '/api/windows-powershell-5.1-syntax-precheck.state')
  assert.deepEqual(fixture.routes[0].methods, ['GET'])
  const listener = fixture.listeners.get('tools/pre-execute')
  assert.equal(typeof listener, 'function')
  const initial = await (await fixture.routes[0].fetch(new Request('http://localhost/api/windows-powershell-5.1-syntax-precheck.state'))).json()
  assert.equal(initial.lastBlocked, null)
  assert.equal(initial.checked, 0)

  const signal = new AbortController().signal
  let passed = 0
  const allowed = await listener({ name: 'pwsh', arguments: { command: 'Write-Output ok' }, signal, token: Symbol('allowed-call') }, async () => { passed += 1; return { kind: 'allow', marker: 'next' } })
  assert.equal(allowed.marker, 'next')
  assert.equal(passed, 1)

  const deniedToken = Symbol('denied-call')
  let afterBlockCalled = false
  const denied = await listener({ name: 'pwsh', arguments: { command: 'foo && bar' }, signal, token: deniedToken }, async () => { afterBlockCalled = true; return { kind: 'allow' } })
  assert.equal(denied.kind, 'deny')
  assert.equal(fixture.guards.length, 1)
  assert.equal(fixture.guards[0]({ token: deniedToken }), denied.reason, 'the monotonic guard repeats the denial for this execution token')
  assert.equal(fixture.guards[0]({ token: Symbol('another-call') }), undefined)
  assert.match(denied.reason, /Windows PowerShell 5.1 语法预检未通过/)
  assert.match(denied.reason, /第 1 行第 5 列/)
  assert.equal(afterBlockCalled, false, 'a denied command must not be handed to the next listener/executor')

  let nonPwshPassed = 0
  await listener({ name: 'read_file', arguments: { path: 'x' }, signal }, async () => { nonPwshPassed += 1; return { kind: 'allow' } })
  assert.equal(nonPwshPassed, 1)

  await listener({ name: 'pwsh', arguments: { command: 'Get-ChildItem | ForEach-Object -Parallel { $_ }' }, signal, token: Symbol('semantic-call') }, async () => ({ kind: 'allow' }))
  assert.equal(passed, 1, 'semantic parameter failure is not a syntax deny')
  const state = await (await fixture.routes[0].fetch(new Request('http://localhost/api/windows-powershell-5.1-syntax-precheck.state'))).json()
  assert.equal(state.checked, 3)
  assert.equal(state.blocked, 1)
  assert.equal(state.lastBlocked.errors[0].line, 1)
  assert.equal(state.lastBlocked.errors[0].column, 5)
  assert.equal(state.shellVersion, '5.1')
  assert.equal(state.unavailable, null)
})

test('a guard failure fails open and cannot trap an otherwise valid pwsh call', async () => {
  const fixture = makeHostFixture()
  // Make the configured executable invalid without affecting the real filesystem.
  fixture.ctx.shell.program.executable = join('Z:\\missing', 'powershell.exe')
  try {
    const listener = fixture.listeners.get('tools/pre-execute')
    let passed = false
    const result = await listener({ name: 'pwsh', arguments: { command: 'Write-Output ok' }, signal: new AbortController().signal }, async () => { passed = true; return { kind: 'allow' } })
    assert.equal(result.kind, 'allow')
    assert.equal(passed, true)
    const state = await (await fixture.routes[0].fetch(new Request('http://localhost/api/windows-powershell-5.1-syntax-precheck.state'))).json()
    assert.ok(typeof state.unavailable === 'string' && state.unavailable.length > 0)
  } finally { for (const dispose of fixture.disposers.reverse()) dispose() }
})

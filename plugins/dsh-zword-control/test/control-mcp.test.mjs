import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createController } from '../lib/control.mjs'
import { ensureToken, generateToken, zwordMcpEntry } from '../lib/mcp.mjs'

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-zword-control-'))
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

function fakeCredentials(initial) {
  let value = initial
  return {
    async resolve(ref) { return value ? { value } : undefined },
    async set(ref, next) { value = next },
  }
}

function fakeManager() {
  const registrations = new Map()
  const list = () => [...registrations.keys()].map(name => ({ name, status: { state: 'connected' } }))
  return {
    registers: [],
    list,
    register(name, entry) {
      registrations.set(name, entry)
      this.registers.push({ name, entry })
      return () => { registrations.delete(name) }
    },
    has(name) { return registrations.has(name) },
  }
}

function fakeInstall(downloaded = false) {
  return async () => ({ root: 'C:/fake/zword', mcpExe: 'C:/fake/zword-mcp.exe', zwordExe: 'C:/fake/zword.exe', store: 'C:/fake/store', samples: 'C:/fake/samples', downloaded })
}

test('ensureToken keeps an existing token and creates 48-hex when absent', async () => {
  const existing = await ensureToken(fakeCredentials('already-there'))
  assert.deepEqual({ token: existing.token, created: existing.created }, { token: 'already-there', created: false })
  const creds = fakeCredentials(undefined)
  const created = await ensureToken(creds)
  assert.equal(created.created, true)
  assert.equal(created.token.length, 48)
  assert.match(created.token, /^[0-9a-f]{48}$/)
  assert.equal((await creds.resolve('ZWORD_MCP_HTTP_TOKEN')).value, created.token)
  assert.notEqual(generateToken(), generateToken())
})

test('zwordMcpEntry uses the credential template and on-demand tools', () => {
  const entry = zwordMcpEntry({ toolCallTimeoutMs: 3600000, startupTimeoutMs: 10000 })
  assert.equal(entry.transport, 'streamable-http')
  assert.equal(entry.url, 'http://127.0.0.1:8765/mcp')
  assert.equal(entry.headers.Authorization, 'Bearer ${credential:ZWORD_MCP_HTTP_TOKEN}')
  assert.equal(entry.toolLoading, 'on-demand')
  assert.equal(entry.toolCallTimeoutMs, 3600000)
  assert.equal(entry.startupTimeoutMs, 10000)
})

test('activating starts zword, registers MCP, and disabling stops and unregisters', async () => {
  await withTemp(async (dir) => {
    const events = []
    let terminated = null
    let alive = true
    const manager = fakeManager()
    const controller = createController({
      root: dir,
      credentials: fakeCredentials(undefined),
      mcpManager: manager,
      ensureZwordImpl: fakeInstall(true),
      spawnImpl: (options) => { events.push(['spawn', options.root]); return { pid: 4242, isAlive: () => alive } },
      waitReadyImpl: async () => { events.push(['ready']); return { url: 'x' } },
      terminateImpl: (pid) => { terminated = pid; alive = false; events.push(['terminate', pid]) },
      probeImpl: async () => false,
      toolCallTimeoutMs: 1234,
      startupTimeoutMs: 5000,
    })
    const state = await controller.activate()
    assert.equal(state.phase, 'ready')
    assert.equal(state.pid, 4242)
    assert.equal(manager.has('zword'), true)
    assert.equal(manager.registers[0].entry.toolCallTimeoutMs, 1234)
    assert.deepEqual(events, [['spawn', dir], ['ready']])
    await controller.deactivate()
    assert.equal(manager.has('zword'), false, 'disabling unregisters the MCP server')
    assert.equal(terminated, 4242, 'disabling terminates the owned zword process')
    assert.equal(alive, false)
  })
})

test('an already running zword is adopted by PID and stopped on disable', async () => {
  await withTemp(async (dir) => {
    let spawned = false
    let terminated = null
    const existingPid = process.pid
    const manager = fakeManager()
    const controller = createController({
      root: dir,
      credentials: fakeCredentials('tok'),
      mcpManager: manager,
      ensureZwordImpl: fakeInstall(false),
      spawnImpl: () => { spawned = true; throw new Error('must not spawn') },
      waitReadyImpl: async () => { throw new Error('must not wait') },
      terminateImpl: (pid) => { terminated = pid },
      probeImpl: async () => true,
      findListenerImpl: () => existingPid,
    })
    const state = await controller.activate()
    assert.equal(state.phase, 'ready')
    assert.equal(state.ownedProcess, false)
    assert.equal(state.adoptedProcess, true)
    assert.equal(state.pid, existingPid)
    assert.equal(spawned, false)
    await controller.deactivate()
    assert.equal(terminated, existingPid, 'an adopted zword listener is stopped to release resources')
    assert.equal(manager.has('zword'), false)
  })
})

test('startup failure removes the MCP registration and stops the spawned process', async () => {
  await withTemp(async (dir) => {
    let terminated = null
    let alive = true
    const manager = fakeManager()
    const controller = createController({
      root: dir,
      credentials: fakeCredentials('tok'),
      mcpManager: manager,
      ensureZwordImpl: fakeInstall(false),
      spawnImpl: () => ({ pid: 99, isAlive: () => alive }),
      waitReadyImpl: async () => { throw new Error('zword never became ready') },
      terminateImpl: (pid) => { terminated = pid; alive = false },
      probeImpl: async () => false,
      startupTimeoutMs: 100,
    })
    await assert.rejects(() => controller.activate(), /never became ready/)
    assert.equal(terminated, 99)
    assert.equal(manager.has('zword'), false)
    assert.equal(controller.state().phase, 'failed')
    assert.match(controller.state().error, /never became ready/)
  })
})

test('deactivate during installation aborts the in-flight download and does not register', async () => {
  await withTemp(async (dir) => {
    let sawSignal = null
    let resolveInstall
    const manager = fakeManager()
    const controller = createController({
      root: dir,
      credentials: fakeCredentials('tok'),
      mcpManager: manager,
      ensureZwordImpl: async ({ signal }) => {
        sawSignal = signal
        await new Promise(resolve => { resolveInstall = resolve })
        if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        return { root: dir, mcpExe: 'x', zwordExe: 'y', store: dir, samples: dir, downloaded: true }
      },
      probeImpl: async () => false,
      spawnImpl: () => { throw new Error('must not spawn after disable') },
    })
    const pending = controller.activate(new AbortController().signal).catch(error => error)
    await new Promise(resolve => setTimeout(resolve, 10))
    const disable = controller.deactivate()
    // simulate the install resolving after abort
    resolveInstall()
    await pending
    await disable
    assert.equal(sawSignal?.aborted ?? false, true, 'deactivate aborts the in-flight download signal')
    assert.equal(manager.has('zword'), false)
  })
})

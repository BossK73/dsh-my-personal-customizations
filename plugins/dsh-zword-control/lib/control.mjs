import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ensureZword, defaultZwordRoot } from './install.mjs'
import { ensureToken, zwordMcpEntry, zwordMcpUrl } from './mcp.mjs'
import { findZwordListenerPid, spawnZwordServer, terminateProcessTree, waitForZwordReady } from './process.mjs'

export const STATE_FILE = 'zword-control-state.json'
export const DEFAULT_HOST = '127.0.0.1'
export const DEFAULT_PORT = 8765

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function abortError() {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function statePathFor(root) {
  return join(root, STATE_FILE)
}

export async function readControlState(root) {
  try {
    return JSON.parse(await readFile(statePathFor(root), 'utf8'))
  } catch {
    return null
  }
}

/** Persist only non-sensitive lifecycle metadata; the bearer token stays in DSH credentials. */
export async function writeControlState(root, state) {
  const file = statePathFor(root)
  await mkdir(dirname(file), { recursive: true })
  const temporary = file + '.tmp-' + process.pid
  await writeFile(temporary, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8')
  await rename(temporary, file)
}

async function probeExisting(options) {
  const { root, token, host = DEFAULT_HOST, port = DEFAULT_PORT, timeoutMs = 3000, fetchImpl = globalThis.fetch } = options
  try {
    const response = await fetchImpl(zwordMcpUrl(host, port), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'dsh-zword-control', version: '1.0.0' } },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await response.text()
    return response.ok && /"serverInfo"\s*:/.test(text)
  } catch {
    return false
  }
}

/**
 * Lifecycle for one plugin activation. Dependencies are injectable so the
 * download, startup, registration and cleanup paths can be tested without
 * starting a real zword process.
 */
export function createController(options) {
  const {
    root = defaultZwordRoot(),
    credentials,
    mcpManager,
    logger = { info() {}, warn() {}, error() {}, debug() {} },
    host = DEFAULT_HOST,
    port = DEFAULT_PORT,
    version = '0.2.7',
    tools = 'compact',
    toolCallTimeoutMs = 300000,
    startupTimeoutMs = 30000,
    serverName = 'zword',
    fetchImpl = globalThis.fetch,
    ensureZwordImpl = ensureZword,
    ensureTokenImpl = ensureToken,
    spawnImpl = spawnZwordServer,
    waitReadyImpl = waitForZwordReady,
    terminateImpl = terminateProcessTree,
    probeImpl = probeExisting,
    findListenerImpl = findZwordListenerPid,
    downloadUrl,
    onProgress,
    retryOptions,
  } = options
  let activation = null
  let disposeRegistration = null
  let processHandle = null
  let ownedProcess = false
  let adoptedProcess = false
  let token = null
  let disposed = false
  let state = { phase: 'idle' }
  let report = () => {}
  let stateWrite = Promise.resolve()
  let disposeAbort = new AbortController()

  function reportState() {
    const pid = state.pid ?? processHandle?.pid ?? null
    const alive = processHandle?.isAlive?.() ?? pidAlive(pid)
    return {
      phase: state.phase,
      serverName,
      url: zwordMcpUrl(host, port),
      root,
      pid,
      alive,
      ownedProcess,
      adoptedProcess,
      installed: state.installed ?? null,
      error: state.error ?? null,
      startedAt: state.startedAt ?? null,
      updatedAt: state.updatedAt ?? null,
    }
  }

  function setState(next) {
    state = { ...state, ...next, updatedAt: new Date().toISOString() }
    report(reportState())
    stateWrite = stateWrite.then(() => writeControlState(root, {
      phase: state.phase,
      pid: state.pid ?? null,
      ownedProcess,
      updatedAt: state.updatedAt,
    })).catch(() => {})
  }

  async function flushState() {
    await stateWrite.catch(() => {})
  }

  async function stopOwnedProcess() {
    if (!processHandle) return
    const pid = processHandle.pid
    const alive = processHandle.isAlive?.() ?? pidAlive(pid)
    if ((ownedProcess || adoptedProcess) && alive && pid) terminateImpl(pid)
    processHandle = null
    adoptedProcess = false
  }

  async function activate(signal) {
    if (disposed) throw abortError()
    if (activation) return activation
    activation = (async () => {
      const combinedSignal = signal
        ? AbortSignal.any([signal, disposeAbort.signal])
        : disposeAbort.signal
      const startedAt = new Date().toISOString()
      setState({ phase: 'installing', error: null, startedAt, pid: null })
      try {
        const installed = await ensureZwordImpl({
          root, version, downloadUrl, signal: combinedSignal, fetchImpl, onProgress, ...retryOptions,
        })
        if (disposed || combinedSignal.aborted) throw abortError()
        const ensured = await ensureTokenImpl(credentials)
        token = ensured.token
        if (disposed || combinedSignal.aborted) throw abortError()
        setState({ phase: 'starting', installed: { root: installed.root, downloaded: installed.downloaded } })

        // Reuse a zword process only when it answers with the current token.
        const saved = await readControlState(root).catch(() => null)
        let reused = false
        if (saved?.pid && pidAlive(saved.pid)) {
          const answers = await probeImpl({ root, token, host, port, fetchImpl })
          if (answers) {
            reused = true
            ownedProcess = saved.ownedProcess === true
            processHandle = { pid: saved.pid, isAlive: () => pidAlive(saved.pid) }
            setState({ pid: saved.pid })
          }
        }
        if (!reused && await probeImpl({ root, token, host, port, fetchImpl })) {
          // An already listening zword (for example started manually) is reused
          // and adopted so disabling the plugin releases its resources. Only a
          // listener we can attribute to zword-mcp.exe receives a PID to stop.
          reused = true
          const existingPid = findListenerImpl(port)
          if (existingPid) {
            adoptedProcess = true
            ownedProcess = false
            processHandle = { pid: existingPid, isAlive: () => pidAlive(existingPid) }
            setState({ pid: existingPid })
          } else {
            processHandle = null
            setState({ pid: null })
          }
        }
        if (!reused) {
          processHandle = spawnImpl({
            root,
            mcpExe: installed.mcpExe,
            token,
            host,
            port,
            tools,
            store: installed.store,
            importRoot: installed.samples,
          })
          ownedProcess = true
          setState({ pid: processHandle.pid ?? null })
          logger.info('zword-mcp started (pid ' + processHandle.pid + ')')
          await waitReadyImpl({
            url: zwordMcpUrl(host, port),
            token,
            timeoutMs: startupTimeoutMs,
            signal: combinedSignal,
            fetchImpl,
            isProcessAlive: () => processHandle?.isAlive?.() ?? false,
          })
        }
        if (disposed || combinedSignal.aborted) throw abortError()
        setState({ phase: 'registering', pid: processHandle?.pid ?? state.pid ?? null })
        const entry = zwordMcpEntry({ host, port, toolCallTimeoutMs, startupTimeoutMs })
        try {
          disposeRegistration = mcpManager.register(serverName, entry)
        } catch (error) {
          if (/already configured or registered/.test(messageOf(error))) {
            throw new Error('MCP server "' + serverName + '" is already registered; remove the old mcp-server-zword row and retry: ' + messageOf(error))
          }
          throw error
        }
        await waitForMcpConnected(mcpManager, serverName, combinedSignal)
        setState({ phase: 'ready', error: null })
        return reportState()
      } catch (error) {
        await stopOwnedProcess().catch(() => {})
        try { disposeRegistration?.() } catch {}
        disposeRegistration = null
        token = null
        if (disposed) setState({ phase: 'stopped', error: null, pid: null })
        else setState({ phase: 'failed', error: messageOf(error), pid: null })
        throw error
      } finally {
        activation = null
      }
    })()
    return activation
  }

  async function waitForMcpConnected(manager, name, signal) {
    if (!manager?.list) return
    const deadline = Date.now() + startupTimeoutMs
    while (Date.now() < deadline) {
      if (disposed || signal?.aborted) throw abortError()
      const item = manager.list().find(entry => entry?.name === name)
      const status = item?.status
      if (status?.state === 'connected') return
      if (status?.state === 'failed') throw new Error('MCP connection failed: ' + JSON.stringify(status))
      if (status?.state === 'awaiting-credentials' || status?.state === 'awaiting-authorization') {
        throw new Error('MCP connection is waiting for credentials: ' + JSON.stringify(status))
      }
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    const item = manager.list().find(entry => entry?.name === name)
    if (item?.status?.state !== 'connected') {
      throw new Error('MCP server did not connect within ' + startupTimeoutMs + 'ms: ' + JSON.stringify(item?.status ?? null))
    }
  }

  async function deactivate() {
    disposed = true
    disposeAbort.abort()
    if (activation) {
      try { await activation } catch {}
    }
    try { disposeRegistration?.() } catch (error) { logger.warn('zword MCP unregister failed: ' + messageOf(error)) }
    disposeRegistration = null
    await stopOwnedProcess().catch(error => logger.warn('zword process stop failed: ' + messageOf(error)))
    token = null
    ownedProcess = false
    adoptedProcess = false
    setState({ phase: 'stopped', pid: null, error: null })
    await flushState()
    return { stopped: true }
  }

  return {
    activate,
    deactivate,
    state: reportState,
    setReporter(fn) { report = fn },
    get token() { return token },
  }
}

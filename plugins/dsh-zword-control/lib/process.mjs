import { spawn, spawnSync } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function taskkill(executable, args) {
  return spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 })
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function systemExecutable(name) {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  return join(systemRoot, 'System32', name)
}

/**
 * Find a local zword-mcp process listening on the loopback port, using
 * netstat and tasklist from System32 (no PowerShell dependency). Returns null
 * when the listener cannot be attributed to zword-mcp.
 */
export function findZwordListenerPid(port, options = {}) {
  const netstatPath = options.netstatPath || systemExecutable('netstat.exe')
  const tasklistPath = options.tasklistPath || systemExecutable('tasklist.exe')
  const net = taskkill(netstatPath, ['-ano', '-p', 'TCP'])
  if (net.status !== 0) return null
  const pids = new Set()
  for (const line of String(net.stdout || '').split(/\r?\n/)) {
    const cells = line.trim().split(/\s+/)
    if (cells.length < 5) continue
    const local = cells[1]
    const state = cells[3]
    const pid = Number(cells[4])
    if (state !== 'LISTENING' || !Number.isInteger(pid) || pid <= 0) continue
    if (local.endsWith(':' + port)) pids.add(pid)
  }
  for (const pid of pids) {
    const task = taskkill(tasklistPath, ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'])
    const text = String(task.stdout || '')
    if (/zword-mcp\.exe/i.test(text)) return pid
  }
  return null
}

/** End the zword process tree; falls back to taskkill /T /F. */
export function terminateProcessTree(pid, options = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return { ok: true, alreadyStopped: true }
  const taskkillPath = options.taskkillPath || systemExecutable('taskkill.exe')
  const result = taskkill(taskkillPath, ['/PID', String(pid), '/T', '/F'])
  const output = (result.stderr || '') + (result.stdout || '')
  if (result.status === 0) return { ok: true, alreadyStopped: false }
  if (/not found|没有找到|找不到|could not be found/i.test(output) || !processAlive(pid)) {
    return { ok: true, alreadyStopped: true }
  }
  return { ok: false, alreadyStopped: false, error: output.trim() || 'taskkill exited with ' + result.status }
}

/**
 * Start zword-mcp as a hidden background process with logs in the zword root.
 * The bearer token is passed via the environment, never on the command line.
 */
export function spawnZwordServer(options) {
  const {
    root,
    mcpExe,
    token,
    host = '127.0.0.1',
    port = 8765,
    tools = 'compact',
    store = join(root, 'store'),
    importRoot = join(root, 'samples'),
    logName = 'zword-mcp',
    spawnImpl = spawn,
  } = options
  const outLog = join(root, logName + '.out.log')
  const errLog = join(root, logName + '.err.log')
  const outFd = openSync(outLog, 'a')
  const errFd = openSync(errLog, 'a')
  const child = spawnImpl(mcpExe, [
    '--listen', host + ':' + port,
    '--store', store,
    '--import-root', importRoot,
    '--tools', tools,
  ], {
    cwd: root,
    env: { ...process.env, ZWORD_MCP_HTTP_TOKEN: token },
    windowsHide: true,
    detached: true,
    stdio: ['ignore', outFd, errFd],
  })
  closeSync(outFd)
  closeSync(errFd)
  let exited = false
  child.once('exit', () => {
    exited = true
  })
  child.once('error', () => { exited = true })
  child.unref()
  return {
    child,
    pid: child.pid,
    outLog,
    errLog,
    isAlive: () => !exited && child.exitCode === null && child.pid !== undefined,
  }
}

/**
 * Wait until the zword MCP endpoint answers initialize with the bearer token.
 * A TCP listener without a valid MCP response is not considered ready.
 */
export async function waitForZwordReady(options) {
  const {
    url,
    token,
    timeoutMs = 30000,
    signal,
    fetchImpl = globalThis.fetch,
    pollMs = 250,
    isProcessAlive = () => true,
  } = options
  const deadline = Date.now() + timeoutMs
  let lastError = 'not attempted'
  while (Date.now() < deadline) {
    if (signal?.aborted) throw Object.assign(new Error('zword startup aborted'), { name: 'AbortError' })
    if (!isProcessAlive()) throw new Error('zword-mcp exited before it became ready')
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'dsh-zword-control', version: '1.0.0' },
          },
        }),
        signal,
      })
      const text = await response.text()
      if (response.ok && /"serverInfo"\s*:/.test(text) && /"zword-mcp"|"name"\s*:\s*"[^"]*zword/i.test(text)) {
        return { url, status: response.status }
      }
      lastError = 'HTTP ' + response.status + ': ' + text.slice(0, 200)
    } catch (error) {
      if (signal?.aborted) throw error
      lastError = error instanceof Error ? error.message : String(error)
    }
    await delay(pollMs, undefined, { signal }).catch(() => {})
  }
  throw new Error('zword did not become ready within ' + timeoutMs + 'ms (' + lastError + ')')
}

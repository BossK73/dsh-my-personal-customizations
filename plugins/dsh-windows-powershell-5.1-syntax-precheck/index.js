/**
 * Independent DSH bundle: precheck pwsh tool commands with Windows PowerShell
 * 5.1's own parser before the real executor runs them. It does not change the
 * pwsh tool definition or share code with the plugin-update-watch bundle.
 */
import { PowerShellSyntaxParser, isWindowsPowerShell51, describeSyntaxErrors } from './lib/precheck.mjs'

export const name = 'windows-powershell-5.1-syntax-precheck'
export const inject = ['shell', 'connection', 'tools']

const STATE_API = '/api/windows-powershell-5.1-syntax-precheck.state'

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export function apply(ctx) {
  let logger = null
  try { logger = ctx.logger('windows-powershell-5.1-syntax-precheck') } catch { /* logger is optional */ }

  let parser = null
  let nextBlockId = 1
  let checked = 0
  let blocked = 0
  let lastBlocked = null
  let lastCheckedAt = null
  let shellVersion = null
  let unavailable = null
  const blockedByToken = new WeakMap()

  function executable() {
    const value = ctx.shell?.program?.executable
    return typeof value === 'string' && value !== '' ? value : null
  }

  function publicState() {
    return { checked, blocked, lastBlocked, lastCheckedAt, shellVersion, unavailable }
  }

  ctx.effect(() => () => {
    if (parser) { parser.dispose(); parser = null }
  }, 'windows-powershell-51-syntax-precheck: parser process')

  ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== 'pwsh') return next()
    const command = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments.command : undefined
    if (typeof command !== 'string') return next()

    const exe = executable()
    if (exe === null) {
      unavailable = '尚未找到 DSH 的 PowerShell 可执行文件，未做语法预检'
      return next()
    }

    let parsed
    try {
      if (parser === null) parser = new PowerShellSyntaxParser(exe)
      else parser.setExecutable(exe)
      parsed = await parser.check(command, { signal: exec.signal })
    } catch (error) {
      if (exec.signal?.aborted) return { kind: 'cancel' }
      unavailable = messageOf(error)
      logger?.warn?.('syntax precheck unavailable; allowing the original pwsh call: ' + messageOf(error))
      return next()
    }

    shellVersion = parsed.major + '.' + parsed.minor
    unavailable = null
    if (!isWindowsPowerShell51(parsed)) {
      logger?.warn?.('syntax precheck inactive: ctx.shell is PowerShell ' + shellVersion + ', not Windows PowerShell 5.1')
      return next()
    }

    checked += 1
    lastCheckedAt = new Date().toISOString()
    if (parsed.errors.length === 0) return next()

    blocked += 1
    const id = String(nextBlockId++)
    lastBlocked = { id, at: lastCheckedAt, errors: parsed.errors }
    const reason = describeSyntaxErrors(parsed.errors)
    blockedByToken.set(exec.token, reason)
    return { kind: 'deny', reason }
  }), 'windows-powershell-51-syntax-precheck: tools/pre-execute')

  /* tools/pre-execute is a waterfall. This guard makes the syntax denial
   * monotonic: a later listener cannot turn a blocked execution back into
   * an allow. The token is per execution, not the caller-supplied callId. */
  ctx.effect(() => ctx.tools.guard((exec) => blockedByToken.get(exec.token)),
    'windows-powershell-51-syntax-precheck: monotonic guard')

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: STATE_API,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => jsonResponse(publicState()),
    })
    return () => { void dispose() }
  }, 'windows-powershell-51-syntax-precheck: state route')
}

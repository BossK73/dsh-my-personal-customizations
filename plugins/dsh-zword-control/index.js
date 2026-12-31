import { createController, STATE_FILE } from './lib/control.mjs'
import { validatePluginConfig } from './lib/install.mjs'

export const name = 'zword-control'
export const inject = ['mcpManager', 'credentials']

const STATE_API = '/api/zword-control.state'

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export function apply(ctx, config = {}) {
  const settings = validatePluginConfig(config)
  const logger = ctx.logger?.('zword-control')
  let controller = null
  let currentState = { phase: 'idle', serverName: config.serverName ?? 'zword', error: null }
  const publish = (state) => {
    currentState = state
    try { ctx.emit?.('zword-control/status', state) } catch {}
  }

  ctx.effect(() => {
    const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
    if (connection?.fetch?.register) {
      const dispose = connection.fetch.register({
        path: STATE_API,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async () => jsonResponse({ ...currentState, stateFile: STATE_FILE }),
      })
      return () => { void dispose() }
    }
    return () => {}
  }, 'zword-control: state route')

  ctx.effect(() => {
    const abort = new AbortController()
    controller = createController({
      root: config.root,
      credentials: ctx.credentials,
      mcpManager: ctx.mcpManager,
      logger,
      host: settings.host,
      port: settings.port,
      version: settings.version,
      tools: settings.tools,
      toolCallTimeoutMs: settings.toolCallTimeoutMs,
      startupTimeoutMs: settings.startupTimeoutMs,
      serverName: config.serverName,
      downloadUrl: config.downloadUrl,
    })
    controller.setReporter(publish)
    controller.activate(abort.signal).catch((error) => {
      logger?.error?.('zword activation failed: ' + (error instanceof Error ? error.message : String(error)))
    })
    return async () => {
      abort.abort()
      await controller?.deactivate()
      controller = null
    }
  }, 'zword-control: lifecycle')
}

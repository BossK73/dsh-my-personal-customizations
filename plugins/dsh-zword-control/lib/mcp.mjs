import { randomBytes } from 'node:crypto'

export const TOKEN_REF = 'ZWORD_MCP_HTTP_TOKEN'
export const DEFAULT_SERVER_NAME = 'zword'

/** Generate 24 random bytes as 48 lowercase hex characters. */
export function generateToken() {
  return randomBytes(24).toString('hex')
}

/**
 * Ensure the fixed zword bearer token exists in DSH's credential store. The
 * existing resolved value (stored or environment) wins; otherwise a new token
 * is generated and stored through ctx.credentials.set. The value is returned
 * for process injection and is never logged.
 */
export async function ensureToken(credentials, options = {}) {
  const ref = options.ref || TOKEN_REF
  const existing = await credentials.resolve(ref)
  if (existing && typeof existing.value === 'string' && existing.value.length > 0) {
    return { token: existing.value, created: false, ref }
  }
  const token = (options.generate || generateToken)()
  await credentials.set(ref, token)
  return { token, created: true, ref }
}

export function zwordMcpUrl(host = '127.0.0.1', port = 8765) {
  return 'http://' + host + ':' + port + '/mcp'
}

/** Build the MCP manager entry for zword, as used by the install document. */
export function zwordMcpEntry(options = {}) {
  const host = options.host || '127.0.0.1'
  const port = options.port || 8765
  return {
    transport: 'streamable-http',
    url: zwordMcpUrl(host, port),
    headers: { Authorization: 'Bearer ${credential:' + TOKEN_REF + '}' },
    toolLoading: 'on-demand',
    toolCallTimeoutMs: options.toolCallTimeoutMs ?? options.toolTimeoutMs ?? 300000,
    startupTimeoutMs: options.startupTimeoutMs ?? 30000,
  }
}

/** Probe whether a server name is already configured in mcpManager/manager. */
export function findConfiguredZword(manager) {
  try {
    const list = manager.list?.() ?? []
    return list.find(item => item?.name === DEFAULT_SERVER_NAME)
  } catch {
    return undefined
  }
}

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, rm, stat } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

export const DEFAULT_RETRIES = 4
export const DEFAULT_RETRY_DELAY_MS = 500
export const DEFAULT_IDLE_TIMEOUT_MS = 60000

function abortError() {
  const error = new Error('download aborted')
  error.name = 'AbortError'
  return error
}

export async function sha256File(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function fileSize(file) {
  try {
    const info = await stat(file)
    return info.isFile() ? info.size : 0
  } catch {
    return 0
  }
}

function retryAfterMs(response) {
  const raw = response.headers.get('retry-after')
  if (!raw) return 0
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30000)
  const at = Date.parse(raw)
  return Number.isFinite(at) ? Math.min(Math.max(0, at - Date.now()), 30000) : 0
}

async function sleep(ms, signal) {
  try {
    await delay(ms, undefined, { signal })
  } catch (error) {
    if (signal?.aborted) throw abortError()
    throw error
  }
}

/**
 * Download a release asset to a .part file, resuming a partial file with a
 * Range request when the server supports it. Network failures, 408/429/5xx,
 * interrupted bodies, and a mismatched digest are retried with backoff.
 */
export async function downloadToFile(options) {
  const {
    url,
    dest,
    expectedSha256 = null,
    expectedSize = null,
    retries = DEFAULT_RETRIES,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    signal,
    fetchImpl = globalThis.fetch,
    sleepImpl = sleep,
    onProgress = () => {},
    userAgent = 'dsh-zword-control/1.0.0',
  } = options
  if (!url || !dest) throw new Error('downloadToFile requires url and dest')
  if (typeof fetchImpl !== 'function') throw new Error('downloadToFile requires fetch')
  let lastError = null
  let hashFailures = 0
  for (let attempt = 1; attempt <= retries; attempt++) {
    if (signal?.aborted) throw abortError()
    let retryDelay = retryDelayMs
    try {
      const existing = await fileSize(dest)
      const resume = existing > 0
      const localAbort = new AbortController()
      const combined = signal ? AbortSignal.any([signal, localAbort.signal]) : localAbort.signal
      let idleTimer = null
      const armIdle = () => {
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => localAbort.abort(new Error('download idle timeout')), idleTimeoutMs)
      }
      armIdle()
      let response
      try {
        response = await fetchImpl(url, {
          redirect: 'follow',
          headers: {
            'User-Agent': userAgent,
            Accept: 'application/octet-stream',
            ...(resume ? { Range: 'bytes=' + existing + '-' } : {}),
          },
          signal: combined,
        })
        const status = response.status
        if (status === 416 && expectedSize !== null && existing === expectedSize) {
          clearTimeout(idleTimer)
          const hash = await sha256File(dest)
          if (!expectedSha256 || hash === expectedSha256) return { file: dest, bytes: existing, sha256: hash, attempts: attempt, resumed: true }
          await rm(dest, { force: true })
          lastError = new Error('partial download has an unexpected SHA-256')
          continue
        }
        if (!response.ok) {
        if (status === 429 || status === 408 || status >= 500) {
          retryDelay = retryAfterMs(response) || retryDelayMs
            throw new Error('download failed with HTTP ' + status)
          }
          throw Object.assign(new Error('download failed with HTTP ' + status), { fatal: true })
        }
        if (resume && status === 206) {
          const contentRange = response.headers.get('content-range') ?? ''
          if (!/^bytes\s+\d+-\d+\/\d+$/.test(contentRange)) {
            await rm(dest, { force: true })
            throw new Error('server returned 206 without a usable Content-Range')
          }
        } else if (resume && status === 200) {
          // The server ignored Range: start the file over instead of appending.
          await rm(dest, { force: true })
        }
        const append = resume && status === 206
        const handle = await open(dest, append ? 'a' : 'w')
        let bytes = append ? existing : 0
        try {
          const reader = response.body?.getReader()
          if (!reader) throw new Error('download response has no body')
          while (true) {
            if (signal?.aborted) throw abortError()
            armIdle()
            const { done, value } = await reader.read()
            if (done) break
            if (value?.length) {
              await handle.write(value)
              bytes += value.length
              onProgress({ bytes, total: expectedSize })
            }
          }
        } finally {
          clearTimeout(idleTimer)
          await handle.close().catch(() => {})
        }
        if (expectedSize !== null && bytes !== expectedSize) {
          lastError = new Error('download size mismatch: expected ' + expectedSize + ', got ' + bytes)
          throw lastError
        }
        const hash = await sha256File(dest)
        if (expectedSha256 && hash !== expectedSha256) {
          await rm(dest, { force: true })
          lastError = new Error('download SHA-256 mismatch: expected ' + expectedSha256 + ', got ' + hash)
          hashFailures += 1
          if (hashFailures >= 2) throw lastError
          continue
        }
        return { file: dest, bytes, sha256: hash, attempts: attempt, resumed: append }
      } finally {
        clearTimeout(idleTimer)
      }
    } catch (error) {
      if (signal?.aborted) throw abortError()
      if (error?.fatal) throw error
      lastError = error
      if (attempt >= retries) break
      // Retry-After is a server hint and is not multiplied by our backoff.
      const wait = retryDelay === retryDelayMs ? retryDelayMs * (2 ** (attempt - 1)) : retryDelay
      await sleepImpl(wait, signal)
    }
  }
  throw lastError ?? new Error('download failed')
}

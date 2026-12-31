import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadToFile } from '../lib/download.mjs'
import { ensureZword, validatePluginConfig, releaseUrl } from '../lib/install.mjs'

const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(200))
const payloadSha = createHash('sha256').update(payload).digest('hex')

function streamOf(buffer, options = {}) {
  const { failAfter = null } = options
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (failAfter !== null && offset >= failAfter) {
        controller.error(new Error('simulated connection reset'))
        return
      }
      if (offset >= buffer.length) {
        controller.close()
        return
      }
      const end = failAfter === null ? Math.min(offset + 4096, buffer.length) : Math.min(offset + failAfter, buffer.length)
      if (failAfter !== null && end === payload.length && offset + (end - offset) >= buffer.length) {
        controller.enqueue(buffer.subarray(offset, end))
        controller.error(new Error('simulated mid-body drop'))
        offset = end
        return
      }
      controller.enqueue(buffer.subarray(offset, end))
      offset = end
    },
  })
}

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-zword-control-'))
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('download resumes a partial body with Range after a connection drop', async () => {
  await withTemp(async (dir) => {
    const dest = join(dir, 'asset.part')
    let calls = 0
    const fetchImpl = async (url, init) => {
      calls += 1
      const range = init.headers.Range
      const start = range ? Number(range.slice(6, -1)) : 0
      if (calls === 1) {
        return new Response(streamOf(payload.subarray(start), { failAfter: 1000 }), {
          status: start === 0 ? 200 : 206,
          headers: { 'content-range': 'bytes ' + start + '-' + (payload.length - 1) + '/' + payload.length },
        })
      }
      return new Response(streamOf(payload.subarray(start)), {
        status: 206,
        headers: { 'content-range': 'bytes ' + start + '-' + (payload.length - 1) + '/' + payload.length },
      })
    }
    const result = await downloadToFile({ url: 'https://example.test/asset', dest, expectedSha256: payloadSha, expectedSize: payload.length, fetchImpl, retries: 3, retryDelayMs: 1, idleTimeoutMs: 5000, sleepImpl: async () => {} })
    assert.equal(result.bytes, payload.length)
    assert.equal(result.resumed, true)
    assert.equal(result.attempts, 2)
    assert.equal(calls, 2)
    assert.equal((await readFile(dest)).length, payload.length)
  })
})

test('download retries 5xx and honors Retry-After before succeeding', async () => {
  await withTemp(async (dir) => {
    const dest = join(dir, 'asset.part')
    let calls = 0
    const waits = []
    const fetchImpl = async () => {
      calls += 1
      if (calls === 1) return new Response('busy', { status: 503 })
      if (calls === 2) return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })
      return new Response(payload, { status: 200 })
    }
    const result = await downloadToFile({ url: 'https://example.test/asset', dest, expectedSha256: payloadSha, expectedSize: payload.length, fetchImpl, retries: 4, retryDelayMs: 1, sleepImpl: async (ms) => { waits.push(ms) } })
    assert.equal(result.attempts, 3)
    assert.equal(calls, 3)
    assert.equal(waits[0], 1)
    assert.equal(waits[1], 1000, 'Retry-After seconds are honored')
  })
})

test('download restarts from zero when a server ignores Range and never appends garbage', async () => {
  await withTemp(async (dir) => {
    const dest = join(dir, 'asset.part')
    await writeFile(dest, payload.subarray(0, 1000))
    let calls = 0
    const fetchImpl = async (url, init) => {
      calls += 1
      if (calls === 1 && init.headers.Range) {
        return new Response(new ReadableStream({ start(c) { c.error(new Error('drop')) } }), { status: 200 })
      }
      return new Response(payload, { status: 200 })
    }
    const result = await downloadToFile({ url: 'https://example.test/asset', dest, expectedSha256: payloadSha, expectedSize: payload.length, fetchImpl, retries: 2, retryDelayMs: 1, sleepImpl: async () => {} })
    assert.equal(result.bytes, payload.length)
    assert.equal(result.attempts, 2)
    assert.equal(calls, 2)
    assert.equal((await readFile(dest)).length, payload.length)
  })
})

test('download rejects a wrong digest and does not leave a usable final file', async () => {
  await withTemp(async (dir) => {
    const dest = join(dir, 'asset.part')
    const fetchImpl = async () => new Response(payload, { status: 200 })
    await assert.rejects(
      () => downloadToFile({ url: 'https://example.test/asset', dest, expectedSha256: '0'.repeat(64), expectedSize: payload.length, fetchImpl, retries: 2, retryDelayMs: 1, sleepImpl: async () => {} }),
      /SHA-256 mismatch/,
    )
    await assert.rejects(() => readFile(dest), /ENOENT/)
  })
})

test('download gives up on non-retryable 404 without retrying', async () => {
  await withTemp(async (dir) => {
    let calls = 0
    const fetchImpl = async () => { calls += 1; return new Response('missing', { status: 404 }) }
    await assert.rejects(() => downloadToFile({ url: 'https://example.test/asset', dest: join(dir, 'a.part'), fetchImpl, retries: 4, retryDelayMs: 1, sleepImpl: async () => {} }), /HTTP 404/)
    assert.equal(calls, 1)
  })
})

test('ensureZword downloads once, verifies zip and executables, and preserves store/samples on upgrade', async () => {
  await withTemp(async (dir) => {
    const root = join(dir, 'zword')
    const skeleton = join(dir, 'skeleton')
    await mkdir(join(skeleton, 'nested'), { recursive: true })
    await writeFile(join(skeleton, 'zword-mcp.exe'), 'mcp-binary')
    await writeFile(join(skeleton, 'nested', 'zword.exe'), 'zword-binary')
    const fakeZip = Buffer.from('fake-release-zip')
    const fakeZipSha = createHash('sha256').update(fakeZip).digest('hex')
    const mcpSha = createHash('sha256').update('mcp-binary').digest('hex')
    const zwordSha = createHash('sha256').update('zword-binary').digest('hex')
    let downloads = 0
    const downloadFileImpl = async ({ dest }) => { downloads += 1; await writeFile(dest, fakeZip); return { file: dest } }
    const extractZipImpl = async (zipPath, staging) => {
      await mkdir(join(staging, 'nested'), { recursive: true })
      await writeFile(join(staging, 'zword-mcp.exe'), 'mcp-binary')
      await writeFile(join(staging, 'nested', 'zword.exe'), 'zword-binary')
      await mkdir(join(staging, 'store'), { recursive: true })
      await writeFile(join(staging, 'store', 'from-zip.txt'), 'must-not-overwrite')
    }
    const opts = { root, expectedZipSha256: fakeZipSha, expectedZipSize: fakeZip.length, expectedBinaries: { 'zword-mcp.exe': mcpSha, 'zword.exe': zwordSha }, downloadFileImpl, extractZipImpl, downloadUrl: 'https://example.test/z.zip' }
    const first = await ensureZword(opts)
    assert.equal(first.downloaded, true)
    assert.equal(downloads, 1)
    assert.equal(await readFile(join(root, 'zword-mcp.exe'), 'utf8'), 'mcp-binary')
    assert.equal(await readFile(join(root, 'zword.exe'), 'utf8'), 'zword-binary')
    await writeFile(join(root, 'store', 'user.txt'), 'keep')
    await writeFile(join(root, 'samples', 'sample.bin'), 'keep-sample')
    const second = await ensureZword(opts)
    assert.equal(second.downloaded, false)
    assert.equal(downloads, 1, 'an installed release is reused without downloading again')
    assert.equal(await readFile(join(root, 'store', 'user.txt'), 'utf8'), 'keep')
    assert.equal(await readFile(join(root, 'samples', 'sample.bin'), 'utf8'), 'keep-sample')
    await assert.rejects(() => readFile(join(root, 'store', 'from-zip.txt')), /ENOENT/)
  })
})

test('ensureZword rejects a tampered executable before installing it', async () => {
  await withTemp(async (dir) => {
    const root = join(dir, 'zword')
    const fakeZip = Buffer.from('zip')
    const fakeZipSha = createHash('sha256').update(fakeZip).digest('hex')
    const opts = {
      root, expectedZipSha256: fakeZipSha, expectedZipSize: fakeZip.length,
      expectedBinaries: { 'zword-mcp.exe': 'a'.repeat(64), 'zword.exe': 'b'.repeat(64) },
      downloadFileImpl: async ({ dest }) => { await writeFile(dest, fakeZip) },
      extractZipImpl: async (zipPath, staging) => {
        await writeFile(join(staging, 'zword-mcp.exe'), 'tampered-mcp')
        await writeFile(join(staging, 'zword.exe'), 'tampered-zword')
      },
    }
    await assert.rejects(() => ensureZword(opts), /SHA-256 mismatch for zword-mcp\.exe/)
    await assert.rejects(() => readFile(join(root, 'zword-mcp.exe')), /ENOENT/)
    await assert.rejects(() => readFile(join(root, 'zword.exe')), /ENOENT/)
  })
})

test('release URL points at the pinned Windows x64 MSVC zip', () => {
  assert.equal(releaseUrl(), 'https://github.com/sai2fast/zword/releases/download/v0.2.7/zword-v0.2.7-x86_64-pc-windows-msvc.zip')
})

test('validatePluginConfig rejects non-loopback hosts and bad ports', () => {
  assert.equal(validatePluginConfig({}).host, '127.0.0.1')
  assert.throws(() => validatePluginConfig({ host: '0.0.0.0' }), /loopback/)
  assert.throws(() => validatePluginConfig({ port: 0 }), /port/)
  assert.throws(() => validatePluginConfig({ version: 'latest' }), /semantic version/)
})

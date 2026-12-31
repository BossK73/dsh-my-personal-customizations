import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { downloadToFile } from './download.mjs'

export const ZWORD_VERSION = '0.2.7'
export const ZWORD_ZIP_SHA256 = '62fcec9a14a62465cb74baff514176ae00682059368790defc1145902e7f51b6'
export const ZWORD_ZIP_SIZE = 43381090
export const ZWORD_BINARY_SHA256 = Object.freeze({
  'zword-mcp.exe': '9316e1c00a42bfcd7e94f37c9cd5f68bdf85c1b95d8eccbdb0b9a18f2d6ca62b',
  'zword.exe': 'c3df1f6788e117bf61b7beb1f518d3e2951d5758e6791d4a9bb160c05dd62029',
})

export function defaultZwordRoot() {
  const local = process.env.LOCALAPPDATA
  if (local) return join(local, 'zword')
  return join(homedir(), 'AppData', 'Local', 'zword')
}

export function expandWindowsEnv(value) {
  if (typeof value !== 'string') return value
  return value.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole)
}

export async function sha256File(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export async function isFile(file) {
  try {
    const info = await stat(file)
    return info.isFile() && info.size > 0
  } catch {
    return false
  }
}

export async function verifyFile(file, expectedSha256) {
  if (!(await isFile(file))) return false
  return (await sha256File(file)).toLowerCase() === String(expectedSha256).toLowerCase()
}

export function zipFileName(version = ZWORD_VERSION) {
  return 'zword-v' + version + '-x86_64-pc-windows-msvc.zip'
}

export function releaseUrl(version = ZWORD_VERSION) {
  return 'https://github.com/sai2fast/zword/releases/download/v' + version + '/' + zipFileName(version)
}

export function tarExecutable() {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  return join(systemRoot, 'System32', 'tar.exe')
}

export async function extractZip(zipPath, destination, options = {}) {
  const executable = options.tarPath || tarExecutable()
  const signal = options.signal
  await mkdir(destination, { recursive: true })
  await new Promise((resolve, reject) => {
    const child = spawn(executable, ['-xf', zipPath, '-C', destination], {
      windowsHide: true,
      signal,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0) resolve()
      else reject(new Error('zip extraction failed (exit ' + code + '): ' + stderr.trim()))
    })
  })
}

async function findFile(directory, name) {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return path
    if (entry.isDirectory()) {
      const nested = await findFile(path, name).catch(() => null)
      if (nested) return nested
    }
  }
  return null
}

async function installTree(staging, root) {
  const entries = await readdir(staging, { withFileTypes: true })
  for (const entry of entries) {
    const source = join(staging, entry.name)
    const target = join(root, entry.name)
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === 'store' || entry.name.toLowerCase() === 'samples') continue
      const nestedEntries = await readdir(source, { withFileTypes: true })
      const nestedExecutables = nestedEntries.filter(nested => nested.isFile() && nested.name.toLowerCase().endsWith('.exe'))
      if (nestedExecutables.length > 0 && nestedEntries.length === nestedExecutables.length) {
        // Some archives wrap the release files in a single top-level folder.
        for (const nested of nestedExecutables) {
          const nestedTarget = join(root, nested.name)
          const temporary = nestedTarget + '.new'
          await cp(join(source, nested.name), temporary, { force: true })
          await rename(temporary, nestedTarget)
        }
      } else {
        await cp(source, target, { recursive: true, force: true })
      }
    } else if (entry.name.toLowerCase().endsWith('.exe')) {
      const temporary = target + '.new'
      await cp(source, temporary, { force: true })
      await rename(temporary, target)
    } else {
      await cp(source, target, { force: true })
    }
  }
}

/**
 * Ensure the pinned zword release is installed. Existing non-empty binaries are
 * kept; otherwise the release zip is downloaded (with resume/retries), verified
 * by SHA-256, extracted to a staging directory, and installed only after both
 * executables pass verification. store/ and samples/ are never overwritten.
 */
export async function ensureZword(options) {
  const {
    root,
    version = ZWORD_VERSION,
    expectedZipSha256 = version === ZWORD_VERSION ? ZWORD_ZIP_SHA256 : null,
    expectedZipSize = version === ZWORD_VERSION ? ZWORD_ZIP_SIZE : null,
    expectedBinaries = version === ZWORD_VERSION ? ZWORD_BINARY_SHA256 : null,
    downloadUrl = releaseUrl(version),
    signal,
    fetchImpl,
    extractZipImpl = extractZip,
    downloadFileImpl = downloadToFile,
    onProgress,
  } = options
  if (!root) throw new Error('ensureZword requires root')
  if (!expectedZipSha256 || !expectedBinaries) throw new Error('no pinned checksums are available for zword ' + version)
  await mkdir(root, { recursive: true })
  const mcpExe = join(root, 'zword-mcp.exe')
  const zwordExe = join(root, 'zword.exe')
  const store = join(root, 'store')
  const samples = join(root, 'samples')
  await mkdir(store, { recursive: true })
  await mkdir(samples, { recursive: true })
  const existingBinaries = await Promise.all(Object.entries(expectedBinaries).map(async ([name, digest]) => {
    return verifyFile(join(root, name), digest)
  }))
  if (existingBinaries.every(Boolean)) {
    return { root, mcpExe, zwordExe, store, samples, downloaded: false, zipPath: join(root, zipFileName(version)) }
  }
  const zipName = zipFileName(version)
  const zipPath = join(root, zipName)
  const partPath = zipPath + '.part'
  if (!(await verifyFile(zipPath, expectedZipSha256))) {
    await downloadFileImpl({
      url: downloadUrl,
      dest: partPath,
      expectedSha256: expectedZipSha256,
      expectedSize: expectedZipSize,
      signal,
      fetchImpl,
      onProgress,
    })
    await rename(partPath, zipPath)
  }
  const staging = join(root, '.staging-' + process.pid + '-' + Date.now() + '-' + randomBytes(3).toString('hex'))
  try {
    await mkdir(staging, { recursive: true })
    await extractZipImpl(zipPath, staging, { signal })
    for (const name of Object.keys(expectedBinaries)) {
      const found = await findFile(staging, name)
      if (!found) throw new Error('release archive is missing ' + name)
      const actual = await sha256File(found)
      if (actual.toLowerCase() !== String(expectedBinaries[name]).toLowerCase()) {
        throw new Error('SHA-256 mismatch for ' + name + ': expected ' + expectedBinaries[name] + ', got ' + actual)
      }
    }
    // The zip is verified before extraction; both executables were verified
    // above before any file is written to the live installation root.
    await installTree(staging, root)
    if (!(await isFile(mcpExe)) || !(await isFile(zwordExe))) throw new Error('zword executables were not installed')
    return { root, mcpExe, zwordExe, store, samples, downloaded: true, zipPath }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

export async function writeJsonAtomic(file, value) {
  await mkdir(dirname(file), { recursive: true })
  const temporary = file + '.tmp-' + process.pid
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await rename(temporary, file)
}

export async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

export function isLoopbackHost(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

/** Validate user-supplied plugin config before any process or download work. */
export function validatePluginConfig(config = {}) {
  const host = config.host ?? '127.0.0.1'
  const port = config.port ?? 8765
  const tools = config.tools ?? 'compact'
  const version = config.version ?? ZWORD_VERSION
  const toolCallTimeoutMs = config.toolCallTimeoutMs ?? 300000
  const startupTimeoutMs = config.startupTimeoutMs ?? 30000
  if (!isLoopbackHost(host)) throw new Error('zword host must be a loopback address (127.0.0.1, localhost, or ::1)')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('zword port must be an integer from 1 to 65535')
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('zword version must be a semantic version such as 0.2.7')
  if (typeof tools !== 'string' || tools.trim() === '') throw new Error('zword tools must be a non-empty string')
  for (const [name, value] of [['toolCallTimeoutMs', toolCallTimeoutMs], ['startupTimeoutMs', startupTimeoutMs]]) {
    if (!Number.isFinite(value) || value <= 0 || value > 2147483647) throw new Error(name + ' must be a positive finite millisecond value')
  }
  if (config.root !== undefined && (typeof config.root !== 'string' || config.root.trim() === '')) throw new Error('root must be a non-empty path')
  if (config.serverName !== undefined && !/^[A-Za-z0-9_-]{1,32}$/.test(config.serverName)) throw new Error('serverName must match [A-Za-z0-9_-]{1,32}')
  return { host, port, tools, version, toolCallTimeoutMs, startupTimeoutMs }
}

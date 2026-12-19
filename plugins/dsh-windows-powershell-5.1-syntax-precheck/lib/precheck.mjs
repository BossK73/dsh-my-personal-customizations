import { spawn } from 'node:child_process'

/** Default per-command parser deadline. The first check also pays PowerShell startup. */
export const PARSE_TIMEOUT_MS = 15000

/**
 * A long-lived Windows PowerShell 5.1 process that only parses commands.
 * It reads one JSON request per stdin line and answers with the parser errors.
 * Keeping it alive matters: starting PowerShell takes about one second here,
 * while the parser call itself is a few milliseconds.
 */
const PARSER_SERVER_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  "[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)",
  "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
  "while ($null -ne ($line = [Console]::In.ReadLine())) {",
  "  try {",
  "    $request = $line | ConvertFrom-Json",
  "    $tokens = $null",
  "    $errors = $null",
  "    [void][System.Management.Automation.Language.Parser]::ParseInput([string]$request.command, [ref]$tokens, [ref]$errors)",
  "    $items = @($errors | ForEach-Object { @{ message = [string]$_.Message; line = [int]$_.Extent.StartLineNumber; column = [int]$_.Extent.StartColumnNumber; length = [int]$_.Extent.Text.Length } })",
  "    $response = @{ id = $request.id; major = [int]$PSVersionTable.PSVersion.Major; minor = [int]$PSVersionTable.PSVersion.Minor; errors = $items }",
  "  } catch { $response = @{ id = $request.id; fatal = [string]$_.Exception.Message } }",
  "  [Console]::Out.WriteLine(($response | ConvertTo-Json -Compress -Depth 5))",
  "  [Console]::Out.Flush()",
  "}",
].join('\n')

const ENCODED_PARSER_SERVER = Buffer.from(PARSER_SERVER_SCRIPT, 'utf16le').toString('base64')
const MAX_STDERR_BYTES = 16384

function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : Object.assign(new Error('The syntax precheck was aborted.'), { name: 'AbortError' })
}

function sanitizeErrors(value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, 30).map((item) => ({
    message: typeof item?.message === 'string' ? item.message.slice(0, 500) : 'PowerShell parser error',
    line: Number.isInteger(item?.line) && item.line > 0 ? item.line : 1,
    column: Number.isInteger(item?.column) && item.column > 0 ? item.column : 1,
    length: Number.isInteger(item?.length) && item.length >= 0 ? item.length : 0,
  }))
}

export class PowerShellSyntaxParser {
  /** @param {string} executable Windows PowerShell executable used by ctx.shell. */
  constructor(executable) {
    if (typeof executable !== 'string' || executable === '') throw new Error('PowerShell executable path is not available')
    this.executable = executable
    this.child = null
    this.nextId = 1
    this.pending = new Map()
    this.stdoutText = ''
    this.stderrText = ''
    this.disposed = false
  }

  /** Use a new executable after DSH's pwshPath changes; old in-flight checks fail open. */
  setExecutable(executable) {
    if (typeof executable !== 'string' || executable === '') throw new Error('PowerShell executable path is not available')
    if (executable === this.executable) return
    this._failAll(new Error('PowerShell executable changed; the syntax parser was restarted'))
    this.executable = executable
  }

  _failAll(error) {
    const pending = [...this.pending.values()]
    this.pending.clear()
    const child = this.child
    this.child = null
    this.stdoutText = ''
    this.stderrText = ''
    if (child) { try { child.kill() } catch { /* already gone */ } }
    for (const request of pending) {
      clearTimeout(request.timer)
      if (request.signal && request.onAbort) request.signal.removeEventListener('abort', request.onAbort)
      request.reject(error)
    }
  }

  _ensureChild() {
    if (this.disposed) throw new Error('PowerShell syntax parser is disposed')
    if (this.child) return this.child
    const child = spawn(this.executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED_PARSER_SERVER], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    this.stdoutText = ''
    this.stderrText = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return
      this.stdoutText += chunk
      let newline
      while ((newline = this.stdoutText.indexOf('\n')) >= 0) {
        const line = this.stdoutText.slice(0, newline).replace(/\r$/, '')
        this.stdoutText = this.stdoutText.slice(newline + 1)
        this._handleLine(line)
      }
    })
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return
      this.stderrText += chunk
      if (this.stderrText.length > MAX_STDERR_BYTES) this.stderrText = this.stderrText.slice(-MAX_STDERR_BYTES)
    })
    child.on('error', (error) => {
      if (this.child !== child) return
      this._failAll(new Error('PowerShell syntax parser could not start: ' + (error.message || String(error))))
    })
    child.on('close', (code, closeSignal) => {
      if (this.child !== child) return
      const detail = this.stderrText.trim().slice(0, 1000)
      this._failAll(new Error('PowerShell syntax parser exited (' + (code ?? closeSignal) + ')' + (detail ? ': ' + detail : '')))
    })
    child.stdin.on('error', () => { /* an exiting child closes stdin; close/error reports it */ })
    return child
  }

  _handleLine(line) {
    let message
    try { message = JSON.parse(line) } catch { return }
    const id = String(message?.id)
    const request = this.pending.get(id)
    if (!request) return
    this.pending.delete(id)
    clearTimeout(request.timer)
    if (request.signal && request.onAbort) request.signal.removeEventListener('abort', request.onAbort)
    if (typeof message.fatal === 'string') { request.reject(new Error('PowerShell parser: ' + message.fatal)); return }
    request.resolve({
      major: Number(message.major),
      minor: Number(message.minor),
      errors: sanitizeErrors(message.errors),
    })
  }

  /** @param {string} command @param {{signal?: AbortSignal, timeoutMs?: number}} [options] */
  check(command, options = {}) {
    if (typeof command !== 'string') return Promise.reject(new TypeError('command must be a string'))
    if (this.disposed) return Promise.reject(new Error('PowerShell syntax parser is disposed'))
    if (options.signal?.aborted) return Promise.reject(abortError(options.signal))
    let child
    try { child = this._ensureChild() } catch (error) { return Promise.reject(error) }
    const id = String(this.nextId++)
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : PARSE_TIMEOUT_MS
    return new Promise((resolve, reject) => {
      const request = { resolve, reject, signal: options.signal, onAbort: null, timer: null }
      request.timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        if (request.signal && request.onAbort) request.signal.removeEventListener('abort', request.onAbort)
        reject(new Error('PowerShell syntax precheck timed out after ' + timeoutMs + 'ms'))
        this._failAll(new Error('PowerShell syntax parser timed out; it will be restarted on the next check'))
      }, timeoutMs)
      if (options.signal) {
        request.onAbort = () => {
          if (!this.pending.delete(id)) return
          clearTimeout(request.timer)
          reject(abortError(options.signal))
        }
        options.signal.addEventListener('abort', request.onAbort, { once: true })
      }
      this.pending.set(id, request)
      try { child.stdin.write(JSON.stringify({ id, command }) + '\n', 'utf8') }
      catch (error) {
        this.pending.delete(id)
        clearTimeout(request.timer)
        if (request.signal && request.onAbort) request.signal.removeEventListener('abort', request.onAbort)
        reject(error)
      }
    })
  }

  dispose() {
    this.disposed = true
    this._failAll(new Error('PowerShell syntax parser was disposed'))
  }
}

export function isWindowsPowerShell51(parsed) {
  return parsed?.major === 5 && parsed?.minor === 1
}

/** One-line model-facing denial reason, anchored to a location from the parser. */
export function describeSyntaxErrors(errors) {
  const list = Array.isArray(errors) ? errors : []
  if (list.length === 0) return 'Windows PowerShell 5.1 语法预检未通过。'
  const first = list[0]
  const rest = list.length > 1 ? '（另有 ' + (list.length - 1) + ' 个语法错误）' : ''
  return 'Windows PowerShell 5.1 语法预检未通过，命令未执行：第 ' + first.line + ' 行第 ' + first.column + ' 列：' + first.message + rest
}

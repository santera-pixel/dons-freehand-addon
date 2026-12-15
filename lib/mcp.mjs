// Minimal MCP stdio client for donsetch. One session per CLI invocation:
// initialize, call one tool, close. No dependencies.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const EXE = process.platform === 'win32' ? 'donsetch.exe' : 'donsetch'

// Resolve the real binary. On Windows the PATH entry is a .cmd shim, which
// cannot be spawned without a shell, so prefer the binary inside the module.
export function findBinary() {
  const fromEnv = process.env.DONSETCH_BIN
  if (fromEnv && existsSync(fromEnv)) return fromEnv

  const roots = []
  if (process.env.APPDATA) roots.push(join(process.env.APPDATA, 'npm', 'node_modules'))
  if (process.env.LOCALAPPDATA) roots.push(join(process.env.LOCALAPPDATA, 'npm', 'node_modules'))
  for (const dir of (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':')) {
    if (!dir) continue
    roots.push(join(dir, 'node_modules'), join(dir, '..', 'lib', 'node_modules'))
  }
  for (const root of roots) {
    for (const candidate of [
      join(root, 'donsetch', 'binaries', EXE),
      join(root, 'donsetch', 'bin', EXE),
      join(root, '@donsetch', 'cli', EXE)
    ]) {
      if (existsSync(candidate)) return candidate
    }
  }
  return process.env.DONSETCH_BIN || 'donsetch'
}

export class McpError extends Error {
  constructor(message, code) { super(message); this.code = code }
}

export class McpSession {
  constructor({ binary = findBinary(), timeoutMs = 180_000, debug = false } = {}) {
    this.binary = binary
    this.timeoutMs = timeoutMs
    this.debug = debug
    this.nextId = 0
    this.pending = new Map()
    this.closed = false
  }

  async start() {
    this.proc = spawn(this.binary, ['mcp', '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.proc.on('error', (error) => this.#failAll(error))
    this.proc.on('exit', (code) => {
      if (!this.closed) this.#failAll(new McpError(`donsetch mcp exited (code ${code})`, 'mcp.exit'))
    })
    if (this.debug) this.proc.stderr.on('data', (d) => process.stderr.write(d))

    const rl = createInterface({ input: this.proc.stdout })
    rl.on('line', (line) => {
      const text = line.trim()
      if (!text) return
      let message
      try { message = JSON.parse(text) } catch { return }
      if (message.id !== undefined && this.pending.has(message.id)) {
        const { resolve, reject, timer } = this.pending.get(message.id)
        clearTimeout(timer)
        this.pending.delete(message.id)
        if (message.error) reject(new McpError(message.error.message || 'MCP error', message.error.code))
        else resolve(message.result)
      }
    })

    const info = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'dons-harness', version: '0.1.0' }
    }, 30_000)
    this.serverInfo = info?.serverInfo || {}
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    return this
  }

  request(method, params, timeoutMs = this.timeoutMs) {
    if (this.closed) return Promise.reject(new McpError('session closed', 'mcp.closed'))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new McpError(`donsetch ${method} timed out after ${Math.round(timeoutMs / 1000)}s`, 'mcp.timeout'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  callTool(name, args, timeoutMs) {
    return this.request('tools/call', { name, arguments: args }, timeoutMs)
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const [, { timer, reject }] of this.pending) {
      clearTimeout(timer)
      reject(new McpError('session closed', 'mcp.closed'))
    }
    this.pending.clear()
    try { this.proc.stdin.end() } catch {}
    setTimeout(() => { try { this.proc.kill() } catch {} }, 50).unref()
  }

  #failAll(error) {
    for (const [, { timer, reject }] of this.pending) {
      clearTimeout(timer)
      reject(error)
    }
    this.pending.clear()
  }
}

// Split an MCP tool result into its `[meta] {...}` blocks and text bodies.
export function parseToolResult(result) {
  const metas = []
  const bodies = []
  const images = []
  for (const item of result?.content ?? []) {
    if (item.type === 'image') { images.push(item); continue }
    if (item.type !== 'text') continue
    const text = item.text ?? ''
    if (text.startsWith('[meta] ')) {
      const newline = text.indexOf('\n')
      const json = newline === -1 ? text.slice(7) : text.slice(7, newline)
      try { metas.push(JSON.parse(json)) } catch { bodies.push(text) }
    } else {
      bodies.push(text)
    }
  }
  return { metas, body: bodies.join('\n\n').trim(), images, meta: result?._meta ?? {} }
}

export async function runTool(name, args, options = {}) {
  const session = await new McpSession(options).start()
  try {
    const started = process.hrtime.bigint()
    const result = await session.callTool(name, args, options.timeoutMs)
    const wallMs = Number(process.hrtime.bigint() - started) / 1e6
    if (result?.isError) {
      const parsed = parseToolResult(result)
      const error = new McpError(parsed.body || `${name} failed`, 'tool.error')
      error.result = result
      throw error
    }
    return { result, wallMs, version: session.serverInfo.version, binary: session.binary }
  } finally {
    session.close()
  }
}

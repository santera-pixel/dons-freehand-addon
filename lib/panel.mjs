// The panel: one HTML file, rendered from the ledger. `dons panel` writes a
// static copy; `dons panel --serve` keeps it live over SSE and accepts a run.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, statSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadLedger, summary, engineStats, ledgerDir, ledgerPath, getRun } from './ledger.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PANEL_CONTENT = 6000
const template = readFileSync(join(HERE, 'panel.html'), 'utf8')

export function panelState() {
  const ledger = loadLedger()
  const counts = summary()
  const engines = engineStats(50)
  const runs = ledger.runs.map((run) => ({
    ...run,
    content: (run.content || '').slice(0, PANEL_CONTENT),
    contentTruncated: Boolean(run.contentTruncated) || (run.content || '').length > PANEL_CONTENT
  }))
  const version = [...ledger.runs].reverse().find((run) => run.runtime?.version)?.runtime.version || null
  return { generatedAt: new Date().toISOString(), ledgerPath: ledgerPath(), counts, engines, runs, version }
}

export function renderHtml(state, live) {
  const json = JSON.stringify(state).replace(/</g, '\u003c')
  return template
    .replace('__STATE_JSON__', json)
    .replace('__LIVE__', String(Boolean(live)))
}

function openFile(path) {
  const command = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', path] : [path]
  try { spawn(command, args, { detached: true, stdio: 'ignore' }).unref() } catch {}
}

function allowedOrigin(req, port) {
  const origin = req.headers.origin
  if (!origin) return true
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

function readBody(req, limit = 64_000) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > limit) { reject(new Error('body too large')); req.destroy() }
    })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

function servePanel({ port = 7878, open = false } = {}) {
  const clients = new Set()
  let last = 0
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (!allowedOrigin(req, port)) { json(res, 403, { error: 'cross-origin request refused' }); return }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(renderHtml(panelState(), true))
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/state') { json(res, 200, panelState()); return }

    if (req.method === 'GET' && url.pathname === '/api/shot') {
      const run = getRun(url.searchParams.get('id') || '')
      const path = run?.image?.path
      const shots = join(ledgerDir(), 'shots')
      if (!path || !existsSync(path) || !path.startsWith(shots)) { json(res, 404, { error: 'no capture' }); return }
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' })
      res.end(readFileSync(path))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive'
      })
      res.write(`data: ${JSON.stringify(panelState())}\n\n`)
      clients.add(res)
      req.on('close', () => clients.delete(res))
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/run') {
      try {
        const body = JSON.parse(await readBody(req))
        const argv = [join(HERE, '..', 'bin', 'dons.mjs')]
        if (body.kind === 'fetch') {
          const urls = Array.isArray(body.urls) ? body.urls : [body.urls]
          if (!urls.length) throw new Error('no urls')
          argv.push('fetch', ...urls.map(String))
          if (body.maxChars) argv.push('--max-chars', String(body.maxChars))
        } else {
          const query = String(body.query || '').trim()
          if (!query) throw new Error('no query')
          argv.push('search', query)
          if (body.max) argv.push('--max', String(body.max))
          if (body.intent) argv.push('--intent', String(body.intent))
        }
        const child = spawn(process.execPath, argv, { detached: true, stdio: 'ignore', env: process.env })
        child.unref()
        json(res, 202, { started: true })
      } catch (error) {
        json(res, 400, { error: error.message })
      }
      return
    }

    json(res, 404, { error: 'not found' })
  })

  const timer = setInterval(() => {
    let mtime = 0
    try { mtime = statSync(ledgerPath()).mtimeMs } catch {}
    if (mtime === last || clients.size === 0) return
    last = mtime
    const payload = `data: ${JSON.stringify(panelState())}\n\n`
    for (const client of clients) client.write(payload)
  }, 700)
  timer.unref()

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const address = `http://127.0.0.1:${port}`
      writeFileSync(join(ledgerDir(), 'panel.pid'), String(process.pid))
      process.stdout.write(`dons panel · live · ${address}\n`)
      process.stdout.write(`ledger     · ${ledgerPath()}\n`)
      if (open) openFile(address)
      resolve(server)
    })
  })
}

export async function openPanel({ open = false, serve = false, port = 7878, quiet = false, stop = false, ensure = false } = {}) {
  if (stop) {
    const file = join(ledgerDir(), 'panel.pid')
    if (!existsSync(file)) { process.stdout.write('no live panel recorded' + String.fromCharCode(10)); return null }
    const pid = Number(readFileSync(file, 'utf8'))
    try { process.kill(pid) } catch {}
    try { rmSync(file) } catch {}
    process.stdout.write('dons panel stopped' + String.fromCharCode(10))
    return null
  }
  if (ensure) return ensurePanel({ port, open })
  if (serve) return servePanel({ port, open })
  mkdirSync(ledgerDir(), { recursive: true })
  const file = join(ledgerDir(), 'panel.html')
  writeFileSync(file, renderHtml(panelState(), false))
  if (!quiet) {
    process.stdout.write(`dons panel · static · ${file}\n`)
    process.stdout.write(`ledger     · ${ledgerPath()}\n`)
    process.stdout.write(`tip        · dons panel --serve keeps it live and can start runs\n`)
  }
  if (open) openFile(file)
  return file
}

async function panelAlive(port) {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 700)
    const response = await fetch(`http://127.0.0.1:${port}/api/state`, { signal: controller.signal })
    clearTimeout(timer)
    const ok = response.ok
    await response.body?.cancel()
    return ok
  } catch { return false }
}

export async function ensurePanel({ port = 7878, open = false } = {}) {
  if (!(await panelAlive(port))) {
    const child = spawn(process.execPath, [join(HERE, '..', 'bin', 'dons.mjs'), 'panel', '--serve', '--port', String(port)], {
      detached: true, stdio: 'ignore', windowsHide: true, env: process.env
    })
    child.unref()
    for (let i = 0; i < 25; i++) {
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (await panelAlive(port)) break
    }
  }
  const address = `http://127.0.0.1:${port}`
  if (!(await panelAlive(port))) {
    process.stderr.write('dons panel: the server did not start' + String.fromCharCode(10))
    process.exitCode = 1
    return null
  }
  process.stdout.write(`dons panel · live · ${address}` + String.fromCharCode(10))
  if (open) openFile(address)
  return address
}

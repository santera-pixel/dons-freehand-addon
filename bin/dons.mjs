#!/usr/bin/env node
// dons — donsetch for a bash-only harness.
// Every call goes through the MCP server (stdio JSON-RPC), is normalized, and
// is written to a local ledger that the panel reads.
import { writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runTool } from '../lib/mcp.mjs'
import { normalizeTool } from '../lib/normalize.mjs'
import { beginRun, finishRun, failRun, loadLedger, ledgerPath, getRun, engineStats, summary, ledgerDir } from '../lib/ledger.mjs'

const VERSION = '0.2.0'
const BOOL = new Set(['json', 'meta', 'toc', 'image-text', 'since-last', 'open', 'no-open', 'serve',
  'help', 'version', 'debug', 'full-page', 'explain', 'refresh', 'dataset', 'same-host',
  'respect-robots', 'contact-sheet', 'force', 'stop', 'ensure', 'no-external'])
const OPTIONAL = new Set(['read', 'transcript', 'links'])

function parseArgs(argv) {
  const flags = {}
  const repeated = { variant: [], 'must-contain': [], include: [], exclude: [] }
  const positionals = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') { positionals.push(...argv.slice(i + 1)); break }
    if (!arg.startsWith('--')) { positionals.push(arg); continue }
    const body = arg.slice(2)
    const eq = body.indexOf('=')
    const key = eq === -1 ? body : body.slice(0, eq)
    let value = eq === -1 ? undefined : body.slice(eq + 1)
    if (value === undefined && !BOOL.has(key) && !OPTIONAL.has(key)) {
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) { value = next; i += 1 }
    }
    if (repeated[key]) { repeated[key].push(value ?? 'true'); continue }
    if (BOOL.has(key)) { flags[key] = value === undefined ? true : value !== 'false'; continue }
    if (OPTIONAL.has(key)) { flags[key] = value === undefined ? true : value; continue }
    flags[key] = value ?? true
  }
  return { flags, positionals, repeated }
}

function num(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function nowIso() { return new Date().toISOString() }

function duration(ms) {
  if (!Number.isFinite(ms)) return '—'
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

function ago(iso) {
  const diff = Date.now() - Date.parse(iso)
  if (diff < 60_000) return `${Math.max(1, Math.round(diff / 1000))}s ago`
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`
  return `${Math.round(diff / 86_400_000)}d ago`
}

function summarize(run) {
  if (run.kind === 'search') return `${run.results?.length ?? 0} result${(run.results?.length ?? 0) === 1 ? '' : 's'}`
  if (run.kind === 'fetch') return `${run.pages?.length ?? 0} page${(run.pages?.length ?? 0) === 1 ? '' : 's'} · ${run.contentChars ?? 0} chars`
  if (run.kind === 'crawl') return `${run.pages?.length ?? 0} pages`
  if (run.kind === 'shot') return run.image ? `${Math.round(run.image.bytes / 1024)} KB png` : 'png'
  if (run.kind === 'links') {
    const items = run.meta?.items ?? 0
    const sources = run.meta?.sources ?? 0
    return `${items} link${items === 1 ? '' : 's'} · ${sources} source${sources === 1 ? '' : 's'}`
  }
  return ''
}

function target(run) {
  return run.query || (run.urls ? run.urls.join(' ') : '') || run.url || ''
}

async function execute({ tool, args, context, flags, runShape }) {
  const startedAt = nowIso()
  const partial = { at: startedAt, ...runShape, args: context.args, status: 'running' }
  const pending = beginRun(partial)
  let outcome
  try {
    outcome = await runTool(tool, args, {
      timeoutMs: num(flags.timeout, 240) * 1000,
      debug: Boolean(flags.debug || process.env.DONS_DEBUG)
    })
    const record = normalizeTool(tool, outcome.result, {
      ...context,
      wallMs: Math.round(outcome.wallMs),
      args: context.args
    })
    record.runtime = { version: outcome.version, binary: outcome.binary }
    const saved = finishRun(pending.id, record)
    if (saved.status === 'error') process.exitCode = 1
    if (flags.json) {
      process.stdout.write(JSON.stringify(saved, null, 2) + '\n')
    } else {
      if (flags.meta) process.stdout.write(JSON.stringify(saved.meta, null, 2) + '\n')
      if (saved.content) process.stdout.write(saved.content.trimEnd() + '\n')
      if (saved.kind === 'shot' && saved.image) process.stdout.write(`[dons] wrote ${saved.image.path}\n`)
      const timing = `${duration(saved.wallMs)}${saved.meta?.elapsedMs != null ? ` (tool ${duration(saved.meta.elapsedMs)})` : ''}`
      process.stdout.write(`\n[dons] ${saved.kind}${saved.status !== 'ok' ? ' · ' + saved.status : ''} · ${summarize(saved)} · ${timing} · run ${saved.id}\n`)
      if (saved.contentTruncated) process.stdout.write(`[dons] ledger kept ${process.env.DONS_CONTENT_CAP ?? 20000} of ${saved.contentChars} chars\n`)
    }
    return saved
  } catch (error) {
    failRun(pending.id, error)
    process.stderr.write(`dons: ${error.message}\n`)
    process.exitCode = 1
    return null
  }
}

const HELP = `dons — donsetch for a bash-only harness

  dons search <query...>        web search (intent, max, read, lang)
  dons fetch <url...>           read up to 12 URLs as markdown
  dons crawl <url>              plan/execute/map a site crawl
  dons shot <url>               screenshot to a PNG
  dons links <url...>           resolve post/page URLs into direct media links (no download)
  dons runs                     recent runs from the ledger
  dons show <id|last>           print one run
  dons engines                  per-engine health across recent searches
  dons panel                    write/open the studio panel
  dons doctor                   binary, version, ledger paths

search flags
  --intent web|code|paper|news|entity|image   --max N        results (1-12)
  --read[=N]                                   --variant Q    repeatable
  --lang xx-XX                                 --deadline MS

fetch flags
  --focus TEXT   --section sN   --toc   --links[=urls|handles]
  --max-chars N  --offset N     --must-contain X (repeatable)
  --image-text   --transcript[=lang]   --tier2 auto|force|off
  --since-last   --lang xx-XX   --deadline MS

crawl flags
  --mode full|map|plan|run|get|diff|sites|forget
  --max-pages N  --max-depth N  --max-chars N  --deadline S

links flags
  --timeout S   --no-external   (skip the optional gallery-dl / yt-dlp link-only pass-through)
  Reddit via Arctic Shift, X via FxEmbed, Bluesky via the public AppView, other pages via
  og: tags and on-page media links. Prints direct links only; nothing is downloaded.

panel flags
  --open        open the written panel in the browser
  --serve       serve it live on 127.0.0.1:7878 (--port N)
`

async function cmdSearch(flags, positionals, repeated) {
  const query = positionals.join(' ').trim()
  if (!query) throw new Error('search needs a query')
  const args = { query }
  if (flags.intent) args.intent = String(flags.intent)
  if (flags.max) args.max_results = num(flags.max, 7)
  if (flags.read !== undefined) args.read = flags.read === true ? 3 : num(flags.read, 3)
  if (flags.lang) args.lang = String(flags.lang)
  if (flags.deadline) args.deadline_ms = num(flags.deadline, 30_000)
  if (flags['contact-sheet']) args.contact_sheet = true
  if (repeated.variant.length) args.query_variants = repeated.variant.slice(0, 2)
  return execute({
    tool: 'web_search', args, flags,
    context: { query, args },
    runShape: { kind: 'search', query }
  })
}

async function cmdFetch(flags, positionals, repeated) {
  const urls = positionals.flatMap((value) => String(value).split(/[\s,]+/)).filter(Boolean)
  if (!urls.length) throw new Error('fetch needs at least one URL')
  const args = { url: urls.length === 1 ? urls[0] : urls }
  if (repeated['must-contain'].length) args.must_contain = repeated['must-contain']
  if (flags.focus) args.focus = String(flags.focus)
  if (flags.section) args.section = String(flags.section)
  if (flags.toc) args.toc = true
  if (flags['image-text']) args.image_text = true
  if (flags['since-last']) args.since_last = true
  if (flags['max-chars']) args.max_chars = num(flags['max-chars'], 16_000)
  if (flags.offset) args.offset = num(flags.offset, 0)
  if (flags.lang) args.lang = String(flags.lang)
  if (flags.deadline) args.deadline_ms = num(flags.deadline, 30_000)
  if (flags.tier2) args.tier2 = String(flags.tier2)
  if (flags.links !== undefined) args.links = flags.links === true ? 'urls' : String(flags.links)
  if (flags.transcript !== undefined) args.transcript = flags.transcript === true ? true : String(flags.transcript)
  return execute({
    tool: 'web_fetch', args, flags,
    context: { urls, args },
    runShape: { kind: 'fetch', urls }
  })
}


async function cmdCrawl(flags, positionals) {
  const url = positionals[0]
  if (!url) throw new Error('crawl needs a seed URL')
  const args = { url }
  if (flags.mode) args.mode = String(flags.mode)
  if (flags.focus) args.focus = String(flags.focus)
  if (flags['max-pages']) args.max_pages = num(flags['max-pages'], 10)
  if (flags['max-depth']) args.max_depth = num(flags['max-depth'], 2)
  if (flags['max-chars']) args.max_total_chars = num(flags['max-chars'], 60_000)
  if (flags['per-page']) args.per_page_max = num(flags['per-page'], 8_000)
  if (flags.deadline) args.deadline_s = num(flags.deadline, 120)
  if (flags.dataset) args.dataset = true
  if (flags.explain) args.explain = true
  if (flags.refresh) args.refresh = true
  if (flags.job) args.job = String(flags.job)
  if (flags.handle) args.handle = String(flags.handle)
  if (flags.resume) args.resume = String(flags.resume)
  if (flags.host) args.host = String(flags.host)
  return execute({
    tool: 'web_crawl', args, flags,
    context: { url, args },
    runShape: { kind: 'crawl', url }
  })
}

async function cmdShot(flags, positionals) {
  const url = positionals[0]
  if (!url) throw new Error('shot needs a URL')
  const args = { url }
  if (flags['full-page']) args.full_page = true
  if (flags.wait) args.wait_ms = num(flags.wait, 0)
  const { runTool: call } = await import('../lib/mcp.mjs')
  const pending = beginRun({ kind: 'shot', url, args, status: 'running' })
  try {
    const outcome = await call('web_screenshot', args, {
      timeoutMs: num(flags.timeout, 120) * 1000,
      debug: Boolean(flags.debug || process.env.DONS_DEBUG)
    })
    const image = (outcome.result?.content ?? []).find((item) => item.type === 'image')
    if (!image) throw new Error('the screenshot tool returned no image')
    const dir = join(ledgerDir(), 'shots')
    mkdirSync(dir, { recursive: true })
    const path = flags.out ? resolve(String(flags.out)) : join(dir, `${pending.id}.png`)
    const bytes = Buffer.from(image.data, 'base64')
    writeFileSync(path, bytes)
    const saved = finishRun(pending.id, {
      status: 'ok',
      wallMs: Math.round(outcome.wallMs),
      meta: { mimeType: image.mimeType },
      image: { path, bytes: bytes.length, mimeType: image.mimeType },
      runtime: { version: outcome.version }
    })
    if (flags.json) process.stdout.write(JSON.stringify(saved, null, 2) + '\n')
    else process.stdout.write(`[dons] shot · ${Math.round(bytes.length / 1024)} KB · ${path} · run ${saved.id}\n`)
    return saved
  } catch (error) {
    failRun(pending.id, error)
    process.stderr.write(`dons: ${error.message}\n`)
    process.exitCode = 1
    return null
  }
}

function printLinks(run) {
  for (const result of run.links || []) {
    const head = result.ok
      ? `[${result.source}] ${[result.id, result.title, result.author, result.subreddit].filter(Boolean).join(' · ')}`
      : `[${result.source || 'page'}] ${result.input} · ${result.error || 'no media'}`
    process.stdout.write(head + '\n')
    ;(result.items || []).forEach((item, index) => {
      const extra = [
        item.width && item.height ? `${item.width}×${item.height}` : '',
        item.duration ? `${item.duration}s` : '',
        item.note || ''
      ].filter(Boolean).join(' · ')
      process.stdout.write(`  ${String(index + 1).padStart(2)}  ${String(item.kind || 'link').padEnd(6)} ${extra ? extra.padEnd(34) : ''.padEnd(34)} ${item.url}\n`)
    })
  }
}

async function cmdLinks(flags, positionals) {
  const urls = positionals.flatMap((value) => String(value).split(/[\s,]+/)).filter(Boolean)
  if (!urls.length) throw new Error('links needs at least one URL')
  const external = !flags['no-external']
  const timeoutMs = num(flags.timeout, 20) * 1000
  const args = { urls, external, timeoutMs }
  const pending = beginRun({ at: nowIso(), kind: 'links', urls, args, status: 'running' })
  try {
    const { resolveLinks } = await import('../lib/links.mjs')
    const outcome = await resolveLinks(urls, { timeoutMs, external })
    const items = outcome.results.reduce((n, result) => n + (result.items?.length ?? 0), 0)
    const sources = outcome.results.filter((result) => result.ok).length
    const failed = outcome.results.length - sources
    const saved = finishRun(pending.id, {
      status: sources === 0 ? 'error' : 'ok',
      kind: 'links', urls, args, wallMs: Math.round(outcome.wallMs),
      meta: { sources, items, failed, external },
      links: outcome.results,
      ...(sources === 0 ? { error: outcome.results.map((result) => result.error).filter(Boolean).join('; ') || 'no media links found' } : {})
    })
    if (flags.json) process.stdout.write(JSON.stringify(saved, null, 2) + '\n')
    else {
      printLinks(saved)
      process.stdout.write(`\n[dons] links · ${sources}/${outcome.results.length} source${outcome.results.length === 1 ? '' : 's'} · ${items} link${items === 1 ? '' : 's'} · ${duration(saved.wallMs)} · run ${saved.id}\n`)
      if (items) process.stdout.write('[dons] feed a link straight to senses, e.g. senses watch "<link>"\n')
    }
    if (sources === 0) process.exitCode = 1
    return saved
  } catch (error) {
    failRun(pending.id, error)
    process.stderr.write(`dons: ${error.message}\n`)
    process.exitCode = 1
    return null
  }
}

function cmdRuns(flags) {
  const { runs } = loadLedger()
  const kind = flags.kind ? String(flags.kind) : null
  const limit = num(flags.limit, 20)
  const selected = runs.filter((run) => !kind || run.kind === kind).slice(-limit)
  if (flags.json) {
    process.stdout.write(JSON.stringify(selected, null, 2) + '\n')
    return
  }
  if (!selected.length) {
    process.stdout.write(`no runs yet · ledger ${ledgerPath()}\n`)
    return
  }
  process.stdout.write(`ledger ${ledgerPath()}\n\n`)
  for (const run of selected.slice().reverse()) {
    const mark = run.status === 'ok' ? '✓' : run.status === 'running' ? '…' : '✗'
    process.stdout.write(`${mark} ${run.id}  ${run.kind.padEnd(6)} ${duration(run.wallMs ?? 0).padStart(6)}  ${summarize(run).padEnd(22)} ${ago(run.at).padStart(8)}  ${target(run).slice(0, 70)}\n`)
    if (run.error) process.stdout.write(`    ${run.error.slice(0, 120)}\n`)
  }
}

function cmdShow(flags, positionals) {
  const id = positionals[0] || 'last'
  const run = getRun(id)
  if (!run) {
    process.stderr.write(`dons: no run matching ${id}\n`)
    process.exitCode = 1
    return
  }
  if (flags.json) {
    process.stdout.write(JSON.stringify(run, null, 2) + '\n')
    return
  }
  process.stdout.write(`run      ${run.id}\nkind     ${run.kind}\nstatus   ${run.status}\nat       ${run.at}\nwall     ${duration(run.wallMs)}\n`)
  if (run.meta?.elapsedMs) process.stdout.write(`tool     ${duration(run.meta.elapsedMs)}\n`)
  if (run.query) process.stdout.write(`query    ${run.query}\n`)
  if (run.urls) process.stdout.write(`urls     ${run.urls.join(' ')}\n`)
  if (run.url) process.stdout.write(`url      ${run.url}\n`)
  if (run.engines?.length) {
    process.stdout.write('\nengines\n')
    for (const engine of run.engines.filter((e) => e.status !== 'not-asked')) {
      process.stdout.write(`  ${engine.engine.padEnd(16)} ${String(engine.status).padEnd(12)} ${String(engine.hits).padStart(3)} hits  ${engine.ms ? duration(engine.ms) : '—'}\n`)
    }
  }
  if (run.pages?.length) {
    process.stdout.write('\npages\n')
    for (const page of run.pages) {
      process.stdout.write(`  ${String(page.status ?? '—').padEnd(4)} ${String(page.chars ?? '—').padStart(7)} chars  ${page.verdict ?? ''}  ${page.url}\n`)
    }
  }
  if (run.kind === 'links' && run.links?.length) { process.stdout.write('\n'); printLinks(run) }
  if (run.error) process.stdout.write(`\nerror\n${run.error}\n`)
  if (run.content) process.stdout.write(`\ncontent (${run.contentChars} chars${run.contentTruncated ? ', truncated' : ''})\n${'-'.repeat(60)}\n${run.content.slice(0, num(flags.content, 4000))}\n`)
}

function cmdEngines(flags) {
  const rows = engineStats(num(flags.limit, 50))
  if (flags.json) { process.stdout.write(JSON.stringify(rows, null, 2) + '\n'); return }
  if (!rows.length) { process.stdout.write('no search runs recorded yet\n'); return }
  process.stdout.write(`${'engine'.padEnd(18)} ${'asked'.padStart(5)} ${'answered'.padStart(8)} ${'empty'.padStart(6)} ${'blocked'.padStart(7)} ${'hits'.padStart(5)} ${'avg'.padStart(7)}\n`)
  for (const row of rows) {
    process.stdout.write(`${row.engine.padEnd(18)} ${String(row.asked).padStart(5)} ${String(row.answered).padStart(8)} ${String(row.empty).padStart(6)} ${String(row.blocked).padStart(7)} ${String(row.hits).padStart(5)} ${row.avgMs ? duration(row.avgMs) : '—'}\n`)
  }
}

async function cmdPanel(flags) {
  const { openPanel } = await import('../lib/panel.mjs')
  await openPanel({
    open: Boolean(flags.open),
    serve: Boolean(flags.serve),
    port: num(flags.port, 7878),
    quiet: Boolean(flags.json),
    stop: Boolean(flags.stop),
    ensure: Boolean(flags.ensure)
  })
}

async function cmdDoctor(flags) {
  const { McpSession } = await import('../lib/mcp.mjs')
  const session = await new McpSession({ debug: Boolean(flags.debug) }).start()
  try {
    const counts = summary()
    process.stdout.write(`dons        ${VERSION}\n`)
    process.stdout.write(`donsetch    ${session.serverInfo.version ?? 'unknown'}\n`)
    process.stdout.write(`binary      ${session.binary}\n`)
    process.stdout.write(`transport   MCP stdio (one session per call)\n`)
    process.stdout.write(`ledger      ${ledgerPath()}\n`)
    process.stdout.write(`runs        ${counts.total} (${counts.search} search, ${counts.fetch} fetch, ${counts.crawl} crawl, ${counts.shot} shot, ${counts.links} links)\n`)
    if (counts.error || counts.interrupted) process.stdout.write(`problems    ${counts.error} error, ${counts.interrupted} interrupted\n`)
  } finally {
    session.close()
  }
}

async function version() {
  const { McpSession } = await import('../lib/mcp.mjs')
  const session = await new McpSession().start()
  try {
    process.stdout.write(`dons ${VERSION} · donsetch ${session.serverInfo.version ?? 'unknown'}\n`)
  } finally {
    session.close()
  }
}

async function main() {
  const { flags, positionals, repeated } = parseArgs(process.argv.slice(2))
  const command = positionals.shift()
  if (flags.help || command === 'help' || !command) {
    process.stdout.write(HELP)
    return
  }
  switch (command) {
    case 'search': case 's': return cmdSearch(flags, positionals, repeated)
    case 'fetch': case 'f': return cmdFetch(flags, positionals, repeated)
    case 'crawl': case 'c': return cmdCrawl(flags, positionals)
    case 'shot': case 'screenshot': return cmdShot(flags, positionals)
    case 'links': case 'link': return cmdLinks(flags, positionals)
    case 'runs': case 'ls': return cmdRuns(flags)
    case 'show': return cmdShow(flags, positionals)
    case 'engines': return cmdEngines(flags)
    case 'panel': return cmdPanel(flags)
    case 'doctor': return cmdDoctor(flags)
    case 'version': return version()
    default:
      process.stderr.write(`dons: unknown command "${command}"\n\n${HELP}`)
      process.exitCode = 2
  }
}

main().catch((error) => {
  process.stderr.write(`dons: ${error?.message || error}\n`)
  process.exit(1)
})

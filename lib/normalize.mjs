// Turn an MCP tool result into a ledger record. The debug blocks carry the
// structure the panel needs; the text body is what the agent reads.
import { parseToolResult } from './mcp.mjs'

const CONTENT_CAP = Number(process.env.DONS_CONTENT_CAP ?? 20_000)

function cut(text, cap = CONTENT_CAP) {
  const value = String(text ?? '')
  if (cap <= 0) return { text: '', truncated: value.length > 0, chars: value.length }
  if (value.length <= cap) return { text: value, truncated: false, chars: value.length }
  return { text: value.slice(0, cap), truncated: true, chars: value.length }
}

function debugOf(meta, suffix) {
  const key = Object.keys(meta || {}).find((k) => k.endsWith(`/${suffix}-debug`))
  return key ? meta[key] : undefined
}

function asArray(value) { return Array.isArray(value) ? value : value ? [value] : [] }

export function normalizeSearch(result, context) {
  const parsed = parseToolResult(result)
  const debug = debugOf(parsed.meta, 'search')
  const meta = parsed.metas[0] ?? {}
  const engines = (debug?.engines ?? meta.sources ?? []).map((engine) => ({
    engine: engine.engine ?? engine.id,
    status: engine.status ?? engine.state ?? 'unknown',
    hits: engine.hits ?? engine.items ?? 0,
    ms: engine.ms ?? null,
    egress: engine.egress ?? null,
    cached: engine.cache_age_ms ?? null
  }))
  const results = (debug?.results ?? meta.results ?? []).map((row, index) => ({
    rank: row.rank ?? index + 1,
    title: row.title ?? '',
    url: row.url ?? '',
    snippet: row.snippet ?? row.text ?? '',
    score: row.score ?? null,
    consensus: row.consensus ?? null,
    engines: row.engines ?? []
  }))
  const body = cut(parsed.body)
  return {
    kind: 'search',
    query: context.query,
    args: context.args,
    status: meta.ok === false ? 'error' : 'ok',
    wallMs: context.wallMs,
    meta: {
      ok: meta.ok !== false,
      intent: debug?.intent ?? null,
      provider: debug?.provider ?? meta.provider ?? null,
      cached: debug?.cached ?? false,
      cacheAgeMs: debug?.cache_age_ms ?? null,
      confidence: debug?.confidence ?? null,
      elapsedMs: debug?.elapsed_ms ?? meta.elapsed_ms ?? null,
      filled: debug?.filled ?? null,
      underfilled: debug?.underfilled ?? null,
      degraded: debug?.degraded ?? false,
      answeredSources: debug?.answered_sources ?? engines.filter((e) => e.hits > 0).length,
      nextAction: debug?.next_action ?? null
    },
    engines,
    results,
    content: body.text,
    contentChars: body.chars,
    contentTruncated: body.truncated
  }
}

export function normalizeFetch(result, context) {
  const parsed = parseToolResult(result)
  // Single reads use fetch-debug; batches use fetch-batch-debug plus a
  // [meta] block whose results[] carries ok/read_status/content_complete.
  const batchKey = Object.keys(parsed.meta).find((key) => key.includes('fetch-batch-debug'))
  const batch = batchKey ? asArray(parsed.meta[batchKey].results) : []
  const single = asArray(debugOf(parsed.meta, 'fetch'))
  const rows = batch.length ? batch : single
  const metaRow = (index) => {
    const block = parsed.metas[0]
    if (block && Array.isArray(block.results)) return block.results[index] ?? {}
    return parsed.metas[index] ?? block ?? {}
  }
  const pages = (rows.length ? rows : parsed.metas).map((block, index) => {
    const extra = metaRow(index)
    return {
      url: block.url ?? extra.url ?? context.urls[index] ?? context.urls[0] ?? '',
      status: block.status ?? extra.status ?? null,
      fetch: block.fetch ?? block.via ?? extra.fetch ?? null,
      verdict: block.verdict ?? (extra.ok === false ? 'Error' : extra.ok ? 'ContentOk' : null),
      quality: block.quality ?? null,
      title: block.title ?? extra.title ?? null,
      chars: block.total_chars ?? block.chars ?? extra.total_chars ?? null,
      tokens: block.tokens_est ?? extra.tokens_est ?? null,
      elapsedMs: block.elapsed_ms ?? extra.elapsed_ms ?? null,
      blocksShown: block.blocks_shown ?? null,
      blocksTotal: block.blocks_total ?? null,
      escalation: block.escalation ?? [],
      pdf: block.pdf ?? false,
      lang: block.lang ?? extra.lang ?? null,
      contentKind: block.content_kind ?? extra.content_kind ?? null,
      readStatus: block.read_status ?? extra.read_status ?? null,
      changed: block.changed ?? extra.changed ?? null,
      complete: extra.content_complete ?? null,
      sliced: extra.sliced ?? false,
      nextAction: extra.next_action ?? null
    }
  })
  const failedPages = pages.filter((page) => page.verdict === 'Error').length
  const status = pages.length > 0 && failedPages === pages.length ? 'error' : failedPages > 0 ? 'partial' : 'ok'
  const body = cut(parsed.body)
  return {
    kind: 'fetch',
    urls: context.urls,
    args: context.args,
    status,
    wallMs: context.wallMs,
    meta: {
      ok: parsed.metas.every((row) => row.ok !== false),
      pages: pages.length,
      okCount: parsed.metas[0]?.ok_count ?? pages.filter((page) => page.verdict !== 'Error').length
    },
    pages,
    content: body.text,
    contentChars: body.chars,
    contentTruncated: body.truncated
  }
}

export function normalizeCrawl(result, context) {
  const parsed = parseToolResult(result)
  const debug = asArray(debugOf(parsed.meta, 'crawl'))
  const body = cut(parsed.body, Math.max(CONTENT_CAP, 60_000))
  return {
    kind: 'crawl',
    url: context.url,
    args: context.args,
    status: 'ok',
    wallMs: context.wallMs,
    meta: { pages: debug[0]?.pages?.length ?? null, job: debug[0]?.job ?? null },
    pages: (debug[0]?.pages ?? []).map((page) => ({
      url: page.url ?? '', status: page.status ?? null, chars: page.chars ?? null,
      verdict: page.verdict ?? null, elapsedMs: page.elapsed_ms ?? null
    })),
    content: body.text,
    contentChars: body.chars,
    contentTruncated: body.truncated
  }
}

export function normalizeShot(result, context) {
  const parsed = parseToolResult(result)
  const image = parsed.images[0]
  return {
    kind: 'shot',
    url: context.url,
    args: context.args,
    status: 'ok',
    wallMs: context.wallMs,
    meta: parsed.metas[0] ?? {},
    image: image ? { mimeType: image.mimeType, bytes: Math.round((image.data?.length ?? 0) * 0.75) } : null,
    content: parsed.body ? cut(parsed.body).text : '',
    contentChars: 0,
    contentTruncated: false
  }
}

export function normalizeTool(name, result, context) {
  switch (name) {
    case 'web_search': return normalizeSearch(result, context)
    case 'web_fetch': return normalizeFetch(result, context)
    case 'web_crawl': return normalizeCrawl(result, context)
    case 'web_screenshot': return normalizeShot(result, context)
    default: throw new Error(`unknown tool ${name}`)
  }
}

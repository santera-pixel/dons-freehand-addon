// Offline checks: normalization, ledger lifecycle, panel rendering.
// No network and no donsetch binary required.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeSearch, normalizeFetch } from '../lib/normalize.mjs'

const text = (value) => ({ type: 'text', text: value })

function searchResult() {
  const meta = {
    ok: true,
    provider: 'keyless',
    results: [{ rank: 1, url: 'https://a.test', source_type: 'official' }]
  }
  return {
    content: [text('[meta] ' + JSON.stringify(meta) + '\n\n'), text('# Search results\n1. A')],
    _meta: {
      'com.donsetch/search-debug': {
        intent: 'Web', provider: 'keyless', cached: false, confidence: 'high', elapsed_ms: 120,
        engines: [
          { engine: 'alpha', status: 'ok', hits: 3, ms: 110, egress: 'direct' },
          { engine: 'beta', status: 'not-asked', hits: 0, ms: 0 },
          { engine: 'gamma', status: 'blocked', hits: 0, ms: 90 }
        ],
        results: [{ title: 'A', url: 'https://a.test', snippet: 'aa', score: 1.5, consensus: 2, engines: ['alpha'] }],
        answered_sources: 1
      }
    }
  }
}

test('search normalization keeps engines, results and body', () => {
  const run = normalizeSearch(searchResult(), { query: 'q', args: { query: 'q' }, wallMs: 150 })
  assert.equal(run.kind, 'search')
  assert.equal(run.query, 'q')
  assert.equal(run.engines.length, 3)
  assert.equal(run.engines[0].engine, 'alpha')
  assert.equal(run.engines[0].hits, 3)
  assert.equal(run.results[0].url, 'https://a.test')
  assert.equal(run.results[0].score, 1.5)
  assert.equal(run.meta.elapsedMs, 120)
  assert.match(run.content, /# Search results/)
  assert.equal(run.contentChars, run.content.length)
})

test('single fetch keeps page debug fields', () => {
  const result = {
    content: [text('[meta] {"ok":true}\n\n'), text('# Example')],
    _meta: {
      'com.donsetch/fetch-debug': {
        url: 'https://example.com/', status: 200, fetch: 'local', verdict: 'ContentOk',
        total_chars: 100, tokens_est: 25, elapsed_ms: 50, escalation: ['http', 'browser'], lang: 'en'
      }
    }
  }
  const run = normalizeFetch(result, { urls: ['https://example.com'], args: {}, wallMs: 60 })
  assert.equal(run.pages.length, 1)
  assert.equal(run.pages[0].status, 200)
  assert.equal(run.pages[0].chars, 100)
  assert.deepEqual(run.pages[0].escalation, ['http', 'browser'])
  assert.equal(run.pages[0].readStatus, null)
})

test('batch fetch gets one page per url', () => {
  const result = {
    content: [text('[meta] {"ok":true,"ok_count":2,"results":[{"url":"https://a.test","ok":true,"read_status":"partial","content_complete":false,"lang":"en"},{"url":"https://b.test","ok":true,"read_status":"content","content_complete":true,"lang":"de"}]}\n\n'), text('body')],
    _meta: {
      'com.donsetch/fetch-batch-debug': {
        count: 2,
        results: [
          { url: 'https://a.test', fetch: 'local', tokens_est: 10 },
          { url: 'https://b.test', fetch: 'browser', tokens_est: 20 }
        ]
      }
    }
  }
  const run = normalizeFetch(result, { urls: ['https://a.test', 'https://b.test'], args: {}, wallMs: 80 })
  assert.equal(run.pages.length, 2)
  assert.equal(run.pages[0].readStatus, 'partial')
  assert.equal(run.pages[0].complete, false)
  assert.equal(run.pages[1].fetch, 'browser')
  assert.equal(run.pages[1].complete, true)
  assert.equal(run.meta.okCount, 2)
})

// Ledger + panel run against a scratch home so the real ledger is untouched.
import { beginRun, finishRun, loadLedger } from '../lib/ledger.mjs'
import { panelState, renderHtml } from '../lib/panel.mjs'

process.env.DONS_HOME = mkdtempSync(join(tmpdir(), 'dons-test-'))
process.env.DONS_MAX_RUNS = '20'

test('ledger finalizes runs and flags stale ones as interrupted', () => {
  const first = beginRun({ kind: 'search', query: 'x' })
  finishRun(first.id, { status: 'ok', wallMs: 5, content: 'body' })
  const second = beginRun({ kind: 'fetch', urls: ['https://a.test'] })

  let ledger = loadLedger()
  assert.equal(ledger.runs.length, 2)
  assert.equal(ledger.runs[1].status, 'running')
  assert.equal(second.kind, 'fetch')

  const file = join(process.env.DONS_HOME, 'runs.json')
  const data = JSON.parse(readFileSync(file, 'utf8'))
  data.runs[1].at = '2020-01-01T00:00:00.000Z'
  writeFileSync(file, JSON.stringify(data))

  ledger = loadLedger()
  assert.equal(ledger.runs[1].status, 'interrupted')
  assert.match(ledger.runs[1].error, /stopped while this run was in flight/)
})

test('panel renders state with no placeholders left', () => {
  const state = panelState()
  assert.equal(state.counts.total, 2)
  const html = renderHtml(state, false)
  assert.match(html, /<title>dons studio<\/title>/)
  assert.ok(!html.includes('__STATE_JSON__'))
  assert.ok(!html.includes('__LIVE__'))
  assert.match(html, /"kind": ?"search"/)
})

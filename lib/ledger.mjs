// The run ledger: JSON on disk, newest last, bounded. A run is written as
// `running` before the tool call and finalized after, so a killed process
// leaves an honest trace instead of silence.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const LEDGER_VERSION = 1
const STALE_RUNNING_MS = 5 * 60_000

export function ledgerDir() {
  return process.env.DONS_HOME || join(homedir(), '.dons-harness')
}

export function ledgerPath() {
  return join(ledgerDir(), 'runs.json')
}

export function maxRuns() {
  const value = Number(process.env.DONS_MAX_RUNS ?? 200)
  return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 20), 1000) : 200
}

export function loadLedger() {
  const file = ledgerPath()
  if (!existsSync(file)) return { version: LEDGER_VERSION, runs: [] }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed?.version !== LEDGER_VERSION || !Array.isArray(parsed.runs)) {
      return { version: LEDGER_VERSION, runs: [] }
    }
    const now = Date.now()
    for (const run of parsed.runs) {
      if (run.status === 'running' && now - Date.parse(run.at) > STALE_RUNNING_MS) {
        run.status = 'interrupted'
        run.error = run.error || 'the process stopped while this run was in flight'
      }
    }
    return parsed
  } catch {
    return { version: LEDGER_VERSION, runs: [] }
  }
}

function save(ledger) {
  const dir = ledgerDir()
  mkdirSync(dir, { recursive: true })
  const file = ledgerPath()
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(ledger, null, 2))
  renameSync(temp, file)
  return file
}

export function newId() {
  const now = new Date()
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${stamp}-${Math.random().toString(16).slice(2, 6)}`
}

export function beginRun(partial) {
  const ledger = loadLedger()
  const run = {
    id: newId(),
    at: new Date().toISOString(),
    status: 'running',
    content: '',
    contentChars: 0,
    contentTruncated: false,
    ...partial
  }
  ledger.runs.push(run)
  ledger.runs = ledger.runs.slice(-maxRuns())
  save(ledger)
  return run
}

export function finishRun(id, patch) {
  const ledger = loadLedger()
  const index = ledger.runs.findIndex((run) => run.id === id)
  if (index === -1) return null
  ledger.runs[index] = { ...ledger.runs[index], ...patch, status: patch.status || 'ok' }
  save(ledger)
  return ledger.runs[index]
}

export function failRun(id, error) {
  return finishRun(id, { status: 'error', error: String(error?.message || error) })
}

export function getRun(id) {
  const { runs } = loadLedger()
  if (id === 'last') return runs[runs.length - 1] ?? null
  return runs.find((run) => run.id === id || run.id.startsWith(id)) ?? null
}

export function engineStats(limit = 50) {
  const { runs } = loadLedger()
  const relevant = runs.filter((run) => run.kind === 'search' && Array.isArray(run.engines)).slice(-limit)
  const byEngine = new Map()
  for (const run of relevant) {
    for (const engine of run.engines) {
      if (engine.status === 'not-asked') continue
      const row = byEngine.get(engine.engine) || {
        engine: engine.engine, asked: 0, answered: 0, empty: 0, blocked: 0,
        hits: 0, msTotal: 0, msSamples: 0, lastAt: null
      }
      row.asked += 1
      row.lastAt = run.at
      if (engine.hits > 0) { row.answered += 1; row.hits += engine.hits }
      else if (/block|wall|denied|fail|error/.test(engine.status)) row.blocked += 1
      else row.empty += 1
      if (engine.ms) { row.msTotal += engine.ms; row.msSamples += 1 }
      byEngine.set(engine.engine, row)
    }
  }
  return [...byEngine.values()]
    .map(({ msTotal, msSamples, ...row }) => ({ ...row, avgMs: msSamples ? Math.round(msTotal / msSamples) : null }))
    .sort((a, b) => b.answered - a.answered || b.hits - a.hits)
}

export function summary() {
  const { runs } = loadLedger()
  const counts = { total: runs.length, search: 0, fetch: 0, crawl: 0, shot: 0, links: 0, error: 0, interrupted: 0 }
  for (const run of runs) {
    if (counts[run.kind] !== undefined) counts[run.kind] += 1
    if (run.status === 'error') counts.error += 1
    if (run.status === 'interrupted') counts.interrupted += 1
  }
  return counts
}

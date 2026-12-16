// Resolve post/page URLs into direct media links without downloading any media.
// Built-in resolvers: Reddit (Arctic Shift API), X/Twitter (FxEmbed API), Bluesky
// (public AppView), direct CDN links and a plain-page HTML fallback. When
// gallery-dl or yt-dlp is installed, their link-only mode (-g) covers the rest.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const ARCTIC = 'https://arctic-shift.photon-reddit.com'
const FXEMBED = 'https://api.fxtwitter.com'
const BSKY = 'https://public.api.bsky.app/xrpc'

export const MEDIA_EXT = {
  '.gif': 'gif', '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.avif': 'image',
  '.mp4': 'video', '.m4v': 'video', '.webm': 'video', '.mov': 'video', '.mkv': 'video', '.avi': 'video',
  '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.aac': 'audio', '.ogg': 'audio', '.flac': 'audio', '.opus': 'audio'
}

function decodeEntities(value) {
  return String(value ?? '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#x2F;/gi, '/').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

function truncate(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? value.slice(0, max - 1) + '…' : value
}

function extOf(value) {
  try {
    const u = new URL(value)
    const path = u.pathname.toLowerCase()
    const dot = path.lastIndexOf('.')
    if (dot !== -1 && MEDIA_EXT[path.slice(dot)]) return path.slice(dot)
    const fmt = (u.searchParams.get('format') || '').toLowerCase()
    if (fmt && MEDIA_EXT['.' + fmt]) return '.' + fmt
  } catch {}
  return ''
}

export function mediaKindFromUrl(value) {
  const ext = extOf(value)
  return ext ? MEDIA_EXT[ext] : null
}

// ---- Reddit: Arctic Shift gives the post JSON (gallery_data + media_metadata) that reddit.com blocks ----

export function parseRedditUrl(value) {
  let u
  try { u = new URL(value) } catch { return null }
  if (!/(^|\.)(reddit\.com|redd\.it|redditmedia\.com)$/i.test(u.hostname)) return null
  if (/(^|\.)redd\.it$/i.test(u.hostname)) {
    const m = u.pathname.match(/^\/([a-z0-9]{5,8})(?:\/|$)/i)
    return m ? { kind: 'post', id: m[1] } : null
  }
  const share = u.pathname.match(/^(\/r\/[^/]+\/s\/[A-Za-z0-9]+)\/?$/)
  if (share) return { kind: 'share', path: share[1] }
  const post = u.pathname.match(/\/(?:comments|gallery)\/([a-z0-9]{5,8})(?:\/|$)/i)
  if (post) return { kind: 'post', id: post[1] }
  if (/^\/r\/[^/]+\/?$/i.test(u.pathname)) return { kind: 'subreddit', path: u.pathname }
  return null
}

export function itemsFromRedditPost(post) {
  const out = {
    title: post.title || '', author: post.author ? `u/${post.author}` : '',
    subreddit: post.subreddit ? `r/${post.subreddit}` : '', permalink: post.permalink || '',
    items: [], notes: []
  }
  const base = (post.media_metadata || post.gallery_data) ? post : (post.crosspost_parent_list?.[0] || post)
  const meta = base.media_metadata || {}
  const order = base.gallery_data?.items?.map((item) => item.media_id).filter((id) => meta[id]) || []
  const ids = order.length ? order : Object.keys(meta)
  for (const id of ids) {
    const m = meta[id]
    if (!m || m.status === 'failed') continue
    const s = m.s || {}
    const gif = m.e === 'AnimatedImage' || m.m === 'image/gif'
    const url = decodeEntities((gif ? (s.gif || s.u) : (s.u || s.gif)) || '')
    if (!url) continue
    out.items.push({ kind: gif ? 'gif' : (mediaKindFromUrl(url) || 'image'), url, width: s.x ?? null, height: s.y ?? null })
  }
  const rv = base.media?.reddit_video || base.secure_media?.reddit_video
  if (rv?.fallback_url) {
    out.items.push({
      kind: 'video', url: decodeEntities(rv.fallback_url), width: rv.width ?? null, height: rv.height ?? null,
      duration: rv.duration != null ? Math.round(rv.duration) : null, note: 'video only, no audio'
    })
    const stream = rv.hls_url || rv.dash_url
    if (stream) out.items.push({ kind: 'stream', url: decodeEntities(stream), note: 'HLS/DASH playlist with audio (needs a stream downloader)' })
  }
  const link = decodeEntities(base.url_overridden_by_dest || base.url || '')
  if (link) {
    const direct = mediaKindFromUrl(link)
    if (direct) {
      if (!out.items.some((item) => item.url === link)) out.items.push({ kind: direct, url: link })
    } else if (!out.items.length && !/reddit\.com\/(gallery|r\/)/i.test(link)) {
      out.items.push({ kind: 'link', url: link, note: 'external link in the post (not a media file)' })
    }
  }
  if (!out.items.length && post.is_self && post.selftext) out.notes.push('text post: no media, the body is selftext')
  return out
}

function shortLinkTarget(row) {
  if (!row) return null
  if (typeof row === 'string') row = { link: row }
  const all = [row.link, row.url, row.full_link, row.target, row.resolved, row.original_link, row.destination, ...Object.values(row)]
  for (const value of all) {
    if (typeof value !== 'string') continue
    const m = value.match(/\/(?:comments|gallery)\/([a-z0-9]{5,8})(?:\/|$|\?)/i)
    if (m) return m[1]
  }
  return null
}

// ---- X / Twitter: FxEmbed returns the post JSON with direct CDN links ----

export function parseXUrl(value) {
  let u
  try { u = new URL(value) } catch { return null }
  if (!/(^|\.)(x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|fixvx\.com)$/i.test(u.hostname)) return null
  const m = u.pathname.match(/\/status(?:es)?\/(\d+)/i)
  return m ? { id: m[1] } : null
}

export function itemsFromFxStatus(status) {
  const out = {
    title: truncate(status.text || '', 140),
    author: status.author?.screen_name ? `@${status.author.screen_name}` : (status.author?.name || ''),
    items: [], notes: []
  }
  for (const m of status.media?.all || []) {
    const formats = Array.isArray(m.formats) ? m.formats : []
    const bestMp4 = formats.filter((f) => f.container === 'mp4' && f.url).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0]
    const direct = /\.mp4(\?|$)/i.test(m.url || '')
    const url = direct ? m.url : (bestMp4?.url || m.url)
    if (!url) continue
    const type = m.type === 'gif' ? 'gif' : m.type === 'video' ? 'video' : 'image'
    const dims = String(url).match(/\/(\d{2,5})x(\d{2,5})\//)
    out.items.push({
      kind: type, url, width: dims ? Number(dims[1]) : (m.width ?? null), height: dims ? Number(dims[2]) : (m.height ?? null),
      duration: m.duration != null ? Math.round(m.duration * 10) / 10 : null,
      ...(type === 'gif' ? { note: 'GIF served as MP4' } : {})
    })
  }
  return out
}

// ---- Bluesky: the public AppView answers without any key ----

export function parseBlueskyUrl(value) {
  let u
  try { u = new URL(value) } catch { return null }
  if (!/(^|\.)bsky\.app$/i.test(u.hostname)) return null
  const m = u.pathname.match(/^\/profile\/([^/]+)\/post\/([a-z0-9]+)/i)
  if (!m) return null
  const handle = decodeURIComponent(m[1])
  return { handle, rkey: m[2], uri: `at://${handle}/app.bsky.feed.post/${m[2]}` }
}

export function itemsFromBlueskyPost(post) {
  const record = post?.record || {}
  const author = post?.author || {}
  const out = { title: truncate(record.text || '', 140), author: author.handle ? `@${author.handle}` : '', items: [], notes: [] }
  const collect = (embed) => {
    if (!embed) return
    const type = String(embed.$type || '')
    if (type.includes('recordWithMedia')) { collect(embed.media); return }
    if (type.includes('images') && Array.isArray(embed.images)) {
      for (const im of embed.images) out.items.push({
        kind: 'image', url: im.fullsize || im.thumb, width: im.aspectRatio?.width ?? null, height: im.aspectRatio?.height ?? null
      })
      return
    }
    if (type.includes('video')) {
      if (embed.playlist) out.items.push({ kind: 'stream', url: embed.playlist, note: 'HLS playlist (needs a stream downloader)' })
      if (embed.thumbnail) out.items.push({ kind: 'image', url: embed.thumbnail, note: 'video thumbnail' })
      return
    }
    if (type.includes('external') && embed.external?.uri) {
      out.items.push({ kind: 'link', url: embed.external.uri, note: embed.external.title || 'external link' })
    }
  }
  collect(post?.embed)
  out.items = out.items.filter((item) => item.url)
  return out
}

// ---- plain HTML pages: og: tags and on-page media links ----

const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g

function attrsOf(tag) {
  const out = {}
  for (const m of String(tag).matchAll(ATTR_RE)) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')
  return out
}

export function extractHtmlMedia(html, baseUrl) {
  const items = []
  const seen = new Set()
  const add = (raw, kind, note) => {
    const value = String(raw ?? '').trim()
    if (!value || /^(data:|javascript:|mailto:|#)/i.test(value)) return
    let abs
    try { abs = new URL(value, baseUrl).toString() } catch { return }
    if (seen.has(abs)) return
    const k = kind || mediaKindFromUrl(abs)
    if (!k) return
    seen.add(abs)
    items.push({ kind: k, url: abs, ...(note ? { note } : {}) })
  }
  for (const m of String(html).matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrsOf(m[0])
    const key = (a.property || a.name || '').toLowerCase()
    const content = a.content || ''
    if (!content) continue
    if (['og:video', 'og:video:url', 'og:video:secure_url', 'twitter:player:stream'].includes(key)) add(content, 'video', 'og:video')
    else if (['og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image'].includes(key)) add(content, null, 'og:image')
  }
  for (const m of String(html).matchAll(/<(?:video|source|audio)\b[^>]*>/gi)) {
    const src = attrsOf(m[0]).src || ''
    if (src) add(src, null, 'page media')
  }
  const linkRe = /(?:href|src)\s*=\s*["']([^"']+\.(?:gif|mp4|webm|m4v|mov|png|jpe?g|webp|avif|mp3|wav|m4a|ogg|flac|opus)(?:\?[^"']*)?)["']/gi
  for (const m of String(html).matchAll(linkRe)) add(m[1], null, 'page link')
  return items.slice(0, 24)
}

// ---- optional gallery-dl / yt-dlp link-only pass-through (-g prints URLs, downloads nothing) ----

function findTool(name, envName) {
  const fromEnv = process.env[envName]
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const exts = process.platform === 'win32' ? ['.exe', ''] : ['']
  for (const dir of (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':')) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function runTool(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try { child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch (error) { resolve({ ok: false, out: '', err: error.message }); return }
    let out = ''
    let err = ''
    const timer = setTimeout(() => { try { child.kill() } catch {} }, timeoutMs)
    child.stdout.on('data', (chunk) => { if (out.length < 4_000_000) out += chunk })
    child.stderr.on('data', (chunk) => { if (err.length < 20_000) err += chunk })
    child.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, out: '', err: error.message }) })
    child.on('close', (code) => {
      clearTimeout(timer)
      const tail = err.trim().split(/\r?\n/).filter(Boolean).pop() || ''
      resolve({ ok: code === 0, out, err: tail })
    })
  })
}

async function resolveExternal(url, opts) {
  const attempts = []
  const tools = [
    { name: 'gallery-dl', env: 'DONS_GALLERY_DL', args: ['-g', url] },
    { name: 'yt-dlp', env: 'DONS_YTDLP', args: ['-g', '--no-warnings', '--no-playlist', url] }
  ]
  for (const tool of tools) {
    const bin = findTool(tool.name, tool.env)
    if (!bin) continue
    const res = await runTool(bin, tool.args, Math.max(10_000, opts.timeoutMs * 2))
    const urls = String(res.out || '').split(/\r?\n/).map((line) => line.trim()).filter((line) => /^https?:\/\//i.test(line))
    if (res.ok && urls.length) {
      const items = urls.slice(0, 40).map((u) => (u.toLowerCase().includes('.m3u8')
        ? { kind: 'stream', url: u, note: 'HLS playlist (needs a stream downloader)' }
        : { kind: mediaKindFromUrl(u) || 'video', url: u }))
      return { ok: true, source: tool.name, items }
    }
    attempts.push(`${tool.name}: ${res.err || 'no links'}`)
  }
  return { ok: false, attempts }
}

// ---- orchestration ----

// Arctic Shift answers 422 "Timeout. Maybe slow down a bit" under load (and gateways 429/5xx);
// a longer backoff clears it.
async function getResponse(fetchImpl, url, opts, accept) {
  const delays = [600, 1500, 4000, 8000]
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'user-agent': opts.userAgent, accept },
      signal: AbortSignal.timeout(opts.timeoutMs)
    })
    if (res.ok) return res
    let detail = ''
    try {
      const body = await res.text()
      try { const parsed = JSON.parse(body); detail = parsed?.error || parsed?.message || '' } catch { detail = body.slice(0, 80) }
    } catch {}
    const transient = res.status === 422 || res.status === 429 || (res.status >= 500 && res.status <= 504)
    if (!transient || attempt >= delays.length) {
      throw new Error('HTTP ' + res.status + (detail ? ': ' + String(detail).replace(/\s+/g, ' ').slice(0, 80) : ''))
    }
    await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
  }
}

async function getJson(fetchImpl, url, opts) {
  return (await getResponse(fetchImpl, url, opts, 'application/json')).json()
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const index = next++
      out[index] = await fn(list[index], index)
    }
  })
  await Promise.all(workers)
  return out
}

export async function resolveLinks(urls, options = {}) {
  const started = Date.now()
  const opts = {
    timeoutMs: options.timeoutMs ?? 20_000,
    external: options.external !== false,
    fetchImpl: options.fetchImpl || globalThis.fetch,
    userAgent: options.userAgent || UA
  }
  const plans = urls.map((raw) => {
    const input = String(raw).trim()
    const reddit = parseRedditUrl(input)
    if (reddit) return { input, route: 'reddit', ...reddit }
    const x = parseXUrl(input)
    if (x) return { input, route: 'x', ...x }
    const bsky = parseBlueskyUrl(input)
    if (bsky) return { input, route: 'bluesky', ...bsky }
    const direct = mediaKindFromUrl(input)
    if (direct) return { input, route: 'direct', mediaKind: direct }
    return { input, route: 'page' }
  })

  // Reddit: one Arctic Shift request covers every post id in this call.
  const redditIds = [...new Set(plans.filter((p) => p.route === 'reddit' && p.kind === 'post').map((p) => p.id.toLowerCase()))]
  const redditPosts = new Map()
  let redditError = null
  if (redditIds.length) {
    try {
      const body = await getJson(opts.fetchImpl, `${ARCTIC}/api/posts/ids?ids=${redditIds.join(',')}`, opts)
      for (const post of Array.isArray(body?.data) ? body.data : []) {
        if (post?.id) redditPosts.set(String(post.id).toLowerCase(), post)
      }
    } catch (error) {
      redditError = `Arctic Shift: ${error.message}`
    }
  }

  const results = await mapLimit(plans, 4, async (plan) => {
    const t0 = Date.now()
    const done = (result) => ({ input: plan.input, ms: Date.now() - t0, ...result })
    try {
      if (plan.route === 'reddit') {
        if (plan.kind === 'subreddit') return done({ ok: false, source: 'reddit', error: 'That is a subreddit, not a post; give a post URL (/comments/<id> or /gallery/<id>).' })
        let id = plan.kind === 'post' ? plan.id : null
        if (!id) {
          try {
            const body = await getJson(opts.fetchImpl, `${ARCTIC}/api/short_links?paths=${encodeURIComponent(plan.path)}`, opts)
            id = shortLinkTarget(Array.isArray(body?.data) ? body.data[0] : null)
          } catch (error) { return done({ ok: false, source: 'reddit', error: `Arctic Shift: ${error.message}` }) }
          if (!id) return done({ ok: false, source: 'reddit', error: 'Could not expand that share link; copy the post URL from the address bar (/comments/<id>).' })
        }
        if (redditError) return done({ ok: false, source: 'reddit', error: redditError })
        const post = redditPosts.get(String(id).toLowerCase())
        if (!post) return done({ ok: false, source: 'reddit', id, error: 'post not found in the Arctic Shift archive (too new, deleted, or private)' })
        const parsed = itemsFromRedditPost(post)
        const real = parsed.items.filter((item) => item.kind !== 'link')
        return done({
          ok: real.length > 0, source: 'reddit', id, title: parsed.title, author: parsed.author,
          subreddit: parsed.subreddit, permalink: parsed.permalink, items: parsed.items, notes: parsed.notes,
          ...(real.length ? {} : { error: parsed.notes[0] || 'no media in this post' })
        })
      }
      if (plan.route === 'x') {
        let body
        try {
          body = await getJson(opts.fetchImpl, `${FXEMBED}/2/status/${plan.id}`, opts)
        } catch (error) { return done({ ok: false, source: 'x', id: plan.id, error: `FxEmbed: ${error.message}` }) }
        const status = body?.status
        if (!status) return done({ ok: false, source: 'x', id: plan.id, error: truncate(body?.message || 'post not found', 120) })
        const parsed = itemsFromFxStatus(status)
        return done({
          ok: parsed.items.length > 0, source: 'x', id: plan.id, title: parsed.title, author: parsed.author,
          items: parsed.items, ...(parsed.items.length ? {} : { error: 'no media in this post' })
        })
      }
      if (plan.route === 'bluesky') {
        let body
        try {
          body = await getJson(opts.fetchImpl, `${BSKY}/app.bsky.feed.getPostThread?uri=${encodeURIComponent(plan.uri)}&depth=0`, opts)
        } catch (error) { return done({ ok: false, source: 'bluesky', error: `Bluesky: ${error.message}` }) }
        const post = body?.thread?.post
        if (!post) return done({ ok: false, source: 'bluesky', error: truncate(body?.message || 'post not found', 120) })
        const parsed = itemsFromBlueskyPost(post)
        const real = parsed.items.filter((item) => item.kind !== 'link')
        return done({
          ok: real.length > 0, source: 'bluesky', id: plan.rkey, title: parsed.title, author: parsed.author,
          items: parsed.items, ...(real.length ? {} : { error: 'no media in this post' })
        })
      }
      if (plan.route === 'direct') {
        return done({ ok: true, source: 'direct', items: [{ kind: plan.mediaKind, url: plan.input }] })
      }
      // Any other page: read its HTML for og: tags and on-page media links, then try external tools.
      let pageError = null
      try {
        const res = await getResponse(opts.fetchImpl, plan.input, opts, 'text/html,application/xhtml+xml')
        const ctype = (res.headers.get('content-type') || '').toLowerCase()
        const html = (await res.text()).slice(0, 2_000_000)
        if (ctype && !/html|xml/.test(ctype)) pageError = `the page is ${ctype.split(';')[0]}, not HTML`
        else {
          const items = extractHtmlMedia(html, res.url || plan.input)
          if (items.some((item) => item.kind !== 'link')) return done({ ok: true, source: 'page', items })
          pageError = 'no media found on the page'
        }
      } catch (error) { pageError = `page fetch: ${error.message}` }
      if (opts.external) {
        const ext = await resolveExternal(plan.input, opts)
        if (ext.ok) return done({ ok: true, source: ext.source, items: ext.items })
        if (ext.attempts?.length) pageError += ` (${ext.attempts.join('; ')})`
      }
      return done({ ok: false, source: 'page', error: pageError || 'no media found' })
    } catch (error) {
      return done({ ok: false, source: plan.route, error: error?.message || String(error) })
    }
  })

  return { wallMs: Date.now() - started, results }
}

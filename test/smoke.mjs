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

// ---- link resolver (offline, with a fake fetch) ----
import {
  parseRedditUrl, parseXUrl, parseBlueskyUrl, mediaKindFromUrl,
  itemsFromRedditPost, itemsFromFxStatus, itemsFromBlueskyPost, extractHtmlMedia, resolveLinks
} from '../lib/links.mjs'

test('link resolver recognises reddit, x, bluesky and direct URLs', () => {
  assert.deepEqual(parseRedditUrl('https://www.reddit.com/r/accelerate/comments/1ykh37x/astra_63_pixel_art_showcase_using_pixel_rabbit/'), { kind: 'post', id: '1ykh37x' })
  assert.deepEqual(parseRedditUrl('https://reddit.com/gallery/1ykh37x'), { kind: 'post', id: '1ykh37x' })
  assert.deepEqual(parseRedditUrl('https://redd.it/1ykh37x'), { kind: 'post', id: '1ykh37x' })
  assert.equal(parseRedditUrl('https://www.reddit.com/r/accelerate/').kind, 'subreddit')
  assert.equal(parseRedditUrl('https://www.reddit.com/r/accelerate/s/AbC123').kind, 'share')
  assert.deepEqual(parseXUrl('https://x.com/NASA/status/2132163081526493577?s=20'), { id: '2132163081526493577' })
  assert.deepEqual(parseXUrl('https://twitter.com/i/web/status/2132163081526493577'), { id: '2132163081526493577' })
  assert.equal(parseXUrl('https://x.com/NASA'), null)
  assert.deepEqual(parseBlueskyUrl('https://bsky.app/profile/bsky.app/post/3k2abc'), { handle: 'bsky.app', rkey: '3k2abc', uri: 'at://bsky.app/app.bsky.feed.post/3k2abc' })
  assert.equal(mediaKindFromUrl('https://i.redd.it/u5pspbq99h7i1.gif'), 'gif')
  assert.equal(mediaKindFromUrl('https://pbs.twimg.com/media/HZnO8h3WAAEKBSk.jpg?name=orig'), 'image')
  assert.equal(mediaKindFromUrl('https://pbs.twimg.com/media/XYZ?format=jpg&name=orig'), 'image')
  assert.equal(mediaKindFromUrl('https://example.com/page'), null)
})

test('reddit gallery posts map gallery_data order to i.redd.it links', () => {
  const post = {
    id: '1ykh37x', title: 'Astra 6.3 pixel art showcase using pixel rabbit', author: 'CommentBig3066', subreddit: 'accelerate',
    permalink: '/r/accelerate/comments/1ykh37x/astra_63_pixel_art_showcase_using_pixel_rabbit/',
    url: 'https://www.reddit.com/gallery/1ykh37x', is_gallery: true,
    gallery_data: { items: [{ media_id: 'b' }, { media_id: 'a' }] },
    media_metadata: {
      a: { status: 'valid', e: 'AnimatedImage', m: 'image/gif', s: { gif: 'https://i.redd.it/a.gif', x: 960, y: 540 } },
      b: { status: 'valid', e: 'AnimatedImage', m: 'image/gif', s: { gif: 'https://i.redd.it/b.gif', x: 768, y: 1024 } },
      c: { status: 'failed' }
    }
  }
  const parsed = itemsFromRedditPost(post)
  assert.equal(parsed.author, 'u/CommentBig3066')
  assert.equal(parsed.subreddit, 'r/accelerate')
  assert.deepEqual(parsed.items, [
    { kind: 'gif', url: 'https://i.redd.it/b.gif', width: 768, height: 1024 },
    { kind: 'gif', url: 'https://i.redd.it/a.gif', width: 960, height: 540 }
  ])
})

test('reddit video, image link and crosspost posts produce direct links', () => {
  const video = itemsFromRedditPost({ id: 'v1', url: 'https://v.redd.it/abc', is_video: true, media: { reddit_video: { fallback_url: 'https://v.redd.it/abc/DASH_720.mp4?source=fallback', hls_url: 'https://v.redd.it/abc/HLSPlaylist.m3u8', width: 1280, height: 720, duration: 12.5 } } })
  assert.equal(video.items[0].kind, 'video')
  assert.ok(video.items[0].url.includes('DASH_720.mp4'))
  assert.equal(video.items[0].note, 'video only, no audio')
  assert.equal(video.items[1].kind, 'stream')
  const image = itemsFromRedditPost({ id: 'i1', url: 'https://i.redd.it/x.png', post_hint: 'image' })
  assert.deepEqual(image.items, [{ kind: 'image', url: 'https://i.redd.it/x.png' }])
  const cross = itemsFromRedditPost({ id: 'c1', title: 'cross', url: 'https://www.reddit.com/r/accelerate/comments/1ykh37x/x/', crosspost_parent_list: [{ media_metadata: { m: { status: 'valid', e: 'Image', m: 'image/jpeg', s: { u: 'https://preview.redd.it/x.jpg?width=10&amp;format=pjpg', x: 10, y: 20 } } } }] })
  assert.equal(cross.items.length, 1)
  assert.equal(cross.items[0].url, 'https://preview.redd.it/x.jpg?width=10&format=pjpg')
})

test('x posts map FxEmbed media to photos, videos and gifs', () => {
  const status = {
    text: 'hello', author: { screen_name: 'NASA' },
    media: { all: [
      { type: 'photo', url: 'https://pbs.twimg.com/media/a.jpg?name=orig', width: 1280, height: 853 },
      { type: 'video', url: 'https://video.twimg.com/amplify_video/1/vid/avc1/1920x1080/x.mp4?tag=16', width: 720, height: 405, duration: 71.716,
        formats: [{ container: 'mp4', bitrate: 288000, url: 'https://video.twimg.com/amplify_video/1/vid/avc1/480x270/sd.mp4' }] },
      { type: 'gif', url: 'https://video.twimg.com/tweet_video/g.mp4', width: 400, height: 300 }
    ] }
  }
  const parsed = itemsFromFxStatus(status)
  assert.equal(parsed.author, '@NASA')
  assert.equal(parsed.items.length, 3)
  assert.deepEqual(parsed.items[0], { kind: 'image', url: 'https://pbs.twimg.com/media/a.jpg?name=orig', width: 1280, height: 853, duration: null })
  assert.equal(parsed.items[1].kind, 'video')
  assert.equal(parsed.items[1].width, 1920)
  assert.equal(parsed.items[1].height, 1080)
  assert.equal(parsed.items[1].url, status.media.all[1].url)
  assert.equal(parsed.items[2].kind, 'gif')
  assert.equal(parsed.items[2].note, 'GIF served as MP4')
})

test('bluesky posts map images, video playlists and external links', () => {
  const post = {
    author: { handle: 'alice.test' }, record: { text: 'pics' },
    embed: { $type: 'app.bsky.embed.images#view', images: [{ fullsize: 'https://cdn.bsky.app/img/1.jpg', aspectRatio: { width: 4, height: 3 } }] }
  }
  assert.deepEqual(itemsFromBlueskyPost(post).items, [{ kind: 'image', url: 'https://cdn.bsky.app/img/1.jpg', width: 4, height: 3 }])
  const video = itemsFromBlueskyPost({ author: { handle: 'alice.test' }, record: { text: 'clip' }, embed: { $type: 'app.bsky.embed.video#view', playlist: 'https://video.bsky.app/watch/x/playlist.m3u8', thumbnail: 'https://cdn.bsky.app/thumb.jpg' } })
  assert.equal(video.items[0].kind, 'stream')
  assert.equal(video.items[1].kind, 'image')
})

test('plain pages yield og: tags and on-page media links', () => {
  const html = '<html><head><meta property="og:image" content="/img/cover.png"><meta content="https://cdn.test/clip.mp4" property="og:video"></head><body><img src="a.jpg"><video src="/v/demo.webm"></video><a href="big.gif">gif</a><script src="app.js"></script></body></html>'
  const items = extractHtmlMedia(html, 'https://site.test/post/1')
  assert.deepEqual(items.map((i) => i.url), [
    'https://site.test/img/cover.png', 'https://cdn.test/clip.mp4', 'https://site.test/v/demo.webm',
    'https://site.test/post/a.jpg', 'https://site.test/post/big.gif'
  ])
  assert.equal(items[1].kind, 'video')
  assert.equal(items[4].kind, 'gif')
})

const jsonRes = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
const htmlRes = (text, ctype) => new Response(text, { status: 200, headers: { 'content-type': ctype } })

test('resolveLinks batches reddit ids and routes x, direct and page urls', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    const u = String(url)
    calls.push(u)
    if (u.includes('arctic-shift') && u.includes('/api/posts/ids')) {
      return jsonRes({ data: [
        { id: 'aaa111', title: 'Post A', author: 'bob', subreddit: 'test', url: 'https://www.reddit.com/gallery/aaa111', gallery_data: { items: [{ media_id: 'm1' }] }, media_metadata: { m1: { status: 'valid', e: 'AnimatedImage', m: 'image/gif', s: { gif: 'https://i.redd.it/m1.gif', x: 10, y: 20 } } } },
        { id: 'bbb222', title: 'Post B', author: 'eve', subreddit: 'test', url: 'https://i.redd.it/pic.png' }
      ] })
    }
    if (u.includes('api.fxtwitter.com/2/status/123')) {
      return jsonRes({ code: 200, status: { text: 'hi', author: { screen_name: 'someone' }, media: { all: [{ type: 'photo', url: 'https://pbs.twimg.com/media/p.jpg?name=orig', width: 100, height: 50 }] } } })
    }
    if (u.includes('empty.test')) return htmlRes('<html><head><title>no media</title></head><body>nothing</body></html>', 'text/html')
    throw new Error('unexpected ' + url)
  }
  const { results } = await resolveLinks([
    'https://www.reddit.com/r/test/comments/aaa111/post_a/',
    'https://www.reddit.com/r/test/comments/bbb222/post_b/',
    'https://x.com/someone/status/123',
    'https://i.redd.it/direct.webp',
    'https://empty.test/page'
  ], { fetchImpl, external: false })
  assert.equal(results.length, 5)
  assert.equal(results[0].source, 'reddit')
  assert.equal(results[0].ok, true)
  assert.equal(results[0].items[0].url, 'https://i.redd.it/m1.gif')
  assert.equal(results[1].items[0].url, 'https://i.redd.it/pic.png')
  assert.equal(results[2].source, 'x')
  assert.equal(results[2].items[0].kind, 'image')
  assert.equal(results[3].source, 'direct')
  assert.equal(results[3].items[0].kind, 'image')
  assert.equal(results[4].ok, false)
  assert.match(results[4].error, /no media/)
  const arcticCalls = calls.filter((c) => c.includes('/api/posts/ids'))
  assert.equal(arcticCalls.length, 1)
  assert.match(arcticCalls[0], /ids=aaa111,bbb222/)
})

test('a transient 422 from the archive is retried', async () => {
  let hits = 0
  const fetchImpl = async () => {
    hits += 1
    if (hits === 1) return new Response('busy', { status: 422 })
    return jsonRes({ data: [{ id: 'ccc333', title: 'C', url: 'https://i.redd.it/c.jpg' }] })
  }
  const { results } = await resolveLinks(['https://redd.it/ccc333'], { fetchImpl, external: false })
  assert.equal(hits, 2)
  assert.equal(results[0].ok, true)
  assert.equal(results[0].items[0].url, 'https://i.redd.it/c.jpg')
})

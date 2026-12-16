# dons — FreeHand add-on

Web research studio for a bash-only harness: search, fetch, crawl and screenshot through the
[donsetch](https://github.com/dondai44423/donsetch) MCP server, resolve post/page URLs into direct media
links, with every run written to a ledger and an HTML trace panel that shows engines, timings, pages and
returned markdown.

![The dons studio trace panel](docs/preview-search.png)

## What it wires into FreeHand

| Piece | Wired to |
|---|---|
| `dons` CLI | `~/.freehand/bin/dons` shim from the manifest's `bin` |
| Capability row | `dons` with its commands in every new session's `<capabilities>` block |
| Drawer view | `web/panel.js` registers the **dons studio** drawer tab and iframe onto `http://127.0.0.1:7878/` |
| Frame origin | `http://127.0.0.1:7878` declared in `addon.json` |

Runs, screenshots and the rendered panel live in `~/.dons-harness/` (override with `DONS_HOME`).

## Install

Requires FreeHand from the fork, Node 22+, and `donsetch` 5.x on PATH:

```powershell
npm install -g donsetch
freehand addons install https://github.com/santera-pixel/dons-freehand-addon
freehand addons env --install
freehand addons doctor dons
```

Restart FreeHand. The **dons studio** tab opens the panel service on port 7878; when it is down, the tab shows
a **Start dons studio** button (`freehand addons up dons` does the same from a terminal). To have the service
start at logon, run `powershell -ExecutionPolicy Bypass -File install-autostart.ps1` once from this folder.

## Use

```text
dons search "query" --intent image --max 6     web search with per-engine attribution
dons fetch URL                                 up to 12 URLs as markdown
dons crawl URL --mode map|run|plan             site crawl
dons shot URL --full-page                      screenshot to ~/.dons-harness/shots/
dons links URL...                              resolve post/page URLs into direct media links (no download)
dons runs | dons show last | dons engines      ledger and engine health
dons panel --serve                             live studio on http://127.0.0.1:7878
dons doctor                                    binary, runtime version, ledger path
```

`--json` on any tool command prints the full normalised run. `--intent web|code|paper|news|entity|image`.
The module's own [README](README.md) documents every flag.

### Direct media links (`dons links`)

Turns a post or page URL into the direct CDN links of the images, GIFs, videos and audio on it — link-only,
nothing is downloaded — so a media link can be handed straight to the senses capability
(`senses watch "<link>"`).

| Source | Resolver | Notes |
|---|---|---|
| Reddit posts, galleries, GIFs, v.redd.it | [Arctic Shift](https://arctic-shift.photon-reddit.com) API | Works where reddit.com blocks the machine; many Reddit URLs in one call share one request; `/r/x/s/…` share links are expanded when the archive knows them |
| X / Twitter posts | [FxEmbed](https://github.com/FxEmbed/FxEmbed) API (`api.fxtwitter.com/2/status/<id>`) | photos (`?name=orig`), GIFs and videos (best MP4) with real dimensions |
| Bluesky posts | public AppView (`getPostThread`) | images; video playlists are listed as `stream` (HLS) |
| direct media links | — | passed through with their kind |
| any other page | built-in HTML scan | `og:video` / `og:image`, `<video>`/`<source>`/`<audio src>`, links ending in a media extension |
| the rest | optional `gallery-dl -g` / `yt-dlp -g` | used only when installed (or `DONS_GALLERY_DL` / `DONS_YTDLP` point at them); `--no-external` skips |

```text
dons links https://www.reddit.com/r/accelerate/comments/1ykh37x/...
  [reddit] 1ykh37x · Astra 6.3 pixel art showcase using pixel rabbit · u/CommentBig3066 · r/accelerate
     1  gif    768×1024    https://i.redd.it/2xstvol49h7i1.gif
     ...
dons links URL --json     full record (also ledgered as kind `links`, shown in the studio panel)
```

## Files

| File | Purpose |
|---|---|
| `addon.json` | manifest: CLI, capability row, drawer view, frame origin |
| `addon.py` | status and start routes for the studio service (port 7878) |
| `install-autostart.ps1`, `dons-startup.vbs` | optional logon startup helper |
| `bin/dons.mjs`, `lib/` | CLI, MCP stdio client, normaliser, ledger, panel server, media-link resolver (`lib/links.mjs`) |
| `web/` | drawer view script and small layout tweaks |
| `docs/` | studio screenshots and notes |
| `test/` | smoke tests (`node --test test/smoke.mjs`) |

Remove with `freehand addons remove dons`. MIT licensed.

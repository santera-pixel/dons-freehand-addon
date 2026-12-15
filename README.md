# dons — FreeHand add-on

Web research studio for a bash-only harness: search, fetch, crawl and screenshot through the
[donsetch](https://github.com/dondai44423/donsetch) MCP server, with every run written to a ledger and an HTML
trace panel that shows engines, timings, pages and returned markdown.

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
dons runs | dons show last | dons engines      ledger and engine health
dons panel --serve                             live studio on http://127.0.0.1:7878
dons doctor                                    binary, runtime version, ledger path
```

`--json` on any tool command prints the full normalised run. `--intent web|code|paper|news|entity|image`.
The module's own [README](README.md) documents every flag.

## Files

| File | Purpose |
|---|---|
| `addon.json` | manifest: CLI, capability row, drawer view, frame origin |
| `addon.py` | status and start routes for the studio service (port 7878) |
| `install-autostart.ps1`, `dons-startup.vbs` | optional logon startup helper |
| `bin/dons.mjs`, `lib/` | CLI, MCP stdio client, normaliser, ledger, panel server |
| `web/` | drawer view script and small layout tweaks |
| `docs/` | studio screenshots and notes |
| `test/` | smoke tests (`node --test test/smoke.mjs`) |

Remove with `freehand addons remove dons`. MIT licensed.

// dons studio in FreeHand's drawer: an iframe onto the local dons panel service (127.0.0.1:7878) with an
// address bar, so a panel on another port can still be opened. Nothing is fetched unless the person loads it.
(() => {
  "use strict";
  if (window.freehandDonsAddon) return;
  window.freehandDonsAddon = true;
  const zh = () => document.documentElement.lang === "zh-CN";
  const tr = (en, cn) => (zh() && cn ? cn : en);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const DEFAULT = "http://127.0.0.1:7878/";

  // The old harness kept this key with JSON.stringify, so a value saved before the add-on reads as "http://…".
  function savedURL() {
    let raw = null;
    try { raw = localStorage.getItem("freehand.donsURL"); } catch (e) { return DEFAULT; }
    if (!raw) return DEFAULT;
    let value = String(raw).trim();
    if (value.startsWith('"')) {
      try { const parsed = JSON.parse(value); if (typeof parsed === "string") value = parsed.trim(); } catch (e) { /* keep raw */ }
    }
    return value || DEFAULT;
  }

  async function render(body) {
    const saved = savedURL();
    const frame = el("iframe", "dev-preview");
    frame.title = "dons studio";
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox");
    frame.referrerPolicy = "no-referrer";
    const stage = el("div", "preview-stage");
    stage.append(frame);
    const problem = el("p", "preview-problem");
    const address = el("input", "preview-address");
    address.type = "text";
    address.value = saved;
    address.spellcheck = false;
    address.setAttribute("aria-label", "dons panel URL");
    const again = el("button", "icon");
    again.type = "button";
    again.title = tr("Load again", "重新加载");
    again.setAttribute("aria-label", again.title);
    if (typeof icon === "function") again.append(icon("refresh"));
    else again.textContent = "↻";
    const external = el("button", "icon");
    external.type = "button";
    external.title = tr("Open in your browser", "在浏览器中打开");
    external.setAttribute("aria-label", external.title);
    if (typeof icon === "function") external.append(icon("external"));
    else external.textContent = "↗";
    external.addEventListener("click", () => window.open(frame.src, "_blank", "noopener,noreferrer"));

    const load = () => {
      try {
        const typed = address.value.trim() || DEFAULT;
        const next = new URL(typed.includes("://") ? typed : "http://" + typed);
        if (!["http:", "https:"].includes(next.protocol)) throw new Error(tr("Use an http(s) address.", "请使用 http(s) 地址。"));
        address.value = next.href;
        frame.src = next.href;
        try { localStorage.setItem("freehand.donsURL", next.href); } catch {}
        problem.textContent = tr("Reads ~/.dons-harness/runs.json. If this is blank, run `dons panel --serve` in a terminal.",
          "读取 ~/.dons-harness/runs.json。若此处为空白，请在终端运行 `dons panel --serve`。");
      } catch (error) { problem.textContent = error.message; }
    };
    const form = el("form", "preview-bar");
    form.append(again, address, external);
    form.addEventListener("submit", (event) => { event.preventDefault(); load(); });
    again.addEventListener("click", load);
    body.replaceChildren(form, stage, problem);
    load();
  }

  if (window.FreehandAddons) {
    window.FreehandAddons.registerPanel({ id: "dons", en: "dons studio", cn: "dons studio", render });
  }
})();

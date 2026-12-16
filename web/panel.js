// dons studio in FreeHand's drawer: an iframe onto the local studio service (127.0.0.1:7878) with an address bar,
// so a panel on another port can still be opened. When the studio service is down, the card offers to start it
// through FreeHand's add-on host (/api/addons/dons/start).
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
  const headers = () => ({ ...(window.freehandAuthHeaders ? window.freehandAuthHeaders() : {}), "Content-Type": "application/json" });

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

  const isStudio = (url) => {
    try {
      const u = new URL(url);
      return (u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.port === "7878";
    } catch (e) { return false; }
  };
  async function studioUp() {
    try {
      const r = await fetch("/api/addons/dons/status", { headers: headers() });
      // A server started before these add-on routes existed has no status route: load the frame as before.
      if (r.status === 404) return true;
      return r.ok && Boolean((await r.json()).up);
    } catch (e) { return true; }
  }

  async function render(body) {
    const saved = savedURL();
    const frame = el("iframe", "dev-preview");
    frame.title = "dons studio";
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox");
    frame.referrerPolicy = "no-referrer";
    const stage = el("div", "preview-stage dons-stage");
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
    if (typeof icon === "function") again.append(icon("refresh")); else again.textContent = "↻";
    const external = el("button", "icon");
    external.type = "button";
    external.title = tr("Open in your browser", "在浏览器中打开");
    external.setAttribute("aria-label", external.title);
    if (typeof icon === "function") external.append(icon("external")); else external.textContent = "↗";

    const offline = el("div", "dons-offline");
    offline.append(
      el("p", "dons-title", tr("dons studio is not running", "dons studio 尚未运行")),
      el("p", "", tr("The studio panel is a local service on this machine (port 7878): the run ledger, engine health and the pages dons fetched.",
        "dons studio 是本机的本地服务（端口 7878）：运行台账、引擎状态与抓取到的页面。")),
      el("p", "", tr("Start it here, or run `dons panel --serve` in a terminal.", "点击启动，或在终端运行 `dons panel --serve`。")));
    const dhint = el("p", "dons-hint", "");
    offline.append(dhint);
    const actions = el("div", "dons-actions");
    const start = el("button", "btn ink", tr("Start dons studio", "启动 dons studio"));
    start.type = "button";
    const retry = el("button", "btn", tr("Try again", "重试"));
    retry.type = "button";
    const open = el("button", "btn", tr("Open in your browser", "在浏览器中打开"));
    open.type = "button";
    open.addEventListener("click", () => window.open(frame.src || DEFAULT, "_blank", "noopener,noreferrer"));
    actions.append(start, retry, open);

    let current = DEFAULT;
    const load = async () => {
      let next;
      try {
        const typed = address.value.trim() || DEFAULT;
        next = new URL(typed.includes("://") ? typed : "http://" + typed);
        if (!["http:", "https:"].includes(next.protocol)) throw new Error(tr("Use an http(s) address.", "请使用 http(s) 地址。"));
      } catch (error) { problem.textContent = error.message; return; }
      address.value = next.href;
      try { localStorage.setItem("freehand.donsURL", next.href); } catch (e) { /* not kept */ }
      current = next.href;
      problem.textContent = tr("Reads ~/.dons-harness/runs.json. If this is blank, run `dons panel --serve` in a terminal.",
        "读取 ~/.dons-harness/runs.json。若此处为空白，请在终端运行 `dons panel --serve`。");
      if (isStudio(next) && !(await studioUp())) {
        stage.replaceChildren(offline, actions);
      } else {
        frame.src = next.href;
        stage.replaceChildren(frame);
      }
    };
    start.addEventListener("click", async () => {
      start.disabled = true;
      const label = start.textContent;
      start.textContent = tr("Starting…", "正在启动…");
      dhint.textContent = "";
      try {
        const r = await fetch("/api/addons/dons/start", { method: "POST", headers: headers(), body: "{}" });
        if (r.status === 404) { dhint.textContent = tr("Restart FreeHand once to load this button, or run `dons panel --serve`."); throw new Error("no start route"); }
        if (!r.ok) dhint.textContent = tr("Could not start dons studio (HTTP " + r.status + "). Run `dons panel --serve` in a terminal.");
        if (!r.ok) throw new Error(String(r.status));
        for (let i = 0; i < 12; i += 1) { await new Promise((done) => setTimeout(done, 400)); if (await studioUp()) break; }
        await load();
      } catch (e) { /* the card stays; Try again can be pressed */ }
      start.disabled = false;
      start.textContent = label;
    });
    retry.addEventListener("click", load);
    external.addEventListener("click", () => window.open(current || DEFAULT, "_blank", "noopener,noreferrer"));
    const form = el("form", "preview-bar");
    form.append(again, address, external);
    form.addEventListener("submit", (event) => { event.preventDefault(); load(); });
    again.addEventListener("click", load);
    body.replaceChildren(form, stage, problem);
    await load();
  }

  if (window.FreehandAddons) {
    window.FreehandAddons.registerPanel({ id: "dons", en: "dons studio", cn: "dons studio", render });
  }
})();

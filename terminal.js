/* InvenAlpha terminal. Trade hotel and air inventory like stocks; the optimiser runs live in a Web Worker (HiGHS WASM). */
{
const E = window.IAEngine;
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cr = (x, d = 2) => (x < 0 ? "−" : "") + "₹" + Math.abs(x / 1e7).toFixed(d) + " Cr";
const lk = x => (x < 0 ? "−" : "") + "₹" + Math.abs(x / 1e5).toFixed(1) + "L";
const inr = x => "₹" + Math.round(x).toLocaleString("en-IN");
const pc = (x, d = 1) => (x > 0 ? "+" : "") + (x * 100).toFixed(d) + "%";
const sgn = x => x >= 0 ? "up" : "dn";
const NAME = { GOA: "Goa", JAI: "Jaipur", KER: "Kerala", DXB: "Dubai", BKK: "Bangkok", SIN: "Singapore", DPS: "Bali", MLE: "Maldives", LHR: "London", CDG: "Paris" };
const nm = d => NAME[d] || d;
const MEM = {};
const store = { get(k, d) { try { const v = localStorage.getItem("iat_" + k); return v ? JSON.parse(v) : (k in MEM ? MEM[k] : d); } catch (e) { return k in MEM ? MEM[k] : d; } }, set(k, v) { MEM[k] = v; try { localStorage.setItem("iat_" + k, JSON.stringify(v)); } catch (e) {} } };

/* ---------- state ---------- */
const S = {
  M: null, ready: false, busy: false, custom: false,
  cfg: Object.assign({ budget: 30, lam: 0.5, stopOn: false, stop: -1.5, destCap: 25 }, store.get("cfg", {})),
  pos: store.get("pos", null), orders: store.get("orders", []),
  ai: null, aiPb: null, base: null, dest: "DXB", sku: null, swan: null, swanRes: null, front: null, dial: null
};
const saveCfg = () => store.set("cfg", S.cfg), savePos = () => { store.set("pos", S.pos); store.set("orders", S.orders.slice(-300)); };

/* ---------- solver backend: Web Worker, or the main thread where workers are blocked ---------- */
let call = null;
function workerBackend() {
  const W = new Worker("worker.js"); let seq = 0; const pend = new Map();
  W.onmessage = ({ data }) => { const p = pend.get(data.id); if (p) { pend.delete(data.id); data.ok ? p.res(data) : p.rej(new Error(data.error)); } };
  W.onerror = e => { pend.forEach(p => p.rej(new Error(e.message || "worker error"))); pend.clear(); };
  return (type, opts) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); W.postMessage({ id, type, opts }); });
}
function localBackend() {
  let highs = null, base = null;
  const load = src => new Promise((res, rej) => { const el = document.createElement("script"); el.src = src; el.onload = res; el.onerror = () => rej(new Error("could not load " + src)); document.head.append(el); });
  const mk = (edits, n) => ({ skus: base.skus.map(k => Object.assign({}, k, (edits || {})[k.id] || {})), D: base.D.map(r => r.slice(0, n)), P: base.P.map(r => r.slice(0, n)) });
  return async (type, opts) => {
    await new Promise(r => setTimeout(r, 40));
    if (type === "init") {
      if (!window.Module) await load("highs.js");
      if (!window.HIGHS_WASM_B64) await load("highs-wasm.js");
      const bin = Uint8Array.from(atob(window.HIGHS_WASM_B64), c => c.charCodeAt(0));
      highs = await window.Module({ instantiateWasm: (imports, ok) => { WebAssembly.instantiate(bin, imports).then(r => ok(r.instance, r.module)); return {}; } }); base = opts.market;
      return { ok: true, n: base.skus.length, S: base.S };
    }
    if (type === "custom") { base = opts.market; return { ok: true, n: base.skus.length, S: base.S }; }
    const n = Math.min(opts.S || 200, base.D[0].length), m = mk(opts.edits, n);
    const sh = (opts.shock && opts.shock !== "base") || opts.custom ? E.shock(m, opts.shock, opts.custom) : { D: m.D, P: m.P };
    if (type === "solve") { const r = await E.solve(highs, m, Object.assign({}, opts, { S: n, D: sh.D, P: sh.P })); return { ok: true, res: Object.assign(r, { S: n }), playbook: E.playbook(m, r.x, r.cost, r.v, sh.D, sh.P) }; }
    const cost = m.skus.map(k => k.cost), v = m.skus.map(k => E.salvage(k, k.cost));
    if (type === "evaluate") { const out = {}; for (const [nm2, x] of Object.entries(opts.plans)) out[nm2] = E.evaluate(x, cost, v, sh.D, sh.P); return { ok: true, res: out }; }
    if (type === "baselines") return { ok: true, res: E.baselines(m, opts.budget) };
    if (type === "replay") return { ok: true, res: E.replay(m, opts.x, cost, sh.D, sh.P) };
  };
}
const eng = (t, c) => { $("#eng").textContent = t; $("#dot").className = "dot " + (c || ""); };
const opts = x => Object.assign({ budget: S.cfg.budget * 1e7, lam: +S.cfg.lam, cvarLimit: S.cfg.stopOn ? -S.cfg.stop * 1e7 : null, destCap: S.cfg.destCap / 100, S: 200 }, x || {});

/* ---------- market analytics ---------- */
const idx = id => S.M.skus.findIndex(k => k.id === id);
const salv = k => E.salvage(k, k.cost);
function destStats() {
  const out = {};
  const ds = [...new Set(S.M.skus.map(k => k.dest))];
  ds.forEach(d => {
    const ks = S.M.skus.filter(k => k.dest === d), h = S.M.hist && S.M.hist[d];
    let mom = 0, spark = [];
    if (h) {
      const yr = Math.max(...h.y), cur = [], prev = [];
      h.y.forEach((y, i) => { if (y === yr && h.w[i] > h.w[h.w.length - 1] - 8) cur.push(h.si[i]); if (y === yr - 1 && h.w[i] > h.w[h.w.length - 1] - 8 && h.w[i] <= h.w[h.w.length - 1]) prev.push(h.si[i]); });
      const a = cur.reduce((x, y) => x + y, 0) / cur.length, b = prev.reduce((x, y) => x + y, 0) / prev.length; mom = b ? a / b - 1 : 0;
      spark = h.si.slice(-30);
    }
    const cost = ks.reduce((a, k) => a + k.cost, 0) / ks.length, mk = ks.reduce((a, k) => a + k.spot / k.cost - 1, 0) / ks.length;
    out[d] = { d, mom, spark, cost, mk, n: ks.length, lead: h ? h.lead : null, corr: h ? h.corr : null, sig: mom > 0.04 ? "BUY" : mom < -0.04 ? "AVOID" : "HOLD" };
  });
  return out;
}
function skuMetrics(i, q) {
  const k = S.M.skus[i], v = salv(k), D = S.M.D[i], P = S.M.P[i];
  const pr = D.map((d, s) => (P[s] - v) * Math.min(q, d) - (k.cost - v) * q);
  const mean = pr.reduce((a, b) => a + b, 0) / pr.length;
  return { mean, p5: E.quant(pr, 0.05), loss: pr.filter(x => x < 0).length / pr.length, capital: q * k.cost, maxLoss: q * (k.cost - v) };
}
function portfolio() {
  const n = S.M.skus.length, x = new Array(n).fill(0);
  Object.entries(S.pos || {}).forEach(([id, q]) => { const i = idx(id); if (i >= 0) x[i] = q; });
  const cost = S.M.skus.map(k => k.cost), v = S.M.skus.map(salv);
  return Object.assign({ x }, E.evaluate(x, cost, v, S.M.D, S.M.P));
}
const aiCall = id => { const r = S.aiPb && S.aiPb.find(p => p.id === id); return r ? { act: r.action.split(",")[0], qty: r.qty, txt: r.action, r } : null; };

/* ---------- svg ---------- */
const NS = "http://www.w3.org/2000/svg";
const se = (t, a, x) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); if (x != null) e.textContent = x; return e; };
function spark(vals, up) {
  if (!vals.length) return "";
  const lo = Math.min(...vals), hi = Math.max(...vals), w = 70, h = 26;
  const d = vals.map((v, i) => (i ? "L" : "M") + (i / (vals.length - 1) * w).toFixed(1) + " " + (h - 2 - (v - lo) / (hi - lo || 1) * (h - 4)).toFixed(1)).join(" ");
  return `<svg width="${w}" height="${h}" aria-hidden="true"><path d="${d}" fill="none" stroke="${up ? "#19C37D" : "#F0435A"}" stroke-width="1.6"/></svg>`;
}
function linechart(svg, xs, series, o = {}) {
  const Wd = svg.clientWidth || 700, H = o.h || 260; svg.setAttribute("viewBox", `0 0 ${Wd} ${H}`); svg.innerHTML = "";
  const m = { l: 64, r: 12, t: 12, b: 28 }, all = series.flatMap(s => s.v).filter(isFinite), lo = Math.min(0, ...all), hi = Math.max(...all, 1e-9) * 1.08;
  const xa = Math.min(...xs), xb = Math.max(...xs), X = v => m.l + (o.rev ? (xb - v) : (v - xa)) / (xb - xa || 1) * (Wd - m.l - m.r), Y = v => H - m.b - (v - lo) / (hi - lo || 1) * (H - m.t - m.b);
  for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4; svg.append(se("line", { x1: m.l, x2: Wd - m.r, y1: Y(v), y2: Y(v), stroke: Math.abs(v) < 1e-9 ? "#4B5B70" : "#1A2533" }), se("text", { x: m.l - 6, y: Y(v) + 4, "font-size": 11, "text-anchor": "end", fill: "#8D9BAE", "font-family": "JetBrains Mono,monospace" }, o.yf ? o.yf(v) : v.toFixed(1))); }
  const step = Math.ceil(xs.length / 10); xs.forEach((v, i) => { if (i % step === 0) svg.append(se("text", { x: X(v), y: H - 8, "font-size": 11, "text-anchor": "middle", fill: "#8D9BAE", "font-family": "JetBrains Mono,monospace" }, o.xf ? o.xf(v) : v)); });
  (o.vl || []).forEach(([v, t, c]) => svg.append(se("line", { x1: X(v), x2: X(v), y1: m.t, y2: H - m.b, stroke: c, "stroke-dasharray": "4 4" }), se("text", { x: X(v) + 4, y: m.t + 12, "font-size": 11, fill: c }, t)));
  series.forEach(s => { const pts = s.v.map((v, i) => [X(xs[i]), Y(v)]).filter(p => isFinite(p[1])); svg.append(se("path", { d: pts.map((p, i) => (i ? "L" : "M") + p[0] + " " + p[1]).join(" "), fill: "none", stroke: s.c, "stroke-width": s.w || 2.2, "stroke-dasharray": s.dash || "" })); if (s.dots) pts.forEach(p => svg.append(se("circle", { cx: p[0], cy: p[1], r: 3.2, fill: s.c }))); });
  return { X, Y };
}
function hist(svg, vals, marks) {
  const Wd = svg.clientWidth || 600, H = 200; svg.setAttribute("viewBox", `0 0 ${Wd} ${H}`); svg.innerHTML = "";
  const lo = Math.min(...vals), hi = Math.max(...vals), nb = 36, bw = (hi - lo) / nb || 1, c = new Array(nb).fill(0);
  vals.forEach(v => c[Math.min(nb - 1, Math.floor((v - lo) / bw))]++);
  const mx = Math.max(...c), X = v => 8 + (v - lo) / (hi - lo || 1) * (Wd - 16);
  c.forEach((n, i) => svg.append(se("rect", { x: X(lo + i * bw) + 1, y: H - 24 - n / mx * (H - 44), width: Math.max(1, (Wd - 16) / nb - 2), height: n / mx * (H - 44), fill: lo + (i + .5) * bw < 0 ? "#F0435A" : "#19C37D", rx: 1.5 })));
  marks.forEach(([v, t, col]) => svg.append(se("line", { x1: X(v), x2: X(v), y1: 14, y2: H - 24, stroke: col, "stroke-dasharray": "4 3", "stroke-width": 1.5 }), se("text", { x: X(v) + 4, y: 12, "font-size": 11, fill: col }, t)));
  [lo, hi].forEach((v, i) => svg.append(se("text", { x: i ? Wd - 8 : 8, y: H - 6, "font-size": 11, "text-anchor": i ? "end" : "start", fill: "#8D9BAE", "font-family": "JetBrains Mono,monospace" }, cr(v))));
}

/* ---------- candles ---------- */
function candles(svg, d, showSearch) {
  const Wd = svg.clientWidth || 800, H = 330; svg.setAttribute("viewBox", `0 0 ${Wd} ${H}`); svg.innerHTML = "";
  const h = S.M.hist && S.M.hist[d];
  if (!h) { svg.append(se("text", { x: Wd / 2, y: H / 2, "text-anchor": "middle", fill: "#8D9BAE", "font-size": 14 }, "No booking history for uploaded data: the order book and ticket still work.")); return; }
  const mean = h.dem.reduce((a, b) => a + b, 0) / h.dem.length, ix = v => v / mean * 100;
  const C = []; for (let i = 0; i + 3 < h.dem.length; i += 4) { const s = h.dem.slice(i, i + 4).map(ix); C.push({ o: s[0], c: s[3], h: Math.max(...s), l: Math.min(...s), y: h.y[i], w: h.w[i], so: Math.max(...h.so.slice(i, i + 4)) }); }
  const ks = S.M.skus.filter(k => k.dest === d), wk = [...new Set(ks.map(k => k.week))].sort((a, b) => a - b);
  const fc = wk.map(w => ["p10", "p50", "p90"].map(q => ix(ks.filter(k => k.week === w).reduce((a, k) => a + k[q], 0))));
  const nC = C.length, nT = nC + 2 + fc.length, m = { l: 48, r: 14, t: 16, b: 30 };
  const smean0 = h.si.reduce((a, b) => a + b, 0) / h.si.length, sv = []; if (showSearch) for (let i = 0; i + 3 < h.si.length; i += 4) sv.push(h.si.slice(i, i + 4).reduce((a, b) => a + b, 0) / 4 / smean0 * 100);
  const all = C.flatMap(c => [c.h, c.l]).concat(fc.flat(), sv), lo = Math.min(...all) * 0.9, hi = Math.max(...all) * 1.06;
  const cw = (Wd - m.l - m.r) / nT, X = i => m.l + i * cw + cw / 2, Y = v => H - m.b - (v - lo) / (hi - lo) * (H - m.t - m.b);
  for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4; svg.append(se("line", { x1: m.l, x2: Wd - m.r, y1: Y(v), y2: Y(v), stroke: "#1A2533" }), se("text", { x: m.l - 6, y: Y(v) + 4, "font-size": 11, "text-anchor": "end", fill: "#8D9BAE", "font-family": "JetBrains Mono,monospace" }, Math.round(v))); }
  C.forEach((c, i) => {
    const up = c.c >= c.o, col = up ? "#19C37D" : "#F0435A";
    svg.append(se("line", { x1: X(i), x2: X(i), y1: Y(c.h), y2: Y(c.l), stroke: col }));
    svg.append(se("rect", { x: X(i) - cw * 0.32, y: Y(Math.max(c.o, c.c)), width: cw * 0.64, height: Math.max(1.5, Math.abs(Y(c.o) - Y(c.c))), fill: col, rx: 1 }));
    if (c.so > 0.4) svg.append(se("circle", { cx: X(i), cy: Y(c.h) - 6, r: 2.6, fill: "#F5B82E" }));
    if (c.w <= 4) svg.append(se("text", { x: X(i), y: H - 10, "font-size": 11, "text-anchor": "middle", fill: "#8D9BAE", "font-family": "JetBrains Mono,monospace" }, "Y" + (c.y + 1)));
  });
  if (showSearch) {
    const L = h.lead || 0, smean = h.si.reduce((a, b) => a + b, 0) / h.si.length, pts = [];
    for (let i = 0; i + 3 < h.si.length; i += 4) { const v = h.si.slice(i, i + 4).reduce((a, b) => a + b, 0) / 4 / smean * 100; pts.push([X(i / 4 + L / 4), Y(v)]); }
    svg.append(se("path", { d: pts.map((p, j) => (j ? "L" : "M") + p[0] + " " + p[1]).join(" "), fill: "none", stroke: "#4C9BFF", "stroke-width": 2, "stroke-dasharray": "5 4" }));
  }
  const f0 = nC + 2;
  svg.append(se("rect", { x: X(nC) - cw / 2, y: m.t, width: (nT - nC) * cw, height: H - m.t - m.b, fill: "rgba(245,184,46,.06)" }));
  svg.append(se("text", { x: X(nC), y: m.t + 12, "font-size": 11, fill: "#F5B82E" }, "forecast"));
  const top = fc.map((f, j) => [X(f0 + j), Y(f[2])]), bot = fc.map((f, j) => [X(f0 + j), Y(f[0])]).reverse();
  svg.append(se("path", { d: top.concat(bot).map((p, j) => (j ? "L" : "M") + p[0] + " " + p[1]).join(" ") + "Z", fill: "rgba(245,184,46,.22)", stroke: "none" }));
  svg.append(se("path", { d: [[X(nC - 1), Y(C[nC - 1].c)]].concat(fc.map((f, j) => [X(f0 + j), Y(f[1])])).map((p, j) => (j ? "L" : "M") + p[0] + " " + p[1]).join(" "), fill: "none", stroke: "#F5B82E", "stroke-width": 2.4, "stroke-dasharray": "0" }));
  svg.append(se("text", { x: X(f0 + (fc.length - 1) / 2), y: H - 10, "font-size": 11, "text-anchor": "middle", fill: "#F5B82E", "font-family": "JetBrains Mono,monospace" }, "W" + wk[0] + "-" + wk[wk.length - 1]));
}

/* ---------- pages ---------- */
const MAIN = [["home", "🏠 Home"], ["actions", "📋 Buy list"], ["market", "📈 Market"], ["season", "▶ Simulate"]];
const MORE = [["portfolio", "Portfolio & AI settings"], ["swan", "Black swan shocks"], ["strategy", "Budget planner"], ["signals", "Signals"], ["data", "Upload your data"], ["guide", "Help"]];
const PAGES = MAIN.concat(MORE);
let CUR = (() => { const h = (location.hash || "").slice(1); return PAGES.some(p => p[0] === h) ? h : "home"; })();
const page = () => CUR;
function go(k) { if (!PAGES.some(p => p[0] === k)) return; CUR = k; try { if (location.hash.slice(1) !== k) history.replaceState(null, "", "#" + k); } catch (e) {} render(); scrollTo(0, 0); if (Tour) setTimeout(Tour.place, 80); }
function nav() {
  const inMore = MORE.some(m => m[0] === page());
  $("#nav").innerHTML = MAIN.map(([k, t]) => `<a href="#${k}" data-pg="${k}" ${page() === k ? 'aria-current="page"' : ""}>${t}</a>`).join("") +
    `<div class="more"><button id="moreB" aria-expanded="false" aria-haspopup="true" class="${inMore ? "on" : ""}">${inMore ? esc(MORE.find(m => m[0] === page())[1]) : "More"} ▾</button><div class="menu" id="moreM" hidden>${MORE.map(([k, t]) => `<a href="#${k}" data-pg="${k}">${t}</a>`).join("")}</div></div>`;
  $$("[data-pg]").forEach(a => a.onclick = e => { e.preventDefault(); $("#moreM").hidden = true; go(a.dataset.pg); });
  $("#moreB").onclick = e => { e.stopPropagation(); const m = $("#moreM"); m.hidden = !m.hidden; $("#moreB").setAttribute("aria-expanded", !m.hidden); };
  const u = S.user; $("#who").innerHTML = u ? `<span class="av">${esc(u.name.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase())}</span><span class="wn"><b>${esc(u.name)}</b><small>${esc(u.role)}</small></span><button class="btn o sm" id="tourH">Tour</button><button class="btn o sm" id="out">Sign out</button>` : "";
  if (u) { $("#tourH").onclick = () => Tour.start(); $("#out").onclick = () => { S.user = null; store.set("user", null); Tour.stop(); signIn(); }; }
}
document.addEventListener("click", () => { const m = $("#moreM"); if (m) m.hidden = true; });
function tape() {
  if (!S.M) return;
  const st = destStats(), items = Object.values(st).map(s => `<span class="ti"><b>${esc(nm(s.d))}</b><span class="mu">${inr(s.cost)}</span> <span class="${sgn(s.mom)}">${s.mom >= 0 ? "▲" : "▼"} ${pc(s.mom)}</span> <span class="chip ${s.sig}">${s.sig}</span></span>`).join("");
  const p = S.pos ? portfolio() : null;
  const pf = p ? `<span class="ti"><b>PORTFOLIO</b><span class="${sgn(p.mean)}">${cr(p.mean)}</span> <span class="mu">P5 ${cr(p.p5)}</span></span>` : "";
  $("#tape").innerHTML = (pf + items).repeat(2);
}

function hero(t, p, right) { return `<div class="hero"><div><h1>${t}</h1><p>${p}</p></div>${right || ""}</div>`; }

/* ===== MARKET ===== */
let showSearch = true;
function vMarket() {
  const st = destStats(), ds = st[S.dest] || Object.values(st)[0]; S.dest = ds.d;
  const ks = S.M.skus.map((k, i) => ({ k, i })).filter(o => o.k.dest === S.dest).sort((a, b) => a.k.product.localeCompare(b.k.product) || a.k.week - b.k.week);
  if (!S.sku || S.M.skus[idx(S.sku)]?.dest !== S.dest) S.sku = ks[0].k.id;
  const wl = Object.values(st).sort((a, b) => b.mom - a.mom).map(s => `<a role="button" tabindex="0" data-dest="${s.d}" aria-current="${s.d === S.dest}"><span><b>${esc(nm(s.d))}</b><small>${s.n} SKUs · ${inr(s.cost)}</small></span>${spark(s.spark, s.mom >= 0)}<span style="text-align:right"><span class="num ${sgn(s.mom)}">${pc(s.mom)}</span><br><span class="chip ${s.sig}">${s.sig}</span></span></a>`).join("");
  const pos = S.pos || {};
  const book = ks.map(({ k, i }) => { const a = aiCall(k.id), q = pos[k.id] || 0; return `<tr data-sku="${esc(k.id)}" class="${k.id === S.sku ? "sel" : ""}"><td>${k.product === "hotel" ? "🏨" : "✈️"} <span class="num">${esc(k.id)}</span></td><td class="num">${inr(k.cost)}</td><td class="num up">${pc(k.spot / k.cost - 1, 0)}</td><td class="num">${Math.round(k.p50)}</td><td class="num">${Math.round(k.refund * 100)}%</td><td>${a ? `<span class="chip ${a.act === "BUY NOW" ? "BUY" : a.act}">${a.act === "BUY NOW" ? "BUY " + a.qty : a.act === "WAIT" ? "WAIT" : "SKIP"}</span>` : "-"}</td><td class="num ${q ? "gold" : "mu"}">${q ? Math.round(q) : "-"}</td></tr>`; }).join("");
  return `<div class="grid mk">
  <section class="pn wl" aria-label="Watchlist"><h2>Watchlist · search momentum vs last year</h2>${wl}<p class="mu" style="font-size:12px;margin:8px 4px 0">Signal = search-interest momentum, which leads bookings by ${ds.lead ?? "4-8"} weeks here.</p></section>
  <section class="grid" style="gap:12px">
    <div class="pn"><div class="row" style="justify-content:space-between"><div><h3>${esc(nm(S.dest))} <span class="chip ${ds.sig}">${ds.sig}</span></h3><span class="mu">Demand index, 4-week candles · gold dots = sold-out periods · gold cone = forecast P10-P90 for the peak weeks</span></div>
      <div class="row"><button class="btn o" id="tgS" aria-pressed="${showSearch}">${showSearch ? "Hide" : "Show"} search lead line</button></div></div>
      <svg class="chart" id="cdl" role="img" aria-label="Demand candlestick chart for ${esc(nm(S.dest))}"></svg>
      <div class="stats" style="margin-top:10px"><div><span>Momentum</span><b class="${sgn(ds.mom)}">${pc(ds.mom)}</b></div><div><span>Search leads demand</span><b>${ds.lead ?? "-"} wk</b></div><div><span>Lead correlation</span><b>${ds.corr ?? "-"}</b></div><div><span>Avg markup</span><b class="up">${pc(ds.mk, 0)}</b></div><div><span>Your capital here</span><b class="gold">${cr(ks.reduce((a, o) => a + (pos[o.k.id] || 0) * o.k.cost, 0))}</b></div></div></div>
    <div class="pn scroll"><h2>Order book · ${esc(nm(S.dest))} · click a row to trade</h2><table><thead><tr><th>SKU</th><th>Cost</th><th>Markup</th><th>P50 demand</th><th>Refund</th><th>AI call</th><th>You hold</th></tr></thead><tbody>${book}</tbody></table></div>
  </section>
  <section class="pn" id="ticket" aria-label="Order ticket"></section></div>`;
}
function ticket() {
  const i = idx(S.sku), k = S.M.skus[i], a = aiCall(k.id), held = (S.pos || {})[k.id] || 0;
  const cap = Math.round(k.allot * k.pav), q0 = held || (a ? a.qty : Math.round(k.p50 * 0.6));
  $("#ticket").innerHTML = `<h2>Order ticket</h2><h3 class="num" style="font-size:16px">${esc(k.id)}</h3>
  <p class="mu" style="margin:4px 0 10px">${k.product === "hotel" ? "Hotel room-nights" : "Flight seats"} · ${esc(nm(k.dest))} · week ${k.week} · ${esc(k.contract.replace("_", " "))}, ${Math.round(k.refund * 100)}% refundable by D-${k.release}</p>
  <div class="stats"><div><span>Unit cost</span><b>${inr(k.cost)}</b></div><div><span>Expected sell</span><b class="up">${inr(k.spot)}</b></div><div><span>Demand P10-P90</span><b>${Math.round(k.p10)}-${Math.round(k.p90)}</b></div><div><span>Allotment</span><b>${cap}</b></div></div>
  ${a ? `<p style="margin:12px 0 4px">AI desk says <span class="chip ${a.act === "BUY NOW" ? "BUY" : a.act}">${esc(a.txt)}</span> <span class="num gold">${a.qty} units</span></p><p class="mu" style="font-size:12.5px;margin:0">${esc(k.reasons).split("; ").slice(0, 3).join(" · ")}</p>` : ""}
  <label for="tq" style="margin-top:12px">Quantity <output id="tqo">${q0}</output></label><input id="tq" type="range" min="0" max="${cap}" value="${Math.min(q0, cap)}">
  <svg class="chart" id="pay" role="img" aria-label="Profit versus quantity"></svg>
  <div class="stats" id="tqs"></div>
  <div class="row" style="margin-top:12px"><button class="btn g" id="buy">Buy</button>${a ? `<button class="btn o" id="useai">Use AI qty</button>` : ""}${held ? `<button class="btn r" id="sell">Close position</button>` : ""}</div>
  <p class="mu" style="font-size:12px">Green line: expected profit at each quantity. Red: worst 5% of 200 simulated seasons. Gold: AI pick.</p>`;
  const upd = () => {
    const q = +$("#tq").value; $("#tqo").textContent = q;
    const m = skuMetrics(i, q);
    $("#tqs").innerHTML = `<div><span>Capital</span><b>${lk(m.capital)}</b></div><div><span>Expected P&L</span><b class="${sgn(m.mean)}">${lk(m.mean)}</b></div><div><span>Bad season (1 in 20)</span><b class="${sgn(m.p5)}">${lk(m.p5)}</b></div><div><span>Loss chance</span><b>${Math.round(m.loss * 100)}%</b></div>`;
    const qs = Array.from({ length: 40 }, (_, j) => Math.round(cap * j / 39)), ms = qs.map(x => skuMetrics(i, x));
    linechart($("#pay"), qs, [{ v: ms.map(z => z.mean / 1e5), c: "#19C37D" }, { v: ms.map(z => z.p5 / 1e5), c: "#F0435A", dash: "5 4" }], { h: 170, yf: v => v.toFixed(0) + "L", vl: [[q, "you", "#E8EEF5"]].concat(a ? [[a.qty, "AI", "#F5B82E"]] : []) });
  };
  $("#tq").oninput = upd; upd();
  $("#buy").onclick = () => { const q = +$("#tq").value; S.pos = S.pos || {}; if (q > 0) S.pos[k.id] = q; else delete S.pos[k.id]; S.orders.push({ t: new Date().toLocaleTimeString("en-IN"), id: k.id, q, by: "you", px: k.cost }); savePos(); flash(`Bought ${q} × ${k.id} at ${inr(k.cost)}`); render(); };
  if ($("#useai")) $("#useai").onclick = () => { $("#tq").value = a.qty; upd(); };
  if ($("#sell")) $("#sell").onclick = () => { delete S.pos[k.id]; S.orders.push({ t: new Date().toLocaleTimeString("en-IN"), id: k.id, q: 0, by: "you", px: k.cost }); savePos(); flash(`Closed ${k.id}`); render(); };
}
function aMarket() {
  candles($("#cdl"), S.dest, showSearch);
  $$("[data-dest]").forEach(a => { const go = () => { S.dest = a.dataset.dest; S.sku = null; render(); }; a.onclick = go; a.onkeydown = e => { if (e.key === "Enter") go(); }; });
  $$("tr[data-sku]").forEach(r => r.onclick = () => { S.sku = r.dataset.sku; $$("tr[data-sku]").forEach(x => x.classList.toggle("sel", x === r)); ticket(); });
  $("#tgS").onclick = () => { showSearch = !showSearch; render(); };
  ticket();
}

/* ===== HOME ===== */
const RISK = [["Safe", 2, "Protects the bad season first"], ["Balanced", 0.5, "Best mix of profit and safety"], ["Bold", 0, "Chases the highest average profit"]];
function vHome() {
  const u = S.user || { name: "there" }, p = S.pos && Object.keys(S.pos).length ? portfolio() : null, st = Object.values(destStats()).sort((a, b) => b.mom - a.mom);
  const rk = RISK.find(r => r[1] === +S.cfg.lam) || RISK[1];
  const A = p ? actionData() : null;
  return `<div class="hero"><div><h1>Hi ${esc(u.name.split(" ")[0])} 👋</h1><p>InvenAlpha decides which hotel rooms and flight seats to pre-buy <b>before prices rise</b>, how many, and when to sell back what is not selling. Three steps:</p></div><button class="btn o" id="tourH2">Take the 60-second tour</button></div>
  <div class="steps3">
   <div class="pn step"><span class="sn">1</span><h3>Set your budget and risk</h3>
     <label for="hB">Budget <output id="hBo">₹${S.cfg.budget} Cr</output></label><input id="hB" type="range" min="2" max="50" value="${S.cfg.budget}">
     <label style="margin-top:8px">Risk appetite</label><div class="seg" id="hR">${RISK.map(r => `<button data-l="${r[1]}" aria-pressed="${r === rk}">${r[0]}</button>`).join("")}</div><p class="mu" style="font-size:12.5px;margin:6px 0 0" id="hRt">${rk[2]}</p></div>
   <div class="pn step"><span class="sn">2</span><h3>Let the AI build your buy list</h3><p class="mu">It weighs ${S.M.skus.length} hotel and flight blocks across ${new Set(S.M.skus.map(k => k.dest)).size} destinations against 200 possible futures, then picks quantities inside your budget.</p>
     <button class="btn" id="hBuild" style="width:100%" ${S.busy || !S.ready ? "disabled" : ""}>${S.busy ? "Thinking…" : S.ready ? "⚡ Build my buy list" : "Loading the AI…"}</button></div>
   <div class="pn step"><span class="sn">3</span><h3>Act, then test it</h3><p class="mu">Open the buy list to see what to sign today, what to wait for and when to release unsold stock. Then play a whole season forward.</p>
     <div class="row"><button class="btn g" data-to="actions">📋 Open buy list</button><button class="btn o" data-to="season">▶ Simulate season</button></div></div></div>
  <div class="pn" id="hSum" style="margin-top:12px">${p ? `<h2>Your plan in one sentence</h2><p class="say">Spend <b class="gold">${cr(p.spend)}</b> on <b>${Object.keys(S.pos).length}</b> blocks. On average you make <b class="up">${cr(p.mean)}</b>. In a bad season (1 in 20) you still make <b class="${sgn(p.p5)}">${cr(p.p5)}</b>, and the chance of losing money is <b>${(p.lossProb * 100).toFixed(0)}%</b>.</p>
     <div class="stats"><div><span>Sign today</span><b class="up">${A.buyNow.length} blocks</b></div><div><span>Wait for a cheaper price</span><b style="color:var(--sky)">${A.wait.length} blocks</b></div><div><span>Release checkpoints</span><b class="gold">${Object.keys(A.rel).length} dates</b></div><div><span>Terms to ask suppliers</span><b>${A.asks.length}</b></div></div>` : `<p class="mu">Press <b>Build my buy list</b> to get your plan.</p>`}</div>
  <div class="grid two" style="margin-top:12px"><div class="pn"><h2>Hot right now · demand is rising here</h2>${st.slice(0, 3).map(s => `<div class="ev up" style="margin-bottom:6px"><span class="chip ${s.sig}">${s.sig}</span><span><b>${esc(nm(s.d))}</b>: people are searching ${pc(s.mom, 0)} more than last year. Bookings follow in about ${s.lead ?? 6} weeks, so buy before prices climb.</span></div>`).join("")}</div>
  <div class="pn"><h2>Cooling down · go easy here</h2>${st.slice(-3).reverse().map(s => `<div class="ev ${s.mom < 0 ? "dn" : "gold"}" style="margin-bottom:6px"><span class="chip ${s.sig}">${s.sig}</span><span><b>${esc(nm(s.d))}</b>: searches are ${pc(s.mom, 0)} vs last year. Keep blocks small and refundable.</span></div>`).join("")}</div></div>`;
}
function aHome() {
  $("#tourH2").onclick = () => Tour.start();
  const b = $("#hB"); b.oninput = () => { S.cfg.budget = +b.value; saveCfg(); $("#hBo").textContent = `₹${b.value} Cr`; };
  $$("#hR button").forEach(x => x.onclick = () => { S.cfg.lam = +x.dataset.l; saveCfg(); $$("#hR button").forEach(y => y.setAttribute("aria-pressed", y === x)); $("#hRt").textContent = RISK.find(r => r[1] === +x.dataset.l)[2]; });
  $("#hBuild").onclick = () => autoTrade();
  $$("[data-to]").forEach(x => x.onclick = () => go(x.dataset.to));
}

/* ===== SIGN IN ===== */
function signIn() {
  const d = document.createElement("div"); d.className = "auth"; d.id = "auth";
  d.innerHTML = `<form class="card" id="authF" novalidate><div class="logo" style="font-size:26px;margin-bottom:6px">Inven<i>α</i></div><h2>Sign in to the pre-buy desk</h2><p class="mu" style="margin:0 0 14px">Buy hotel rooms and flight seats before prices rise, without getting stuck with unsold stock.</p>
  <label for="aN">Your name</label><input id="aN" type="text" autocomplete="name" required placeholder="Samiksha Mitra">
  <label for="aE" style="margin-top:10px">Work email</label><input id="aE" type="email" autocomplete="email" placeholder="you@tbo.com">
  <label for="aR" style="margin-top:10px">Your role</label><select id="aR"><option>Procurement buyer</option><option>Revenue head</option><option>Risk and finance</option></select>
  <p class="err" id="aErr" hidden></p>
  <button class="btn" type="submit" style="width:100%;margin-top:14px">Sign in</button>
  <button class="btn o" type="button" id="aDemo" style="width:100%;margin-top:8px">Continue with the demo account</button>
  <p class="mu" style="font-size:12px;margin:12px 0 0">Prototype sign-in: no password, nothing leaves this browser. Production would use TBO single sign-on.</p></form>`;
  document.body.append(d); $("#aN").focus();
  const done = u => { S.user = u; store.set("user", u); d.remove(); render(); askTour(); };
  $("#authF").onsubmit = e => { e.preventDefault(); const n = $("#aN").value.trim(), em = $("#aE").value.trim(); if (!n) { $("#aErr").hidden = false; $("#aErr").textContent = "Enter your name to sign in."; return; } if (em && !/^\S+@\S+\.\S+$/.test(em)) { $("#aErr").hidden = false; $("#aErr").textContent = "That email doesn't look right. Fix it or leave it blank."; return; } done({ name: n, email: em, role: $("#aR").value }); };
  $("#aDemo").onclick = () => done({ name: "Samiksha Mitra", email: "demo@musafirs.in", role: "Procurement buyer" });
}
function askTour() {
  if (store.get("toured", 0)) return;
  const d = document.createElement("div"); d.className = "auth";
  d.innerHTML = `<div class="card" role="dialog" aria-modal="true" aria-label="Tour"><h2>New here?</h2><p class="mu">A 60-second guided tour shows the 3 things that matter: your buy list, when to cut losses, and how to test the plan.</p><div class="row" style="margin-top:14px"><button class="btn" id="tY">Show me around</button><button class="btn o" id="tN">I'll explore</button></div></div>`;
  document.body.append(d); $("#tY").focus();
  $("#tY").onclick = () => { d.remove(); Tour.start(); }; $("#tN").onclick = () => { d.remove(); store.set("toured", 1); };
}

/* ===== GUIDED TOUR ===== */
const Tour = (() => {
  const steps = [
    ["home", "#hB", "1 · Your budget", "Slide to set how much money you want to put into pre-buying this season."],
    ["home", "#hR", "2 · Your risk appetite", "Safe protects the bad season first. Bold chases the highest average profit. Balanced is the sweet spot."],
    ["home", "#hBuild", "3 · One click, AI does the maths", "The AI checks 240 hotel and flight blocks against 200 possible futures and picks how many of each to buy. Takes about 5 seconds."],
    ["home", "#hSum", "4 · Your plan in plain words", "How much you spend, what you make on average, and what you still make in a bad season."],
    ["actions", "#signT", "5 · What to sign today", "Every block to buy now, how many, at what cost, and the price range to sell it at."],
    ["actions", "#waitT", "6 · What to wait for", "For weak weeks the price is expected to drop. The AI tells you the exact day to buy instead."],
    ["actions", "#relC", "7 · Your stop-loss calendar", "On each date, check sales. If a block is selling slower than the trigger, hand back the extra rooms while the refund still applies."],
    ["market", ".wl", "8 · Where demand is heading", "Each destination is like a stock. Green BUY means people are searching more than last year, so bookings and prices will rise in a few weeks."],
    ["market", "#ticket", "9 · Trade one block yourself", "Pick any row, move the slider and see profit and the bad-season result before you buy. The gold line is the AI's pick."],
    ["season", "#play", "10 · Watch the season play out", "Press Play: bookings tick in day by day, profit turns from red to green, and stop-losses fire automatically. Try the Slump option too."],
    ["swan", ".swan", "11 · Stress-test the plan", "Click a shock like a Dubai crash and compare your plan with today's buying rules. Then let the AI re-hedge."]];
  let i = -1, box, tip;
  function place() {
    if (i < 0) return; const [, sel, t, x] = steps[i], el = document.querySelector(sel);
    if (!el) { tip.style.cssText = "left:50%;top:40%;transform:translateX(-50%)"; box.style.cssText = "display:none"; return; }
    const r = el.getBoundingClientRect(), pad = 6;
    box.style.cssText = `display:block;left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + pad * 2}px;height:${r.height + pad * 2}px`;
    const tw = Math.min(360, innerWidth - 24), below = r.bottom + 220 < innerHeight;
    const left = Math.max(12, Math.min(innerWidth - tw - 12, r.left));
    tip.style.cssText = `width:${tw}px;left:${left}px;` + (below ? `top:${r.bottom + 14}px` : `top:${Math.max(12, r.top - 14 - tip.offsetHeight)}px`);
  }
  function show() {
    const [pg, sel, t, x] = steps[i];
    if (page() !== pg) go(pg);
    tip.innerHTML = `<div class="row" style="justify-content:space-between"><b>${t}</b><span class="mu num">${i + 1}/${steps.length}</span></div><p style="margin:6px 0 12px">${x}</p><div class="row"><button class="btn o sm" id="tB" ${i ? "" : "disabled"}>Back</button><button class="btn sm" id="tNx">${i === steps.length - 1 ? "Finish" : "Next"}</button><button class="btn o sm" id="tS" style="margin-left:auto">Skip tour</button></div>`;
    $("#tB").onclick = () => { i--; show(); }; $("#tNx").onclick = () => { if (i === steps.length - 1) stop(); else { i++; show(); } }; $("#tS").onclick = stop;
    const el = document.querySelector(sel); if (el) el.scrollIntoView({ block: "center", behavior: "instant" });
    setTimeout(place, 60); $("#tNx").focus();
  }
  function start() { stop(); store.set("toured", 1); box = document.createElement("div"); box.className = "spot"; tip = document.createElement("div"); tip.className = "tip"; tip.setAttribute("role", "dialog"); tip.setAttribute("aria-label", "Guided tour"); document.body.append(box, tip); i = 0; show(); addEventListener("resize", place); addEventListener("scroll", place, true); }
  function stop() { if (box) box.remove(); if (tip) tip.remove(); box = tip = null; i = -1; removeEventListener("resize", place); removeEventListener("scroll", place, true); }
  addEventListener("keydown", e => { if (i >= 0 && e.key === "Escape") stop(); });
  return { start, stop, place };
})();

/* ===== ACTION PLAN ===== */
function actionData() {
  const pos = S.pos || {}, rows = [];
  Object.entries(pos).forEach(([id, q]) => { const i = idx(id); if (i < 0 || q < 1) return; const k = S.M.skus[i], a = aiCall(id), m = skuMetrics(i, q); rows.push({ id, k, q, a, m, i }); });
  const buyNow = rows.filter(r => !r.a || r.a.act !== "WAIT").sort((a, b) => b.m.capital - a.m.capital);
  const wait = rows.filter(r => r.a && r.a.act === "WAIT").sort((a, b) => b.k.buy_dtt - a.k.buy_dtt);
  const rel = {}; rows.forEach(r => { const pf = Math.exp(-r.k.release / (r.k.product === "hotel" ? 45 : 30)); (rel[r.k.release] = rel[r.k.release] || []).push({ ...r, trig: Math.floor(0.9 * r.q * pf) }); });
  const asks = rows.filter(r => r.k.refund < 0.6).map(r => { const k = r.k, D = S.M.D[r.i], P = S.M.P[r.i], best = rf => { const v = rf * k.cost * 0.85; let b = -Infinity; for (let j = 0; j <= 24; j++) { const q = k.p90 * 1.3 * j / 24; let t = 0; for (let x = 0; x < D.length; x++) t += (P[x] - v) * Math.min(q, D[x]); b = Math.max(b, t / D.length - (k.cost - v) * q); } return b; };
    const tgt = Math.min(k.refund + 0.3, 0.9), pu = (best(tgt) - best(k.refund)) / Math.max(r.q, 1); return { ...r, tgt, pu, prem: pu / k.cost * 100 }; }).filter(r => r.prem > 0.3).sort((a, b) => b.prem - a.prem).slice(0, 8);
  return { rows, buyNow, wait, rel, asks };
}
function vActions() {
  if (!S.pos || !Object.keys(S.pos).length) return hero("Action plan", "Your to-do list for this week.") + `<div class="pn" style="text-align:center;padding:40px"><p>No positions yet.</p><button class="btn" id="seed">Build the AI portfolio</button></div>`;
  const A = actionData(), cap = A.buyNow.reduce((a, r) => a + r.m.capital, 0), capW = A.wait.reduce((a, r) => a + r.m.capital, 0);
  const relKeys = Object.keys(A.rel).map(Number).sort((a, b) => b - a);
  return hero("Action plan", "What the procurement team does this week, in order. Built from your current portfolio and the AI desk's calls. Copy it into an email or a supplier sheet.", `<div class="row"><button class="btn" id="cp">Copy plan as text</button><button class="btn o" id="cpc">Copy orders as CSV</button></div>`) +
  `<div class="stats" style="margin-bottom:12px"><div><span>1 · Sign today</span><b class="up">${A.buyNow.length} blocks</b><small class="mu">${cr(cap)}</small></div><div><span>2 · Wait for cheaper quote</span><b style="color:var(--sky)">${A.wait.length} blocks</b><small class="mu">${cr(capW)} reserved</small></div><div><span>3 · Release checkpoints</span><b class="gold">${relKeys.length} dates</b><small class="mu">D-${relKeys.join(", D-")}</small></div><div><span>4 · Ask suppliers</span><b>${A.asks.length} terms</b><small class="mu">refund upgrades worth paying for</small></div></div>
  <div class="grid two"><div class="pn scroll" id="signT" style="max-height:520px;overflow:auto"><h2>1 · Sign today (quote is the best you will get)</h2><table><thead><tr><th>SKU</th><th>Qty</th><th>Unit cost</th><th>Capital</th><th>Sell between</th><th>Exp. P&L</th></tr></thead><tbody>${A.buyNow.slice(0, 80).map(r => `<tr data-go="${esc(r.id)}"><td class="num">${esc(r.id)}</td><td class="num">${Math.round(r.q)}</td><td class="num">${inr(r.k.cost)}</td><td class="num">${lk(r.m.capital)}</td><td class="num">${r.a && r.a.r ? inr(r.a.r.bandLo) + "-" + inr(r.a.r.bandHi) : "-"}</td><td class="num ${sgn(r.m.mean)}">${lk(r.m.mean)}</td></tr>`).join("")}</tbody></table></div>
  <div class="grid" style="gap:12px"><div class="pn scroll" id="waitT"><h2>2 · Wait, then buy on these dates</h2>${A.wait.length ? `<table><thead><tr><th>SKU</th><th>Buy at</th><th>Qty</th><th>Why wait</th></tr></thead><tbody>${A.wait.map(r => `<tr data-go="${esc(r.id)}"><td class="num">${esc(r.id)}</td><td class="num" style="color:var(--sky)">D-${r.k.buy_dtt}</td><td class="num">${Math.round(r.q)}</td><td class="mu">weak week: quote expected to fall</td></tr>`).join("")}</tbody></table>` : `<p class="mu">Nothing to wait on.</p>`}</div>
  <div class="pn scroll"><h2>4 · Ask suppliers for these terms</h2>${A.asks.length ? `<table><thead><tr><th>SKU</th><th>Refund now → ask</th><th>Pay up to</th></tr></thead><tbody>${A.asks.map(r => `<tr><td class="num">${esc(r.id)}</td><td class="num">${Math.round(r.k.refund * 100)}% → ${Math.round(r.tgt * 100)}%</td><td class="num gold">+${r.prem.toFixed(1)}% per unit</td></tr>`).join("")}</tbody></table>` : `<p class="mu">Current terms are fine.</p>`}</div></div></div>
  <div class="pn" id="relC" style="margin-top:12px"><h2>3 · Release checkpoints (the stop-loss calendar)</h2><div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">${relKeys.map(d => { const L = A.rel[d]; return `<div style="background:var(--p2);border-radius:8px;padding:12px"><div class="row" style="justify-content:space-between"><b class="gold num">D-${d}</b><span class="mu">${L.length} blocks</span></div><p class="mu" style="font-size:12.5px;margin:6px 0">If sold-to-date is below the trigger, release the surplus (refundable) or discount to floor and push to B2B.</p>${L.sort((a, b) => b.m.capital - a.m.capital).slice(0, 6).map(r => `<div class="row num" style="justify-content:space-between;font-size:12.5px;border-top:1px solid #222d3a;padding:4px 0"><span>${esc(r.id)}</span><span>trigger &lt; ${r.trig}</span></div>`).join("")}${L.length > 6 ? `<div class="mu" style="font-size:12px">+${L.length - 6} more</div>` : ""}</div>`; }).join("")}</div></div>`;
}
function aActions() {
  if ($("#seed")) { $("#seed").onclick = () => autoTrade(); return; }
  $$("[data-go]").forEach(r => r.onclick = () => { S.sku = r.dataset.go; S.dest = S.M.skus[idx(S.sku)].dest; go("market"); });
  const A = actionData();
  const txt = () => ["InvenAlpha action plan", "", `1. SIGN TODAY (${A.buyNow.length} blocks)`, ...A.buyNow.map(r => `   ${r.id}: ${Math.round(r.q)} units at ${inr(r.k.cost)} = ${lk(r.m.capital)}`), "", `2. WAIT, THEN BUY (${A.wait.length})`, ...A.wait.map(r => `   ${r.id}: ${Math.round(r.q)} units at D-${r.k.buy_dtt}`), "", "3. RELEASE CHECKPOINTS", ...Object.keys(A.rel).sort((a, b) => b - a).flatMap(d => [`   D-${d}:`, ...A.rel[d].map(r => `      ${r.id}: if fewer than ${r.trig} sold, release surplus`)]), "", "4. ASK SUPPLIERS", ...A.asks.map(r => `   ${r.id}: refund ${Math.round(r.k.refund * 100)}% -> ${Math.round(r.tgt * 100)}%, worth up to +${r.prem.toFixed(1)}% per unit`)].join("\n");
  const copy = async (b, t) => { try { await navigator.clipboard.writeText(t); b.textContent = "Copied"; } catch (e) { b.textContent = "Copy blocked by the browser"; } setTimeout(() => render(), 1500); };
  $("#cp").onclick = () => copy($("#cp"), txt());
  $("#cpc").onclick = () => copy($("#cpc"), ["sku,action,qty,unit_cost,buy_at,release_deadline"].concat(A.rows.map(r => [r.id, r.a ? r.a.act : "BUY", Math.round(r.q), Math.round(r.k.cost), r.a && r.a.act === "WAIT" ? "D-" + r.k.buy_dtt : "today", "D-" + r.k.release].join(","))).join("\n"));
}

/* ===== PORTFOLIO ===== */
function vPortfolio() {
  const p = portfolio(), B = S.cfg.budget * 1e7, n = Object.keys(S.pos || {}).length;
  const risk = Math.max(0, Math.min(1, (-p.p5 + p.mean) / Math.max(p.mean, 1) / 2));
  const c = S.cfg;
  return hero("Portfolio", "Your positions, valued over 200 correlated simulated seasons. Let the AI desk build the optimal book for your budget and risk appetite, then tweak it by hand on the Market page.",
    `<div class="row"><button class="btn o" id="clr">Clear all</button></div>`) +
  `<div class="stats" style="margin-bottom:12px"><div><span>Capital used / budget</span><b>${cr(p.spend)} <span class="mu" style="font-size:13px">/ ${cr(B, 0)}</span></b><div class="bar" style="margin-top:6px"><i style="width:${Math.min(100, p.spend / B * 100)}%"></i></div></div>
  <div><span>Expected P&L</span><b class="${sgn(p.mean)}">${cr(p.mean)}</b></div><div><span>Bad season (1 in 20)</span><b class="${sgn(p.p5)}">${cr(p.p5)}</b></div><div><span>Avg of worst 5% seasons</span><b>${cr(-p.cvar)}</b></div><div><span>Loss chance</span><b>${(p.lossProb * 100).toFixed(1)}%</b></div><div><span>Positions</span><b>${n}</b></div></div>
  <div class="grid two"><div class="pn"><h2>AI auto-trade · Mean-CVaR optimiser (HiGHS, in your browser)</h2>
    <div class="grid three"><div><label for="cb">Budget <output>₹${c.budget} Cr</output></label><input id="cb" type="range" min="2" max="50" value="${c.budget}"></div>
    <div><label for="cl">Risk aversion λ <output>${c.lam}</output></label><input id="cl" type="range" min="0" max="4" step="0.25" value="${c.lam}"></div>
    <div><label for="cd">Max per destination <output>${c.destCap}%</output></label><input id="cd" type="range" min="10" max="60" step="5" value="${c.destCap}"></div></div>
    <div class="grid three" style="align-items:end"><div><label for="cso"><input id="cso" type="checkbox" ${c.stopOn ? "checked" : ""}> Hard stop-loss <output>${c.stopOn ? "P5 avg ≥ " + cr(c.stop * 1e7, 1) : "off"}</output></label><input id="cs" type="range" min="-3" max="3" step="0.1" value="${c.stop}" ${c.stopOn ? "" : "disabled"} aria-label="Stop-loss level"></div>
    <div style="grid-column:span 2"><button class="btn" id="auto" style="width:100%" ${S.busy || !S.ready ? "disabled" : ""}>${S.busy ? "Optimising…" : "⚡ Auto-trade with AI"}</button></div></div>
    <p class="mu" style="font-size:12.5px">Solves one linear program over all ${S.M.skus.length} SKUs × 200 futures: maximise expected profit minus λ × average loss of the worst 5% seasons, inside budget and exposure caps.</p>
    <h2 style="margin-top:12px">Risk meter</h2><div class="meter"><i style="left:${risk * 100}%"></i></div><div class="row mu" style="justify-content:space-between;font-size:12px"><span>Calm</span><span>Balanced</span><span>Aggressive</span></div>
  </div>
  <div class="pn"><h2>Season P&L across 200 futures</h2><svg class="chart" id="ph" role="img" aria-label="Profit distribution"></svg><div id="cmp" class="mu" style="font-size:13px;margin-top:8px"></div></div></div>
  <div class="grid two" style="margin-top:12px"><div class="pn"><h2>Exposure heatmap · capital by destination and travel week</h2><div id="heat"></div></div>
  <div class="pn scroll" style="max-height:560px;overflow:auto"><h2>Positions · ${Object.keys(S.pos || {}).length} · click to open the ticket</h2><table><thead><tr><th>SKU</th><th>Qty</th><th>Capital</th><th>Exp. P&L</th><th>Bad season</th><th></th></tr></thead><tbody>${Object.entries(S.pos || {}).map(([id, q]) => ({ id, q, i: idx(id) })).filter(o => o.i >= 0).map(o => ({ ...o, m: skuMetrics(o.i, o.q) })).sort((a, b) => b.m.mean - a.m.mean).slice(0, 400).map(o => `<tr data-go="${esc(o.id)}"><td class="num">${esc(o.id)}</td><td class="num">${Math.round(o.q)}</td><td class="num">${lk(o.m.capital)}</td><td class="num ${sgn(o.m.mean)}">${lk(o.m.mean)}</td><td class="num ${sgn(o.m.p5)}">${lk(o.m.p5)}</td><td><button class="btn o" style="min-height:30px;padding:4px 10px" data-x="${esc(o.id)}" aria-label="Close ${esc(o.id)}">×</button></td></tr>`).join("")}</tbody></table></div></div>`;
}
async function aPortfolio() {
  const p = portfolio(); if (p.spend > 0) hist($("#ph"), p.prof, [[p.p5, "P5", "#F0435A"], [p.mean, "mean", "#F5B82E"]]);
  const set = (id, k, fmt) => { const e = $(id); e.oninput = () => { S.cfg[k] = +e.value; saveCfg(); e.parentElement.querySelector("output").textContent = fmt(e.value); }; };
  set("#cb", "budget", v => `₹${v} Cr`); set("#cl", "lam", v => v); set("#cd", "destCap", v => v + "%"); set("#cs", "stop", v => "P5 avg ≥ " + cr(v * 1e7, 1));
  $("#cso").onchange = e => { S.cfg.stopOn = e.target.checked; saveCfg(); render(); };
  $("#auto").onclick = () => autoTrade();
  $("#clr").onclick = () => { S.pos = {}; savePos(); render(); };
  $$("[data-x]").forEach(b => b.onclick = e => { e.stopPropagation(); delete S.pos[b.dataset.x]; savePos(); render(); });
  $$("[data-go]").forEach(r => r.onclick = () => { S.sku = r.dataset.go; S.dest = S.M.skus[idx(S.sku)].dest; go("market"); });
  const ds = [...new Set(S.M.skus.map(k => k.dest))], wk = [...new Set(S.M.skus.map(k => k.week))].sort((a, b) => a - b), cap = {};
  S.M.skus.forEach(k => { const q = (S.pos || {})[k.id] || 0; cap[k.dest + "|" + k.week] = (cap[k.dest + "|" + k.week] || 0) + q * k.cost; });
  const mx = Math.max(...Object.values(cap), 1);
  $("#heat").innerHTML = `<div class="heat" style="grid-template-columns:90px repeat(${wk.length},1fr)"><div></div>${wk.map(w => `<div class="mu">W${w}</div>`).join("")}${ds.map(d => `<div style="text-align:left">${esc(nm(d))}</div>${wk.map(w => { const v = cap[d + "|" + w] || 0, a = v / mx; return `<div style="background:rgba(245,184,46,${(0.08 + a * 0.85).toFixed(2)});color:${a > .5 ? "#000" : "#E8EEF5"}">${v ? (v / 1e7).toFixed(2) : "·"}</div>`; }).join("")}`).join("")}</div><p class="mu" style="font-size:12px">₹ Cr deployed. Cap ${S.cfg.destCap}% of budget per destination keeps one bad city from sinking the book.</p>`;
  if (S.base && p.spend > 0) {
    try { const r = await call("evaluate", opts({ plans: Object.assign({ "Your portfolio": p.x }, S.base) })); $("#cmp").innerHTML = "Same budget, same futures: " + Object.entries(r.res).map(([k, v]) => `<b>${esc(k)}</b> <span class="num ${sgn(v.mean)}">${cr(v.mean)}</span> (P5 <span class="num ${sgn(v.p5)}">${cr(v.p5)}</span>)`).join(" · "); } catch (e) {}
  }
}
async function autoTrade(extra, label) {
  if (!S.ready || S.busy) return; S.busy = true; render(); eng("Optimising the book…");
  try {
    const r = await call("solve", opts(extra)); S.ai = r.res; S.aiPb = r.playbook;
    const b = await call("baselines", opts()); S.base = b.res;
    S.pos = {}; S.M.skus.forEach((k, i) => { if (r.res.x[i] >= 1) S.pos[k.id] = Math.round(r.res.x[i]); });
    S.orders.push({ t: new Date().toLocaleTimeString("en-IN"), id: label || "AI auto-trade", q: Object.keys(S.pos).length, by: "AI", px: r.res.spend }); savePos();
    const nv = S.M.skus.length * (r.res.S + 1) + r.res.S + 1;
    eng(`AI solved ${nv.toLocaleString("en-IN")}-variable LP in ${(r.res.solveMs / 1000).toFixed(1)} s`, "ok");
    flash(`AI built ${Object.keys(S.pos).length} positions · expected ${cr(r.res.mean)} · bad season ${cr(r.res.p5)}`);
  } catch (e) { eng("Optimiser: " + e.message, "err"); flash("No feasible book: loosen the stop-loss or raise the budget"); }
  S.busy = false; render();
}

/* ===== SEASON LIVE ===== */
const SIM = { t: 84, run: null, speed: 1, world: "normal", s: 0, ev: [], series: [], done: false };
function vSeason() {
  if (!S.pos || !Object.keys(S.pos).length) return hero("Season live", "Play the season forward and watch your book.") + `<div class="pn" style="text-align:center;padding:40px"><p>You hold no positions yet.</p><button class="btn" id="seed">Load the AI portfolio</button></div>`;
  return hero("Season live", "Fast-forward from 84 days before travel to travel day. Bookings tick in on the real lead-time curve, the P&L moves, and stop-losses fire at each release deadline. One simulated season, drawn from the same 200 futures.") +
  `<div class="pn" style="margin-bottom:12px"><div class="row" style="justify-content:space-between"><div class="row">
   <button class="btn g" id="play">▶ Play</button><button class="btn o" id="reset">↺ Reset</button>
   <select id="spd" style="width:auto"><option value="1">1×</option><option value="3">3×</option><option value="8">8×</option></select>
   <select id="world" style="width:auto">${[["normal", "Season as forecast"], ["boom", "Boom (+20% demand)"], ["slump", "Slump (−25% demand)"], ["crash", "Crash (−45% demand)"]].map(([k, t]) => `<option value="${k}" ${SIM.world === k ? "selected" : ""}>${t}</option>`).join("")}</select>
   <button class="btn o" id="draw">🎲 New season</button></div>
   <div class="big" id="clock">D-84</div></div>
   <div class="bar" style="margin-top:10px;height:6px"><i id="prog" style="width:0%"></i></div></div>
  <div class="stats" style="margin-bottom:12px"><div><span>Projected final P&L</span><b id="kp">-</b></div><div><span>Cash P&L now</span><b id="kcash">-</b></div><div><span>Revenue booked</span><b id="kr">-</b></div><div><span>Units sold / held</span><b id="ku">-</b></div><div><span>Capital recovered by stop-loss</span><b id="kc" class="gold">₹0</b></div><div><span>Stop-losses fired</span><b id="ks">0</b></div><div><span>Sold out</span><b id="ko">0</b></div></div>
  <div class="grid two"><div class="pn"><h2>P&L path to travel day</h2><svg class="chart" id="sp" role="img" aria-label="P&L over time"></svg><div class="row mu" style="font-size:12px;gap:16px"><span><b style="color:#19C37D">━</b> cash P&L (bookings + refunds − capital), red until breakeven</span><span><b style="color:#F5B82E">┅</b> projected final P&L</span></div><div id="fin"></div></div>
  <div class="pn"><h2>Desk feed</h2><div class="feed" id="feed" aria-live="polite"></div></div></div>
  <div class="pn" style="margin-top:12px"><h2>Fill by destination (sold / held)</h2><div id="fill"></div></div>`;
}
function simSetup() {
  const f = { normal: 1, boom: 1.2, slump: 0.75, crash: 0.55 }[SIM.world];
  SIM.t = 84; SIM.ev = []; SIM.series = []; SIM.done = false;
  SIM.L = Object.entries(S.pos).map(([id, q]) => { const i = idx(id); if (i < 0) return null; const k = S.M.skus[i]; return { id, k, i, x: q, keep: q, d: S.M.D[i][SIM.s] * f, p: S.M.P[i][SIM.s] * (f < 1 ? 0.97 : f > 1 ? 1.03 : 1), lead: k.product === "hotel" ? 45 : 30, released: false, out: false, rec: 0 }; }).filter(Boolean);
  SIM.cost = SIM.L.reduce((a, o) => a + o.x * o.k.cost, 0);
  simStep(true);
}
function simStep(init) {
  let rev = 0, proj = 0, sold = 0, held = 0, rec = 0, hold = 0, nS = 0, nO = 0;
  SIM.L.forEach(o => {
    const F = Math.exp(-SIM.t / o.lead), bk = o.d * F;
    if (!init && !o.released && SIM.t <= o.k.release) {
      o.released = true;
      const trig = 0.9 * o.x * Math.exp(-o.k.release / o.lead), est = 0.7 * (bk / F) + 0.3 * o.k.p50 * 0.75;
      if (bk < trig && o.k.refund > 0.05) { o.keep = Math.min(o.x, Math.max(est * 1.1, bk)); o.rec = o.k.refund * o.k.cost * (o.x - o.keep); log("dn", `STOP-LOSS ${o.id}: pickup ${Math.round(bk)} < trigger ${Math.round(trig)}. Released ${Math.round(o.x - o.keep)} units, recovered ${lk(o.rec)}`); }
      else if (bk < trig) log("gold", `ALERT ${o.id}: pickup behind pace, block is non-refundable. Discount to floor ${inr(o.k.cost * 1.05)} and push to B2B agents`);
    }
    const s = Math.min(o.keep, bk);
    if (!o.out && bk >= o.keep && o.keep > 0) { o.out = true; if (!init && SIM.t > 0) log("up", `SOLD OUT ${o.id} at D-${Math.round(SIM.t)}: all ${Math.round(o.keep)} units gone. Strong demand, consider a top-up next season`); }
    const w = Math.min(0.85, F * 1.4), finalEst = Math.min(o.keep, Math.max(bk, w * (bk / Math.max(F, 0.02)) + (1 - w) * o.k.p50 * 0.75));
    rev += s * o.p; proj += finalEst * o.p + o.rec; sold += s; held += o.keep; rec += o.rec; hold += Math.min(o.x, o.d) * o.p;
    if (o.released && o.rec > 0) nS++; if (o.out) nO++;
  });
  if (SIM.t <= 0) { proj = SIM.L.reduce((a, o) => a + Math.min(o.keep, o.d) * o.p + o.rec, 0); }
  const P = proj - SIM.cost, cash = rev + rec - SIM.cost;
  const prev = SIM.series[SIM.series.length - 1];
  if (!init && prev && prev.C < 0 && cash >= 0) log("up", `BREAKEVEN at D-${Math.round(SIM.t)}: bookings have paid back the ${cr(SIM.cost)} deployed. Everything from here is profit.`);
  SIM.series.push({ t: SIM.t, P, R: rev, C: cash });
  if (!$("#kp")) return;
  $("#clock").textContent = SIM.t > 0 ? `D-${Math.round(SIM.t)}` : "TRAVEL DAY";
  $("#prog").style.width = ((84 - SIM.t) / 84 * 100) + "%";
  $("#kp").innerHTML = `<span class="${sgn(P)}">${cr(P)}</span>`; $("#kr").textContent = cr(rev); $("#ku").textContent = `${Math.round(sold).toLocaleString("en-IN")} / ${Math.round(held).toLocaleString("en-IN")}`;
  $("#kc").textContent = lk(rec); $("#kcash").innerHTML = `<span class="${sgn(cash)}">${cr(cash)}</span>`; $("#ks").textContent = nS; $("#ko").textContent = nO;
  const xs = SIM.series.map(r => r.t);
  linechart($("#sp"), xs.length > 1 ? xs : [84, 83], [{ v: SIM.series.map(r => r.C / 1e7), c: cash >= 0 ? "#19C37D" : "#F0435A", w: 3 }, { v: SIM.series.map(r => r.P / 1e7), c: "#F5B82E", dash: "6 4" }], { h: 260, rev: true, xf: v => "D-" + Math.round(v), yf: v => "₹" + v.toFixed(1) + "Cr" });
  const by = {}; SIM.L.forEach(o => { const b = by[o.k.dest] = by[o.k.dest] || { s: 0, h: 0 }; b.s += Math.min(o.keep, o.d * Math.exp(-SIM.t / o.lead)); b.h += o.keep; });
  $("#fill").innerHTML = Object.entries(by).sort((a, b) => b[1].h - a[1].h).map(([d, b]) => `<div style="display:grid;grid-template-columns:100px 1fr 110px;gap:10px;align-items:center;margin:6px 0"><span>${esc(nm(d))}</span><div class="bar" style="height:12px"><i style="width:${(b.s / Math.max(b.h, 1) * 100).toFixed(1)}%;background:var(--up)"></i></div><span class="num mu">${Math.round(b.s)}/${Math.round(b.h)}</span></div>`).join("");
  if (SIM.t <= 0 && !SIM.done) {
    SIM.done = true; stopSim();
    const holdP = SIM.L.reduce((a, o) => a + Math.min(o.x, o.d) * o.p, 0) - SIM.cost;
    log(P >= 0 ? "up" : "dn", `SEASON CLOSED: realised ${cr(P)}. Without the stop-loss: ${cr(holdP)}. Stop-losses added ${cr(P - holdP)}.`);
    $("#fin").innerHTML = `<p style="margin-top:8px">Realised <b class="num ${sgn(P)}">${cr(P)}</b> on ${cr(SIM.cost)} deployed · holding everything would have made <b class="num ${sgn(holdP)}">${cr(holdP)}</b>.</p>`;
  }
}
function log(c, t) { SIM.ev.unshift({ c, t, d: SIM.t }); const f = $("#feed"); if (f) f.insertAdjacentHTML("afterbegin", `<div class="ev ${c} flash"><span class="t">D-${Math.max(0, Math.round(SIM.t))}</span><span>${esc(t)}</span></div>`); }
function stopSim() { clearInterval(SIM.run); SIM.run = null; const b = $("#play"); if (b) b.textContent = SIM.done ? "▶ Replay" : "▶ Play"; }
function aSeason() {
  if (!$("#play")) { $("#seed").onclick = () => autoTrade(); return; }
  simSetup();
  SIM.ev.slice().reverse().forEach(() => {});
  $("#play").onclick = () => {
    if (SIM.run) return stopSim();
    if (SIM.done) { simSetup(); $("#feed").innerHTML = ""; }
    $("#play").textContent = "❚❚ Pause";
    log("sky", `SEASON START: ${Object.keys(S.pos).length} positions, ${cr(SIM.cost)} deployed. Release deadlines at D-30, D-21, D-14 and D-7.`);
    SIM.run = setInterval(() => { SIM.t = Math.max(0, SIM.t - SIM.speed); simStep(false); }, 110);
  };
  $("#reset").onclick = () => { stopSim(); simSetup(); $("#feed").innerHTML = ""; $("#fin").innerHTML = ""; };
  $("#spd").onchange = e => SIM.speed = +e.target.value;
  $("#world").onchange = e => { SIM.world = e.target.value; stopSim(); simSetup(); $("#feed").innerHTML = ""; $("#fin").innerHTML = ""; };
  $("#draw").onclick = () => { SIM.s = Math.floor(Math.random() * S.M.D[0].length); stopSim(); simSetup(); $("#feed").innerHTML = ""; $("#fin").innerHTML = ""; flash("Drew simulated season #" + (SIM.s + 1)); };
}

/* ===== STRATEGY ===== */
function vStrategy() {
  return hero("Strategy lab", "What happens when the budget or the risk appetite changes? Each point below is a full optimisation of the book, solved live in your browser.",
    `<div class="row"><button class="btn" id="sw" ${S.busy || !S.ready ? "disabled" : ""}>Run budget sweep (10 solves)</button><button class="btn o" id="dl" ${S.busy || !S.ready ? "disabled" : ""}>Run risk dial (5 solves)</button></div>`) +
  `<div class="grid two"><div class="pn"><h2>Profit and worst case by budget</h2>${S.front ? `<svg class="chart" id="fr" role="img" aria-label="Budget frontier"></svg><label for="hu" style="margin-top:10px">Hurdle rate on the last rupee <output id="huo">8%</output></label><input id="hu" type="range" min="0" max="20" value="8"><div id="rec" class="big" style="font-size:20px"></div>` : `<p class="mu">Press Run budget sweep.</p>`}</div>
  <div class="pn"><h2>Return on each extra rupee</h2>${S.front ? `<svg class="chart" id="mg" role="img" aria-label="Marginal return"></svg><p class="mu" style="font-size:12.5px">Every extra crore buys a less certain SKU. When this line drops under your cost of capital, stop adding budget.</p>` : `<p class="mu">Waiting for the sweep.</p>`}</div></div>
  <div class="grid two" style="margin-top:12px"><div class="pn"><h2>Risk dial: λ trades expected profit for a safer worst case</h2>${S.dial ? `<svg class="chart" id="rd" role="img" aria-label="Risk dial"></svg>` : `<p class="mu">Press Run risk dial.</p>`}</div>
  <div class="pn scroll"><h2>Sweep table</h2>${S.front ? `<table><thead><tr><th>Budget</th><th>Used</th><th>Expected</th><th>Bad season</th><th>ROI</th><th>₹ per extra ₹</th></tr></thead><tbody>${S.front.map(f => `<tr><td class="num">₹${f.b} Cr</td><td class="num">${cr(f.spend)}</td><td class="num up">${cr(f.mean)}</td><td class="num ${sgn(f.p5)}">${cr(f.p5)}</td><td class="num">${(f.mean / Math.max(f.spend, 1) * 100).toFixed(1)}%</td><td class="num">${f.marg ? f.marg.toFixed(3) : "-"}</td></tr>`).join("")}</tbody></table>` : ""}</div></div>`;
}
function aStrategy() {
  $("#sw").onclick = async () => {
    S.busy = true; $("#sw").disabled = true; const bs = [3, 6, 10, 15, 20, 25, 30, 35, 40, 50], out = [];
    for (const b of bs) { eng(`Sweep: solving ₹${b} Cr (${out.length + 1}/10)…`); const r = await call("solve", opts({ budget: b * 1e7, S: 100 })); out.push({ b, spend: r.res.spend, mean: r.res.mean, p5: r.res.p5 }); }
    out.forEach((f, i) => f.marg = i ? (f.mean - out[i - 1].mean) / ((f.b - out[i - 1].b) * 1e7) : 0);
    S.front = out; S.busy = false; eng("Sweep done: 10 optimisations", "ok"); render();
  };
  $("#dl").onclick = async () => {
    S.busy = true; $("#dl").disabled = true; const out = [];
    for (const l of [0, 0.5, 1, 2, 4]) { eng(`Risk dial: λ = ${l}…`); const r = await call("solve", opts({ lam: l, S: 100 })); out.push({ l, mean: r.res.mean, p5: r.res.p5 }); }
    S.dial = out; S.busy = false; eng("Risk dial done", "ok"); render();
  };
  if (S.front) {
    const F = S.front;
    linechart($("#fr"), F.map(f => f.b), [{ v: F.map(f => f.mean / 1e7), c: "#19C37D", dots: 1 }, { v: F.map(f => f.p5 / 1e7), c: "#F0435A", dash: "5 4", dots: 1 }], { xf: v => "₹" + v, yf: v => "₹" + v.toFixed(1) });
    linechart($("#mg"), F.slice(1).map(f => f.b), [{ v: F.slice(1).map(f => f.marg), c: "#F5B82E", dots: 1 }], { xf: v => "₹" + v, yf: v => v.toFixed(2) });
    const rec = () => { const h = +$("#hu").value; $("#huo").textContent = h + "%"; const ok = F.filter((f, i) => i === 0 || f.marg * 100 >= h).pop(); $("#rec").innerHTML = `Deploy <span class="gold">₹${ok.b} Cr</span> <span class="mu" style="font-size:14px;font-family:var(--sans)">expected ${cr(ok.mean)}, worst 5% ${cr(ok.p5)}</span>`; };
    $("#hu").oninput = rec; rec();
  }
  if (S.dial) linechart($("#rd"), S.dial.map(d => d.l), [{ v: S.dial.map(d => d.mean / 1e7), c: "#19C37D", dots: 1 }, { v: S.dial.map(d => d.p5 / 1e7), c: "#F0435A", dots: 1 }], { xf: v => "λ " + v, yf: v => "₹" + v.toFixed(2) });
}

/* ===== BLACK SWAN ===== */
const SWANS = [["dest_crash", "🏜️ Dubai crash", "Dubai demand −35% overnight"], ["inr_fall", "💸 Rupee falls 8%", "Outbound demand −16%, INR prices +8%"], ["cancel_spike", "🦠 Cancellation wave", "Cancellations +15 points"], ["capacity_cut", "✈️ Airline cuts seats", "Fares +12%, hotel demand −8%"], ["recession", "📉 Slowdown", "All demand −18%, prices −6%"]];
function vSwan() {
  return hero("Black swan", "Hit your current book with a shock it was not planned for, and compare with today's buying rules on the same budget. Then let the AI re-hedge the book for that world.") +
  `<div class="swan">${SWANS.map(([k, t, d]) => `<button data-sw="${k}" aria-pressed="${S.swan === k}"><b>${t}</b><span>${d}</span></button>`).join("")}</div>
  <div id="swr" style="margin-top:12px">${S.swanRes ? swanHTML() : `<div class="pn mu">Pick a shock.</div>`}</div>`;
}
function swanHTML() {
  const r = S.swanRes, rows = Object.entries(r.res), mx = Math.max(...rows.map(([, v]) => Math.abs(v.p5)), 1);
  return `<div class="grid two"><div class="pn"><h2>Bad-season profit after the shock (1 in 20)</h2>${rows.map(([k, v]) => `<div style="display:grid;grid-template-columns:170px 1fr 110px;gap:10px;align-items:center;margin:10px 0"><span>${esc(k)}</span><div class="bar" style="height:14px"><i style="width:${Math.abs(v.p5) / mx * 100}%;background:${v.p5 < 0 ? "var(--dn)" : "var(--up)"}"></i></div><span class="num ${sgn(v.p5)}">${cr(v.p5)}</span></div>`).join("")}</div>
  <div class="pn"><h2>Full picture</h2><table><thead><tr><th>Book</th><th>Expected</th><th>Bad season</th><th>Loss chance</th></tr></thead><tbody>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num ${sgn(v.mean)}">${cr(v.mean)}</td><td class="num ${sgn(v.p5)}">${cr(v.p5)}</td><td class="num">${Math.round(v.lossProb * 100)}%</td></tr>`).join("")}</tbody></table>
  <button class="btn" id="hedge" style="margin-top:12px">🛡️ Re-hedge my book for this shock</button></div></div>`;
}
function aSwan() {
  $$("[data-sw]").forEach(b => b.onclick = async () => {
    if (!S.pos || !Object.keys(S.pos).length) { flash("Build a portfolio first (Portfolio → Auto-trade)"); return; }
    S.swan = b.dataset.sw; $$("[data-sw]").forEach(x => x.setAttribute("aria-pressed", x === b)); eng("Shocking the book…");
    const r = await call("evaluate", opts({ shock: S.swan, plans: Object.assign({ "Your book": portfolio().x }, S.base || {}) }));
    S.swanRes = { res: r.res }; eng("Shock scored", "ok"); $("#swr").innerHTML = swanHTML(); bindHedge();
  });
  bindHedge();
}
function bindHedge() { const h = $("#hedge"); if (h) h.onclick = async () => { await autoTrade({ shock: S.swan }, "AI re-hedge: " + S.swan); flash("Book re-hedged for the shock. Check it on Portfolio."); }; }

/* ===== SIGNALS ===== */
function vSignals() {
  const st = Object.values(destStats()).sort((a, b) => Math.abs(b.mom) - Math.abs(a.mom));
  const cards = st.map(s => {
    const k = S.M.skus.filter(x => x.dest === s.d), w = Math.min(...k.map(x => x.dtt)), leadD = (s.lead || 6) * 7;
    const msg = s.sig === "BUY" ? `Search interest is ${pc(s.mom)} vs last year and leads bookings by ${s.lead} weeks. Demand for the peak is building: lock blocks before quotes climb (window ~${Math.max(0, w - leadD)} days).` : s.sig === "AVOID" ? `Search interest is ${pc(s.mom)} vs last year. Bookings usually follow ${s.lead} weeks later: keep positions small and refundable.` : `Search interest is flat (${pc(s.mom)}). Buy only steady, refundable blocks; let the optimiser size them.`;
    return `<div class="ev ${s.sig === "BUY" ? "up" : s.sig === "AVOID" ? "dn" : "gold"}"><span class="chip ${s.sig}">${s.sig}</span><span><b>${esc(nm(s.d))}</b> · ${esc(msg)}</span></div>`;
  }).join("");
  const sel = S.dest;
  return hero("Signals", "Alerts generated from the data that moves first. Search interest leads bookings by 4 to 8 weeks depending on the destination, so it is the early warning the desk buys on.") +
  `<div class="grid two"><div class="pn"><h2>Alert feed</h2><div class="feed" style="max-height:none">${cards}</div></div>
  <div class="pn"><h2>Lead-lag proof</h2><select id="sd" aria-label="Destination">${st.map(s => `<option value="${s.d}" ${s.d === sel ? "selected" : ""}>${esc(nm(s.d))} · leads ${s.lead ?? "-"} wk · r ${s.corr ?? "-"}</option>`).join("")}</select>
  <svg class="chart" id="ll" role="img" aria-label="Search versus demand" style="margin-top:10px"></svg><p class="mu" style="font-size:12.5px">Blue: search interest shifted forward by its lead. Green: actual demand. When they overlap, search is a reliable early warning.</p>
  <h2 style="margin-top:12px">Lead time by destination</h2><div id="lb"></div></div></div>`;
}
function aSignals() {
  const draw = () => {
    const d = $("#sd").value, h = S.M.hist && S.M.hist[d]; if (!h) return; S.dest = d;
    const n = 104, dem = h.dem.slice(-n), si = h.si, L = h.lead, mD = dem.reduce((a, b) => a + b, 0) / dem.length;
    const shifted = Array.from({ length: n }, (_, j) => { const k = h.si.length - n + j - L; return k >= 0 ? si[k] : NaN; }), mS = shifted.filter(isFinite).reduce((a, b) => a + b, 0) / shifted.filter(isFinite).length;
    linechart($("#ll"), dem.map((_, j) => j - n), [{ v: dem.map(v => v / mD * 100), c: "#19C37D" }, { v: shifted.map(v => v / mS * 100), c: "#4C9BFF", dash: "5 4" }], { h: 240, xf: v => v + "w", yf: v => v.toFixed(0) });
  };
  $("#sd").onchange = draw; draw();
  const st = Object.values(destStats()).sort((a, b) => (b.lead || 0) - (a.lead || 0));
  $("#lb").innerHTML = st.map(s => `<div style="display:grid;grid-template-columns:90px 1fr 50px;gap:8px;align-items:center;margin:5px 0"><span>${esc(nm(s.d))}</span><div class="bar"><i style="width:${(s.lead || 0) / 9 * 100}%;background:var(--sky)"></i></div><span class="num">${s.lead ?? "-"} wk</span></div>`).join("");
}

/* ===== DATA ===== */
const TPL = "id,product,dest,cost,spot,allotment,refund,release_days,p10,p50,p90\nH-GOA-01-W51,hotel,GOA,10200,12900,300,0.6,21,120,180,260\nH-GOA-02-W51,hotel,GOA,8600,10300,240,0.05,14,90,140,210\nA-BOMGOA-1-W51,air,GOA,6200,7600,180,0.0,14,70,110,160\nH-DXB-01-W52,hotel,DXB,16000,19300,320,0.7,21,140,210,300\nA-BOMDXB-1-W52,air,DXB,18000,22500,170,0.08,30,60,95,140\nH-LHR-01-W51,hotel,LHR,21000,24500,150,0.5,14,40,80,140\nA-DELLHR-1-W51,air,LHR,40000,48500,80,0.05,30,25,45,80\nH-BKK-01-W52,hotel,BKK,12000,14800,280,0.65,21,110,170,250";
function vData() {
  return hero("Your data", "Paste or upload your own book of SKUs. The terminal simulates correlated futures for them, then every page (market, AI auto-trade, season live, black swan, strategy) runs on your data.") +
  `<div class="grid two"><div class="pn"><h2>CSV · ${esc(TPL.split("\n")[0])}</h2><textarea id="csv" spellcheck="false" aria-label="CSV data">${esc(store.get("csv", TPL))}</textarea>
  <div class="row" style="margin-top:10px"><input type="file" id="file" accept=".csv,text/csv" aria-label="Load a CSV file"><button class="btn" id="load">Load into terminal</button><button class="btn o" id="rst">Back to TBO simulation</button></div><div id="dm" class="mu" style="margin-top:8px">${S.custom ? "Running on your uploaded book." : "Running on the simulated TBO market."}</div></div>
  <div class="pn"><h2>How rows become futures</h2><p class="mu">Demand is log-normal fitted to your P10/P50/P90. A shared destination factor (ρ 0.16) and a small global factor (ρ 0.03) make hotel and air into one destination move together. Cancellations average 30% hotel, 9% air. Sell price moves with demand (elasticity 0.26). An unsold unit released in time is worth refund × cost × 85%.</p></div></div>`;
}
function rn(r) { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function buildMarket(csv, NS2 = 200) {
  const ls = csv.trim().split(/\r?\n/), hd = ls[0].split(",").map(s => s.trim().toLowerCase()), need = TPL.split("\n")[0].split(",");
  const miss = need.filter(c => !hd.includes(c)); if (miss.length) throw new Error("Missing columns: " + miss.join(", "));
  const ix = c => hd.indexOf(c);
  const skus = ls.slice(1).filter(l => l.trim()).map((l, n) => {
    const c = l.split(",").map(s => s.trim()), num = k => { const v = parseFloat(c[ix(k)]); if (!isFinite(v)) throw new Error(`Row ${n + 2}: ${k} is not a number`); return v; };
    const product = c[ix("product")].toLowerCase(); if (!["hotel", "air"].includes(product)) throw new Error(`Row ${n + 2}: product must be hotel or air`);
    const p10 = num("p10"), p50 = num("p50"), p90 = num("p90"); if (!(p10 > 0 && p10 <= p50 && p50 <= p90)) throw new Error(`Row ${n + 2}: need 0 < p10 ≤ p50 ≤ p90`);
    const rf = Math.min(1, Math.max(0, num("refund")));
    return { id: c[ix("id")], unit: c[ix("id")], product, dest: c[ix("dest")].toUpperCase(), week: (n % 4) + 49, star: 0, allot: num("allotment"), contract: rf >= 0.9 ? "free_sale" : rf > 0.2 ? "allotment" : "hard_block", refund: rf, release: num("release_days"), quote: num("cost"), spot: num("spot"), dtt: 70, cost: num("cost"), pav: 1, p10, p50, p90, buy_dtt: 70, reasons: "uploaded SKU" };
  });
  if (!skus.length) throw new Error("No data rows");
  let sd = 12345; const r = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  const G = Array.from({ length: NS2 }, () => rn(r)), F = {}; skus.forEach(k => F[k.dest] = F[k.dest] || Array.from({ length: NS2 }, () => rn(r)));
  const D = [], P = [];
  skus.forEach(k => { const sg = Math.min(1.5, Math.max(.05, (Math.log(k.p90) - Math.log(k.p10)) / 2.563)), mu = Math.log(k.p50), cm = k.product === "hotel" ? .3 : .09, d = [], p = [];
    for (let s = 0; s < NS2; s++) { const z = Math.sqrt(.03) * G[s] + Math.sqrt(.16) * F[k.dest][s] + Math.sqrt(.81) * rn(r), cn = Math.min(.9, Math.max(0, cm + .06 * rn(r))); d.push(+(Math.exp(mu + sg * z) * (1 - cn)).toFixed(1)); p.push(Math.round(k.spot * Math.exp(.26 * sg * z))); }
    D.push(d); P.push(p); });
  return { S: NS2, skus, D, P };
}
function aData() {
  $("#file").onchange = async e => { const f = e.target.files[0]; if (f) $("#csv").value = await f.text(); };
  $("#load").onclick = async () => {
    try { const mk = buildMarket($("#csv").value); store.set("csv", $("#csv").value); await call("custom", { market: mk }); S.M = mk; S.custom = true; S.pos = {}; S.aiPb = null; S.base = null; S.front = S.dial = S.swanRes = null; S.dest = mk.skus[0].dest; S.sku = null;
      S.cfg.budget = Math.max(1, Math.round(mk.skus.reduce((a, k) => a + k.cost * k.p50 * .5, 0) / 1e7)); saveCfg(); go("portfolio"); await autoTrade(); }
    catch (e) { $("#dm").innerHTML = `<span class="dn">${esc(e.message)}</span>`; }
  };
  $("#rst").onclick = () => boot(true);
}

/* ===== GUIDE ===== */
const TOUR = [["🏨", "A hotel or flight block is a stock", "Each SKU (say, 300 Dubai rooms for Christmas week) has a cost today, an expected sell price, and an uncertain demand. Buying it early earns the spread; unsold units are your loss."],
  ["📈", "Signals move first", "Search interest rises 4-8 weeks before bookings. The watchlist and ticker show that momentum as BUY, HOLD or AVOID."],
  ["⚡", "The AI desk sizes the book", "One optimiser picks how much of every SKU to buy inside your budget, while limiting the average loss of the worst 5% of seasons. It runs in your browser in seconds."],
  ["🛡️", "Stop-loss is automatic", "At each block's release deadline, if bookings are behind pace the desk hands back the surplus while the refund still applies. Watch it happen in Season live."]];
function vGuide() {
  return hero("Guide", "How to read the terminal, what is real and what is simulated.") + `<div class="grid two"><div class="pn">${TOUR.map(([i, t, d]) => `<div class="tour-k" style="display:grid;grid-template-columns:44px 1fr;gap:10px;margin:12px 0"><span style="font-size:26px">${i}</span><span><b>${t}</b><br><span class="mu">${d}</span></span></div>`).join("")}<button class="btn" id="tourb">Show the intro again</button></div>
  <div class="pn"><h2>What runs where</h2><p>Forecasting (EM unconstraining, LightGBM quantiles, price-path model) runs in the Python engine nightly and ships here as the simulated TBO market. The optimiser (Mean-CVaR LP, HiGHS compiled to WebAssembly), portfolio valuation, stress tests, budget sweeps and the season simulator all run live in this page.</p>
  <h2 style="margin-top:12px">Honest limits</h2><p class="mu">Figures come from a market simulator calibrated to public data, not TBO data. Refund shares, release deadlines and pre-buy discounts are assumptions to validate with TBO. A modelled worst-case limit is a risk target, not a guaranteed stop-loss.</p>
  <h2 style="margin-top:12px">Team</h2><p>The Musafirs, IIT Guwahati: Samiksha Mitra and Rupangkan Mazumdar · TBO VoyageHack 4.0</p><p><a href="story.html" style="color:var(--gold)">Read the one-page product story</a></p></div></div>`;
}
function showTour() {
  const d = document.createElement("div"); d.className = "tour"; d.setAttribute("role", "dialog"); d.setAttribute("aria-modal", "true"); d.setAttribute("aria-label", "How InvenAlpha works");
  d.innerHTML = `<div class="card"><h2>Welcome to the InvenAlpha terminal</h2><p class="mu" style="margin:0">Trade hotel rooms and flight seats like stocks, before prices and demand rise.</p>${TOUR.map(([i, t, x]) => `<div class="k"><span>${i}</span><span><b>${t}</b><br><span class="mu">${x}</span></span></div>`).join("")}<button class="btn" id="tgo" style="width:100%">Start trading</button></div>`;
  document.body.append(d); const b = d.querySelector("#tgo"); b.focus(); b.onclick = () => { d.remove(); store.set("toured", 1); };
}

/* ---------- toast ---------- */
function flash(t) { const d = document.createElement("div"); d.setAttribute("role", "status"); d.style.cssText = "position:fixed;right:16px;bottom:16px;background:#17202B;border:1px solid #F5B82E;color:#E8EEF5;padding:12px 16px;border-radius:10px;z-index:60;max-width:420px;font-size:14px"; d.textContent = t; document.body.append(d); setTimeout(() => d.remove(), 3800); }

/* ---------- router ---------- */
const V = { home: [vHome, aHome], market: [vMarket, aMarket], actions: [vActions, aActions], portfolio: [vPortfolio, aPortfolio], season: [vSeason, aSeason], strategy: [vStrategy, aStrategy], swan: [vSwan, aSwan], signals: [vSignals, aSignals], data: [vData, aData], guide: [vGuide, () => { $("#tourb").onclick = () => Tour.start(); }] };
function render() {
  nav(); if (!S.M) { $("#view").innerHTML = `<div class="pn" style="margin-top:20px;text-align:center;padding:40px"><div class="big gold">Loading market…</div><p class="mu">Fetching 240 SKUs, 200 simulated seasons and the HiGHS optimiser (4 MB).</p></div>`; return; }
  if (page() !== "season") stopSim();
  $("#view").innerHTML = V[page()][0](); tape();
  try { V[page()][1](); } catch (e) { console.error(e); }
}
addEventListener("hashchange", () => { const h = location.hash.slice(1); if (h && h !== CUR) go(h); });

async function boot(reset) {
  render(); eng("Loading the HiGHS optimiser (4 MB)…");
  try {
    const mk = window.IA_MARKET; let r;
    try { call = workerBackend(); r = await call("init", { market: mk }); }
    catch (e) { eng("Worker blocked here: loading the optimiser on the page instead…"); call = localBackend(); r = await call("init", { market: mk }); }
    S.M = mk; S.custom = false; S.ready = true; S.front = S.dial = S.swanRes = null;
    if (reset) { S.pos = null; }
    eng(`Market open · ${r.n} SKUs · ${r.S} futures`, "ok"); render();
    const fresh = !S.pos || !Object.keys(S.pos).length;
    S.busy = true; const sv = await call("solve", opts()); S.ai = sv.res; S.aiPb = sv.playbook; const b = await call("baselines", opts()); S.base = b.res; S.busy = false;
    if (fresh) { S.pos = {}; S.M.skus.forEach((k, i) => { if (sv.res.x[i] >= 1) S.pos[k.id] = Math.round(sv.res.x[i]); }); S.orders.push({ t: new Date().toLocaleTimeString("en-IN"), id: "AI auto-trade", q: Object.keys(S.pos).length, by: "AI", px: sv.res.spend }); savePos(); }
    eng(`AI desk ready · solved ${(S.M.skus.length * 201 + 201).toLocaleString("en-IN")}-variable LP in ${(sv.res.solveMs / 1000).toFixed(1)} s`, "ok"); render();
  } catch (e) { eng("Optimiser failed to load: " + e.message, "err"); }
}
S.user = store.get("user", null);
boot(false);
if (!S.user) signIn(); else askTour();
}

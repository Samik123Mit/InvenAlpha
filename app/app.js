/* InvenAlpha buying desk. Plain-language front end over engine.js (Mean-CVaR LP, HiGHS in WebAssembly). */
{
const E = window.IAEngine, $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sg = x => x < 0 ? "−" : "", cr = (x, d = 1) => sg(x) + "₹" + Math.abs(x / 1e7).toFixed(d) + " Cr", inr = x => sg(x) + "₹" + Math.abs(Math.round(x)).toLocaleString("en-IN");
const money = x => Math.abs(x) >= 1e7 ? cr(x) : Math.abs(x) >= 1e5 ? sg(x) + "₹" + Math.abs(x / 1e5).toFixed(1) + " lakh" : inr(x);
const num = x => Math.round(x).toLocaleString("en-IN"), pct = x => Math.round(x * 100) + "%", sum = a => a.reduce((x, y) => x + y, 0), mean = a => sum(a) / a.length;
const NAME = { GOA: "Goa", JAI: "Jaipur", KER: "Kerala", DXB: "Dubai", BKK: "Bangkok", SIN: "Singapore", DPS: "Bali", MLE: "Maldives", LHR: "London", CDG: "Paris", BOM: "Mumbai", DEL: "Delhi", BLR: "Bengaluru" }, nm = d => NAME[d] || d;
const MEM = {}, store = { get(k, d) { try { const v = localStorage.getItem("ia2_" + k); return v ? JSON.parse(v) : MEM[k] ?? d; } catch (e) { return MEM[k] ?? d; } }, set(k, v) { MEM[k] = v; try { localStorage.setItem("ia2_" + k, JSON.stringify(v)); } catch (e) {} } };

/* The sample season is planned from Monday 28 Sep 2026 (ISO week 40) for December travel. */
const BASE = new Date(2026, 8, 28), HORIZON = 91, day = n => new Date(2026, 8, 28 + n), dm = n => day(n).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const T0 = k => (k.week - 40) * 7, later = k => k.buy_dtt < k.dtt, buyDay = k => later(k) ? T0(k) - k.buy_dtt : 0, backDay = k => T0(k) - k.release;
const wk = w => { const a = (w - 40) * 7, x = day(a), y = day(a + 6); return (x.getMonth() === y.getMonth() ? x.getDate() : dm(a)) + " to " + dm(a + 6); };
const LEAD = { hotel: 45, air: 30 }, canReturn = k => k.refund > .05 && k.contract !== "hard_block";
const unitWord = k => k.product === "hotel" ? "room-nights" : "seats";
function supplier(k) { let m; if ((m = /^H-([A-Z]{3})-(\d+)/.exec(k.id))) return `${nm(m[1])} Hotel ${+m[2]}`; if ((m = /^A-([A-Z]{3})([A-Z]{3})-(\d+)/.exec(k.id))) return `${nm(m[1])} to ${nm(m[2])}, flight ${m[3]}`; return k.unit; }

const S = { M: null, custom: false, cfg: { budget: 30, lam: .5, ...store.get("cfg", {}) }, O: store.get("orders", null), T: store.get("track", { day: 35, sold: {}, ret: {} }), F: { p: "hotel", d: "GOA", w: 51, rooms: 40, nights: 3, seats: 40, sure: 1, ...store.get("find", {}) }, user: store.get("user", null), page: "plan", open: null, filt: { d: "", when: "", all: false }, tf: "act", sample: null, busy: false, cell: null };
const save = () => { store.set("cfg", S.cfg); if (!S.custom) { store.set("orders", S.O); store.set("track", S.T); } store.set("find", S.F); };
let undo = null;
const snap = () => { undo = JSON.stringify([S.O, S.T, S.sample]); };
function toast(t, u) { $("#toast").innerHTML = `<div><span>${esc(t)}</span>${u ? `<button data-act="undo">Undo</button>` : "&nbsp;"}</div>`; clearTimeout(toast.t); toast.t = setTimeout(() => $("#toast").innerHTML = "", 6000); }

/* ---------- optimiser: worker first, page as fallback; loaded after the first screen is up ---------- */
let solver = null;
function getSolver() { return solver ||= (async () => { try { return await viaWorker(); } catch (e) { return await viaPage(); } })(); }
async function viaWorker() {
  const W = new Worker("worker.js"), pend = new Map(); let seq = 0;
  W.onmessage = ({ data }) => { const p = pend.get(data.id); pend.delete(data.id); if (p) data.ok ? p[0](data) : p[1](new Error(data.error)); };
  W.onerror = e => { pend.forEach(p => p[1](new Error(e.message || "worker blocked"))); pend.clear(); };
  const call = (type, opts) => new Promise((a, b) => { pend.set(++seq, [a, b]); W.postMessage({ id: seq, type, opts }); });
  await call("init", { market: { skus: S.M.skus, D: S.M.D, P: S.M.P, S: S.M.S } });
  return { solve: async o => (await call("solve", o)).res, custom: m => call("custom", { market: m }) };
}
async function viaPage() {
  const load = src => new Promise((a, b) => { const e = document.createElement("script"); e.src = src; e.onload = a; e.onerror = () => b(new Error("Could not load " + src)); document.head.append(e); });
  await load("highs.js"); await load("highs-wasm.js");
  const bin = Uint8Array.from(atob(window.HIGHS_WASM_B64), c => c.charCodeAt(0));
  const h = await window.Module({ instantiateWasm: (i, ok) => { WebAssembly.instantiate(bin, i).then(r => ok(r.instance, r.module)); return {}; } }); let M = S.M;
  return { solve: async o => { await new Promise(r => setTimeout(r, 30)); return E.solve(h, { skus: M.skus, D: M.D.map(r => r.slice(0, o.S)), P: M.P.map(r => r.slice(0, o.S)) }, o); }, custom: async m => { M = m; } };
}

/* ---------- numbers ---------- */
const idx = {}; let cost = [], salv = [];
function setMarket(m) { S.M = m; Object.keys(idx).forEach(k => delete idx[k]); m.skus.forEach((k, i) => idx[k.id] = i); cost = m.skus.map(k => k.cost); salv = m.skus.map(k => E.salvage(k, k.cost)); }
const lines = () => Object.entries(S.O || {}).filter(([id, o]) => id in idx && o.q > 0).map(([id, o]) => ({ id, o, q: o.q, i: idx[id], k: S.M.skus[idx[id]] }));
const vec = () => { const x = new Array(cost.length).fill(0); lines().forEach(l => x[l.i] = l.q); return x; };
const score = (x, m = S.M) => E.evaluate(x, cost, salv, m.D, m.P);
function one(i, q) { const D = S.M.D[i], P = S.M.P[i], v = salv[i], c = cost[i], a = D.map((d, s) => (P[s] - v) * Math.min(q, d) - (c - v) * q); return { mean: mean(a), bad: E.quant(a, .05), sells: D.filter(d => d >= q).length / D.length }; }
function room(i) { const k = S.M.skus[i], cap = Math.floor(k.allot * k.pav), held = S.O[k.id]?.q || 0, pts = []; let best = [0, 0]; for (let j = 0; j <= 50; j++) { const q = Math.round(cap * j / 50), m = one(i, q); pts.push({ q, ...m }); if (m.bad >= 0 && m.mean > best[1]) best = [q, m.mean]; } return { cap, held, pts, best: best[0], extra: Math.max(0, Math.floor((best[0] - held) / 5) * 5) }; }
function trend(d) { const h = S.M.hist?.[d]; if (!h) return null; const n = h.si.length; return { up: sum(h.si.slice(n - 8)) / sum(h.si.slice(n - 60, n - 52)) - 1, lead: h.lead }; }
const locked = o => o.st !== "draft" || o.man;

async function build() {
  const my = S.run = (S.run || 0) + 1; S.busy = false;
  const keep = {}; Object.entries(S.O || {}).forEach(([id, o]) => { if (locked(o)) keep[id] = o; });
  const ids = Object.keys(keep), spent = sum(ids.map(id => id in idx ? keep[id].q * cost[idx[id]] : 0)), key = S.cfg.budget + "_" + S.cfg.lam, hit = !S.custom && !dealt() && !ids.length && window.IA_PLANS[key];
  let x = hit;
  if (!x) {
    S.busy = true; status("AI is rebuilding your plan"); pill("AI is solving"); const t0 = performance.now();
    try {
      const left = S.cfg.budget * 1e7 - spent;
      if (left < 1e5) x = cost.map(() => 0);
      else { const n = Math.min(100, S.M.D[0].length), sv = await getSolver(); if (dealt()) await sv.custom({ skus: S.M.skus, D: S.M.D, P: S.M.P, S: S.M.S }); const r = await sv.solve({ budget: left, lam: S.cfg.lam, destCap: .25, S: n, exclude: new Set(ids) }); if (r.status !== "Optimal") throw new Error("no plan fits this budget"); x = r.x.map(q => q < 10 ? 0 : Math.floor(q / 5) * 5); }
      if (my !== S.run) return; // a newer budget replaced this one
      pill(`AI solved the plan in ${((performance.now() - t0) / 1000).toFixed(1)} s`, 1);
    } catch (e) { if (my !== S.run) return; S.busy = false; pill("AI desk ready", 1); toast("Plan not updated: " + e.message); render(); return; }
    S.busy = false;
  }
  S.O = { ...keep }; x.forEach((q, i) => { const id = S.M.skus[i].id; if (q > 0 && !keep[id]) S.O[id] = { q, st: "draft" }; }); save(); render();
}
const status = t => { const e = $("#pst"); if (e) e.textContent = t; };

/* ---------- charts ---------- */
function plot(el, xs, ser, o = {}) {
  if (!el) return; const W = el.clientWidth || 600, H = o.h || 240, l = 62, r = 14, t = 16, b = 30, all = ser.flatMap(s => s.v), lo = Math.min(0, ...all), hi = Math.max(...all, 1) * 1.08, X = v => l + (v - xs[0]) / ((o.x1 ?? xs[xs.length - 1]) - xs[0] || 1) * (W - l - r), Y = v => H - b - (v - lo) / (hi - lo || 1) * (H - t - b);
  let g = ""; for (let i = 0; i <= 3; i++) { const v = lo + (hi - lo) * i / 3; g += `<line x1="${l}" x2="${W - r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--grid)"/><text x="${l - 8}" y="${Y(v) + 4}" text-anchor="end">${o.yf(v)}</text>`; }
  if (lo < 0) g += `<line x1="${l}" x2="${W - r}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--tx)"/>`;
  (o.xt || [xs[0], xs[xs.length - 1]]).forEach((v, i, a) => g += `<text x="${X(v)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === a.length - 1 ? "end" : "middle"}">${o.xf(v)}</text>`);
  ser.forEach(s => { g += `<path d="${s.v.map((v, i) => (i ? "L" : "M") + X(xs[i]).toFixed(1) + " " + Y(v).toFixed(1)).join("")}" fill="none" stroke="${s.c}" stroke-width="3" ${s.dash ? 'stroke-dasharray="6 5"' : ""}/>`; });
  (o.mark || []).forEach(([v, n]) => g += `<line x1="${X(v)}" x2="${X(v)}" y1="${t}" y2="${H - b}" stroke="var(--tx)" stroke-dasharray="3 3"/><text x="${X(v) + (X(v) > W * .7 ? -6 : 6)}" y="${H - b - 8}" text-anchor="${X(v) > W * .7 ? "end" : "start"}" style="font-weight:700;fill:var(--tx)">${n}</text>`);
  el.setAttribute("viewBox", `0 0 ${W} ${H}`); el.setAttribute("height", H); el.innerHTML = `<g font-size="12" fill="var(--mu)" font-family="JetBrains Mono,monospace">${g}</g>`;
}
const key = a => `<p class="row sm" style="margin-top:8px">${a.map(([c, t]) => `<span><svg width="22" height="8" style="display:inline-block;width:22px;vertical-align:middle"><rect width="22" height="4" y="2" fill="${c}"/></svg> ${t}</span>`).join("")}</p>`;

const NS = "http://www.w3.org/2000/svg";
const se = (t, a, x) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); if (x != null) e.textContent = x; return e; };
function candles(svg, d, showSearch) {
  const Wd = svg.clientWidth || 800, H = 330; svg.setAttribute("viewBox", `0 0 ${Wd} ${H}`); svg.innerHTML = "";
  const h = S.M.hist && S.M.hist[d];
  if (!h) { svg.append(se("text", { x: Wd / 2, y: H / 2, "text-anchor": "middle", fill: "var(--mu)", "font-size": 14 }, "No booking history in your file. Prices and orders still work.")); return; }
  const mean = h.dem.reduce((a, b) => a + b, 0) / h.dem.length, ix = v => v / mean * 100;
  const C = []; for (let i = 0; i + 3 < h.dem.length; i += 4) { const s = h.dem.slice(i, i + 4).map(ix); C.push({ o: s[0], c: s[3], h: Math.max(...s), l: Math.min(...s), y: h.y[i], w: h.w[i], so: Math.max(...h.so.slice(i, i + 4)) }); }
  const ks = S.M.skus.filter(k => k.dest === d), wk = [...new Set(ks.map(k => k.week))].sort((a, b) => a - b);
  const fc = wk.map(w => ["p10", "p50", "p90"].map(q => ix(ks.filter(k => k.week === w).reduce((a, k) => a + k[q], 0))));
  const nC = C.length, nT = nC + 2 + fc.length, m = { l: 48, r: 14, t: 16, b: 30 };
  const smean0 = h.si.reduce((a, b) => a + b, 0) / h.si.length, sv = []; if (showSearch) for (let i = 0; i + 3 < h.si.length; i += 4) sv.push(h.si.slice(i, i + 4).reduce((a, b) => a + b, 0) / 4 / smean0 * 100);
  const all = C.flatMap(c => [c.h, c.l]).concat(fc.flat(), sv), lo = Math.min(...all) * 0.9, hi = Math.max(...all) * 1.06;
  const cw = (Wd - m.l - m.r) / nT, X = i => m.l + i * cw + cw / 2, Y = v => H - m.b - (v - lo) / (hi - lo) * (H - m.t - m.b);
  for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4; svg.append(se("line", { x1: m.l, x2: Wd - m.r, y1: Y(v), y2: Y(v), stroke: "var(--grid)" }), se("text", { x: m.l - 6, y: Y(v) + 4, "font-size": 11, "text-anchor": "end", fill: "var(--mu)", "font-family": "JetBrains Mono,monospace" }, Math.round(v))); }
  C.forEach((c, i) => {
    const up = c.c >= c.o, col = up ? "var(--up)" : "var(--dn)";
    svg.append(se("line", { x1: X(i), x2: X(i), y1: Y(c.h), y2: Y(c.l), stroke: col }));
    svg.append(se("rect", { x: X(i) - cw * 0.32, y: Y(Math.max(c.o, c.c)), width: cw * 0.64, height: Math.max(1.5, Math.abs(Y(c.o) - Y(c.c))), fill: col, rx: 1 }));
    if (c.so > 0.4) svg.append(se("circle", { cx: X(i), cy: Y(c.h) - 6, r: 2.6, fill: "var(--fc)" }));
    if (c.w <= 4) svg.append(se("text", { x: X(i), y: H - 10, "font-size": 11, "text-anchor": "middle", fill: "var(--mu)", "font-family": "JetBrains Mono,monospace" }, "Y" + (c.y + 1)));
  });
  if (showSearch) {
    const L = h.lead || 0, smean = h.si.reduce((a, b) => a + b, 0) / h.si.length, pts = [];
    for (let i = 0; i + 3 < h.si.length; i += 4) { const v = h.si.slice(i, i + 4).reduce((a, b) => a + b, 0) / 4 / smean * 100; pts.push([X(i / 4 + L / 4), Y(v)]); }
    svg.append(se("path", { d: pts.map((p, j) => (j ? "L" : "M") + p[0] + " " + p[1]).join(" "), fill: "none", stroke: "var(--sky)", "stroke-width": 2, "stroke-dasharray": "5 4" }));
  }
  const f0 = nC + 2;
  svg.append(se("rect", { x: X(nC) - cw / 2, y: m.t, width: (nT - nC) * cw, height: H - m.t - m.b, fill: "color-mix(in srgb,var(--fc) 6%,transparent)" }));
  svg.append(se("text", { x: X(nC), y: m.t + 12, "font-size": 11, fill: "var(--fc)" }, "forecast"));
  const top = fc.map((f, j) => [X(f0 + j), Y(f[2])]), bot = fc.map((f, j) => [X(f0 + j), Y(f[0])]).reverse();
  svg.append(se("path", { d: top.concat(bot).map((p, j) => (j ? "L" : "M") + p[0] + " " + p[1]).join(" ") + "Z", fill: "color-mix(in srgb,var(--fc) 22%,transparent)", stroke: "none" }));
  svg.append(se("path", { d: [[X(nC - 1), Y(C[nC - 1].c)]].concat(fc.map((f, j) => [X(f0 + j), Y(f[1])])).map((p, j) => (j ? "L" : "M") + p[0] + " " + p[1]).join(" "), fill: "none", stroke: "var(--fc)", "stroke-width": 2.4, "stroke-dasharray": "0" }));
  svg.append(se("text", { x: X(f0 + (fc.length - 1) / 2), y: H - 10, "font-size": 11, "text-anchor": "middle", fill: "var(--fc)", "font-family": "JetBrains Mono,monospace" }, "Dec"));
}
function spark(vals, up) {
  if (!vals.length) return "";
  const lo = Math.min(...vals), hi = Math.max(...vals), w = 70, h = 26;
  const d = vals.map((v, i) => (i ? "L" : "M") + (i / (vals.length - 1) * w).toFixed(1) + " " + (h - 2 - (v - lo) / (hi - lo || 1) * (h - 4)).toFixed(1)).join(" ");
  return `<svg width="${w}" height="${h}" aria-hidden="true"><path d="${d}" fill="none" stroke="${up ? "var(--up)" : "var(--dn)"}" stroke-width="1.6"/></svg>`;
}
function hist(svg, vals, marks) {
  const Wd = svg.clientWidth || 600, H = 200; svg.setAttribute("viewBox", `0 0 ${Wd} ${H}`); svg.innerHTML = "";
  const lo = Math.min(...vals), hi = Math.max(...vals), nb = 36, bw = (hi - lo) / nb || 1, c = new Array(nb).fill(0);
  vals.forEach(v => c[Math.min(nb - 1, Math.floor((v - lo) / bw))]++);
  const mx = Math.max(...c), X = v => 8 + (v - lo) / (hi - lo || 1) * (Wd - 16);
  c.forEach((n, i) => svg.append(se("rect", { x: X(lo + i * bw) + 1, y: H - 24 - n / mx * (H - 44), width: Math.max(1, (Wd - 16) / nb - 2), height: n / mx * (H - 44), fill: lo + (i + .5) * bw < 0 ? "var(--dn)" : "var(--up)", rx: 1.5 })));
  marks.forEach(([v, t, col]) => svg.append(se("line", { x1: X(v), x2: X(v), y1: 14, y2: H - 24, stroke: col, "stroke-dasharray": "4 3", "stroke-width": 1.5 }), se("text", { x: X(v) + 4, y: 12, "font-size": 11, fill: col }, t)));
  [lo, hi].forEach((v, i) => svg.append(se("text", { x: i ? Wd - 8 : 8, y: H - 6, "font-size": 11, "text-anchor": i ? "end" : "start", fill: "var(--mu)", "font-family": "JetBrains Mono,monospace" }, cr(v))));
}
const mom = t => t ? `<span class="${t.up >= 0 ? "up" : "dn"}">${t.up >= 0 ? "▲" : "▼"} ${pct(Math.abs(t.up))}</span>` : `<span class="mu">no history</span>`;
const DS = () => [...new Set(S.M.skus.map(k => k.dest))];
function tape() {
  const e = score(vec()), one_ = `<button data-to="plan"><b>YOUR PLAN</b><span class="${e.mean < 0 ? "dn" : "up"}">${cr(e.mean, 2)}</span></button>` + DS().map(d => { const ks = S.M.skus.filter(k => k.dest === d); return `<button data-dest="${esc(d)}"><b>${esc(nm(d))}</b><span class="mu">${inr(mean(ks.map(k => k.cost)))}</span>${mom(trend(d))}</button>`; }).join("");
  $("#tape").innerHTML = `<div>${one_}${one_.replace(/<button/g, '<button tabindex="-1" aria-hidden="true"')}</div>`;
}
const pill = (t, ok) => { $("#pill").className = "pill " + (ok ? "ok" : ""); $("#pill span").textContent = t; };

/* ---------- 1 plan ---------- */
const RISK = [[2, "Safe"], [.5, "Balanced"], [0, "Bold"]];
/* Market first, budget beside it: both feed one live plan. */
function outlook(d) {
  const ks = S.M.skus.map((k, i) => ({ k, i })).filter(x => x.k.dest === d), f = sum(ks.map(x => x.k.p50)), h = S.M.hist?.[d]; let vs = null;
  if (h) { const w0 = Math.min(...ks.map(x => x.k.week)), y = Math.max(...h.y.filter((_, i) => h.w[i] >= w0)), last = sum(h.dem.filter((_, i) => h.y[i] === y && h.w[i] >= w0)); vs = last ? f / last - 1 : null; }
  return { d, f, vs, t: trend(d), mg: sum(ks.map(x => (mean(S.M.P[x.i]) / x.k.cost - 1) * x.k.p50)) / f };
}
const looks = () => S.looks?.M === S.M ? S.looks.a : (S.looks = { M: S.M, a: DS().map(outlook).sort((a, b) => (b.vs ?? b.mg) - (a.vs ?? a.mg)) }).a;
const heat = v => v == null ? "" : v >= .15 ? `<span class="chip w">HOT</span>` : v <= -.15 ? `<span class="chip s">COOLING</span>` : `<span class="chip z">STEADY</span>`;
const mvt = v => Math.abs(v) < .005 ? "same" : `<span class="${v > 0 ? "up" : "dn"}">${v > 0 ? "+" : "−"}${pct(Math.abs(v))}</span>`;
function mktHtml() {
  const a = looks(), put = {}; lines().forEach(l => put[l.k.dest] = (put[l.k.dest] || 0) + l.q * l.k.cost); const mx = Math.max(1, ...Object.values(put)), h = !!S.M.hist;
  return `<table class="mt"><thead><tr><th>Destination</th>${h ? `<th class="hm">Searches vs last year</th><th>Forecast vs last December</th>` : `<th>Expected demand</th>`}<th class="hm">Margin</th><th>Your plan puts</th></tr></thead><tbody>${a.map(o => `<tr><td><button class="lk" data-dest="${esc(o.d)}">${esc(nm(o.d))}</button> ${heat(o.vs)}</td>${h ? `<td class="hm"><span class="sk">${spark(S.M.hist[o.d].si.slice(-30), o.t.up >= 0)}${mom(o.t)}</span></td><td>${o.vs == null ? "no history" : mvt(o.vs)}</td>` : `<td>${num(o.f)}</td>`}<td class="hm">${pct(o.mg)}</td><td><span class="pb"><i style="width:${(put[o.d] || 0) / mx * 100}%"></i></span><b>${put[o.d] ? cr(put[o.d]) : "₹0"}</b></td></tr>`).join("")}</tbody></table>`;
}
function resHtml() {
  const e = score(vec()), L = lines(), now = sum(L.filter(l => !later(l.k)).map(l => l.q * l.k.cost)), over = e.spend > S.cfg.budget * 1e7;
  return `<div class="st"><div><span>Plan spends</span><b class="${over ? "dn" : ""}">${cr(e.spend)}</b></div><div><span>Sign now</span><b>${cr(now)}</b></div><div><span>Average season</span><b class="${e.mean < 0 ? "dn" : "up"}">${e.mean < 0 ? "" : "+"}${cr(e.mean, 2)}</b></div><div><span>Bad season (1 in 20)</span><b class="${e.p5 < 0 ? "dn" : "up"}">${e.p5 < 0 ? "" : "+"}${cr(e.p5, 2)}</b></div></div><p class="mu sm" style="margin-top:10px">${over ? `Your orders are ${cr(e.spend - S.cfg.budget * 1e7, 2)} over this budget. Raise it or lower an order.` : S.cfg.budget * 1e7 - e.spend > 1.5e7 && S.cfg.budget * 1e7 - e.spend > S.cfg.budget * 1e6 ? `${cr(S.cfg.budget * 1e7 - e.spend)} stays unspent: no remaining stock is worth the risk.` : `${sum(e.prof.map(p => p < 0 ? 1 : 0))} of ${e.prof.length} simulated seasons lose money.`}</p>`;
}
/* pre-buy planner summary on the home page: figures come from the planner's own engine (procure-core.js) */
let PBC = null;
function prebuy() {
  const C = window.PC; if (!C) return "";
  try {
    if (!PBC) {
      const e = { search: .2, conv: .05, conv0: .05, cancel: .1, vol: .2, event: 0, cost: 10000, spot: 12000, sell: 13000, recovery: 5000, release: 0, existing: 0, maxQ: 60, budget: 1e6 }, a = C.simulate({ ...e, prev: 2, cur: 5 }), b = C.simulate({ ...e, prev: 20, cur: 25 }), d = C.day(0, C.LEELA_DAY);
      let z = 0; for (let i = 0; i < C.HZ; i++) if (!C.day(0, i).q) z++;
      const top = d.rows.slice().sort((x, y) => (y.final - y.ly) - (x.final - x.ly))[0], f = n => C.decide({ ...e, cost: 12000, spot: 15000, sell: 16500, recovery: 3000, maxQ: 200, budget: 5e6, mean: n * .9, cv: Math.sqrt(.04 + 1 / n) }).q;
      PBC = [["cmp", "Which hotel?", `Property ${b.d.profit > a.d.profit ? "B" : "A"} first`, `${b.d.q} rooms a day at B, ${a.d.q} at A`], ["cal", "Which dates?", `${d.q} rooms on 25 Jan`, `The Leela Palace Bengaluru. Zero on ${z} of ${C.HZ} dates`], ["plans", "Which rate plan?", `${top.p.room}, ${C.MEAL[top.p.meal].toLowerCase()}`, `Up ${Math.round((top.final / top.ly - 1) * 100)}% while the hotel is up ${Math.round((d.final / d.I.ly - 1) * 100)}%`], ["signals", "Real demand?", `${f(48)} to ${f(84)} rooms`, "Same 1,200 searches, 48 to 84 bookings"], ["sim", "What if?", "Change any input", "Price, demand, cancellations, refund terms"]];
    }
    return `<section class="pbx"><div class="wrap"><div class="pn"><div class="row sp"><div><h2>Pre-buy planner: which hotel, which dates, how many rooms</h2><p class="mu sm">Illustrative data. Select a card for the full working.</p></div><a class="btn go" href="procurement.html#port">Open advanced tools</a></div><div class="pbg">${PBC.map(([h, q, v, t]) => `<a href="procurement.html#${h}"><span>${q}</span><b>${esc(v)}</b><small>${esc(t)}</small></a>`).join("")}</div><p class="mu sm" style="margin-top:10px">Advanced tools: portfolio budget across 100 hotels, buy or wait, stress tests, backtest, model features, CSV upload and reports.</p></div></div></section>`;
  } catch (x) { return ""; }
}
function vPlan() {
  const a = looks(), up = a.filter(o => o.vs > .02).length, c = S.cfg, sm = S.custom;
  return prebuy() + `<div class="band"><div class="wrap"><h1>${S.M.hist ? `Demand looks higher in ${up} of ${a.length} destinations this December` : `Your stock covers ${a.length} destinations`}</h1><p class="mu">Read the market, set your budget, and see where the money goes.</p></div></div>
  <section><div class="wrap land"><div class="pn"><h2>The market now</h2><div id="mkt">${mktHtml()}</div>${S.M.hist ? `<p class="mu sm" style="margin-top:10px">Searches move 4 to 8 weeks before bookings and are already counted in the forecast. Last December's figure is what was booked, including sold-out weeks.</p>` : ""}</div>
  <div class="pn bx"><h2>Your budget</h2><div class="q"><input id="bud" type="range" min="${sm ? 1 : 5}" max="50" step="${sm ? 1 : 5}" value="${c.budget}" aria-label="Budget slider in crore" ${S.busy ? "disabled" : ""}><label class="cbx">₹<input id="budn" type="number" min="1" max="50" value="${c.budget}" aria-label="Budget in crore" ${S.busy ? "disabled" : ""}>Cr</label></div>
  <h3 style="margin-top:14px">How much risk</h3><div class="seg full" role="group" aria-label="How much risk">${RISK.map(([v, t]) => `<button data-risk="${v}" aria-pressed="${v === c.lam}">${t}</button>`).join("")}</div><p class="mu sm" id="pst" role="status" style="min-height:20px;margin-top:6px">${{ 2: "Protects the bad season first.", .5: "Weighs profit against the bad season.", 0: "Goes for the highest average profit." }[c.lam]}</p>
  <div id="res">${resHtml()}</div><a class="btn g go" href="#orders">Open the full buy list</a></div></div></section><div id="low">${lowHtml()}</div>`;
}
function lowHtml() {
  const L = lines(), val = l => l.q * l.k.cost;
  const cells = [{}, {}, {}], add = (r, d, l, v) => { const w = Math.max(0, Math.min(12, Math.floor(d / 7))); (cells[r][w] ||= { v: 0, L: [] }).v += v; cells[r][w].L.push([l, v, d]); };
  L.forEach(l => { add(0, buyDay(l.k), l, val(l)); if (canReturn(l.k)) add(1, backDay(l.k), l, val(l) * l.k.refund); add(2, T0(l.k), l, val(l)); }); S.cells = cells;
  const mx = cells.map(r => Math.max(1, ...Object.values(r).map(c => c.v))), wks = Array.from({ length: 13 }, (_, i) => i);
  const HD = [["Sign", "with suppliers"], ["Return unsold", "last date, refund value"], ["Guests travel", "value of stock"]];
  const cal = `<div class="cal"><div class="h"></div>${wks.map(w => `<div class="d">${dm(w * 7)}</div>`).join("")}${HD.map(([a, b], r) => `<div class="h">${a}<small>${b}</small></div>${wks.map(w => { const c = cells[r][w]; return c ? `<button class="c ${["", "g", "t"][r]}" data-cell="${r}_${w}" aria-pressed="${S.cell === r + "_" + w}" aria-label="${a}, week of ${dm(w * 7)}, ${money(c.v)}">${(c.v / 1e7).toFixed(c.v < 1e6 ? 2 : 1)}<i style="height:${Math.max(4, c.v / mx[r] * 78)}px"></i></button>` : `<div class="c"></div>`; }).join("")}`).join("")}</div>`;
  const ds = [...new Set(S.M.skus.map(k => k.dest))].map(d => { const a = L.filter(l => l.k.dest === d), v = sum(a.map(val)); return { d, v, h: sum(a.filter(l => l.k.product === "hotel").map(l => l.q)), f: sum(a.filter(l => l.k.product === "air").map(l => l.q)), p: sum(a.map(l => one(l.i, l.q).mean)), share: sum(a.map(l => l.q)) / sum(S.M.skus.filter(k => k.dest === d).map(k => k.p50)), back: v ? sum(a.map(l => canReturn(l.k) ? val(l) * l.k.refund : 0)) / v : 0, t: trend(d) }; }).sort((a, b) => b.v - a.v);
  return `<section><div class="wrap g2"><div class="pn"><h2>When the money moves</h2><p class="mu">₹ crore, by week. Each row has its own scale. Select a bar to see the orders behind it.</p><div class="scroll" tabindex="0" aria-label="Buying calendar">${cal}</div><div id="pick">${pick()}</div></div><div class="pn"><h2>200 simulated seasons</h2><p class="mu">Profit of this plan in each one. Red would be a loss.</p><svg id="ph" role="img" aria-label="Spread of profit across simulated seasons" style="margin-top:12px"></svg></div></div></section>
  <section><div class="wrap"><div class="pn"><h2>What the plan buys</h2><table class="stack"><thead><tr><th>Destination</th><th>Hotel room-nights</th><th>Flight seats</th><th>Spend</th><th>Average profit</th><th>Share of expected demand</th><th>Refundable</th></tr></thead><tbody>${ds.map(r => `<tr><td><button class="lk" data-dest="${esc(r.d)}">${esc(nm(r.d))}</button></td><td data-l="Hotel room-nights">${num(r.h)}</td><td data-l="Flight seats">${num(r.f)}</td><td data-l="Spend">${money(r.v)}</td><td data-l="Average profit" class="${r.p < 0 ? "dn" : "up"}">${money(r.p)}</td><td data-l="Share of expected demand">${pct(r.share)}</td><td data-l="Refundable">${pct(r.back)}</td></tr>`).join("")}</tbody></table></div></div></section>`;
}
/* While the slider moves, round budgets come from ready-made plans, so everything updates at once. */
function liveBudget(v) {
  $("#budn").value = v; const p = !S.custom && !dealt() && !Object.values(S.O || {}).some(locked) && window.IA_PLANS[v + "_" + S.cfg.lam]; if (!p) return;
  S.run = (S.run || 0) + 1; S.busy = false; status(""); pill("AI desk ready", 1); S.cfg.budget = v; S.cell = null; S.O = {}; p.forEach((q, i) => { if (q > 0) S.O[S.M.skus[i].id] = { q, st: "draft" }; }); save();
  $("#mkt").innerHTML = mktHtml(); $("#res").innerHTML = resHtml(); $("#low").innerHTML = lowHtml(); aPlan();
}
function aPlan() { const e = score(vec()); if (e.spend) hist($("#ph"), e.prof, [[e.p5, "bad season", "var(--dn)"], [e.mean, "average", "var(--fc)"]]); }
function pick() { if (!S.cell) return ""; const [r, w] = S.cell.split("_"), c = S.cells[r][w]; if (!c) return ""; const v = ["to sign", "refund value", "of stock"][r]; return `<div class="pick"><b>${["Sign", "Return unsold stock", "Guests travel"][r]}, week of ${dm(w * 7)}: ${c.L.length} orders</b><ul>${c.L.sort((a, b) => b[1] - a[1]).slice(0, 8).map(([l, x, d]) => `<li>${esc(supplier(l.k))}, ${r == 2 ? "" : `by ${dm(d)}, `}${num(l.q)} ${unitWord(l.k)}, ${money(x)} ${v}</li>`).join("")}</ul>${c.L.length > 8 ? `<p class="sm" style="margin-top:6px">And ${c.L.length - 8} more. <a href="#orders">See all orders</a></p>` : ""}</div>`; }

/* ---------- 2 find ---------- */
const need = () => S.F.p === "hotel" ? S.F.rooms * S.F.nights : S.F.seats;
function rowsFor() {
  const F = S.F, q = need();
  return S.M.skus.map((k, i) => ({ k, i })).filter(r => r.k.product === F.p && r.k.dest === F.d && (!F.w || r.k.week === F.w)).map(r => {
    const m = room(r.i), left = Math.max(0, m.cap - m.held), unit = mean(S.M.P[r.i]) - r.k.cost, a = one(r.i, m.held);
    if (F.sure) return { ...r, m, left, unit, take: Math.min(q, left), gain: unit * Math.min(q, left), ok: unit <= 0 || !left ? 0 : left >= q ? 2 : 1 };
    const take = Math.min(q, m.extra); return { ...r, m, left, unit, take, gain: one(r.i, m.held + take).mean - a.mean, ok: !take ? 0 : take >= q ? 2 : 1 };
  }).sort((a, b) => b.ok - a.ok || b.gain - a.gain);
}
const verdict = r => r.ok === 2 ? `<span class="chip">BUY ${num(r.take)}</span>` : r.ok ? `<span class="chip w">BUY ${num(r.take)} MAX</span>` : `<span class="chip ${r.m.held && !S.F.sure ? "s" : "x"}">${r.m.held && !S.F.sure ? "ENOUGH" : "SKIP"}</span>`;
function vFind() {
  const F = S.F, ds = DS(), ws = [...new Set(S.M.skus.map(k => k.week))].sort(); if (!ds.includes(F.d)) F.d = ds[0]; if (F.w && !ws.includes(F.w)) F.w = 0;
  const q = need(), rows = rowsFor(), good = rows.filter(r => r.ok === 2).length, w = F.p === "hotel" ? "room-nights" : "seats"; if (!rows.some(r => r.k.id === S.open)) { S.open = rows[0]?.k.id || null; S.tq = null; }
  const sel = (id, l, o, v) => `<select id="${id}" aria-label="${l}">${o.map(([a, t]) => `<option value="${esc(a)}" ${a === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
  return `<h1 class="vh">Market</h1><div class="band"><div class="wrap"><div class="pn row sp"><div class="say"><span>I need</span>${F.p === "hotel" ? `<input id="fr" type="number" min="1" max="2000" value="${F.rooms}" aria-label="Rooms"><span>rooms for</span><input id="fn" type="number" min="1" max="7" value="${F.nights}" aria-label="Nights"><span>nights in</span>` : `<input id="fs" type="number" min="1" max="2000" value="${F.seats}" aria-label="Seats"><span>seats to</span>`}${sel("fd", "Destination", ds.map(d => [d, nm(d)]), F.d)}<span>in the week</span>${sel("fw", "Travel week", ws.map(x => [x, wk(x)]).concat([[0, "any week"]]), F.w)}${sel("fc", "Who it is for", [[1, "for a confirmed client"], [0, "to sell later"]], F.sure ? 1 : 0)}</div><div class="seg" role="group" aria-label="Stock type"><button data-ft="hotel" aria-pressed="${F.p === "hotel"}">🏨 Hotels</button><button data-ft="air" aria-pressed="${F.p === "air"}">✈️ Flights</button></div></div></div></div>
  <section><div class="wrap mk"><div class="pn wl" aria-label="Watchlist"><h2>Watchlist</h2>${ds.map(d => ({ d, t: trend(d) })).sort((a, b) => (b.t?.up || 0) - (a.t?.up || 0)).map(({ d, t }) => `<button data-dest="${esc(d)}" aria-current="${d === F.d}"><b>${esc(nm(d))}</b>${S.M.hist?.[d] ? spark(S.M.hist[d].si.slice(-30), t.up >= 0) : "<span></span>"}<span class="n">${mom(t)}</span></button>`).join("")}</div>
  <div class="col"><div class="pn"><div class="row sp"><h2>${good ? `${good} of ${rows.length} suppliers can cover ${num(q)} ${w}${F.sure ? " at a profit" : " safely"}` : rows.length ? `No single supplier covers all ${num(q)} ${F.sure ? "at a profit" : "safely"}` : "No stock for this request"}</h2></div><p class="mu">${!rows.length ? "Try another week or destination." : F.sure ? "Your client is confirmed, so nothing is left unsold. Best profit first. Pick a row to open its order ticket." : good ? "Safe means it still makes money in a bad season, counting what you already plan to hold." : "Your plan already holds the safe amount here. Split the request, or try another week."}</p>
  <table class="bk stack"><thead><tr><th>Supplier</th><th>Buy price</th><th>Likely sell price</th><th>Available</th><th>Profit</th><th>AI call</th></tr></thead><tbody>${rows.map(r => `<tr data-pick="${esc(r.k.id)}" class="${r.k.id === S.open ? "sel" : ""}"><td><button aria-pressed="${r.k.id === S.open}">${esc(supplier(r.k))}<small>${r.k.star > 1 ? r.k.star + " star, " : ""}${F.w ? "" : wk(r.k.week) + ", "}${canReturn(r.k) ? `${pct(r.k.refund)} back until ${dm(backDay(r.k))}` : "no returns"}</small></button></td><td data-l="Buy price">${inr(r.k.cost)}</td><td data-l="Likely sell price">${inr(r.k.cost + r.unit)}</td><td data-l="Available">${num(r.left)}</td><td data-l="Profit" class="${r.ok ? "up" : "mu"}">${r.ok ? "+" + money(r.gain) : "none"}</td><td data-l="AI call">${verdict(r)}</td></tr>`).join("")}</tbody></table></div>
  <div class="pn"><h2>${esc(nm(F.d))} demand, last 4 years and this December</h2><p class="mu sm">Each candle is 4 weeks: green rose, red fell. Amber dot: sold out. Blue line: searches, which move first. Amber area: our forecast. 100 is normal.</p><svg id="cdl" role="img" aria-label="Demand candles for ${esc(nm(F.d))}" style="margin-top:8px"></svg></div></div>
  <div class="pn tk" id="tk" aria-label="Order ticket"></div></div></section>`;
}
function ticket() {
  const r = rowsFor().find(r => r.k.id === S.open), el = $("#tk"); if (!r) { el.innerHTML = `<h2>Order ticket</h2><p class="mu">Pick a supplier to start.</p>`; return; }
  const { k, m, i } = r, t = trend(k.dest), sure = S.F.sure, q0 = Math.max(0, Math.min(r.left, S.tq ?? r.take));
  const li = [`Expected demand is ${num(k.p50)} ${unitWord(k)}, most likely ${num(k.p10)} to ${num(k.p90)}.`, `Without a confirmed client, hold ${num(m.best)} at most. You have ${num(m.held)}.`, canReturn(k) ? `Unsold stock can go back until ${dm(backDay(k))} for ${pct(k.refund)} of the price.` : "Unsold stock cannot go back.", later(k) ? `The price should fall. Best day to buy: ${dm(buyDay(k))}.` : "The price is not expected to fall, so buy now."];
  if (t) li.push(`Searches are ${t.up >= 0 ? "up" : "down"} ${pct(Math.abs(t.up))} on last year. Bookings follow about ${t.lead} weeks later.`);
  el.innerHTML = `<div class="row sp"><h2>Order ticket</h2>${verdict(r)}</div><h3 style="margin-top:8px">${esc(supplier(k))}</h3><p class="mu sm">${wk(k.week)}. ${m.held ? num(m.held) + " already in your buy list." : "Not in your buy list yet."}</p>
  <label for="tr" class="b sm" style="display:block;margin-top:12px">How many to buy</label><div class="q"><input id="tr" type="range" min="0" max="${r.left}" value="${q0}" aria-label="Quantity slider"><input id="tn" type="number" min="0" max="${r.left}" value="${q0}" aria-label="Quantity"></div>
  <div class="st" id="ts"></div><button class="btn g" id="tb" style="width:100%;margin-top:12px" data-add="${esc(k.id)}"></button>
  <h3 style="margin-top:16px">${sure ? "If you hold extra to sell later" : "Profit by total quantity held"}</h3><svg id="wy" role="img" aria-label="Profit at each quantity"></svg>${key([["var(--up)", "average"], ["var(--dn)", "bad season"]])}<details open><summary>Why this call</summary><ul>${li.map(x => `<li>${esc(x)}</li>`).join("")}</ul></details>`;
  const pts = m.pts.filter(p => p.q <= Math.max(m.best * 2, m.held * 1.3, m.cap * .1));
  plot($("#wy"), pts.map(p => p.q), [{ v: pts.map(p => p.mean), c: "var(--up)" }, { v: pts.map(p => p.bad), c: "var(--dn)" }], { h: 170, yf: v => sg(v) + "₹" + Math.abs(v / 1e5).toFixed(1) + "L", xf: num, mark: [[m.best, "best " + num(m.best)]] });
  const upd = q => {
    q = Math.max(0, Math.min(r.left, Math.round(q) || 0)); S.tq = q; $("#tr").value = q; if (+$("#tn").value !== q) $("#tn").value = q; $("#tb").textContent = q ? `Buy ${num(q)}` : "Choose a quantity"; $("#tb").disabled = !q; $("#tb").dataset.q = q;
    const a = one(i, m.held), b = one(i, m.held + q), g = sure ? r.unit * q : b.mean - a.mean, bad = sure ? g : b.bad - a.bad;
    $("#ts").innerHTML = [["You pay", money(q * k.cost), ""], [sure ? "You earn" : "Adds on average", money(g), g < 0 ? "dn" : "up"], sure ? ["Unsold risk", "none", "up"] : ["Adds in a bad season", money(bad), bad < 0 ? "dn" : "up"], sure ? ["Left at supplier", num(r.left - q), ""] : ["Chance all sell", pct(b.sells), ""]].map(([x, y, c]) => `<div><span>${x}</span><b class="${c}">${y}</b></div>`).join("");
  };
  $("#tr").oninput = e => upd(+e.target.value); $("#tn").onchange = e => upd(+e.target.value); upd(q0);
}
function aFind() { candles($("#cdl"), S.F.d, true); ticket(); }

/* ---------- 3 orders ---------- */
const ST = { draft: "Planned", sent: "Requested", ok: "Confirmed" };
function groups() { const g = {}; lines().forEach(l => (g[l.k.unit] ||= []).push(l)); return Object.values(g).map(L => ({ u: L[0].k.unit, k: L[0].k, L: L.sort((a, b) => a.k.week - b.k.week), v: sum(L.map(l => l.q * l.k.cost)) })).sort((a, b) => b.v - a.v); }
function vOrders() {
  const all = groups(), f = S.filt, B = S.cfg.budget * 1e7, tot = sum(all.map(g => g.v)), ok = sum(lines().filter(l => l.o.st === "ok").map(l => l.q * l.k.cost));
  const G = all.filter(g => (!f.d || g.k.dest === f.d) && (!f.when || g.L.some(l => f.when === "later" ? later(l.k) && l.o.st === "draft" : f.when === "now" ? !later(l.k) && l.o.st === "draft" : l.o.st === f.when))), show = f.all ? G : G.slice(0, 12);
  return `<div class="band"><div class="wrap"><h1>${all.length} suppliers to contact</h1><p class="mu">${cr(tot)} in orders against a budget of ${cr(B, 0)}. ${ok ? cr(ok) + " confirmed so far." : "None confirmed yet."}</p><div class="bar"><i style="width:${Math.min(100, tot / B * 100)}%"></i></div>${tot > B ? `<p class="b">Over budget by ${cr(tot - B, 2)}. Lower a quantity or raise the budget on Desk.</p>` : ""}</div></div>
  <section><div class="wrap"><div class="row sp" style="margin-bottom:16px"><div class="row"><select id="od" aria-label="Destination"><option value="">All destinations</option>${[...new Set(S.M.skus.map(k => k.dest))].map(d => `<option value="${esc(d)}" ${f.d === d ? "selected" : ""}>${esc(nm(d))}</option>`).join("")}</select><select id="ow" aria-label="Show">${[["", "Every order"], ["now", "To sign now"], ["later", "To buy later"], ["sent", "Requested"], ["ok", "Confirmed"]].map(([v, t]) => `<option value="${v}" ${f.when === v ? "selected" : ""}>${t}</option>`).join("")}</select></div><button class="btn line" data-act="csv">Copy all for Excel</button></div>
  ${show.map(g => { const st = g.L.every(l => l.o.st === "ok") ? "ok" : g.L.some(l => l.o.st !== "draft") ? "sent" : "draft", n = g.L.filter(l => later(l.k)).length; return `<details class="sup" data-u="${esc(g.u)}" ${S.openU === g.u ? "open" : ""}><summary><span><span class="b">${esc(supplier(g.k))}</span><br><span class="mu sm">${n === g.L.length ? `Buy from ${dm(Math.min(...g.L.map(l => buyDay(l.k))))}` : n ? `${g.L.length - n} to sign now, ${n} later` : "Sign now"}</span></span><span>${num(sum(g.L.map(l => l.q)))} <span class="mu sm">${unitWord(g.k)}</span></span><span class="b">${money(g.v)}</span><span><span class="chip ${st === "draft" ? "w" : st === "sent" ? "s" : ""}">${ST[st].toUpperCase()}</span></span></summary><div class="in"><table class="stack"><thead><tr><th>Travel week</th><th>Quantity</th><th>Price</th><th>Total</th><th>Buy</th><th>Return unsold by</th><th>Status</th><th></th></tr></thead><tbody>${g.L.map(l => `<tr><td>${wk(l.k.week)}</td><td data-l="Quantity"><input type="number" min="0" step="5" max="${Math.floor(l.k.allot)}" value="${l.q}" data-qty="${esc(l.id)}" aria-label="Quantity, ${wk(l.k.week)}"></td><td data-l="Price">${inr(l.k.cost)}</td><td data-l="Total">${money(l.q * l.k.cost)}</td><td data-l="Buy">${later(l.k) ? dm(buyDay(l.k)) : "now"}</td><td data-l="Return unsold by">${canReturn(l.k) ? `${dm(backDay(l.k))}, ${pct(l.k.refund)} back` : "no returns"}</td><td data-l="Status"><select data-st="${esc(l.id)}" aria-label="Status, ${wk(l.k.week)}">${Object.entries(ST).map(([v, t]) => `<option value="${v}" ${l.o.st === v ? "selected" : ""}>${t}</option>`).join("")}</select></td><td><button class="btn txt" data-rm="${esc(l.id)}" aria-label="Remove ${wk(l.k.week)}">Remove</button></td></tr>`).join("")}</tbody></table><div class="row" style="margin-top:14px"><button class="btn" data-mail="${esc(g.u)}">Write the supplier email</button><button class="btn line" data-reply="${esc(g.u)}">Supplier replied</button><button class="btn line" data-okall="${esc(g.u)}">Mark all confirmed</button></div></div></details>`; }).join("") || `<div class="empty"><h2>No orders match</h2><div class="row"><button class="btn" data-act="clearf">Show every order</button></div></div>`}
  ${G.length > show.length ? `<p style="margin-top:16px"><button class="btn line" data-act="more">Show all ${G.length} suppliers</button></p>` : ""}</div></section>`;
}
function mail(u) {
  const g = groups().find(g => g.u === u), L = g.L.filter(l => l.o.st === "draft" && !later(l.k)), use = L.length ? L : g.L;
  const t = `Hello,\n\nWe are planning our December travel season and would like to book the following with you:\n\n${use.map(l => `- ${wk(l.k.week)}: ${num(l.q)} ${unitWord(l.k)} at ${inr(l.k.cost)} each${canReturn(l.k) ? `, ${pct(l.k.refund)} refundable until ${dm(backDay(l.k))}` : ", firm block"}`).join("\n")}\n\nTotal: ${inr(sum(use.map(l => l.q * l.k.cost)))}\n\nCould you confirm availability, the rate and the return terms? If anything has changed on your side, please tell us what you can offer instead.\n\nThank you,\n${S.user?.name || "Procurement team"}`;
  dlg(`<h2>Email to ${esc(supplier(g.k))}</h2><textarea id="mt" rows="15" aria-label="Email text">${esc(t)}</textarea><div class="row"><button class="btn" data-act="copymail">Copy email</button><button class="btn line" data-sent="${esc(use.map(l => l.id).join("|"))}">I sent it, mark as requested</button><button class="btn txt" data-act="close">Close</button></div>`);
}

/* ---------- supplier reply assistant: reads by fixed rules, proposes, never acts without approval ---------- */
S.deals = store.get("deals", {});
const dealt = () => !S.custom && Object.keys(S.deals).length > 0;
function applyDeals() { if (!Object.keys(S.deals).length) return; setMarket({ ...S.M, skus: S.M.skus.map(k => S.deals[k.id] ? { ...k, ...S.deals[k.id] } : k) }); }
let R = null;
function sampleReply(L) {
  const a = [...L].sort((x, y) => y.q * y.k.cost - x.q * x.k.cost), b = a[0], c = a[1], u = unitWord(b.k), cut = Math.max(5, Math.round(b.q * .7 / 5) * 5);
  return `Hello,\n\nThank you for your request. For ${wk(b.k.week)} we have only ${cut} ${u} left at ${inr(b.k.cost)}.${c ? ` For ${wk(c.k.week)} the rate is now ${inr(Math.round(c.k.cost * 1.06 / 10) * 10)}.` : ""}${a.length > 2 ? " The other weeks are fine as requested." : ""}\n\nRegards,\n${supplier(b.k)}`;
}
function replyStart(u) {
  const g = groups().find(g => g.u === u); R = { u, name: supplier(g.k), L: g.L.map(l => ({ id: l.id, k: l.k, q: l.q, i: l.i })) };
  dlg(`<h2>Reply from ${esc(R.name)}</h2><p class="mu">Paste the supplier's email. This one is a sample you can edit.</p><textarea id="rt" rows="10" aria-label="Supplier reply">${esc(sampleReply(R.L))}</textarea><div class="row"><button class="btn" data-act="replyread">Read the reply</button><button class="btn txt" data-act="close">Close</button></div>`);
}
function readReply(text, L) {
  text = text.split(supplier(L[0].k)).join(" ");
  const got = {}, miss = [], n = x => +x.replace(/,/g, "");
  const parts = text.replace(/\b(rs|inr)\./gi, "$1").split(/\n+|(?<=[.!?;])\s+/).map(t => t.trim()).filter(Boolean);
  for (const t of parts) {
    let rest = t; const hit = L.filter(l => { const a = (l.k.week - 40) * 7, x = day(a), y = day(a + 6), m = z => z.toLocaleDateString("en-IN", { month: "short" }).slice(0, 3), re = new RegExp(`\\b${x.getDate()}(?:st|nd|rd|th)?\\s*(?:${m(x)}[a-z]*\\.?)?\\s*(?:to|-|–|until|till)\\s*${y.getDate()}(?:st|nd|rd|th)?(?!\\d)\\s*(?:${m(y)}[a-z]*)?`, "i"); if (re.test(rest)) { rest = rest.replace(re, " "); return true; } return l.k.week === 52 && /christmas|x-?mas/i.test(t); });
    const to = hit.length ? hit : L.length === 1 || /\b(all|every|each)\s+(weeks?|dates?)\b/i.test(t) ? L : [], f = {}; let m;
    if ((m = /(\d{1,3})\s*%/.exec(rest)) && /refund|back|return/i.test(rest)) f.refund = Math.min(100, +m[1]) / 100; else if (/non.?refundable|no refund|no returns/i.test(rest)) f.refund = 0;
    if ((m = /(?:₹|\brs\b|\binr\b)\s*([\d,]*\d)/i.exec(rest)) || (m = /\b(?:rate|price|cost)\b[^\d%]{0,20}(\d[\d,]{3,})(?!\s*%)/i.exec(rest))) { f.cost = n(m[1]); rest = rest.replace(m[0], " "); }
    else if ((m = /\b(?:up|increased?|higher|rise|risen|more)\b\D{0,12}(\d{1,2}(?:\.\d+)?)\s*%/i.exec(rest)) || (m = /(\d{1,2}(?:\.\d+)?)\s*%\s*(?:increase|higher|more|up)\b/i.exec(rest))) f.up = 1 + m[1] / 100;
    if (/sold out|not available|unavailable|nothing left|cannot offer|can't offer/i.test(rest)) f.avail = 0;
    else if ((m = /(\d[\d,]*)\s*(?:room-nights?|rooms?|nights?|seats?|units?)\b/i.exec(rest)) || (m = /\b(?:only|up to)\s+(\d[\d,]*)(?!\s*%)\b/i.exec(rest))) f.avail = n(m[1]);
    const any = Object.keys(f).length; if (to.length && any) to.forEach(l => { const { up, ...g } = f; got[l.id] = { ...got[l.id], ...g, ...(up ? { cost: Math.round(l.k.cost * up) } : {}) }; }); else if (hit.length || any || /\d/.test(rest)) miss.push(t);
  }
  return { got, miss };
}
function replyCheck() {
  const { got, miss } = readReply($("#rt").value, R.L); R.miss = miss; R.text = $("#rt").value; const n = Object.keys(got).length;
  dlg(`<h2>${n ? `Found changes for ${n} ${n === 1 ? "week" : "weeks"}` : "No changes found"}</h2><p class="mu">Check these before the desk re-plans. Correct anything that is wrong.</p>${miss.length ? `<p class="red">Could not use: ${miss.map(t => `"${esc(t)}"`).join(" ")}</p>` : ""}
  <table class="stack rp"><thead><tr><th>Travel week</th><th>You asked for</th><th>They can give</th><th>Price each</th><th>Refund %</th></tr></thead><tbody>${R.L.map(l => { const f = got[l.id] || {}, b = v => v == null ? "" : ' class="ch"'; return `<tr data-rl="${esc(l.id)}"><td>${wk(l.k.week)}</td><td data-l="You asked for">${num(l.q)}</td><td data-l="They can give"><input type="number" min="0" data-f="avail"${b(f.avail)} value="${f.avail ?? l.q}" aria-label="They can give, ${wk(l.k.week)}"></td><td data-l="Price each"><input type="number" min="1" data-f="cost"${b(f.cost != null && f.cost !== l.k.cost ? 1 : null)} value="${f.cost ?? l.k.cost}" aria-label="Price, ${wk(l.k.week)}"></td><td data-l="Refund %"><input type="number" min="0" max="100" data-f="refund"${b(f.refund)} value="${Math.round((f.refund ?? l.k.refund) * 100)}" aria-label="Refund percent, ${wk(l.k.week)}"></td></tr>`; }).join("")}</tbody></table>
  <div class="row"><button class="btn" data-act="replyplan">Re-plan</button><button class="btn line" data-act="replyback">Back to the email</button><button class="btn txt" data-act="close">Close</button></div>`);
}
/* Re-plan around the current orders: resize this supplier, then move only the freed money to the best other options. */
function replan(deals) {
  const sk = S.M.skus.map(k => deals[k.id] ? { ...k, ...deals[k.id] } : k), c = sk.map(k => k.cost), v = sk.map(k => E.salvage(k, k.cost)), D = S.M.D, P = S.M.P, NS = D[0].length, lam = S.cfg.lam, B = S.cfg.budget * 1e7, K = Math.max(1, Math.round(.05 * NS));
  const pr = (i, q) => D[i].map((d, s) => (P[i][s] - v[i]) * Math.min(q, d) - (c[i] - v[i]) * q), cap = i => Math.floor(sk[i].allot * sk[i].pav);
  const obj = a => { const z = Array.from(a).sort((p, q) => p - q); return mean(a) + lam * sum(z.slice(0, K)) / K; };
  const old = vec(), x = old.slice(), mine = R.L.map(l => l.i); mine.forEach(i => x[i] = Math.min(x[i], cap(i))); const accept = x.slice();
  let tot = new Array(NS).fill(0); x.forEach((q, i) => { if (q > 0) { const a = pr(i, q); tot = tot.map((t, s) => t + a[s]); } });
  const spend = f => sum(x.map((q, i) => f(i) ? q * c[i] : 0)), dst = i => spend(j => sk[j].dest === sk[i].dest), typ = i => spend(j => sk[j].product === sk[i].product);
  for (let r = 0; r < 2; r++) for (const i of mine.filter(i => deals[sk[i].id])) {
    const cur = pr(i, x[i]), rest = tot.map((t, s) => t - cur[s]); let best = [obj(tot), x[i], tot];
    const mx = Math.min(cap(i), x[i] + Math.max(0, Math.floor(Math.min(B - spend(() => 1), .25 * B - dst(i), .75 * B - typ(i)) / c[i])), old[i]);
    for (let q = 0; q <= mx; q += 5) { const a = pr(i, q), t = rest.map((z, s) => z + a[s]), o = obj(t); if (o > best[0] + 1) best = [o, q, t]; }
    x[i] = best[1]; tot = best[2];
  }
  const free0 = Math.max(0, sum(old.map((q, i) => q * cost[i])) - spend(() => 1)); let free = Math.min(free0, B - spend(() => 1)); const used = new Set();
  for (let n = 0; n < 60 && free > 0; n++) {
    let b = null; const now = obj(tot), ds = {}, ts = {}; x.forEach((q, i) => { ds[sk[i].dest] = (ds[sk[i].dest] || 0) + q * c[i]; ts[sk[i].product] = (ts[sk[i].product] || 0) + q * c[i]; });
    for (let i = 0; i < x.length; i++) {
      if (mine.includes(i) || S.O[sk[i].id] && S.O[sk[i].id].st !== "draft" || used.size >= 3 && !used.has(i)) continue;
      const q = 5 * Math.max(1, Math.round(2e5 / c[i] / 5)), m = q * c[i]; if (m > free || x[i] + q > cap(i) || (ds[sk[i].dest] || 0) + m > .25 * B || (ts[sk[i].product] || 0) + m > .75 * B) continue;
      const a0 = pr(i, x[i]), a1 = pr(i, x[i] + q), t = tot.map((z, s) => z - a0[s] + a1[s]), g = (obj(t) - now) / m; if (g > 1e-4 && (!b || g > b.g)) b = { i, q, m, t, g };
    }
    if (!b) break; x[b.i] += b.q; tot = b.t; free -= b.m; used.add(b.i);
  }
  const ev = z => E.evaluate(z, c, v, D, P); return { old, x, accept, before: score(old), take: ev(accept), plan: ev(x), sk, c, left: free, freed: free0 };
}
function replyPlan() {
  const deals = {}; let bad = null;
  $$("[data-rl]").forEach(r => { const l = R.L.find(l => l.id === r.dataset.rl), g = f => { const t = r.querySelector(`[data-f=${f}]`); if (t.value === "" || +t.value < +t.min || t.max && +t.value > +t.max) bad ||= t; return +t.value; }, a = Math.round(g("avail")), c = g("cost"), rf = g("refund") / 100, d = {}; if (a < l.q) Object.assign(d, { allot: a, pav: 1 }); if (c !== l.k.cost) d.cost = c; if (Math.abs(rf - l.k.refund) > .006) Object.assign(d, { refund: rf, contract: rf > .05 && l.k.contract === "hard_block" ? "allotment" : l.k.contract }); if (Object.keys(d).length) deals[l.id] = d; });
  if (bad) return bad.focus();
  if (!Object.keys(deals).length && R.miss.length) { dlg(`<h2>I could not read part of this reply</h2><p>${R.miss.map(t => `"${esc(t)}"`).join(" ")}</p><p class="mu">Go back and type the new quantity, price or refund into the table yourself.</p><div class="row"><button class="btn" data-act="replyback">Back to the email</button><button class="btn txt" data-act="close">Close</button></div>`); return; }
  if (!Object.keys(deals).length) { dlg(`<h2>Nothing changes</h2><p>No new quantity, price or refund was found, so your plan stays the same. Read the email yourself before you confirm.</p><div class="row"><button class="btn" data-okall="${esc(R.u)}">Mark all confirmed</button><button class="btn txt" data-act="close">Close</button></div>`); return; }
  const p = replan(deals), why = i => { const d = deals[p.sk[i].id]; if (!R.L.some(l => l.i === i)) return "Best use of the freed money"; if (d.allot != null && p.x[i] === d.allot) return "All they can give"; return d.cost > cost[i] ? "Costs more now, so hold fewer" : "New terms"; };
  R.deals = deals; R.p = p; const ch = p.x.map((q, i) => i).filter(i => p.x[i] !== p.old[i]), li = ch.concat(R.L.map(l => l.i).filter(i => !ch.includes(i) && deals[p.sk[i].id]));
  const col = (t, e, h) => `<div${h ? ' class="hi"' : ""}><span>${t}</span><b class="${e.mean < 0 ? "dn" : "up"}">${cr(e.mean, 3)}</b><span>bad season ${cr(e.p5, 3)}</span></div>`;
  dlg(`<h2>Suggested new plan</h2><p class="mu">Average profit over ${S.M.D[0].length} simulated seasons. Nothing changes until you approve.${p.left > 1e5 ? ` This frees ${money(p.freed)}, and ${money(p.left)} of it stays in your budget.` : ""}</p><div class="st rs">${col("Before the reply", p.before)}${col("Accept as offered", p.take)}${col("Suggested", p.plan, 1)}</div>
  <table class="stack rp"><thead><tr><th>Order</th><th>Travel week</th><th>Was</th><th>Now</th><th>Why</th></tr></thead><tbody>${li.map(i => `<tr><td class="b">${esc(supplier(p.sk[i]))}</td><td data-l="Travel week">${wk(p.sk[i].week)}</td><td data-l="Was">${num(p.old[i])}</td><td data-l="Now" class="b">${num(p.x[i])}</td><td data-l="Why">${p.x[i] === p.old[i] ? "Still worth it at the new terms" : why(i)}</td></tr>`).join("")}</tbody></table>
  <div class="row"><button class="btn" data-act="replyok">Approve these changes</button><button class="btn txt" data-act="close">Keep my plan</button></div>`);
}
async function replyOk() {
  const { p, deals } = R, use = R.L.filter(l => p.x[l.i] > 0); S.deals = S.custom ? S.deals : { ...S.deals, ...Object.fromEntries(Object.entries(deals).map(([id, d]) => [id, { ...S.deals[id], ...d }])) }; undo = null;
  p.x.forEach((q, i) => { const id = p.sk[i].id; if (q === p.old[i]) return; if (q > 0) S.O[id] = { ...(S.O[id] || { st: "draft" }), q, man: true }; else delete S.O[id]; }); use.forEach(l => S.O[l.id].st = "sent");
  setMarket({ ...S.M, skus: p.sk }); if (!S.custom) store.set("deals", S.deals); save(); render(); getSolver().then(s => s.custom({ skus: S.M.skus, D: S.M.D, P: S.M.P, S: S.M.S })).catch(() => {});
  const t = `Hello,\n\nThank you for your reply. ${use.length ? `Please confirm the following:\n\n${use.map(l => { const k = p.sk[l.i]; return `- ${wk(k.week)}: ${num(p.x[l.i])} ${unitWord(k)} at ${inr(k.cost)} each${canReturn(k) ? `, ${pct(k.refund)} refundable until ${dm(backDay(k))}` : ", firm block"}`; }).join("\n")}\n\nTotal: ${inr(sum(use.map(l => p.x[l.i] * p.sk[l.i].cost)))}` : "We will not go ahead with these dates this season."}\n\nThank you,\n${S.user?.name || "Procurement team"}`;
  dlg(`<h2>Plan updated</h2><p class="mu">Here is the answer to ${esc(R.name)}. Copy it into your email. Nothing is sent from here.</p><textarea id="mt" rows="13" aria-label="Email text">${esc(t)}</textarea><div class="row"><button class="btn" data-act="copymail">Copy email</button><button class="btn txt" data-act="close">Done</button></div>`);
}

/* ---------- 4 track ---------- */
function tracked() {
  const T = S.sample || S.T, d = T.day;
  return lines().filter(l => S.sample || l.o.st === "ok").map(l => {
    const k = l.k, q = l.q - (T.ret[l.id] || 0), left = Math.max(0, T0(k) - d), F = Math.exp(-left / LEAD[k.product]);
    const sold = Math.min(q, T.sold[l.id] ?? (S.sample ? Math.round(S.M.D[l.i][S.sample.s] * S.sample.f * F) : 0)), known = S.sample || l.id in T.sold;
    const pace = Math.round(.9 * q * F), est = .7 * sold / F + .3 * k.p50 * .75, keep = Math.min(q, Math.max(sold, Math.ceil(est * 1.1))), n = Math.floor(q - keep);
    let a = "ok", v = 0; if (!known) a = "ask"; else if (sold >= q) a = "out"; else if (sold >= pace || n < 5) a = "ok"; else if (canReturn(k) && d <= backDay(k)) { a = "back"; v = n * k.cost * k.refund; } else { a = "cut"; v = n * k.cost; }
    return { ...l, q, sold, pace, n, a, v, left };
  }).sort((x, y) => y.v - x.v || y.q * y.k.cost - x.q * x.k.cost);
}
function vTrack() {
  const R = tracked(), T = S.sample || S.T;
  if (!R.length) return `<div class="band"><div class="wrap"><h1>Track sales and return what will not sell</h1><p class="mu">Enter what you have sold. The desk compares it with the pace you need and tells you what to return before the refund date passes.</p></div></div><section><div class="wrap"><div class="empty"><h2>No confirmed orders yet</h2><p>Confirm an order first, or look at this page with sample sales.</p><div class="row"><button class="btn" data-act="sample">Try with sample sales</button><a href="#orders">Go to the buy list</a></div></div></div></section>`;
  const back = R.filter(r => r.a === "back"), cut = R.filter(r => r.a === "cut"), act = back.concat(cut), show = (S.tf === "act" ? R.filter(r => ["back", "cut", "ask"].includes(r.a)) : R), vis = S.trAll ? show : show.slice(0, 15);
  return `<div class="band"><div class="wrap ask"><div><h1>${back.length ? `Return part of ${back.length} ${back.length === 1 ? "order" : "orders"} and get ${money(sum(back.map(r => r.v)))} back` : cut.length ? `${cut.length} ${cut.length === 1 ? "order needs" : "orders need"} a lower price` : "Nothing to return right now"}</h1><p class="mu">${num(sum(R.map(r => r.sold)))} of ${num(sum(R.map(r => r.q)))} units sold by ${dm(T.day)}. ${cut.length && back.length ? `${cut.length} more ${cut.length === 1 ? "is slow but cannot go back, so lower its" : "are slow but cannot go back, so lower their"} price.` : ""}</p></div><div class="ctl"><label for="td">Check date <output id="tdo">${dm(T.day)}</output></label><input id="td" type="range" min="0" max="${HORIZON - 7}" value="${T.day}"></div></div></div>
  <section><div class="wrap">${S.sample ? `<div class="note row sp"><span>These are sample sales on your planned orders. Nothing here changes your real orders.</span><button class="btn line" data-act="unsample">Clear sample sales</button></div>` : ""}<div class="row sp"><div class="seg" role="group" aria-label="Show"><button data-tf="act" aria-pressed="${S.tf === "act"}">Needs action</button><button data-tf="all" aria-pressed="${S.tf === "all"}">All ${R.length}</button></div></div>
  ${vis.length ? `<table class="stack"><thead><tr><th>Order</th><th>Travel week</th><th>Held</th><th>Sold</th><th>Should have sold</th><th>What to do</th><th></th></tr></thead><tbody>${vis.map(r => `<tr><td class="b">${esc(supplier(r.k))}</td><td data-l="Travel week">${wk(r.k.week)}</td><td data-l="Held">${num(r.q)}</td><td data-l="Sold"><input type="number" min="0" max="${r.q}" value="${r.a === "ask" ? "" : r.sold}" data-sold="${esc(r.id)}" aria-label="Sold, ${esc(supplier(r.k))}, ${wk(r.k.week)}"></td><td data-l="Should have sold">${num(r.pace)}</td><td data-l="What to do" ${r.a === "back" || r.a === "cut" ? "" : 'class="mu"'}>${{ ask: "Enter units sold", ok: "On pace, keep selling", out: "Sold out", back: `<span class="b">Return ${num(r.n)} by ${dm(backDay(r.k))}</span><br><span class="mu sm">${money(r.v)} back</span>`, cut: `<span class="b">Sell from ${inr(r.k.cost * 1.05)}</span><br><span class="mu sm">${num(r.n)} at risk, no refund</span>` }[r.a]}</td><td>${r.a === "back" ? `<button class="btn" data-ret="${esc(r.id)}" data-n="${r.n}">Return ${num(r.n)}</button>` : ""}</td></tr>`).join("")}</tbody></table>${show.length > vis.length ? `<p style="margin-top:16px"><button class="btn line" data-act="moretr">Show all ${show.length}</button></p>` : ""}` : `<div class="empty" style="margin-top:16px"><h2>Everything is on pace</h2><p>Move the check date forward to look further into the season.</p></div>`}</div></section>`;
}

/* ---------- 5 stress test ---------- */
const WORLD = [["1", "Season as forecast"], ["1.2", "Demand 20% higher"], ["0.75", "Demand 25% lower"], ["0.55", "Demand 45% lower"]];
const SHOCK = { base: "Season as forecast", dest_crash: "Dubai demand falls 35%", inr_fall: "Rupee falls 8%", cancel_spike: "Many more cancellations", capacity_cut: "Airlines cut seats by 20%", recession: "Travel slows down 18%" };
const Z = { s: 0, f: "1", run: null };
function vTest() {
  const x = vec(), spend = sum(x.map((q, i) => q * cost[i])), B = E.baselines(S.M, Math.max(spend, 1e5)), rule = B["Markup-first rule"], nv = B["Per-SKU newsvendor"];
  const rows = Object.entries(SHOCK).filter(([k]) => k !== "dest_crash" || S.M.skus.some(z => z.dest === "DXB")).map(([k, t]) => { const m = E.shock(S.M, k); return { t, a: score(x, m), b: score(rule, m) }; }), all = rows.flatMap(r => [r.a.p5, r.b.p5]), lo = Math.min(0, ...all), hi = Math.max(0, ...all), X = v => (v - lo) / (hi - lo || 1) * 100, bar = v => `<i class="${v < 0 ? "neg" : ""}" style="left:${X(Math.min(0, v))}%;width:${Math.abs(X(v) - X(0))}%"></i>`;
  const worst = rows.reduce((a, r) => r.a.p5 < a.a.p5 ? r : a), n0 = score(nv), a0 = rows[0].a;
  S.front = S.custom || dealt() ? null : [5, 10, 15, 20, 25, 30, 35, 40, 45, 50].map(b => ({ b, ...score(window.IA_PLANS[b + "_" + S.cfg.lam]) }));
  const top = S.front && S.front[S.front.length - 1];
  return `<div class="band"><div class="wrap"><h1>${worst.a.p5 < 0 ? `Worst case: ${esc(worst.t.toLowerCase())}` : "The plan holds up in every test"}</h1><p class="mu">${worst.a.p5 < 0 ? `A bad season would then lose ${cr(-worst.a.p5)}. The other tests are below.` : "Even a bad season under each shock below still makes money."} Tested over ${S.M.D[0].length} simulated seasons.</p></div></div>
  <section><div class="wrap"><div class="pn"><h2>Play the season</h2><div class="row" style="margin-top:14px"><button class="btn g" id="play">▶ Play the season</button><select id="zw" aria-label="Season type">${WORLD.map(([v, t]) => `<option value="${v}" ${Z.f === v ? "selected" : ""}>${t}</option>`).join("")}</select><button class="btn line" data-act="newseason">Try another season</button></div><div class="kp"><div><b id="zd">${dm(0)}</b><span>date</span></div><div><b id="zp">₹0</b><span>expected final profit</span></div><div><b id="zs">0%</b><span>of stock sold</span></div><div><b id="zr">₹0</b><span>recovered from returns</span></div></div><div class="two"><div><svg id="zc" role="img" aria-label="Cash and expected profit through the season"></svg>${key([["var(--up)", "cash so far, after paying suppliers"], ["var(--fc)", "expected final profit"]])}<p id="zf" class="b" style="margin-top:12px" role="status"></p></div><div><h3 style="margin-bottom:8px">Desk feed</h3><div class="feed" id="zl" tabindex="0"><p class="mu">Press Play to run 28 Sep to the last travel week.</p></div></div></div></div></div></section>
  <section><div class="wrap"><div class="pn"><h2>Black swan: what if something goes wrong?</h2><p class="mu">Profit in a bad season, your plan against buying the highest markups first with the same money.</p><table class="stack"><thead><tr><th>What happens</th><th style="text-align:left;width:34%">Bad season</th><th>Your plan</th><th>Highest markup first</th><th>Your chance of a loss</th></tr></thead><tbody>${rows.map(r => `<tr><td class="b">${r.t}</td><td class="full"><div class="div">${bar(r.a.p5)}${bar(r.b.p5)}<u style="left:${X(0)}%"></u></div></td><td data-l="Your plan" class="${r.a.p5 < 0 ? "red" : "up"} b">${cr(r.a.p5)}</td><td data-l="Highest markup first" class="${r.b.p5 < 0 ? "red" : ""}">${cr(r.b.p5)}</td><td data-l="Your chance of a loss">${pct(r.a.lossProb)}</td></tr>`).join("")}</tbody></table>${key([["var(--up)", "your plan"], ["var(--rule)", "highest markup first"]])}<p class="mu sm" style="margin-top:8px">Sizing each item on its own with the same forecasts averages ${cr(n0.mean, 2)}, against ${cr(a0.mean, 2)} for this plan. The plan adds limits per destination and a risk setting on top. A weaker rupee helps because stock is bought at today's price.</p></div></div></section>
  <section><div class="wrap"><div class="pn"><h2>What if the budget changes?</h2>${S.front ? `<p class="mu">${top.spend < 49e7 ? `Past about ${cr(top.spend, 0)}, extra money stays unspent: no remaining stock is worth the risk.` : ""}</p><svg id="fr" role="img" aria-label="Profit by budget" style="margin-top:14px"></svg>${key([["var(--up)", "average season"], ["var(--dn)", "bad season, 1 in 20"]])}` : `<p class="mu">Change the budget on Desk to compare. This chart covers the sample season only.</p>`}</div></div></section>`;
}
function zSetup() {
  clearInterval(Z.run); Z.run = null; Z.t = 0; Z.ser = [];
  Z.L = lines().map(l => ({ ...l, d: S.M.D[l.i][Z.s] * +Z.f, p: S.M.P[l.i][Z.s] * (+Z.f < 1 ? .97 : +Z.f > 1 ? 1.03 : 1), keep: l.q, rec: 0 })); Z.cost = sum(Z.L.map(o => o.q * o.k.cost));
}
function zStep() {
  const t = Z.t; let rev = 0, proj = 0, sold = 0, rec = 0, ret = [], slow = [], out = [];
  Z.L.forEach(o => {
    const left = Math.max(0, T0(o.k) - t), F = Math.exp(-left / LEAD[o.k.product]), bk = o.d * F;
    if (!o.done && t >= backDay(o.k)) { o.done = 1; if (bk < .9 * o.q * F) { if (canReturn(o.k)) { const est = .7 * o.d + .3 * o.k.p50 * .75; o.keep = Math.min(o.q, Math.max(est * 1.1, bk)); o.rec = o.k.refund * o.k.cost * (o.q - o.keep); if (o.q - o.keep >= 1) ret.push(o); } else slow.push(o); } }
    if (!o.out && bk >= o.keep) { o.out = 1; out.push(o); }
    const s = Math.min(o.keep, bk), w = Math.min(.85, F * 1.4), fin = left ? Math.min(o.keep, Math.max(bk, w * o.d + (1 - w) * o.k.p50 * .75)) : s;
    rev += s * o.p; proj += fin * o.p + o.rec; sold += s; rec += o.rec;
  });
  const say = (h, x) => $("#zl").insertAdjacentHTML("afterbegin", `<p><b>${dm(t)}</b>${esc(h)}${x ? ` <span class="mu">${esc(x)}</span>` : ""}</p>`), top = a => a.slice().sort((x, y) => y.q * y.k.cost - x.q * x.k.cost).slice(0, 2).map(o => supplier(o.k)).join("; ") + (a.length > 2 ? ` and ${a.length - 2} more` : "");
  if (ret.length) say(`Returned ${num(sum(ret.map(o => o.q - o.keep)))} slow units, ${money(sum(ret.map(o => o.rec)))} back.`, top(ret)); if (slow.length) say(`${slow.length} slow ${slow.length === 1 ? "order" : "orders"} cannot go back. Lower the price.`, top(slow)); if (out.length) say(`${out.length} ${out.length === 1 ? "order" : "orders"} sold out.`, top(out));
  const cash = rev + rec - Z.cost, P = proj - Z.cost, pr = Z.ser[Z.ser.length - 1]; if (pr && pr.c < 0 && cash >= 0) say("All supplier costs earned back. The rest is profit.");
  Z.ser.push({ t, c: cash, p: P }); $("#zd").textContent = dm(t); $("#zp").textContent = cr(P); $("#zp").className = P < 0 ? "red" : "up"; $("#zs").textContent = pct(sold / Math.max(1, sum(Z.L.map(o => o.keep)))); $("#zr").textContent = money(rec);
  const xs = Z.ser.length > 1 ? Z.ser.map(r => r.t) : [0, 84], v = k => Z.ser.length > 1 ? Z.ser.map(r => r[k]) : [Z.ser[0][k], Z.ser[0][k]];
  plot($("#zc"), xs, Z.ser.length > 1 ? [{ v: v("c"), c: "var(--up)" }, { v: v("p"), c: "var(--fc)" }] : [{ v: [-Z.cost, -Z.cost], c: "transparent" }], { h: 270, x1: 84, yf: v => sg(v) + "₹" + Math.abs(v / 1e7).toFixed(0) + "Cr", xf: dm, xt: [0, 28, 56, 84] });
  if (t >= 84) { clearInterval(Z.run); Z.run = null; $("#play").textContent = "Play again"; const hold = sum(Z.L.map(o => Math.min(o.q, o.d) * o.p)) - Z.cost; $("#zf").textContent = `Season over: ${P < 0 ? "a loss of " + cr(-P, 2) : cr(P, 2) + " profit"}. Without returns it would have been ${hold < 0 ? "a loss of " + cr(-hold, 2) : cr(hold, 2)}.`; }
}
function aTest() {
  zSetup(); zStep();
  $("#play").onclick = () => { if (Z.run) { clearInterval(Z.run); Z.run = null; $("#play").textContent = "Continue"; return; } if (Z.t >= 84 || !Z.t) { zSetup(); $("#zl").innerHTML = ""; $("#zf").textContent = ""; zStep(); } $("#play").textContent = "Pause"; Z.run = setInterval(() => { Z.t++; zStep(); }, 90); };
  $("#zw").onchange = e => { Z.f = e.target.value; zReset(); };
  if (S.front) plot($("#fr"), S.front.map(f => f.b), [{ v: S.front.map(f => f.mean), c: "var(--up)" }, { v: S.front.map(f => f.p5), c: "var(--dn)" }], { h: 260, yf: v => "₹" + (v / 1e7).toFixed(1) + "Cr", xf: v => "₹" + v + " Cr", xt: [5, 20, 35, 50], mark: [[Math.max(5, S.cfg.budget), "you"]] });
}
const zReset = () => { zSetup(); $("#zl").innerHTML = ""; $("#zf").textContent = ""; $("#play").textContent = "▶ Play the season"; zStep(); };

/* ---------- your data ---------- */
const TPL = "id,product,dest,cost,spot,allotment,refund,release_days,p10,p50,p90\nH-GOA-01-W51,hotel,GOA,10200,12900,300,0.6,21,120,180,260\nH-GOA-02-W51,hotel,GOA,8600,10300,240,0.05,14,90,140,210\nA-BOMGOA-1-W51,air,GOA,6200,7600,180,0.0,14,70,110,160\nH-DXB-01-W52,hotel,DXB,16000,19300,320,0.7,21,140,210,300\nA-BOMDXB-1-W52,air,DXB,18000,22500,170,0.08,30,60,95,140\nH-LHR-01-W51,hotel,LHR,21000,24500,150,0.5,14,40,80,140\nA-DELLHR-1-W51,air,LHR,40000,48500,80,0.05,30,25,45,80\nH-BKK-01-W52,hotel,BKK,12000,14800,280,0.65,21,110,170,250";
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
async function loadCsv() {
  try { const t = $("#csv").value, m = buildMarket(t); const s = await getSolver(); await s.custom(m); setMarket(m); S.custom = true; S.O = {}; S.sample = null; S.T = { day: 35, sold: {}, ret: {} }; S.cell = S.open = null; S.cfg = { ...S.cfg, budget: Math.max(1, Math.min(50, Math.round(sum(m.skus.map(k => k.cost * k.p50 * .5)) / 1e7))) }; $("#dlg").close(); go("plan"); await build(); toast(`Loaded ${m.skus.length} rows from your file`); }
  catch (e) { $("#ce").textContent = e.message; }
}

/* ---------- theme ---------- */
function skin(k) { const dark = k === "gold"; document.documentElement.dataset.skin = dark ? "gold" : "light"; store.set("theme", dark ? "gold" : "light"); $("#skin").setAttribute("aria-checked", dark); }

/* ---------- Ask InvenAlpha: every number comes from these functions; it can read the plan, never change it ---------- */
const WKS = () => [...new Set(S.M.skus.map(k => k.week))].sort((a, b) => a - b), c2 = x => +(x / 1e7).toFixed(2), p1 = x => +(x * 100).toFixed(1);
const destOf = t => { const q = String(t || "").trim().toLowerCase(), d = DS().find(d => d.toLowerCase() === q || nm(d).toLowerCase() === q); if (!d) throw new Error("Unknown destination. Use one of: " + DS().map(nm).join(", ")); return d; };
const weekOf = t => { if (t == null || t === "") return 0; const w = WKS().find(w => wk(w).toLowerCase() === String(t).trim().toLowerCase()); if (!w) throw new Error("Unknown week. Use one of: " + WKS().map(wk).join(", ")); return w; };
async function planAt(b) {
  const preset = !S.custom && !dealt() && window.IA_PLANS[b + "_" + S.cfg.lam]; if (preset) return preset;
  const sv = await getSolver(); if (dealt()) await sv.custom({ skus: S.M.skus, D: S.M.D, P: S.M.P, S: S.M.S });
  const r = await sv.solve({ budget: b * 1e7, lam: S.cfg.lam, destCap: .25, S: Math.min(100, S.M.D[0].length) }); if (r.status !== "Optimal") throw new Error("No plan fits that budget"); return r.x.map(q => q < 10 ? 0 : Math.floor(q / 5) * 5);
}
const TOOLS = {
  current_plan: { label: "Read the current plan", d: "The buyer's current plan: budget, spend, average and bad-season profit, and for each destination its spend, share, refundable share and demand forecast.", p: {}, async run() {
    const e = score(vec()), L = lines(), put = {}, ref = {}; L.forEach(l => { const v = l.q * l.k.cost; put[l.k.dest] = (put[l.k.dest] || 0) + v; if (canReturn(l.k)) ref[l.k.dest] = (ref[l.k.dest] || 0) + v; });
    return { budget_cr: S.cfg.budget, risk_setting: RISK.find(r => r[0] === S.cfg.lam)?.[1], spend_cr: c2(e.spend), average_profit_cr: c2(e.mean), bad_season_profit_cr: c2(e.p5), loss_chance_pct: p1(e.lossProb), hotel_share_pct: p1(sum(L.filter(l => l.k.product === "hotel").map(l => l.q * l.k.cost)) / (e.spend || 1)), max_share_allowed_in_one_city_pct: 25, destinations: looks().map(o => ({ name: nm(o.d), spend_cr: c2(put[o.d] || 0), share_of_spend_pct: p1((put[o.d] || 0) / (e.spend || 1)), spend_on_refundable_terms_pct: p1((ref[o.d] || 0) / (put[o.d] || 1)), forecast_vs_last_december_pct: o.vs == null ? null : p1(o.vs), margin_pct: p1(o.mg) })).sort((a, b) => b.spend_cr - a.spend_cr) }; } },
  compare_budgets: { label: "Built and compared plans", d: "Builds the best plan at each budget with the buyer's risk setting and compares them. Budgets are in crore rupees, 1 to 50, two to four of them.", p: { budgets: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 4 } }, req: ["budgets"], async run({ budgets }) {
    const B = [...new Set((budgets || []).map(Number))].filter(b => b >= 1 && b <= 50).sort((a, b) => a - b).slice(0, 4); if (B.length < 2) throw new Error("Give two to four different budgets between 1 and 50 crore");
    const out = []; for (const b of B) { const e = score(await planAt(b)); out.push({ budget_cr: b, spend_cr: c2(e.spend), average_profit_cr: c2(e.mean), bad_season_profit_cr: c2(e.p5), return_on_spend_pct: p1(e.mean / e.spend) }); }
    return { plans: out, steps: out.slice(1).map((r, i) => { const a = out[i], ds = r.spend_cr - a.spend_cr, dp = r.average_profit_cr - a.average_profit_cr; return { from_cr: a.budget_cr, to_cr: r.budget_cr, extra_spend_cr: +ds.toFixed(2), extra_average_profit_cr: +dp.toFixed(2), return_on_extra_spend_pct: ds > .05 ? p1(dp / ds) : null }; }) }; } },
  test_shocks: { label: "Ran the shock tests", d: "Runs the current plan through a normal season and five shocks. Gives average profit, bad-season profit and chance of a loss for each.", p: {}, async run() {
    const x = vec(); return { scenarios: Object.entries(SHOCK).filter(([k]) => k !== "dest_crash" || DS().includes("DXB")).map(([k, t]) => { const e = score(x, E.shock(S.M, k)); return { what_happens: t, average_profit_cr: c2(e.mean), bad_season_profit_cr: c2(e.p5), loss_chance_pct: p1(e.lossProb) }; }) }; } },
  explain_order: { label: "Checked the reasoning behind an order", d: "Why the plan holds a certain quantity: demand range, cost, selling price, gain and loss per unit, break-even chance and return date. Give a destination, and if known the week and supplier name.", p: { destination: { type: "string" }, week: { type: "string", description: "Exactly as shown, such as 21 to 27 Dec" }, supplier: { type: "string", description: "Such as Dubai Hotel 2" } }, req: ["destination"], async run(a) {
    const d = destOf(a.destination), w = weekOf(a.week), n = String(a.supplier || "").toLowerCase(); let r = S.M.skus.map((k, i) => ({ k, i, q: S.O[k.id]?.q || 0 })).filter(r => r.k.dest === d && (!w || r.k.week === w) && (!n || supplier(r.k).toLowerCase() === n));
    if (!r.length) throw new Error("No such order. Suppliers there: " + [...new Set(S.M.skus.filter(k => k.dest === d).map(supplier))].join(", "));
    r = r.sort((x, y) => y.q * y.k.cost - x.q * x.k.cost).slice(0, 4);
    return { orders: r.map(({ k, i, q }) => { const p = mean(S.M.P[i]), v = salv[i], g = p - k.cost, l = k.cost - v; return { supplier: supplier(k), week: wk(k.week), quantity_in_plan: q, unit: unitWord(k), demand_low: Math.round(k.p10), demand_expected: Math.round(k.p50), demand_high: Math.round(k.p90), demand_note: "before cancellations", cost_each: Math.round(k.cost), average_selling_price: Math.round(p), gain_if_sold: Math.round(g), loss_if_unsold: Math.round(l), break_even_chance_pct: g > 0 ? p1(l / (g + l)) : null, chance_last_unit_sells_pct: q ? p1(one(i, q).sells) : null, refund_pct: canReturn(k) ? p1(k.refund) : 0, return_by: canReturn(k) ? dm(backDay(k)) : null }; }) }; } },
  compare_suppliers: { label: "Compared suppliers", d: "Suppliers for one destination and type: price, likely selling price, refund and how much the plan already holds.", p: { destination: { type: "string" }, type: { type: "string", enum: ["hotel", "flight"] }, week: { type: "string" } }, req: ["destination", "type"], async run(a) {
    const d = destOf(a.destination), w = weekOf(a.week), t = a.type === "flight" ? "air" : "hotel"; return { suppliers: S.M.skus.map((k, i) => ({ k, i })).filter(r => r.k.dest === d && r.k.product === t && (!w || r.k.week === w)).slice(0, 16).map(({ k, i }) => ({ supplier: supplier(k), week: wk(k.week), cost_each: Math.round(k.cost), likely_selling_price: Math.round(mean(S.M.P[i])), refund_pct: canReturn(k) ? p1(k.refund) : 0, most_on_sale: Math.floor(k.allot * k.pav), in_plan: S.O[k.id]?.q || 0 })) }; } },
  slow_stock: { label: "Checked which stock is slow", d: "Orders selling behind the pace needed: what to return, by when, and the money back. Uses sample sales when no order is confirmed yet.", p: {}, async run() {
    const keep = S.sample, demo = !keep && !lines().some(l => l.o.st === "ok"); if (demo) S.sample = { s: 5, f: .8, day: 42, sold: {}, ret: {} };
    try { const R = tracked(), day_ = (S.sample || S.T).day; return { sales_are_samples: !!S.sample, check_date: dm(day_), units_sold: sum(R.map(r => r.sold)), units_held: sum(R.map(r => r.q)), act: R.filter(r => r.a === "back" || r.a === "cut").slice(0, 8).map(r => ({ supplier: supplier(r.k), week: wk(r.k.week), held: r.q, sold: r.sold, should_have_sold: r.pace, action: r.a === "back" ? `Return ${r.n} by ${dm(backDay(r.k))}` : `Cannot return. Sell from ${inr(r.k.cost * 1.05)}`, money_back: r.a === "back" ? Math.round(r.v) : 0 })) }; } finally { S.sample = keep; } } }
};
/* Prepared questions: the same functions with a written answer, for when no AI model is connected. */
const tb = (h, r) => `<table class="stack at"><thead><tr>${h.map(t => `<th>${t}</th>`).join("")}</tr></thead><tbody>${r.map(c => `<tr>${c.map((v, i) => `<td data-l="${h[i]}">${v}</td>`).join("")}</tr>`).join("")}</tbody></table>`, rc = v => (v < 0 ? "−" : "") + "₹" + Math.abs(v).toFixed(2) + " Cr";
const ASKS = [
  ["Should I spend ₹20 crore or ₹30 crore?", async use => { const r = await use("compare_budgets", { budgets: [20, 30] }), [a, b] = r.plans, s = r.steps[0]; return tb(["Budget", "Spends", "Average profit", "Bad season", "Return"], r.plans.map(p => [`₹${p.budget_cr} Cr`, rc(p.spend_cr), rc(p.average_profit_cr), rc(p.bad_season_profit_cr), p.return_on_spend_pct + "%"])) + `<p>The extra ${rc(s.extra_spend_cr)} earns ${rc(s.extra_average_profit_cr)} more on average${s.return_on_extra_spend_pct == null ? "" : `, about ${s.return_on_extra_spend_pct}% on that extra money`}.</p><p><b>${a.return_on_spend_pct > b.return_on_spend_pct ? "₹20 Cr earns more per rupee" : "₹30 Cr earns more per rupee"}. ${b.average_profit_cr > a.average_profit_cr ? "₹30 Cr earns more in total" : "₹20 Cr earns more in total"}.</b> Choose the larger budget only if the extra money has no better use.</p>`; }],
  ["What could go wrong with my plan?", async use => { const p = await use("current_plan"), t = await use("test_shocks"), R = t.scenarios.slice().sort((a, b) => a.bad_season_profit_cr - b.bad_season_profit_cr), w = R[0], d = p.destinations[0]; return `<p><b>Biggest risk: ${esc(w.what_happens.toLowerCase())}.</b> The average season would make ${rc(w.average_profit_cr)}, a bad one ${rc(w.bad_season_profit_cr)}, and ${w.loss_chance_pct}% of simulated seasons lose money.</p>` + tb(["What happens", "Average", "Bad season", "Loss chance"], R.map(r => [esc(r.what_happens), rc(r.average_profit_cr), rc(r.bad_season_profit_cr), r.loss_chance_pct + "%"])) + `<p>Most money in one city: ${esc(d.name)}, ${d.share_of_spend_pct}% of spend. Only ${d.spend_on_refundable_terms_pct}% of that is on refundable terms.</p>`; }],
  ["Why this many rooms at Dubai Hotel 2 for Christmas?", async use => { const o = (await use("explain_order", { destination: "Dubai", week: wk(52), supplier: "Dubai Hotel 2" })).orders[0]; return `<p>Expected demand is <b>${num(o.demand_expected)}</b> room-nights before cancellations, likely ${num(o.demand_low)} to ${num(o.demand_high)}. Your plan holds <b>${num(o.quantity_in_plan)}</b>.</p>` + tb(["One room-night", "Amount"], [["Gain if it sells", inr(o.gain_if_sold)], ["Loss if it does not", inr(o.loss_if_unsold)]]) + (o.break_even_chance_pct == null ? "" : `<p>So the last room must be at least <b>${o.break_even_chance_pct}%</b> likely to sell.${o.chance_last_unit_sells_pct == null ? "" : ` At ${num(o.quantity_in_plan)} rooms it is ${o.chance_last_unit_sells_pct}%.`}</p>`) + (o.return_by ? `<p>Unsold rooms can go back until ${o.return_by} for ${Math.round(o.refund_pct)}% of the price.</p>` : ""); }, () => S.M.skus.some(k => k.id === "H-DXB-02-W52")],
  ["Which stock is selling slowly?", async use => { const r = await use("slow_stock"); return (r.sales_are_samples ? `<p class="mu">Shown on sample sales.</p>` : "") + (r.act.length ? tb(["Order", "Sold", "Needed", "What to do"], r.act.map(a => [`${esc(a.supplier)}, ${a.week}`, `${num(a.sold)} of ${num(a.held)}`, num(a.should_have_sold), esc(a.action)])) + `<p>Returning in time brings back <b>${money(sum(r.act.map(a => a.money_back)))}</b>.</p>` : `<p>Every order is on pace at ${r.check_date}.</p>`); }]
];
const A = { ai: null, log: [], busy: false, ctl: null };
const aiText = t => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").split(/\n{2,}/).map(b => { const L = b.split("\n"); return L.every(l => /^\s*([-*]|\d+\.)\s/.test(l)) ? `<ul>${L.map(l => `<li>${l.replace(/^\s*([-*]|\d+\.)\s+/, "")}</li>`).join("")}</ul>` : `<p>${L.join("<br>").replace(/^#+\s*/gm, "")}</p>`; }).join("");
function askPanel() {
  const el = $("#ask"), on = !el.hidden; $("#askb").setAttribute("aria-expanded", on); document.body.classList.toggle("asking", on); if (!on) return;
  const Qs = ASKS.filter(q => !q[2] || q[2]());
  el.innerHTML = `<div class="row sp"><h2>Ask InvenAlpha</h2><button class="btn txt" data-act="askclose">Close</button></div><p class="mu sm">${A.ai ? "An AI agent picks which checks to run. Numbers come from your plan and the simulator. It cannot change orders." : "Pick a question. Each answer is worked out now from your plan and the simulator."}</p>
  <div id="alog" aria-live="polite">${A.log.map(m => `<div class="aq">${esc(m.q)}</div><div class="aa">${m.steps.length ? `<ul class="as">${m.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}${m.h || `<p class="mu">Working on it</p>`}</div>`).join("")}</div>
  <div class="ach">${Qs.map(q => `<button class="btn line" data-askq="${ASKS.indexOf(q)}" ${A.busy ? "disabled" : ""}>${esc(q[0])}</button>`).join("")}</div>
  ${A.ai ? `<form id="af"><input id="ai" autocomplete="off" maxlength="400" placeholder="Ask about your plan" aria-label="Your question" ${A.busy ? "disabled" : ""}><button class="btn" ${A.busy ? "disabled" : ""}>Ask</button></form>` : ""}`;
  const g = $("#alog"); const last = g.lastElementChild?.previousElementSibling; if (last) g.scrollTop = last.offsetTop - g.offsetTop;
}
async function ask(q, prepared) {
  if (A.busy || S.busy || !q) return; const m = { q, steps: [], h: "" }; A.log.push(m); A.busy = true; askPanel();
  const use = async (n, a = {}) => { const r = await TOOLS[n].run(a || {}); if (!m.steps.includes(TOOLS[n].label)) m.steps.push(TOOLS[n].label); askPanel(); return r; };
  try {
    if (A.ai) try {
      A.ctl = new AbortController(); const past = A.log.slice(0, -1).filter(x => x.t).slice(-3).flatMap(x => [{ role: "user", content: x.q }, { role: "assistant", content: x.t }]);
      const r = await A.ai([...past, { role: "user", content: `You are the buying analyst inside InvenAlpha, a tool that helps a travel company decide which hotel rooms and flight seats to buy in advance for December. Decide which tools to call, call as many as you need, then answer the buyer.\nRules:\n- Every number must come from a tool result in this conversation or be simple arithmetic on one. Never estimate or invent one. If the tools cannot answer, say so.\n- Data is simulated. Never promise a profit.\n- You cannot change orders. Suggest what the buyer could do on the Desk, Market, Buy list, Positions or Simulate page.\n- Do not name a target price to negotiate.\n- Start with the answer. Plain words, under 130 words, short paragraphs or a short list, bold only for the key point. No tables, no headings, no em dashes. Write money as ₹2.58 Cr or ₹17,959. Bad season means 1 season in 20 is worse.\nTravel weeks: ${WKS().map(wk).join(", ")}. Destinations: ${DS().map(nm).join(", ")}.\n\nBuyer's question: ${q}` }], { signal: A.ctl.signal, modelTier: "default", tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.d, inputSchema: { type: "object", properties: t.p, required: t.req || [] }, execute: a => use(name, a) })) });
      m.t = r.text; m.h = aiText(r.text) + (r.truncated ? `<p class="mu sm">The answer was cut short.</p>` : ""); return;
    } catch (e) { if (e?.code === "not_granted") A.ai = null; if (!prepared) { m.h = `<p>${e?.code === "rate_limited" ? "The AI is busy. Wait a minute and ask again." : "The AI could not answer that."} The questions below still work.</p>`; return; } m.steps = []; m.note = 1; }
    m.h = (m.note ? `<p class="mu sm">The AI was not available, so this is the prepared answer.</p>` : "") + await prepared(use);
  } catch (e) { m.h = `<p class="red">${esc(e.message || "That did not work.")}</p>`; } finally { A.busy = false; askPanel(); }
}
if (window.claude?.use) window.claude.use("sample").then(f => { if (f) { A.ai = f; if (!$("#ask").hidden) askPanel(); } }, () => {});

/* ---------- dialogs, tour, router ---------- */
function dlg(h) { const d = $("#dlg"); d.innerHTML = h; if (!d.open) d.showModal(); }
const TOUR = [["plan", "See where demand is rising, then set your budget and risk beside it. The plan updates at once and shows where the money goes."], ["find", "A client asks for rooms or seats? Type the request at the top. Pick a supplier, check the order ticket and press Buy."], ["orders", "Every order, grouped by supplier. Open one to change a quantity, write the email or mark it confirmed."], ["track", "Enter what has sold. The desk tells you what to return before the refund date passes."], ["test", "Play the whole season forward, or see what a crash in demand would do to the plan."]]; let step = -1;
function coach() { $("#coach").innerHTML = step < 0 ? "" : `<div role="region" aria-label="Guide"><p>${TOUR[step][1]}</p><div class="row"><button class="btn" data-act="next">${step === TOUR.length - 1 ? "Done" : "Next"}</button>${step < TOUR.length - 1 ? `<button class="btn txt" data-act="endtour">Close</button>` : ""}</div></div>`; }
const TABS = [["plan", "🏠", "Desk"], ["find", "📈", "Market"], ["orders", "📋", "Buy list"], ["track", "🎯", "Positions"], ["test", "▶", "Simulate"]], V = { plan: [vPlan, aPlan], find: [vFind, aFind], orders: [vOrders], track: [vTrack], test: [vTest, aTest] };
function go(p) { S.page = p; try { if (location.hash !== "#" + p) history.pushState(null, "", "#" + p); } catch (e) {} render(); scrollTo(0, 0); }
function render() {
  clearInterval(Z.run); Z.run = null; const a = document.activeElement?.id;
  $("#nav").innerHTML = TABS.map(([k, i, t]) => `<a href="#${k}" ${k === S.page ? 'aria-current="page"' : ""}><span aria-hidden="true">${i}</span>${t}</a>`).join("") + `<a href="procurement.html"><span aria-hidden="true">📅</span>Pre-buy planner</a>`; $("#nav [aria-current]").scrollIntoView({ block: "nearest", inline: "center" });
  $("#who").textContent = S.user ? S.user.name : "Sign in";
  $("#view").innerHTML = V[S.page][0]() + `<footer class="wrap">${S.custom ? "Running on your file." : "Sample season: simulated prices and demand, planned from 28 Sep 2026 for December travel."} Hotels and flights are unnamed samples. <a href="analyst.html">Open the analyst view</a></footer>`; V[S.page][1]?.(); tape();
  if (a && a !== "view") document.getElementById(a)?.focus({ preventScroll: true });
}
const copy = async t => { try { await navigator.clipboard.writeText(t); return true; } catch (e) { return false; } };
const ACT = {
  ask() { const el = $("#ask"); el.hidden = !el.hidden; askPanel(); }, askclose() { $("#ask").hidden = true; askPanel(); $("#askb").focus(); },
  replyread: () => replyCheck(), replyplan: () => replyPlan(), replyok: () => replyOk(), replyback() { const t = R.text; replyStart(R.u); $("#rt").value = t; },
  skin() { skin(document.documentElement.dataset.skin === "gold" ? "light" : "gold"); },
  tour() { step = 0; go("plan"); coach(); }, next() { step = step === TOUR.length - 1 ? -1 : step + 1; if (step >= 0) go(TOUR[step][0]); coach(); }, endtour() { step = -1; coach(); }, close() { $("#dlg").close(); },
  undo() { if (undo) { [S.O, S.T, S.sample] = JSON.parse(undo); undo = null; save(); render(); toast("Undone"); } },
  signin() { dlg(`<h2>${S.user ? "Your details" : "Sign in"}</h2><p class="mu">Your name goes on supplier emails. This demo has no password and keeps everything in this browser.</p><label>Name<input id="sn" autocomplete="name" value="${esc(S.user?.name || "")}"></label><div class="row"><button class="btn" data-act="saveuser">${S.user ? "Save" : "Sign in"}</button>${S.user ? `<button class="btn txt" data-act="signout">Sign out</button>` : ""}<button class="btn txt" data-act="close">Close</button></div>`); },
  saveuser() { const n = $("#sn").value.trim(); if (!n) return $("#sn").focus(); S.user = { name: n }; store.set("user", S.user); $("#dlg").close(); render(); }, signout() { S.user = null; store.set("user", null); $("#dlg").close(); render(); },
  data() { dlg(`<h2>Use your own stock list</h2><p class="mu">Paste a CSV with one row per hotel or flight block, or choose a file. p10, p50 and p90 are low, expected and high demand. All travel dates use the sample December weeks.</p><input type="file" id="cf" accept=".csv,text/csv" aria-label="Choose a CSV file" style="padding:8px;width:100%"><textarea id="csv" rows="9" spellcheck="false" aria-label="CSV rows" style="font-size:14px">${esc(TPL)}</textarea><p class="red" id="ce" role="alert"></p><div class="row"><button class="btn" data-act="loadcsv">Load and build a plan</button>${S.custom ? `<button class="btn line" data-act="samplemk">Back to the sample season</button>` : ""}<button class="btn txt" data-act="close">Close</button></div>`); },
  loadcsv: loadCsv, async samplemk() { setMarket(window.IA_MARKET); applyDeals(); S.custom = false; await (await getSolver()).custom(S.M); S.cfg = { budget: 30, lam: .5, ...store.get("cfg", {}) }; S.O = store.get("orders", null); S.T = store.get("track", S.T); S.sample = null; $("#dlg").close(); if (!S.O) await build(); render(); },
  help() { dlg(`<h2>How this works</h2><p><b>Why buy early.</b> Rooms and seats cost less when you commit ahead. Unsold stock is the danger, so the desk picks quantities that still make money in a bad season where it can.</p><p><b>Where the plan comes from.</b> A demand forecast for each item, 200 simulated seasons, and an optimiser that spends the budget with at most 25% on one destination and 75% on hotels or on flights.</p><p><b>What is simulated.</b> Prices, demand and supplier terms are sample data, not TBO data. Results show how the method behaves. They do not guarantee a profit.</p><p>By The Musafirs, IIT Guwahati: Samiksha Mitra and Rupangkan Mazumdar, for TBO VoyageHack 4.0. <a href="analyst.html">Open the analyst view</a></p><div class="row"><button class="btn" data-act="close">Close</button><button class="btn txt" data-act="reset">Reset the demo</button></div>`); },
  async reset() { const was = dealt() || S.custom; S.deals = {}; store.set("deals", {}); setMarket(window.IA_MARKET); if (was) getSolver().then(s => s.custom(window.IA_MARKET)).catch(() => {}); S.custom = false; S.O = null; S.T = { day: 35, sold: {}, ret: {} }; S.sample = null; S.cell = S.open = S.openU = null; S.cfg = { budget: 30, lam: .5 }; $("#dlg").close(); await build(); go("plan"); },
  async csv() { const ok = await copy(["Supplier,Code,Travel week,Quantity,Unit price,Total,Buy date,Return by,Refund,Status"].concat(lines().map(l => [`"${supplier(l.k)}"`, l.id, wk(l.k.week), l.q, l.k.cost, l.q * l.k.cost, dm(buyDay(l.k)), canReturn(l.k) ? dm(backDay(l.k)) : "none", canReturn(l.k) ? pct(l.k.refund) : "0%", ST[l.o.st]].join(","))).join("\n")); toast(ok ? "Copied. Paste into Excel." : "The browser blocked copying"); },
  async copymail() { const ok = await copy($("#mt").value); $("[data-act=copymail]").textContent = ok ? "Copied" : "Select the text and copy it"; if (!ok) $("#mt").select(); },
  more() { S.filt.all = true; render(); }, clearf() { S.filt = { d: "", when: "", all: false }; render(); }, moretr() { S.trAll = true; render(); },
  sample() { S.sample = { s: 5, f: .8, day: 42, sold: {}, ret: {} }; S.trAll = false; render(); }, unsample() { S.sample = null; render(); }, newseason() { Z.s = (Z.s + 37) % S.M.D[0].length; zReset(); toast("Loaded another simulated season"); }
};
document.addEventListener("click", e => {
  const pk = e.target.closest("[data-pick]"); if (pk) { S.open = pk.dataset.pick; S.tq = null; $$("[data-pick]").forEach(x => { x.classList.toggle("sel", x === pk); x.querySelector("button").setAttribute("aria-pressed", x === pk); }); ticket(); if (innerWidth <= 860) $("#tk").scrollIntoView({ behavior: "smooth", block: "start" }); return; }
  const b = e.target.closest("button,a"); if (!b) return; const d = b.dataset;
  if (b.matches('a[href^="#"]') && V[b.hash.slice(1)]) { e.preventDefault(); $("#dlg").open && $("#dlg").close(); return go(b.hash.slice(1)); }
  if (d.act) return ACT[d.act]();
  if (d.risk != null && !S.busy) { S.cfg.lam = +d.risk; return build(); }
  if (d.cell) { S.cell = S.cell === d.cell ? null : d.cell; $$("[data-cell]").forEach(c => c.setAttribute("aria-pressed", c.dataset.cell === S.cell)); $("#pick").innerHTML = pick(); return; }
  if (d.dest) { S.F.d = d.dest; S.open = null; save(); return S.page === "find" ? render() : go("find"); }
  if (d.ft) { S.F.p = d.ft; S.open = null; save(); return render(); }
  if (d.to) return go(d.to);
  if (d.add) { snap(); const o = S.O[d.add]; S.O[d.add] = { q: (o?.q || 0) + +d.q, st: "draft", man: true }; S.tq = null; save(); render(); return toast(`Bought ${num(+d.q)}, added to your buy list`, true); }
  if (d.rm) { snap(); delete S.O[d.rm]; save(); render(); return toast("Order removed", true); }
  if (d.mail) return mail(d.mail);
  if (d.reply) return replyStart(d.reply);
  if (d.askq) { const q = ASKS[+d.askq]; return ask(q[0], q[1]); }
  if (d.okall) { $("#dlg").open && $("#dlg").close(); snap(); lines().filter(l => l.k.unit === d.okall).forEach(l => l.o.st = "ok"); save(); render(); return toast("Marked confirmed", true); }
  if (d.sent) { snap(); d.sent.split("|").forEach(id => { if (S.O[id].st === "draft") S.O[id].st = "sent"; }); save(); $("#dlg").close(); render(); return toast("Marked as requested", true); }
  if (d.tf) { S.tf = d.tf; S.trAll = false; return render(); }
  if (d.ret) { snap(); const T = S.sample || S.T, r = tracked().find(r => r.id === d.ret); T.sold[d.ret] = r.sold; T.ret[d.ret] = (T.ret[d.ret] || 0) + +d.n; save(); render(); return toast(`${num(+d.n)} units marked as returned`, true); }
});
document.addEventListener("toggle", e => { if (e.target.matches?.(".sup")) { if (e.target.open) S.openU = e.target.dataset.u; else if (S.openU === e.target.dataset.u) S.openU = null; } }, true);
document.addEventListener("submit", e => { if (e.target.id === "af") { e.preventDefault(); ask($("#ai").value.trim()); } });
document.addEventListener("input", e => { const t = e.target; if (t.id === "bud") liveBudget(+t.value); if (t.id === "td") $("#tdo").textContent = dm(+t.value); });
document.addEventListener("change", async e => {
  const t = e.target, d = t.dataset, v = Math.max(+t.min || 0, Math.min(+t.max || 1e9, Math.round(+t.value) || 0));
  if (t.id === "bud" || t.id === "budn") { S.cfg.budget = Math.max(1, v); return build(); }
  const f = { fr: "rooms", fn: "nights", fs: "seats" }[t.id]; if (f) { S.F[f] = v; S.tq = null; save(); return render(); }
  if (t.id === "fd") { S.F.d = t.value; S.open = null; save(); return render(); } if (t.id === "fc") { S.F.sure = +t.value; S.open = S.tq = null; save(); return render(); } if (t.id === "fw") { S.F.w = +t.value; S.open = null; save(); return render(); }
  if (t.id === "od") { S.filt.d = t.value; return render(); } if (t.id === "ow") { S.filt.when = t.value; return render(); }
  if (t.id === "td") { (S.sample || S.T).day = v; save(); return render(); }
  if (d.qty) { snap(); if (v) Object.assign(S.O[d.qty], { q: v, man: true }); else delete S.O[d.qty]; save(); render(); return toast("Quantity updated", true); }
  if (d.st) { S.O[d.st].st = t.value; save(); return render(); }
  if (d.sold) { const T = S.sample || S.T; if (t.value === "") delete T.sold[d.sold]; else T.sold[d.sold] = v; save(); return render(); }
  if (t.id === "cf" && t.files[0]) $("#csv").value = await t.files[0].text();
});
const route = () => { const h = location.hash.slice(1); if (V[h] && h !== S.page) { S.page = h; render(); } };
addEventListener("popstate", route); addEventListener("hashchange", route);
let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (!Z.run && ["plan", "find", "test"].includes(S.page)) V[S.page][1](); }, 200); });

skin(store.get("theme", "light")); setMarket(window.IA_MARKET); applyDeals(); if (V[location.hash.slice(1)]) S.page = location.hash.slice(1);
if (S.O) render(); else build();
(window.requestIdleCallback || setTimeout)(() => getSolver().then(() => { if (!S.busy) pill("AI desk ready", 1); }, () => pill("AI could not load")), { timeout: 3000 });
}

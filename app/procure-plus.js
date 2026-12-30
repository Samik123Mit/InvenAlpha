/* InvenAlpha pre-buy planner, phase 1 engine: portfolio budget, backtest, validation, buy-or-wait, uploaded data, reports.
   No DOM. Built on procure-core.js. */
(function (root) {
  "use strict";
  const C = typeof module !== "undefined" && module.exports ? require("./procure-core.js") : root.PC, { sum, clamp, rnd, DAY, SNAP, PLANS } = C;
  const zz = (a, b) => C.probit(clamp(rnd(a, b), 1e-4, 1 - 1e-4)), isoOf = t => new Date(t).toISOString().slice(0, 10);

  /* ---------- 1. portfolio budget ----------
     max sum of expected profit of whole rooms, subject to budget, per-hotel limit, per-night contract limit and risk rule.
     Each extra room in a rate plan and date earns less than the one before, so rooms are ranked by profit per rupee. */
  const RISK = { cautious: ["Cautious", .8], balanced: ["Balanced", .65], bold: ["Bold", 0] };
  function unitsOf(pi, i, d, minUse) {
    if (d.wait) return []; const out = [], D = d.now.D, n = D.length, cap = d.I.P.cap;
    for (const r of d.now.rows) { if (!(r.u.gain > 0)) continue; let prev = 0;
      for (let q = 1; q <= cap; q++) { let s = 0, use = 0; for (let j = 0; j < n; j++) { const x = D[j] * r.k; if (x >= q) { s += q; use++; } else s += x; } s /= n; const inc = s - prev, loss = (1 - inc) * r.u.over, v = inc * r.u.gain - loss; prev = s; if (v <= 0 || use / n < minUse) break; out.push({ pi, i, r, q, c: r.u.cost, v, loss, inc, x: v / r.u.cost }); } }
    return out;
  }
  function optimise(units, o) {
    const U = units.slice().sort((a, b) => b.x - a.x || a.q - b.q), B = o.budget, capH = o.share * B, H = new Map(), Nn = new Map(), T = new Map(), path = [[0, 0]]; let spend = 0, val = 0, lam = 0; const mu = new Map(), pick = [];
    for (const u of U) {
      const nk = u.pi * 1000 + u.i, rk = nk + "|" + u.r.p.id, h = H.get(u.pi) || 0, nn = Nn.get(nk) || 0;
      if ((T.get(rk) || 0) !== u.q - 1 || nn >= o.cap(u.pi)) continue;
      if (h + u.c > capH + 1e-6) { if (!mu.has(u.pi)) mu.set(u.pi, u.x); continue; }
      if (spend + u.c > B + 1e-6) { if (!lam) lam = u.x; continue; }
      spend += u.c; val += u.v; H.set(u.pi, h + u.c); Nn.set(nk, nn + 1); T.set(rk, u.q); pick.push(u); path.push([spend, val]);
    }
    // upper bound on any whole-room plan (Lagrangian), so the heuristic's shortfall can be shown
    let ub = lam * B; const g = new Map(); for (const [h, x] of mu) { const m = Math.max(0, x - lam); mu.set(h, m); ub += m * capH; }
    for (const u of units) { const w = u.v - (lam + (mu.get(u.pi) || 0)) * u.c; if (w > 0) { const k = u.pi * 1000 + u.i; g.has(k) ? g.get(k).push(w) : g.set(k, [w]); } }
    for (const [k, a] of g) { const c = o.cap(Math.floor(k / 1000)); ub += sum(a.length > c ? a.sort((x, y) => y - x).slice(0, c) : a); }
    return { pick, spend, profit: val, left: B - spend, loss: sum(pick.map(u => u.loss)), sold: sum(pick.map(u => u.inc)), rooms: pick.length, worst: sum(pick.map(u => u.r.u.over)), path, gap: ub > 0 ? Math.max(0, 1 - val / ub) : 0, bound: Math.max(ub, val), limits: { budget: lam > 0, hotels: [...mu.keys()].length } };
  }
  const group = (pick, f) => { const m = new Map(); for (const u of pick) { const k = f(u), g = m.get(k) || { k, rooms: 0, spend: 0, profit: 0, loss: 0, sold: 0, u }; g.rooms++; g.spend += u.c; g.profit += u.v; g.loss += u.loss; g.sold += u.inc; m.set(k, g); } return [...m.values()].sort((a, b) => b.profit - a.profit); };
  const lines = pick => group(pick, u => `${u.pi}|${u.i}|${u.r.p.id}`);
  // profit of a plan already chosen, if the market turns out as in the shocked days
  function reprice(pick, dayOf) { let profit = 0, loss = 0, sold = 0, rooms = 0, gone = 0; for (const g of lines(pick)) { const d = dayOf(g.u.pi, g.u.i); if (!d) { gone += g.rooms; continue; } const r = d.now.rows.find(r => r.p.id === g.u.r.p.id), D = d.now.D, s = sum(D.map(x => Math.min(x * r.k, g.rooms))) / D.length, gain = g.u.r.u.gain + (Math.min(r.u.spot, r.u.sell) - Math.min(g.u.r.u.spot, g.u.r.u.sell)), over = g.u.r.u.over; profit += s * gain - (g.rooms - s) * over; loss += (g.rooms - s) * over; sold += s; rooms += g.rooms; } return { profit, loss, sold, rooms, gone }; }

  /* ---------- 2 and 3. simulated past, backtest and validation ---------- */
  const PEV = [["2024-12-22", "2025-01-02", 1.35], ["2025-01-25", "2025-01-27", 1.15], ["2025-08-15", "2025-08-17", 1.15], ["2025-10-18", "2025-10-23", 1.2], ["2025-12-22", "2026-01-02", 1.35], ["2026-01-23", "2026-01-26", 1.15], ["2026-08-14", "2026-08-16", 1.15], ["2026-11-06", "2026-11-11", 1.2], ["2026-12-22", "2027-01-02", 1.35], ["2027-01-23", "2027-01-26", 1.15]].map(e => [Date.parse(e[0]), Date.parse(e[1]), e[2]]);
  const seasonal = (P, j) => { const t = SNAP + j * DAY, d = new Date(t), ev = PEV.find(e => t >= e[0] && t <= e[1]); return C.SEAS[P.type][d.getUTCMonth()] * C.DOW[P.type][d.getUTCDay()] * (ev ? P.type === "biz" ? .87 : ev[2] : 1); };
  let tweak = null; const setTweak = f => { tweak = f; };       // tests alter the future with this to prove nothing leaks
  const finalOf = (pi, j) => { const P = C.POOL[pi], w = Math.floor(j / 7), v = P.base * seasonal(P, j) * (1 + P.g) ** (j / 365 + 1) * Math.exp(.6 * P.vol * zz(pi + 200, Math.floor(j / 56)) + .5 * P.vol * zz(pi + 300, w) + .4 * P.vol * zz(pi + 400, j)); const r = Math.max(0, Math.round(v)); return tweak ? tweak(pi, j, r) : r; };
  const pace = (pi, j) => Math.exp(.22 * zz(pi + 600, Math.floor(j / 7)));
  const bookedAt = (pi, j, lead) => Math.round(finalOf(pi, j) * C.completion(lead) ** pace(pi, j));
  // everything known on day `a`: finished stays, and bookings made so far for later stays
  function known(pi, a) { return { final(j) { if (j >= a) throw new Error("Future demand requested"); return finalOf(pi, j); }, booked(j) { return bookedAt(pi, j, j - a); } }; }
  function learn(K, a) { let x = 0, y = 0; const e = []; for (let j = a - 56; j < a; j++) { x += K.final(j); y += K.final(j - 364); } const g = clamp(y ? x / y - 1 : 0, -.5, 1); for (let j = a - 56; j < a; j++) e.push(Math.log((K.final(j) + .5) / ((K.final(j - 364) + .5) * (1 + g)))); const m = sum(e) / 56, v = sum(e.map(z => (z - m) ** 2)) / 55; return { g, vol: clamp(Math.sqrt(Math.max(0, v - 2 / Math.max(1, x / 56))), .1, .6) }; }
  function past(pi, a, j, K, L) {
    const P0 = C.POOL[pi], lead = j - a, ly = Math.max(1, K.final(j - 364)), si = seasonal(P0, j), wk = Math.floor(j / 7), P = Object.assign({}, P0, { g: L.g, vol: L.vol, inv: 0 });
    return { P, i: lead, si, ly, comp: C.completion(lead), cur: K.booked(j), disc: clamp(P0.disc - .1 * (si - 1) + (rnd(pi + 80, wk + 900) - .5) * .16, 0, .35), S0: P0.adr * (1 + .45 * (si - 1)) };
  }
  function outcome(pi, j, I) { // what then happened: only used for scoring
    const A = finalOf(pi, j), rem = Math.max(0, A - I.cur), raw = PLANS.map((p, k) => p.ty * Math.exp(.2 * zz(pi * 20 + k + 5000, j))), t = sum(raw), heat = clamp(A / I.ly * (.75 + .25 * I.si), .6, 1.5), W = C.windows(I.i), nz = Math.exp(.05 * zz(pi + 700, j));
    return { final: A, plans: PLANS.map((p, k) => ({ d: rem * raw[k] / t * (1 - clamp(p.cancel * Math.exp(.3 * zz(pi + 800 + k, j)), 0, .9)), spot: I.S0 * p.mult * sum(W.map(o => o.share * C.winFactor(o.w, heat, p.mi))) * nz })) };
  }
  const STRAT = ["none", "fixed", "average", "optimised"], SNAME = { none: "No pre-buy", fixed: "Fixed quantity", average: "Historical average", optimised: "InvenAlpha optimised" };
  function score(q, S, Y) { const r = { q: 0, sold: 0, unsold: 0, spend: 0, saving: 0, profit: 0 }; q.forEach((n, k) => { if (!n) return; const u = S.rows[k].u, s = Math.min(n, Y.plans[k].d); r.q += n; r.sold += s; r.unsold += n - s; r.spend += n * u.cost; r.saving += s * (Y.plans[k].spot - u.cost); r.profit += s * (Y.plans[k].spot - u.cost - u.carry) - (n - s) * u.over; }); return r; }
  function oneDay(pi, a, j, K, L, fixed) {
    const I = past(pi, a, j, K, L), S = C.solveDay(I, { days: I.i, comp: I.comp, costF: 1 }), avgC = sum(PLANS.map(p => p.ty * p.cancel)), cap = I.P.cap;
    const f = Math.min(cap, Math.round(fixed == null ? .25 * I.P.base : fixed)), h = Math.min(cap, Math.round(I.ly * (1 - I.comp) * (1 - avgC)));
    const D = S.D.slice(), lo = I.cur + C.quantile(D, .1), hi = I.cur + C.quantile(D, .9);
    return { pi, a, j, I, forecast: S.final, lo, hi, qty: { none: PLANS.map(() => 0), fixed: C.allocate(f, PLANS.map(p => p.ly)), average: C.allocate(h, PLANS.map(p => p.ly)), optimised: S.rows.map(r => r.q) }, S };
  }
  function settle(d) { const Y = outcome(d.pi, d.j, d.I); d.actual = Y.final; d.naive = d.I.ly; d.res = {}; for (const s of STRAT) d.res[s] = score(d.qty[s], d.S, Y); d.open = sum(Y.plans.map(p => p.d)); delete d.S; return d; }
  const total = (R, s) => { const t = { q: 0, sold: 0, unsold: 0, spend: 0, saving: 0, profit: 0 }; R.forEach(d => { for (const k in t) t[k] += d.res[s][k]; }); t.sell = t.q ? t.sold / t.q : null; t.roi = t.spend ? t.profit / t.spend : null; return t; };
  function backtest(o) { const R = []; for (const pi of o.hotels) { const K = known(pi, o.asof), L = learn(K, o.asof); for (let j = o.asof + o.from; j <= o.asof + o.to; j++) R.push(settle(oneDay(pi, o.asof, j, K, L, o.fixed))); } return { rows: R, total: Object.fromEntries(STRAT.map(s => [s, total(R, s)])) }; }
  function metrics(R, f) { const n = R.length, A = sum(R.map(d => d.actual)) || 1, e = R.map(d => f(d) - d.actual); return { n, mae: sum(e.map(Math.abs)) / n, wape: sum(e.map(Math.abs)) / A, rmse: Math.sqrt(sum(e.map(x => x * x)) / n), bias: sum(e) / A }; }
  // rolling test: every week of the past year is a fresh starting point, scored `lead` days later
  function rolling(o) { const R = []; for (const pi of o.hotels) for (let a = -364 - o.lead; a + o.lead + 6 < 0; a += 7) { const K = known(pi, a), L = learn(K, a); for (let k = 0; k < 7; k++) R.push(settle(oneDay(pi, a, a + o.lead + k, K, L))); } return { rows: R, m: metrics(R, d => d.forecast), naive: metrics(R, d => d.naive), cover: R.filter(d => d.actual >= d.lo - .5 && d.actual <= d.hi + .5).length / R.length, biz: total(R, "optimised"), avg: total(R, "average") }; }

  /* ---------- 6. buy now or wait ----------
     Two decisions: rooms signed today, then a top-up at the review date after more bookings are seen. */
  const Z1 = Array.from({ length: 21 }, (_, i) => C.probit((i + .5) / 21)), Z2 = Array.from({ length: 80 }, (_, i) => C.probit((i + .5) / 80));
  function timing(o) {
    const expired = o.expiry < o.review, c2 = expired ? o.spot : o.later, a = C.unit({ cost: o.cost, spot: o.spot, sell: o.sell, recovery: o.recovery, release: o.release }), b = C.unit({ cost: c2, spot: o.spot, sell: o.sell, recovery: Math.min(o.recovery, c2), release: o.release });
    const s2 = Math.log(1 + o.cv ** 2), ss = Math.sqrt(s2 * clamp(o.info, 0, 1)), sr = Math.sqrt(s2 * (1 - clamp(o.info, 0, 1))), M = o.mean > 0 ? o.mean * Math.exp(-s2 / 2) : 0, cap = Math.max(0, Math.floor(o.maxQ)), pS = expired ? 1 : clamp(o.pSell, 0, 1), res = Z2.map(z => Math.exp(sr * z)), up = b.gain > 0 ? C.quantile(res, clamp(b.ratio, 0, .995)) : 0;
    function V(q1) { let v0 = 0, v1 = 0, e2 = 0; for (const z of Z1) { const m = M * Math.exp(ss * z), q2 = Math.max(0, Math.min(cap, Math.round(m * up)) - q1); e2 += q2; for (const r of res) { const D = m * r, x = Math.min(D, q1), base = x * a.gain - (q1 - x) * a.over, y = Math.min(Math.max(0, D - q1), q2); v0 += base; v1 += base + (q2 ? y * b.gain - (q2 - y) * b.over : 0); } } const n = Z1.length * res.length; return { q1, now: v0 / n, flex: (1 - pS) * v1 / n + pS * v0 / n, q2: (1 - pS) * e2 / Z1.length }; }
    const lim = Math.min(cap, Math.ceil(M * Math.exp(2.6 * Math.sqrt(s2)))), R = []; for (let q = 0; q <= lim; q++) R.push(V(q)); const best = R.reduce((p, q) => q.flex > p.flex + 1e-6 ? q : p), now = R.reduce((p, q) => q.now > p.now + 1e-6 ? q : p), wait = R[0];
    const call = best.flex <= 1e-6 ? "avoid" : best.q1 === 0 ? "wait" : best.q2 >= Math.max(1, .15 * best.q1) ? "limited" : "buy";
    return { a, b, R, best, now, wait, call, expired, info: best.flex - now.now, reviewIn: call === "avoid" ? o.review : Math.max(1, Math.min(o.review, call === "buy" || call === "limited" || o.expiry >= o.review ? o.review : o.expiry - 1)) };
  }
  function timingDefaults(pi, i, pick) { const d = C.day(pi, i), n = d.now, l = d.later, rows = n.rows, w = sum(rows.map(r => r.demand)) || 1, av = f => sum(rows.map(r => r.demand * f(r))) / w, rev = Math.min(C.CHECK, Math.max(1, Math.round(i / 2))), comp2 = C.completion(Math.max(0, i - rev), d.I.curve);
    const f = l ? l.costF : 1 + clamp((n.heat - 1) * .15, -.04, .06), v1 = n.cv ** 2, w2 = Math.min(1, comp2 / .4), v2 = d.I.P.vol ** 2 * (1 - .5 * w2) + (.3 * (1 - w2)) ** 2 + 1 / Math.max(n.rem, 1);
    return { mean: n.demand, cv: n.cv, cost: Math.round(av(r => r.u.cost)), spot: Math.round(av(r => r.u.spot)), sell: 0, recovery: Math.round(av(r => r.u.recovery)), release: 0, later: Math.round(av(r => r.u.cost) * f), pSell: l ? 1 - l.pav : clamp(.03 + .5 * Math.max(0, n.heat - 1) * rev / 30, .03, .3), review: rev, expiry: Math.max(rev, 30), info: clamp(1 - v2 / v1, .05, .9), maxQ: d.I.P.cap }; }

  /* ---------- 4. uploaded data ---------- */
  const ALIAS = { hotel_id: "hotelid propertyid property hotelcode", hotel_name: "hotel propertyname name", city: "location destination", search_date: "searchedon", booking_date: "bookedon bookdate bookingcreated createdate createdat reservationdate", check_in_date: "checkin arrival arrivaldate staydate checkindate fromdate", check_out_date: "checkout departure departuredate todate", room_type: "room roomcategory category", occupancy: "guests pax occupancytype", meal_plan: "meal board boardtype mealtype", cancellation_policy: "cancelpolicy refundability ratetype", search_count: "searches", booking_count: "bookings", room_nights: "nights rn roomnight roomsnights", cancellation_status: "cancelled status iscancelled canceled bookingstatus", cancellation_date: "cancelledon canceldate", procurement_price: "cost buyprice netrate netprice costprice contractrate", selling_price: "sellprice saleprice grossrate sellrate", spot_price: "spot marketprice bar spotrate", available_inventory: "inventory availability allotment rooms_available", agent_id: "agent agentcode", event_flag: "event isevent" };
  const nk = s => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  function autoMap(H) { const m = {}, used = new Set(); for (const pass of [0, 1]) for (const c of C.SCHEMA) { if (m[c]) continue; const names = pass ? ALIAS[c].split(" ").map(nk) : [nk(c)], h = H.find(x => !used.has(x) && names.includes(nk(x))); if (h) { m[c] = h; used.add(h); } } return m; }
  function readDate(v) { v = v.trim(); let m; if (/^\d{4}-\d\d-\d\d/.test(v)) v = v.slice(0, 10); else if ((m = v.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/))) v = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; else return null; const t = Date.parse(v + "T00:00:00Z"); return isFinite(t) && isoOf(t) === v ? t : null; }
  function parse(text) { const R = C.parseCSV(text); if (R.length < 2) return { fatal: "The file needs a header row and at least one data row." }; const H = R[0].map((h, i) => h.trim() || "column " + (i + 1)); return { H, R: R.slice(1), map: autoMap(H) }; }
  const NUM = ["search_count", "booking_count", "room_nights", "procurement_price", "selling_price", "spot_price", "available_inventory"], isCx = v => /^(cancel|yes|true|1$|y$)/i.test(v || "");
  function quality(F) {
    const ix = {}; for (const c in F.map) if (F.map[c]) ix[c] = F.H.indexOf(F.map[c]); const miss = {}, bad = [], seen = new Set(), good = []; let dup = 0, nBad = 0; for (const c in ix) miss[c] = 0;
    F.R.forEach((r, n) => { const key = r.join("\u0001"); if (seen.has(key)) { dup++; return; } seen.add(key); const o = {}, e = []; for (const c in ix) { const v = (r[ix[c]] || "").trim(); if (!v) miss[c]++; o[c] = v; }
      for (const c of C.NEED) if (c in ix && !o[c]) e.push(`${c} is empty`); for (const c of ["booking_date", "check_in_date", "check_out_date"]) if (o[c]) { const t = readDate(o[c]); if (t == null) e.push(`${c} is not a date`); o[c + "_t"] = t; }
      for (const c of NUM) if (o[c]) { const v = +o[c].replace(/[₹,\s]/g, ""); if (!(isFinite(v) && v >= 0)) e.push(`${c} is not a number, zero or more`); o[c] = v; } else if (c in ix) o[c] = null;
      if (o.booking_date_t != null && o.check_in_date_t != null && o.booking_date_t > o.check_in_date_t) e.push("booked after check-in"); if (o.check_out_date_t != null && o.check_in_date_t != null && o.check_out_date_t <= o.check_in_date_t) e.push("check-out is not after check-in");
      if (e.length) { nBad++; if (bad.length < 15) bad.push({ row: n + 2, e }); } else good.push(o); });
    const need = C.NEED.filter(c => !(c in ix)); return { rows: F.R.length, good, dup, nBad, bad, miss, need, price: "procurement_price" in ix && "spot_price" in ix, notMapped: C.SCHEMA.filter(c => !(c in ix)) };
  }
  const LEADS = [0, 1, 3, 7, 14, 21, 30, 45, 60, 90, 120, 180, 365];
  function curveOf(L) { const t = sum(L.map(x => x[1])) || 1, P = LEADS.map(d => [d, clamp(sum(L.filter(x => x[0] >= d).map(x => x[1])) / t, .002, 1)]); P[0][1] = 1; return d => { if (d <= 0) return 1; for (let i = 1; i < P.length; i++) if (d <= P[i][0]) { const [a, x] = P[i - 1], [b, y] = P[i]; return x + (y - x) * (d - a) / (b - a); } return P[P.length - 1][1]; }; }
  function source(Q, opt = {}) {
    const G = Q.good; if (Q.need.length) return { error: "Match these columns first: " + Q.need.join(", ") + "." }; if (!Q.price) return { error: "Recommendations need procurement_price and spot_price. The rest of the report still works." }; if (!G.length) return { error: "No valid rows to use." };
    const snap = G.reduce((m, o) => Math.max(m, o.booking_date_t), 0), H = new Map(), allL = []; let noPrice = 0;
    for (const o of G) { const id = o.hotel_id, h = H.get(id) || H.set(id, { id, name: o.hotel_name || id, city: o.city || "", F: new Map(), L: [], plans: new Map(), cap: 0 }).get(id), n = o.check_out_date_t ? Math.min(60, Math.round((o.check_out_date_t - o.check_in_date_t) / DAY)) : 1, rn = o.room_nights / n;
      for (let k = 0; k < n; k++) { const j = Math.round((o.check_in_date_t + k * DAY - snap) / DAY); h.F.set(j, (h.F.get(j) || 0) + rn); if (j < 0) { const ld = [Math.max(0, j - Math.round((o.booking_date_t - snap) / DAY)), rn]; h.L.push(ld); allL.push(ld); } }
      h.cap = Math.max(h.cap, o.available_inventory || 0); const pk = [o.room_type || "Any room", o.occupancy || "Any", o.meal_plan || "Any", o.cancellation_policy || "Any"], key = pk.join("|"), p = h.plans.get(key) || h.plans.set(key, { pk, n: 0, cx: 0, old: 0, neu: 0, cost: [0, 0], spot: [0, 0], sell: [0, 0] }).get(key), age = (snap - o.booking_date_t) / DAY; p.n += o.room_nights; if (isCx(o.cancellation_status)) p.cx += o.room_nights; age > 90 ? p.old += o.room_nights : p.neu += o.room_nights;
      if (o.procurement_price > 0 && o.spot_price > 0) { const w = o.room_nights * (age < 120 ? 4 : 1); for (const [k, v] of [["cost", o.procurement_price], ["spot", o.spot_price], ["sell", o.selling_price]]) if (v > 0) { p[k][0] += w * v; p[k][1] += w; } } else noPrice++; }
    const pooled = curveOf(allL), dim = { room: new Set(), occ: new Set(), meal: new Set(), canc: new Set() }, hs = [];
    for (const h of H.values()) {
      const past = [...h.F].filter(([j]) => j < 0), nn = sum(past.map(x => x[1])); if (!past.length) continue; const first = Math.min(...past.map(x => x[0])), days = -first, curve = nn > 400 ? curveOf(h.L) : pooled, get = j => h.F.get(j) || 0, dow = Array(7).fill(0), dn = Array(7).fill(0); for (let j = first; j < 0; j++) { const w = new Date(snap + j * DAY).getUTCDay(); dow[w] += get(j); dn[w]++; } dow.forEach((_, w) => dow[w] = dn[w] ? dow[w] / dn[w] : nn / days);
      let g = 0; if (days >= 364 + 56) { let x = 0, y = 0; for (let j = -56; j < 0; j++) { x += get(j); y += get(j - 364); } g = y ? clamp(x / y - 1, -.5, 1) : 0; }
      const res = []; for (let j = Math.max(first, -56); j < 0; j++) { const w = new Date(snap + j * DAY).getUTCDay(); res.push(get(j) / Math.max(.5, dow[w])); } const mr = sum(res) / res.length || 1, vr = sum(res.map(z => (z / mr - 1) ** 2)) / Math.max(1, res.length - 1), vol = clamp(Math.sqrt(Math.max(0, vr - 1 / Math.max(1, nn / days))), .1, .6);
      const ps = [...h.plans.values()], N = sum(ps.map(p => p.n)), aCx = sum(ps.map(p => p.cx)) / N, priced = ps.filter(p => p.cost[1] && p.spot[1]), sN = sum(ps.map(p => p.neu)) || 1, sO = sum(ps.map(p => p.old)) || sN; if (!priced.length) continue; const S0 = sum(priced.map(p => p.n * p.spot[0] / p.spot[1])) / sum(priced.map(p => p.n));
      const useOld = sum(ps.map(p => p.old)) > 0, plans = ps.map((p, k) => { const sp = p.spot[1] ? p.spot[0] / p.spot[1] / S0 : 1, co = p.cost[1] ? p.cost[0] / p.cost[1] / S0 : sp; ["room", "occ", "meal", "canc"].forEach((d, q) => dim[d].add(p.pk[q])); return { id: "U" + k, room: p.pk[0], occ: p.pk[1], meal: p.pk[2], canc: p.pk[3], mult: sp, cancel: clamp((p.cx + 5 * aCx) / (p.n + 5), 0, .9), ty: p.neu / sN, ly: useOld ? p.old / sO : p.neu / sN, adj: 0, mi: 0, spotR: sp, costR: co, sellR: p.sell[1] ? p.sell[0] / p.sell[1] / S0 : null }; }).filter(p => p.ty > 0);
      const mx = Math.max(...past.map(x => x[1])); hs.push({ h, get, first, curve, dow, plans, S0, P: { id: h.id, name: h.name, city: h.city, base: nn / days, adr: S0, type: "biz", g, vol, disc: 0, rec: opt.recovery || 0, rel: 0, cap: Math.max(1, Math.round(h.cap || mx)), inv: 0, sg: null, days } });
    }
    if (!hs.length) return { error: "No hotel has past stays with both prices, so no recommendation can be made." };
    const hz = 365, inputs = (pi, i) => { const X = hs[pi], j = i - 364, t = snap + i * DAY, dw = new Date(t).getUTCDay(), has = j >= X.first && j < 0, comp = X.curve(i), cur = X.get(i), ly = Math.max(.2, has ? X.get(j) : X.dow[dw]); return { P: X.P, i, t, mo: new Date(t).getUTCMonth(), dw, ev: null, evx: null, si: 1, ly, comp, cur, disc: 0, S0: X.S0, plans: X.plans, curve: X.curve, noLY: !has }; };
    const props = hs.map(x => x.P); return { src: { kind: "upload", props, pool: props, snap, hz, inputs, first: Math.min(30, hz - 1), dim: Object.fromEntries(Object.entries(dim).map(([k, v]) => [k, [...v].sort()])) }, noPrice, skipped: H.size - hs.length };
  }
  function sampleCSV() {
    const out = [C.SCHEMA.join(",")]; for (const pi of [4, 6]) { const P = C.POOL[pi], cum = []; let s = 0; PLANS.forEach(p => cum.push(s += p.ty)); let n = 0;
      for (let j = -430; j <= 90; j++) { let left = finalOf(pi, j), k = 0; while (left > 0) { const q = Math.min(left, 1 + Math.floor(rnd(pi * 7 + j, k * 5) * 2.4)); left -= q; k++; const u = rnd(pi * 11 + j, k * 5 + 1); let lead = 0; while (lead < 240 && C.completion(lead + 1) > u) lead++; const b = j - lead; if (b > 0) continue; const p = PLANS[cum.findIndex(c => c >= rnd(pi * 13 + j, k * 5 + 2) * .9999)], si = seasonal(P, j), S0 = P.adr * (1 + .45 * (si - 1)) * p.mult, spot = S0 * (1.02 + .1 * rnd(pi, j)), cost = S0 * (1 - clamp(P.disc + p.adj, .02, .35)), cx = rnd(pi * 17 + j, k * 5 + 3) < p.cancel, d = x => isoOf(SNAP + x * DAY);
        out.push([P.id, `"${P.name}"`, P.city, d(b), d(b), d(j), d(j + 1), p.room, p.occ, p.meal, p.canc, Math.round(18 + 14 * rnd(j, k)), 1, q, cx ? "cancelled" : "confirmed", cx ? d(Math.min(0, Math.round((b + j) / 2))) : "", Math.round(cost), Math.round(spot * 1.1), Math.round(spot), P.cap, "A" + (10 + Math.floor(40 * rnd(n++, pi))), 0].join(",")); } } }
    return out.join("\n") + "\n";
  }

  /* ---------- 8. reports ---------- */
  const csvCell = v => { let s = String(v ?? ""); if (/^[=+\-@\t]/.test(s) && !/^-?[\d.]+$/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }, toCSV = R => "\uFEFF" + R.map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  const HW = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
  const asc = s => String(s).replace(/₹/g, "Rs ").replace(/[−–—]/g, "-").replace(/·/g, "|").replace(/±/g, "+/-").replace(/[^\x20-\x7e]/g, ""), tw = (s, z, b) => sum([...s].map(c => HW[c.charCodeAt(0) - 32] || 556)) * z / 1000 * (b ? 1.06 : 1);
  // small PDF writer: A4 text and tables with the built-in Helvetica fonts
  function pdf(doc) {
    const W = 595, H = 842, M = 44, pages = []; let y, buf; const page = () => { buf = []; pages.push(buf); y = H - M; }, txt = (s, x, yy, z, b, c) => buf.push(`BT /F${b ? 2 : 1} ${z} Tf ${c || "0.08 0.13 0.24"} rg ${x.toFixed(1)} ${yy.toFixed(1)} Td (${s.replace(/[\\()]/g, "\\$&")}) Tj ET`), wrap = (s, w, z, b) => { const out = []; let l = ""; for (const k of asc(s).split(/\s+/)) { const t = l ? l + " " + k : k; if (tw(t, z, b) > w && l) { out.push(l); l = k; } else l = t; } if (l) out.push(l); return out; }, room = h => { if (y - h < M + 14) page(); };
    page(); for (const e of doc) {
      if (e.h1) { for (const l of wrap(e.h1, W - 2 * M, 20, 1)) { room(26); y -= 20; txt(l, M, y, 20, 1); y -= 6; } }
      else if (e.h2) { room(110); y -= 26; txt(asc(e.h2), M, y, 13, 1); y -= 6; }
      else if (e.p) { for (const l of wrap((e.li ? "- " : "") + e.p, W - 2 * M, 10)) { room(14); y -= 14; txt(l, M, y, 10); } y -= 3; }
      else if (e.table) { const { head, rows, w, left = 1 } = e.table, tot = sum(w), cw = w.map(x => x / tot * (W - 2 * M)), draw = (r, b) => { const cells = r.map((c, i) => wrap(c, cw[i] - 6, 8.5, b)), h = Math.max(...cells.map(c => c.length)) * 10.5 + 5; if (y - h < M + 14) { page(); if (!b) draw(head, 1); } let x = M; cells.forEach((L, i) => { L.forEach((l, k) => txt(l, i < left ? x : x + cw[i] - 4 - tw(l, 8.5, b), y - 11 - k * 10.5, 8.5, b)); x += cw[i]; }); y -= h; buf.push(`${b ? "0.6 0.56 0.47" : "0.88 0.85 0.78"} RG 0.6 w ${M} ${y.toFixed(1)} m ${W - M} ${y.toFixed(1)} l S`); }; y -= 4; room(40); draw(head, 1); rows.forEach(r => draw(r)); y -= 4; }
    }
    const O = [], add = s => O.push(s); add("<< /Type /Catalog /Pages 2 0 R >>"); add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${5 + 2 * i} 0 R`).join(" ")}] >>`); add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"); add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    pages.forEach((b, i) => { buf = b; txt(`InvenAlpha procurement report, page ${i + 1} of ${pages.length}`, M, 26, 8, 0, "0.4 0.42 0.48"); const s = b.join("\n"); add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + 2 * i} 0 R >>`); add(`<< /Length ${s.length} >>\nstream\n${s}\nendstream`); });
    let out = "%PDF-1.4\n"; const pos = O.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; }), x = out.length; return out + `xref\n0 ${O.length + 1}\n0000000000 65535 f \n${pos.map(p => String(p).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${O.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  }
  const api = { RISK, unitsOf, optimise, group, lines, reprice, finalOf, bookedAt, known, learn, backtest, rolling, metrics, STRAT, SNAME, setTweak, timing, timingDefaults, autoMap, parse, quality, source, sampleCSV, readDate, toCSV, pdf };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.PP = api;
})(typeof window !== "undefined" ? window : globalThis);

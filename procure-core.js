/* InvenAlpha pre-buy planner: calculation core. No DOM, so it runs in the browser and in Node tests.
   Every number shown on procurement.html comes from these functions. Demo inputs are illustrative. */
(function (root) {
  "use strict";
  const N = 400, clamp = (x, a, b) => Math.max(a, Math.min(b, x)), sum = a => a.reduce((x, y) => x + y, 0);
  const ok = x => typeof x === "number" && isFinite(x);
  // Acklam's inverse normal CDF
  function probit(p) {
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239], b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572],
      c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783], d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    if (p < .02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p > 1 - .02425) return -probit(1 - p);
    const q = p - .5, r = q * q; return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const Z = Array.from({ length: N }, (_, i) => probit((i + .5) / N));
  // Equal-probability demand scenarios, sorted, log-normal with the given mean and coefficient of variation.
  function scenarios(mean, cv) {
    if (!(mean > 0)) return new Array(N).fill(0);
    const s = Math.sqrt(Math.log(1 + cv * cv)), raw = Z.map(z => Math.exp(s * z)), k = mean * N / sum(raw); return raw.map(x => x * k);
  }
  const quantile = (D, p) => D[clamp(Math.ceil(p * D.length) - 1, 0, D.length - 1)];

  /* Unit economics of one pre-bought room night, against serving the same guest from spot. If customers would
     not pay the spot price, the alternative is no sale, so the benefit is capped at the selling price. */
  function unit(o) {
    const err = [];
    for (const k of ["cost", "spot"]) if (!ok(o[k]) || o[k] < 0) err.push(k === "cost" ? "Pre-buy price is missing or negative" : "Future spot price is missing or negative");
    if (o.cost === 0) err.push("Pre-buy price is zero, so check the contract before relying on a quantity");
    const cost = +o.cost || 0, spot = +o.spot || 0, sell = ok(o.sell) && o.sell > 0 ? o.sell : Infinity;
    const rel = clamp(+o.release || 0, 0, 1), rec = clamp(+o.recovery || 0, 0, cost), recovery = rel * cost + (1 - rel) * rec;
    const carry = Math.max(0, +o.carry || 0), gain = err.some(e => /missing/.test(e)) ? 0 : Math.min(spot, sell) - cost - carry, over = cost + carry - recovery;
    return { cost, spot, sell, recovery, carry, gain, over, ratio: gain <= 0 ? 0 : gain / (gain + over), breakeven: gain <= 0 ? null : over / (gain + over), err };
  }
  function evaluate(D, q, u) {
    let sold = 0, any = 0; const P = new Array(D.length);
    for (let i = 0; i < D.length; i++) { const s = Math.min(D[i], q); sold += s; if (D[i] < q - 1e-9) any++; P[i] = s * u.gain - (q - s) * u.over; }
    sold /= D.length; const tail = P.slice().sort((a, b) => a - b);
    return { q, profit: sum(P) / D.length, sold, unsold: q - sold, sell: q ? sold / q : null, pUnsold: any / D.length, p5: tail[Math.floor(.05 * D.length)], worst: -q * u.over, capital: q * u.cost };
  }
  /* Best whole-number quantity, zero included. The newsvendor ratio gives the target; expected profit over every
     feasible quantity picks the answer and enforces contract, budget and existing stock. */
  function decide(o) {
    const u = unit(o), D = scenarios(o.mean, o.cv).map(d => Math.max(0, d - (+o.existing || 0)));
    const cap = Math.max(0, Math.floor(Math.min(ok(o.maxQ) ? o.maxQ : Infinity, u.cost > 0 && ok(o.budget) ? o.budget / u.cost : Infinity, Math.ceil(quantile(D, .995)))));
    const valid = !u.err.some(e => /missing/.test(e)), curve = []; let best = evaluate(D, 0, u);
    const top = Math.max(Math.ceil(quantile(D, .99)), 5);
    for (let q = 0; q <= Math.min(top, 2000); q++) { const r = evaluate(D, q, u); curve.push({ q, profit: r.profit, p5: r.p5, feasible: q <= cap }); if (valid && q <= cap && r.profit > best.profit + Math.abs(best.profit) * 1e-4 + 1e-6) best = r; }
    const dm = sum(D) / D.length, target = u.gain > 0 ? quantile(D, clamp(u.ratio, 0, .995)) : 0;
    const lim = best.q > 0 && best.q === cap && target > cap + 1 ? (ok(o.maxQ) && Math.floor(o.maxQ) === cap ? "contract limit" : "budget") : null;
    const r = Object.assign(best, { u, demand: dm, cv: o.cv, target, curve, cap, limitedBy: lim, p10: quantile(D, .1), p50: quantile(D, .5), p90: quantile(D, .9) });
    r.status = status(r); return r;
  }
  // One status rule for the whole site. Thresholds are shown on the Model tab.
  const RULE = { limitedShare: .5, uncertain: .5, minReturn: .03 };
  function status(r) {
    if (r.u.gain <= 0) return "avoid"; if (r.q === 0) return "wait";
    return grade(r.q, r.demand, r.cv, r.profit, r.capital);
  }
  function grade(q, demand, cv, profit, capital) { return q < RULE.limitedShare * demand || cv > RULE.uncertain || (capital > 0 && profit / capital < RULE.minReturn) ? "limited" : "buy"; }
  const LABEL = { buy: "Buy Now", limited: "Limited Buy", wait: "Wait and Reassess", avoid: "Avoid Pre-Buy" };

  // ---------- search funnel and pickup ----------
  const div = (a, b) => ok(a) && ok(b) && b !== 0 ? a / b : null;
  function funnel(o) {
    const q = o.raw * o.qualified, conv = div(o.bookings, q);
    const nights = o.bookings * o.nights, kept = nights * (1 - o.cancel);
    return { raw: o.raw, qualified: q, bookings: o.bookings, nights, kept, addressable: Math.max(0, kept - (o.existing || 0)), conversion: conv, lookToBook: div(q, o.bookings), searchGrowth: ok(o.prev) ? div(o.raw - o.prev, o.prev) : null };
  }
  function pickup(cur, histCur, histFinal) {
    const comp = div(histCur, histFinal); if (!comp || comp <= 0) return { completion: comp, final: null, remaining: null };
    const final = Math.max(cur, cur / comp); return { completion: comp, final, remaining: Math.max(0, final - cur) };
  }
  /* Demand from two views: bookings now, and last period's demand moved by searches and conversion.
     They are weighted by precision (small counts are noisy), so no fixed weight is given to search.
     When the two disagree, the disagreement is added to the uncertainty. */
  function forecast(o) {
    const vol = Math.max(0, o.vol), prev = Math.max(0, o.prev), cur = Math.max(0, o.cur), ev = 1 + (o.event || 0);
    const conv = o.conv0 > 0 ? o.conv / o.conv0 : 1, f = prev * (1 + o.search) * conv;
    let m, dis = 0, wCur = 1;
    if (cur > 0 && f > 0) { const vc = 1 / cur + vol * vol, vf = 1 / prev + vol * vol; wCur = vf / (vc + vf); const l = wCur * Math.log(cur) + (1 - wCur) * Math.log(f); dis = wCur * (1 - wCur) * Math.log(cur / f) ** 2; m = Math.exp(l); }
    else { m = cur > 0 || !(prev > 0) ? cur : f; wCur = cur > 0 ? 1 : 0; }
    m *= ev; const net = m * (1 - clamp(o.cancel, 0, 1));
    return { funnelView: f * ev, bookingView: cur * ev, wCur, gross: m, net, retained: cur * (1 - clamp(o.cancel, 0, 1)), cv: net > 0 ? Math.sqrt(vol * vol + 1 / net + dis) : 0,
      abs: cur - prev, pct: div(cur - prev, prev), explained: prev * ((1 + o.search) * conv - 1), impliedConv: div(div(cur, prev), 1 + o.search) };
  }
  function simulate(o) { const f = forecast(o), d = decide(Object.assign({}, o, { mean: f.net, cv: f.cv })); return { f, d }; }

  // ---------- rate plans ----------
  const DIM = { room: ["Standard", "Deluxe", "Premium", "Executive", "Suite"], occ: ["Single", "Double", "Triple", "Adults with Children"], meal: ["EP", "CP", "MAP", "AP"], canc: ["Refundable", "Partially Refundable", "Non-refundable"], apw: ["0-3", "4-7", "8-14", "15-30", "31-60", "61-90", "90+"] };
  const MEAL = { EP: "Room only", CP: "Breakfast included", MAP: "Breakfast and one meal", AP: "All meals" };
  const RM = [1, 1.2, 1.4, 1.7, 2.4], OC = [.94, 1, 1.25, 1.3], ME = [1, 1.08, 1.2, 1.32], CA = [1, .95, .88], CX = [.14, .08, .03];
  // room, occupancy, meal, cancellation, share last year, share this year, discount against hotel average (points)
  const PLANS = [[0, 1, 0, 0, 11, 9, 0], [0, 1, 0, 2, 12, 10, 4], [0, 0, 0, 0, 7, 6, -2], [0, 1, 1, 0, 13, 11, 0], [0, 2, 1, 0, 5, 5, -1], [0, 3, 1, 1, 4, 5, 0], [1, 1, 1, 0, 14, 19, 1], [1, 1, 1, 2, 7, 8, 5], [1, 0, 1, 1, 5, 5, 0], [1, 1, 2, 0, 4, 4, -1], [1, 3, 2, 1, 3, 4, 0], [2, 1, 1, 0, 5, 5, 0], [2, 1, 3, 1, 2, 2, -2], [3, 0, 1, 0, 4, 4, 1], [3, 1, 1, 2, 2, 2, 3], [4, 1, 1, 0, 1, .6, -6], [4, 1, 3, 1, 1, .4, -8]]
    .map((r, i) => ({ id: "RP" + String(i + 1).padStart(2, "0"), room: DIM.room[r[0]], occ: DIM.occ[r[1]], meal: DIM.meal[r[2]], canc: DIM.canc[r[3]], mult: RM[r[0]] * OC[r[1]] * ME[r[2]] * CA[r[3]], cancel: CX[r[3]], ly: r[4], ty: r[5], adj: r[6] / 100, mi: r[2] }));
  { const a = sum(PLANS.map(p => p.ly)), b = sum(PLANS.map(p => p.ty)); PLANS.forEach(p => { p.ly /= a; p.ty /= b; }); }
  const planName = p => `${p.room} · ${p.occ} · ${MEAL[p.meal] || p.meal} · ${p.canc}`;

  // booking curve: share of final room nights already booked, by days before check-in (from the discussed example)
  const CURVE = [[0, 1], [7, 23 / 30], [15, 18 / 30], [30, .4], [45, 8 / 30], [60, 5 / 30], [90, 2 / 30]];
  function completion(d, curve) { if (curve) return curve(d); if (d <= 0) return 1; if (d > 90) return 2 / 30 * Math.exp(-(d - 90) / 70); for (let i = 1; i < CURVE.length; i++) if (d <= CURVE[i][0]) { const [a, x] = CURVE[i - 1], [b, y] = CURVE[i]; return x + (y - x) * (d - a) / (b - a); } }
  const WIN = [["0-3", 0, 3, 1.16], ["4-7", 4, 7, 1.1], ["8-14", 8, 14, 1.05], ["15-30", 15, 30, 1], ["31-60", 31, 60, .97], ["61-90", 61, 90, .95], ["90+", 91, 9999, .94]];
  const MSENS = [1.15, 1, .75, .6]; // room-only prices move most close to check-in; meal-inclusive plans move less
  const apwOf = d => WIN.find(w => d >= w[1] && d <= w[2])[0];
  const winFactor = (w, heat, mi) => 1 + (w[3] - 1) * MSENS[mi] * clamp(1 + 1.4 * (heat - 1), .2, 1.7) + (heat < 1 && w[2] <= 14 ? (heat - 1) * .5 : 0);
  // where the remaining bookings are expected to arrive, by advance purchase window
  function windows(days, cv) { const c0 = completion(days, cv), out = []; for (const w of WIN) { if (w[1] > days) continue; const hi = Math.min(w[2] + 1, days), x = Math.max(0, completion(w[1], cv) - completion(hi, cv)); out.push({ w, share: c0 < 1 ? x / (1 - c0) : 0 }); } const t = sum(out.map(o => o.share)) || 1; out.forEach(o => o.share /= t); return out; }

  // ---------- demo market: eight properties, 365 stay dates ----------
  const SNAP = Date.UTC(2026, 11, 26), DAY = 864e5, HZ = 365;
  const SEAS = { biz: [1.05, 1.15, 1.08, .92, .8, .82, .88, .9, 1.05, 1.08, 1.12, .95], leisure: [1.25, 1.1, .95, .85, .95, .7, .6, .68, .75, 1.05, 1.2, 1.5], hill: [.85, .8, .9, 1.1, 1.4, 1.35, .8, .7, .85, 1.1, .95, 1.2] };
  const DOW = { biz: [.78, 1.1, 1.18, 1.16, 1.06, .9, .82], leisure: [.95, .8, .8, .85, 1, 1.3, 1.3], hill: [.95, .8, .8, .85, 1, 1.3, 1.3] };
  const EV = [["Republic Day weekend", "2027-01-23", "2027-01-26", 1.15], ["Holi", "2027-03-20", "2027-03-23", 1.12], ["Independence Day weekend", "2027-08-13", "2027-08-15", 1.15], ["Diwali week", "2027-10-27", "2027-11-01", 1.2], ["Christmas and New Year", "2026-12-26", "2027-01-02", 1.35], ["Christmas and New Year", "2027-12-22", "2027-12-31", 1.35]].map(e => ({ n: e[0], a: Date.parse(e[1]), b: Date.parse(e[2]), x: e[3] }));
  const PROPS = [
    { id: "LEELA", name: "The Leela Palace Bengaluru", city: "Bengaluru", base: 22, adr: 12500, type: "biz", g: .12, vol: .2, disc: .14, rec: .25, rel: .15, cap: 30, inv: 0, sg: .2 },
    { id: "BLR2", name: "Sample 5-star, Bengaluru central", city: "Bengaluru", base: 5, adr: 12000, type: "biz", g: .6, vol: .42, disc: .15, rec: .2, rel: 0, cap: 10, inv: 0, sg: .2 },
    { id: "GOA1", name: "Sample beach resort, Goa", city: "Goa", base: 28, adr: 9500, type: "leisure", g: .15, vol: .24, disc: .12, rec: .35, rel: .25, cap: 40, inv: 2, sg: .28 },
    { id: "GOA2", name: "Sample 4-star, North Goa", city: "Goa", base: 18, adr: 5200, type: "leisure", g: -.06, vol: .28, disc: .1, rec: .2, rel: 0, cap: 25, inv: 0, sg: -.04 },
    { id: "JAI1", name: "Sample heritage hotel, Jaipur", city: "Jaipur", base: 14, adr: 8800, type: "leisure", g: .08, vol: .26, disc: .12, rec: .3, rel: .2, cap: 20, inv: 0, sg: .1 },
    { id: "DEL1", name: "Sample 5-star, Delhi airport", city: "Delhi", base: 34, adr: 9000, type: "biz", g: .05, vol: .16, disc: .1, rec: .4, rel: .3, cap: 45, inv: 3, sg: .06 },
    { id: "SHI1", name: "Sample resort, Shimla", city: "Shimla", base: 10, adr: 7400, type: "hill", g: .18, vol: .34, disc: .15, rec: .15, rel: 0, cap: 15, inv: 0, sg: .22 },
    { id: "BOM1", name: "Sample 5-star, Mumbai", city: "Mumbai", base: 26, adr: 13500, type: "biz", g: .03, vol: .18, disc: .05, rec: .1, rel: 0, cap: 30, inv: 0, sg: .02 }];
  const POOLN = 100, CITY = [["Bengaluru", "biz"], ["Mumbai", "biz"], ["Delhi", "biz"], ["Hyderabad", "biz"], ["Chennai", "biz"], ["Pune", "biz"], ["Goa", "leisure"], ["Jaipur", "leisure"], ["Udaipur", "leisure"], ["Kochi", "leisure"], ["Shimla", "hill"], ["Manali", "hill"]];
  const rnd = (a, b) => { let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263); h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };
  const POOL = PROPS.slice(); for (let k = PROPS.length; k < POOLN; k++) { const [city, type] = CITY[k % CITY.length], u = j => rnd(k + 500, j), star = 3 + Math.floor(u(1) * 2.99); POOL.push({ id: "S" + k, name: `Sample ${star}-star ${String(k + 1).padStart(3, "0")}, ${city}`, city, base: Math.round(5 + 30 * u(2) ** 1.4), adr: Math.round([3600, 5600, 10500][star - 3] * (.8 + .45 * u(3)) / 50) * 50, type, g: -.08 + .32 * u(4), vol: .16 + .24 * u(5), disc: .03 + .13 * u(6), rec: .4 * u(7), rel: u(8) < .6 ? 0 : .3 * u(9), cap: 8 + Math.round(30 * u(10)), inv: 0, sg: .1 }); }
  const LEELA_DAY = Math.round((Date.UTC(2027, 0, 25) - SNAP) / DAY);

  function dayInputs(pi, i) {
    const P = POOL[pi], t = SNAP + i * DAY, dt = new Date(t), mo = dt.getUTCMonth(), dw = dt.getUTCDay(), ev = EV.find(e => t >= e.a && t <= e.b);
    const si = SEAS[P.type][mo] * DOW[P.type][dw] * (ev ? (P.type === "biz" && !/Christmas|New Year/.test(ev.n) ? 1 / Math.sqrt(ev.x) : P.type === "biz" ? .85 : ev.x) : 1), wk = Math.floor(i / 7);
    let ly = Math.max(1, Math.round(P.base * si * (.92 + .16 * rnd(pi, i)))), comp = completion(i), g = P.g + (rnd(pi + 40, wk) - .5) * .5 * (.4 + P.vol);
    let cur = Math.round(ly * comp * (1 + g)); const demo = P.id === "LEELA" && i === LEELA_DAY; if (demo) { ly = 30; cur = 18; }
    return { P, i, t, mo, dw, ev: ev ? ev.n : null, evx: ev && P.type !== "biz" ? ev.x : null, si, ly, comp, cur, disc: clamp(P.disc - .1 * (si - 1) + (rnd(pi + 80, wk) - .5) * .16, 0, .35) * (demo ? 0 : 1) + (demo ? .19 : 0), S0: P.adr * (1 + .45 * (si - 1)) };
  }
  const CARRY = .12; // yearly cost of money tied up between signing and check-in
  // whole numbers that add to Q, by largest remainder
  function allocate(Q, w) { const t = sum(w) || 1, f = w.map(x => x / t * Q), q = f.map(Math.floor); let left = Math.round(Q) - sum(q); f.map((x, i) => [x - q[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left-- > 0) q[i]++; }); return q; }
  // whole-day decision; `when` = days before check-in at which TBO would sign, `x` = overrides
  function solveDay(I, x) {
    const P = I.P, PL = I.plans || PLANS, H = x.shock || {}, days = x.days, comp = x.comp, w = Math.min(1, comp / .4), pk = I.comp > 0 && I.cur > 0 ? I.cur / I.comp : I.ly * (1 + P.g), w0 = Math.min(1, I.comp / .4);
    const final = Math.max(I.cur, w0 * pk + (1 - w0) * I.ly * (1 + P.g)), rem = (final - I.cur) * (H.dem || 1) * (H.noEvent && I.evx ? 1 / I.evx : 1), heat = clamp(final / I.ly * (.75 + .25 * I.si), .6, 1.5);
    const cv = Math.sqrt(P.vol ** 2 + (.3 * (1 - w)) ** 2 + 1 / Math.max(rem, 1)), CX2 = c => Math.min(.95, c * (H.canc || 1)), avgC = sum(PL.map(p => p.ty * CX2(p.cancel)));
    const D = scenarios(rem, cv).map(d => Math.max(0, d - P.inv / (1 - avgC))), pre = [0]; for (const d of D) pre.push(pre[pre.length - 1] + d);
    const eMin = q => { let lo = 0, hi = N; while (lo < hi) { const m = lo + hi >> 1; D[m] < q ? lo = m + 1 : hi = m; } return { s: (pre[lo] + (N - lo) * q) / N, p: lo / N }; };
    const wins = windows(Math.max(I.i, 1), I.curve);
    const rows = PL.map(p => {
      const spot0 = I.S0 * p.mult, spot = (p.spotR != null ? I.S0 * p.spotR : spot0 * sum(wins.map(o => o.share * winFactor(o.w, heat, p.mi)))) * (H.spot || 1) * (H.noEvent && I.evx ? 1 / Math.sqrt(I.evx) : 1), cost = (p.costR != null ? I.S0 * p.costR : spot0 * (1 - clamp(I.disc + p.adj, 0, .4))) * x.costF;
      const u = unit({ cost, spot, sell: p.sellR != null ? I.S0 * p.sellR : undefined, recovery: cost * P.rec, release: P.rel, carry: cost * CARRY * days / 365 }), k = p.ty * (1 - CX2(p.cancel)), tgt = u.gain > 0 ? k * quantile(D, clamp(u.ratio, 0, .99)) : 0;
      return { p, u, k, tgt, demand: k * pre[N] / N, final: final * p.ty, ly: I.ly * p.ly, spot0 };
    });
    // plan demands are slices of one hotel total, so plan quantities add to the hotel quantity with no double count
    let want = sum(rows.map(r => r.tgt)); const scale = want > P.cap ? P.cap / want : 1; const Q = Math.round(want * scale);
    rows.forEach(r => { r.f = r.tgt * scale; r.q = Math.floor(r.f); }); let left = Q - sum(rows.map(r => r.q));
    rows.slice().sort((a, b) => (b.f - b.q) - (a.f - a.q)).forEach(r => { if (left > 0 && r.f > 0) { r.q++; left--; } });
    rows.forEach(r => { const e = r.q ? eMin(r.q / r.k) : { s: 0, p: 0 }; r.sold = e.s * r.k; r.unsold = r.q - r.sold; r.pUnsold = e.p; r.capital = r.q * r.u.cost; r.saving = r.sold * r.u.gain; r.profit = r.saving - r.unsold * r.u.over; });
    // rounding can leave a loss-making single room: drop it
    rows.forEach(r => { if (r.q && r.profit < 0) { r.q = 0; r.sold = r.unsold = r.pUnsold = r.capital = r.saving = r.profit = 0; } });
    const T = k => sum(rows.map(r => r[k]));
    return { rows, final, rem, heat, cv, D, wins, q: T("q"), sold: T("sold"), unsold: T("unsold"), capital: T("capital"), saving: T("saving"), profit: T("profit"), demand: T("demand"), capped: scale < 1, anyGain: rows.some(r => r.u.gain > 0) };
  }
  // further out than EARLY days, sign now only if waiting would give up at least 15% of expected profit
  const CHECK = 30, EARLY = 120, cache = new Map();
  const DEMO = { kind: "demo", props: PROPS, pool: POOL, snap: SNAP, hz: HZ, inputs: dayInputs, first: LEELA_DAY, dim: DIM }; let SRC = DEMO;
  function use(src) { SRC = src || DEMO; cache.clear(); return SRC; }
  function day(pi, i) { const key = pi * 1000 + i; if (!cache.has(key)) cache.set(key, compute(pi, i)); return cache.get(key); }
  function compute(pi, i, shock) {
    const I = SRC.inputs(pi, i), now = solveDay(I, { days: i, comp: I.comp, costF: 1, shock }); let later = null, wait = false;
    if (i > CHECK + 14) { const f = 1 + clamp((now.heat - 1) * .22, -.06, .08), pav = clamp(.97 - .5 * Math.max(0, now.heat - 1), .7, .97); later = solveDay(I, { days: i - CHECK, comp: completion(i - CHECK, I.curve), costF: f, shock }); later.costF = f; later.pav = pav; wait = later.q > 0 && later.profit * pav > now.profit * (i > EARLY ? .85 : 1.02); }
    const planned = now; let r = Object.assign({}, now, { I, now: planned, later, wait });
    if (wait) { r.rows = now.rows.map(x => Object.assign({}, x, { q: 0, sold: 0, unsold: 0, pUnsold: 0, capital: 0, saving: 0, profit: 0 })); r.q = r.sold = r.unsold = r.capital = r.saving = r.profit = 0; }
    r.status = r.q ? grade(r.q, r.demand, r.cv, r.profit, r.capital) : wait ? "wait" : r.anyGain && later && later.q ? "wait" : "avoid";
    return r;
  }
  const match = (p, F) => ["room", "occ", "meal", "canc"].every(k => !F || !F[k] || p[k] === F[k]);
  // totals for a filter: always a subset of the same solved rows, so views reconcile
  function view(d, F) { const R = d.rows.filter(r => match(r.p, F)), T = k => sum(R.map(r => r[k])); return { rows: R, q: T("q"), sold: T("sold"), unsold: T("unsold"), capital: T("capital"), saving: T("saving"), profit: T("profit"), demand: T("demand"), final: T("final"), ly: T("ly") }; }

  /* ---------- CSV ---------- */
  const SCHEMA = ["hotel_id", "hotel_name", "city", "search_date", "booking_date", "check_in_date", "check_out_date", "room_type", "occupancy", "meal_plan", "cancellation_policy", "search_count", "booking_count", "room_nights", "cancellation_status", "cancellation_date", "procurement_price", "selling_price", "spot_price", "available_inventory", "agent_id", "event_flag"];
  const NEED = ["hotel_id", "check_in_date", "booking_date", "room_nights"], NUMS = ["search_count", "booking_count", "room_nights", "procurement_price", "selling_price", "spot_price", "available_inventory"], DATES = SCHEMA.filter(c => /_date$/.test(c));
  function parseCSV(t) { const R = []; let r = [], c = "", q = false; t = t.replace(/^\uFEFF/, ""); for (let i = 0; i < t.length; i++) { const x = t[i]; if (q) { if (x === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += x; } else if (x === '"') q = true; else if (x === ",") { r.push(c); c = ""; } else if (x === "\n") { r.push(c); R.push(r); r = []; c = ""; } else if (x !== "\r") c += x; } if (c || r.length) { r.push(c); R.push(r); } return R.filter(a => a.some(v => v.trim())); }
  const isDate = v => /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v)) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
  function validate(text) {
    const R = parseCSV(text); if (R.length < 2) return { fatal: "The file needs a header row and at least one data row." };
    const H = R[0].map(h => h.trim().toLowerCase()), miss = SCHEMA.filter(c => !H.includes(c)), extra = H.filter(c => !SCHEMA.includes(c)), bad = []; let nBad = 0; const good = [];
    R.slice(1).forEach((r, k) => { const o = {}; H.forEach((h, j) => o[h] = (r[j] || "").trim()); const e = [];
      NEED.forEach(c => { if (H.includes(c) && !o[c]) e.push(c + " is empty"); }); DATES.forEach(c => { if (o[c] && !isDate(o[c])) e.push(c + " must be YYYY-MM-DD"); }); NUMS.forEach(c => { if (o[c] && !(isFinite(+o[c]) && +o[c] >= 0)) e.push(c + " must be a number, zero or more"); });
      if (isDate(o.check_in_date) && isDate(o.booking_date) && o.booking_date > o.check_in_date) e.push("booking_date is after check_in_date"); if (isDate(o.check_in_date) && isDate(o.check_out_date) && o.check_out_date <= o.check_in_date) e.push("check_out_date must be after check_in_date");
      if (e.length) { nBad++; if (bad.length < 12) bad.push({ row: k + 2, e }); } else good.push(o); });
    const need = NEED.filter(c => miss.includes(c)), hs = {}; if (!need.length) good.forEach(o => { const cx = /^(cancel|yes|true|1)/i.test(o.cancellation_status || ""), h = hs[o.hotel_id] ||= { id: o.hotel_id, name: o.hotel_name || o.hotel_id, rows: 0, nights: 0, lost: 0, plans: new Set() }; h.rows++; const n = +o.room_nights; h.nights += n; if (cx) h.lost += n; h.plans.add([o.room_type, o.occupancy, o.meal_plan, o.cancellation_policy].join("|")); });
    return { rows: R.length - 1, valid: good.length, nBad, miss, need, extra, bad, hotels: Object.values(hs).map(h => ({ ...h, plans: h.plans.size, cancel: div(h.lost, h.nights) })) };
  }
  const api = { N, solveDay, compute, allocate, dayInputs, POOL, DEMO, use, src: () => SRC, rnd, SEAS, DOW, probit, scenarios, quantile, unit, evaluate, decide, status, grade, RULE, LABEL, funnel, pickup, forecast, simulate, DIM, MEAL, PLANS, planName, CURVE, completion, WIN, winFactor, windows, apwOf, SNAP, DAY, HZ, PROPS, LEELA_DAY, CHECK, EARLY, CARRY, day, view, match, SCHEMA, NEED, validate, parseCSV, sum, clamp };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.PC = api;
})(typeof window !== "undefined" ? window : globalThis);

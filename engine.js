/* InvenAlpha decision engine, browser edition.
   Same Mean-CVaR LP as invenalpha/risk/optimizer.py, solved with HiGHS compiled to WebAssembly.
   Works in the browser (window.IAEngine) and in Node (module.exports). */
(function (root) {
  const RELEASE_EFF = 0.85;
  const LEAD = { hotel: 45, air: 30 };

  function salvage(sku, cost) { return sku.refund * cost * RELEASE_EFF; }

  // Stress library: multiplies demand / price matrices (copies).
  const STRESS = {
    base: { label: "Base case" },
    dest_crash: { label: "Dubai demand -35%", dest: { DXB: 0.65 } },
    inr_fall: { label: "INR -8%: outbound demand -16%, INR prices +8%", intlD: 0.84, intlP: 1.08 },
    cancel_spike: { label: "Cancellations +15 pts", all: 0.82 },
    capacity_cut: { label: "Seats -20%: fares +12%, hotel demand -8%", airP: 1.12, hotelD: 0.92 },
    recession: { label: "Slowdown: demand -18%, prices -6%", all: 0.82, allP: 0.94 },
  };
  const INTL = new Set(["DXB", "BKK", "SIN", "DPS", "MLE", "LHR", "CDG"]);

  function shock(m, key, custom) {
    const sh = Object.assign({}, STRESS[key] || {}, custom || {});
    const D = m.D.map(r => r.slice()), P = m.P.map(r => r.slice());
    m.skus.forEach((k, i) => {
      let fd = 1, fp = 1;
      if (sh.dest && sh.dest[k.dest] != null) fd *= sh.dest[k.dest];
      if (sh.intlD && INTL.has(k.dest)) { fd *= sh.intlD; fp *= sh.intlP; }
      if (sh.airP && k.product === "air") fp *= sh.airP;
      if (sh.hotelD && k.product === "hotel") fd *= sh.hotelD;
      if (sh.all) fd *= sh.all;
      if (sh.allP) fp *= sh.allP;
      if (fd !== 1) D[i] = D[i].map(v => v * fd);
      if (fp !== 1) P[i] = P[i].map(v => v * fp);
    });
    return { D, P };
  }

  // Build the LP in CPLEX-LP text format.
  function buildLP(m, o) {
    const n = m.skus.length, S = o.S || m.D[0].length, a = o.alpha || 0.95, lam = o.lam;
    const B = o.budget, cost = m.skus.map(k => k.cost), v = m.skus.map((k, i) => salvage(k, cost[i]));
    const D = o.D || m.D, P = o.P || m.P, w = 1 / S, cc = lam / ((1 - a) * S);
    const L = [], f = x => (+x).toPrecision(8);
    const act = m.skus.map((k, i) => !o.exclude || !o.exclude.has(k.id));
    L.push("Maximize", " obj:");
    let obj = [];
    for (let i = 0; i < n; i++) if (act[i]) {
      obj.push(` - ${f(cost[i] - v[i])} x${i}`);
      for (let s = 0; s < S; s++) { const c = w * (P[i][s] - v[i]); if (D[i][s] > 0.01) obj.push(` + ${f(c)} y${i}_${s}`); }
    }
    obj.push(` - ${f(lam)} eta`);
    for (let s = 0; s < S; s++) obj.push(` - ${f(cc)} u${s}`);
    L.push(obj.join(""));
    L.push("Subject To");
    for (let i = 0; i < n; i++) if (act[i]) for (let s = 0; s < S; s++) if (D[i][s] > 0.01) L.push(` a${i}_${s}: y${i}_${s} - x${i} <= 0`);
    for (let s = 0; s < S; s++) {
      const t = [];
      for (let i = 0; i < n; i++) if (act[i]) {
        t.push(` + ${f(cost[i] - v[i])} x${i}`);
        if (D[i][s] > 0.01) t.push(` - ${f(P[i][s] - v[i])} y${i}_${s}`);
      }
      L.push(` t${s}:${t.join("")} - eta - u${s} <= 0`);
    }
    L.push(" bud: " + m.skus.map((k, i) => act[i] ? ` + ${f(cost[i])} x${i}` : "").join("") + ` <= ${f(B)}`);
    const groups = (key, capf, tag) => {
      const g = {};
      m.skus.forEach((k, i) => { if (act[i]) (g[k[key]] = g[k[key]] || []).push(i); });
      Object.entries(g).forEach(([name, ix]) => L.push(` ${tag}_${name}: ` + ix.map(i => ` + ${f(cost[i])} x${i}`).join("") + ` <= ${f(capf * B)}`));
    };
    groups("dest", o.destCap ?? 0.25, "dc");
    groups("product", o.typeCap ?? 0.75, "pc");
    if (o.cvarLimit != null) L.push(" cv: eta" + Array.from({ length: S }, (_, s) => ` + ${f(1 / ((1 - a) * S))} u${s}`).join("") + ` <= ${f(o.cvarLimit)}`);
    L.push("Bounds");
    for (let i = 0; i < n; i++) if (act[i]) {
      const cap = Math.max(0, (o.capOverride && o.capOverride[i] != null) ? o.capOverride[i] : m.skus[i].allot * m.skus[i].pav);
      L.push(` 0 <= x${i} <= ${f(cap)}`);
      for (let s = 0; s < S; s++) if (D[i][s] > 0.01) L.push(` 0 <= y${i}_${s} <= ${f(D[i][s])}`);
    }
    L.push(" -inf <= eta <= +inf");
    L.push("End");
    return { text: L.join("\n"), cost, v };
  }

  function evaluate(x, cost, v, D, P, alpha = 0.95) {
    const S = D[0].length, prof = new Float64Array(S);
    let fixed = 0;
    for (let i = 0; i < x.length; i++) {
      if (x[i] <= 0) continue;
      fixed += (cost[i] - v[i]) * x[i];
      for (let s = 0; s < S; s++) prof[s] += (P[i][s] - v[i]) * Math.min(x[i], D[i][s]);
    }
    for (let s = 0; s < S; s++) prof[s] -= fixed;
    const sorted = Array.from(prof).sort((a, b) => a - b);
    const k = Math.max(1, Math.round((1 - alpha) * S));
    const tail = sorted.slice(0, k);
    const mean = prof.reduce((a, b) => a + b, 0) / S;
    return { prof: Array.from(prof), mean, p5: sorted[Math.floor(0.05 * (S - 1))], cvar: -tail.reduce((a, b) => a + b, 0) / k,
      lossProb: prof.filter(p => p < 0).length / S, spend: x.reduce((a, xi, i) => a + xi * cost[i], 0) };
  }

  function quant(arr, q) { const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))]; }

  function playbook(m, x, cost, v, D, P) {
    const rows = m.skus.map((k, i) => {
      const q = x[i], S = D[i].length;
      const prof = D[i].map((d, s) => (P[i][s] - v[i]) * Math.min(q, d) - (cost[i] - v[i]) * q);
      const pf = Math.exp(-k.release / LEAD[k.product]);
      const trig = Math.max(0, Math.floor(0.9 * q * pf));
      const floor = cost[i] * 1.05;
      let action = q < 1 ? "SKIP" : (k.buy_dtt < k.dtt ? `WAIT, buy at D-${k.buy_dtt}` : "BUY NOW");
      return { i, id: k.id, product: k.product, dest: k.dest, week: k.week, contract: k.contract, action, qty: Math.round(q), cost: cost[i],
        capital: q * cost[i], p10: k.p10, p50: k.p50, p90: k.p90, floor, bandLo: Math.max(quant(P[i], 0.25), floor), bandHi: Math.max(quant(P[i], 0.75), floor),
        exp: prof.reduce((a, b) => a + b, 0) / S, p5: quant(prof, 0.05), maxLoss: q * (cost[i] - v[i]), refund: k.refund, release: k.release, trig,
        stop: q < 1 ? "" : (k.refund > 0.05 ? `If < ${trig} sold by D-${k.release}: release surplus (${Math.round(k.refund * 100)}% refund)` : `If < ${trig} sold by D-${k.release}: discount to floor, push to B2B`),
        reasons: k.reasons };
    });
    return rows.sort((a, b) => b.exp - a.exp).map((r, j) => Object.assign(r, { rank: j + 1 }));
  }

  // Season replay with the release trigger on a realised set of scenarios.
  function replay(m, x, cost, D, P, seed = 7) {
    let rnd = seed; const rand = () => (rnd = (rnd * 16807) % 2147483647) / 2147483647;
    const S = D[0].length, hold = new Float64Array(S), rule = new Float64Array(S), perf = new Float64Array(S);
    m.skus.forEach((k, i) => {
      if (x[i] < 1) return;
      const pf = Math.exp(-k.release / LEAD[k.product]), trig = 0.9 * x[i] * pf, c = cost[i], rf = k.refund;
      for (let s = 0; s < S; s++) {
        const d = D[i][s], p = P[i][s];
        let pick = 0; const n = Math.round(d); for (let j = 0; j < n; j++) if (rand() < pf) pick++;
        const est = 0.7 * (pick / pf) + 0.3 * k.p50 * 0.75;
        const keep = (pick < trig && rf > 0.05) ? Math.min(x[i], Math.max(est * 1.1, pick)) : x[i];
        hold[s] += p * Math.min(d, x[i]) - c * x[i];
        rule[s] += p * Math.min(d, keep) - c * x[i] + rf * c * (x[i] - keep);
        const kp = Math.min(d, x[i]); perf[s] += p * kp - c * x[i] + rf * c * (x[i] - kp);
      }
    });
    const st = a => ({ mean: a.reduce((x, y) => x + y, 0) / S, p5: quant(Array.from(a), 0.05), worst: Math.min(...a) });
    return { hold: st(hold), rule: st(rule), perfect: st(perf) };
  }

  async function solve(highs, m, o) {
    const t0 = Date.now();
    const lp = buildLP(m, o);
    const t1 = Date.now();
    const res = highs.solve(lp.text, { presolve: "on", time_limit: 60 });
    const n = m.skus.length, x = new Array(n).fill(0);
    if (res.Status === "Optimal" || res.Status === "Time limit reached") {
      for (let i = 0; i < n; i++) { const c = res.Columns["x" + i]; if (c) x[i] = c.Primal < 0.5 ? 0 : c.Primal; }
    }
    let dual = 0; const bud = (res.Rows || []).find(r => r.Name === "bud"); if (bud) dual = Math.abs(bud.Dual || 0);
    const D = o.D || m.D, P = o.P || m.P;
    const ev = evaluate(x, lp.cost, lp.v, D, P, o.alpha || 0.95);
    return Object.assign(ev, { x, cost: lp.cost, v: lp.v, status: res.Status, dual, buildMs: t1 - t0, solveMs: Date.now() - t1, lpBytes: lp.text.length });
  }

  // Benchmark buying rules
  function baselines(m, budget) {
    const n = m.skus.length, cost = m.skus.map(k => k.cost), cap = m.skus.map(k => k.allot * k.pav);
    const meanD = m.D.map(r => r.reduce((a, b) => a + b, 0) / r.length), meanP = m.P.map(r => r.reduce((a, b) => a + b, 0) / r.length);
    const mf = new Array(n).fill(0); let left = budget;
    m.skus.map((k, i) => i).sort((a, b) => meanP[b] / cost[b] - meanP[a] / cost[a]).forEach(i => { const t = Math.min(meanD[i], cap[i], left / cost[i]); if (t > 0) { mf[i] = t; left -= t * cost[i]; } });
    const v = m.skus.map((k, i) => salvage(k, cost[i]));
    let nv = m.skus.map((k, i) => { const cu = Math.max(meanP[i] - cost[i], 0), co = Math.max(cost[i] - v[i], 1e-6); return cu > 0 ? Math.min(quant(m.D[i], cu / (cu + co)), cap[i]) : 0; });
    const sp = nv.reduce((a, q, i) => a + q * cost[i], 0); if (sp > budget) nv = nv.map(q => q * budget / sp);
    return { "Markup-first rule": mf, "Per-SKU newsvendor": nv };
  }

  const api = { STRESS, shock, buildLP, solve, evaluate, playbook, replay, baselines, quant, salvage };
  if (typeof module !== "undefined") module.exports = api; else root.IAEngine = api;
})(typeof window !== "undefined" ? window : globalThis);

/* Solver worker: HiGHS (WebAssembly) + InvenAlpha engine, off the main thread. */
importScripts("highs.js", "engine.js");
const E = self.IAEngine;
let highs = null, base = null;

function market(edits, S) {
  const m = { skus: base.skus.map(k => Object.assign({}, k)), D: base.D.map(r => r.slice(0, S)), P: base.P.map(r => r.slice(0, S)) };
  if (edits) m.skus.forEach(k => { const e = edits[k.id]; if (e) Object.assign(k, e); });
  return m;
}

self.onmessage = async ({ data }) => {
  const { id, type, opts } = data;
  try {
    if (type === "init") {
      const wasm = await fetch("highs.wasm").then(r => r.arrayBuffer());
      base = opts.market;
      highs = await Module({ wasmBinary: wasm });
      return self.postMessage({ id, ok: true, n: base.skus.length, S: base.S });
    }
    if (type === "custom") { base = opts.market; return self.postMessage({ id, ok: true, n: base.skus.length, S: base.S }); }
    const S = Math.min(opts.S || 200, base.D[0].length);
    const m = market(opts.edits, S);
    const sh = (opts.shock && opts.shock !== "base") || opts.custom ? E.shock(m, opts.shock, opts.custom) : { D: m.D, P: m.P };
    if (type === "solve") {
      const r = await E.solve(highs, m, Object.assign({}, opts, { S, D: sh.D, P: sh.P }));
      const pb = E.playbook(m, r.x, r.cost, r.v, sh.D, sh.P);
      return self.postMessage({ id, ok: true, res: { mean: r.mean, p5: r.p5, cvar: r.cvar, lossProb: r.lossProb, spend: r.spend, prof: r.prof, x: r.x, status: r.status, dual: r.dual, solveMs: r.solveMs, buildMs: r.buildMs, lpBytes: r.lpBytes, S }, playbook: pb });
    }
    if (type === "evaluate") {
      const cost = m.skus.map(k => k.cost), v = m.skus.map(k => E.salvage(k, k.cost));
      const out = {};
      for (const [name, x] of Object.entries(opts.plans)) {
        const ev = E.evaluate(x, cost, v, sh.D, sh.P);
        out[name] = { mean: ev.mean, p5: ev.p5, cvar: ev.cvar, lossProb: ev.lossProb, spend: ev.spend };
      }
      return self.postMessage({ id, ok: true, res: out });
    }
    if (type === "baselines") return self.postMessage({ id, ok: true, res: E.baselines(m, opts.budget) });
    if (type === "replay") {
      const cost = m.skus.map(k => k.cost);
      return self.postMessage({ id, ok: true, res: E.replay(m, opts.x, cost, sh.D, sh.P) });
    }
  } catch (e) { self.postMessage({ id, ok: false, error: String(e && e.message || e) }); }
};

import { V3, clamp } from '../domain/units.js';
import { updateFit } from '../domain/fit/fit.js';
import { splitN, splitAnchor, splitD, splitCenter, volumeFraction } from '../domain/split/split.js';
import { halfFragments } from '../domain/split/fragments.js';
import { hostLigand, magnetWorld, checkMagnet, magnetStatus } from '../domain/connectors/magnets.js';
import { standKey, standPlan } from '../domain/stand/stand.js';
import { dowelPlan } from '../domain/connectors/dowel.js';
import { outputMetadata } from '../domain/manufacturing/outputs.js';
import { TRIM_DEFAULTS } from '../domain/fit/trim.js';

function trimFields(trim) {
  const t = trim && typeof trim === 'object' ? trim : TRIM_DEFAULTS;
  const share = typeof t.receptorShare === 'number' && Number.isFinite(t.receptorShare) ? clamp(t.receptorShare, 0, 1) : TRIM_DEFAULTS.receptorShare;
  const fillet = typeof t.fillet === 'number' && Number.isFinite(t.fillet) ? clamp(t.fillet, 0, 5) : TRIM_DEFAULTS.fillet;
  return [!!t.enabled, share, fillet];
}

function ligandTrimFields(fit) {
  const list = fit && Array.isArray(fit.ligands) ? fit.ligands : [];
  return list.map((st) => trimFields(st && st.trim));
}

// Derived state pipeline with dependency-key caching/invalidation.
// Heavy geometry (fit/positions/colours, stand plan, dowel plan, magnet checks, half fragments) is
// recomputed only when its own dependency key changes; view-only changes (showBed, opacity, ...) cost
// nothing. fragments are lazy and filled on demand via fragments().
export function createDeriver() {
  let runtime = null;
  let generation = 0;
  let current = null;
  const cache = {
    fitKey: null, fitLigands: [], minClear: 0, trimSummary: null,
    splitKey: null, split: null,
    magnetKey: null, magnetChecks: new Map(),
    standKey: null, stand: null,
    dowelKey: null, dowel: null,
    outputsKey: null, outputs: [],
    fragKey: null, frag: { A: null, B: null },
  };

  function reset(rt) {
    runtime = rt || null;
    generation++;
    cache.fitKey = null; cache.fitLigands = []; cache.minClear = 0; cache.trimSummary = null;
    cache.splitKey = null; cache.split = null;
    cache.magnetKey = null; cache.magnetChecks = new Map();
    cache.standKey = null; cache.stand = null;
    cache.dowelKey = null; cache.dowel = null;
    cache.outputsKey = null; cache.outputs = [];
    cache.fragKey = null; cache.frag = { A: null, B: null };
    current = null;
  }

  function defaultTrimSummary(state) {
    const list = ligandTrimFields(state.project.fit);
    return {
      active: false, receptorVertices: 0, ligandVertices: 0, maxReceptorMm: 0, maxLigandMm: 0,
      ligands: list.map((f) => ({
        active: false, receptorShare: f[1], fillet: f[2],
        receptorVertices: 0, ligandVertices: 0, maxReceptorMm: 0, maxLigandMm: 0,
      })),
    };
  }

  function emptySplit(state) {
    const sp = state.project.split, fit = state.project.fit;
    const n = splitN(sp), anchor = splitAnchor(sp, V3(0, 0, 0));
    const d = splitD(sp, V3(0, 0, 0), fit.scale);
    return { normal: [n.x, n.y, n.z], d, anchor: [anchor.x, anchor.y, anchor.z], fracA: 0.5 };
  }

  function update(state, _changed) {
    if (!runtime || !runtime.receptor) {
      current = {
        fit: { minClear: 0, tight: 0, contact: 0, buried: 0, ligands: [], trim: defaultTrimSummary(state) },
        split: emptySplit(state),
        fragments: { A: null, B: null }, magnets: [], stand: null, dowel: null, outputs: [],
      };
      return current;
    }
    const fit = state.project.fit, sp = state.project.split, fitScale = fit.scale;
    const ligands = runtime.ligands, nLig = ligands.length;
    const selected = clamp(Math.round((state.session && state.session.selectedLigand) || 0), 0, Math.max(0, nLig - 1));

    // ---- fit: heavy pose/position/clearance/colour pass keyed by fit geometry + per-ligand trim + colorMode
    const fk = JSON.stringify([
      generation, fit.scale, fit.target, fit.pocketOffset,
      fit.ligands.map((st) => [st.scale, st.offset, st.pose.t, st.pose.r, trimFields(st && st.trim)]),
      state.view ? (state.view.colorMode ?? 'clearance') : 'clearance',
    ]);
    if (fk !== cache.fitKey) {
      const res = updateFit(runtime, state);
      cache.fitKey = fk;
      cache.fitLigands = res.ligands;
      cache.minClear = res.minClear;
      cache.trimSummary = res.trim || defaultTrimSummary(state);
    }
    const ligStats = cache.fitLigands;
    const sel = ligStats[selected] || { minClear: 0, tight: 0, contact: 0, buried: 0 };
    const fitDerived = {
      minClear: nLig ? cache.minClear : 0,
      tight: sel.tight || 0, contact: sel.contact || 0, buried: sel.buried || 0,
      ligands: ligStats.map((s) => ({ minClear: s.minClear, tight: s.tight, contact: s.contact, buried: s.buried })),
      trim: cache.trimSummary || defaultTrimSummary(state),
    };

    // ---- split plane and volume share
    const center = splitCenter(runtime, selected);
    const sk = JSON.stringify([generation, fitScale, sp.enabled, sp.az, sp.el, sp.offset, sp.anchor, selected]);
    if (sk !== cache.splitKey) {
      const n = splitN(sp), anchor = splitAnchor(sp, center), d = splitD(sp, center, fitScale);
      const fracA = sp.enabled ? volumeFraction(runtime.insideSamples, n, d) : 0.5;
      cache.splitKey = sk;
      cache.split = { normal: [n.x, n.y, n.z], d, anchor: [anchor.x, anchor.y, anchor.z], fracA };
    }
    const splitDerived = cache.split;

    // ---- magnets: checks cached without view.explode; world display transform built every update
    const cm = state.project.connectors.magnet;
    const mags = state.project.connectors.magnets;
    const mk = JSON.stringify([
      generation, fit.scale, fit.pocketOffset,
      fit.ligands.map((st) => [st.scale, st.offset, st.pose.t, st.pose.r]),
      sp.az, sp.el, sp.offset, sp.anchor, selected,
      cm.holeDepth, cm.holeGap, state.project.manufacturing.nozzle,
      mags.map((m) => [m.id, m.host, m.pos, m.axis, m.radius, m.height, m.pole, m.uv, m.pair, m.outer]),
    ]);
    if (mk !== cache.magnetKey) {
      const w = { pos: V3(), axis: V3() };
      const checks = new Map();
      for (const m of mags) {
        magnetWorld(m, state, runtime, w, true);
        const seatedPos = [w.pos.x, w.pos.y, w.pos.z], seatedAxis = [w.axis.x, w.axis.y, w.axis.z];
        const check = checkMagnet(m, state, runtime, w);
        const status = magnetStatus(m, state, check);
        checks.set(m.id, { check, status, seatedPos, seatedAxis });
      }
      cache.magnetKey = mk;
      cache.magnetChecks = checks;
    }
    const w = { pos: V3(), axis: V3() };
    const byId = new Map(mags.map((m) => [m.id, m]));
    const magnetDerived = mags.map((m) => {
      const cs = cache.magnetChecks.get(m.id) || { check: null, status: 'bad' };
      magnetWorld(m, state, runtime, w, false);
      const worldPos = [w.pos.x, w.pos.y, w.pos.z], worldAxis = [w.axis.x, w.axis.y, w.axis.z];
      let seatedPos = cs.seatedPos, seatedAxis = cs.seatedAxis;
      if (!seatedPos) {
        magnetWorld(m, state, runtime, w, true);
        seatedPos = [w.pos.x, w.pos.y, w.pos.z]; seatedAxis = [w.axis.x, w.axis.y, w.axis.z];
      }
      const pair = m.pair != null ? byId.get(m.pair) : null;
      const repel = !!pair && pair.pole !== m.pole;
      return {
        id: m.id, host: m.host, hostLigand: hostLigand(m),
        worldPos, worldAxis, seatedPos, seatedAxis,
        check: cs.check, status: cs.status, repel,
        pairId: m.pair != null ? m.pair : null, pole: m.pole,
        radius: m.radius, height: m.height, outer: m.outer,
      };
    });

    // ---- shape-matched display stand plan (trim changes runtime geometry, so include it in the key)
    const trimKey = [fit.target, ligandTrimFields(fit)];
    const standK = generation + '|' + standKey(state, runtime) + '|' + JSON.stringify(trimKey);
    if (standK !== cache.standKey) {
      cache.standKey = standK;
      cache.stand = state.project.stand.enabled ? standPlan(state, runtime) : null;
    }

    // ---- dowel/post plan
    const dw = state.project.connectors.dowel;
    const dk = JSON.stringify([
      generation, dw.enabled, dw.diameter, dw.depth, dw.gap, dw.baseDiameter, dw.baseThickness,
      dw.az, dw.el, dw.axis, dw.offU, dw.offV,
      sp.enabled, sp.az, sp.el, sp.offset, sp.anchor, selected,
      fit.scale, fit.pocketOffset, fit.ligands.map((st) => [st.scale, st.offset, st.pose.t, st.pose.r]),
      trimKey,
      cm.holeGap,
      mags.map((m) => [m.id, m.host, m.pos, m.axis, m.radius, m.height, m.pole, m.uv, m.pair, m.outer]),
    ]);
    if (dk !== cache.dowelKey) {
      cache.dowelKey = dk;
      cache.dowel = dw.enabled && sp.enabled ? dowelPlan(state, runtime) : null;
    }

    // ---- output part metadata
    const ok = JSON.stringify([generation, state.project, selected]);
    if (ok !== cache.outputsKey) {
      cache.outputsKey = ok;
      cache.outputs = outputMetadata(state, runtime, { stand: cache.stand, dowel: cache.dowel, split: splitDerived });
    }

    // ---- lazy fragments: clear when key changes or split disabled
    if (!sp.enabled) {
      if (cache.fragKey !== null) { cache.fragKey = null; cache.frag = { A: null, B: null }; }
    } else {
      const fkey = fragmentKeyOf(state);
      if (fkey !== cache.fragKey) { cache.fragKey = fkey; cache.frag = { A: null, B: null }; }
    }

    current = {
      fit: fitDerived,
      split: splitDerived,
      fragments: cache.frag,
      magnets: magnetDerived,
      stand: cache.stand,
      dowel: cache.dowel,
      outputs: cache.outputs,
    };
    return current;
  }

  function fragmentKeyOf(state) {
    const fit = state.project.fit, sp = state.project.split;
    const selected = clamp(Math.round((state.session && state.session.selectedLigand) || 0), 0, Math.max(0, runtime && runtime.ligands ? runtime.ligands.length - 1 : 0));
    return JSON.stringify([
      generation, sp.az, sp.el, sp.offset, sp.anchor, selected,
      fit.scale, fit.target, fit.pocketOffset,
      fit.ligands.map((st) => [st.scale, st.offset, st.pose.t, st.pose.r, trimFields(st && st.trim)]),
    ]);
  }

  function fragments(state, side) {
    if (!runtime || !runtime.receptor) return null;
    const fkey = fragmentKeyOf(state);
    if (fkey !== cache.fragKey) {
      cache.fragKey = fkey;
      cache.frag = { A: null, B: null };
    }
    if (cache.frag[side]) return cache.frag[side];
    const result = halfFragments(state, runtime, side);
    cache.frag[side] = result;
    if (current) current.fragments = cache.frag;
    return result;
  }

  /** Compute/refresh both half fragment reports, reusing cached sides when keys are unchanged. */
  function ensureFragments(state) {
    if (!runtime || !runtime.receptor) return { A: null, B: null };
    const fkey = fragmentKeyOf(state);
    if (fkey !== cache.fragKey) {
      cache.fragKey = fkey;
      cache.frag = { A: null, B: null };
    }
    if (!cache.frag.A) cache.frag.A = halfFragments(state, runtime, 'A');
    if (!cache.frag.B) cache.frag.B = halfFragments(state, runtime, 'B');
    if (current) current.fragments = cache.frag;
    return cache.frag;
  }

  return { reset, update, fragments, ensureFragments, get: () => current, getRuntime: () => runtime };
}

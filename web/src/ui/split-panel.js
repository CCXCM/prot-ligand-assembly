// Split tab: enable, plane angles/offset, presets, explode preview, show A/B, A-half volume share,
// structured fragment diagnostics (debounced app.ensureFragments) and 3D fragment coloring toggle.
import { $, esc, setRange } from './dom.js';
import { num, clamp } from '../domain/units.js';

const EMPTY_HTML = '<div class="frag-empty">启用拆分后显示碎块检查。</div>';
const LOADING_HTML = '<div class="frag-empty">正在检查碎块…</div>';

function fmtCm3(mm3) {
  const cm3 = mm3 / 1000;
  return num(cm3, cm3 < 1 ? 3 : 2) + ' cm³';
}

function renderSide(side, f) {
  const label = side + ' 半';
  if (!f || !f.pieces) {
    return {
      state: 'warn',
      html: '<section class="frag-side" data-s="warn"><div class="frag-head"><span class="frag-dot"></span>' +
        '<span class="frag-name">' + label + '</span><span class="frag-pill" data-s="warn">该半无实体</span></div>' +
        '<div class="frag-meta">该半没有闭合实体</div></section>',
    };
  }
  const loose = Array.isArray(f.looseComponents) ? f.looseComponents : [];
  const fragItems = loose.filter((c) => !c.speck);
  const frags = f.frags != null ? f.frags : fragItems.length;
  const specks = f.specks != null ? f.specks : loose.filter((c) => c.speck).length;
  let pill;
  if (frags > 0 && specks > 0) pill = '碎块 ' + frags + ' · 碎屑 ' + specks;
  else if (frags > 0) pill = frags + ' 处碎块';
  else if (specks > 0) pill = '碎屑 ' + specks;
  else pill = '完整';
  const state = (frags > 0 || specks > 0) ? 'warn' : 'ok';
  const main = f.components && f.components[0];
  const meta = main
    ? '主体 ' + fmtCm3(main.volume) + '（' + num(main.fraction * 100, 1) + '%） · 共 ' + f.pieces + ' 块'
    : '共 ' + (f.pieces || 0) + ' 块';
  const maxLoose = loose.length ? loose[0].volume : (f.maxVol || 0);
  let rows = '';
  for (let i = 0; i < fragItems.length; i++) {
    const c = fragItems[i];
    const ratio = maxLoose > 0 ? clamp(c.volume / maxLoose * 100, 0, 100) : 100;
    const title = c.triangles != null ? ' title="' + c.triangles + ' 个三角形"' : '';
    rows += '<div class="frag-row"' + title + '><span class="frag-dot"></span><span class="frag-name">碎块 #' + (i + 1) + '</span>' +
      '<span class="frag-vol">' + fmtCm3(c.volume) + '</span>' +
      '<span class="frag-pct">' + num(c.fraction * 100, 1) + ' %</span>' +
      '<div class="frag-bar"><i style="width:' + ratio.toFixed(1) + '%"></i></div></div>';
  }
  if (specks > 0) {
    let maxSpeck = f.speckMax;
    if (maxSpeck == null) maxSpeck = loose.filter((c) => c.speck).reduce((m, c) => Math.max(m, c.volume), 0);
    rows += '<div class="frag-row"><span class="frag-dot"></span><span class="frag-name">碎屑 × ' + specks + '</span>' +
      '<span class="frag-tag">碎屑</span><span class="frag-vol">最大 ' + num(maxSpeck, 1) + ' mm³</span></div>';
  }
  const html = '<section class="frag-side" data-s="' + state + '"><div class="frag-head"><span class="frag-dot"></span>' +
    '<span class="frag-name">' + label + '</span><span class="frag-pill" data-s="' + state + '">' + pill + '</span></div>' +
    '<div class="frag-meta">' + meta + '</div>' + (rows ? '<div class="frag-list">' + rows + '</div>' : '') + '</section>';
  return { state, html };
}

export function createSplitPanel(app, scene) {
  let fragKey = '';
  let fragTimer = 0;
  let fragRuntime = null;
  let lastPanelHtml = '';
  let fragmentsError = '';

  function setPanel(html, state) {
    const panel = $('#frag-panel');
    if (!panel) return;
    panel.dataset.s = state;
    if (html !== lastPanelHtml) {
      lastPanelHtml = html;
      panel.innerHTML = html;
    }
  }

  function renderFragments(frags) {
    const a = renderSide('A', frags.A), b = renderSide('B', frags.B);
    setPanel(a.html + b.html, a.state === 'ok' && b.state === 'ok' ? 'ok' : 'warn');
  }

  function showFragError(err) {
    const msg = err && err.message ? err.message : String(err);
    setPanel('<div class="frag-empty" data-s="bad">碎块检查失败：' + esc(msg) + '</div>', 'bad');
  }

  function cancelTimer() {
    if (fragTimer) { clearTimeout(fragTimer); fragTimer = 0; }
  }

  function runEnsure() {
    cancelTimer();
    if (!app.ready || !app.state.project.split.enabled) return;
    try {
      app.ensureFragments();
    } catch (err) {
      fragmentsError = err && err.message ? err.message : String(err);
      showFragError(err);
    }
  }

  function scheduleEnsure() {
    cancelTimer();
    fragTimer = setTimeout(() => {
      fragTimer = 0;
      if (!app.ready || !app.state.project.split.enabled) return;
      try {
        app.ensureFragments();
      } catch (err) {
        fragmentsError = err && err.message ? err.message : String(err);
        showFragError(err);
      }
    }, 120);
  }

  function bind() {
    $('#c-split').addEventListener('change', (e) => {
      app.store.update(['split'], (s) => { s.project.split.enabled = e.target.checked; });
    });
    const splitRange = (sel, fn) => {
      $(sel).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        app.store.update(['split'], (s) => {
          s.project.split.enabled = true;
          fn(s.project.split, v);
        });
      });
    };
    splitRange('#r-az', (sp, v) => { sp.az = v; });
    splitRange('#r-el', (sp, v) => { sp.el = v; });
    splitRange('#r-off', (sp, v) => { sp.offset = v; });
    $('#r-exp').addEventListener('input', (e) => {
      app.store.update(['view'], (s) => { s.view.explode = parseFloat(e.target.value); });
    });
    $('#c-showa').addEventListener('change', (e) => {
      app.store.update(['view'], (s) => { s.view.showA = e.target.checked; });
    });
    $('#c-showb').addEventListener('change', (e) => {
      app.store.update(['view'], (s) => { s.view.showB = e.target.checked; });
    });
    $('#c-fragcolor').addEventListener('change', (e) => {
      const checked = e.target.checked;
      app.store.update(['view'], (s) => { s.view.highlightFragments = checked; });
      if (checked && app.ready && app.state.project.split.enabled) {
        const f = app.derived.fragments;
        if (!f || !f.A || !f.B) runEnsure();
      }
    });
    $('#split-presets').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      app.actions.setSplitPreset(b.dataset.p);
    });
    $('#b-look').addEventListener('click', () => {
      if (!app.ready) return;
      const plane = app.getSplitPlane();
      scene.viewDir(plane.normal);
    });
  }

  function sync(state, derived, runtime) {
    const sp = state.project.split, view = state.view;
    $('#c-split').checked = !!sp.enabled;
    setRange('r-az', sp.az, num(sp.az, 0));
    setRange('r-el', sp.el, num(sp.el, 0));
    const offEl = $('#r-off');
    const off = sp.offset;
    const lo = off < -25 ? off - 5 : -25;
    const hi = off > 25 ? off + 5 : 25;
    if (parseFloat(offEl.min) !== lo) offEl.min = String(lo);
    if (parseFloat(offEl.max) !== hi) offEl.max = String(hi);
    setRange('r-off', off, num(off, 1));
    setRange('r-exp', view.explode || 0, num(view.explode || 0, 1));
    $('#c-showa').checked = view.showA !== false;
    $('#c-showb').checked = view.showB !== false;
    $('#c-fragcolor').checked = !!view.highlightFragments;
    $('#m-fraca').textContent = sp.enabled ? num(derived.split.fracA * 100, 0) + ' %' : '—';

    if (runtime !== fragRuntime) {
      fragRuntime = runtime;
      fragKey = '';
      fragmentsError = '';
      cancelTimer();
    }
    if (!runtime || !sp.enabled) {
      if (fragKey !== '' || fragmentsError) { fragKey = ''; fragmentsError = ''; }
      cancelTimer();
      setPanel(EMPTY_HTML, 'idle');
      return;
    }
    const fit = state.project.fit;
    const ligandFitKey = (fit.ligands || []).map((st) => {
      const tr = st.trim || { enabled: false, receptorShare: 0.5, fillet: 1.5 };
      return [
        st.scale, st.offset,
        (st.pose && st.pose.t ? st.pose.t.join(',') : '0,0,0'),
        (st.pose && st.pose.r ? st.pose.r.join(',') : '0,0,0'),
        !!tr.enabled, tr.receptorShare, tr.fillet,
      ].join('/');
    }).join(';');
    const key = [sp.az, sp.el, sp.offset, sp.anchor ? sp.anchor.join(',') : '',
      state.session.selectedLigand || 0, fit.scale, fit.pocketOffset, ligandFitKey].join('|');
    const frags = derived.fragments;
    if (key !== fragKey) {
      fragKey = key;
      fragmentsError = '';
      cancelTimer();
      // Always go through ensureFragments on a key change so stale cached halves can never be
      // rendered (e.g. after trim or ligand pose/scale/offset edits).
      setPanel(LOADING_HTML, 'idle');
      scheduleEnsure();
      return;
    }
    if (fragmentsError) { showFragError({ message: fragmentsError }); return; }
    if (frags && frags.A && frags.B) {
      renderFragments(frags);
    } else if (!fragTimer) {
      setPanel(LOADING_HTML, 'idle');
      scheduleEnsure();
    }
  }

  bind();
  return { sync };
}

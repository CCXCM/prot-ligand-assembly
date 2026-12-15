// Stand tab: shape-matched display stand settings, dynamic platform slider bounds from the plan,
// display-orientation bottom view and plan info line.
import { $, flash, setRange, renderStats } from './dom.js';
import { num, clamp } from '../domain/units.js';

export function createStandPanel(app, scene) {
  function bind() {
    const standRange = (sel, key) => {
      $(sel).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        app.store.update(['stand'], (s) => { s.project.stand[key] = v; });
      });
    };
    standRange('#r-s-az', 'az');
    standRange('#r-s-el', 'el');
    standRange('#r-s-lift', 'lift');
    standRange('#r-s-ou', 'offU');
    standRange('#r-s-ov', 'offV');
    standRange('#r-s-baseh', 'baseH');
    standRange('#r-s-baser', 'baseR');
    standRange('#r-s-stemd', 'stemD');
    standRange('#r-s-sr', 'supportR');
    standRange('#r-s-st', 'supportT');
    standRange('#r-s-smooth', 'smooth');
    standRange('#r-s-clr', 'clearance');
    $('#r-s-plat').addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      const plan = app.standPlan();
      let frac;
      if (plan && plan.platMax > plan.platMin) frac = clamp((v - plan.platMin) / (plan.platMax - plan.platMin), 0, 1);
      else frac = clamp(v / 100, 0, 1);
      app.store.update(['stand'], (s) => { s.project.stand.platFrac = frac; });
    });
    $('#c-stand').addEventListener('change', (e) => {
      app.store.update(['stand'], (s) => { s.project.stand.enabled = e.target.checked; });
    });
    $('#s-s-axis').addEventListener('change', (e) => {
      const v = e.target.value;
      app.store.update(['stand'], (s) => { s.project.stand.axis = v; });
    });
    $('#b-stand-view').addEventListener('click', () => {
      if (!app.ready) { flash('还没有载入模型'); return; }
      if (!app.state.project.stand.enabled) { flash('先启用展示支架'); return; }
      if (!app.standPlan()) { flash('还没有可用的模型'); return; }
      scene.standView(app.standUp());
    });
  }

  // Sliders are declared with ±40 bounds; project imports allow ±60, so expand the range to include
  // imported values (with a small margin) without clamping the state value.
  function fitSliderRange(id, value, base) {
    const el = $('#' + id);
    if (!el) return;
    const lo = value < -base ? value - 5 : -base;
    const hi = value > base ? value + 5 : base;
    if (parseFloat(el.min) !== lo) el.min = String(lo);
    if (parseFloat(el.max) !== hi) el.max = String(hi);
  }

  function sync(state, derived, runtime) {
    const st = state.project.stand;
    $('#c-stand').checked = !!st.enabled;
    setRange('r-s-az', st.az, num(st.az, 0));
    setRange('r-s-el', st.el, num(st.el, 0));
    setRange('r-s-lift', st.lift, num(st.lift, 1));
    fitSliderRange('r-s-ou', st.offU, 40);
    fitSliderRange('r-s-ov', st.offV, 40);
    setRange('r-s-ou', st.offU, num(st.offU, 1));
    setRange('r-s-ov', st.offV, num(st.offV, 1));
    setRange('r-s-baseh', st.baseH, num(st.baseH, 1));
    setRange('r-s-baser', st.baseR, num(st.baseR, 0));
    setRange('r-s-stemd', st.stemD, num(st.stemD, 1));
    setRange('r-s-sr', st.supportR, num(st.supportR, 0));
    setRange('r-s-st', st.supportT, num(st.supportT, 1));
    setRange('r-s-smooth', st.smooth, num(st.smooth, 1));
    setRange('r-s-clr', st.clearance, num(st.clearance, 2));
    const axisEl = $('#s-s-axis');
    if (['com', 'mid', 'low'].includes(st.axis)) axisEl.value = st.axis;

    const plan = st.enabled && runtime ? derived.stand : null;
    const platEl = $('#r-s-plat');
    if (plan) {
      platEl.min = plan.platMin.toFixed(2);
      platEl.max = plan.platMax.toFixed(2);
      setRange('r-s-plat', plan.platform, num(plan.platform, 1));
    } else {
      platEl.min = '0';
      platEl.max = '100';
      setRange('r-s-plat', st.platFrac * 100, num(st.platFrac * 100, 1));
    }

    const infoEl = $('#stand-info');
    if (!st.enabled) {
      infoEl.innerHTML = '';
      infoEl.dataset.s = '';
    } else if (!runtime) {
      renderStats(infoEl, null, [{ s: 'bad', text: '还没有载入模型。' }]);
      infoEl.dataset.s = 'bad';
    } else if (!plan) {
      renderStats(infoEl, null, [{ s: 'bad', text: '当前设置无法生成展示支架。' }]);
      infoEl.dataset.s = 'bad';
    } else {
      const warnings = [];
      if (plan.clampedLift) warnings.push('实际抬升已增加以避让底座');
      if (!plan.lowInside) warnings.push('最低点超出支撑面');
      const rows = [
        ['尺寸', num(plan.size, 1) + ' × ' + num(plan.size, 1) + ' × ' + num(plan.topMax, 1), 'mm'],
        ['体积', num(plan.volume / 1000, 1), 'cm³'],
        ['底座', '⌀' + num(plan.baseR * 2, 1) + ' × ' + num(plan.baseH, 1), 'mm'],
        ['立柱', '⌀' + num(plan.stemR * 2, 1) + ' × ' + num(plan.stemLen, 1), 'mm'],
        ['支撑面', '⌀' + num(plan.supportR * 2, 1) + ' × ' + num(plan.supportT, 1), 'mm'],
        ['实际抬升', num(plan.effLift, 1), 'mm'],
      ];
      renderStats(infoEl, rows, warnings.map((w) => ({ s: 'warn', text: w })));
      infoEl.dataset.s = warnings.length ? 'warn' : 'ok';
    }
  }

  bind();
  return { sync };
}

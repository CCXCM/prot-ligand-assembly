// Connectors tab: magnet defaults, hole settings, pick mode buttons, magnet list (from derived.magnets)
// and the independent dowel/base connector settings + info line.
import { $, esc, flash, setRange, verdict, fmm, wallState, renderStats } from './dom.js';
import { num } from '../domain/units.js';
import { ligandLabel } from '../domain/manufacturing/outputs.js';

export function createConnectorsPanel(app, scene) {
  let dowelInfoCache = { plan: null, info: null };

  function getDowelInfo() {
    const plan = app.derived.dowel;
    if (!plan) return null;
    if (dowelInfoCache.plan !== plan) {
      dowelInfoCache.plan = plan;
      dowelInfoCache.info = app.dowelInfo();
    }
    return dowelInfoCache.info;
  }

  function bind() {
    $('#b-pick-plane').addEventListener('click', () => app.actions.setMagnetPick('plane'));
    $('#b-pick-surf').addEventListener('click', () => app.actions.setMagnetPick('surface'));
    const magRange = (sel, key) => {
      $(sel).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        app.store.update(['connectors.magnet'], (s) => { s.project.connectors.magnet[key] = v; });
      });
    };
    magRange('#r-md', 'diameter');
    magRange('#r-mh', 'thickness');
    magRange('#r-hd', 'holeDepth');
    magRange('#r-hg', 'holeGap');
    $('#c-holes').addEventListener('change', (e) => {
      app.store.update(['connectors.magnet'], (s) => { s.project.connectors.magnet.holesEnabled = e.target.checked; });
    });
    $('#mag-presets').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const d = parseFloat(b.dataset.d), h = parseFloat(b.dataset.h);
      app.store.update(['connectors.magnet'], (s) => {
        s.project.connectors.magnet.diameter = d;
        s.project.connectors.magnet.thickness = h;
      });
    });
    $('#mag-list').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const id = +b.dataset.id;
      if (b.dataset.act === 'del') app.actions.removeMagnet(id);
      else if (b.dataset.act === 'pole') app.actions.toggleMagnetPole(id);
    });

    const dowelRange = (sel, key) => {
      $(sel).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel[key] = v; });
      });
    };
    dowelRange('#r-pdia', 'diameter');
    dowelRange('#r-pdep', 'depth');
    dowelRange('#r-pgap', 'gap');
    dowelRange('#r-bdia', 'baseDiameter');
    dowelRange('#r-bthk', 'baseThickness');
    dowelRange('#r-d-az', 'az');
    dowelRange('#r-d-el', 'el');
    dowelRange('#r-d-ou', 'offU');
    dowelRange('#r-d-ov', 'offV');
    $('#s-d-axis').addEventListener('change', (e) => {
      const v = e.target.value;
      if (!['com', 'mid', 'low'].includes(v)) return;
      app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.axis = v; });
    });
    $('#c-dowel').addEventListener('change', (e) => {
      app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.enabled = e.target.checked; });
    });
    $('#b-dowel-view').addEventListener('click', () => {
      const st = app.state;
      if (!app.ready) { flash('还没有载入模型'); return; }
      if (!st.project.connectors.dowel.enabled) { flash('先启用立柱底座'); return; }
      if (!st.project.split.enabled) { flash('先在“拆分”页启用拆分'); return; }
      const plan = app.dowelPlan();
      const info = app.dowelInfo();
      const invalid = !plan || plan.valid === false || !info || info.valid === false;
      if (invalid) {
        flash((plan && plan.reason) || (info && info.reason) || '当前切面无法生成立柱底座');
        return;
      }
      const frame = info.frame || plan.frame || {};
      const W = frame.W || [0, 0, 1];
      const up = frame.V || [0, 1, 0];
      scene.bottomView(W, up);
    });
  }

  function renderMagnetList(state, derived, runtime) {
    const list = $('#mag-list');
    const mags = state.project.connectors.magnets;
    const dm = derived.magnets || [];
    if (!runtime || !mags.length || !dm.length) {
      list.innerHTML = '<div class="empty">还没有磁铁</div>';
      return;
    }
    const scale = state.project.fit.scale;
    const nozzle = state.project.manufacturing.nozzle;
    const byId = new Map(dm.map((m) => [m.id, m]));
    const seen = new Set();
    let html = '';
    for (const a of dm) {
      if (seen.has(a.id)) continue;
      let b = null;
      if (a.pairId != null) {
        const p = byId.get(a.pairId);
        if (p && !seen.has(p.id)) { b = p; seen.add(p.id); }
      }
      seen.add(a.id);
      const cs = b ? [a.check, b.check].filter(Boolean) : [a.check].filter(Boolean);
      const cvals = cs.length ? cs : [{ lat: Infinity, end: Infinity, other: Infinity }];
      const lat = Math.min(...cvals.map((c) => c.lat));
      const end = Math.min(...cvals.map((c) => c.end));
      const other = Math.min(...cvals.map((c) => c.other));
      const repel = !!b && a.pole !== b.pole;
      let st = b
        ? (a.status === 'bad' || b.status === 'bad' ? 'bad' : a.status === 'warn' || b.status === 'warn' ? 'warn' : 'ok')
        : a.status;
      if (repel && st === 'ok') st = 'warn';
      const k = a.hostLigand != null ? a.hostLigand : -1;
      let where;
      if (b) where = 'A 半 + B 半';
      else if (a.host === 'rec') where = '受体';
      else if (k >= 0 && runtime.ligands[k]) where = ligandLabel(runtime.ligands[k].meta, k, runtime.ligands.length);
      else where = '配体';
      const near = k < 0 && runtime.ligands.length > 1 && a.check && a.check.otherLig >= 0
        ? '距 ' + esc(String(runtime.ligands[a.check.otherLig].meta.name || '配体'))
        : '距配体';
      // Magnet list shows assembly (seated) coordinates without the visual explode offset; the 3D
      // scene and placement checks keep using worldPos/worldAxis.
      const seatedPos = a.seatedPos || a.worldPos;
      const pos = seatedPos.map((v) => num(v * scale, 1)).join(', ');
      const dia = num(a.radius * 2 * scale, 1), thk = num(a.height * scale, 1);
      html += '<div class="mag" data-s="' + st + '"><div class="mag-top"><span class="id">#' + a.id + '</span><span class="where">' + esc(where) +
        (b ? (repel ? ' · 同极相斥' : ' · 异极相吸') : '') + '</span>' +
        '<button type="button" data-act="pole" data-id="' + a.id + '">换极性</button>' +
        '<button type="button" data-act="del" data-id="' + a.id + '" class="danger">删除</button></div>' +
        '<div class="mag-pos" title="装配位置（seated），不含爆炸显示偏移">⌀' + dia + '×' + thk + ' mm · 中心 (' + pos + ')</div><div class="mag-chk">' +
        '<div>侧壁<b data-s="' + wallState(lat, nozzle) + '">' + fmm(lat) + '</b></div>' +
        '<div>底壁<b data-s="' + wallState(end, nozzle) + '">' + fmm(end) + '</b></div>' +
        '<div>' + (k >= 0 ? '距受体' : near) + '<b' + (k >= 0 ? '' : ' data-s="' + wallState(other, nozzle) + '"') + '>' + fmm(other) + '</b></div>' +
        '</div></div>';
    }
    list.innerHTML = html;
  }

  function sync(state, derived, runtime) {
    const cm = state.project.connectors.magnet, dw = state.project.connectors.dowel;
    setRange('r-md', cm.diameter, num(cm.diameter, 1));
    setRange('r-mh', cm.thickness, num(cm.thickness, 1));
    setRange('r-hd', cm.holeDepth, num(cm.holeDepth, 1));
    setRange('r-hg', cm.holeGap, num(cm.holeGap, 2));
    $('#c-holes').checked = !!cm.holesEnabled;
    const pick = state.session.pickMode;
    $('#b-pick-plane').classList.toggle('on', pick === 'plane');
    $('#b-pick-surf').classList.toggle('on', pick === 'surface');

    const mags = state.project.connectors.magnets;
    $('#mag-count').textContent = String(mags.length);
    $('#d-mag').textContent = mags.length + ' 个';
    $('#hole-hint').innerHTML = '孔径 = 磁铁直径 + 2 × 间隙 = <b>' + num(cm.diameter + 2 * cm.holeGap, 2) + ' mm</b>。' +
      (cm.holeDepth < cm.thickness - 1e-9 ? '<b>孔深小于磁铁厚度（' + num(cm.thickness, 1) + ' mm），磁铁会露出切面。</b>' : '') +
      '清单里的“侧壁 / 底壁”按孔的尺寸计算。表面磁铁的孔暂不导出。';

    renderMagnetList(state, derived, runtime);

    // connector verdict combines magnet wall checks and dowel readiness
    if (!runtime) {
      verdict('v-conn', 'idle', '—');
    } else {
      const dm = derived.magnets || [];
      const bad = dm.filter((m) => m.status === 'bad').length;
      const warn = dm.filter((m) => m.status === 'warn').length;
      const repel = dm.some((m) => m.repel);
      let s = 'ok';
      const parts = [];
      if (mags.length) {
        if (bad) s = 'bad'; else if (warn || repel) s = 'warn';
        parts.push(bad ? bad + ' 个不合格' : warn ? warn + ' 个偏薄' : repel ? '同极相斥' : mags.length + ' 个达标');
      }
      if (dw.enabled) {
        if (!state.project.split.enabled) {
          if (s === 'ok') s = 'warn';
          parts.push('立柱需拆分');
        } else {
          const plan = derived.dowel;
          if (!plan) {
            s = 'bad';
            parts.push('立柱不可用');
          } else if (plan.valid === false) {
            s = 'bad';
            parts.push('立柱不可用：' + (plan.reason || '当前设置无效'));
          } else {
            parts.push('立柱就绪');
          }
        }
      }
      if (!mags.length && !dw.enabled) verdict('v-conn', 'idle', '未配置');
      else verdict('v-conn', s, parts.join(' · '));
    }

    setRange('r-pdia', dw.diameter, num(dw.diameter, 1));
    setRange('r-pdep', dw.depth, num(dw.depth, 1));
    setRange('r-pgap', dw.gap, num(dw.gap, 2));
    setRange('r-bdia', dw.baseDiameter, num(dw.baseDiameter, 0));
    setRange('r-bthk', dw.baseThickness, num(dw.baseThickness, 1));
    const dAz = dw.az != null ? dw.az : 0, dEl = dw.el != null ? dw.el : 90;
    const dOffU = dw.offU != null ? dw.offU : 0, dOffV = dw.offV != null ? dw.offV : 0;
    setRange('r-d-az', dAz, num(dAz, 0));
    setRange('r-d-el', dEl, num(dEl, 0));
    setRange('r-d-ou', dOffU, num(dOffU, 1));
    setRange('r-d-ov', dOffV, num(dOffV, 1));
    const dAxis = $('#s-d-axis');
    const axisVal = ['com', 'mid', 'low'].includes(dw.axis) ? dw.axis : 'com';
    if (dAxis.value !== axisVal) dAxis.value = axisVal;
    $('#c-dowel').checked = !!dw.enabled;
    const infoEl = $('#dowel-info');
    if (!dw.enabled) {
      infoEl.innerHTML = '';
      infoEl.dataset.s = '';
    } else if (!runtime) {
      renderStats(infoEl, null, [{ s: 'bad', text: '还没有载入模型。' }]);
      infoEl.dataset.s = 'bad';
    } else if (!state.project.split.enabled) {
      renderStats(infoEl, null, [{ s: 'warn', text: '先在“拆分”页启用拆分以生成立柱底座。' }]);
      infoEl.dataset.s = 'warn';
    } else {
      const plan = app.derived.dowel;
      const info = getDowelInfo();
      if (!plan || !info) {
        renderStats(infoEl, null, [{ s: 'bad', text: '当前切面无法生成立柱底板。' }]);
        infoEl.dataset.s = 'bad';
      } else if (info.valid === false || plan.valid === false) {
        renderStats(infoEl, null, [{ s: 'bad', text: '无法生成立柱底座：' + (info.reason || plan.reason || '当前设置无效') }]);
        infoEl.dataset.s = 'bad';
      } else {
        const warnings = Array.from(new Set([
          ...((info && info.warnings) || []),
          ...((plan && plan.warnings) || []),
        ]));
        const axisLabel = { com: '重心', mid: '投影中心', low: '最低点' }[axisVal] || '重心';
        const orient = info.orientation || { az: dAz, el: dEl };
        const rows = [
          ['底板', '⌀' + num(info.baseR * 2, 1) + ' × ' + num(dw.baseThickness, 1), 'mm'],
          ['立柱', '⌀' + num(dw.diameter, 1) + ' × 深 ' + num(dw.depth, 1), 'mm'],
          ['朝向', num(orient.az, 0) + '° / ' + num(orient.el, 0) + '°', null],
          ['中心', axisLabel + ' (' + num(dOffU, 1) + ', ' + num(dOffV, 1) + ')', 'mm'],
          ['柱距', num(info.spread, 1), 'mm'],
          ['体积', num(info.volume, 2), 'cm³'],
        ];
        renderStats(infoEl, rows, warnings.map((w) => ({ s: 'warn', text: w })));
        infoEl.dataset.s = warnings.length ? 'warn' : 'ok';
      }
    }
  }

  bind();
  return { sync };
}

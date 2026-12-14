// Resizable, collapsible side panels.
//
// The widths live in two CSS custom properties on #app (--left-w / --right-w) and the collapsed state in
// two classes; the grid columns read the properties, so the stage resizes and its ResizeObserver keeps
// the 3D view in sync. The state is persisted in localStorage and restored on boot.

const KEY = 'asm-layout-v1';
const DEFAULTS = { leftW: 264, rightW: 318, leftOpen: true, rightOpen: true };
const LIMITS = { left: [200, 420], right: [250, 560] };
const SIDES = ['left', 'right'];

export function initLayout() {
  const app = document.getElementById('app');
  const rz = {};
  for (const side of SIDES) rz[side] = document.getElementById('rz-' + side);
  if (!app || !rz.left || !rz.right) return;

  let state = read();
  const clamp = (v, lim) => Math.min(lim[1], Math.max(lim[0], Math.round(v)));

  function read() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (raw && typeof raw === 'object') return { ...DEFAULTS, ...raw };
    } catch { /* private mode, blocked storage: just run without persistence */ }
    return { ...DEFAULTS };
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
  }
  function apply() {
    app.style.setProperty('--left-w', (state.leftOpen ? state.leftW : 0) + 'px');
    app.style.setProperty('--right-w', (state.rightOpen ? state.rightW : 0) + 'px');
    for (const side of SIDES) {
      const open = state[side + 'Open'];
      const el = rz[side];
      app.classList.toggle(side + '-collapsed', !open);
      el.setAttribute('aria-valuemin', String(LIMITS[side][0]));
      el.setAttribute('aria-valuemax', String(LIMITS[side][1]));
      el.setAttribute('aria-valuenow', String(open ? state[side + 'W'] : 0));
      el.title = open ? '拖动调整宽度，单击收起' : '单击展开' + (side === 'left' ? '左侧栏' : '右侧栏');
    }
  }
  function toggle(side) {
    state[side + 'Open'] = !state[side + 'Open'];
    apply();
    save();
  }
  function bind(side) {
    const el = rz[side], wKey = side + 'W', sign = side === 'left' ? 1 : -1;
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.focus();
      try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      drag = { x: e.clientX, w: state[wKey], moved: false };
      el.classList.add('dragging');
      document.body.classList.add('dragging');
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (!drag.moved) return;
      if (!state[side + 'Open']) state[side + 'Open'] = true;
      state[wKey] = clamp(drag.w + sign * dx, LIMITS[side]);
      apply();
    });
    const finish = (e) => {
      if (!drag) return;
      el.classList.remove('dragging');
      document.body.classList.remove('dragging');
      const wasClick = !drag.moved;
      drag = null;
      if (wasClick) toggle(side); else save();
      try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    // A scripted element.click() has no pointer sequence: toggle here. A real click already toggled in
    // pointerup, and its click event is trusted, so it is ignored here.
    el.addEventListener('click', (e) => { if (!e.isTrusted) toggle(side); });
    el.addEventListener('dblclick', () => {
      state[side + 'Open'] = true;
      state[wKey] = DEFAULTS[wKey];
      apply();
      save();
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(side); return; }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const step = (e.shiftKey ? 40 : 16) * (e.key === 'ArrowRight' ? 1 : -1) * sign;
      state[side + 'Open'] = true;
      state[wKey] = clamp(state[wKey] + step, LIMITS[side]);
      apply();
      save();
    });
  }
  for (const side of SIDES) bind(side);
  apply();
}

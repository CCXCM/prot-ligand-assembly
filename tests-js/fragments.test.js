import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../web/src/app/app.js';
import { FRAG_MIN } from '../web/src/domain/split/fragments.js';
import { loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

function chunkVolumes(looseTriangles, looseComponents) {
  const out = [];
  let off = 0;
  for (const comp of looseComponents) {
    const end = off + comp.triangles * 9;
    let vol = 0;
    for (let i = off; i < end; i += 9) {
      const t = looseTriangles;
      vol += (t[i] * (t[i + 4] * t[i + 8] - t[i + 5] * t[i + 7]) +
        t[i + 1] * (t[i + 5] * t[i + 6] - t[i + 3] * t[i + 8]) +
        t[i + 2] * (t[i + 3] * t[i + 7] - t[i + 4] * t[i + 6])) / 6;
    }
    out.push(Math.abs(vol));
    off = end;
  }
  return out;
}

test('fragments: structured component fields and looseTriangles for preset 0', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  assert.deepEqual(app.derived.fragments, { A: null, B: null });
  const msgs = [];
  const unsub = app.subscribe((state, changed, derived) => msgs.push({ changed: changed.slice(), hasA: !!(derived.fragments && derived.fragments.A), hasB: !!(derived.fragments && derived.fragments.B) }));
  const out = app.ensureFragments();
  assert.equal(msgs.length, 1);
  assert.deepEqual(msgs[0], { changed: ['fragments'], hasA: true, hasB: true });
  assert.equal(app.derived.fragments.A, out.A);
  assert.equal(app.derived.fragments.B, out.B);

  const A = out.A, B = out.B;
  // legacy summary fields keep their old values
  assert.equal(A.pieces, 2);
  assert.equal(A.frags, 1);
  assert.equal(A.specks, 0);
  assert.ok(near(A.maxFrac, 0.0030087266381945304, 1e-12));
  assert.ok(near(A.maxVol, 54.85846783877745, 1e-6));
  assert.equal(A.speckMax, 0);
  assert.equal(A.loose.length, 1);
  assert.ok(near(A.loose[0], 54.85846783877745, 1e-6));
  assert.ok(near(A.total, 18233.118004930082, 1e-4));
  assert.equal(B.pieces, 2);
  assert.equal(B.frags, 1);
  assert.ok(near(B.loose[0], 14.617747636804562, 1e-6));

  // structured components
  assert.deepEqual(A.components, [
    { volume: 18178.259537091304, fraction: 0.9969912733618055, triangles: 65586, speck: false, main: true },
    { volume: 54.85846783877745, fraction: 0.0030087266381945304, triangles: 1278, speck: false, main: false },
  ]);
  assert.deepEqual(A.looseComponents, [
    { volume: 54.85846783877745, fraction: 0.0030087266381945304, triangles: 1278, speck: false },
  ]);
  assert.equal(B.components.length, 2);
  assert.ok(near(B.components[0].volume, 21462.22748489227, 1e-5));
  assert.equal(B.components[0].triangles, 85384);
  assert.equal(B.components[0].main, true);
  assert.equal(B.components[1].main, false);
  assert.ok(near(B.looseComponents[0].volume, 14.617747636804562, 1e-6));
  assert.equal(B.looseComponents[0].triangles, 488);

  // invariants shared by both halves
  for (const F of [A, B]) {
    assert.ok(F.components.every((c) => c.main === (F.components[0] === c)));
    assert.ok(F.components[1].volume <= F.components[0].volume);
    assert.ok(near(F.components.reduce((s, c) => s + c.fraction, 0), 1, 1e-9));
    assert.deepEqual(F.loose, F.looseComponents.map((c) => c.volume));
    assert.ok(F.looseComponents.every((c) => c.speck === (c.volume <= FRAG_MIN)));
    const triCount = F.looseComponents.reduce((s, c) => s + c.triangles, 0);
    assert.ok(F.looseTriangles instanceof Float64Array);
    assert.equal(F.looseTriangles.length, triCount * 9);
    const vols = chunkVolumes(F.looseTriangles, F.looseComponents);
    vols.forEach((v, i) => assert.ok(near(v, F.looseComponents[i].volume, 1e-5 * Math.max(1, v)), 'loose chunk ' + i + ' volume ' + v + ' vs ' + F.looseComponents[i].volume));
  }
  unsub();
});

test('fragments: preset 1 reports fragments and specks in components/looseComponents', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(1);
  const out = app.ensureFragments();
  const A = out.A;
  assert.equal(A.pieces, 5);
  assert.equal(A.frags, 3);
  assert.equal(A.specks, 1);
  assert.equal(A.components.length, 5);
  assert.equal(A.looseComponents.length, 4);
  assert.ok(near(A.components[1].volume, 105.22434174754409, 1e-5));
  assert.ok(near(A.components[3].volume, 11.332456449374469, 1e-5));
  assert.equal(A.components[4].speck, true);
  assert.ok(near(A.components[4].volume, 0.06354658629441395, 1e-9));
  assert.equal(A.components[4].triangles, 62);
  assert.equal(A.looseComponents.filter((c) => c.speck).length, 1);
  assert.ok(near(A.speckMax, 0.06354658629441395, 1e-9));
  assert.equal(A.looseTriangles.length, (2518 + 570 + 380 + 62) * 9);
  const vols = chunkVolumes(A.looseTriangles, A.looseComponents);
  vols.forEach((v, i) => assert.ok(near(v, A.looseComponents[i].volume, 1e-5 * Math.max(1, v))));
  assert.ok(vols[3] < FRAG_MIN);
});

test('fragments: ensureFragments caches by dependency key, notifies, and fragments() stays lazy', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  const first = app.ensureFragments();
  const second = app.ensureFragments();
  assert.equal(second.A, first.A);
  assert.equal(second.B, first.B);

  // view-only changes conservatively keep the fragment cache (same objects)
  app.store.update(['view'], (s) => { s.view.showBed = false; s.view.highlightFragments = true; });
  const third = app.ensureFragments();
  assert.equal(third.A, first.A);
  assert.equal(third.B, first.B);

  // split changes invalidate both and lazy fragments() computes only the requested side
  app.store.update(['split'], (s) => { s.project.split.offset = 3; });
  assert.deepEqual(app.derived.fragments, { A: null, B: null });
  const onlyA = app.fragments('A');
  assert.equal(app.derived.fragments.A, onlyA);
  assert.equal(app.derived.fragments.B, null);
  const both = app.ensureFragments();
  assert.equal(both.A, onlyA);
  assert.ok(both.B);
  assert.equal(app.derived.fragments.B, both.B);
  assert.ok(!near(both.A.total, first.A.total, 1e-3));

  // notifications carry changed=['fragments']
  const seen = [];
  const unsub = app.subscribe((state, changed, derived) => seen.push({ changed: changed.slice(), a: derived.fragments.A, b: derived.fragments.B }));
  app.ensureFragments();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].changed, ['fragments']);
  assert.equal(seen[0].a, onlyA);
  unsub();

  // without a loaded model ensureFragments returns nulls without throwing
  const empty = createApp();
  assert.deepEqual(empty.ensureFragments(), { A: null, B: null });
  assert.deepEqual(empty.derived.fragments, { A: null, B: null });
});

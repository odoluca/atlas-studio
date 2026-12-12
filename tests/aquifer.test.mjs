import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDoc, serialize, deserialize } from '../src/state.js';
import { AquiferStroke } from '../src/aquifer.js';
import { reservoirArea, insideReservoir, reservoirRings, labelPoint, wellInfo } from '../src/reservoirs.js';
import { reservoirArrays, bridgeHoles, triangulate } from '../src/scene3d.js';
import { toGeoJSON, toOSM } from '../src/exporters.js';
import { polygonArea } from '../src/geom.js';

const rect = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const stroke = (doc, pts, r, opts) => { const s = new AquiferStroke(doc, opts); for (const [x, y] of pts) s.to(x, y, r); return s; };
const share = (a, b, tol) => assert.ok(Math.abs(a / b - 1) < tol, `${a} is not within ${tol * 100}% of ${b}`);
const triArea = (pts) => triangulate(pts).reduce((s, t) => s + Math.abs(polygonArea(t.map((i) => pts[i]))), 0);
const ringPath = (cx, cy, R, n = 24) => Array.from({ length: n + 1 }, (_, i) => [cx + Math.cos(i / n * 2 * Math.PI) * R, cy + Math.sin(i / n * 2 * Math.PI) * R]);

test('painting makes an aquifer as wide as the brush', () => {
  const doc = newDoc();
  const s = stroke(doc, [[0, 0]], 100, { props: { name: 'Chalk', depth: 20 } });
  assert.equal(doc.reservoirs.length, 1); assert.equal(s.changed, true);
  share(reservoirArea(doc.reservoirs[0]), Math.PI * 1e4, 0.01);
  stroke(doc, [[0, 0], [700, 0], [1500, 0]], 100);
  const a = doc.reservoirs[0];
  assert.equal(doc.reservoirs.length, 1, 'a touching stroke extends it');
  assert.equal(a.name, 'Chalk'); assert.equal(a.depth, 20); assert.equal(a.id, s.parts[0].id);
  share(reservoirArea(a), Math.PI * 1e4 + 1500 * 200, 0.01);
  assert.ok(polygonArea(a.pts) > 0); assert.ok(a.pts.length < 200, `${a.pts.length} points`);
  const again = stroke(doc, [[300, 0], [400, 0]], 50);
  assert.equal(again.changed, false, 'painting inside it changes nothing');
  stroke(doc, [[0, 900]], 100);
  assert.equal(doc.reservoirs.length, 2, 'a stroke elsewhere starts a new one');
});

test('many strokes do not wear the outline away', () => {
  const doc = newDoc();
  stroke(doc, [[0, 0], [400, 100]], 150);
  const before = reservoirArea(doc.reservoirs[0]);
  for (let i = 0; i < 40; i++) stroke(doc, [[0, 0], [5, 5]], 30 + i);
  share(reservoirArea(doc.reservoirs[0]), before, 0.01);
});

test('a stroke linking two aquifers makes them one, and erasing parts them again', () => {
  const doc = newDoc();
  const well = { id: 'w', x: 1000, y: 0, name: '', category: 'well' };
  doc.places.push(well);
  stroke(doc, [[0, 0]], 150, { props: { name: 'West', depth: 12 } });
  stroke(doc, [[1000, 0]], 100, { props: { name: 'East', depth: 30 } });
  const west = doc.reservoirs[0].id;
  stroke(doc, [[0, 0], [1000, 0]], 40);
  assert.deepEqual(doc.reservoirs.map((r) => [r.id, r.name, r.depth]), [[west, 'West', 12]]);
  assert.equal(wellInfo(doc, well).waterDepth, 12);
  stroke(doc, [[500, -300], [500, 300]], 60, { erase: true });
  assert.equal(doc.reservoirs.length, 2);
  assert.equal(doc.reservoirs[0].id, west, 'the larger piece stays the same aquifer');
  assert.notEqual(doc.reservoirs[1].id, west); assert.equal(doc.reservoirs[1].name, 'West');
  assert.ok(!doc.reservoirs.some((r) => insideReservoir(r, 500, 0)));
  // erasing all of one removes it; built tanks are never touched
  doc.reservoirs.push({ id: 't', type: 'drinking', name: '', pts: rect(990, -10, 1010, 10), depth: 0, height: 0 });
  stroke(doc, [[800, 0], [1000, 0]], 250, { erase: true });
  assert.deepEqual(doc.reservoirs.map((r) => r.id).sort(), [west, 't'].sort());
});

test('erasing inside leaves a hole that wells, saving, exports and 3D respect', () => {
  const doc = newDoc();
  doc.reservoirs.push({ id: 'a', type: 'aquifer', name: 'Drawn', pts: rect(-400, -400, 400, 400), depth: 10, height: 10 }); // from an outline
  const full = reservoirArea(doc.reservoirs[0]);
  stroke(doc, [[0, 0]], 100, { erase: true });
  stroke(doc, [[250, 0]], 50, { erase: true });
  const a = doc.reservoirs[0];
  assert.equal(a.id, 'a'); assert.equal(a.holes.length, 2);
  share(reservoirArea(a), full - Math.PI * (1e4 + 2500), 0.01);
  assert.equal(insideReservoir(a, 0, 0), false); assert.equal(insideReservoir(a, 0, 200), true);
  assert.equal(wellInfo(doc, { x: 0, y: 0 }).aquifer, null);
  const p = labelPoint(...[reservoirRings(a)[0], a.holes]);
  assert.ok(insideReservoir(a, p.x, p.y), 'the label is not in a hole');
  const back = deserialize(JSON.parse(JSON.stringify(serialize(doc)))).reservoirs[0];
  share(reservoirArea(back), reservoirArea(a), 1e-4); assert.equal(back.painted, true);
  const f = JSON.parse(toGeoJSON(doc, [])).features.find((q) => q.properties.kind === 'aquifer');
  assert.equal(f.geometry.coordinates.length, 3);
  assert.match(toOSM(doc, []), /role="inner"[\s\S]*<tag k="geological" v="aquifer"\/>/);
  const flat = bridgeHoles(a.pts, a.holes);
  share(triArea(flat), reservoirArea(a), 1e-6);
  const arr = reservoirArrays([a], doc.terrain, (h) => h, { x: 0, y: 0 }, () => [0, 0, 1]);
  assert.ok(arr.positions.every(Number.isFinite));
  // painting over the hole fills it
  stroke(doc, [[0, 0]], 130);
  assert.equal(doc.reservoirs[0].holes.length, 1);
});

test('a closed loop keeps its middle, and wandering strokes still triangulate', () => {
  const doc = newDoc();
  stroke(doc, ringPath(0, 0, 600), 90);
  assert.equal(doc.reservoirs.length, 1); assert.equal(doc.reservoirs[0].holes.length, 1);
  share(reservoirArea(doc.reservoirs[0]), Math.PI * (690 ** 2 - 510 ** 2), 0.02);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 25; k++) {
    const path = Array.from({ length: 6 }, () => [rnd() * 3000 - 1500, rnd() * 3000 - 1500]);
    stroke(doc, path, 30 + rnd() * 150, { erase: k % 3 === 2 });
    for (const r of doc.reservoirs) share(triArea(bridgeHoles(r.pts, r.holes || [])), reservoirArea(r), 1e-4);
  }
});

test('a long stroke with a small brush stays quick', () => {
  const doc = newDoc(), t = performance.now();
  const s = new AquiferStroke(doc);
  for (let i = 0; i <= 300; i++) s.to(i * 30, Math.sin(i / 20) * 2000, 60);
  const ms = (performance.now() - t) / 300;
  assert.equal(doc.reservoirs.length, 1);
  assert.ok(ms < 60, `${ms.toFixed(1)} ms a move`);
});

test('command line: paint-aquifer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-')), file = join(dir, 'm.atlas');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/atlas.mjs', file, ...args], { encoding: 'utf8' }));
  try {
    run('new', '{"name":"A"}');
    const one = run('paint-aquifer', '{"pts":[[0,0],[500,100]],"r":120,"name":"Chalk","depth":8}').aquifers;
    assert.equal(one.length, 1); assert.equal(one[0].name, 'Chalk');
    assert.equal(run('add-well', '{"x":250,"y":50}').reachesWater, true);
    assert.equal(run('paint-aquifer', '{"pts":[[250,-400],[250,400]],"r":60,"erase":true}').aquifers.length, 2);
    assert.throws(() => run('edit-reservoir', '{"name":"Chalk","set":{"type":"cistern"}}'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

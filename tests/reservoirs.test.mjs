import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDoc, serialize, deserialize } from '../src/state.js';
import { reservoirArea, reservoirCapacity, reservoirShape, formatVolume, circlePoints, snapToWater, snapToWaterFirst, wellNodes, connectedNodes, reattach, stormOutlets, hasWaterSource, wellInfo, labelPoint, lowestGround } from '../src/reservoirs.js';
import { orientFlow, layUnderStreets } from '../src/underground.js';
import { reservoirArrays, reservoirLevels, shafts, shaftArrays } from '../src/scene3d.js';
import { toGeoJSON, toOSM } from '../src/exporters.js';
import { pointInPolygon } from '../src/geom.js';

const rect = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const tank = (type, pts, more = {}) => ({ id: type, type, name: '', pts, depth: 0, height: 0, ...more });
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);

test('capacity comes from the outline and height', () => {
  const r = tank('drinking', rect(0, 0, 40, 25));
  assert.equal(reservoirArea(r), 1000);
  assert.equal(reservoirCapacity(r), 5000);           // default 5 m high
  assert.equal(reservoirCapacity({ ...r, height: 8 }), 8000);
  const a = tank('aquifer', rect(0, 0, 1000, 1000), { height: 20 });
  assert.ok(reservoirArea(a) < 1e6 && reservoirShape(a).length > 4, 'aquifers have a rounded outline');
  near(reservoirCapacity(a), reservoirArea(a) * 20 * 0.2, 1);
  assert.equal(formatVolume(5000), '5,000 m³');
  assert.equal(formatVolume(12345678), '12 million m³');
  // the label of an L-shape sits inside it
  const L = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 100 }, { x: 0, y: 100 }];
  const p = labelPoint(L);
  assert.ok(pointInPolygon(p.x, p.y, L));
});

test('pipes snap to and join reservoirs of their own network', () => {
  const doc = newDoc();
  doc.reservoirs.push(tank('drinking', rect(0, 0, 40, 25)), tank('stormtank', rect(200, 0, 240, 25)));
  const s = snapToWater(doc, 'water', -6, 12, 10);
  assert.deepEqual([s.x, s.y, s.id], [0, 12, 'drinking']);
  assert.equal(snapToWater(doc, 'sewer', -6, 12, 10), null, 'sewers do not join drinking water');
  assert.equal(snapToWater(doc, 'water', 195, 12, 10), null, 'water mains do not join storm tanks');
  const g = doc.underground;
  g.addRoad([{ x: -100, y: 12 }, { x: 0, y: 12 }], { type: 'water' });
  g.addRoad([{ x: -100, y: 5 }, { x: 20, y: 5 }], { type: 'sewer' });
  assert.equal(connectedNodes(g, doc.reservoirs[0]).length, 1);
  // moving a wall pulls the joined end along
  const ids = connectedNodes(g, doc.reservoirs[0]).map((n) => n.id);
  doc.reservoirs[0].pts = rect(20, 0, 40, 25);
  reattach(g, ids, doc.reservoirs[0]);
  near(g.nodes.get(ids[0]).x, 20);
});

test('a pipe reaches a well even with laid mains close by', () => {
  const doc = newDoc(), g = doc.underground;
  doc.places.push({ id: 'w', x: 0, y: 8, name: '', category: 'well' });
  doc.reservoirs.push(tank('drinking', rect(200, 0, 240, 25)));
  g.addRoad([{ x: -100, y: 0 }, { x: 300, y: -5 }], { type: 'water' });
  const near = (x, y) => g.nearest(x, y, 20, null, 'water');
  const a = snapToWaterFirst(doc, 'water', 1, 7, 20, near(1, 7)), b = snapToWaterFirst(doc, 'water', 199, 12, 20, near(199, 12));
  assert.equal(a.id, 'w'); assert.equal(b.id, 'drinking');
  assert.equal(snapToWaterFirst(doc, 'water', 0, 1, 20, near(0, 1)), null, 'the main wins when it is closer');
  g.addRoad([{ x: a.x, y: a.y }, { x: 100, y: 60 }, { x: b.x, y: b.y }], { type: 'water' }, { snap: 20, pinStart: true, pinEnd: true });
  assert.equal(wellNodes(g, doc.places[0]).length, 1);
  assert.equal(connectedNodes(g, doc.reservoirs[0]).length, 1);
});

test('laid street pipes only pass over a reservoir, and no pipe joins an aquifer', () => {
  const doc = newDoc();
  const aquifer = tank('aquifer', rect(-500, -500, 500, 500));
  doc.reservoirs.push(tank('drinking', rect(-250, -50, 250, 50)), aquifer);
  doc.roads.addRoad([{ x: -200, y: 0 }, { x: 200, y: 0 }], { type: 'street' });
  layUnderStreets(doc.roads, doc.underground, ['water']);
  assert.equal(connectedNodes(doc.underground, doc.reservoirs[0]).length, 0);
  doc.underground.addRoad([{ x: 0, y: 300 }, { x: 100, y: 300 }], { type: 'water' });
  assert.equal(connectedNodes(doc.underground, aquifer).length, 0);
});

test('storm drains flow to a joined storm tank', () => {
  const doc = newDoc();
  doc.reservoirs.push(tank('stormtank', rect(100, -10, 140, 10)));
  const g = doc.underground;
  g.addRoad([{ x: 100, y: 0 }, { x: 0, y: 0 }], { type: 'storm' }); // drawn away from the tank
  const outs = stormOutlets(doc);
  assert.deepEqual(outs.map((id) => g.nodes.get(id).x), [100]);
  orientFlow(g, doc.terrain, 'storm', outs);
  const e = [...g.edges.values()][0];
  assert.equal(g.nodes.get(e.b).x, 100);
});

test('wells reach the water table of the aquifer below them', () => {
  const doc = newDoc();
  const well = { id: 'w', x: 0, y: 0, name: '', category: 'well' };
  doc.places.push(well);
  assert.equal(wellInfo(doc, well).reaches, false, 'no aquifer: dry');
  assert.equal(hasWaterSource(doc), true);
  doc.reservoirs.push(tank('aquifer', rect(-300, -300, 300, 300), { depth: 20, height: 10 }));
  let w = wellInfo(doc, well);
  assert.equal(w.waterDepth, 20); assert.equal(w.depth, 26); assert.ok(w.reaches);
  well.depth = 12;
  assert.equal(wellInfo(doc, well).reaches, false, 'stops above the water table');
  // on a hill the well has further to go; the water table stays level
  well.depth = 0;
  doc.terrain.applyHeight(0, 0, 60, 1, 15, 'raise');
  w = wellInfo(doc, well);
  assert.ok(w.waterDepth > 30 && w.reaches);
  // a water pipe snaps to the well
  assert.equal(snapToWater(doc, 'water', 5, 5, 12).id, 'w');
});

test('reservoirs and wells save, load, export and build in 3D', () => {
  const doc = newDoc();
  doc.terrain.applyHeight(0, 0, 80, 1, 10, 'raise');
  doc.reservoirs.push(
    tank('drinking', rect(0, 0, 40, 25), { name: 'Hilltop', depth: 3 }),
    tank('cistern', circlePoints(100, 0, 10), { shape: 'circle', cx: 100, cy: 0, r: 10 }),
    tank('aquifer', rect(-300, -300, 300, 300)));
  doc.places.push({ id: 'w', x: -100, y: 0, name: 'Old Well', category: 'well' });
  doc.underground.addRoad([{ x: -60, y: 12 }, { x: 0, y: 12 }], { type: 'water' });
  const back = deserialize(JSON.parse(JSON.stringify(serialize(doc))));
  assert.equal(back.reservoirs.length, 3);
  assert.equal(back.reservoirs[0].name, 'Hilltop'); assert.equal(back.reservoirs[0].depth, 3);
  assert.equal(back.reservoirs[1].r, 10);
  assert.equal('reservoirs' in serialize(newDoc()), false);
  const broken = deserialize({ ...serialize(doc), reservoirs: [{ type: 'nope', pts: [[0, 0], [1, 0], [1, 1]] }, { type: 'cistern', pts: [[0, 0]] }, null] });
  assert.equal(broken.reservoirs.length, 0, 'damaged reservoirs are left out');

  const gj = JSON.parse(toGeoJSON(back, []));
  const f = gj.features.find((q) => q.properties.kind === 'drinking');
  assert.equal(f.geometry.type, 'Polygon'); assert.equal(f.properties.man_made, 'reservoir_covered'); assert.equal(f.properties.volume, 5000);
  assert.equal(gj.features.find((q) => q.properties.kind === 'well').properties.man_made, 'water_well');
  assert.match(toOSM(back, []), /<tag k="man_made" v="reservoir_covered"\/>/);

  const hy = (h) => h * 2, o = { x: 0, y: 0 };
  for (const r of back.reservoirs) {
    const lv = reservoirLevels(r, back.terrain, hy);
    assert.ok(lv.top < hy(lowestGround(back.terrain, r)) && lv.floor < lv.top, 'covered by ground everywhere');
    const a = reservoirArrays([r], back.terrain, hy, o, () => [0, 0, 1]);
    assert.equal(a.positions.length, a.colors.length); assert.equal(a.positions.length % 9, 0);
    let lo = Infinity, hi = -Infinity;
    for (let i = 1; i < a.positions.length; i += 3) { lo = Math.min(lo, a.positions[i]); hi = Math.max(hi, a.positions[i]); }
    near(lo, lv.floor); near(hi, lv.top);
  }
  const list = shafts(back, back.terrain, hy), well = list.find((s) => s.well), aq = reservoirLevels(back.reservoirs[2], back.terrain, hy);
  assert.equal(list.length, 2, 'one drop shaft for the joined pipe, one well');
  assert.ok(well.floor < aq.top && well.floor >= aq.floor, 'the well ends inside the aquifer');
  assert.ok(shaftArrays(list, o, () => [0, 0, 1]).indices.length > 0);
});

test('command line: reservoirs, wells and joined pipes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-')), file = join(dir, 'm.atlas');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/atlas.mjs', file, ...args], { encoding: 'utf8' }));
  try {
    run('new', '{"name":"R"}');
    const b = run('batch', JSON.stringify([
      { cmd: 'add-reservoir', type: 'drinking', name: 'Hilltop', x: 0, y: 0, w: 40, d: 20 },
      { cmd: 'add-reservoir', type: 'aquifer', name: 'Chalk', x: 0, y: 0, r: 300 },
      { cmd: 'add-well', name: 'Well 1', x: 100, y: 0 },
      { cmd: 'add-pipe', type: 'water', pts: [[95, 0], [25, 0]] },
      { cmd: 'check' },
    ]));
    assert.equal(b.results[0].capacity, 4000);
    assert.equal(b.results[2].reachesWater, true);
    assert.deepEqual(b.results[4].issues, []);
    const info = run('info');
    assert.equal(info.reservoirs.find((r) => r.name === 'Hilltop').pipesJoined, 1);
    assert.equal(info.wells[0].pipesJoined, 1);
    run('edit-place', '{"name":"Well 1","set":{"depth":5}}');
    assert.match(run('check').issues[0], /water table/);
    assert.equal(run('edit-reservoir', '{"name":"Chalk","set":{"r":200}}').changed[0].bounds.maxX, 200);
    run('remove-reservoir', '{"name":"Hilltop"}');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).reservoirs.length, 1);
    assert.throws(() => run('add-reservoir', '{"type":"lake","x":0,"y":0}'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

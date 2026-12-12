import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDoc, serialize, deserialize } from '../src/state.js';
import { mineReport, levelOf, slopeOf, mineIssues, shaftNodes, makeSloped, makeLevel, setLevelDepth } from '../src/mines.js';
import { BrushStroke } from '../src/brush.js';
import { insideReservoir, snapToWater, oreTonnes, reservoirArea } from '../src/reservoirs.js';
import { fittings, uphillPipes } from '../src/underground.js';
import { pipeArrays, tunnelFloors, shafts, reservoirLevels } from '../src/scene3d.js';
import { toGeoJSON, toOSM } from '../src/exporters.js';

const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
const shaft = (id, x, y, more = {}) => ({ id, x, y, name: id, category: 'mineshaft', ...more });
const tunnel = (doc, pts, depth) => doc.underground.addRoad(pts.map(([x, y]) => ({ x, y })), { type: 'mine', depth }, { snap: 12 });
const paint = (doc, pts, r, props) => { const s = new BrushStroke(doc, { props }); for (const [x, y] of pts) s.to(x, y, r); return s.parts[0]; };

test('tunnels of one depth join, tunnels of different depths cross without meeting', () => {
  const doc = newDoc(), g = doc.underground;
  tunnel(doc, [[-100, 0], [100, 0]], 60);
  tunnel(doc, [[0, -100], [0, 100]], 120);
  g.addRoad([{ x: -100, y: -100 }, { x: 100, y: 100 }], { type: 'water' });
  assert.equal(g.edges.size, 3, 'no junctions between levels or with pipes');
  tunnel(doc, [[50, -100], [50, 100]], 60);
  const rep = mineReport(doc);
  assert.deepEqual(rep.levels.map((l) => [l.depth, l.edges.length]).sort((a, b) => a[0] - b[0]), [[60, 4], [120, 1]]);
  assert.equal(fittings(g).manholes.length, 0); assert.equal(uphillPipes(g, doc.terrain).size, 0);
});

test('networks crossing at one point keep apart', () => {
  const doc = newDoc(), g = doc.underground;
  for (const type of ['sewer', 'water']) { g.addRoad([{ x: -50, y: 0 }, { x: 50, y: 0 }], { type }); g.addRoad([{ x: 0, y: -50 }, { x: 0, y: 50 }], { type }); }
  for (const n of g.nodes.values()) assert.equal(new Set(g.edgesAt(n.id).map((e) => g.layerOf(e))).size, 1);
  assert.equal(g.edges.size, 8);
});

test('one shaft serves several levels and goes down to the deepest', () => {
  const doc = newDoc();
  const p = shaft('A', 0, 0); doc.places.push(p);
  assert.equal(mineReport(doc).shafts.get(p).depth, 60, 'default without tunnels');
  const s = snapToWater(doc, doc.underground.layerOfType('mine', 90), 5, 5, 10);
  assert.deepEqual([s.x, s.y], [0, 0]); assert.equal(snapToWater(doc, 'water', 5, 5, 10), null);
  tunnel(doc, [[0, 0], [300, 0]], 60); tunnel(doc, [[0, 0], [0, 300]], 150); tunnel(doc, [[800, 0], [900, 0]], 60);
  let rep = mineReport(doc);
  assert.deepEqual(rep.shafts.get(p).levels.map((q) => q.depth), [60, 150]);
  assert.equal(rep.shafts.get(p).depth, 155); assert.equal(shaftNodes(doc.underground, p).length, 2);
  assert.equal(mineIssues(rep).length, 1, 'the far tunnel has no shaft');
  p.depth = 100; rep = mineReport(doc);
  assert.deepEqual(rep.shafts.get(p).levels.map((q) => q.reached), [true, false]);
  assert.match(mineIssues(rep)[0], /100 m deep but a tunnel joins it 150 m down/);
});

test('levels are flat under hills and always covered', () => {
  const doc = newDoc(), T = doc.terrain, p = shaft('A', 0, 0);
  T.applyHeight(400, 0, 250, 0.3, 80, 'raise'); T.applyHeight(-400, 0, 250, 0.3, 40, 'lower');
  doc.places.push(p);
  tunnel(doc, [[0, 0], [400, 0]], 50);
  const e = [...doc.underground.edges.values()][0];
  near(levelOf(mineReport(doc), e.id).z, T.heightAt(0, 0) - 50);
  const floors = tunnelFloors(mineReport(doc), (h) => h * 2);
  const a = pipeArrays(doc.underground, T, (h) => h * 2, { x: 0, y: 0 }, () => [1, 1, 1], floors);
  let lo = Infinity, hi = -Infinity; for (let i = 1; i < a.positions.length; i += 3) { lo = Math.min(lo, a.positions[i]); hi = Math.max(hi, a.positions[i]); }
  near(lo, floors.get(e.id)(0), 0.2); near(hi - lo, 4, 0.2);
  tunnel(doc, [[0, 0], [-400, 0]], 20);
  const low = mineReport(doc).levels.find((l) => l.depth === 20);
  assert.ok(low.z <= T.heightAt(-400, 0) - 5, 'a shallow level drops to stay under the valley');
});

test('ore is reached only at its depth, and water tables call for pumps', () => {
  const doc = newDoc(), p = shaft('A', 0, 0);
  doc.places.push(p);
  const seam = paint(doc, [[300, 0], [600, 0]], 100, { type: 'ore', ore: 'coal', name: 'Seam', depth: 70, height: 10 });
  const gold = paint(doc, [[300, 0]], 80, { type: 'ore', ore: 'gold', depth: 200 });
  assert.equal(doc.reservoirs.length, 2, 'different ores stay apart');
  near(oreTonnes(seam), reservoirArea(seam) * 14, 1);
  tunnel(doc, [[0, 0], [600, 0]], 75); tunnel(doc, [[0, 0], [0, 300]], 40);
  let rep = mineReport(doc);
  const lv = rep.levels.find((l) => l.depth === 75);
  near(lv.ore.get(seam), 400, 6); assert.equal(lv.ore.has(gold), false); assert.equal(lv.wetLength, 0);
  paint(doc, [[0, 150]], 60, { type: 'aquifer', depth: 30, height: 20 });
  rep = mineReport(doc);
  near(rep.levels.find((l) => l.depth === 40).wetLength, 120, 6);
  assert.equal(rep.levels.find((l) => l.depth === 75).wetLength, 0);
  assert.equal(rep.shafts.get(p).water, null);
  p.y = 150;
  near(mineReport(doc).shafts.get(p).water, 30);
  // the eraser takes only the kinds it is given
  const cut = new BrushStroke(doc, { erase: true, types: ['ore'] }); cut.to(300, 0, 120);
  assert.ok(!doc.reservoirs.some((r) => r.type === 'ore' && insideReservoir(r, 300, 0))); assert.ok(doc.reservoirs.some((r) => r.type === 'aquifer'));
});

const slope = (doc, pts, depths) => doc.underground.addRoad(pts.map(([x, y]) => ({ x, y })), { type: 'mine', slope: depths }, { snap: 12, pinStart: true, pinEnd: true })[0];

test('a slope from the surface opens a mine without a shaft', () => {
  const doc = newDoc(), g = doc.underground;
  tunnel(doc, [[400, 0], [800, 0]], 60);
  assert.equal(mineIssues(mineReport(doc)).length, 1);
  const e = slope(doc, [[0, 0], [400, 0]], [0, 60]);
  const rep = mineReport(doc), sl = slopeOf(rep, e.id);
  assert.deepEqual(sl.z, [0, -60]); assert.equal(sl.ends[0].surface, true); assert.equal(sl.ends[1].level, rep.levels[0]);
  assert.equal(rep.levels[0].access, true); assert.equal(sl.open, false); assert.deepEqual(mineIssues(rep), []);
  // changing the level takes the end of the slope along
  setLevelDepth(rep, rep.levels[0], 90);
  assert.deepEqual(e.slope, [0, 90]); assert.ok(slopeOf(mineReport(doc), e.id).ends[1].level);
  // through a valley it comes out of the ground
  doc.terrain.applyHeight(150, 0, 80, 0.5, 70, 'lower');
  assert.equal(slopeOf(mineReport(doc), e.id).open, true);
  assert.equal(g.edges.size, 2);
});

test('slopes link levels, cross tunnels without meeting and reach ore on the way', () => {
  const doc = newDoc(), g = doc.underground;
  doc.places.push(shaft('A', 0, 0));
  tunnel(doc, [[0, 0], [300, 0]], 60); tunnel(doc, [[600, 0], [900, 0]], 160); tunnel(doc, [[450, -100], [450, 100]], 110);
  const e = slope(doc, [[300, 0], [600, 0]], [60, 160]);
  assert.equal(g.edges.size, 4, 'no junction with the level it crosses');
  paint(doc, [[450, 0]], 50, { type: 'ore', ore: 'iron', depth: 90, height: 40 });
  const rep = mineReport(doc);
  near(slopeOf(rep, e.id).ore.get(doc.reservoirs[0]), 100, 6);
  assert.deepEqual(rep.levels.map((l) => [l.depth, l.access]).sort((a, b) => a[0] - b[0]), [[60, true], [110, false], [160, true]]);
  // snapping: a slope goes to any tunnel and takes its depth, a level tunnel only to slope ends of its depth
  assert.equal(snapToWater(doc, 'mine~', 452, 60, 10).depth, 110);
  const f = slope(doc, [[900, 0], [900, 300]], [160, 200]);
  assert.equal(snapToWater(doc, 'mine@200', 905, 300, 10).id, f.id); assert.equal(snapToWater(doc, 'mine@150', 905, 300, 10), null);
  // a 3D slope runs from one level to the other
  const floor = tunnelFloors(rep, (h) => h).get(e.id); near(floor(0), -60); near(floor(300), -160); near(floor(150), -110);
  const only = { edges: new Map([[e.id, e]]), nodes: g.nodes, edgePoints: g.edgePoints, width: g.width, types: g.types };
  const a = pipeArrays(only, doc.terrain, (h) => h, { x: 0, y: 0 }, () => [1, 1, 1], tunnelFloors(rep, (h) => h));
  near(a.positions[1], -58); near(a.positions[a.positions.length - 8 * 3 + 1], -158);
});

test('every point has its own depth', () => {
  const doc = newDoc(), g = doc.underground;
  const e = slope(doc, [[0, 0], [100, 0], [100.2, 0], [300, 0], [400, 0]], [0, 20, 20, 20, 80]);
  assert.deepEqual(e.slope, [0, 20, 20, 80], 'a doubled point goes with its depth');
  const sl = slopeOf(mineReport(doc), e.id), at = (x) => sl.pts.find((p) => Math.abs(p.x - x) < 3);
  near(sl.drop, 80); near(at(200).depth, 20, 0.5); assert.ok(sl.grade > 0.5 && sl.grade < 0.65);
  near(tunnelFloors(mineReport(doc), (h) => h).get(e.id)(200), -20, 0.5);
  // splitting at a point and cutting between points keep every depth
  g.splitAtPoint(e.id, 0);
  assert.deepEqual([...g.edges.values()].map((x) => [x.pts.length, x.slope]), [[0, [0, 20]], [1, [20, 20, 80]]]);
  g.eraseCircle(350, 0, 10);
  assert.ok([...g.edges.values()].every((x) => x.slope.length === x.pts.length + 2));
  // an older file with only the two ends falls evenly
  const j = serialize(doc); j.underground.edges = [{ ...j.underground.edges[0], pts: [[50, 0]], slope: [0, 20] }];
  assert.deepEqual([...deserialize(j).underground.edges.values()][0].slope, [0, 10, 20]);
});

test('cutting a slope keeps its gradient; tunnels turn into slopes and back', () => {
  const doc = newDoc(), g = doc.underground;
  let e = slope(doc, [[0, 0], [400, 0]], [0, 80]);
  g.splitEdge(e.id, 0, 100, 0);
  assert.deepEqual([...g.edges.values()].map((x) => x.slope), [[0, 20], [20, 80]]);
  assert.ok(mineReport(doc).slopes.every((s) => s.access), 'the halves still meet');
  g.eraseCircle(250, 0, 50);
  assert.deepEqual([...g.edges.values()].map((x) => x.slope).sort((a, b) => a[0] - b[0]), [[0, 20], [20, 40], [60, 80]]);
  const back = deserialize(JSON.parse(JSON.stringify(serialize(doc))));
  assert.equal(back.underground.edges.size, 3); assert.deepEqual([...back.underground.edges.values()][0].slope, [...g.edges.values()][0].slope);

  const d2 = newDoc(), h = d2.underground;
  d2.places.push(shaft('A', 0, 0));
  tunnel(d2, [[0, 0], [300, 0]], 60); tunnel(d2, [[150, 0], [150, 200]], 60);
  assert.equal(h.edges.size, 3);
  e = [...h.edges.values()].find((x) => h.edgePoints(x).some((p) => p.y > 100));
  makeSloped(h, e.id, [60, 90]);
  let rep = mineReport(d2);
  assert.equal(rep.levels.length, 1); assert.equal(slopeOf(rep, e.id).ends[h.nodes.get(e.a).y < 1 ? 0 : 1].level !== null, true); assert.deepEqual(mineIssues(rep), []);
  makeLevel(h, e.id);
  rep = mineReport(d2);
  assert.equal(rep.slopes.length, 0); assert.equal(rep.levels.length, 1, 'joined to its level again'); near(rep.levels[0].length, 500, 1);
});

test('mines save, load, export and line up in 3D', () => {
  const doc = newDoc(), p = shaft('A', 0, 0);
  doc.places.push(p);
  doc.terrain.applyHeight(0, 0, 300, 0.3, 50, 'raise');
  const ore = paint(doc, [[200, 0]], 100, { type: 'ore', ore: 'iron', depth: 60, height: 30 });
  tunnel(doc, [[0, 0], [300, 0]], 110);
  const back = deserialize(JSON.parse(JSON.stringify(serialize(doc))));
  assert.equal(back.reservoirs[0].ore, 'iron');
  const rep = mineReport(back), lv = rep.levels[0], hy = (h) => h * 3;
  assert.equal(lv.depth, 110); assert.equal(lv.shafts.length, 1);
  const box = reservoirLevels(back.reservoirs[0], back.terrain, hy), y = tunnelFloors(rep, hy).get(lv.edges[0].id)(0);
  assert.equal(y < box.top && y > box.floor, lv.ore.size === 1, '3D shows the tunnel in the ore exactly when it is');
  const sh = shafts(back, back.terrain, hy).find((s) => s.mine);
  assert.ok(sh.floor < y && sh.top > hy(back.terrain.heightAt(0, 0)));
  const kinds = JSON.parse(toGeoJSON(back, [])).features;
  assert.equal(kinds.find((f) => f.properties.kind === 'ore').properties.resource, 'iron');
  assert.equal(kinds.find((f) => f.properties.kind === 'mineshaft').properties.depth, 115);
  assert.match(toOSM(back, []), /v="mineshaft"/);
  assert.ok(ore.painted);
});

test('command line: shafts, tunnels and ore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-')), file = join(dir, 'm.atlas');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/atlas.mjs', file, ...args], { encoding: 'utf8' }));
  try {
    run('new', '{"name":"M"}');
    const d = run('paint-ore', '{"pts":[[200,0],[400,0]],"r":80,"ore":"copper","name":"Lode"}').deposits[0];
    assert.ok(d.tonnes > 1e6);
    run('add-mineshaft', '{"x":0,"y":0,"name":"No. 1"}');
    const lv = run('add-tunnel', '{"pts":[[5,0],[400,0]]}');
    assert.equal(lv.shafts.length, 1); assert.equal(lv.ore[0].ore, 'copper');
    assert.deepEqual(run('check').issues, []);
    run('add-tunnel', '{"pts":[[0,0],[0,200]],"depth":200}');
    const info = run('info');
    assert.deepEqual(info.mines.shafts[0].levels.map((l) => l.depth), [60, 200]); assert.equal(info.pipes.count, 0); assert.equal(info.reservoirs.length, 0);
    run('edit-place', '{"name":"No. 1","set":{"depth":80}}');
    assert.match(run('check').issues[0], /deepen it/);
    assert.equal(run('edit-reservoir', '{"name":"Lode","set":{"ore":"gold"}}').changed[0].ore, 'gold');
    const sl = run('add-tunnel', '{"pts":[[-600,0],[0,3]],"depth":0,"endDepth":60}');
    assert.deepEqual(sl.ends.map((q) => q.joins), ['surface', 'level']); assert.equal(sl.steepest, 0.1);
    const bent = run('add-tunnel', '{"pts":[[0,-900],[200,-900],[400,-900]],"depths":[0,10,90]}');
    assert.equal(bent.drop, 90); assert.ok(bent.steepest > 0.3);
    assert.throws(() => run('add-tunnel', '{"pts":[[0,0],[9,0]],"depths":[5]}'));
    assert.throws(() => run('add-pipe', '{"pts":[[0,0],[9,0]],"type":"mine"}'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

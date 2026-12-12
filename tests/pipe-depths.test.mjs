import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDoc, serialize, deserialize } from '../src/state.js';
import { pipeLine, uphillPipes, openPipes, reverseEdge, slopePipe, setDepthAt, orientFlow, endDepth, WATER_PIPES } from '../src/underground.js';
import { pipeArrays, reservoirLevels, shafts } from '../src/scene3d.js';
import { toGeoJSON } from '../src/exporters.js';

const near = (a, b, tol = 0.05) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
const draw = (doc, type, pts, slope, more = {}) => doc.underground.addRoad(pts.map(([x, y]) => ({ x, y })), { type, ...(slope ? { slope } : {}), ...more }, { snap: 10 });
const hill = (doc, h = 20) => doc.terrain.applyHeight(200, 0, 120, 0.2, h, 'raise');

test('a pipe with a depth at each point runs straight under a hill; one with one depth follows it', () => {
  for (const type of Object.keys(WATER_PIPES)) {
    const doc = newDoc(), T = doc.terrain; hill(doc);
    const [a] = draw(doc, type, [[0, 0], [400, 0]], [3, 5]), [b] = draw(doc, type, [[0, 100], [200, 100], [400, 100]]);
    const la = pipeLine(doc.underground, T, a), lb = pipeLine(doc.underground, T, b), mid = (l) => l.pts.find((p) => Math.abs(p.x - 200) < 3);
    near(mid(la).z, -4); assert.equal(la.open, false); assert.equal(la.climb, 0); assert.equal(la.bad.length, 0);
    near(mid(lb).z, mid(lb).ground - WATER_PIPES[type].depth);
  }
});

test('pumping and surfacing are judged on the pipe, not on the ground', () => {
  const doc = newDoc(), T = doc.terrain, g = doc.underground;
  T.applyHeight(400, 0, 120, 0.8, 6, 'raise'); // the ground rises 6 m to the end
  const [flat] = draw(doc, 'sewer', [[0, 0], [400, 0]]);
  assert.ok(uphillPipes(g, T).has(flat.id));
  slopePipe(g, flat, [3, 10]);
  assert.equal(uphillPipes(g, T).size, 0, 'dug deeper, it flows');
  slopePipe(g, flat, [3, 8]);
  near(uphillPipes(g, T).get(flat.id), 1);
  reverseEdge(flat);
  assert.deepEqual(flat.slope, [8, 3]); assert.equal(uphillPipes(g, T).size, 0);
  const [main] = draw(doc, 'water', [[0, 200], [400, 200]], [5, 1]);
  assert.equal(uphillPipes(g, T).has(main.id), false, 'water mains are under pressure');
  T.applyHeight(200, 200, 60, 0.5, 15, 'lower');
  assert.deepEqual(openPipes(g, T), [main.id]); assert.ok(pipeLine(g, T, main).bad.length > 0);
});

test('networks still join at any depth, and cutting a pipe keeps its line', () => {
  const doc = newDoc(), T = doc.terrain, g = doc.underground; hill(doc);
  draw(doc, 'sewer', [[0, 0], [400, 0]], [3, 7]);
  const before = pipeLine(g, T, [...g.edges.values()][0]).pts;
  const z = (x) => { for (const e of g.edges.values()) if (e.slope && e.slope[0] !== 2) { const p = pipeLine(g, T, e).pts.find((q) => Math.abs(q.x - x) < 2.6 && Math.abs(q.y) < 1); if (p) return p.z; } return NaN; };
  draw(doc, 'sewer', [[200, -150], [200, 150]], [2, 2.5]); // crosses on top of the hill
  assert.equal(g.edges.size, 4, 'a junction, unlike mine tunnels');
  for (const x of [50, 150, 250, 350]) near(z(x), before.find((p) => Math.abs(p.x - x) < 2.6).z, 0.1);
  assert.ok([...g.edges.values()].every((e) => e.slope.length === e.pts.length + 2));
  g.eraseCircle(100, 0, 20);
  near(z(50), before.find((p) => Math.abs(p.x - 50) < 2.6).z, 0.1); near(z(150), before.find((p) => Math.abs(p.x - 150) < 2.6).z, 0.1);
});

test('a pipe drawn on from another becomes one with it, unless there is a drop', () => {
  const doc = newDoc(), g = doc.underground;
  draw(doc, 'sewer', [[0, 0], [100, 0]], [2, 3]); draw(doc, 'sewer', [[100, 0], [200, 0]], [3, 5]);
  assert.deepEqual([...g.edges.values()].map((e) => e.slope), [[2, 3, 5]]);
  draw(doc, 'sewer', [[200, 0], [300, 0]], [6, 7]);
  assert.equal(g.edges.size, 2);
  const g2 = newDoc().underground, at = (x, y) => setDepthAt(g2, g2.nearest(x, y, 15, null, 'sewer'));
  g2.addRoad([{ x: 0, y: 0 }, { x: 100, y: 0 }], { type: 'sewer', slope: [2, 4] }); g2.addRoad([{ x: 0, y: 300 }, { x: 100, y: 300 }], { type: 'sewer' });
  assert.equal(at(0, 2), 2); near(at(50, 2), 3); assert.equal(at(50, 302), undefined, 'a default depth is not passed on');
});

test('flow follows the pipes, and files, exports and 3D carry the depths', () => {
  const doc = newDoc(), g = doc.underground, T = doc.terrain;
  T.applyHeight(300, 0, 100, 0.9, 5, 'raise');
  const [e] = draw(doc, 'storm', [[300, 0], [0, 0]], [12, 2]); // the deep end lies under the high ground
  orientFlow(g, T, 'storm', []);
  assert.equal(endDepth(e, 1), 12, 'it runs to its lower end');
  doc.reservoirs.push({ id: 't', type: 'stormtank', name: '', pts: [[300, -10], [340, -10], [340, 10], [300, 10]].map(([x, y]) => ({ x, y })), depth: 4, height: 8 });
  const back = deserialize(JSON.parse(JSON.stringify(serialize(doc)))), q = [...back.underground.edges.values()][0];
  assert.deepEqual(q.slope, [2, 12]); assert.equal(back.underground.ground, back.terrain); assert.equal(back.underground.clone().ground, back.terrain);
  assert.equal(JSON.parse(toGeoJSON(back, [])).features.find((f) => f.properties.kind === 'storm').properties.depth_end, 12);
  const hy = (h) => h * 2, a = pipeArrays(back.underground, back.terrain, hy, { x: 0, y: 0 }, () => [1, 1, 1]);
  let lo = Infinity, hi = -Infinity; for (let i = 1; i < a.positions.length; i += 3) { lo = Math.min(lo, a.positions[i]); hi = Math.max(hi, a.positions[i]); }
  near(hi, hy(-2), 0.1); near(lo, hy(5 - 12) - 1.4, 0.3);
  const lv = reservoirLevels(back.reservoirs[0], back.terrain, hy);
  assert.ok(lv.top > lv.floor); assert.ok(shafts(back, back.terrain, hy).every((s) => s.top > s.floor));
});

test('command line: add-pipe with depths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-')), file = join(dir, 'm.atlas');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/atlas.mjs', file, ...args], { encoding: 'utf8' }));
  try {
    run('new', '{"name":"P"}');
    run('terrain', '{"mode":"raise","x":200,"y":0,"r":120,"amount":15}');
    assert.deepEqual(run('add-pipe', '{"type":"sewer","pts":[[0,0],[200,0],[400,0]],"depths":[3,20,5]}').needPumping, []);
    assert.equal(run('add-pipe', '{"type":"sewer","pts":[[0,300],[400,300]],"depth":6,"endDepth":3}').needPumping.length, 1);
    run('terrain', '{"mode":"lower","x":200,"y":600,"r":80,"amount":15}');
    assert.equal(run('add-pipe', '{"type":"water","pts":[[0,600],[400,600]],"endDepth":2}').outOfGround.length, 1);
    assert.ok(run('check').issues.some((s) => /comes out of the ground/.test(s)));
    assert.throws(() => run('add-pipe', '{"pts":[[0,0],[9,0]],"depths":[5]}'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

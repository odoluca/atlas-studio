import test from 'node:test';
import assert from 'node:assert/strict';
import { newDoc } from '../src/state.js';
import { layAlong, layUnderStreets, laidUnder, removeAlong, pinPipes, followRoads } from '../src/underground.js';
import { serveNetworks } from '../src/reservoirs.js';
import { polylineLength } from '../src/geom.js';

const P = (pts) => pts.map(([x, y]) => ({ x, y }));
/** Draw a road the way the Road tool does, and lay networks under it. */
const road = (doc, pts, type = 'street', kinds = ['water', 'sewer', 'storm']) => {
  const made = [];
  doc.roads.addRoad(P(pts), { type }, { snap: 12, made });
  return layAlong(doc.underground, made.map((q) => ({ pts: q, type })), kinds);
};
const of = (doc, type) => [...doc.underground.edges.values()].filter((e) => e.type === type);
const length = (doc, type) => of(doc, type).reduce((s, e) => s + polylineLength(doc.underground.edgePoints(e)), 0);
const near = (a, b, tol = 1) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);

test('a new street gets each network under it, as laid pipes', () => {
  const doc = newDoc();
  const pipes = road(doc, [[0, 0], [300, 0]]);
  assert.equal(pipes.length, 3);
  for (const t of ['water', 'sewer', 'storm']) { assert.equal(of(doc, t).length, 1); near(length(doc, t), 300); assert.ok(of(doc, t)[0].auto); }
});

test('road types get only their networks; nothing is laid when no network is ticked', () => {
  const doc = newDoc();
  road(doc, [[0, 0], [300, 0]], 'highway');
  assert.deepEqual([...doc.underground.edges.values()].map((e) => e.type), ['storm']);
  road(doc, [[0, 100], [300, 100]], 'path');
  road(doc, [[0, 200], [300, 200]], 'rail');
  road(doc, [[0, 300], [300, 300]], 'street', []);
  assert.equal(doc.underground.edges.size, 1);
});

test('a street crossing a laid street joins its network at the crossing', () => {
  const doc = newDoc(), g = doc.underground;
  road(doc, [[0, 0], [300, 0]]);
  road(doc, [[150, -150], [150, 150]]);
  for (const t of ['water', 'sewer', 'storm']) {
    assert.equal(of(doc, t).length, 4, t); // both pipes split at the crossing
    const hub = [...g.nodes.values()].find((n) => Math.hypot(n.x - 150, n.y) < 0.5 && g.edgesAt(n.id).filter((e) => e.type === t).length === 4);
    assert.ok(hub, `${t} pipes meet at the crossing`);
  }
});

test('only the new stretch is laid: pipes already under a street are not doubled', () => {
  const doc = newDoc(), g = doc.underground;
  road(doc, [[0, 0], [300, 0]]);
  // continues the street in a straight line: the road pieces fuse, but only the new 200 m get pipes
  road(doc, [[300, 0], [500, 0]]);
  for (const t of ['water', 'sewer', 'storm']) near(length(doc, t), 500, 2);
  // a street drawn again over one that has its pipes adds nothing
  const again = road(doc, [[0, 0], [300, 0]]);
  assert.equal(again.length, 0);
  for (const t of ['water', 'sewer', 'storm']) near(length(doc, t), 500, 2);
  // the old street had no water main yet: drawing over it lays only that
  const doc2 = newDoc();
  road(doc2, [[0, 0], [300, 0]], 'street', ['sewer']);
  const more = road(doc2, [[0, 0], [300, 0]]);
  assert.deepEqual(more.map((e) => e.type).sort(), ['storm', 'water']);
  near(length(doc2, 'sewer'), 300, 2);
});

test('a street running on from laid pipes joins them end to end', () => {
  const doc = newDoc(), g = doc.underground;
  road(doc, [[0, 0], [300, 0]]);
  road(doc, [[300, 0], [300, 200]]);
  for (const t of ['water', 'sewer', 'storm']) {
    const corner = [...g.nodes.values()].find((n) => Math.hypot(n.x - 300, n.y) < 0.5 && g.edgesAt(n.id).filter((e) => e.type === t).length === 2);
    assert.ok(corner, `${t} pipes join at the corner`);
  }
});

test('the networks laid at once and laid street by street match', () => {
  const streets = [[[0, 0], [400, 0]], [[0, 120], [400, 120]], [[100, -50], [100, 200]], [[300, -50], [300, 200]]];
  const once = newDoc(), steps = newDoc();
  for (const s of streets) { once.roads.addRoad(P(s), { type: 'street' }, { snap: 12 }); road(steps, s); }
  layUnderStreets(once.roads, once.underground, ['water', 'sewer', 'storm']);
  for (const t of ['water', 'sewer', 'storm']) near(length(steps, t), length(once, t), 3);
});

test('laid sewers flow to a sewage works; drawn sewers keep their direction', () => {
  const doc = newDoc(), g = doc.underground, T = doc.terrain;
  T.applyHeight(0, 0, 300, 0.5, 15, 'raise'); // high ground at x = 0
  // drawn away from where the street will be, so the network would turn it round to drain into it
  const [drawn] = g.addRoad(P([[0, 0], [0, 250]]), { type: 'sewer' }, { snap: 10 });
  road(doc, [[0, 0], [600, 0]], 'street', ['sewer']);
  const added = serveNetworks(doc, ['sewer'], (e) => !e.auto);
  assert.deepEqual(added, ['Sewage works']);
  const works = doc.places.find((p) => p.category === 'sewage');
  assert.ok(works.x > 300, 'the works is at the low end');
  assert.equal(g.nodes.get(drawn.a).y, 0, 'the drawn sewer was not turned round');
  assert.equal(g.edgesAt(drawn.a).length, 2, 'it is joined to the laid sewer');
  for (const e of of(doc, 'sewer').filter((e) => e.auto)) assert.ok(g.nodes.get(e.b).x > g.nodes.get(e.a).x, 'laid sewers flow downhill');
});

test('on flat ground the water tower is not put on the sewage works', () => {
  const doc = newDoc();
  road(doc, [[0, 0], [400, 0]]);
  assert.deepEqual(serveNetworks(doc, ['water', 'sewer', 'storm']), ['Sewage works', 'Water tower']);
  const [works, tower] = ['sewage', 'watertower'].map((c) => doc.places.find((p) => p.category === c));
  assert.ok(Math.hypot(works.x - tower.x, works.y - tower.y) > 60);
  // and the other way round: water mains first, then sewers
  const doc2 = newDoc();
  road(doc2, [[0, 0], [400, 0]], 'street', ['water']); serveNetworks(doc2, ['water']);
  road(doc2, [[0, 0], [400, 0]], 'street', ['sewer']); serveNetworks(doc2, ['sewer']);
  const [w2, t2] = ['sewage', 'watertower'].map((c) => doc2.places.find((p) => p.category === c));
  assert.ok(Math.hypot(w2.x - t2.x, w2.y - t2.y) > 60);
});

const lineOf = (doc, e) => ({ pts: doc.roads.edgePoints(e), type: null });
const roadAt = (doc, x, y) => [...doc.roads.edges.values()].find((e) => { const q = doc.roads.edgePoints(e); return Math.min(...q.map((p) => Math.hypot(p.x - x, p.y - y))) < 1 || (Math.abs(q[0].y - y) < 1 && Math.abs(q[1].y - y) < 1 && Math.min(q[0].x, q[1].x) < x && Math.max(q[0].x, q[1].x) > x) || (Math.abs(q[0].x - x) < 1 && Math.abs(q[1].x - x) < 1 && Math.min(q[0].y, q[1].y) < y && Math.max(q[0].y, q[1].y) > y); });

test('existing roads: any type takes a network when asked, and laidUnder tells how much has one', () => {
  const doc = newDoc(), g = doc.underground;
  doc.roads.addRoad(P([[0, 0], [400, 0]]), { type: 'highway' }, { snap: 12 });
  const hw = [...doc.roads.edges.values()][0];
  assert.equal(laidUnder(g, 'water', [lineOf(doc, hw)]), 0);
  const made = layAlong(g, [lineOf(doc, hw)], ['water']);
  assert.equal(made.length, 1);
  near(laidUnder(g, 'water', [lineOf(doc, hw)]), 1, 0.02);
  assert.equal(laidUnder(g, 'sewer', [lineOf(doc, hw)]), 0);
  assert.equal(layAlong(g, [lineOf(doc, hw)], ['water']).length, 0, 'laying again adds nothing');
});

test('removing a network from under one street leaves the streets around it alone', () => {
  const doc = newDoc(), g = doc.underground;
  road(doc, [[0, 0], [600, 0]]);
  road(doc, [[300, -200], [300, 200]]);
  const before = length(doc, 'sewer');
  const east = roadAt(doc, 450, 0);
  assert.ok(removeAlong(g, [lineOf(doc, east)], ['sewer']) >= 1);
  near(length(doc, 'sewer'), before - 300, 3);
  near(laidUnder(g, 'sewer', [lineOf(doc, east)]), 0, 0.02);
  near(laidUnder(g, 'sewer', [lineOf(doc, roadAt(doc, 150, 0))]), 1, 0.02);
  near(laidUnder(g, 'water', [lineOf(doc, east)]), 1, 0.02, 'other networks stay');
  // the cross street's sewer still runs straight through: it was not cut where the removed one met it
  near(laidUnder(g, 'sewer', [lineOf(doc, roadAt(doc, 300, -100)), lineOf(doc, roadAt(doc, 300, 100))]), 1, 0.02);
});

test('a pipe running on past a road is cut at its end, laid or drawn', () => {
  const doc = newDoc(), g = doc.underground;
  g.addRoad(P([[0, 0], [600, 0]]), { type: 'water' }, { snap: 10 }); // drawn, one piece
  doc.roads.addRoad(P([[200, 0], [400, 0]]), { type: 'street' }, { snap: 12 });
  const st = [...doc.roads.edges.values()][0];
  removeAlong(g, [lineOf(doc, st)], ['water']);
  near(length(doc, 'water'), 400, 1);
  assert.equal(of(doc, 'water').length, 2);
  assert.equal(laidUnder(g, 'water', [lineOf(doc, st)]), 0);
});

test('cutting a pipe at one of its own points leaves no doubled point', () => {
  const doc = newDoc(), g = doc.underground;
  g.addRoad(P([[0, 0], [300, 0], [600, 0]]), { type: 'water' }, { snap: 10 });
  doc.roads.addRoad(P([[0, 0], [300, 0]]), { type: 'street' }, { snap: 12 });
  removeAlong(g, [lineOf(doc, [...doc.roads.edges.values()][0])], ['water']);
  const [left] = of(doc, 'water');
  assert.equal(of(doc, 'water').length, 1);
  const q = g.edgePoints(left);
  for (let i = 1; i < q.length; i++) assert.ok(Math.hypot(q[i].x - q[i - 1].x, q[i].y - q[i - 1].y) > 0.5, 'no doubled point');
  near(length(doc, 'water'), 300, 1);
});

/** Drag a road node the way the Select tool does: pin, move, follow. */
const dragNode = (doc, id, x, y) => {
  const r = doc.roads, n = r.nodes.get(id);
  const pins = pinPipes(r, doc.underground, r.edgesAt(id).map((e) => e.id), { x: n.x, y: n.y });
  for (let k = 1; k <= 5; k++) { r.moveNode(id, n.x + (x - n.x) / (6 - k), n.y + (y - n.y) / (6 - k)); followRoads(r, doc.underground, pins); }
  return pins;
};

test('dragging a junction carries the pipes under all its streets; other pipes stay', () => {
  const doc = newDoc(), g = doc.underground;
  road(doc, [[0, 0], [600, 0]]);
  road(doc, [[300, -200], [300, 200]]);
  const drawn = g.addRoad(P([[0, 300], [600, 300]]), { type: 'water' }, { snap: 3 })[0]; // not under any street
  const hub = [...doc.roads.nodes.values()].find((n) => Math.hypot(n.x - 300, n.y) < 0.5);
  dragNode(doc, hub.id, 340, 60);
  for (const t of ['water', 'sewer', 'storm']) {
    const lines = [...doc.roads.edges.values()].map((e) => ({ pts: doc.roads.edgePoints(e) }));
    near(laidUnder(g, t, lines), 1, 0.02);
    assert.ok([...g.nodes.values()].some((n) => Math.hypot(n.x - 340, n.y - 60) < 0.01 && g.edgesAt(n.id).filter((e) => e.type === t).length === 4), `${t} junction moved`);
  }
  assert.deepEqual(g.edgePoints(g.edges.get(drawn.id)).map((p) => [p.x, p.y]), [[0, 300], [600, 300]]);
});

test('a pipe beside the road keeps its place beside it; a pipe crossing it stays put', () => {
  const doc = newDoc(), g = doc.underground;
  doc.roads.addRoad(P([[0, 0], [200, 0], [400, 0]]), { type: 'street' }, { snap: 12 });
  const [beside] = g.addRoad(P([[0, 1], [200, 1], [400, 1]]), { type: 'sewer' }, { snap: 0.5 }); // 1 m to the side
  const [across] = g.addRoad(P([[100, -100], [100, -1], [100, 100]]), { type: 'water' }, { snap: 0.5 }); // its middle point is by the road
  const r = doc.roads, e = [...r.edges.values()][0];
  const pins = pinPipes(r, g, [e.id], { x: 200, y: 0 });
  e.pts[0].y = 100; followRoads(r, g, pins); // pull the middle of the road 100 m south
  const mid = g.edges.get(beside.id).pts[0];
  near(Math.hypot(mid.x - 200, mid.y - 100), 1, 0.01); // still 1 m from the road's moved point
  near(g.edges.get(beside.id).pts.length, 1, 0);
  const end = g.nodes.get(beside.b);
  near(Math.hypot(end.x - 400, end.y), 1, 0.001); // the far end stays 1 m from the road's end, which did not move
  near(g.edges.get(across.id).pts[0].y, -1, 0.001);
});

test('mine tunnels never move with roads', () => {
  const doc = newDoc(), g = doc.underground;
  doc.roads.addRoad(P([[0, 0], [400, 0]]), { type: 'street' }, { snap: 12 });
  g.addRoad(P([[0, 0], [400, 0]]), { type: 'mine' }, { snap: 0.5 });
  const n = [...doc.roads.nodes.values()].find((q) => q.x > 300);
  assert.equal(dragNode(doc, n.id, 400, 100).length, 0);
});

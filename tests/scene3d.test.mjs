import test from 'node:test';
import assert from 'node:assert/strict';
import { Terrain, MAT } from '../src/terrain.js';
import { RoadGraph } from '../src/roads.js';
import { terrainGrid, skirtArrays, triangulate, buildingArrays, treePoints, bridgeDecks, sunVector, LEVEL_H } from '../src/scene3d.js';

const hy = (h) => h;

/** Normal (unnormalised) of triangle k in a flat position array. */
function normal(P, k) {
  const a = [P[k * 9], P[k * 9 + 1], P[k * 9 + 2]], b = [P[k * 9 + 3], P[k * 9 + 4], P[k * 9 + 5]], c = [P[k * 9 + 6], P[k * 9 + 7], P[k * 9 + 8]];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}

test('3D terrain grid follows the heightfield and faces up', () => {
  const T = new Terrain();
  T.applyHeight(0, 0, 60, 0.5, 20, 'raise');
  const g = terrainGrid(T, { minX: -100, minY: -100, maxX: 100, maxY: 100 }, hy, 50);
  assert.equal(g.positions.length, g.nx * g.ny * 3);
  assert.ok(g.maxY > 15 && g.minY === 0);
  // centre vertex sits at the bump
  const mid = Math.floor(g.ny / 2) * g.nx + Math.floor(g.nx / 2);
  assert.ok(g.positions[mid * 3 + 1] > 15);
  // every triangle faces up (+y)
  const P = g.positions, I = g.indices;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = P[b] - P[a], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vz = P[c + 2] - P[a + 2];
    assert.ok(uz * vx - ux * vz > 0);
  }
  const sk = skirtArrays(g, -30);
  assert.equal(sk.length, (2 * (g.nx - 1) + 2 * (g.ny - 1)) * 18);
});

test('triangulate handles concave polygons', () => {
  const L = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 20 }, { x: 0, y: 20 }];
  for (const poly of [L, L.slice().reverse()]) {
    const tris = triangulate(poly);
    assert.equal(tris.length, poly.length - 2);
    let area = 0;
    for (const [a, b, c] of tris) area += Math.abs((poly[b].x - poly[a].x) * (poly[c].y - poly[a].y) - (poly[b].y - poly[a].y) * (poly[c].x - poly[a].x)) / 2;
    assert.ok(Math.abs(area - 300) < 1e-6);
  }
});

test('buildings extrude to their levels with outward walls and upward roofs', () => {
  const T = new Terrain();
  for (const pts of [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], [{ x: 0, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 0 }]]) {
    const { positions: P, colors } = buildingArrays([{ id: 'a', pts, h: 3 }], T, hy, { x: 5, y: 5 }, [1, 1, 1], [0.5, 0.5, 0.5]);
    assert.equal(P.length, colors.length);
    assert.equal(P.length / 9, 4 * 2 + 2); // 4 walls of two triangles + a two-triangle roof
    let maxY = -Infinity;
    for (let i = 1; i < P.length; i += 3) maxY = Math.max(maxY, P[i]);
    assert.ok(Math.abs(maxY - 3 * LEVEL_H) < 1e-6);
    for (let k = 0; k < P.length / 9; k++) {
      const n = normal(P, k);
      const cx = (P[k * 9] + P[k * 9 + 3] + P[k * 9 + 6]) / 3, cz = (P[k * 9 + 2] + P[k * 9 + 5] + P[k * 9 + 8]) / 3;
      if (Math.abs(n[1]) > 1e-9) assert.ok(n[1] > 0, 'roof faces up');
      else assert.ok(n[0] * cx + n[2] * cz > 0, 'wall faces away from the centre');
    }
  }
});

test('trees grow in forests but not on roads', () => {
  const T = new Terrain();
  T.applyMaterial(0, 0, 150, MAT.FOREST);
  const doc = { terrain: T, roads: new RoadGraph() };
  const b = { minX: -200, minY: -200, maxX: 200, maxY: 200 };
  const before = treePoints(doc, b);
  assert.ok(before.length > 200);
  assert.ok(before.every((t) => Math.hypot(t.x, t.y) < 160));
  doc.roads.addRoad([{ x: -200, y: 0 }, { x: 200, y: 0 }], { type: 'avenue' });
  const after = treePoints(doc, b);
  assert.ok(after.length < before.length);
  assert.ok(after.every((t) => Math.abs(t.y) > 7));
  assert.ok(treePoints(doc, b, 50).length <= 50);
});

test('a road across a sea inlet gets a bridge deck above the water', () => {
  const T = new Terrain();
  T.applyHeight(0, 0, 60, 1, 10, 'lower');
  const g = new RoadGraph();
  g.addRoad([{ x: -150, y: 0 }, { x: 150, y: 0 }], { type: 'street' });
  g.addRoad([{ x: -150, y: 200 }, { x: 150, y: 200 }], { type: 'street' });
  const decks = bridgeDecks({ terrain: T, roads: g }, { x: 0, y: 0 });
  assert.equal(decks.length, 1);
  const d = decks[0];
  assert.ok(d.y.every((y) => y > 0));
  const xs = d.left.map((p) => p.x);
  assert.ok(Math.min(...xs) < -55 && Math.max(...xs) > 55 && Math.max(...xs) < 80);
});

test('the sun rises in the east, stands south at noon and honours the north bearing', () => {
  const am = sunVector(6.5), noon = sunVector(12), pm = sunVector(17.5);
  assert.ok(am.x > 0.5 && pm.x < -0.5);                 // east is +x when north is up
  assert.ok(noon.z > 0.3 && Math.abs(noon.x) < 1e-9);  // south is +z
  assert.ok(noon.y > am.y && noon.y > pm.y);
  const turned = sunVector(12, 90);                     // north points to -x: south is +x
  assert.ok(turned.x > 0.3 && Math.abs(turned.z) < 1e-9);
  for (const s of [am, noon, pm, turned]) assert.ok(Math.abs(Math.hypot(s.x, s.y, s.z) - 1) < 1e-9);
});

import { roadRibbons, streetLabelAnchors, matchServiceBuildings, roofSignFrame, buildingTop } from '../src/scene3d.js';

test('roads become ribbons above the ground, facing up; tunnels and channels stay off', () => {
  const T = new Terrain();
  T.applyHeight(0, 0, 80, 0.5, 15, 'raise');
  const g = new RoadGraph();
  g.addRoad([{ x: -150, y: 0 }, { x: 150, y: 0 }], { type: 'avenue' });
  g.addRoad([{ x: 0, y: -150 }, { x: 0, y: 150 }], { type: 'street' });
  const colorOf = () => ({ fill: [1, 1, 1], casing: [0.5, 0.5, 0.5] });
  const { casing, fill } = roadRibbons(g, T, (h) => h, { x: 0, y: 0 }, colorOf);
  for (const part of [casing, fill]) {
    const P = part.positions, I = part.indices;
    assert.ok(I.length > 0);
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const ux = P[b] - P[a], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vz = P[c + 2] - P[a + 2];
      assert.ok(uz * vx - ux * vz >= -1e-6, 'faces up');
    }
    for (let i = 0; i < P.length; i += 3) assert.ok(P[i + 1] > T.heightAt(P[i], P[i + 2]) + 0.1, 'above the ground');
  }
  // the avenue fill sits above the street fill where they cross
  const fy = (x, z) => { let best = -Infinity; for (let i = 0; i < fill.positions.length; i += 3) if (Math.hypot(fill.positions[i] - x, fill.positions[i + 2] - z) < 2) best = Math.max(best, fill.positions[i + 1]); return best; };
  assert.ok(fy(0, 0) > T.heightAt(0, 0) + 0.45);
  const tg = new RoadGraph();
  tg.addRoad([{ x: 0, y: 0 }, { x: 100, y: 0 }], { type: 'street', tunnel: true });
  tg.addRoad([{ x: 0, y: 50 }, { x: 100, y: 50 }], { type: 'river' });
  assert.equal(roadRibbons(tg, T, (h) => h, { x: 0, y: 0 }, colorOf).fill.indices.length, 0);
});

test('street names repeat along long roads but not crowd one place', () => {
  const g = new RoadGraph();
  g.addRoad([{ x: 0, y: 0 }, { x: 1000, y: 0 }], { type: 'street', name: 'Long Road' });
  g.addRoad([{ x: 0, y: 100 }, { x: 60, y: 100 }], { type: 'street', name: 'Short Lane' });
  g.addRoad([{ x: 0, y: 200 }, { x: 10, y: 200 }], { type: 'street', name: 'Stub' });
  g.addRoad([{ x: 0, y: 300 }, { x: 500, y: 300 }], { type: 'street' });
  const a = streetLabelAnchors(g, 260);
  assert.equal(a.filter((x) => x.name === 'Long Road').length, 4);
  assert.equal(a.filter((x) => x.name === 'Short Lane').length, 1);
  assert.equal(a.filter((x) => x.name === 'Stub').length, 0);
  assert.equal(a.length, 5);
  const lr = a.find((x) => x.name === 'Long Road');
  assert.ok(Math.abs(lr.tx) === 1 && lr.ty === 0, 'carries the road direction');
});

test('hospitals, police and fire stations claim their building and rise above the others', () => {
  const box = (id, x, y, w = 20) => ({ id, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + w }, { x, y: y + w }], h: 2 });
  const buildings = [box('a', 0, 0), box('b', 100, 0), box('c', 200, 0)];
  const places = [
    { id: 'p1', x: 10, y: 10, category: 'hospital' },   // inside a
    { id: 'p2', x: 135, y: 10, category: 'police' },    // next to b (25 m from its centre)
    { id: 'p3', x: 400, y: 400, category: 'fire' },     // nothing near
    { id: 'p4', x: 210, y: 10, category: 'cafe' },      // not a service
  ];
  const m = matchServiceBuildings(places, buildings);
  assert.deepEqual(m.map((x) => [x.place.id, x.building.id, x.kind]), [['p1', 'a', 'hospital'], ['p2', 'b', 'police']]);
  const T = new Terrain();
  const hy = (h) => h;
  const plain = buildingArrays([buildings[0]], T, hy, { x: 0, y: 0 }, [1, 1, 1], [1, 1, 1]);
  const tall = buildingArrays([buildings[0]], T, hy, { x: 0, y: 0 }, [1, 1, 1], [1, 1, 1], new Map([['a', { wall: [1, 0, 0], roof: [0, 0, 1], levels: 5 }]]));
  const maxY = (P) => { let y = -Infinity; for (let i = 1; i < P.length; i += 3) y = Math.max(y, P[i]); return y; };
  assert.ok(Math.abs(maxY(plain.positions) - 2 * LEVEL_H) < 1e-6);
  assert.ok(Math.abs(maxY(tall.positions) - 5 * LEVEL_H) < 1e-6);
  assert.ok(Math.abs(buildingTop(buildings[0].pts, T, hy, 5) - 5 * LEVEL_H) < 1e-6);
  assert.equal(tall.colors[2], 0, 'walls take the service colour'); // first wall vertex is red [1,0,0]
  const f = roofSignFrame([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 10 }, { x: 0, y: 10 }]);
  assert.equal(f.x, 20); assert.equal(f.y, 5); assert.equal(f.angle, 0);
  assert.ok(Math.abs(f.size - 6) < 1e-9);
});

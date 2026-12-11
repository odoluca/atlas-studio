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

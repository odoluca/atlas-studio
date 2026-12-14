// Geometry for the 3D view, as plain typed arrays (no Three.js here, so it runs under Node tests).
// World coordinates are metres with y pointing south; the 3D frame is x east, y up, z south,
// centred on `origin` so the numbers stay small. `hy(h)` maps a terrain height to 3D y.
import { CELL, MAT } from './terrain.js?v=2.10.1';
import { fieldsIn, rowRuns } from './fields.js?v=2.10.1';
import { ROAD_TYPES, roadGeometry } from './roads.js?v=2.10.1';
import { densify, hash2, strHash, polylineLength, pointAlong, pointInPolygon, polygonArea } from './geom.js?v=2.10.1';
import { PIPE_TYPES, pipeDepth, endDepth, pipeLine, offsetLaid } from './underground.js?v=2.10.1';
import { mineReport } from './mines.js?v=2.10.1';
import { RESERVOIR_TYPES, topLevel, reservoirRings, reservoirHeight, connectedNodes, isWell, wellInfo } from './reservoirs.js?v=2.10.1';

/** 3D view options and their defaults (kept in preferences). */
export const DEFAULT_3D = { relief: 1.5, hour: 15, shadows: true, trees: true, labels: true, contours: true, detail: 'normal' };

export const LEVEL_H = 3.2; // metres per building level
/** Water surface sits a little below sea level so land exactly at sea level never flickers through it. */
export const WATER_Y = -0.35;

/** Heightfield grid covering bounds b, at most maxN cells on the longer side. Triangles face up. */
export function terrainGrid(T, b, hy, maxN = 512) {
  const W = b.maxX - b.minX, H = b.maxY - b.minY;
  const step = Math.max(CELL, Math.max(W, H) / maxN);
  const nx = Math.max(2, Math.round(W / step) + 1), ny = Math.max(2, Math.round(H / step) + 1);
  const sx = W / (nx - 1), sy = H / (ny - 1);
  const ox = (b.minX + b.maxX) / 2, oy = (b.minY + b.maxY) / 2;
  const positions = new Float32Array(nx * ny * 3), uvs = new Float32Array(nx * ny * 2);
  let minY = Infinity, maxY = -Infinity;
  for (let j = 0; j < ny; j++) {
    const wy = b.minY + j * sy;
    for (let i = 0; i < nx; i++) {
      const wx = b.minX + i * sx, k = j * nx + i;
      const y = hy(T.heightAt(wx, wy));
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      positions[k * 3] = wx - ox; positions[k * 3 + 1] = y; positions[k * 3 + 2] = wy - oy;
      uvs[k * 2] = i / (nx - 1); uvs[k * 2 + 1] = 1 - j / (ny - 1);
    }
  }
  const indices = new Uint32Array((nx - 1) * (ny - 1) * 6);
  let q = 0;
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, bb = a + 1, c = a + nx, d = c + 1;
    indices[q++] = a; indices[q++] = c; indices[q++] = bb;
    indices[q++] = bb; indices[q++] = c; indices[q++] = d;
  }
  return { nx, ny, positions, uvs, indices, minY, maxY };
}

/** Vertical walls around the grid edge down to baseY, as a triangle list (render double-sided). */
export function skirtArrays(grid, baseY) {
  const { nx, ny, positions: P } = grid;
  const ring = [];
  for (let i = 0; i < nx; i++) ring.push(i);
  for (let j = 1; j < ny; j++) ring.push(j * nx + nx - 1);
  for (let i = nx - 2; i >= 0; i--) ring.push((ny - 1) * nx + i);
  for (let j = ny - 2; j >= 0; j--) ring.push(j * nx);
  const out = new Float32Array((ring.length - 1) * 18);
  let o = 0;
  const put = (x, y, z) => { out[o++] = x; out[o++] = y; out[o++] = z; };
  for (let r = 0; r < ring.length - 1; r++) {
    const a = ring[r] * 3, b = ring[r + 1] * 3;
    put(P[a], P[a + 1], P[a + 2]); put(P[b], P[b + 1], P[b + 2]); put(P[b], baseY, P[b + 2]);
    put(P[a], P[a + 1], P[a + 2]); put(P[b], baseY, P[b + 2]); put(P[a], baseY, P[a + 2]);
  }
  return out;
}

const cross2 = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Ear-clipping triangulation of a simple polygon; returns index triples. Falls back to a fan if it gets stuck. */
export function triangulate(pts) {
  const n = pts.length;
  if (n < 3) return [];
  let A = 0;
  for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; A += p.x * q.y - q.x * p.y; }
  const sgn = A >= 0 ? 1 : -1;
  const idx = [...Array(n).keys()];
  const out = [];
  const same = (p, q) => p.x === q.x && p.y === q.y; // bridges to holes visit a point twice
  const inTri = (p, a, b, c) => {
    if (same(p, a) || same(p, b) || same(p, c)) return false;
    const d1 = cross2(a, b, p) * sgn, d2 = cross2(b, c, p) * sgn, d3 = cross2(c, a, p) * sgn;
    return d1 >= 0 && d2 >= 0 && d3 >= 0;
  };
  while (idx.length > 3) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
      const a = pts[i0], b = pts[i1], c = pts[i2];
      if (cross2(a, b, c) * sgn <= 1e-9) continue; // reflex or flat corner
      let blocked = false;
      for (const j of idx) { if (j !== i0 && j !== i1 && j !== i2 && inTri(pts[j], a, b, c)) { blocked = true; break; } }
      if (blocked) continue;
      out.push([i0, i1, i2]); idx.splice(k, 1); cut = true; break;
    }
    if (!cut) break;
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
  else for (let k = 1; k < idx.length - 1; k++) out.push([idx[0], idx[k], idx[k + 1]]);
  return out;
}

/** One outline around a polygon with holes: each hole is joined to it by a cut, at the closest points with a clear line. */
export function bridgeHoles(outer, holes) {
  let ring = outer.slice();
  const left = holes.map((h) => ((polygonArea(h) > 0) === (polygonArea(outer) > 0) ? h.slice().reverse() : h));
  const crosses = (a, b, s) => s.some((p, i) => { const q = s[(i + 1) % s.length]; return cross2(a, b, p) * cross2(a, b, q) < 0 && cross2(p, q, a) * cross2(p, q, b) < 0; });
  while (left.length) {
    const pairs = [];
    left.forEach((h, k) => h.forEach((p, i) => ring.forEach((q, j) => pairs.push({ k, i, j, d: (p.x - q.x) ** 2 + (p.y - q.y) ** 2 }))));
    pairs.sort((a, b) => a.d - b.d);
    const { k, i, j } = pairs.find((c) => ![ring, ...left].some((s) => crosses(left[c.k][c.i], ring[c.j], s))) || pairs[0];
    const h = left.splice(k, 1)[0];
    ring = [...ring.slice(0, j + 1), ...h.slice(i), ...h.slice(0, i + 1), ...ring.slice(j)];
  }
  return ring;
}

/** Roof height (3D y) of a building with `levels` floors: above the average ground, and clear of its highest corner. */
export function buildingTop(pts, T, hy, levels) {
  let gmax = -Infinity, gsum = 0;
  for (const p of pts) { const g = T.heightAt(p.x, p.y); if (g > gmax) gmax = g; gsum += g; }
  return Math.max(hy(gsum / pts.length) + Math.max(1, levels || 1) * LEVEL_H, hy(gmax) + 2);
}

/**
 * Extruded buildings as one triangle list with per-vertex colours (outward-facing, flat-shaded).
 * Each building stands on the lowest ground under it and rises `h` levels above the average ground.
 * wall/roof: [r,g,b] in linear 0..1. overrides: Map building id -> { wall, roof, levels } (service buildings).
 */
export function buildingArrays(buildings, T, hy, origin, wall, roof, overrides = null) {
  const pos = [], col = [];
  const ox = origin.x, oy = origin.y;
  for (const bd of buildings) {
    let pts = bd.pts;
    if (!pts || pts.length < 3) continue;
    if (pts.length > 3) { const f = pts[0], l = pts[pts.length - 1]; if (Math.abs(f.x - l.x) < 1e-6 && Math.abs(f.y - l.y) < 1e-6) pts = pts.slice(0, -1); }
    const n = pts.length;
    let gmin = Infinity, gmax = -Infinity, gsum = 0, A = 0;
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      const g = T.heightAt(p.x, p.y);
      if (g < gmin) gmin = g; if (g > gmax) gmax = g; gsum += g;
      A += p.x * q.y - q.x * p.y;
    }
    if (Math.abs(A) < 1e-6) continue;
    if (A > 0) pts = pts.slice().reverse(); // clockwise in x/z so wall normals point outward
    const ov = overrides?.get(bd.id);
    const base = Math.min(hy(gmin), hy(Math.max(gmin, T.seaLevel))) - 1.5;
    const top = Math.max(hy(gsum / n) + Math.max(1, ov?.levels || bd.h || 1) * LEVEL_H, hy(gmax) + 2);
    const v = ov ? 1 : 0.9 + ((strHash(String(bd.id)) % 1000) / 1000) * 0.18;
    const w0 = ov?.wall || wall, r0 = ov?.roof || roof;
    const wc = [w0[0] * v, w0[1] * v, w0[2] * v], rc = [r0[0] * v, r0[1] * v, r0[2] * v];
    const put = (x, y, z, c) => { pos.push(x - ox, y, z - oy); col.push(c[0], c[1], c[2]); };
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      put(p.x, base, p.y, wc); put(q.x, base, q.y, wc); put(q.x, top, q.y, wc);
      put(p.x, base, p.y, wc); put(q.x, top, q.y, wc); put(p.x, top, p.y, wc);
    }
    for (const [i0, i1, i2] of triangulate(pts)) {
      let a = pts[i0], b = pts[i1], c = pts[i2];
      if (cross2(a, b, c) > 0) [b, c] = [c, b]; // roof normal must point up
      put(a.x, top, a.y, rc); put(b.x, top, b.y, rc); put(c.x, top, c.y, rc);
    }
  }
  return { positions: new Float32Array(pos), colors: new Float32Array(col) };
}

/** Distance from (px,py) to segment a-b. */
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + dx * t - px, y = ay + dy * t - py;
  return Math.sqrt(x * x + y * y);
}

/**
 * Tree positions: dense in forests, scattered in parks, never on roads, channels or water.
 * Returns [{ x, y, s, rot, kind }] with kind 0 = forest, 1 = park; at most `max` trees.
 */
/** A test for points within `pad` metres of a road's edge (tunnels left out). */
function roadTest(g, pad) {
  const segs = g.segmentHash(40, { skipTunnels: true });
  return (x, y) => {
    for (const it of segs.query(x - 20, y - 20, x + 20, y + 20)) if (segDist(x, y, it.ax, it.ay, it.bx, it.by) < g.width(it.e) / 2 + pad) return true;
    return false;
  };
}

export function treePoints(doc, b, max = 40000) {
  const T = doc.terrain;
  const onRoad = roadTest(doc.roads, 2.5);
  const kinds = [{ mat: MAT.FOREST, spacing: 7, p: 0.6, seed: 31, kind: 0 }, { mat: MAT.PARK, spacing: 15, p: 0.35, seed: 47, kind: 1 }];
  const out = [];
  for (const k of kinds) {
    let sp = k.spacing;
    const cells = ((b.maxX - b.minX) / sp) * ((b.maxY - b.minY) / sp);
    if (cells > max * 12) sp *= Math.sqrt(cells / (max * 12));
    const i0 = Math.floor(b.minX / sp), i1 = Math.ceil(b.maxX / sp), j0 = Math.floor(b.minY / sp), j1 = Math.ceil(b.maxY / sp);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (hash2(i, j, k.seed) > k.p) continue;
      const x = (i + 0.15 + hash2(i, j, k.seed + 1) * 0.7) * sp, y = (j + 0.15 + hash2(i, j, k.seed + 2) * 0.7) * sp;
      if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
      if (T.materialAt(x, y) !== k.mat || T.heightAt(x, y) < T.seaLevel || onRoad(x, y)) continue;
      out.push({ x, y, s: 0.75 + hash2(i, j, k.seed + 3) * 0.6, rot: hash2(i, j, k.seed + 4) * Math.PI * 2, kind: k.kind });
    }
  }
  if (out.length <= max) return out;
  const keep = max / out.length, thinned = [];
  for (let i = 0; i < out.length; i++) if (Math.floor((i + 1) * keep) > Math.floor(i * keep)) thinned.push(out[i]);
  return thinned;
}

/**
 * Ripe wheat on farmland: bands of crop, one row every `gap` metres, running the way each field's rows run on the 2D
 * map (see fields.js), with a narrow furrow between rows and an uneven top. Rows stop short of a field's edge
 * (leaving a track between fields) and are broken by roads and water. `tones` are crop colours [r, g, b] (0..1);
 * each field takes one. At most about `max` row points are made: on a big map the rows spread out instead.
 * Returns { positions, colors, indices, gap } in 3D coordinates, or null when there is no farmland.
 */
export function wheatRows(doc, b, hy, origin, tones, max = 120000) {
  const T = doc.terrain, along = 4, edge = 2;
  let farm = 0, all = 0;
  for (let y = b.minY + 10; y < b.maxY; y += 20) for (let x = b.minX + 10; x < b.maxX; x += 20) { all++; if (T.materialAt(x, y) === MAT.FARMLAND) farm++; }
  if (!farm) return null;
  let gap = 2.4;
  const est = ((b.maxX - b.minX) * (b.maxY - b.minY) * (farm / all)) / (gap * along);
  if (est > max) gap *= est / max;
  const base = gap * 0.46, top = gap * 0.3, h = Math.min(1.0, 0.45 + gap * 0.12);
  const onRoad = roadTest(doc.roads, base + 0.5); // the whole ridge stays off roads and channels
  const ok = (x, y) => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && T.materialAt(x, y) === MAT.FARMLAND &&
    T.heightAt(x, y) >= T.seaLevel && !onRoad(x, y);
  const P = [], C = [], I = [];
  const ox = origin.x, oy = origin.y;
  /** Add triangle a b c, turned so its normal leans toward (wx, wy, wz). */
  const tri = (a, b, c, wx, wy, wz) => {
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * wx + ny * wy + nz * wz < 0) I.push(a, c, b); else I.push(a, b, c);
  };
  const quad = (a, b, c, d) => { tri(a, b, c, 0, 1, 0); tri(a, c, d, 0, 1, 0); };
  const put = (x, y, z, c, k) => { P.push(x - ox, y, z - oy); C.push(Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k)); return P.length / 3 - 1; };
  const ground = (x, y) => hy(T.heightAt(x, y));
  for (const f of fieldsIn(b)) {
    const tone = tones[Math.min(tones.length - 1, Math.floor(f.tone * tones.length))];
    const dx = Math.cos(f.angle), dz = Math.sin(f.angle), nx = -dz, ny = dx;
    for (const run of rowRuns(f, gap, along, edge + base, ok)) {
      let prev = null;
      for (const p of run) {
        const ix = Math.round(p.x * 4), iy = Math.round(p.y * 4);
        const tall = h * (0.85 + hash2(ix, iy, 61) * 0.3), lean = (hash2(ix, iy, 67) - 0.5) * top * 0.5;
        const lit = 0.96 + hash2(ix, iy, 71) * 0.12, y0 = ground(p.x, p.y);
        const v = [
          put(p.x - nx * base, ground(p.x - nx * base, p.y - ny * base) - 0.1, p.y - ny * base, tone, 0.62),
          put(p.x - nx * (top - lean), y0 + tall * (0.9 + hash2(ix, iy, 73) * 0.1), p.y - ny * (top - lean), tone, lit),
          put(p.x + nx * (top + lean), y0 + tall, p.y + ny * (top + lean), tone, lit * 1.04),
          put(p.x + nx * base, ground(p.x + nx * base, p.y + ny * base) - 0.1, p.y + ny * base, tone, 0.62),
        ];
        if (prev) { quad(prev[0], v[0], v[1], prev[1]); quad(prev[1], v[1], v[2], prev[2]); quad(prev[2], v[2], v[3], prev[3]); }
        else { tri(v[0], v[1], v[2], -dx, 0, -dz); tri(v[0], v[2], v[3], -dx, 0, -dz); }
        prev = v;
      }
      tri(prev[0], prev[1], prev[2], dx, 0, dz); tri(prev[0], prev[2], prev[3], dx, 0, dz);
    }
  }
  if (!I.length) return null;
  return { positions: new Float32Array(P), colors: new Float32Array(C), indices: new Uint32Array(I), gap };
}

/**
 * Bridge decks for the stretches of roads that cross water below sea level (draped roads would sink under it).
 * Returns [{ type, width, left: [{x,z}], right: [{x,z}], y: [] }] in 3D coordinates.
 */
export function bridgeDecks(doc, origin) {
  const T = doc.terrain, g = doc.roads, sea = T.seaLevel;
  const decks = [];
  for (const e of g.edges.values()) {
    if (e.tunnel || ROAD_TYPES[e.type]?.water) continue;
    const pts = densify(roadGeometry(g, e), 3);
    if (pts.length < 2) continue;
    const wet = pts.map((p) => T.heightAt(p.x, p.y) < sea);
    let k = 0;
    while (k < pts.length) {
      if (!wet[k]) { k++; continue; }
      let s = k; while (k < pts.length && wet[k]) k++;
      const run = pts.slice(Math.max(0, s - 1), Math.min(pts.length, k + 1));
      if (run.length < 2) continue;
      const w = g.width(e), L = polylineLength(run);
      const rise = Math.min(6, L * 0.05);
      const deck = { type: e.type, width: w, left: [], right: [], y: [] };
      let acc = 0;
      for (let i = 0; i < run.length; i++) {
        const a = run[Math.max(0, i - 1)], c = run[Math.min(run.length - 1, i + 1)];
        if (i > 0) acc += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y);
        let tx = c.x - a.x, ty = c.y - a.y; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
        const nx = -ty * w / 2, ny = tx * w / 2, p = run[i];
        deck.left.push({ x: p.x + nx - origin.x, z: p.y + ny - origin.y });
        deck.right.push({ x: p.x - nx - origin.x, z: p.y - ny - origin.y });
        deck.y.push(0.9 + rise * Math.sin(Math.PI * (L ? acc / L : 0)));
      }
      decks.push(deck);
    }
  }
  return decks;
}

/** Deck surfaces and side faces as triangle lists. fill/side: (type) => [r,g,b]. Render double-sided. */
export function deckArrays(decks, fill, side, thickness = 1.2) {
  const pos = [], col = [];
  const put = (x, y, z, c) => { pos.push(x, y, z); col.push(c[0], c[1], c[2]); };
  const quad = (a, b, c, d, color) => { put(...a, color); put(...b, color); put(...c, color); put(...a, color); put(...c, color); put(...d, color); };
  for (const d of decks) {
    const f = fill(d.type), s = side(d.type);
    for (let i = 0; i < d.left.length - 1; i++) {
      const L0 = d.left[i], L1 = d.left[i + 1], R0 = d.right[i], R1 = d.right[i + 1], y0 = d.y[i], y1 = d.y[i + 1];
      quad([L0.x, y0, L0.z], [L1.x, y1, L1.z], [R1.x, y1, R1.z], [R0.x, y0, R0.z], f);
      quad([L0.x, y0, L0.z], [L1.x, y1, L1.z], [L1.x, y1 - thickness, L1.z], [L0.x, y0 - thickness, L0.z], s);
      quad([R0.x, y0, R0.z], [R1.x, y1, R1.z], [R1.x, y1 - thickness, R1.z], [R0.x, y0 - thickness, R0.z], s);
    }
  }
  return { positions: new Float32Array(pos), colors: new Float32Array(col) };
}

/**
 * Unit vector pointing towards the sun in the 3D frame (x east-ish, y up, z south-ish), for a time of day
 * between 6 (sunrise, east) and 18 (sunset, west), with the sun due south at noon. Honours the map's north bearing.
 */
export function sunVector(hour, northBearingDeg = 0) {
  const t = Math.min(1, Math.max(0, (hour - 6) / 12));
  const az = ((90 + t * 180) * Math.PI) / 180;          // from north, clockwise
  const elev = ((10 + 50 * Math.sin(t * Math.PI)) * Math.PI) / 180;
  const b = (northBearingDeg * Math.PI) / 180;
  const nX = -Math.sin(b), nY = -Math.cos(b), eX = Math.cos(b), eY = -Math.sin(b);
  const hx = Math.cos(az) * nX + Math.sin(az) * eX, hz = Math.cos(az) * nY + Math.sin(az) * eY;
  return { x: hx * Math.cos(elev), y: Math.sin(elev), z: hz * Math.cos(elev) };
}

/**
 * Underground pipes as tubes (indexed, render double-sided) laid `depth` metres below the ground.
 * Thin pipes are drawn at least 0.7 m in radius so they read at map scale. colorOf(type) -> [r,g,b].
 * floors: Map edge id -> function giving the y of its floor some metres along, for mine tunnels, which do not follow the ground.
 */
export function pipeArrays(g, T, hy, origin, colorOf, floors = new Map(), sides = 8) {
  const pos = [], col = [], idx = [];
  for (const e of g.edges.values()) {
    if (!PIPE_TYPES[e.type]) continue;
    const pts = e.slope && !floors.has(e.id) ? pipeLine(g, T, e).pts : offsetLaid(e, densify(roadGeometry(g, e), 6), 2.4); // laid networks side by side under the street
    if (pts.length < 2) continue;
    const r = Math.max(0.7, g.width(e) / 2), depth = pipeDepth(e), c = colorOf(e.type), floor = floors.get(e.id);
    const base = pos.length / 3;
    for (let i = 0, s = 0; i < pts.length; i++) {
      const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let tx = b.x - a.x, tz = b.y - a.y;
      const L = Math.hypot(tx, tz) || 1; tx /= L; tz /= L;
      if (i) s += Math.hypot(p.x - a.x, p.y - a.y);
      const cy = floor ? floor(s) + r : hy(p.z ?? T.heightAt(p.x, p.y) - depth) - r;
      for (let k = 0; k < sides; k++) {
        const ang = (k / sides) * Math.PI * 2, cs = Math.cos(ang), sn = Math.sin(ang);
        pos.push(p.x - origin.x - tz * r * cs, cy + r * sn, p.y - origin.y + tx * r * cs);
        col.push(c[0], c[1], c[2]);
      }
    }
    for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < sides; k++) {
      const a0 = base + i * sides + k, a1 = base + i * sides + ((k + 1) % sides), b0 = a0 + sides, b1 = a1 + sides;
      idx.push(a0, b0, a1, a1, b0, b1);
    }
  }
  return { positions: new Float32Array(pos), colors: new Float32Array(col), indices: new Uint32Array(idx) };
}

/** 3D y of the floor of every mine tunnel: Map edge id -> function of the metres along it. Everything underground stretches with the relief. */
export function tunnelFloors(report, hy) {
  const out = new Map();
  for (const lv of report.levels) for (const e of lv.edges) out.set(e.id, () => hy(lv.z));
  for (const { edge, pts } of report.slopes) {
    let i = 1, upto = 0;
    const len = (k) => Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
    out.set(edge.id, (s) => {
      if (s < upto) { i = 1; upto = 0; }
      while (i < pts.length - 1 && s > upto + len(i)) upto += len(i++);
      const t = Math.max(0, Math.min(1, (s - upto) / (len(i) || 1)));
      return hy(pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t);
    });
  }
  return out;
}

/** Flat top and floor (3D y) of a reservoir: the top is covered by its depth even under the lowest ground. */
export function reservoirLevels(r, T, hy) {
  const z = topLevel(T, r);
  return { top: hy(z), floor: hy(z - reservoirHeight(r)) };
}

/**
 * Reservoirs as closed prisms (triangle list, render double-sided) with the edges of their top, floor and corners
 * as line segments. colorOf(reservoir) -> [r,g,b].
 */
export function reservoirArrays(list, T, hy, origin, colorOf) {
  const pos = [], col = [], lines = [], lineCol = [];
  for (const r of list) {
    const rings = reservoirRings(r), { top, floor } = reservoirLevels(r, T, hy), c = colorOf(r);
    const put = (p, y) => { pos.push(p.x - origin.x, y, p.y - origin.y); col.push(c[0], c[1], c[2]); };
    const line = (p, y0, q, y1) => { lines.push(p.x - origin.x, y0, p.y - origin.y, q.x - origin.x, y1, q.y - origin.y); lineCol.push(...c, ...c); };
    const round = r.shape === 'circle' || RESERVOIR_TYPES[r.type].natural;
    for (const s of rings) s.forEach((p, i) => {
      const q = s[(i + 1) % s.length];
      put(p, floor); put(q, floor); put(q, top); put(p, floor); put(q, top); put(p, top);
      line(p, top, q, top); line(p, floor, q, floor);
      if (!round) line(p, floor, p, top);
    });
    const pts = bridgeHoles(rings[0], rings.slice(1));
    for (const tri of triangulate(pts)) for (const y of [top, floor]) for (const i of tri) put(pts[i], y);
  }
  return { positions: new Float32Array(pos), colors: new Float32Array(col), lines: new Float32Array(lines), lineColors: new Float32Array(lineCol) };
}

/**
 * Upright shafts: from each pipe joined to a reservoir into that reservoir, and each well and mineshaft from the ground
 * to its bottom. Returns [{ x, y, top, floor, r, type }] in map coordinates and 3D heights; type is a pipe type.
 */
export function shafts(doc, T, hy, report = mineReport(doc)) {
  const out = [], g = doc.underground;
  for (const r of doc.reservoirs || []) {
    const lv = reservoirLevels(r, T, hy), layer = RESERVOIR_TYPES[r.type].layer;
    for (const n of connectedNodes(g, r)) {
      const e = g.edgesAt(n.id).find((q) => !q.auto && g.layerOf(q) === layer), rad = Math.max(0.7, g.width(e) / 2);
      const y = hy(T.heightAt(n.x, n.y) - endDepth(e, e.a === n.id ? 0 : 1)) - rad, into = Math.min(1.5, (lv.top - lv.floor) / 2);
      if (y > lv.top - into) out.push({ x: n.x, y: n.y, top: y, floor: lv.top - into, r: rad, type: e.type });
      else if (y < lv.floor + into) out.push({ x: n.x, y: n.y, top: lv.floor + into, floor: y, r: rad, type: e.type });
    }
  }
  for (const p of doc.places) if (isWell(p)) {
    const h = T.heightAt(p.x, p.y);
    out.push({ x: p.x, y: p.y, top: hy(h) + 1, floor: hy(h - wellInfo(doc, p).depth), r: 1, type: 'water', well: true });
  }
  for (const [p, s] of report.shafts) out.push({ x: p.x, y: p.y, top: hy(T.heightAt(p.x, p.y)) + 1, floor: hy(s.z), r: 2.5, type: 'mine', mine: true });
  return out;
}
export function shaftArrays(list, origin, colorOf, sides = 10) {
  const pos = [], col = [], idx = [];
  for (const s of list) {
    const c = colorOf(s.type), base = pos.length / 3;
    for (const y of [s.top, s.floor]) for (let k = 0; k < sides; k++) { const a = (k / sides) * Math.PI * 2; pos.push(s.x - origin.x + Math.cos(a) * s.r, y, s.y - origin.y + Math.sin(a) * s.r); col.push(...c); }
    for (let k = 0; k < sides; k++) { const a = base + k, b = base + ((k + 1) % sides); idx.push(a, b, a + sides, b, b + sides, a + sides); }
  }
  return { positions: new Float32Array(pos), colors: new Float32Array(col), indices: new Uint32Array(idx) };
}

// ---------------- Game-map layers: roads as geometry, street names, service buildings ----------------

/** Lift of road surfaces above the ground (metres): casings below fills, wider roads above narrower ones. */
const CASING_LIFT = 0.25, FILL_LIFT = 0.45, RANK_LIFT = 0.06;

/**
 * Roads as ribbons laid on the terrain, sharp at any zoom: a wider casing under each fill, and round discs at the
 * nodes so junctions and ends join smoothly. Roundabouts get a ring and an island. Tunnels and water channels are
 * left out (the ground texture shows them). colorOf(type) -> { fill: [r,g,b], casing: [r,g,b] }.
 * Returns { casing, fill }, each { positions, colors, indices } (triangles face up).
 */
export function roadRibbons(g, T, hy, origin, colorOf, island = [0.8, 0.9, 0.75]) {
  const make = () => ({ pos: [], col: [], idx: [] });
  const cas = make(), fil = make();
  const ox = origin.x, oy = origin.y;
  const groundY = (x, y) => Math.max(hy(T.heightAt(x, y)), 0.2); // never below the water surface
  const strip = (buf, pts, half, lift, c, closed = false) => {
    if (pts.length < 2) return;
    const base = buf.pos.length / 3, n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const a = closed ? pts[(i - 1 + n) % n] : pts[Math.max(0, i - 1)], b = closed ? pts[(i + 1) % n] : pts[Math.min(n - 1, i + 1)];
      let tx = b.x - a.x, ty = b.y - a.y;
      const L = Math.hypot(tx, ty) || 1; tx /= L; ty /= L;
      const nx = -ty * half, ny = tx * half;
      for (const [x, y] of [[p.x + nx, p.y + ny], [p.x - nx, p.y - ny]]) { buf.pos.push(x - ox, groundY(x, y) + lift, y - oy); buf.col.push(c[0], c[1], c[2]); }
    }
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const l0 = base + 2 * i, r0 = l0 + 1, l1 = base + 2 * ((i + 1) % n), r1 = l1 + 1;
      buf.idx.push(l0, l1, r0, r0, l1, r1);
    }
  };
  const disc = (buf, cx, cy, r, lift, c) => {
    const base = buf.pos.length / 3, k = Math.max(10, Math.min(28, Math.round(r * 2)));
    buf.pos.push(cx - ox, groundY(cx, cy) + lift, cy - oy); buf.col.push(c[0], c[1], c[2]);
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI * 2, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      buf.pos.push(x - ox, groundY(x, y) + lift, y - oy); buf.col.push(c[0], c[1], c[2]);
    }
    for (let i = 0; i < k; i++) buf.idx.push(base, base + 1 + ((i + 1) % k), base + 1 + i);
  };
  const keep = (e) => !e.tunnel && !ROAD_TYPES[e.type]?.water;
  const nodeWidth = new Map(); // node -> { w, rank, type } of the widest road meeting there
  for (const e of g.edges.values()) {
    if (!keep(e)) continue;
    const w = g.width(e), rank = ROAD_TYPES[e.type]?.rank ?? 1, c = colorOf(e.type);
    const pts = densify(roadGeometry(g, e), 4);
    const rail = e.type === 'rail';
    strip(cas, pts, w / 2 + (rail ? 0 : 0.8), CASING_LIFT, rail ? c.fill : c.casing);
    strip(fil, pts, rail ? w * 0.18 : w / 2, FILL_LIFT + rank * RANK_LIFT, rail ? c.casing : c.fill);
    if (rail) continue;
    for (const nid of [e.a, e.b]) { const cur = nodeWidth.get(nid); if (!cur || rank > cur.rank || (rank === cur.rank && w > cur.w)) nodeWidth.set(nid, { w, rank, type: e.type }); }
  }
  for (const [nid, { w, rank, type }] of nodeWidth) {
    const n = g.nodes.get(nid), c = colorOf(type);
    if (n.ra) continue;
    disc(cas, n.x, n.y, w / 2 + 0.8, CASING_LIFT, c.casing);
    disc(fil, n.x, n.y, w / 2, FILL_LIFT + rank * RANK_LIFT, c.fill);
  }
  for (const ra of g.roundabouts()) {
    const { node: n, r, width, type } = ra, c = colorOf(type), rank = ROAD_TYPES[type]?.rank ?? 1;
    const k = Math.max(24, Math.round(r * 2)), ring = [];
    for (let i = 0; i < k; i++) { const a = (i / k) * Math.PI * 2; ring.push({ x: n.x + Math.cos(a) * r, y: n.y + Math.sin(a) * r }); }
    strip(cas, ring, width / 2 + 0.8, CASING_LIFT, c.casing, true);
    strip(fil, ring, width / 2, FILL_LIFT + (rank + 1) * RANK_LIFT, c.fill, true);
    if (r - width / 2 > 1) disc(fil, n.x, n.y, r - width / 2, FILL_LIFT + (rank + 2) * RANK_LIFT, island);
  }
  const out = (b) => ({ positions: new Float32Array(b.pos), colors: new Float32Array(b.col), indices: new Uint32Array(b.idx) });
  return { casing: out(cas), fill: out(fil) };
}

/**
 * Where to put street names: along every named road (water channels included), about every `spacing` metres,
 * never two labels of the same name closer than 0.6 × spacing. Returns [{ name, x, y, tx, ty, water, rank }].
 */
export function streetLabelAnchors(g, spacing = 260) {
  const byName = new Map();
  for (const e of g.edges.values()) {
    if (!e.name || e.tunnel) continue;
    if (!byName.has(e.name)) byName.set(e.name, []);
    const pts = roadGeometry(g, e);
    byName.get(e.name).push({ e, pts, L: polylineLength(pts) });
  }
  const out = [];
  for (const [name, items] of byName) {
    const placed = [];
    items.sort((a, b) => b.L - a.L);
    for (const { e, pts, L } of items) {
      if (L < 30) continue;
      const n = Math.max(1, Math.round(L / spacing));
      for (let k = 0; k < n; k++) {
        const p = pointAlong(pts, (L * (k + 0.5)) / n);
        if (placed.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < spacing * 0.6)) continue;
        placed.push(p);
        out.push({ name, x: p.x, y: p.y, tx: p.tx, ty: p.ty, water: !!ROAD_TYPES[e.type]?.water, rank: ROAD_TYPES[e.type]?.rank ?? 1 });
      }
    }
  }
  return out;
}

/** Emergency services that get a distinct building in 3D: colours, minimum height and the rooftop sign. */
export const SERVICE_BUILDINGS = {
  hospital: { wall: '#f3ecec', roof: '#f7f7f5', sign: 'cross', color: '#d64545', levels: 5 },
  police:   { wall: '#e1e7f3', roof: '#3f5fa8', sign: 'POLICE', color: '#3f5fa8', levels: 3 },
  fire:     { wall: '#f3e0da', roof: '#c8412b', sign: 'FIRE', color: '#c8412b', levels: 3 },
};

/**
 * The building each hospital, police station and fire station place belongs to: the one containing the pin,
 * else the nearest within `reach` metres (by its centre). Returns [{ place, building, kind }], one per building.
 */
export function matchServiceBuildings(places, buildings, reach = 35) {
  const out = [], used = new Set();
  for (const pl of places) {
    if (!SERVICE_BUILDINGS[pl.category]) continue;
    let best = null, bd = Infinity;
    for (const b of buildings) {
      if (used.has(b.id) || !b.pts || b.pts.length < 3) continue;
      if (pointInPolygon(pl.x, pl.y, b.pts)) { best = b; bd = 0; break; }
      let cx = 0, cy = 0; for (const q of b.pts) { cx += q.x; cy += q.y; } cx /= b.pts.length; cy /= b.pts.length;
      const d = Math.hypot(cx - pl.x, cy - pl.y);
      if (d < bd && d <= reach) { bd = d; best = b; }
    }
    if (best) { used.add(best.id); out.push({ place: pl, building: best, kind: pl.category }); }
  }
  return out;
}

/** Centre, size and angle of a footprint for a rooftop sign: along its longest edge, 60 % of its narrower side. */
export function roofSignFrame(pts) {
  let cx = 0, cy = 0; for (const q of pts) { cx += q.x; cy += q.y; } cx /= pts.length; cy /= pts.length;
  let best = 0, ang = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length], L = Math.hypot(q.x - p.x, q.y - p.y); if (L > best) { best = L; ang = Math.atan2(q.y - p.y, q.x - p.x); } }
  // extent across the longest edge's direction
  const ux = Math.cos(ang), uy = Math.sin(ang);
  let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
  for (const q of pts) { const a = (q.x - cx) * ux + (q.y - cy) * uy, b = -(q.x - cx) * uy + (q.y - cy) * ux; minA = Math.min(minA, a); maxA = Math.max(maxA, a); minB = Math.min(minB, b); maxB = Math.max(maxB, b); }
  const size = Math.max(5, Math.min(24, Math.min(maxA - minA, maxB - minB) * 0.6));
  return { x: cx, y: cy, size, angle: ang };
}

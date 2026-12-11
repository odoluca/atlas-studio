// Geometry for the 3D view, as plain typed arrays (no Three.js here, so it runs under Node tests).
// World coordinates are metres with y pointing south; the 3D frame is x east, y up, z south,
// centred on `origin` so the numbers stay small. `hy(h)` maps a terrain height to 3D y.
import { CELL, MAT } from './terrain.js?v=2.4.0';
import { ROAD_TYPES, roadGeometry } from './roads.js?v=2.4.0';
import { densify, hash2, strHash, polylineLength } from './geom.js?v=2.4.0';
import { PIPE_TYPES, pipeDepth, offsetLaid } from './underground.js?v=2.4.0';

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
  const inTri = (p, a, b, c) => {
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

/**
 * Extruded buildings as one triangle list with per-vertex colours (outward-facing, flat-shaded).
 * Each building stands on the lowest ground under it and rises `h` levels above the average ground.
 * wall/roof: [r,g,b] in linear 0..1.
 */
export function buildingArrays(buildings, T, hy, origin, wall, roof) {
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
    const base = Math.min(hy(gmin), hy(Math.max(gmin, T.seaLevel))) - 1.5;
    const top = Math.max(hy(gsum / n) + Math.max(1, bd.h || 1) * LEVEL_H, hy(gmax) + 2);
    const v = 0.9 + ((strHash(String(bd.id)) % 1000) / 1000) * 0.18;
    const wc = [wall[0] * v, wall[1] * v, wall[2] * v], rc = [roof[0] * v, roof[1] * v, roof[2] * v];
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
export function treePoints(doc, b, max = 40000) {
  const T = doc.terrain, g = doc.roads;
  const segs = g.segmentHash(40, { skipTunnels: true });
  const onRoad = (x, y) => {
    for (const it of segs.query(x - 20, y - 20, x + 20, y + 20)) if (segDist(x, y, it.ax, it.ay, it.bx, it.by) < g.width(it.e) / 2 + 2.5) return true;
    return false;
  };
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
 */
export function pipeArrays(g, T, hy, origin, colorOf, sides = 8) {
  const pos = [], col = [], idx = [];
  for (const e of g.edges.values()) {
    if (!PIPE_TYPES[e.type]) continue;
    const pts = offsetLaid(e, densify(roadGeometry(g, e), 6), 2.4); // laid networks side by side under the street
    if (pts.length < 2) continue;
    const r = Math.max(0.7, g.width(e) / 2), depth = pipeDepth(e), c = colorOf(e.type);
    const base = pos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let tx = b.x - a.x, tz = b.y - a.y;
      const L = Math.hypot(tx, tz) || 1; tx /= L; tz /= L;
      const cy = hy(T.heightAt(p.x, p.y)) - depth - r;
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

// Farmland fields: a patchwork of squares and rectangles shared by the 2D map and the 3D view, so the two agree.
// The ground is cut into BLOCK-sized blocks, each row of blocks shifted sideways like brickwork, and every block is
// split again and again at random into fields from about 60 to 260 m across. A field's rows run along its long
// side, or now and then across it; each field has a crop tone.
import { hash2 } from './geom.js?v=2.10.1';

/** Size of the blocks that are split into fields, in metres. */
export const BLOCK = 480;
const MIN = 60, MAX = 260;

const rowShift = (j) => hash2(j, 0, 23);
const blockRect = (i, j) => { const x = (i + rowShift(j)) * BLOCK, y = j * BLOCK; return { minX: x, minY: y, maxX: x + BLOCK, maxY: y + BLOCK }; };

/** Split rectangle r into fields, pushing them to out. */
function split(r, i, j, depth, out) {
  const w = r.maxX - r.minX, h = r.maxY - r.minY, big = Math.max(w, h);
  const hs = (s) => hash2(Math.round(r.minX * 3 + r.maxY), Math.round(r.minY * 3 + r.maxX) + depth * 7919, s);
  if (big < 2 * MIN || (big <= MAX && hs(1) < 0.4)) {
    const long = w >= h ? 0 : Math.PI / 2, k = out.length;
    out.push({
      id: `${i},${j},${k}`, i, j, k, rect: r, x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2,
      poly: rectPoly(r, 0), angle: hs(2) < 0.8 ? long : long + Math.PI / 2, tone: hs(3),
    });
    return;
  }
  // Cut across the longer side (now and then the shorter one, if both halves stay wide enough)
  let across = w >= h;
  if (Math.min(w, h) >= 2 * MIN && hs(4) < 0.2) across = !across;
  const len = across ? w : h, t = Math.max(MIN, Math.min(len - MIN, len * (0.3 + hs(5) * 0.4)));
  if (across) { split({ ...r, maxX: r.minX + t }, i, j, depth + 1, out); split({ ...r, minX: r.minX + t }, i, j, depth + 1, out); }
  else { split({ ...r, maxY: r.minY + t }, i, j, depth + 1, out); split({ ...r, minY: r.minY + t }, i, j, depth + 1, out); }
}

const rectPoly = (r, d) => (r.maxX - r.minX > 2 * d && r.maxY - r.minY > 2 * d
  ? [{ x: r.minX + d, y: r.minY + d }, { x: r.maxX - d, y: r.minY + d }, { x: r.maxX - d, y: r.maxY - d }, { x: r.minX + d, y: r.maxY - d }]
  : []);

const cache = new Map();
/** The fields of block (i, j). */
export function blockFields(i, j) {
  const key = i + ',' + j;
  let fs = cache.get(key);
  if (fs) return fs;
  fs = [];
  split(blockRect(i, j), i, j, 0, fs);
  if (cache.size > 5000) cache.clear();
  cache.set(key, fs);
  return fs;
}

/** The field holding point (x, y): { id, i, j, k, rect, x, y (its centre), poly, angle (row direction), tone (0..1) }. */
export function fieldAt(x, y) {
  const j = Math.floor(y / BLOCK), i = Math.floor(x / BLOCK - rowShift(j));
  const fs = blockFields(i, j);
  return fs.find((f) => x >= f.rect.minX && x < f.rect.maxX && y >= f.rect.minY && y < f.rect.maxY) || fs[0];
}

/** The outline of field f, pulled in by `inset` metres on every side (empty if nothing is left). */
export function fieldPolygon(f, inset = 0) { return inset ? rectPoly(f.rect, inset) : f.poly; }

/** Every field that reaches into box b. */
export function fieldsIn(b) {
  const out = [];
  for (let j = Math.floor(b.minY / BLOCK); j <= Math.floor(b.maxY / BLOCK); j++) {
    const s = rowShift(j);
    for (let i = Math.floor(b.minX / BLOCK - s); i <= Math.floor(b.maxX / BLOCK - s); i++) {
      for (const f of blockFields(i, j)) {
        const r = f.rect;
        if (r.maxX >= b.minX && r.minX <= b.maxX && r.maxY >= b.minY && r.minY <= b.maxY) out.push(f);
      }
    }
  }
  return out;
}

/**
 * The rows of field f, `gap` metres apart, as straight segments inside its outline pulled in by `inset`.
 * Returns { ux, uy (along the rows), nx, ny (across), rows: [{ a, b }] }.
 */
export function rowSegments(f, gap, inset = 0) {
  const poly = fieldPolygon(f, inset);
  const ux = Math.cos(f.angle), uy = Math.sin(f.angle), nx = -uy, ny = ux, rows = [];
  if (poly.length < 3) return { ux, uy, nx, ny, rows };
  const pc = poly.map((p) => (p.x - f.x) * nx + (p.y - f.y) * ny), pu = poly.map((p) => (p.x - f.x) * ux + (p.y - f.y) * uy);
  const hi = Math.max(...pc);
  for (let k = Math.ceil(Math.min(...pc) / gap - 0.5); (k + 0.5) * gap <= hi; k++) {
    const c = (k + 0.5) * gap;
    let s0 = Infinity, s1 = -Infinity;
    for (let e = 0; e < poly.length; e++) {
      const e2 = (e + 1) % poly.length, da = pc[e] - c, db = pc[e2] - c;
      if ((da < 0) !== (db < 0)) { const s = pu[e] + (pu[e2] - pu[e]) * (da / (da - db)); s0 = Math.min(s0, s); s1 = Math.max(s1, s); }
    }
    if (s1 > s0) {
      const at = (s) => ({ x: f.x + nx * c + ux * s, y: f.y + ny * c + uy * s });
      rows.push({ a: at(s0), b: at(s1) });
    }
  }
  return { ux, uy, nx, ny, rows };
}

/**
 * The rows of field f as runs of points `along` metres apart, broken wherever ok(x, y) is false
 * (off the farmland, on a road...). Runs of fewer than two points are dropped.
 */
export function rowRuns(f, gap, along, inset, ok) {
  const out = [];
  for (const { a, b } of rowSegments(f, gap, inset).rows) {
    const L = Math.hypot(b.x - a.x, b.y - a.y), n = Math.max(1, Math.round(L / along));
    let run = [];
    for (let k = 0; k <= n + 1; k++) {
      const t = k / n, p = k <= n ? { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t } : null;
      if (p && ok(p.x, p.y)) { run.push(p); continue; }
      if (run.length > 1) out.push(run);
      run = [];
    }
  }
  return out;
}

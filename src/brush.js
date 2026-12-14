// The brush for aquifers and ore deposits. They are natural, so their edge is painted instead of drawn corner by corner:
// strokes add to it or cut it back. While a stroke runs the outline lives on a fine grid holding the distance to the edge (negative
// inside), which is turned back into smooth outlines with holes after every move.
import { uid, polygonArea, pointInPolygon, bbox, simplify } from './geom.js?v=2.10.0';
import { RESERVOIR_TYPES, reservoirRings, insideReservoir, wallDistance2 } from './reservoirs.js?v=2.10.0';

const MAX_CELLS = 1e6, GOOD_CELLS = 1.5e5;

class EdgeField {
  /** b: area to cover, r: brush radius (metres). */
  constructor(b, r) {
    const A = (b.maxX - b.minX + r) * (b.maxY - b.minY + r);
    this.cell = Math.max(1, Math.sqrt(A / MAX_CELLS), Math.min(Math.sqrt(A / GOOD_CELLS), r / 4));
    this.f = null;
    this.ensure(b);
  }
  get band() { return this.cell * 2; }
  /** Make the grid cover b with an empty margin, keeping what is on it. Doubles the cell size when it gets too big. */
  ensure(b) {
    const c = this.cell, m = 4;
    if (this.f && b.minX >= (this.i0 + m) * c && b.minY >= (this.j0 + m) * c && b.maxX <= (this.i0 + this.w - 1 - m) * c && b.maxY <= (this.j0 + this.h - 1 - m) * c) return;
    let { minX, minY, maxX, maxY } = b;
    if (this.f) { // grow with room to spare, so a long stroke does not reallocate at every move
      const gx = this.w * c * 0.25, gy = this.h * c * 0.25, ox = this.i0 * c, oy = this.j0 * c, px = ox + (this.w - 1) * c, py = oy + (this.h - 1) * c;
      minX = minX < ox + m * c ? minX - gx : ox; minY = minY < oy + m * c ? minY - gy : oy;
      maxX = maxX > px - m * c ? maxX + gx : px; maxY = maxY > py - m * c ? maxY + gy : py;
    }
    const i0 = Math.floor(minX / c) - m - 1, j0 = Math.floor(minY / c) - m - 1, w = Math.ceil(maxX / c) + m + 2 - i0, h = Math.ceil(maxY / c) + m + 2 - j0;
    if (this.f && w * h > MAX_CELLS) {
      const rings = this.rings().map((q) => q.pts);
      this.cell = c * 2; this.f = null;
      this.ensure({ minX, minY, maxX, maxY });
      this.addRings(rings);
      return;
    }
    const f = new Float32Array(w * h).fill(this.band);
    if (this.f) for (let j = 0; j < this.h; j++) f.set(this.f.subarray(j * this.w, (j + 1) * this.w), (j + this.j0 - j0) * w + this.i0 - i0);
    Object.assign(this, { i0, j0, w, h, f });
  }
  /** Add an area given as an outline and its holes. */
  addRings(rings) {
    const all = rings.flat();
    if (!all.length) return;
    this.ensure(bbox(all));
    const { cell: c, i0, j0, w, h, f, band } = this, d = new Float32Array(w * h).fill(band), xs = [];
    for (const ring of rings) for (let k = 0; k < ring.length; k++) {
      const p = ring[k], q = ring[(k + 1) % ring.length], n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / (c * 16))); // short pieces keep the boxes small
      for (let s = 0; s < n; s++) this.near(p.x + (q.x - p.x) * s / n, p.y + (q.y - p.y) * s / n, p.x + (q.x - p.x) * (s + 1) / n, p.y + (q.y - p.y) * (s + 1) / n, band, (o, v) => { if (v < d[o]) d[o] = v; });
    }
    for (let j = 0; j < h; j++) {
      const y = (j + j0) * c;
      xs.length = 0;
      for (const ring of rings) for (let k = 0; k < ring.length; k++) { const p = ring[k], q = ring[(k + 1) % ring.length]; if ((p.y > y) !== (q.y > y)) xs.push(p.x + (q.x - p.x) * (y - p.y) / (q.y - p.y)); }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) for (let i = Math.max(0, Math.ceil(xs[k] / c) - i0); i < w && (i + i0) * c < xs[k + 1]; i++) d[j * w + i] = -d[j * w + i];
    }
    for (let o = 0; o < f.length; o++) if (d[o] < f[o]) f[o] = d[o];
  }
  /** Call fn(index, distance) for the grid points within reach of a segment. */
  near(ax, ay, bx, by, reach, fn) {
    const { cell: c, i0, j0, w, h } = this, dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const iA = Math.max(0, Math.ceil((Math.min(ax, bx) - reach) / c) - i0), iB = Math.min(w - 1, Math.floor((Math.max(ax, bx) + reach) / c) - i0);
    const jA = Math.max(0, Math.ceil((Math.min(ay, by) - reach) / c) - j0), jB = Math.min(h - 1, Math.floor((Math.max(ay, by) + reach) / c) - j0);
    for (let j = jA; j <= jB; j++) for (let i = iA; i <= iB; i++) {
      const x = (i + i0) * c - ax, y = (j + j0) * c - ay, t = L2 ? Math.max(0, Math.min(1, (x * dx + y * dy) / L2)) : 0, v = Math.hypot(x - dx * t, y - dy * t);
      if (v <= reach) fn(j * w + i, v);
    }
  }
  /** Brush from a to b: add, or cut when erase is set. Returns true when any of it changed. */
  brush(a, b, r, erase) {
    if (!erase) this.ensure({ minX: Math.min(a.x, b.x) - r, minY: Math.min(a.y, b.y) - r, maxX: Math.max(a.x, b.x) + r, maxY: Math.max(a.y, b.y) + r });
    const { f, band } = this;
    let changed = false;
    this.near(a.x, a.y, b.x, b.y, r + band, (o, dist) => {
      const v = Math.max(-band, Math.min(band, dist - r)), was = f[o];
      if (erase ? -v > was : v < was) { f[o] = erase ? -v : v; if ((f[o] < 0) !== (was < 0)) changed = true; }
    });
    return changed;
  }
  /** Closed edges as [{ pts, hole }], found with marching squares. */
  rings() {
    const { cell: c, i0, j0, w, h, f } = this, next = new Map();
    // An edge of the grid is numbered by its first point: 2 × index for the one to the right, + 1 for the one below
    for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
      const o = j * w + i, a = f[o] < 0, b = f[o + 1] < 0, d = f[o + w] < 0, e = f[o + w + 1] < 0;
      if (a === b && a === d && a === e) continue;
      const top = 2 * o, right = 2 * (o + 1) + 1, bottom = 2 * (o + w), left = 2 * o + 1, enter = [], exit = [];
      for (const [p, q, edge] of [[a, b, top], [b, e, right], [e, d, bottom], [d, a, left]]) if (p !== q) (q ? enter : exit).push(edge);
      if (enter.length === 1) next.set(enter[0], exit[0]);
      else { // two opposite corners inside: joined when the middle is inside too
        const joined = f[o] + f[o + 1] + f[o + w] + f[o + w + 1] < 0, [t, r, u, l] = [top, right, bottom, left];
        if (a) { next.set(l, joined ? u : t); next.set(r, joined ? t : u); } else { next.set(t, joined ? l : r); next.set(u, joined ? r : l); }
      }
    }
    const at = (edge) => {
      const o = edge >> 1, down = edge & 1, i = o % w, j = (o - i) / w, v = f[o], u = f[o + (down ? w : 1)], t = v / (v - u);
      return { x: (i + i0 + (down ? 0 : t)) * c, y: (j + j0 + (down ? t : 0)) * c };
    };
    const out = [];
    while (next.size) {
      const start = next.keys().next().value, pts = [];
      for (let e = start; next.has(e);) { pts.push(at(e)); const n = next.get(e); next.delete(e); e = n; }
      const A = polygonArea(pts);
      if (Math.abs(A) > 4 * c * c) out.push({ pts, hole: A > 0, area: Math.abs(A) }); // crumbs are dropped
    }
    return out;
  }
  /** The areas as [{ pts, holes }], largest first. */
  outlines() {
    const rings = this.rings(), outer = rings.filter((q) => !q.hole).sort((a, b) => b.area - a.area).map((q) => ({ pts: q.pts, holes: [] }));
    for (const q of rings) if (q.hole) {
      const p = q.pts[0];
      for (let k = outer.length - 1; k >= 0; k--) if (pointInPolygon(p.x, p.y, outer[k].pts)) { outer[k].holes.push(q.pts); break; }
    }
    return outer.map((q) => ({ pts: this.tidy(q.pts).reverse(), holes: q.holes.map((s) => this.tidy(s)) }));
  }
  /** Fewer points along a closed ring, without visible change. */
  tidy(ring) {
    let far = 0, best = -1;
    ring.forEach((p, i) => { const v = (p.x - ring[0].x) ** 2 + (p.y - ring[0].y) ** 2; if (v > best) { best = v; far = i; } });
    const tol = this.cell * 0.12, out = [...simplify(ring.slice(0, far + 1), tol).slice(0, -1), ...simplify([...ring.slice(far), ring[0]], tol).slice(0, -1)];
    return out.length >= 3 ? out : ring;
  }
}

/** True when a brush of radius r going from a to b touches the area. */
function touches(q, a, b, r) {
  const box = bbox(q.pts);
  if (Math.max(a.x, b.x) + r < box.minX || Math.min(a.x, b.x) - r > box.maxX || Math.max(a.y, b.y) + r < box.minY || Math.min(a.y, b.y) - r > box.maxY) return false;
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (r / 2)));
  for (let k = 0; k <= n; k++) {
    const x = a.x + (b.x - a.x) * k / n, y = a.y + (b.y - a.y) * k / n;
    if (insideReservoir(q, x, y) || wallDistance2(q, x, y) <= r * r) return true;
  }
  return false;
}

/**
 * One brush stroke on the natural areas of a map. Painting extends the first area of its kind it touches, which keeps
 * its name and depth, and any others it reaches join that one; elsewhere it starts a new one with `props` (type, ore,
 * name, depth, height). Erasing trims every area whose type is in `types`, and may split one in two or leave a hole.
 */
export class BrushStroke {
  constructor(doc, { erase = false, props = {}, types = ['aquifer'] } = {}) { Object.assign(this, { doc, erase, props: { type: 'aquifer', ...props }, types, last: null, works: [], changed: false }); }
  applies(q) { return RESERVOIR_TYPES[q.type]?.natural && (this.erase ? this.types.includes(q.type) : q.type === this.props.type && q.ore === this.props.ore); }
  /** The areas this stroke painted or trimmed, largest first. */
  get parts() { return this.works.flatMap((w) => w.parts); }
  /** Brush on to x,y with radius r. Returns true when an area changed. */
  to(x, y, r) {
    const b = { x, y }, a = this.last || b, doc = this.doc;
    this.last = b;
    const mine = new Set(this.parts), hit = doc.reservoirs.filter((q) => this.applies(q) && !mine.has(q) && touches(q, a, b, r));
    const work = (box, base) => { const w = { field: new EdgeField(box, r), base, ids: [], parts: [] }; this.works.push(w); return w; };
    let changed = false;
    if (this.erase) {
      for (const q of hit) { const w = work(bbox(q.pts), q); w.field.addRings(reservoirRings(q)); w.parts = [q]; }
      for (const w of this.works) if (w.field.brush(a, b, r, true)) { this.rebuild(w); changed = true; }
    } else {
      const w = this.works[0] || work(bbox([...hit.flatMap((q) => q.pts), { x: Math.min(a.x, x) - r, y: Math.min(a.y, y) - r }, { x: Math.max(a.x, x) + r, y: Math.max(a.y, y) + r }]), null);
      for (const q of hit) { w.field.addRings(reservoirRings(q)); if (!w.base) { w.base = q; w.ids = []; } }
      changed = w.field.brush(a, b, r, false);
      if (changed || hit.length) { const gone = new Set(hit); doc.reservoirs = doc.reservoirs.filter((q) => !gone.has(q)); this.rebuild(w); }
    }
    if (changed) this.changed = true;
    return changed;
  }
  rebuild(w) {
    const { id, type, ore, name = '', depth = 0, height = 0 } = w.base || this.props, old = new Set(w.parts);
    if (!w.ids.length) w.ids.push(id || uid('r'));
    w.parts = w.field.outlines().map((o, i) => ({ id: (w.ids[i] ||= uid('r')), type, ...(ore ? { ore } : {}), name, pts: o.pts, ...(o.holes.length ? { holes: o.holes } : {}), depth, height, painted: true }));
    this.doc.reservoirs = [...this.doc.reservoirs.filter((q) => !old.has(q)), ...w.parts];
  }
}

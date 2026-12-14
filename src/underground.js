// Underground networks: water mains, sewers, storm drains, culverts and aqueducts, and mine tunnels (see mines.js).
// They live in their own RoadGraph (doc.underground) with PIPE_TYPES, so they snap, join, split and erase like roads
// but never join roads or each other's networks. Gravity networks carry flow from edge.a to edge.b.
import { RoadGraph, roadGeometry, evenSlope } from './roads.js?v=2.10.1';
import { MAT } from './terrain.js?v=2.10.1';
import { polylineLength, pointAlong, chaikin, dist, bbox, closestOnPolyline } from './geom.js?v=2.10.1';

/** width = pipe diameter in metres, depth = cover to the top of the pipe in metres, px = minimum drawn width. */
export const PIPE_TYPES = {
  water:    { label: 'Water main',  layer: 'water', width: 0.3, depth: 1.5, gravity: false, color: '#1f6fd1', night: '#5aa2ff', px: 2 },
  sewer:    { label: 'Sewer',       layer: 'sewer', width: 0.6, depth: 3,   gravity: true,  color: '#3d8b37', night: '#71c565', px: 3 },
  storm:    { label: 'Storm drain', layer: 'storm', width: 0.9, depth: 2,   gravity: true,  color: '#0d9aa5', night: '#3fd0d8', px: 3 },
  culvert:  { label: 'Culvert',     layer: 'storm', width: 3,   depth: 1.5, gravity: true,  color: '#2f6fae', night: '#6aa6e0', px: 5, hint: 'a stream or ditch carried underground' },
  aqueduct: { label: 'Aqueduct',    layer: 'water', width: 2.5, depth: 6,   gravity: true,  color: '#5248c2', night: '#9a90ff', px: 5, hint: 'a gravity tunnel bringing water from the hills' },
  mine:     { label: 'Mine tunnel', layer: 'mine',  width: 4,   depth: 60,  gravity: false, color: '#8a5a2b', night: '#d9a066', px: 4, levels: true },
};
/** The types that carry water, without mine tunnels. */
export const WATER_PIPES = Object.fromEntries(Object.entries(PIPE_TYPES).filter(([k]) => k !== 'mine'));
/** Road types that get each network when laying under streets. */
export const LAY_ON = { water: ['street', 'avenue'], sewer: ['street', 'avenue'], storm: ['street', 'avenue', 'highway'] };
/** A gravity pipe may run this many metres uphill (laid deeper) before it needs pumping. */
export const UPHILL_SLACK = 1;

export function newUnderground(terrain) { const g = new RoadGraph(PIPE_TYPES); g.ground = terrain; return g; }
export const pipeDepth = (e) => (e.slope ? e.slope[0] : 0) || e.depth || PIPE_TYPES[e.type]?.depth || 2;
export const pipeColor = (type, style) => (style === 'night' ? PIPE_TYPES[type]?.night : PIPE_TYPES[type]?.color) || '#888';

/** Mine tunnels get darker the deeper they are. */
export function tunnelColor(depth, style) {
  const [a, b] = style === 'night' ? [[255, 214, 160], [150, 88, 40]] : [[201, 138, 66], [70, 38, 14]], t = Math.min(1, depth / 250) ** 0.7;
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}

/** Side of the street each network takes when laid under it (-1, 0, 1), so parallel networks never overlap. */
export const LAID_SIDE = { water: -1, sewer: 0, storm: 1 };
/**
 * Shift a laid pipe's line sideways by `amount` (metres) times its network's side. The side follows the line's
 * direction, never its flow, so all pipes of a network along a street sit on the same side.
 */
export function offsetLaid(e, pts, amount) {
  const side = e.auto ? LAID_SIDE[e.type] || 0 : 0;
  if (!side || pts.length < 2) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  let ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  if (ang < 0) ang += 360;
  const off = amount * side * (ang >= 100 && ang < 280 ? -1 : 1);
  return pts.map((p, i) => {
    const q = pts[Math.max(0, i - 1)], r = pts[Math.min(pts.length - 1, i + 1)];
    const dx = r.x - q.x, dy = r.y - q.y, L = Math.hypot(dx, dy) || 1;
    return { x: p.x - (dy / L) * off, y: p.y + (dx / L) * off };
  });
}

/** Reverse an edge's direction (a <-> b), keeping its shape. */
export function reverseEdge(e) { const a = e.a; e.a = e.b; e.b = a; e.pts.reverse(); e.slope?.reverse(); }

/** Remove edges (and nodes left without edges). */
function removeEdges(g, pred) {
  for (const e of [...g.edges.values()]) if (pred(e)) g.edges.delete(e.id);
  const used = new Set();
  for (const e of g.edges.values()) { used.add(e.a); used.add(e.b); }
  for (const id of [...g.nodes.keys()]) if (!used.has(id)) g.nodes.delete(id);
  g.version++;
}

/** True when there is water (sea, lake, painted water or a channel) within `reach` metres of (x,y). */
export function nearWater(terrain, roads, x, y, reach = 40) {
  if (terrain.isWater(x, y)) return true;
  for (const r of [reach * 0.4, reach]) for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2, px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
    if (terrain.isWater(px, py) || terrain.materialAt(px, py) === MAT.WATER) return true;
  }
  return !!roads?.inChannel(x, y, reach * 0.5);
}

/**
 * Lay networks under the streets: for each kind ('water' | 'sewer' | 'storm') replace previously auto-laid pipes of
 * that kind with a copy of the street network. Pipes drawn by hand are kept.
 */
export function layUnderStreets(roads, under, kinds) {
  let count = 0;
  for (const kind of kinds) {
    removeEdges(under, (e) => e.auto && e.type === kind);
    const allowed = new Set(LAY_ON[kind] || []);
    const nodeMap = new Map();
    const nodeFor = (id) => { let n = nodeMap.get(id); if (!n) { const r = roads.nodes.get(id); n = under.addNode(r.x, r.y); nodeMap.set(id, n); } return n; };
    for (const e of roads.edges.values()) {
      if (!allowed.has(e.type)) continue;
      under._newEdge(nodeFor(e.a).id, nodeFor(e.b).id, e.pts.map((p) => ({ x: p.x, y: p.y })), { type: kind, auto: true });
      count++;
    }
  }
  under.version++;
  return count;
}

/** Points every `step` metres along a line, each with the direction u of its stretch; corner marks the line's inner points. */
function samples(pts, step) {
  const S = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], L = dist(a.x, a.y, b.x, b.y) || 1, n = Math.max(1, Math.ceil(L / step)), u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    for (let k = i ? 1 : 0; k <= n; k++) S.push({ x: a.x + (b.x - a.x) * (k / n), y: a.y + (b.y - a.y) * (k / n), u, corner: k === n && i + 1 < pts.length - 1 });
  }
  return S;
}
/** True when the line `q` runs alongside sample s: within 1.5 m of it and in the same direction. */
function runsAlong(q, s) {
  const c = closestOnPolyline(s.x, s.y, q);
  if (!c || c.d2 > 1.5 * 1.5) return false;
  const a = q[c.seg], b = q[c.seg + 1], L = dist(a.x, a.y, b.x, b.y) || 1;
  return Math.abs(((b.x - a.x) * s.u.x + (b.y - a.y) * s.u.y) / L) > 0.9;
}
/** Pipes of one type near a line: [{ id, pts }]. */
function pipesNear(under, kind, pts, pad = 3) {
  const box = bbox(pts), out = [];
  for (const e of under.edges.values()) {
    if (e.type !== kind) continue;
    const q = under.edgePoints(e), b = bbox(q);
    if (b.maxX >= box.minX - pad && b.minX <= box.maxX + pad && b.maxY >= box.minY - pad && b.minY <= box.maxY + pad) out.push({ id: e.id, pts: q });
  }
  return out;
}

/**
 * Lay networks under roads. lines: [{ pts, type }], the roads' lines (for new roads, RoadGraph.addRoad opts.made). Each
 * kind ('water' | 'sewer' | 'storm') goes under the road types that take it (LAY_ON), or under any road when type is
 * null, except where a pipe of that kind already runs along it. The new pipes are laid pipes (auto) and join their
 * network like drawn ones: at their ends and where they cross it. Returns the new pipe edges.
 */
export function layAlong(under, lines, kinds, step = 2) {
  const made = [];
  for (const kind of kinds) {
    for (const { pts, type } of lines) {
      if ((type && !LAY_ON[kind]?.includes(type)) || pts.length < 2) continue;
      const pipes = pipesNear(under, kind, pts), S = samples(pts, step);
      const free = S.map((s) => !pipes.some((q) => runsAlong(q.pts, s)));
      if (free.every(Boolean)) { made.push(...under.addRoad(pts, { type: kind, auto: true }, { snap: 3 })); continue; }
      for (let i = 0; i < S.length; i++) {
        if (!free[i]) continue;
        let j = i;
        while (j + 1 < S.length && free[j + 1]) j++;
        const run = [S[i], ...S.slice(i + 1, j).filter((s) => s.corner), S[j]];
        if (j > i && polylineLength(run) > 3) made.push(...under.addRoad(run, { type: kind, auto: true }, { snap: 3 }));
        i = j;
      }
    }
  }
  under.version++;
  return made.filter((e) => under.edges.has(e.id));
}

/** How much of the roads' lines (lines: [{ pts }]) has a pipe of this kind running under it, from 0 to 1. */
export function laidUnder(under, kind, lines, step = 4) {
  let all = 0, covered = 0;
  for (const { pts } of lines) {
    // the ends are left out: pipes carry on from there under the next stretch of the street
    const a = pts[0], b = pts[pts.length - 1], inner = (s) => dist(s.x, s.y, a.x, a.y) > 2 && dist(s.x, s.y, b.x, b.y) > 2;
    const pipes = pipesNear(under, kind, pts), S = samples(pts, step).filter(inner);
    all += S.length; covered += S.filter((s) => pipes.some((q) => runsAlong(q.pts, s))).length;
  }
  return all ? covered / all : 0;
}

/**
 * Take pipes of these kinds out from under the roads' lines (lines: [{ pts }]), laid or drawn. A pipe that runs on past
 * the end of a road is cut there, and the rest of it stays. Returns the number of pipe pieces removed.
 */
export function removeAlong(under, lines, kinds) {
  let removed = 0;
  const ends = new Set();
  for (const kind of kinds) for (const { pts } of lines) {
    if (pts.length < 2) continue;
    // cut the pipes that run on past the ends of the road
    for (const [end, next] of [[pts[0], pts[1]], [pts[pts.length - 1], pts[pts.length - 2]]]) {
      const L = dist(end.x, end.y, next.x, next.y) || 1, s = { x: end.x, y: end.y, u: { x: (next.x - end.x) / L, y: (next.y - end.y) / L } };
      const near = under.nearest(end.x, end.y, 1.5, null, under.layerOfType(kind));
      if (near?.kind !== 'edge' || under.edges.get(near.id).type !== kind) continue;
      const q = under.edgePoints(under.edges.get(near.id));
      if (!runsAlong(q, s)) continue;
      // at one of the pipe's own points, that point becomes the cut (no doubled point)
      const at = [near.seg, near.seg + 1].find((i) => i > 0 && i < q.length - 1 && dist(q[i].x, q[i].y, near.x, near.y) < 0.5);
      if (at !== undefined) under.splitAtPoint(near.id, at - 1); else under.splitEdge(near.id, near.seg, near.x, near.y);
    }
    for (const q of pipesNear(under, kind, pts)) {
      const S = samples(q.pts, 2);
      if (S.filter((s) => runsAlong(pts, s)).length > S.length / 2) { const e = under.edges.get(q.id); ends.add(e.a); ends.add(e.b); under.removeEdge(q.id, false); removed++; }
    }
  }
  // what is left joins up again where a pipe now just runs on
  for (const id of ends) if (under.nodes.has(id)) under.healNode(id);
  under.version++;
  return removed;
}

/**
 * Pin the pipes under some roads to them, so they can follow when the roads are reshaped. Every point of a water pipe,
 * sewer or drain within 1.5 m of one of the roads (edgeIds) is pinned where the pipe runs along the road there, or
 * where it lies at the handle being dragged (a junction, where crossing pipes meet). Returns the pins for followRoads.
 */
export function pinPipes(roads, under, edgeIds, handle) {
  const segs = [];
  for (const id of edgeIds) { const e = roads.edges.get(id); if (e) roads.edgePoints(e).forEach((p, i, q) => { if (i) segs.push({ id, i: i - 1, a: q[i - 1], b: p }); }); }
  if (!segs.length) return [];
  const box = bbox(segs.flatMap((s) => [s.a, s.b])), pad = 2;
  const pins = [], seen = new Set();
  const pin = (where, p, dirs) => {
    if (p.x < box.minX - pad || p.x > box.maxX + pad || p.y < box.minY - pad || p.y > box.maxY + pad) return;
    let best = null;
    for (const s of segs) { const c = closestOnPolyline(p.x, p.y, [s.a, s.b]); if (c.d2 <= 1.5 * 1.5 && (!best || c.d2 < best.c.d2)) best = { s, c }; }
    if (!best) return;
    const { s, c } = best, L = dist(s.a.x, s.a.y, s.b.x, s.b.y) || 1, u = { x: (s.b.x - s.a.x) / L, y: (s.b.y - s.a.y) / L };
    const along = dirs.some((d) => Math.abs(d.x * u.x + d.y * u.y) > 0.9), atHandle = dist(p.x, p.y, handle.x, handle.y) <= 1.5;
    if (!along && !atHandle) return;
    pins.push({ ...where, road: s.id, seg: s.i, t: c.t, off: (p.x - c.x) * -u.y + (p.y - c.y) * u.x });
  };
  const dir = (p, q) => { const L = dist(p.x, p.y, q.x, q.y) || 1; return { x: (q.x - p.x) / L, y: (q.y - p.y) / L }; };
  for (const e of under.edges.values()) {
    if (!WATER_PIPES[e.type]) continue;
    const q = under.edgePoints(e);
    q.forEach((p, i) => {
      const dirs = [q[i - 1] && dir(q[i - 1], p), q[i + 1] && dir(p, q[i + 1])].filter(Boolean);
      if (i > 0 && i < q.length - 1) { pin({ edge: e.id, index: i - 1 }, p, dirs); return; }
      const node = i ? e.b : e.a;
      if (seen.has(node)) return;
      seen.add(node);
      // a node is pinned by all the pipes that meet there
      const all = under.edgesAt(node).filter((o) => WATER_PIPES[o.type]).map((o) => { const r = under.edgePoints(o); return o.a === node ? dir(r[0], r[1]) : dir(r[r.length - 2], r[r.length - 1]); });
      pin({ node }, p, all);
    });
  }
  return pins;
}
/** Move pinned pipe points (pinPipes) to where their roads are now. */
export function followRoads(roads, under, pins) {
  for (const p of pins) {
    const e = roads.edges.get(p.road);
    if (!e) continue;
    const q = roads.edgePoints(e), a = q[p.seg], b = q[p.seg + 1];
    if (!a || !b) continue;
    const L = dist(a.x, a.y, b.x, b.y) || 1, x = a.x + (b.x - a.x) * p.t - ((b.y - a.y) / L) * p.off, y = a.y + (b.y - a.y) * p.t + ((b.x - a.x) / L) * p.off;
    if (p.node) { const n = under.nodes.get(p.node); if (n) { n.x = x; n.y = y; } }
    else { const pt = under.edges.get(p.edge)?.pts[p.index]; if (pt) { pt.x = x; pt.y = y; } }
  }
  under.version++;
}

/** Depth at the start (0) or end (1) of a pipe or tunnel. */
export const endDepth = (e, i) => (e.slope ? e.slope[i ? e.slope.length - 1 : 0] : pipeDepth(e));
/** Height of a pipe at both ends of an edge. */
function endHeights(g, terrain, e) { return [e.a, e.b].map((id, i) => { const n = g.nodes.get(id); return terrain.heightAt(n.x, n.y) - endDepth(e, i); }); }

/** The line of an edge with a value at every point, curved like roadGeometry draws it; values go with its points. */
export function lineWith(g, e, values, step = 5) {
  const soft = (pts) => (e.pts.length ? chaikin(pts, 2) : pts), line = soft(g.edgePoints(e)), vs = soft(values.map((v) => ({ x: v, y: 0 }))), out = [];
  line.forEach((p, i) => {
    const q = line[i - 1] || p, v = (vs[i - 1] || vs[0]).x, n = i ? Math.max(1, Math.ceil(dist(q.x, q.y, p.x, p.y) / step)) : 1;
    for (let k = 1; k <= n; k++) { const t = k / n; out.push({ x: q.x + (p.x - q.x) * t, y: q.y + (p.y - q.y) * t, v: v + (vs[i].x - v) * t }); }
  });
  return out;
}
/**
 * A pipe from the side: { pts: [{ x, y, z, ground }], climb, open, bad }. z is the height of its top. With one depth it
 * follows the ground; with a depth at each point it runs straight between them. climb is how far it rises against its flow
 * (gravity pipes), open is true where it comes out of the ground, and bad holds the stretches that do either.
 */
export function pipeLine(g, terrain, e, step = 5) {
  const h = (p) => terrain.heightAt(p.x, p.y);
  const pts = e.slope ? lineWith(g, e, g.edgePoints(e).map((p, i) => h(p) - e.slope[i]), step).map((p) => ({ x: p.x, y: p.y, z: p.v, ground: h(p) }))
    : lineWith(g, e, g.edgePoints(e).map(() => 0), step).map((p) => ({ x: p.x, y: p.y, z: h(p) - pipeDepth(e), ground: h(p) }));
  let low = Infinity, climb = 0, open = false, run = null;
  const bad = [], gravity = PIPE_TYPES[e.type]?.gravity;
  if (gravity) for (const p of pts) { low = Math.min(low, p.z); climb = Math.max(climb, p.z - low); }
  if (e.slope) pts.forEach((p, i) => {
    const q = pts[i - 1], out = p.z > p.ground + 0.3;
    if (out) open = true;
    if (q && (out || (gravity && climb > CLIMB && p.z > q.z + 1e-4))) { if (!run) bad.push(run = [q]); run.push(p); } else run = null;
  });
  return { pts, climb, open, bad };
}
/** A pipe with its own depths may rise this much (metres) before it counts as running uphill. */
const CLIMB = 0.1;
/** Give a pipe a depth for each point, or the first and last. */
export function slopePipe(g, e, slope) { e.slope = evenSlope(g.edgePoints(e), slope); delete e.depth; delete e.auto; g.version++; }
/** The depth of a pipe found by RoadGraph.nearest, when it has been given one (not its type's default). */
export function setDepthAt(g, near) {
  const own = (e) => e.slope || e.depth;
  if (near.kind === 'edge') { const e = g.edges.get(near.id); return own(e) ? g.depthAt(e, g.edgePoints(e), near) : undefined; }
  const e = g.edgesAt(near.id).find(own);
  return e && endDepth(e, e.a === near.id ? 0 : 1);
}
/** Pipes that come out of the ground between their points: ids. */
export const openPipes = (g, terrain) => [...g.edges.values()].filter((e) => e.slope && !PIPE_TYPES[e.type]?.levels && pipeLine(g, terrain, e).open).map((e) => e.id);

/**
 * Point the pipes of one gravity layer ('sewer' | 'storm') so they flow towards the outlets: each node drains along
 * the cheapest route to its nearest outlet, where running uphill costs far more than distance. Pipes in parts of the
 * network that cannot reach an outlet, and pipes that close loops, simply run downhill.
 * outlets: node ids. keep(e), when given, says which pipes keep their direction. Returns the number of edges reversed.
 */
export function orientFlow(g, terrain, layer, outlets, keep = null) {
  const edges = [...g.edges.values()].filter((e) => g.layerOf(e) === layer && PIPE_TYPES[e.type]?.gravity);
  const adj = new Map();
  for (const e of edges) for (const [u, v] of [[e.a, e.b], [e.b, e.a]]) { if (!adj.has(u)) adj.set(u, []); adj.get(u).push({ e, to: v }); }
  const h = (id) => { const n = g.nodes.get(id); return terrain.heightAt(n.x, n.y); };
  // Dijkstra from the outlets outwards (we walk upstream; water flows the other way)
  const cost = new Map(), via = new Map();
  const heap = [];
  const push = (c, id) => { heap.push([c, id]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  for (const id of outlets) if (adj.has(id)) { cost.set(id, 0); push(0, id); }
  while (heap.length) {
    const [c, u] = pop();
    if (c > cost.get(u)) continue;
    for (const { e, to } of adj.get(u) || []) {
      const L = polylineLength(g.edgePoints(e));
      const down = (id) => (id === e.a ? endDepth(e, 0) : endDepth(e, 1)), climb = Math.max(0, h(u) - down(u) - h(to) + down(to) - (e.slope ? CLIMB : UPHILL_SLACK)); // water would flow from `to` up to `u`
      const nc = c + L + climb * 400;
      if (nc < (cost.get(to) ?? Infinity)) { cost.set(to, nc); via.set(to, e.id); push(nc, to); }
    }
  }
  let reversed = 0;
  const treeEdges = new Set(via.values());
  for (const [node, eid] of via) {
    const e = g.edges.get(eid);
    if (e.a !== node && !keep?.(e)) { reverseEdge(e); reversed++; } // flow leaves `node` towards its parent
  }
  for (const e of edges) {
    if (treeEdges.has(e.id) || keep?.(e)) continue;
    const [ha, hb] = endHeights(g, terrain, e);
    if (hb > ha + 0.01) { reverseEdge(e); reversed++; }
  }
  g.version++;
  return reversed;
}

/** Candidate outlets of a layer: nodes of that layer next to water. */
export function waterOutlets(g, terrain, roads, layer) {
  const out = [];
  for (const n of g.nodes.values()) if (g.edgesAt(n.id).some((e) => g.layerOf(e) === layer) && nearWater(terrain, roads, n.x, n.y)) out.push(n.id);
  return out;
}

/** Lowest node of a layer (optionally only among `ids`). */
export function lowestNode(g, terrain, layer, ids = null) {
  let best = null, bh = Infinity;
  for (const id of ids || g.nodes.keys()) {
    if (!g.edgesAt(id).some((e) => g.layerOf(e) === layer)) continue;
    const n = g.nodes.get(id), hh = terrain.heightAt(n.x, n.y);
    if (hh < bh) { bh = hh; best = n; }
  }
  return best;
}
export function highestNode(g, terrain, layer) {
  let best = null, bh = -Infinity;
  for (const n of g.nodes.values()) {
    if (!g.edgesAt(n.id).some((e) => g.layerOf(e) === layer)) continue;
    const hh = terrain.heightAt(n.x, n.y);
    if (hh > bh) { bh = hh; best = n; }
  }
  return best;
}
export function nearestNode(g, layer, x, y) {
  let best = null, bd = Infinity;
  for (const n of g.nodes.values()) {
    const d = (n.x - x) ** 2 + (n.y - y) ** 2;
    if (d < bd && g.edgesAt(n.id).some((e) => g.layerOf(e) === layer)) { bd = d; best = n; }
  }
  return best;
}

/** Gravity pipes that run uphill (by more than UPHILL_SLACK when they follow the ground): they need a pumping station. Map id -> metres uphill. */
export function uphillPipes(g, terrain) {
  const out = new Map();
  for (const e of g.edges.values()) {
    if (!PIPE_TYPES[e.type]?.gravity) continue;
    const { climb } = pipeLine(g, terrain, e, e.slope ? 5 : 12);
    if (climb > (e.slope ? CLIMB : UPHILL_SLACK)) out.set(e.id, climb);
  }
  return out;
}

/** Ends of gravity networks: nodes that pipes flow into but none flow out of. Returns [{ node, layer }]. */
export function flowSinks(g) {
  const inn = new Map(), out = new Set();
  for (const e of g.edges.values()) {
    if (!PIPE_TYPES[e.type]?.gravity) continue;
    out.add(e.a);
    if (!inn.has(e.b)) inn.set(e.b, g.layerOf(e));
  }
  const sinks = [];
  for (const [id, layer] of inn) if (!out.has(id)) sinks.push({ node: g.nodes.get(id), layer });
  return sinks;
}

/**
 * Manholes on sewers and storm drains (at every junction and end, and every `spacing` metres between) and
 * hydrants on water mains. Returns { manholes: [{x,y,type}], hydrants: [{x,y}] }.
 */
export function fittings(g, spacing = 70, hydrantSpacing = 90) {
  const manholes = [], hydrants = [];
  const seen = new Set();
  for (const e of g.edges.values()) {
    const t = e.type;
    if (t === 'culvert' || t === 'aqueduct' || t === 'mine') continue;
    const pts = roadGeometry(g, e), L = polylineLength(pts);
    if (t === 'water') {
      const n = Math.floor(L / hydrantSpacing);
      for (let k = 1; k <= n; k++) { const p = pointAlong(pts, (L * k) / (n + 1)); hydrants.push({ x: p.x, y: p.y }); }
      continue;
    }
    for (const nid of [e.a, e.b]) if (!seen.has(nid)) { seen.add(nid); const n = g.nodes.get(nid); manholes.push({ x: n.x, y: n.y, type: t }); }
    const n = Math.floor(L / spacing);
    for (let k = 1; k <= n; k++) { const p = pointAlong(pts, (L * k) / (n + 1)); manholes.push({ x: p.x, y: p.y, type: t }); }
  }
  return { manholes, hydrants };
}

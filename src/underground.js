// Underground networks: water mains, sewers, storm drains, culverts and aqueducts, and mine tunnels (see mines.js).
// They live in their own RoadGraph (doc.underground) with PIPE_TYPES, so they snap, join, split and erase like roads
// but never join roads or each other's networks. Gravity networks carry flow from edge.a to edge.b.
import { RoadGraph, roadGeometry, evenSlope } from './roads.js?v=2.8.0';
import { MAT } from './terrain.js?v=2.8.0';
import { polylineLength, pointAlong, chaikin, dist } from './geom.js?v=2.8.0';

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
const LAY_ON = { water: ['street', 'avenue'], sewer: ['street', 'avenue'], storm: ['street', 'avenue', 'highway'] };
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
 * outlets: node ids. Returns the number of edges reversed.
 */
export function orientFlow(g, terrain, layer, outlets) {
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
    if (e.a !== node) { reverseEdge(e); reversed++; } // flow leaves `node` towards its parent
  }
  for (const e of edges) {
    if (treeEdges.has(e.id)) continue;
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

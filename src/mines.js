// Mines: shafts, tunnels and ore deposits.
// A mineshaft is a place of category 'mineshaft' with an optional depth. Mine tunnels are edges of type 'mine' in
// doc.underground; each depth is a layer of its own, so levels cross without meeting and only shafts link them. Joined
// tunnels form a level, which is flat however the ground above it rises. A sloped tunnel has slope: the depth at each of its
// points. It links what its ends touch: levels, shafts and other slopes; depth 0 is an entrance at the surface. Ore deposits are reservoirs of type 'ore'.
import { roadGeometry, evenSlope } from './roads.js?v=2.10.1';
import { pipeDepth, endDepth, lineWith } from './underground.js?v=2.10.1';
import { densify, closestOnPolyline, polylineLength, bbox, dist } from './geom.js?v=2.10.1';
import { RESERVOIR_TYPES, isShaft, insideReservoir, topLevel, reservoirHeight } from './reservoirs.js?v=2.10.1';

const SHAFT_DEPTH = 60, SUMP = 5, SHAFT_TOL = 3, TUNNEL_H = 3, COVER = 5;

const isTunnel = (e) => e.type === 'mine', isLevel = (e) => isTunnel(e) && !e.slope;
const mid = (a, b) => [(a.x + b.x) / 2, (a.y + b.y) / 2, Math.hypot(b.x - a.x, b.y - a.y)];

/**
 * Everything the mines of a map have to say:
 * levels: [{ edges, lines, depth, z, length, shafts, wet, wetLength, ore }] - z is the height of the floor in metres, wet the
 *   stretches under the water table of an aquifer, ore a Map of deposit -> metres of tunnel in it, shafts the joined
 *   shafts, access whether a shaft or slope leads there.
 * slopes: [{ edge, pts (with depth and z), z: [start, end], drop, grade (its steepest part), length, ends: [{ depth, surface, level, shaft, slope }], wet, wetLength, ore, access,
 *   open }] - ends say what each end touches, open is true when it comes out of the ground on the way.
 * shafts: Map place -> { depth, z, levels: [{ level or slope, depth, reached }], water, ore } - water is the depth of the water
 *   table when the shaft goes below it (else null), ore the deposits it passes through.
 */
export function mineReport(doc) {
  const g = doc.underground, T = doc.terrain, places = doc.places.filter(isShaft);
  const levels = groupLevels(g), slopes = [...g.edges.values()].filter((e) => isTunnel(e) && e.slope).map((edge) => ({ edge, pts: lineWith(g, edge, edge.slope).map((p) => ({ x: p.x, y: p.y, depth: p.v })), wet: [], wetLength: 0, ore: new Map(), access: false, open: false })), shafts = new Map();
  if (!levels.length && !slopes.length && !places.length) return { levels, slopes, shafts };
  const bodies = (doc.reservoirs || []).filter((r) => RESERVOIR_TYPES[r.type]?.natural).map((r) => { const top = topLevel(T, r); return { r, top, floor: top - reservoirHeight(r), box: bbox(r.pts) }; });
  const over = (b, x, y) => x >= b.box.minX && x <= b.box.maxX && y >= b.box.minY && y <= b.box.maxY && insideReservoir(b.r, x, y);
  /** Note what a line of tunnel runs through; floor(i) is the height of its floor after point i. */
  const survey = (into, pts, floor) => {
    let run = null;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [x, y, L] = mid(pts[i], pts[i + 1]), z = floor(i) + TUNNEL_H / 2;
      let wet = false;
      for (const q of bodies) if (z < q.top && z > q.floor && over(q, x, y)) { if (q.r.type === 'aquifer') wet = true; else into.ore.set(q.r, (into.ore.get(q.r) || 0) + L); }
      if (wet) { if (!run) into.wet.push(run = [pts[i]]); run.push(pts[i + 1]); into.wetLength += L; } else run = null;
    }
  };
  for (const lv of levels) {
    lv.shafts = places.filter((p) => lv.lines.some((pts) => closestOnPolyline(p.x, p.y, pts).d2 <= SHAFT_TOL * SHAFT_TOL));
    let lowest = Infinity;
    for (const pts of lv.lines) for (const p of pts) lowest = Math.min(lowest, T.heightAt(p.x, p.y));
    // The depth counts from the top of its (lowest) shaft, or from the lowest ground above it when it has none
    const from = lv.shafts.length ? Math.min(...lv.shafts.map((p) => T.heightAt(p.x, p.y))) : lowest;
    lv.z = Math.min(from - lv.depth, lowest - COVER);
    for (const pts of lv.lines) survey(lv, pts, () => lv.z);
  }
  for (const sl of slopes) {
    const { edge, pts } = sl, L = sl.length = polylineLength(pts);
    sl.ends = [pts[0], pts[pts.length - 1]].map((p, i) => {
      const depth = endDepth(edge, i), near = (q) => dist(p.x, p.y, q.x, q.y) <= SHAFT_TOL;
      const level = levels.find((lv) => Math.abs(lv.depth - depth) < 0.5 && lv.lines.some((l) => closestOnPolyline(p.x, p.y, l).d2 <= SHAFT_TOL * SHAFT_TOL)) || null;
      const slope = slopes.find((o) => o !== sl && [o.edge.a, o.edge.b].some((id, k) => Math.abs(endDepth(o.edge, k) - depth) < 0.5 && near(g.nodes.get(id)))) || null;
      const shaft = depth ? places.find(near) || null : null;
      return { depth, surface: !depth, level, shaft, slope, z: level ? level.z : T.heightAt(shaft ? shaft.x : p.x, shaft ? shaft.y : p.y) - depth };
    });
    // Depths count from the ground (or shaft top) at the start, shading over to the one at the end
    const [from, to] = sl.ends.map((q) => q.z + q.depth);
    let s = 0;
    pts.forEach((p, i) => { if (i) s += dist(pts[i - 1].x, pts[i - 1].y, p.x, p.y); p.z = from + (to - from) * s / (L || 1) - p.depth; });
    sl.z = sl.ends.map((q) => q.z);
    sl.drop = Math.max(...pts.map((p) => p.z)) - Math.min(...pts.map((p) => p.z));
    sl.grade = Math.max(...pts.slice(1).map((p, i) => Math.abs(p.z - pts[i].z) / (dist(p.x, p.y, pts[i].x, pts[i].y) || 1)));
    survey(sl, pts, (i) => (pts[i].z + pts[i + 1].z) / 2);
    // Out of the ground somewhere other than at its own entrance
    for (let i = 0, sunk = !sl.ends[0].surface, out = false; i < pts.length; i++) {
      const under = pts[i].z + TUNNEL_H < T.heightAt(pts[i].x, pts[i].y);
      if (!under && sunk) out = true;
      if (under) { sunk = true; if (out) sl.open = true; }
      if (i === pts.length - 1 && out && !sl.ends[1].surface) sl.open = true;
    }
  }
  for (let grew = true; grew;) { // everything that can be reached from the surface or a shaft
    grew = false;
    const open = (w) => { if (w && !w.access) w.access = grew = true; };
    for (const lv of levels) if (lv.shafts.length) open(lv);
    for (const sl of slopes) {
      if (sl.ends.some((q) => q.surface || q.shaft || q.level?.access || q.slope?.access)) open(sl);
      if (sl.access) for (const q of sl.ends) { open(q.level); open(q.slope); }
    }
  }
  for (const p of places) {
    const ground = T.heightAt(p.x, p.y), joined = levels.filter((lv) => lv.shafts.includes(p)).map((level) => ({ level, depth: ground - level.z }));
    for (const sl of slopes) for (const q of sl.ends) if (q.shaft === p && !q.level) joined.push({ slope: sl, depth: ground - q.z });
    const depth = p.depth || (joined.length ? Math.ceil(Math.max(...joined.map((q) => q.depth)) + SUMP) : SHAFT_DEPTH), z = ground - depth;
    const under = bodies.filter((q) => z < q.top && over(q, p.x, p.y)), water = under.filter((q) => q.r.type === 'aquifer').map((q) => ground - q.top);
    for (const q of joined) q.reached = q.depth <= depth + 0.5;
    shafts.set(p, { depth, z, levels: joined.sort((a, b) => a.depth - b.depth), water: water.length ? Math.min(...water) : null, ore: under.filter((q) => q.r.type === 'ore').map((q) => q.r) });
  }
  return { levels, slopes, shafts };
}

/** Tunnels of the same depth that are joined to each other. */
function groupLevels(g) {
  const at = new Map(), left = new Map();
  for (const e of g.edges.values()) if (isLevel(e)) {
    left.set(e.id, e);
    for (const id of [e.a, e.b]) { if (!at.has(id)) at.set(id, []); at.get(id).push(e); }
  }
  const out = [];
  while (left.size) {
    const first = left.values().next().value, depth = pipeDepth(first), edges = [], todo = [first];
    left.delete(first.id);
    while (todo.length) {
      const e = todo.pop();
      edges.push(e);
      for (const id of [e.a, e.b]) for (const o of at.get(id)) if (left.has(o.id) && pipeDepth(o) === depth) { left.delete(o.id); todo.push(o); }
    }
    const lines = edges.map((e) => densify(roadGeometry(g, e), 5));
    out.push({ edges, lines, depth, z: 0, length: lines.reduce((s, pts) => s + polylineLength(pts), 0), shafts: [], access: false, wet: [], wetLength: 0, ore: new Map() });
  }
  return out;
}
/** The level a tunnel belongs to. */
export const levelOf = (report, edgeId) => report.levels.find((lv) => lv.edges.some((e) => e.id === edgeId));

export const slopeOf = (report, edgeId) => report.slopes.find((s) => s.edge.id === edgeId);

/** Give a tunnel a slope: a depth for each point, or the first and last. It leaves its level: ends that touch other tunnels stay put and still meet them. */
export function makeSloped(g, id, slope) {
  const e = g.edges.get(id);
  for (const k of ['a', 'b']) if (g.nodeDegree(e[k]) > 1) { const n = g.nodes.get(e[k]); e[k] = g.addNode(n.x, n.y).id; }
  delete e.depth; e.slope = evenSlope(g.edgePoints(e), slope);
  g.version++;
}
/** Make a sloped tunnel level at the depth of its start, joining the tunnels of that depth its ends touch. */
export function makeLevel(g, id) {
  const e = g.edges.get(id);
  e.depth = e.slope[0] || pipeDepth({ type: 'mine' }); delete e.slope;
  let edge = id;
  for (const nid of [e.a, e.b]) {
    const n = g.nodes.get(nid), to = n && g.snapTargetForNode(nid, n.x, n.y, 1);
    if (to) { const made = g.connectNode(nid, to); if (!g.edges.has(edge) && made) edge = g.edgesAt(made.id)[0].id; }
  }
  g.version++;
  return edge;
}
/** Change the depth of a whole level; slopes that end on it follow. */
export function setLevelDepth(report, lv, depth) {
  for (const sl of report.slopes) sl.ends.forEach((q, i) => { if (q.level === lv) sl.edge.slope[i ? sl.edge.slope.length - 1 : 0] = depth; });
  for (const e of lv.edges) e.depth = depth;
}

/** Tunnel ends joined to a shaft. */
export const shaftNodes = (g, p) => [...g.nodes.values()].filter((n) => Math.hypot(n.x - p.x, n.y - p.y) <= SHAFT_TOL && g.edgesAt(n.id).some(isTunnel));

/** What is wrong with the mines, as sentences: shafts that stop short, levels nobody can reach. */
export function mineIssues(report) {
  const out = [], m = (v) => `${Math.round(v)} m`;
  for (const [p, s] of report.shafts) for (const q of s.levels) if (!q.reached) out.push(`mineshaft "${p.name}" (${p.id}) is ${m(s.depth)} deep but a tunnel joins it ${m(q.depth)} down: deepen it, or set "depth":0 to reach every level`);
  for (const lv of report.levels) if (!lv.access) out.push(`the mine tunnels at ${m(lv.depth)} (${lv.edges[0].id}) are joined to no mineshaft or sloped tunnel from the surface, so nobody can reach them`);
  for (const sl of report.slopes) {
    if (!sl.access) out.push(`the sloped tunnel ${sl.edge.id} starts nowhere: join an end to a mineshaft or a level, or give it depth 0 to open at the surface`);
    if (sl.open) out.push(`the sloped tunnel ${sl.edge.id} comes out of the ground on the way: make it deeper there or move it`);
  }
  return out;
}

// Underground reservoirs: drinking water reservoirs, storm tanks, cisterns and aquifers, drawn as outlines.
// Ore deposits (type 'ore', with ore: 'coal' | 'iron' | ...) are kept with them: painted like aquifers, but mined (mines.js).
// Wells are places of category 'well' (with an optional depth) that reach down into an aquifer.
// Reservoirs live in doc.reservoirs: { id, type, pts: [{x,y}], name, depth, height } plus shape: 'circle', cx, cy, r for
// round ones. An aquifer painted with the brush has painted: true and may have holes: [[{x,y}], ...]. depth is the cover over the top and height the inside height, in metres (0 = the type's default).
import { uid, polygonArea, pointInPolygon, bbox, chaikin, closestOnPolyline } from './geom.js?v=2.10.0';
import { waterOutlets, lowestNode, nearestNode, orientFlow, pipeDepth } from './underground.js?v=2.10.0';
import { roadGeometry } from './roads.js?v=2.10.0';

/**
 * layer = the pipe network that can join it, fill = share of the volume that is water. natural = a body of
 * groundwater or ore: soft outline, painted with the brush, and no pipe joins it directly.
 */
export const RESERVOIR_TYPES = {
  drinking:  { label: 'Drinking water', layer: 'water', depth: 2,  height: 5,  fill: 1,   color: '#1f6fd1', night: '#5aa2ff' },
  stormtank: { label: 'Storm tank',     layer: 'storm', depth: 4,  height: 8,  fill: 1,   color: '#0d9aa5', night: '#3fd0d8' },
  cistern:   { label: 'Cistern',        layer: 'water', depth: 1,  height: 3,  fill: 1,   color: '#7a5ac8', night: '#b79cff' },
  aquifer:   { label: 'Aquifer',        layer: 'water', depth: 15, height: 10, fill: 0.2, color: '#3a86b8', night: '#7cc4ee', natural: true },
  ore:       { label: 'Ore deposit',    layer: null,    depth: 50, height: 20, fill: 1,   color: '#8a5a2b', night: '#d9a066', natural: true },
};
/** The types that hold water, without ore deposits. */
export const WATER_STORES = Object.fromEntries(Object.entries(RESERVOIR_TYPES).filter(([k]) => k !== 'ore'));
/** What an ore deposit can hold; density in tonnes per cubic metre. */
export const ORES = {
  coal:   { label: 'Coal',       density: 1.4, color: '#4a4a52', night: '#a9a9b8' },
  iron:   { label: 'Iron ore',   density: 3.5, color: '#a8442c', night: '#ef8468' },
  copper: { label: 'Copper ore', density: 2.8, color: '#2f8a6a', night: '#62cfa6' },
  gold:   { label: 'Gold ore',   density: 2.7, color: '#b08a10', night: '#f0cb4a' },
  salt:   { label: 'Rock salt',  density: 2.2, color: '#b0648c', night: '#eaa3c8' },
};
/** How close (metres) a pipe end must be to a reservoir's wall to count as joined to it. */
const WALL_TOL = 1.5;

export const reservoirDepth = (r) => r.depth || RESERVOIR_TYPES[r.type]?.depth || 2;
export const reservoirHeight = (r) => r.height || RESERVOIR_TYPES[r.type]?.height || 4;
export const reservoirColor = (r, style) => { const t = (r.type === 'ore' && ORES[r.ore]) || RESERVOIR_TYPES[r.type]; return (style === 'night' ? t?.night : t?.color) || '#888'; };
/** What it is, for a reservoir without a name. */
export const reservoirLabel = (r) => (r.type === 'ore' ? ORES[r.ore]?.label : null) || RESERVOIR_TYPES[r.type].label;

/** Outline as drawn: the corners, rounded off for natural water bodies given by a few corners (not painted ones). */
export function reservoirShape(r) {
  return RESERVOIR_TYPES[r.type]?.natural && r.shape !== 'circle' && !r.painted ? chaikin(r.pts, 2, true) : r.pts;
}
/** The outline followed by any holes. */
export const reservoirRings = (r) => [reservoirShape(r), ...(r.holes || [])];
const inRings = (x, y, rings) => pointInPolygon(x, y, rings[0]) && !rings.slice(1).some((h) => pointInPolygon(x, y, h));
export const insideReservoir = (r, x, y) => inRings(x, y, reservoirRings(r));
/** Squared distance to the nearest wall, holes included. */
export const wallDistance2 = (r, x, y) => Math.min(...reservoirRings(r).map((s) => closestOnPolyline(x, y, [...s, s[0]]).d2));
export function moveReservoir(r, dx, dy) {
  for (const ring of [r.pts, ...(r.holes || [])]) for (const q of ring) { q.x += dx; q.y += dy; }
  if (r.shape === 'circle') { r.cx += dx; r.cy += dy; }
}
export const reservoirArea = (r) => reservoirRings(r).reduce((sum, s, i) => sum + Math.abs(polygonArea(s)) * (i ? -1 : 1), 0);
/** Water it can hold, in cubic metres. An aquifer holds water only in the pores of the rock. */
export const reservoirCapacity = (r) => reservoirArea(r) * reservoirHeight(r) * (RESERVOIR_TYPES[r.type]?.fill ?? 1);

export function formatVolume(v) {
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)} million m³`;
  const step = v >= 1000 ? 100 : v >= 100 ? 10 : 1;
  return `${(Math.round(v / step) * step).toLocaleString('en-US')} m³`;
}

/** Rock in an ore deposit, in tonnes. */
export const oreTonnes = (r) => reservoirCapacity(r) * (ORES[r.ore]?.density || 2.5);
export function formatTonnes(t) {
  if (t >= 1e6) return `${(t / 1e6).toFixed(t >= 1e7 ? 0 : 1)} million t`;
  return `${(t >= 1e4 ? Math.round(t / 1000) * 1000 : Math.round(t / 10) * 10).toLocaleString('en-US')} t`;
}
/** How much it holds: water by volume, ore by weight. */
export const reservoirAmount = (r) => (r.type === 'ore' ? formatTonnes(oreTonnes(r)) : formatVolume(reservoirCapacity(r)));

export function circlePoints(cx, cy, r) {
  const n = Math.max(16, Math.min(72, Math.round(r * 1.5))), pts = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r }); }
  return pts;
}

/** Lowest ground (metres) over the reservoir, so its flat top can be covered everywhere. */
export function lowestGround(T, r) {
  const rings = reservoirRings(r), shape = rings[0], b = bbox(shape);
  let lo = Infinity;
  for (const p of shape) lo = Math.min(lo, T.heightAt(p.x, p.y));
  const step = Math.max(4, Math.max(b.maxX - b.minX, b.maxY - b.minY) / 24);
  for (let x = b.minX + step / 2; x < b.maxX; x += step) for (let y = b.minY + step / 2; y < b.maxY; y += step) if (inRings(x, y, rings)) lo = Math.min(lo, T.heightAt(x, y));
  return lo;
}

/** A point well inside the outline for its label: the centroid, or the middle of the widest span when that is outside. */
export function labelPoint(shape, holes = []) {
  let A = 0, cx = 0, cy = 0;
  const o = shape[0]; // relative to a corner, for accuracy far from the origin
  for (let i = 0; i < shape.length; i++) {
    const px = shape[i].x - o.x, py = shape[i].y - o.y, q = shape[(i + 1) % shape.length], qx = q.x - o.x, qy = q.y - o.y, k = px * qy - qx * py;
    A += k; cx += (px + qx) * k; cy += (py + qy) * k;
  }
  if (Math.abs(A) > 1e-9) { const c = { x: o.x + cx / (3 * A), y: o.y + cy / (3 * A) }; if (inRings(c.x, c.y, [shape, ...holes])) return c; }
  const b = bbox(shape);
  let best = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }, bw = 0;
  for (let k = 1; k < 8; k++) {
    const y = b.minY + ((b.maxY - b.minY) * k) / 8, xs = [];
    for (const s of [shape, ...holes]) for (let i = 0; i < s.length; i++) { const p = s[i], q = s[(i + 1) % s.length]; if ((p.y > y) !== (q.y > y)) xs.push(p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y)); }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > bw) { bw = xs[i + 1] - xs[i]; best = { x: (xs[i] + xs[i + 1]) / 2, y }; }
  }
  return best;
}

/** Nearest point on a reservoir's outline. */
function wallPoint(r, x, y) { const s = reservoirShape(r); return closestOnPolyline(x, y, [...s, s[0]]); }

/** Where a pipe end of `layer` near a reservoir's wall should go: { x, y, id }, or null when none is within reach. */
export function snapToReservoir(list, layer, x, y, reach) {
  let best = null;
  for (const r of list || []) {
    const t = RESERVOIR_TYPES[r.type];
    if (!t || t.natural || t.layer !== layer) continue;
    const c = wallPoint(r, x, y);
    if (c && c.d2 <= reach * reach && (!best || c.d2 < best.d2)) best = { x: c.x, y: c.y, id: r.id, d2: c.d2 };
  }
  return best;
}

/**
 * Nodes of the pipe graph joined to a reservoir: drawn pipes of its network that meet its wall or end inside it.
 * Laid street pipes only pass over a reservoir, so they count only through a drawn pipe.
 */
export function connectedNodes(g, r) {
  if (!RESERVOIR_TYPES[r.type] || RESERVOIR_TYPES[r.type].natural) return [];
  const layer = RESERVOIR_TYPES[r.type].layer, shape = reservoirShape(r), b = bbox(shape), out = [];
  for (const n of g.nodes.values()) {
    if (n.x < b.minX - WALL_TOL || n.x > b.maxX + WALL_TOL || n.y < b.minY - WALL_TOL || n.y > b.maxY + WALL_TOL) continue;
    const es = g.edgesAt(n.id);
    if (!es.some((e) => !e.auto && g.layerOf(e) === layer)) continue;
    const onWall = closestOnPolyline(n.x, n.y, [...shape, shape[0]]).d2 <= WALL_TOL * WALL_TOL;
    if (onWall || (es.length === 1 && pointInPolygon(n.x, n.y, shape))) out.push(n);
  }
  return out;
}

/** After a reservoir changed shape, pull the pipe ends that were joined to it (node ids) back onto its wall. */
export function reattach(g, ids, r) {
  const joined = new Set(connectedNodes(g, r).map((n) => n.id));
  for (const id of ids) {
    const n = g.nodes.get(id);
    if (!n || joined.has(id)) continue;
    const c = wallPoint(r, n.x, n.y);
    g.moveNode(id, c.x, c.y);
  }
}

// ---------- wells ----------
const DEFAULT_WELL_DEPTH = 30;
export const isWell = (p) => p?.category === 'well';
export const isShaft = (p) => p?.category === 'mineshaft';
/** Height (metres) of a reservoir's flat top; for an aquifer this is the water table. */
export const topLevel = (T, r) => lowestGround(T, r) - reservoirDepth(r);
/**
 * What a well finds below it: { depth, aquifer, waterDepth, reaches }. Without a depth of its own a well goes far
 * enough into the aquifer under it. waterDepth is how far down the water table is at the well.
 */
export function wellInfo(doc, p) {
  const T = doc.terrain, ground = T.heightAt(p.x, p.y);
  let aquifer = null, waterDepth = Infinity;
  for (const r of doc.reservoirs || []) {
    if (r.type !== 'aquifer' || !insideReservoir(r, p.x, p.y)) continue;
    const d = ground - topLevel(T, r);
    if (d < waterDepth) { waterDepth = d; aquifer = r; }
  }
  if (!aquifer) return { depth: p.depth || DEFAULT_WELL_DEPTH, aquifer: null, waterDepth: null, reaches: false };
  const depth = p.depth || Math.ceil(waterDepth + reservoirHeight(aquifer) * 0.6);
  return { depth, aquifer, waterDepth, reaches: depth > waterDepth };
}
/** Water pipe nodes joined to a well. */
export const wellNodes = (g, p) => [...g.nodes.values()].filter((n) => Math.hypot(n.x - p.x, n.y - p.y) <= WALL_TOL && g.edgesAt(n.id).some((e) => g.layerOf(e) === 'water'));

/** Where a pipe end should go, unless a pipe (`near`, from RoadGraph.nearest) is closer still. */
export function snapToWaterFirst(doc, layer, x, y, reach, near) {
  const to = snapToWater(doc, layer, x, y, reach);
  return to && (!near || to.d2 < near.d2 || (near.x - to.x) ** 2 + (near.y - to.y) ** 2 < 0.25) ? to : null;
}
/**
 * Where a pipe end should go: a well within reach (water pipes), else a reservoir's wall, else null. Mine tunnels go to a
 * mineshaft, else a level tunnel to the end of a slope at its depth, and a slope to any
 * level or slope end (giving its `depth`).
 */
export function snapToWater(doc, layer, x, y, reach) {
  let best = null;
  const wanted = layer === 'water' ? isWell : layer.startsWith('mine') ? isShaft : null;
  if (wanted) for (const p of doc.places) {
    if (!wanted(p)) continue;
    const d2 = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d2 <= reach * reach && (!best || d2 < best.d2)) best = { x: p.x, y: p.y, id: p.id, d2 };
  }
  return best || (layer.startsWith('mine') ? snapToTunnel(doc.underground, layer, x, y, reach) : snapToReservoir(doc.reservoirs, layer, x, y, reach));
}

/** The tunnel a tunnel end should go to, one at the depth `want` before any other. end: it is the end of a slope. */
export function snapToTunnel(g, layer, x, y, reach, want = null) {
  const sloped = layer.startsWith('mine~'), depth = +layer.slice(5), own = layer.slice(5);
  let best = null;
  const offer = (px, py, id, d, end) => {
    const d2 = (px - x) ** 2 + (py - y) ** 2, fits = Math.abs(d - want) < 0.5;
    if (d2 <= reach * reach && (!best || (fits !== best.fits ? fits : d2 < best.d2))) best = { x: px, y: py, id, d2, depth: d, end, fits };
  };
  for (const e of g.edges.values()) {
    if (e.type !== 'mine' || e.id === own) continue;
    if (sloped && !e.slope) { const c = closestOnPolyline(x, y, roadGeometry(g, e)); offer(c.x, c.y, e.id, pipeDepth(e), false); }
    if (e.slope) [e.a, e.b].forEach((id, i) => { const d = e.slope[i ? e.slope.length - 1 : 0], n = g.nodes.get(id); if (sloped || Math.abs(d - depth) < 0.5) offer(n.x, n.y, e.id, d, true); });
  }
  return best;
}

/** Where storm drains should flow: nodes by the water and pipes joined to storm tanks, else the lowest node. */
export function stormOutlets(doc) {
  const g = doc.underground, T = doc.terrain;
  const outs = new Set(waterOutlets(g, T, doc.roads, 'storm'));
  for (const r of doc.reservoirs || []) if (r.type === 'stormtank') for (const n of connectedNodes(g, r)) outs.add(n.id);
  if (outs.size) return [...outs];
  const lo = lowestNode(g, T, 'storm');
  return lo ? [lo.id] : [];
}

/** True when the map already has somewhere for the water mains to draw from. */
export const hasWaterSource = (doc) => doc.places.some((p) => ['waterworks', 'watertower', 'reservoir', 'well'].includes(p.category)) || (doc.reservoirs || []).some((r) => RESERVOIR_TYPES[r.type]?.layer === 'water' && !RESERVOIR_TYPES[r.type].natural);

/** Where sewers should flow: the sewage works, or else the lowest sewer by the water, where one is added with addPlant. */
export function sewerOutlet(doc, addPlant) {
  const g = doc.underground, T = doc.terrain;
  const plant = doc.places.find((p) => p.category === 'sewage');
  if (plant) return { node: nearestNode(g, 'sewer', plant.x, plant.y), added: false };
  const shore = waterOutlets(g, T, doc.roads, 'sewer'), ids = shore.length ? shore : [...g.nodes.keys()];
  // away from a water tower if it can be (on flat ground the lowest and highest point are the same)
  const towers = doc.places.filter((p) => p.category === 'watertower'), clear = (id) => { const n = g.nodes.get(id); return towers.every((p) => Math.hypot(n.x - p.x, n.y - p.y) > 60); };
  const node = lowestNode(g, T, 'sewer', ids.filter(clear)) || lowestNode(g, T, 'sewer', ids);
  if (node && addPlant) { doc.places.push({ id: uid('p'), x: node.x, y: node.y, name: 'Sewage works', category: 'sewage' }); return { node, added: true }; }
  return { node, added: false };
}

/**
 * After laying networks: point sewers at the sewage works and storm drains at the water, and give water mains a
 * water tower if the map has no source. keep(e) marks pipes whose flow stays as it is. Returns the names of places added.
 */
export function serveNetworks(doc, kinds, keep = null) {
  const g = doc.underground, T = doc.terrain, added = [];
  if (kinds.includes('sewer')) { const o = sewerOutlet(doc, true); if (o.added) added.push('Sewage works'); if (o.node) orientFlow(g, T, 'sewer', [o.node.id], keep); }
  if (kinds.includes('storm')) orientFlow(g, T, 'storm', stormOutlets(doc), keep);
  if (kinds.includes('water') && !hasWaterSource(doc)) {
    // the highest water main, away from the sewage works (on flat ground both would pick the same spot)
    const works = doc.places.filter((p) => p.category === 'sewage'), clear = (n) => works.every((p) => Math.hypot(n.x - p.x, n.y - p.y) > 60);
    let hi = null, best = -Infinity;
    for (const n of g.nodes.values()) {
      if (!g.edgesAt(n.id).some((e) => g.layerOf(e) === 'water')) continue;
      const h = T.heightAt(n.x, n.y) + (clear(n) ? 1e6 : 0);
      if (h > best) { best = h; hi = n; }
    }
    if (hi) { doc.places.push({ id: uid('p'), x: hi.x, y: hi.y, name: 'Water tower', category: 'watertower' }); added.push('Water tower'); }
  }
  return added;
}

// ---------- saving ----------
const r2 = (v) => +(+v).toFixed(2);
const ringOut = (ring) => ring.map((p) => [r2(p.x), r2(p.y)]), ringIn = (ring) => ring.map(([x, y]) => ({ x, y }));
const isRing = (v) => Array.isArray(v) && v.length >= 3 && v.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
export const reservoirsToJSON = (list) => list.map((r) => ({
  id: r.id, type: r.type, ...(r.type === 'ore' ? { ore: r.ore } : {}), name: r.name || '', pts: ringOut(r.pts),
  ...(r.painted ? { painted: true } : {}), ...(r.holes?.length ? { holes: r.holes.map(ringOut) } : {}),
  ...(r.depth ? { depth: r.depth } : {}), ...(r.height ? { height: r.height } : {}),
  ...(r.shape === 'circle' ? { shape: 'circle', cx: r2(r.cx), cy: r2(r.cy), r: r2(r.r) } : {}),
}));
export function reservoirsFromJSON(j) {
  if (!Array.isArray(j)) return [];
  const pos = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  return j.filter((r) => r && RESERVOIR_TYPES[r.type] && isRing(r.pts)).map((r) => ({
    id: r.id || uid('r'), type: r.type, ...(r.type === 'ore' ? { ore: ORES[r.ore] ? r.ore : 'coal' } : {}), name: String(r.name || ''), pts: ringIn(r.pts), depth: pos(r.depth), height: pos(r.height),
    ...(r.painted && RESERVOIR_TYPES[r.type].natural ? { painted: true, ...(Array.isArray(r.holes) && r.holes.some(isRing) ? { holes: r.holes.filter(isRing).map(ringIn) } : {}) } : {}),
    ...(r.shape === 'circle' && pos(r.r) && Number.isFinite(r.cx) && Number.isFinite(r.cy) ? { shape: 'circle', cx: r.cx, cy: r.cy, r: r.r } : {}),
  }));
}

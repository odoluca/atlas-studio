#!/usr/bin/env node
// Atlas Studio command line: create and edit .atlas map files without the browser.
// Made so AI agents (and scripts) can build maps; every result is printed as JSON.
//
//   node scripts/atlas.mjs <map.atlas> <command> ['{"json":"args"}']
//   node scripts/atlas.mjs <map.atlas> batch <commands.json | ->     (a JSON array of {"cmd": ..., ...args})
//   node scripts/atlas.mjs help
//
// Coordinates are metres: x grows east, y grows SOUTH (as on screen). Heights are metres; sea level starts at 0.
// The file is written only if every command succeeds. See docs/atlas-format.md.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { newDoc, serialize, deserialize } from '../src/state.js?v=2.10.1';
import { MAT, MAT_NAMES, CELL, TILE } from '../src/terrain.js?v=2.10.1';
import { ROAD_TYPES } from '../src/roads.js?v=2.10.1';
import { PIPE_TYPES, WATER_PIPES, LAY_ON, layAlong, removeAlong, layUnderStreets, orientFlow, uphillPipes, openPipes } from '../src/underground.js?v=2.10.1';
import { RESERVOIR_TYPES, WATER_STORES, ORES, oreTonnes, isShaft, reservoirArea, reservoirCapacity, reservoirDepth, reservoirHeight, circlePoints, connectedNodes, reattach, snapToWaterFirst, stormOutlets, sewerOutlet, serveNetworks, isWell, wellInfo, wellNodes } from '../src/reservoirs.js?v=2.10.1';
import { BrushStroke } from '../src/brush.js?v=2.10.1';
import { mineReport, levelOf, slopeOf, mineIssues } from '../src/mines.js?v=2.10.1';
import { PLACE_CATEGORIES, LABEL_KINDS, STYLES } from '../src/styles.js?v=2.10.1';
import { generateBuildings, BUILDING_STYLES } from '../src/buildings.js?v=2.10.1';
import { uid, densify, polylineLength, pointInPolygon, polygonArea, bbox, dist } from '../src/geom.js?v=2.10.1';

class UsageError extends Error {}
const fail = (msg) => { throw new UsageError(msg); };
const round = (v, d = 1) => +(+v).toFixed(d);

// ---------- argument helpers ----------
const num = (a, k, def) => {
  const v = a[k] ?? def;
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`"${k}" must be a number`);
  return v;
};
const points = (a, k = 'pts', min = 2) => {
  const v = a[k];
  if (!Array.isArray(v) || v.length < min) fail(`"${k}" must be a list of at least ${min} points, like [[0,0],[100,0]]`);
  return v.map((p, i) => {
    const x = Array.isArray(p) ? p[0] : p?.x, y = Array.isArray(p) ? p[1] : p?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) fail(`point ${i} of "${k}" is not [x, y]`);
    return { x, y };
  });
};
const oneOf = (v, table, what) => {
  if (!(v in table)) fail(`unknown ${what} "${v}". Use one of: ${Object.keys(table).join(', ')}`);
  return v;
};
const material = (name) => {
  const i = MAT_NAMES.findIndex((m) => m.toLowerCase() === String(name).toLowerCase());
  if (i < 0) fail(`unknown material "${name}". Use one of: ${MAT_NAMES.map((m) => m.toLowerCase()).join(', ')}`);
  return i;
};
/** Find features by "id", or by "name" (all matches). */
function pick(list, a, what, key = 'name') {
  if (a.id) { const f = list.find((x) => x.id === a.id); if (!f) fail(`no ${what} with id "${a.id}"`); return [f]; }
  const n = a[key] ?? a.name;
  if (n) { const fs = list.filter((x) => (x[key] || '').toLowerCase() === String(n).toLowerCase()); if (!fs.length) fail(`no ${what} named "${n}"`); return fs; }
  fail(`give "id" or "${key}"`);
}
const edgeOut = (g, e) => {
  const pts = g.edgePoints(e);
  return { id: e.id, type: e.type, ...(e.name ? { name: e.name } : {}), length: round(polylineLength(pts)), from: [round(pts[0].x), round(pts[0].y)], to: [round(pts.at(-1).x), round(pts.at(-1).y)], ...(e.bridge ? { bridge: true } : {}), ...(e.tunnel ? { tunnel: true } : {}), ...(e.depth ? { depth: e.depth } : {}), ...(e.auto ? { laid: true } : {}) };
};

/** Corners of a rectangle w × d centred on x,y, turned by "angle" degrees. */
function rectangle(a, defW, defD) {
  const x = num(a, 'x'), y = num(a, 'y'), w = num(a, 'w', defW) / 2, d = num(a, 'd', defD) / 2, t = num(a, 'angle', 0) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  return [[-w, -d], [w, -d], [w, d], [-w, d]].map(([u, v]) => ({ x: round(x + u * c - v * s, 2), y: round(y + u * s + v * c, 2) }));
}

/** Lay a stroke of brush stamps along a path, or one stamp at x,y. */
function stamps(a) {
  const r = num(a, 'r');
  if (r <= 0 || r > 2000) fail('"r" must be between 0 and 2000 metres');
  if (a.pts) return { r, at: densify(points(a, 'pts', 1), Math.max(CELL, r / 3)) };
  return { r, at: [{ x: num(a, 'x'), y: num(a, 'y') }] };
}
function fillPolygon(T, poly, fn) {
  const b = bbox(poly);
  let n = 0;
  for (let cy = Math.floor(b.minY / CELL); cy <= Math.floor(b.maxY / CELL); cy++) {
    for (let cx = Math.floor(b.minX / CELL); cx <= Math.floor(b.maxX / CELL); cx++) {
      if (!pointInPolygon((cx + 0.5) * CELL, (cy + 0.5) * CELL, poly)) continue;
      const t = T.getTile(Math.floor(cx / TILE), Math.floor(cy / TILE), true);
      fn(t, (cy - t.ty * TILE) * TILE + (cx - t.tx * TILE)); n++;
    }
  }
  T.version++;
  return n;
}

/** Depth or height in metres; 0 means the type's default. */
/** The "lay" argument of add-road: which networks to lay under the road. */
const layKinds = (a) => { const k = a.lay ?? []; if (!Array.isArray(k) || k.some((v) => !LAY_ON[v])) fail('give a list of water, sewer and storm'); return k; };
const metres = (a, k, max) => { const v = num(a, k, 0); if (v < 0 || v > max) fail(`"${k}" must be between 0 and ${max} metres (0 = default)`); return v; };
const reservoirOut = (doc, r) => ({
  id: r.id, type: r.type, ...(r.type === 'ore' ? { ore: r.ore } : {}), ...(r.name ? { name: r.name } : {}), area: Math.round(reservoirArea(r)), depth: reservoirDepth(r), height: reservoirHeight(r),
  ...(r.type === 'ore' ? { tonnes: Math.round(oreTonnes(r)), tunnelMetres: Math.round([mineReport(doc)].flatMap((m) => [...m.levels, ...m.slopes]).reduce((s, w) => s + (w.ore.get(r) || 0), 0)) } : { capacity: Math.round(reservoirCapacity(r)) }),
  ...(r.type === 'ore' ? {} : RESERVOIR_TYPES[r.type].natural ? { wells: doc.places.filter((p) => isWell(p) && wellInfo(doc, p).reaches && wellInfo(doc, p).aquifer === r).length } : { pipesJoined: connectedNodes(doc.underground, r).length }),
  bounds: Object.fromEntries(Object.entries(bbox(r.pts)).map(([k, v]) => [k, round(v)])),
});
const wellOut = (doc, p) => {
  const w = wellInfo(doc, p);
  return { id: p.id, ...(p.name ? { name: p.name } : {}), x: round(p.x), y: round(p.y), depth: w.depth, reachesWater: w.reaches, ...(w.aquifer ? { aquifer: w.aquifer.id, waterTableDepth: round(w.waterDepth) } : {}), pipesJoined: wellNodes(doc.underground, p).length };
};
const shaftOut = (p, s) => ({ id: p.id, ...(p.name ? { name: p.name } : {}), x: round(p.x), y: round(p.y), depth: s.depth, levels: s.levels.map((q) => ({ depth: round(q.depth), reached: q.reached })), ore: s.ore.map((r) => r.id), needsPumps: s.water !== null });
const runsThrough = (w) => ({ reachable: w.access, ore: [...w.ore].map(([r, L]) => ({ id: r.id, ore: r.ore, metres: Math.round(L) })), metresNeedingPumps: Math.round(w.wetLength) });
const levelOut = (lv) => ({ depth: lv.depth, edges: lv.edges.map((e) => e.id), metres: Math.round(lv.length), shafts: lv.shafts.map((p) => p.id), ...runsThrough(lv) });
const slopeOut = (sl) => ({ edge: sl.edge.id, metres: Math.round(sl.length), drop: round(sl.drop), steepest: round(sl.grade, 2), ends: sl.ends.map((q) => ({ depth: q.depth, joins: q.surface ? 'surface' : q.level ? 'level' : q.shaft ? q.shaft.id : q.slope ? q.slope.edge.id : null })), ...runsThrough(sl) });
/** A brush stroke of the paint commands. */
function paintNatural(doc, a, types, props) {
  const r = num(a, 'r'), path = a.pts ? points(a, 'pts', 1) : [{ x: num(a, 'x'), y: num(a, 'y') }];
  if (r < 5 || r > 2000) fail('"r" must be between 5 and 2000 metres');
  const stroke = new BrushStroke(doc, { erase: !!a.erase, types, props: { ...props, name: String(a.name || ''), depth: metres(a, 'depth', 1000), height: metres(a, 'height', 500) } });
  for (const p of path) stroke.to(p.x, p.y, r);
  return stroke.parts.map((q) => reservoirOut(doc, q));
}
function autoBuildings(doc) {
  if (!doc.settings.autoBuildings) return doc.frozenBuildings || [];
  const ra = doc.roads.roundabouts().map(({ node, r, width }) => ({ pts: Array.from({ length: 16 }, (_, i) => ({ x: node.x + Math.cos(i / 16 * 2 * Math.PI) * (r + width / 2 + 2), y: node.y + Math.sin(i / 16 * 2 * Math.PI) * (r + width / 2 + 2) })) }));
  return generateBuildings(doc.roads, doc.terrain, doc.settings, [...doc.buildings, ...ra]);
}

/** The depths of a line from "depths" (one for each point) or "endDepth", or null when it has one depth. */
function slopeArg(a, depth, max) {
  if (a.endDepth === undefined && !a.depths) return null;
  const slope = a.depths || [depth, num(a, 'endDepth')];
  if (a.depths && (!Array.isArray(a.depths) || a.depths.length !== a.pts?.length)) fail('"depths" needs one depth for each point in "pts"');
  if (slope.some((v) => !(v >= 0 && v <= max))) fail(`depths must be between 0 and ${max} metres`);
  return slope;
}
/** Draw a pipe or mine tunnel; ends go to a well, reservoir or mineshaft within reach. */
function addLine(doc, a, type, depth, slope = null) {
  const snap = a.snap ?? 12, pts = points(a), g = doc.underground, layer = slope && type === 'mine' ? `${type}~` : g.layerOfType(type, depth);
  const [pinStart, pinEnd] = [pts[0], pts[pts.length - 1]].map((p) => {
    const to = snapToWaterFirst(doc, layer, p.x, p.y, snap, g.nearest(p.x, p.y, snap, null, layer));
    if (to) { p.x = to.x; p.y = to.y; }
    return !!to;
  });
  const edges = g.addRoad(pts, { type, name: a.name || '', ...(slope ? { slope } : depth ? { depth } : {}) }, { snap, pinStart, pinEnd });
  if (!edges.length) fail(type === 'mine' ? 'tunnel too short' : 'pipe too short');
  return edges;
}

// ---------- commands ----------
const COMMANDS = {
  info: {
    help: 'Summary of the map: size, terrain, every road, place, label, pipe network and building counts. {"roads":false} leaves out the road list.',
    run(doc, a) {
      const T = doc.terrain;
      let lo = Infinity, hi = -Infinity; const mats = new Array(MAT_NAMES.length).fill(0);
      for (const t of T.tiles.values()) for (let i = 0; i < t.h.length; i++) { lo = Math.min(lo, t.h[i]); hi = Math.max(hi, t.h[i]); mats[t.m[i]]++; }
      const tb = T.bounds?.(), rb = doc.roads.bounds?.();
      const mines = mineReport(doc), pipes = {}; for (const e of doc.underground.edges.values()) if (e.type !== 'mine') pipes[e.type] = (pipes[e.type] || 0) + 1;
      return {
        name: doc.name, style: doc.settings.style, seaLevel: T.seaLevel,
        terrain: T.tiles.size ? { minHeight: round(lo), maxHeight: round(hi), bounds: tb && { minX: tb.minX, minY: tb.minY, maxX: tb.maxX, maxY: tb.maxY }, areaHectares: Object.fromEntries(MAT_NAMES.map((m, i) => [m.toLowerCase(), round(mats[i] * CELL * CELL / 1e4)]).filter(([k, v]) => v && k !== 'land')) } : 'flat and empty (height 0 everywhere)',
        roads: a.roads === false ? doc.roads.edges.size : [...doc.roads.edges.values()].map((e) => edgeOut(doc.roads, e)),
        roadBounds: rb || null,
        roundabouts: doc.roads.roundabouts().map(({ node, r }) => ({ node: node.id, x: round(node.x), y: round(node.y), r })),
        places: doc.places.map((p) => ({ id: p.id, name: p.name, category: p.category, x: round(p.x), y: round(p.y) })),
        labels: doc.labels.map((l) => ({ id: l.id, text: l.text, kind: l.kind, x: round(l.x), y: round(l.y) })),
        pipes: { count: Object.values(pipes).reduce((s, n) => s + n, 0), byType: pipes, needPumping: uphillPipes(doc.underground, T).size },
        reservoirs: doc.reservoirs.filter((r) => r.type !== 'ore').map((r) => reservoirOut(doc, r)),
        wells: doc.places.filter(isWell).map((p) => wellOut(doc, p)),
        mines: { shafts: [...mines.shafts].map(([p, s]) => shaftOut(p, s)), levels: mines.levels.map(levelOut), slopes: mines.slopes.map(slopeOut), ore: doc.reservoirs.filter((r) => r.type === 'ore').map((r) => reservoirOut(doc, r)) },
        buildings: { drawn: doc.buildings.length, automatic: autoBuildings(doc).length },
      };
    },
  },
  ground: {
    help: 'Height (m), material and whether it is water at points. {"x":0,"y":0} or {"pts":[[0,0],[100,50]]}',
    run(doc, a) {
      const T = doc.terrain;
      const at = a.pts ? points(a, 'pts', 1) : [{ x: num(a, 'x'), y: num(a, 'y') }];
      return at.map(({ x, y }) => ({ x, y, height: round(T.heightAt(x, y), 2), material: MAT_NAMES[T.materialAt(x, y)].toLowerCase(), water: T.isWater(x, y) }));
    },
  },
  rename: { help: '{"name":"New name"}', run(doc, a) { if (!a.name) fail('give "name"'); doc.name = String(a.name); return { name: doc.name }; } },
  settings: {
    help: `Change map settings, e.g. {"style":"night","contourInterval":10,"buildingStyle":"dense","buildingDensity":1.2}. Styles: ${Object.keys(STYLES).join(', ')}. Building styles: ${Object.keys(BUILDING_STYLES).join(', ')}.`,
    run(doc, a) {
      for (const [k, v] of Object.entries(a)) {
        if (!(k in doc.settings)) fail(`unknown setting "${k}". Settings: ${Object.keys(doc.settings).join(', ')}`);
        if (typeof v !== typeof doc.settings[k]) fail(`setting "${k}" must be a ${typeof doc.settings[k]}`);
        if (k === 'style') oneOf(v, STYLES, 'style');
        if (k === 'buildingStyle') oneOf(v, BUILDING_STYLES, 'building style');
        doc.settings[k] = v;
      }
      return doc.settings;
    },
  },
  'sea-level': { help: '{"level":2}: ground below this height is sea.', run(doc, a) { doc.terrain.seaLevel = num(a, 'level'); doc.terrain.version++; return { seaLevel: doc.terrain.seaLevel }; } },
  terrain: {
    help: 'Sculpt with a round brush at x,y or along "pts". {"mode":"raise|lower|flatten|smooth|raiseTo","x":0,"y":0,"r":200,"amount":20,"hardness":0.5,"target":0}. raise/lower add or remove "amount" metres at the centre (fading to the edge); flatten moves toward "target" height; raiseTo lifts to "target" (never lowers); smooth evens out bumps. Or change a whole area: {"mode":"raiseTo","polygon":[[x,y],...],"target":3} (raise/lower by "amount", flatten or raiseTo to "target"; the rim is softened).',
    run(doc, a) {
      const mode = a.mode || 'raise';
      if (!['raise', 'lower', 'flatten', 'smooth', 'raiseTo'].includes(mode)) fail('"mode" must be raise, lower, flatten, smooth or raiseTo');
      if (a.polygon) { // a whole area at once, with hard edges
        const poly = points(a, 'polygon', 3), amount = num(a, 'amount', 10), target = num(a, 'target', 0);
        const fn = { raise: (t, i) => { t.h[i] += amount; }, lower: (t, i) => { t.h[i] -= amount; }, flatten: (t, i) => { t.h[i] = target; }, raiseTo: (t, i) => { if (t.h[i] < target) t.h[i] = target; } }[mode] || fail('"smooth" works with a brush (x,y,r or pts), not a polygon');
        const cells = fillPolygon(doc.terrain, poly, fn);
        // soften the rim a little so the area does not end in a cliff
        for (const p of densify([...poly, poly[0]], CELL * 3)) doc.terrain.applyHeight(p.x, p.y, CELL * 3, 0.3, 1, 'smooth');
        return { cells };
      }
      const { r, at } = stamps(a);
      const amount = num(a, 'amount', mode === 'flatten' || mode === 'smooth' ? 1 : 10), hardness = num(a, 'hardness', 0.5), target = num(a, 'target', 0);
      // a stroke should not pile up where stamps overlap: split the amount across the stamps that cover a point
      const per = (mode === 'raise' || mode === 'lower') && at.length > 1 ? amount / Math.max(1, Math.min(at.length, 3)) : amount;
      for (const p of at) doc.terrain.applyHeight(p.x, p.y, r, hardness, per, mode, target);
      return { stamps: at.length, heightAtCentre: round(doc.terrain.heightAt(at[0].x, at[0].y), 2) };
    },
  },
  paint: {
    help: `Paint a ground material: ${MAT_NAMES.map((m) => m.toLowerCase()).join(', ')}. {"material":"park","x":0,"y":0,"r":80}, along a path {"material":"sand","pts":[...],"r":30}, or inside a polygon {"material":"forest","polygon":[[x,y],...]}. Use "land" to erase. Sea comes from height below sea level; "water" paints lakes and ponds at any height.`,
    run(doc, a) {
      const m = material(a.material ?? fail('give "material"'));
      if (a.polygon) return { cells: fillPolygon(doc.terrain, points(a, 'polygon', 3), (t, i) => { t.m[i] = m; }) };
      const { r, at } = stamps(a);
      for (const p of at) doc.terrain.applyMaterial(p.x, p.y, r, m);
      return { stamps: at.length };
    },
  },
  'add-road': {
    help: `Draw a road through points. {"pts":[[x,y],...],"type":"street","name":"Oak Street","zoned":true,"bridge":false,"tunnel":false,"width":0}. Types: ${Object.keys(ROAD_TYPES).join(', ')} (river = a water channel). Ends within 12 m of a road join it, and crossings become junctions. "zoned" (default on for street and avenue) lines the road with automatic buildings. Several points make a curve. "lay":["water","sewer","storm"] lays those pipes under it as well (${Object.entries(LAY_ON).map(([k, ts]) => `${k} under ${ts.join(', ')}`).join('; ')}), joined to the pipes already there; sewers and storm drains then flow as in lay-networks, without turning drawn pipes.`,
    run(doc, a) {
      const type = oneOf(a.type || 'street', ROAD_TYPES, 'road type');
      const pts = points(a), kinds = layKinds(a), made = [];
      if (kinds.length && a.tunnel) fail('pipes are not laid under tunnels: leave out "lay"');
      const edges = doc.roads.addRoad(pts, { type, name: a.name || '', zoned: a.zoned ?? !!ROAD_TYPES[type].zoned, width: a.width || 0, bridge: !!a.bridge, tunnel: !!a.tunnel }, { snap: a.snap ?? 12, made });
      if (!edges.length) fail('road too short, or it starts and ends at the same place');
      const out = { edges: edges.map((e) => e.id), length: round(polylineLength(pts)) };
      if (kinds.length) {
        const pipes = layAlong(doc.underground, made.map((p) => ({ pts: p, type })), kinds);
        Object.assign(out, { pipes: pipes.map((e) => e.id), addedPlaces: pipes.length ? serveNetworks(doc, kinds, (e) => !e.auto) : [] });
      }
      return out;
    },
  },
  'edit-road': {
    help: 'Change roads by {"id"} or {"name"} (all pieces with that name): {"name":"Oak Street","set":{"type":"avenue","name":"Oak Avenue","zoned":true,"bridge":false,"tunnel":false,"width":0}}',
    run(doc, a) {
      const es = pick([...doc.roads.edges.values()], a, 'road');
      const s = a.set || fail('give "set" with the changes');
      for (const [k, v] of Object.entries(s)) {
        if (!['type', 'name', 'zoned', 'bridge', 'tunnel', 'width'].includes(k)) fail(`cannot set "${k}" on a road`);
        if (k === 'type') { oneOf(v, ROAD_TYPES, 'road type'); if (es.some((e) => ROAD_TYPES[e.type].water !== ROAD_TYPES[v].water)) fail('cannot turn a road into a channel or back: remove it and draw it again'); }
      }
      for (const e of es) Object.assign(e, s);
      doc.roads.version++;
      return { changed: es.map((e) => e.id) };
    },
  },
  'remove-road': {
    help: 'Remove roads by {"id"} or {"name"} (every piece with that name). Junctions left with two roads heal back into one road.',
    run(doc, a) { const es = pick([...doc.roads.edges.values()], a, 'road'); for (const e of es) doc.roads.removeEdge(e.id); return { removed: es.map((e) => e.id) }; },
  },
  roundabout: {
    help: '{"x":0,"y":0,"r":14}: turn the junction (three or more roads) nearest to x,y, within 30 m, into a roundabout of radius r. "r":0 removes it.',
    run(doc, a) {
      const n = doc.roads.nearestJunction(num(a, 'x'), num(a, 'y'), 30) || fail('no junction of three or more roads within 30 m');
      const r = num(a, 'r', 14);
      if (r > 0) n.ra = r; else delete n.ra;
      doc.roads.version++;
      return { node: n.id, x: round(n.x), y: round(n.y), r };
    },
  },
  'add-place': {
    help: `A point of interest. {"x":0,"y":0,"name":"St. Anne Hospital","category":"hospital"}. Categories: ${Object.keys(PLACE_CATEGORIES).join(', ')}. In 3D a hospital, police or fire pin inside (or within 35 m of) a building turns that building into the station.`,
    run(doc, a) {
      const p = { id: uid('p'), x: num(a, 'x'), y: num(a, 'y'), name: String(a.name || ''), category: oneOf(a.category || 'landmark', PLACE_CATEGORIES, 'place category') };
      doc.places.push(p);
      return { id: p.id };
    },
  },
  'edit-place': {
    help: 'Change places by {"id"} or {"name"}: {"name":"Bay Café","set":{"x":10,"y":20,"name":"Harbour Café","category":"cafe"}}',
    run(doc, a) {
      const ps = pick(doc.places, a, 'place'), s = a.set || fail('give "set" with the changes');
      for (const k of Object.keys(s)) if (!['x', 'y', 'name', 'category', 'depth'].includes(k)) fail(`cannot set "${k}" on a place`);
      if (s.depth !== undefined) { metres(s, 'depth', 1000); if (ps.some((p) => !['well', 'mineshaft'].includes(s.category || p.category))) fail('only wells and mineshafts have a "depth"'); }
      if (s.category) oneOf(s.category, PLACE_CATEGORIES, 'place category');
      for (const p of ps) Object.assign(p, s);
      return { changed: ps.map((p) => p.id) };
    },
  },
  'remove-place': { help: 'Remove places by {"id"} or {"name"}.', run(doc, a) { const ps = pick(doc.places, a, 'place'); doc.places = doc.places.filter((p) => !ps.includes(p)); return { removed: ps.map((p) => p.id) }; } },
  'add-label': {
    help: `Free text on the map. {"x":0,"y":0,"text":"Westhaven","kind":"city","size":22,"angle":0}. Kinds: ${Object.keys(LABEL_KINDS).join(', ')} (city and district are upper-case; water and park are italic).`,
    run(doc, a) {
      const kind = oneOf(a.kind || 'district', LABEL_KINDS, 'label kind');
      const l = { id: uid('l'), x: num(a, 'x'), y: num(a, 'y'), text: String(a.text || fail('give "text"')), kind, size: num(a, 'size', LABEL_KINDS[kind].size), angle: num(a, 'angle', 0) };
      doc.labels.push(l);
      return { id: l.id };
    },
  },
  'edit-label': {
    help: 'Change labels by {"id"} or {"text"}: {"text":"Westhaven","set":{"text":"West Haven","x":0,"y":0,"kind":"city","size":24,"angle":-10}}',
    run(doc, a) {
      const ls = pick(doc.labels, a, 'label', 'text'), s = a.set || fail('give "set" with the changes');
      for (const k of Object.keys(s)) if (!['x', 'y', 'text', 'kind', 'size', 'angle'].includes(k)) fail(`cannot set "${k}" on a label`);
      if (s.kind) oneOf(s.kind, LABEL_KINDS, 'label kind');
      for (const l of ls) Object.assign(l, s);
      return { changed: ls.map((l) => l.id) };
    },
  },
  'remove-label': { help: 'Remove labels by {"id"} or {"text"}.', run(doc, a) { const ls = pick(doc.labels, a, 'label', 'text'); doc.labels = doc.labels.filter((l) => !ls.includes(l)); return { removed: ls.map((l) => l.id) }; } },
  'add-building': {
    help: 'A drawn building (automatic ones keep out of its way). A footprint {"pts":[[x,y],...],"levels":3,"name":""} or a rectangle {"x":0,"y":0,"w":30,"d":20,"angle":0,"levels":3} centred on x,y, angle in degrees.',
    run(doc, a) {
      const pts = a.pts ? points(a, 'pts', 3) : rectangle(a, 20, 15);
      const b = { id: uid('b'), pts, h: Math.max(1, Math.round(num(a, 'levels', 2))), name: String(a.name || ''), manual: true };
      doc.buildings.push(b);
      return { id: b.id };
    },
  },
  'remove-building': { help: 'Remove drawn buildings by {"id"} or {"name"}.', run(doc, a) { const bs = pick(doc.buildings, a, 'building'); doc.buildings = doc.buildings.filter((b) => !bs.includes(b)); return { removed: bs.map((b) => b.id) }; } },
  'add-pipe': {
    help: `An underground pipe through points. {"pts":[[x,y],...],"type":"sewer","name":"","depth":3}. With one depth it follows the ground. Give "depths" (one for each point) or "endDepth" and it runs straight from point to point, so it can pass under a hill and keep falling; outOfGround lists pipes that then surface. Types: ${Object.entries(WATER_PIPES).map(([k, t]) => `${k} (${t.depth} m deep${t.gravity ? ', flows downhill from first point to last' : ''})`).join(', ')}. Ends join pipes of the same network within 12 m, or a well (water pipes) or the wall of a reservoir of that network when that is closer.`,
    run(doc, a) {
      const type = oneOf(a.type || 'water', WATER_PIPES, 'pipe type');
      const slope = slopeArg(a, num(a, 'depth', 0) || WATER_PIPES[type].depth, 100), edges = addLine(doc, a, type, a.depth ? num(a, 'depth') : 0, slope);
      return { edges: edges.map((e) => e.id), needPumping: [...uphillPipes(doc.underground, doc.terrain).keys()].filter((id) => edges.some((e) => e.id === id)), outOfGround: openPipes(doc.underground, doc.terrain).filter((id) => edges.some((e) => e.id === id)) };
    },
  },
  'remove-pipe': { help: 'Remove pipes (and mine tunnels) by {"id"} or {"name"}, or every laid pipe with {"laid":true}.', run(doc, a) {
    const es = a.laid ? [...doc.underground.edges.values()].filter((e) => e.auto) : pick([...doc.underground.edges.values()], a, 'pipe');
    for (const e of es) doc.underground.removeEdge(e.id, false);
    return { removed: es.length };
  } },
  'add-reservoir': {
    help: `An underground reservoir. An outline {"pts":[[x,y],...]}, a rectangle {"x":0,"y":0,"w":40,"d":25,"angle":0} centred on x,y, or a circle {"x":0,"y":0,"r":20}; plus "type", "name", "depth" (m to its top) and "height" (m inside). Types: ${Object.entries(WATER_STORES).map(([k, t]) => `${k} (${t.depth} m deep, ${t.height} m high, ${t.natural ? 'reached by wells only' : `joins ${t.layer} pipes`})`).join(', ')}. The top of an aquifer is the water table; wells draw from it.`,
    run(doc, a) {
      const type = oneOf(a.type || 'drinking', WATER_STORES, 'reservoir type');
      let pts, circle = {};
      if (a.pts) pts = points(a, 'pts', 3);
      else if (a.r !== undefined) {
        const cx = num(a, 'x'), cy = num(a, 'y'), r = num(a, 'r');
        if (r < 2 || r > 5000) fail('"r" must be between 2 and 5000 metres');
        pts = circlePoints(cx, cy, r); circle = { shape: 'circle', cx, cy, r };
      } else pts = rectangle(a, 40, 25);
      if (Math.abs(polygonArea(pts)) < 4) fail('the reservoir is too small (under 4 square metres)');
      if (polygonArea(pts) < 0) pts.reverse();
      const r = { id: uid('r'), type, name: String(a.name || ''), pts, depth: metres(a, 'depth', 500), height: metres(a, 'height', 500), ...circle };
      doc.reservoirs.push(r);
      return reservoirOut(doc, r);
    },
  },
  'edit-reservoir': {
    help: 'Change reservoirs and ore deposits by {"id"} or {"name"}: {"name":"Hilltop","set":{"name":"","type":"cistern","depth":3,"height":6,"r":25}}. "r" resizes a round one; joined pipes follow. An ore deposit also takes "ore".',
    run(doc, a) {
      const rs = pick(doc.reservoirs, a, 'reservoir'), s = a.set || fail('give "set" with the changes');
      for (const k of Object.keys(s)) if (!['name', 'type', 'depth', 'height', 'r', 'ore'].includes(k)) fail(`cannot set "${k}" on a reservoir`);
      if (s.type !== undefined && rs.some((r) => !!RESERVOIR_TYPES[r.type].natural !== !!RESERVOIR_TYPES[oneOf(s.type, RESERVOIR_TYPES, 'reservoir type')].natural)) fail('an aquifer is natural and the other types are built: remove it and add a new one instead of changing the type');
      if (s.type !== undefined && s.type !== rs[0].type && rs.some((r) => RESERVOIR_TYPES[r.type].natural)) fail('the type of an aquifer or ore deposit cannot be changed');
      if (s.ore !== undefined) { oneOf(s.ore, ORES, 'ore'); if (rs.some((r) => r.type !== 'ore')) fail('only an ore deposit has an "ore"'); }
      for (const k of ['depth', 'height']) if (s[k] !== undefined) metres(s, k, 1000);
      if (s.r !== undefined && (num(s, 'r') < 2 || s.r > 5000 || rs.some((r) => r.shape !== 'circle'))) fail('"r" must be between 2 and 5000 metres, on a round reservoir');
      for (const r of rs) {
        const ends = connectedNodes(doc.underground, r).map((n) => n.id);
        Object.assign(r, s);
        if (s.r !== undefined) { r.pts = circlePoints(r.cx, r.cy, r.r); reattach(doc.underground, ends, r); }
      }
      return { changed: rs.map((r) => reservoirOut(doc, r)) };
    },
  },
  'add-mineshaft': {
    help: 'A mineshaft at {"x":0,"y":0,"name":"","depth":0}. Without "depth" it goes down to the deepest tunnel joined to it (60 m when there is none). Place it before its tunnels. It is a place of category "mineshaft": edit it with edit-place (which also takes "depth") and remove it with remove-place.',
    run(doc, a) {
      const depth = metres(a, 'depth', 2000);
      const p = { id: uid('p'), x: num(a, 'x'), y: num(a, 'y'), name: String(a.name || ''), category: 'mineshaft', ...(depth ? { depth } : {}) };
      doc.places.push(p);
      return shaftOut(p, mineReport(doc).shafts.get(p));
    },
  },
  'add-tunnel': {
    help: `A mine tunnel through points: {"pts":[[x,y],...],"depth":${PIPE_TYPES.mine.depth},"name":""}. "depth" is the level in metres below the top of its shaft; joined tunnels make one flat level. Ends join a mineshaft, or a tunnel of the same depth, within 12 m; tunnels of different depths cross without meeting. Returns the whole level: its ore and the metres that need pumps because they run below a water table. With "endDepth" it slopes evenly from "depth" at the first point to "endDepth" at the last, or give "depths" with one depth for each point: depth 0 opens at the surface, and an end joins a level only at the depth of that level.`,
    run(doc, a) {
      const depth = num(a, 'depth', PIPE_TYPES.mine.depth);
      const slope = slopeArg(a, depth, 2000);
      if (slope) {
        const [e] = addLine(doc, a, 'mine', 0, slope);
        return slopeOut(slopeOf(mineReport(doc), e.id));
      }
      if (depth < 5 || depth > 2000) fail('"depth" must be between 5 and 2000 metres');
      const edges = addLine(doc, a, 'mine', depth);
      return levelOut(levelOf(mineReport(doc), edges[0].id));
    },
  },
  'paint-ore': {
    help: `Paint an ore deposit with a round brush: along {"pts":[[x,y],...]} or one dab at {"x":0,"y":0}, with the brush radius "r" and "ore" (${Object.keys(ORES).join(', ')}); plus "name", "depth" (m to its top, ${RESERVOIR_TYPES.ore.depth} by default) and "height" (its thickness, ${RESERVOIR_TYPES.ore.height}). A stroke that touches a deposit of the same ore extends it. "erase":true cuts deposits back instead. Edit and remove them with edit-reservoir and remove-reservoir.`,
    run(doc, a) { return { deposits: paintNatural(doc, a, ['ore'], { type: 'ore', ore: oneOf(a.ore || 'coal', ORES, 'ore') }) }; },
  },
  'paint-aquifer': {
    help: 'Paint an aquifer with a round brush, for a natural edge: along {"pts":[[x,y],...]} or one dab at {"x":0,"y":0}, with the brush radius "r" in metres. A stroke that touches an aquifer extends it (and joins any others it reaches); elsewhere it starts a new one with "name", "depth" and "height". "erase":true cuts aquifers back instead.',
    run(doc, a) { return { aquifers: paintNatural(doc, a, ['aquifer'], { type: 'aquifer' }) }; },
  },
  'remove-reservoir': { help: 'Remove reservoirs and ore deposits by {"id"} or {"name"}.', run(doc, a) { const rs = pick(doc.reservoirs, a, 'reservoir'); doc.reservoirs = doc.reservoirs.filter((r) => !rs.includes(r)); return { removed: rs.map((r) => r.id) }; } },
  'add-well': {
    help: 'A well at {"x":0,"y":0,"name":"","depth":0}. Without "depth" it goes down into the aquifer below it (30 m when there is none, and then it is dry). It is a place of category "well": edit it with edit-place (which also takes "depth") and remove it with remove-place.',
    run(doc, a) {
      const depth = metres(a, 'depth', 1000);
      const p = { id: uid('p'), x: num(a, 'x'), y: num(a, 'y'), name: String(a.name || ''), category: 'well', ...(depth ? { depth } : {}) };
      doc.places.push(p);
      return wellOut(doc, p);
    },
  },
  'lay-networks': {
    help: 'Lay pipes under every street at once: {"kinds":["water","sewer","storm"]}. Sewers flow to a sewage works (one is added at the lowest point near the shore if the map has none), storm drains to the nearest water, and a water tower is added at the highest point if there is no water source (a water tower, works, well, cistern or drinking water reservoir). Storm drains also flow to storm tanks they are joined to. Laying again replaces earlier laid pipes, never drawn ones.',
    run(doc, a) {
      const kinds = a.kinds || ['water', 'sewer', 'storm'];
      for (const k of kinds) if (!['water', 'sewer', 'storm'].includes(k)) fail('"kinds" can hold water, sewer and storm');
      if (!doc.roads.edges.size) fail('draw some streets first: the networks follow them');
      const g = doc.underground, T = doc.terrain;
      const n = layUnderStreets(doc.roads, g, kinds), added = serveNetworks(doc, kinds);
      return { pipes: n, addedPlaces: added, needPumping: uphillPipes(g, T).size };
    },
  },
  'lay-under-road': {
    help: 'Lay pipes under existing roads, by {"id"} or {"name"} (every piece with that name): {"name":"Oak Street","kinds":["water","sewer","storm"]}. Any road type takes them. Stretches that already have that network are left as they are; the new pipes join the ones they meet, and sewers and storm drains then flow as in lay-networks, without turning drawn pipes.',
    run(doc, a) {
      const es = pick([...doc.roads.edges.values()], a, 'road'), kinds = layKinds({ lay: a.kinds || ['water', 'sewer', 'storm'] });
      const pipes = layAlong(doc.underground, es.map((e) => ({ pts: doc.roads.edgePoints(e), type: null })), kinds);
      return { pipes: pipes.map((e) => e.id), addedPlaces: pipes.length ? serveNetworks(doc, kinds, (e) => !e.auto) : [] };
    },
  },
  'remove-under-road': {
    help: 'Take pipes out from under existing roads, by {"id"} or {"name"}: {"name":"Oak Street","kinds":["sewer"]} (default all three). Laid and drawn pipes alike; a pipe running on past the road is cut at its end.',
    run(doc, a) {
      const es = pick([...doc.roads.edges.values()], a, 'road'), kinds = layKinds({ lay: a.kinds || ['water', 'sewer', 'storm'] });
      return { removed: removeAlong(doc.underground, es.map((e) => ({ pts: doc.roads.edgePoints(e) })), kinds) };
    },
  },
  'set-flow': {
    help: 'Point every sewer at the sewage works, storm drains at the water and aqueducts downhill, reversing pipes as needed. {}',
    run(doc) {
      const g = doc.underground, T = doc.terrain;
      let reversed = 0;
      const o = sewerOutlet(doc, false);
      if (o.node) reversed += orientFlow(g, T, 'sewer', [o.node.id]);
      reversed += orientFlow(g, T, 'storm', stormOutlets(doc));
      reversed += orientFlow(g, T, 'water', []);
      return { reversed, needPumping: uphillPipes(g, T).size };
    },
  },
  check: {
    help: 'Look for problems: unknown categories or types, places in the sea, roads under water without a bridge, pipes that run uphill, wells that stop short of the water table, mineshafts that stop short of their tunnels.',
    run(doc) {
      const T = doc.terrain, issues = [];
      for (const p of doc.places) {
        if (!PLACE_CATEGORIES[p.category]) issues.push(`place "${p.name}" (${p.id}) has unknown category "${p.category}"`);
        if (T.isWater(p.x, p.y) && !['harbor', 'port', 'outfall', 'lighthouse', 'beach', 'landmark'].includes(p.category)) issues.push(`place "${p.name}" (${p.id}) is in the water`);
      }
      for (const l of doc.labels) if (!LABEL_KINDS[l.kind]) issues.push(`label "${l.text}" has unknown kind "${l.kind}"`);
      for (const e of doc.roads.edges.values()) {
        if (!ROAD_TYPES[e.type]) { issues.push(`road ${e.id} has unknown type "${e.type}"`); continue; }
        if (ROAD_TYPES[e.type].water || e.bridge || e.tunnel) continue;
        const pts = densify(doc.roads.edgePoints(e), 10), wet = pts.filter((p) => T.isWater(p.x, p.y)).length;
        if (wet > pts.length * 0.2) issues.push(`road ${e.id}${e.name ? ` "${e.name}"` : ''} runs through water: raise the ground or set "bridge":true`);
      }
      const up = uphillPipes(doc.underground, T);
      if (up.size) issues.push(`${up.size} gravity pipe(s) run uphill and would need pumping: ${[...up].slice(0, 10).map(([id, rise]) => `${id} (rises ${round(rise)} m)`).join(', ')}${up.size > 10 ? ', …' : ''}. Try set-flow; if they stay, the ground really climbs there: add a pumping place, or lower the ground along the pipe`);
      for (const id of openPipes(doc.underground, T)) issues.push(`pipe ${id} comes out of the ground between its points: give it more depth there, or another point`);
      for (const p of doc.places) if (isWell(p)) {
        const w = wellInfo(doc, p);
        if (w.aquifer && !w.reaches) issues.push(`well "${p.name}" (${p.id}) is ${w.depth} m deep but the water table is ${round(w.waterDepth)} m down: deepen it, or set "depth":0 to reach the water`);
        else if (!w.aquifer) issues.push(`well "${p.name}" (${p.id}) has no aquifer below it, so it is dry: add one with add-reservoir "type":"aquifer"`);
      }
      issues.push(...mineIssues(mineReport(doc)));
      for (const n of doc.roads.nodes.values()) if (n.ra && doc.roads.nodeDegree(n.id) < 3) issues.push(`roundabout ${n.id} has fewer than three roads`);
      return { clean: !issues.length, issues };
    },
  },
};
const ALIASES = { 'add-street': 'add-road' };

function runCommand(doc, cmd, args) {
  const c = COMMANDS[ALIASES[cmd] || cmd] || fail(`unknown command "${cmd}". Commands: ${Object.keys(COMMANDS).join(', ')}, new, batch, help`);
  return c.run(doc, args || {});
}

function help() {
  const lines = ['Atlas Studio command line: create and edit .atlas maps.', '',
    '  node scripts/atlas.mjs <map.atlas> new \'{"name":"My Town"}\'   create a map (add "overwrite":true to replace a file)',
    '  node scripts/atlas.mjs <map.atlas> <command> \'{json args}\'    run one command and save',
    '  node scripts/atlas.mjs <map.atlas> batch <file.json | ->       run a JSON list of {"cmd":..., ...args}; saves only if all succeed', '',
    'Coordinates are metres, x east and y SOUTH (down on screen). Heights are metres; the sea is below sea level (0 at first).', '', 'Commands:'];
  for (const [k, c] of Object.entries(COMMANDS)) lines.push(`  ${k.padEnd(16)}${c.help}`);
  return lines.join('\n');
}

function readJSON(text, what) {
  try { return JSON.parse(text); } catch (e) { fail(`${what} is not valid JSON: ${e.message}`); }
}

function main(argv) {
  const [file, cmd, arg] = argv;
  if (!file || file === 'help' || file === '--help' || file === '-h') { console.log(help()); return 0; }
  if (!cmd) fail('give a command after the file name (try: help)');
  let doc;
  if (cmd === 'new') {
    const a = arg ? readJSON(arg, 'the arguments') : {};
    if (existsSync(file) && !a.overwrite) fail(`${file} already exists (add "overwrite":true to replace it)`);
    doc = newDoc(String(a.name || 'Untitled map'));
    write(file, doc);
    console.log(JSON.stringify({ ok: true, created: file, name: doc.name }));
    return 0;
  }
  if (!existsSync(file)) fail(`${file} does not exist (create it with: new)`);
  doc = deserialize(readJSON(readFileSync(file, 'utf8'), file));
  const readOnly = new Set(['info', 'ground', 'check']);
  if (cmd === 'batch') {
    const src = !arg || arg === '-' ? readFileSync(0, 'utf8') : (existsSync(arg) ? readFileSync(arg, 'utf8') : arg);
    const list = readJSON(src, 'the batch');
    if (!Array.isArray(list)) fail('a batch is a JSON array of {"cmd": ..., ...args}');
    const results = [];
    let changed = false;
    list.forEach((step, i) => {
      const { cmd: c, ...args } = step || {};
      try { results.push({ cmd: c, ...wrap(runCommand(doc, c, args)) }); if (!readOnly.has(c)) changed = true; }
      catch (e) { if (e instanceof UsageError) throw new UsageError(`step ${i + 1} (${c}): ${e.message}. Nothing was saved.`); throw e; }
    });
    if (changed) write(file, doc);
    console.log(JSON.stringify({ ok: true, saved: changed, results }, null, 1));
    return 0;
  }
  const result = runCommand(doc, cmd, arg ? readJSON(arg, 'the arguments') : {});
  if (!readOnly.has(cmd)) write(file, doc);
  console.log(JSON.stringify({ ok: true, ...wrap(result) }, null, cmd === 'info' ? 1 : 0));
  return 0;
}
const wrap = (r) => (r && typeof r === 'object' && !Array.isArray(r) ? r : { result: r });
function write(file, doc) { writeFileSync(file, JSON.stringify(serialize(doc))); }

try { process.exitCode = main(process.argv.slice(2)); }
catch (e) {
  console.log(JSON.stringify({ ok: false, error: e instanceof UsageError ? e.message : String(e.stack || e) }));
  process.exitCode = 1;
}



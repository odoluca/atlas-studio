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
import { newDoc, serialize, deserialize } from '../src/state.js?v=2.6.1';
import { MAT, MAT_NAMES, CELL, TILE } from '../src/terrain.js?v=2.6.1';
import { ROAD_TYPES } from '../src/roads.js?v=2.6.1';
import { PIPE_TYPES, layUnderStreets, orientFlow, waterOutlets, lowestNode, highestNode, nearestNode, uphillPipes } from '../src/underground.js?v=2.6.1';
import { PLACE_CATEGORIES, LABEL_KINDS, STYLES } from '../src/styles.js?v=2.6.1';
import { generateBuildings, BUILDING_STYLES } from '../src/buildings.js?v=2.6.1';
import { uid, densify, polylineLength, pointInPolygon, bbox, dist } from '../src/geom.js?v=2.6.1';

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

function sewerOutlet(doc, addPlant) {
  const g = doc.underground, T = doc.terrain;
  const plant = doc.places.find((p) => p.category === 'sewage');
  if (plant) return { node: nearestNode(g, 'sewer', plant.x, plant.y), added: false };
  const shore = waterOutlets(g, T, doc.roads, 'sewer');
  const node = lowestNode(g, T, 'sewer', shore.length ? shore : null);
  if (node && addPlant) { doc.places.push({ id: uid('p'), x: node.x, y: node.y, name: 'Sewage works', category: 'sewage' }); return { node, added: true }; }
  return { node, added: false };
}
function stormOutlets(doc) {
  const g = doc.underground, T = doc.terrain;
  const outs = waterOutlets(g, T, doc.roads, 'storm');
  if (outs.length) return outs;
  const lo = lowestNode(g, T, 'storm');
  return lo ? [lo.id] : [];
}
function autoBuildings(doc) {
  if (!doc.settings.autoBuildings) return doc.frozenBuildings || [];
  const ra = doc.roads.roundabouts().map(({ node, r, width }) => ({ pts: Array.from({ length: 16 }, (_, i) => ({ x: node.x + Math.cos(i / 16 * 2 * Math.PI) * (r + width / 2 + 2), y: node.y + Math.sin(i / 16 * 2 * Math.PI) * (r + width / 2 + 2) })) }));
  return generateBuildings(doc.roads, doc.terrain, doc.settings, [...doc.buildings, ...ra]);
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
      const pipes = {}; for (const e of doc.underground.edges.values()) pipes[e.type] = (pipes[e.type] || 0) + 1;
      return {
        name: doc.name, style: doc.settings.style, seaLevel: T.seaLevel,
        terrain: T.tiles.size ? { minHeight: round(lo), maxHeight: round(hi), bounds: tb && { minX: tb.minX, minY: tb.minY, maxX: tb.maxX, maxY: tb.maxY }, areaHectares: Object.fromEntries(MAT_NAMES.map((m, i) => [m.toLowerCase(), round(mats[i] * CELL * CELL / 1e4)]).filter(([k, v]) => v && k !== 'land')) } : 'flat and empty (height 0 everywhere)',
        roads: a.roads === false ? doc.roads.edges.size : [...doc.roads.edges.values()].map((e) => edgeOut(doc.roads, e)),
        roadBounds: rb || null,
        roundabouts: doc.roads.roundabouts().map(({ node, r }) => ({ node: node.id, x: round(node.x), y: round(node.y), r })),
        places: doc.places.map((p) => ({ id: p.id, name: p.name, category: p.category, x: round(p.x), y: round(p.y) })),
        labels: doc.labels.map((l) => ({ id: l.id, text: l.text, kind: l.kind, x: round(l.x), y: round(l.y) })),
        pipes: { count: doc.underground.edges.size, byType: pipes, needPumping: uphillPipes(doc.underground, T).size },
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
    help: `Draw a road through points. {"pts":[[x,y],...],"type":"street","name":"Oak Street","zoned":true,"bridge":false,"tunnel":false,"width":0}. Types: ${Object.keys(ROAD_TYPES).join(', ')} (river = a water channel). Ends within 12 m of a road join it, and crossings become junctions. "zoned" (default on for street and avenue) lines the road with automatic buildings. Several points make a curve.`,
    run(doc, a) {
      const type = oneOf(a.type || 'street', ROAD_TYPES, 'road type');
      const pts = points(a);
      const edges = doc.roads.addRoad(pts, { type, name: a.name || '', zoned: a.zoned ?? !!ROAD_TYPES[type].zoned, width: a.width || 0, bridge: !!a.bridge, tunnel: !!a.tunnel }, { snap: a.snap ?? 12 });
      if (!edges.length) fail('road too short, or it starts and ends at the same place');
      return { edges: edges.map((e) => e.id), length: round(polylineLength(pts)) };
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
      for (const k of Object.keys(s)) if (!['x', 'y', 'name', 'category'].includes(k)) fail(`cannot set "${k}" on a place`);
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
      let pts;
      if (a.pts) pts = points(a, 'pts', 3);
      else {
        const x = num(a, 'x'), y = num(a, 'y'), w = num(a, 'w', 20) / 2, d = num(a, 'd', 15) / 2, t = num(a, 'angle', 0) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
        pts = [[-w, -d], [w, -d], [w, d], [-w, d]].map(([u, v]) => ({ x: round(x + u * c - v * s, 2), y: round(y + u * s + v * c, 2) }));
      }
      const b = { id: uid('b'), pts, h: Math.max(1, Math.round(num(a, 'levels', 2))), name: String(a.name || ''), manual: true };
      doc.buildings.push(b);
      return { id: b.id };
    },
  },
  'remove-building': { help: 'Remove drawn buildings by {"id"} or {"name"}.', run(doc, a) { const bs = pick(doc.buildings, a, 'building'); doc.buildings = doc.buildings.filter((b) => !bs.includes(b)); return { removed: bs.map((b) => b.id) }; } },
  'add-pipe': {
    help: `An underground pipe through points. {"pts":[[x,y],...],"type":"sewer","name":"","depth":3}. Types: ${Object.entries(PIPE_TYPES).map(([k, t]) => `${k} (${t.depth} m deep${t.gravity ? ', flows downhill from first point to last' : ''})`).join(', ')}. Ends join pipes of the same network within 12 m.`,
    run(doc, a) {
      const type = oneOf(a.type || 'water', PIPE_TYPES, 'pipe type');
      const edges = doc.underground.addRoad(points(a), { type, name: a.name || '', ...(a.depth ? { depth: num(a, 'depth') } : {}) }, { snap: a.snap ?? 12 });
      if (!edges.length) fail('pipe too short');
      return { edges: edges.map((e) => e.id), needPumping: [...uphillPipes(doc.underground, doc.terrain).keys()].filter((id) => edges.some((e) => e.id === id)) };
    },
  },
  'remove-pipe': { help: 'Remove pipes by {"id"} or {"name"}, or every laid pipe with {"laid":true}.', run(doc, a) {
    const es = a.laid ? [...doc.underground.edges.values()].filter((e) => e.auto) : pick([...doc.underground.edges.values()], a, 'pipe');
    for (const e of es) doc.underground.removeEdge(e.id, false);
    return { removed: es.length };
  } },
  'lay-networks': {
    help: 'Lay pipes under every street at once: {"kinds":["water","sewer","storm"]}. Sewers flow to a sewage works (one is added at the lowest point near the shore if the map has none), storm drains to the nearest water, and a water tower is added at the highest point if there is no water source. Laying again replaces earlier laid pipes, never drawn ones.',
    run(doc, a) {
      const kinds = a.kinds || ['water', 'sewer', 'storm'];
      for (const k of kinds) if (!['water', 'sewer', 'storm'].includes(k)) fail('"kinds" can hold water, sewer and storm');
      if (!doc.roads.edges.size) fail('draw some streets first: the networks follow them');
      const g = doc.underground, T = doc.terrain, added = [];
      const n = layUnderStreets(doc.roads, g, kinds);
      if (kinds.includes('sewer')) { const o = sewerOutlet(doc, true); if (o.added) added.push('Sewage works'); if (o.node) orientFlow(g, T, 'sewer', [o.node.id]); }
      if (kinds.includes('storm')) orientFlow(g, T, 'storm', stormOutlets(doc));
      if (kinds.includes('water') && !doc.places.some((p) => ['waterworks', 'watertower', 'reservoir'].includes(p.category))) {
        const hi = highestNode(g, T, 'water');
        if (hi) { doc.places.push({ id: uid('p'), x: hi.x, y: hi.y, name: 'Water tower', category: 'watertower' }); added.push('Water tower'); }
      }
      return { pipes: n, addedPlaces: added, needPumping: uphillPipes(g, T).size };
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
    help: 'Look for problems: unknown categories or types, places in the sea, roads under water without a bridge, pipes that run uphill.',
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



import test from 'node:test';
import assert from 'node:assert/strict';
import { Terrain } from '../src/terrain.js';
import { RoadGraph } from '../src/roads.js';
import { newUnderground, layUnderStreets, orientFlow, uphillPipes, flowSinks, fittings, reverseEdge, waterOutlets } from '../src/underground.js';
import { newDoc, serialize, deserialize } from '../src/state.js';
import { pipeArrays } from '../src/scene3d.js';
import { toGeoJSON, toOSM } from '../src/exporters.js';

/** Ground sloping down towards +x: 0.05 m per metre. */
function slope() {
  const T = new Terrain();
  for (let x = -400; x <= 400; x += 40) for (let y = -200; y <= 200; y += 40) T.applyHeight(x, y, 30, 1, 0, 'raise');
  T.heightAt = (x) => 20 - x * 0.05;
  return T;
}

test('pipes join their own network only', () => {
  const g = newUnderground();
  g.addRoad([{ x: -100, y: 0 }, { x: 100, y: 0 }], { type: 'water' });
  g.addRoad([{ x: 0, y: -100 }, { x: 0, y: 100 }], { type: 'sewer' });
  assert.equal(g.edges.size, 2, 'a sewer crossing a water main makes no junction');
  g.addRoad([{ x: 50, y: -100 }, { x: 50, y: 100 }], { type: 'water' });
  assert.equal([...g.edges.values()].filter((e) => e.type === 'water').length, 4, 'water mains crossing make a junction');
  // storm drains and culverts share a network
  g.addRoad([{ x: -50, y: 200 }, { x: 50, y: 200 }], { type: 'storm' });
  g.addRoad([{ x: 50, y: 200 }, { x: 150, y: 200 }], { type: 'culvert' });
  const ends = [...g.edges.values()].filter((e) => e.type === 'storm' || e.type === 'culvert');
  assert.ok(ends[0].b === ends[1].a || ends[0].a === ends[1].b || ends[0].b === ends[1].b || ends[0].a === ends[1].a);
});

test('laying under streets copies the right roads and keeps drawn pipes', () => {
  const roads = new RoadGraph();
  roads.addRoad([{ x: -200, y: 0 }, { x: 200, y: 0 }], { type: 'street' });
  roads.addRoad([{ x: 0, y: -200 }, { x: 0, y: 200 }], { type: 'avenue' });
  roads.addRoad([{ x: -200, y: 100 }, { x: 200, y: 100 }], { type: 'rail' });
  roads.addRoad([{ x: -200, y: -150 }, { x: 200, y: -150 }], { type: 'highway' });
  const g = newUnderground();
  g.addRoad([{ x: 300, y: 300 }, { x: 400, y: 300 }], { type: 'water', name: 'Hill main' });
  const roadEdges = (types) => [...roads.edges.values()].filter((e) => types.includes(e.type)).length;
  const n = layUnderStreets(roads, g, ['water', 'storm']);
  const count = (t) => [...g.edges.values()].filter((e) => e.type === t && e.auto).length;
  assert.equal(count('water'), roadEdges(['street', 'avenue']));
  assert.equal(count('storm'), roadEdges(['street', 'avenue', 'highway']));
  assert.equal(n, count('water') + count('storm'));
  // laying again replaces, never duplicates, and the drawn main survives
  layUnderStreets(roads, g, ['water']);
  assert.equal(count('water'), roadEdges(['street', 'avenue']));
  assert.ok([...g.edges.values()].some((e) => e.name === 'Hill main' && !e.auto));
});

test('flow is oriented towards the outlet and uphill runs are flagged', () => {
  const T = slope();
  const g = newUnderground();
  // a line of sewer from x=-300 to x=300 drawn uphill (from the low end), with a branch
  g.addRoad([{ x: 300, y: 0 }, { x: 0, y: 0 }], { type: 'sewer' });
  g.addRoad([{ x: 0, y: 0 }, { x: -300, y: 0 }], { type: 'sewer' });
  g.addRoad([{ x: 0, y: 0 }, { x: 0, y: -150 }], { type: 'sewer' });
  assert.ok(uphillPipes(g, T).size >= 1, 'drawn against the slope, they run uphill');
  const outlet = [...g.nodes.values()].find((n) => n.x === 300);
  orientFlow(g, T, 'sewer', [outlet.id]);
  assert.equal(uphillPipes(g, T).size, 0);
  const sinks = flowSinks(g);
  assert.equal(sinks.length, 1);
  assert.equal(sinks[0].node.id, outlet.id);
  // reversing a pipe makes it run uphill again
  const e = [...g.edges.values()].find((x) => g.nodes.get(x.b).x === 300);
  reverseEdge(e);
  assert.ok(uphillPipes(g, T).has(e.id));
});

test('flow survives merging: opposite flows never fuse, same-direction flows keep it', () => {
  const g = newUnderground();
  const a = g.addRoad([{ x: 0, y: 0 }, { x: 100, y: 0 }], { type: 'storm' })[0];
  // continue straight on, flowing the same way: fuses and keeps a → b
  const merged = g.addRoad([{ x: 100, y: 0 }, { x: 200, y: 0 }], { type: 'storm' });
  assert.equal(g.edges.size, 1);
  const e = [...g.edges.values()][0];
  assert.equal(g.nodes.get(e.a).x, 0); assert.equal(g.nodes.get(e.b).x, 200);
  void a; void merged;
  // a pipe flowing back into the same end does not fuse
  g.addRoad([{ x: 300, y: 0 }, { x: 200, y: 0 }], { type: 'storm' });
  assert.equal(g.edges.size, 2);
});

test('storm outlets are found next to water', () => {
  const T = new Terrain();
  T.applyHeight(300, 0, 80, 1, 10, 'lower'); // a bay around x=300
  const roads = new RoadGraph();
  const g = newUnderground();
  g.addRoad([{ x: -200, y: 0 }, { x: 200, y: 0 }], { type: 'storm' });
  const outs = waterOutlets(g, T, roads, 'storm').map((id) => g.nodes.get(id).x);
  assert.deepEqual(outs, [200]);
});

test('manholes on sewers, hydrants on water mains', () => {
  const g = newUnderground();
  g.addRoad([{ x: 0, y: 0 }, { x: 300, y: 0 }], { type: 'sewer' });
  g.addRoad([{ x: 0, y: 50 }, { x: 300, y: 50 }], { type: 'water' });
  const { manholes, hydrants } = fittings(g, 70, 90);
  assert.equal(manholes.length, 2 + 4); // both ends, plus every 70 m along 300 m
  assert.equal(hydrants.length, 3); // every 90 m along 300 m
});

test('underground networks save, load, export and build in 3D', () => {
  const doc = newDoc();
  doc.underground.addRoad([{ x: 0, y: 0 }, { x: 120, y: 0 }], { type: 'sewer', name: 'Main Sewer', depth: 4 });
  doc.underground.addRoad([{ x: 0, y: 20 }, { x: 120, y: 20 }], { type: 'water' });
  const back = deserialize(JSON.parse(JSON.stringify(serialize(doc))));
  assert.equal(back.underground.edges.size, 2);
  const sewer = [...back.underground.edges.values()].find((e) => e.type === 'sewer');
  assert.equal(sewer.name, 'Main Sewer'); assert.equal(sewer.depth, 4);
  assert.ok(back.underground.types.sewer.gravity && back.underground.layerOfType('culvert') === 'storm');
  // a map without pipes stays without the key
  assert.equal('underground' in serialize(newDoc()), false);
  // exports
  const gj = JSON.parse(toGeoJSON(back, []));
  const pipes = gj.features.filter((f) => f.properties.layer === 'underground');
  assert.equal(pipes.length, 2);
  assert.equal(pipes.find((f) => f.properties.kind === 'sewer').properties.substance, 'sewage');
  assert.match(toOSM(back, []), /<tag k="substance" v="sewage"\/>/);
  // 3D tubes sit below the ground
  const { positions, indices } = pipeArrays(back.underground, back.terrain, (h) => h, { x: 0, y: 0 }, () => [1, 0, 0]);
  assert.ok(positions.length > 0 && indices.length > 0);
  for (let i = 1; i < positions.length; i += 3) assert.ok(positions[i] < 0);
});

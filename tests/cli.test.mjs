import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserialize } from '../src/state.js';

const CLI = fileURLToPath(new URL('../scripts/atlas.mjs', import.meta.url));
const run = (...args) => {
  try { return JSON.parse(execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })); }
  catch (e) { return JSON.parse(e.stdout); }
};

test('the command line builds a map that the app can open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-cli-'));
  try {
    const f = join(dir, 'town.atlas');
    assert.equal(run(f, 'new', '{"name":"Cli Town"}').ok, true);
    assert.equal(run(f, 'new', '{"name":"again"}').ok, false, 'never overwrites by accident');
    const batch = [
      { cmd: 'terrain', mode: 'raiseTo', polygon: [[-400, -300], [400, -300], [400, 200], [-400, 200]], target: 4 },
      { cmd: 'terrain', mode: 'lower', x: 0, y: 500, r: 250, amount: 12 },
      { cmd: 'paint', material: 'park', x: 150, y: -150, r: 60 },
      { cmd: 'add-road', type: 'avenue', name: 'Main Avenue', pts: [[-300, 100], [300, 100]] },
      { cmd: 'add-road', name: 'Cross Street', pts: [[0, -200], [0, 100]] },
      { cmd: 'add-road', name: 'Side Street', pts: [[-300, -50], [300, -50]] },
      { cmd: 'roundabout', x: 0, y: -50, r: 15 },
      { cmd: 'add-place', name: 'City Hospital', category: 'hospital', x: -100, y: 0 },
      { cmd: 'add-label', text: 'Cli Town', kind: 'city', x: 0, y: -120 },
      { cmd: 'add-building', x: -100, y: 0, w: 40, d: 25, levels: 4 },
      { cmd: 'add-pipe', type: 'culvert', pts: [[200, -250], [200, 150]] },
      { cmd: 'lay-networks', kinds: ['water', 'sewer'] },
    ];
    const r = run(f, 'batch', JSON.stringify(batch));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.results.length, batch.length);

    const doc = deserialize(JSON.parse(readFileSync(f, 'utf8')));
    assert.equal(doc.name, 'Cli Town');
    assert.ok(Math.abs(doc.terrain.heightAt(0, 0) - 4) < 0.01);
    assert.ok(doc.terrain.isWater(0, 500));
    assert.equal(doc.terrain.materialAt(150, -150), 1); // park
    assert.ok([...doc.roads.edges.values()].some((e) => e.name === 'Main Avenue' && e.type === 'avenue' && e.zoned));
    assert.equal(doc.roads.roundabouts().length, 1);
    assert.deepEqual(doc.places.map((p) => p.category).sort(), ['hospital', 'sewage', 'watertower']);
    assert.equal(doc.labels[0].text, 'Cli Town');
    assert.equal(doc.buildings.length, 1);
    assert.ok([...doc.underground.edges.values()].some((e) => e.type === 'culvert'));
    assert.ok([...doc.underground.edges.values()].some((e) => e.type === 'sewer' && e.auto));

    const info = run(f, 'info');
    assert.equal(info.roundabouts.length, 1);
    assert.ok(info.buildings.automatic > 20, 'zoned streets get automatic buildings');
    assert.equal(run(f, 'check').clean, true);
    const g = run(f, 'ground', '{"x":0,"y":500}');
    assert.equal(g.result[0].water, true);

    // edits by name
    assert.equal(run(f, 'edit-road', '{"name":"Side Street","set":{"name":"Park Lane"}}').ok, true);
    assert.equal(run(f, 'remove-place', '{"name":"city hospital"}').removed.length, 1);
    assert.equal(run(f, 'remove-pipe', '{"laid":true}').removed > 0, true);
    const after = deserialize(JSON.parse(readFileSync(f, 'utf8')));
    assert.ok([...after.roads.edges.values()].some((e) => e.name === 'Park Lane'));
    assert.ok(![...after.underground.edges.values()].some((e) => e.auto));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('mistakes are explained and leave the file untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-cli-'));
  try {
    const f = join(dir, 'm.atlas');
    run(f, 'new', '{}');
    const before = readFileSync(f, 'utf8');
    const bad = run(f, 'add-place', '{"x":0,"y":0,"category":"spaceport"}');
    assert.equal(bad.ok, false);
    assert.match(bad.error, /unknown place category "spaceport".*hospital/);
    const half = run(f, 'batch', JSON.stringify([{ cmd: 'add-place', x: 1, y: 1, category: 'cafe' }, { cmd: 'add-road', pts: [[0, 0]] }]));
    assert.equal(half.ok, false);
    assert.match(half.error, /step 2 \(add-road\).*Nothing was saved/);
    assert.equal(readFileSync(f, 'utf8'), before);
    assert.match(run(f, 'fly').error, /unknown command "fly"/);
    writeFileSync(join(dir, 'x.atlas'), '{"hello":1}');
    assert.equal(run(join(dir, 'x.atlas'), 'info').ok, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

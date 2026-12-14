import test from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK, blockFields, fieldAt, fieldPolygon, fieldsIn, rowSegments, rowRuns } from '../src/fields.js';
import { pointInPolygon } from '../src/geom.js';

const b = { minX: -1500, minY: -1500, maxX: 1500, maxY: 1500 };
const size = (f) => [f.rect.maxX - f.rect.minX, f.rect.maxY - f.rect.minY];

test('fields are squares and rectangles of many sizes that fill each block', () => {
  const fs = fieldsIn(b), areas = fs.map((f) => size(f)[0] * size(f)[1]);
  assert.ok(Math.min(...areas) < 100 * 100 && Math.max(...areas) > 200 * 200, 'sizes vary');
  assert.ok(fs.some((f) => Math.max(...size(f)) / Math.min(...size(f)) < 1.25), 'some are nearly square');
  assert.ok(fs.some((f) => Math.max(...size(f)) / Math.min(...size(f)) > 2), 'some are long rectangles');
  for (const f of fs) {
    assert.ok(Math.min(...size(f)) >= 59.99 && Math.max(...size(f)) <= BLOCK);
    assert.ok(Math.abs(Math.sin(2 * f.angle)) < 1e-9, 'rows run along a side');
  }
  for (const [i, j] of [[0, 0], [3, -2], [-5, 7]]) {
    const area = blockFields(i, j).reduce((s, f) => s + size(f)[0] * size(f)[1], 0);
    assert.ok(Math.abs(area - BLOCK * BLOCK) < 1e-6, 'fields fill their block');
  }
  // block rows are shifted, so field edges do not line up across the whole map
  const xs = new Set(fs.map((f) => Math.round(f.rect.minX)));
  assert.ok(xs.size > 30);
  for (let k = 0; k < 400; k++) {
    const x = Math.sin(k * 12.9898) * 1400, y = Math.cos(k * 78.233) * 1400, f = fieldAt(x, y);
    assert.ok(x >= f.rect.minX && x < f.rect.maxX && y >= f.rect.minY && y < f.rect.maxY, 'a point lies in the field that holds it');
  }
  assert.equal(blockFields(2, 3), blockFields(2, 3));
});

test('rows run along the field, inside its inset outline, broken where they may not go', () => {
  const f = fieldsIn(b).find((g) => Math.min(...size(g)) > 100), inner = fieldPolygon(f, 2.01);
  const { ux, uy, rows } = rowSegments(f, 6, 2);
  assert.ok(rows.length > 10);
  for (const { a, b: e } of rows) {
    const L = Math.hypot(e.x - a.x, e.y - a.y);
    assert.ok(Math.abs(((e.x - a.x) * ux + (e.y - a.y) * uy) / L) > 0.999);
    for (const p of [a, e]) assert.ok(pointInPolygon(p.x + (f.x - p.x) * 1e-3, p.y + (f.y - p.y) * 1e-3, inner));
  }
  const all = rowRuns(f, 6, 5, 2, () => true), half = rowRuns(f, 6, 5, 2, (x) => x < f.x);
  assert.ok(all.length >= rows.length - 1 && all.every((r) => r.length > 1));
  assert.ok(half.flat().every((p) => p.x < f.x) && half.flat().length < all.flat().length);
  assert.equal(fieldPolygon(f, 1000).length, 0);
});

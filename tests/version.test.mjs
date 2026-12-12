import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/version.js';

test('version.json, package.json and src/version.js agree', () => {
  const vj = JSON.parse(readFileSync(new URL('../version.json', import.meta.url), 'utf8')).version;
  const pj = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.equal(vj, APP_VERSION);
  assert.equal(pj, APP_VERSION);
});

test('every module import carries the current version, in src/ and the command line', () => {
  const files = ['../scripts/atlas.mjs', ...['state', 'main', 'roads', 'view3d', 'underground'].map((n) => `../src/${n}.js`)];
  for (const f of files) {
    const s = readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const m of s.matchAll(/from\s+['"]\.{1,2}\/(?:src\/)?[\w-]+\.js(\?v=[^'"]*)?['"]/g)) assert.equal(m[1], `?v=${APP_VERSION}`, `${f}: ${m[0]}`);
  }
});

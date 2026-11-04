#!/usr/bin/env node
// Produce a self-contained, deployable folder.
//
// In the repo the page lives in web/ and imports ../src/. Dropped into a
// subfolder of a site, that would resolve outside the folder, so the build
// flattens the page to the root and rewrites those imports to ./src/.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));
const out = resolve(args.out ?? join(root, 'dist'));

if (out === root) throw new Error('refusing to build into the project root');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

cpSync(join(root, 'src'), join(out, 'src'), { recursive: true });
for (const file of ['index.html', 'styles.css', 'pretrained.json']) {
  try {
    cpSync(join(root, 'web', file), join(out, file));
  } catch (error) {
    if (file === 'pretrained.json') console.warn('no pretrained.json — the page will start from random weights');
    else throw error;
  }
}

const source = readFileSync(join(root, 'web', 'app.js'), 'utf8');
const expected = (source.match(/'\.\.\/src\//g) ?? []).length;
if (expected === 0) {
  throw new Error("web/app.js has no '../src/' imports — the dev layout is broken, or the paths were already flattened");
}
const app = source.replaceAll("'../src/", "'./src/");
if (app.includes('../src/')) throw new Error('an ../src/ reference survived the rewrite');
writeFileSync(join(out, 'app.js'), app);
console.log(`rewrote ${expected} module paths`);

console.log(`built ${out}`);

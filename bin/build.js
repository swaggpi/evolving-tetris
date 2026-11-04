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
// src3d/ imports ../src/, which resolves the same way once both sit side by
// side in the output, so only the page's own paths need rewriting.
cpSync(join(root, 'src3d'), join(out, 'src3d'), { recursive: true });
for (const file of ['index.html', 'styles.css', 'pretrained.json', 'pretrained3d.json']) {
  try {
    cpSync(join(root, 'web', file), join(out, file));
  } catch (error) {
    if (file.startsWith('pretrained')) console.warn(`no ${file} — that mode will start from random weights`);
    else throw error;
  }
}

const source = readFileSync(join(root, 'web', 'app.js'), 'utf8');
const counts = {
  "'../src3d/": (source.match(/'\.\.\/src3d\//g) ?? []).length,
  "'../src/": (source.match(/'\.\.\/src\//g) ?? []).length,
};
for (const [prefix, n] of Object.entries(counts)) {
  if (n === 0) throw new Error(`web/app.js has no ${prefix} imports — the dev layout is broken, or the paths were already flattened`);
}
// src3d first: '../src/' is a prefix of neither, but rewriting in this order
// keeps the intent obvious if the names ever change.
const app = source.replaceAll("'../src3d/", "'./src3d/").replaceAll("'../src/", "'./src/");
if (app.includes('../src')) throw new Error('a ../src reference survived the rewrite');
writeFileSync(join(out, 'app.js'), app);
console.log(`rewrote ${counts["'../src/"]} src and ${counts["'../src3d/"]} src3d module paths`);

console.log(`built ${out}`);

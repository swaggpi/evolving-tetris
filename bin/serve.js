#!/usr/bin/env node
// Static file server for local development. ES-module Web Workers cannot be
// loaded from file://, so the page needs a real origin.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const port = Number(process.env.PORT ?? 8080);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    // Redirect rather than rewrite: the page's relative URLs must resolve
    // against /web/, not against /.
    if (path === '/' || path === '/web') {
      res.writeHead(302, { location: '/web/' }).end();
      return;
    }
    if (path.endsWith('/')) path += 'index.html';
    // Normalise first, then confirm the result is still inside the project.
    const file = resolve(join(root, normalize(path)));
    if (!file.startsWith(root)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, () => console.log(`serving ${root} on http://localhost:${port}`));

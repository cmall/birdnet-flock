#!/usr/bin/env node
/**
 * Local preview of the family site: serves site/ plus the collector's
 * feeds at /bird-feeds, and answers any other path with index.html (the same
 * fallback the web server needs in production).
 *
 *   node bin/flock-dev.js            → http://localhost:4173
 *   BIRD_FEED_DIR=./.bird-feeds PORT=4173 node bin/flock-dev.js
 */
import http from 'node:http';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(root, 'site');
const FEEDS = path.resolve(process.env.BIRD_FEED_DIR || path.join(root, '.bird-feeds'));
const PORT = Number(process.env.PORT || 4173);
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.mp3': 'audio/mpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml'};

/** Resolve a URL path inside a base folder, refusing anything that escapes it. */
function inside(base, rel) {
  const file = path.resolve(base, '.' + path.posix.normalize('/' + rel));
  return file === base || file.startsWith(base + path.sep) ? file : null;
}

http
  .createServer(async (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    const candidates = pathname.startsWith('/bird-feeds/')
      ? [inside(FEEDS, pathname.slice('/bird-feeds/'.length))]
      : [inside(SITE, pathname), path.join(SITE, 'index.html')];
    for (const file of candidates) {
      if (!file) continue;
      try {
        if (!(await fs.stat(file)).isFile()) continue;
        res.writeHead(200, {'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store'});
        res.end(await fs.readFile(file));
        return;
      } catch {
        // try the next candidate
      }
    }
    res.writeHead(404, {'content-type': 'text/plain'});
    res.end('not found');
  })
  .listen(PORT, () => process.stdout.write(`flock preview → http://localhost:${PORT}  (feeds: ${FEEDS})\n`));

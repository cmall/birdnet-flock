/**
 * A small static web server for the family site: the three files in site/, the
 * collector's feeds at /bird-feeds/, and index.html for every other address
 * (page addresses like /garden are drawn by index.html).
 *
 * Used by `birds start` (so a small install needs no separate web server) and
 * by the local preview.
 * @module site-server
 */

import http from 'node:http';
import path from 'node:path';
import {promises as fs} from 'node:fs';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/** Resolve a URL path inside a base folder, refusing anything that escapes it. */
function inside(/** @type {string} */ base, /** @type {string} */ rel) {
  const file = path.resolve(base, '.' + path.posix.normalize('/' + rel));
  return file === base || file.startsWith(base + path.sep) ? file : null;
}

/**
 * @param {{siteDir: string, feedDir: string, cache?: boolean}} options
 *   cache: false sends no-store on everything (the local preview)
 * @returns {http.Server}
 */
export function createSiteServer({siteDir, feedDir, cache = true}) {
  const site = path.resolve(siteDir);
  const feeds = path.resolve(feedDir);
  return http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, {'content-type': 'text/plain', allow: 'GET, HEAD'});
      res.end('method not allowed');
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400, {'content-type': 'text/plain'});
      res.end('bad request');
      return;
    }
    const isFeed = pathname.startsWith('/bird-feeds/');
    const candidates = isFeed
      ? [inside(feeds, pathname.slice('/bird-feeds/'.length))]
      : [pathname === '/' ? null : inside(site, pathname), path.join(site, 'index.html')];
    for (const file of candidates) {
      if (!file) continue;
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile()) continue;
        // Feeds change through the day; clips and pictures of a past day never do.
        const maxAge = !cache ? null : isFeed ? (/\.(mp3|wav|png|jpg|webp)$/.test(file) ? 86400 : 300) : 600;
        res.writeHead(200, {
          'content-type': TYPES[/** @type {keyof typeof TYPES} */ (path.extname(file))] ?? 'application/octet-stream',
          'content-length': stat.size,
          'cache-control': maxAge === null ? 'no-store' : `public, max-age=${maxAge}`,
          'x-content-type-options': 'nosniff',
        });
        if (req.method === 'HEAD') res.end();
        else res.end(await fs.readFile(file));
        return;
      } catch {
        // try the next candidate
      }
    }
    res.writeHead(404, {'content-type': 'text/plain'});
    res.end('not found');
  });
}

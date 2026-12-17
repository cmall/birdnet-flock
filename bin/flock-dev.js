#!/usr/bin/env node
/**
 * Local preview of the family site: serves site/ plus the collector's feeds at
 * /bird-feeds, with nothing cached. It does not run the collector; `birds start`
 * is the one that serves the site and keeps the feeds fresh.
 *
 *   node bin/flock-dev.js            → http://localhost:4173
 *   BIRD_FEED_DIR=./.bird-feeds PORT=4173 node bin/flock-dev.js
 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createSiteServer} from '../src/site-server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FEEDS = path.resolve(process.env.BIRD_FEED_DIR || path.join(root, '.bird-feeds'));
const PORT = Number(process.env.PORT || 4173);

createSiteServer({siteDir: path.join(root, 'site'), feedDir: FEEDS, cache: false})
  .listen(PORT, () => process.stdout.write(`flock preview → http://localhost:${PORT}  (feeds: ${FEEDS})\n`));

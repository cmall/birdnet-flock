/**
 * Object-storage abstraction. The default driver is the local/server filesystem
 * (the assets directory the web server serves at BIRD_ASSET_PUBLIC_BASE_URL).
 * The interface is deliberately S3/R2-shaped so a cloud driver can be dropped in
 * later without touching callers.
 *
 * Keys are versioned and immutable; an existing versioned file is never
 * overwritten.
 * @module assets/storage
 */

import {promises as fs} from 'node:fs';
import path from 'node:path';

/**
 * @typedef {Object} StorageDriver
 * @property {(key: string) => string} publicUrl
 * @property {(key: string) => Promise<boolean>} exists
 * @property {(key: string, body: Buffer|string, opts?: {contentType?: string, immutable?: boolean, overwrite?: boolean}) => Promise<{key: string, url: string}>} put
 * @property {(key: string) => Promise<Buffer|null>} get
 * @property {(prefix: string) => Promise<string[]>} list  names directly under a key prefix
 */

/** Guard against path traversal / absolute keys. @param {string} key */
function assertSafeKey(key) {
  if (typeof key !== 'string' || key.length === 0) throw new Error('storage: empty key');
  if (key.includes('..') || key.startsWith('/') || key.includes('\0') || path.isAbsolute(key)) {
    throw new Error(`storage: unsafe key "${key}"`);
  }
}

/**
 * Build versioned asset keys (spec §9 path scheme).
 * @param {{prefix: string, styleKey: string, styleVersion: number, speciesKey: string, assetVersion: number}} p
 */
export function assetKeys(p) {
  const dir = `${p.prefix}/${p.styleKey}/v${p.styleVersion}/${p.speciesKey}/asset-v${p.assetVersion}`;
  return {
    dir,
    full: `${dir}/bird.webp`,
    left: `${dir}/bird-left.webp`,
    right: `${dir}/bird.webp`,
    thumbnail: `${dir}/thumbnail.webp`,
    metadata: `${dir}/metadata.json`,
  };
}

/**
 * Local filesystem storage driver.
 * @param {{rootDir: string, publicBaseUrl: string}} cfg
 * @returns {StorageDriver}
 */
export function createLocalStorage(cfg) {
  const root = path.resolve(cfg.rootDir);
  const base = cfg.publicBaseUrl.replace(/\/+$/, '');

  return {
    publicUrl(key) {
      assertSafeKey(key);
      // strip a leading storage prefix segment if it matches the public mount name
      return `${base}/${key.split('/').slice(1).join('/')}`;
    },
    async exists(key) {
      assertSafeKey(key);
      try {
        await fs.access(path.join(root, key));
        return true;
      } catch {
        return false;
      }
    },
    async put(key, body, opts = {}) {
      assertSafeKey(key);
      const dest = path.join(root, key);
      if (!opts.overwrite && (opts.immutable ?? true)) {
        try {
          await fs.access(dest);
          // immutable: refuse to overwrite an existing versioned file
          return {key, url: this.publicUrl(key)};
        } catch {
          /* not present — proceed */
        }
      }
      await fs.mkdir(path.dirname(dest), {recursive: true});
      // atomic write via temp + rename
      const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(tmp, body);
      await fs.rename(tmp, dest);
      return {key, url: this.publicUrl(key)};
    },
    async get(key) {
      assertSafeKey(key);
      try {
        return await fs.readFile(path.join(root, key));
      } catch {
        return null;
      }
    },
    async list(prefix) {
      assertSafeKey(prefix);
      try {
        return (await fs.readdir(path.join(root, prefix))).sort();
      } catch {
        return [];
      }
    },
  };
}

/**
 * Factory: currently only local; a bucket driver can be added here keyed on
 * cfg.storageBucket.
 * @param {import('../config.js').BirdConfig} config
 * @returns {StorageDriver}
 */
export function createStorage(config) {
  // Future: if (config.storageBucket) return createR2Storage(config)
  return createLocalStorage({rootDir: config.storageDir, publicBaseUrl: config.publicBaseUrl});
}

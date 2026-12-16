/**
 * Persistent asset-record store + per-species lock.
 *
 * Records live one-file-per-identity, which gives the required uniqueness on
 * (speciesKey, styleKey, styleVersion) for free. Locking uses atomic mkdir (works
 * across processes on one host) with stale-lock recovery, so two concurrent sync
 * runs can never generate the same species twice.
 * @module assets/store
 */

import {promises as fs} from 'node:fs';
import path from 'node:path';

/** @typedef {import('../types.js').BirdAsset} BirdAsset */
/** @typedef {import('../types.js').BirdAssetStatus} BirdAssetStatus */

/** Allowed status transitions (spec §10 workflow). */
const TRANSITIONS = /** @type {Record<BirdAssetStatus, BirdAssetStatus[]>} */ ({
  missing: ['queued'],
  queued: ['generating', 'failed'],
  generating: ['processing', 'failed'],
  processing: ['ready', 'failed'],
  ready: ['queued', 'rejected'], // regeneration / review
  failed: ['queued', 'rejected'],
  rejected: ['queued'],
});

/**
 * @param {BirdAssetStatus} from
 * @param {BirdAssetStatus} to
 * @returns {boolean}
 */
export function canTransition(from, to) {
  if (from === to) return true;
  return (TRANSITIONS[from] ?? []).includes(to);
}

/** @param {{speciesKey:string, styleKey:string, styleVersion:number}} id */
function identityPath(id) {
  return path.join(id.styleKey, `v${id.styleVersion}`, `${id.speciesKey}.json`);
}

/**
 * @param {{rootDir: string, staleLockMs?: number, logger?: import('../logger.js').Logger}} cfg
 */
export function createAssetStore(cfg) {
  const recordsDir = path.join(path.resolve(cfg.rootDir), 'records');
  const locksDir = path.join(path.resolve(cfg.rootDir), 'locks');
  const staleLockMs = cfg.staleLockMs ?? 10 * 60 * 1000;
  const log = cfg.logger;

  /** @param {{speciesKey:string, styleKey:string, styleVersion:number}} id */
  async function get(id) {
    const file = path.join(recordsDir, identityPath(id));
    try {
      return /** @type {BirdAsset} */ (JSON.parse(await fs.readFile(file, 'utf8')));
    } catch {
      return null;
    }
  }

  /**
   * Write a record atomically. Validates the transition when a prior record exists.
   * @param {BirdAsset} asset
   * @param {{allowInvalidTransition?: boolean}} [opts]
   */
  async function save(asset, opts = {}) {
    const file = path.join(recordsDir, identityPath(asset));
    const prev = await get(asset);
    if (prev && !opts.allowInvalidTransition && !canTransition(prev.status, asset.status)) {
      throw new Error(
        `invalid asset transition ${prev.status} -> ${asset.status} for ${asset.speciesKey}`
      );
    }
    asset.updatedAt = new Date().toISOString();
    await fs.mkdir(path.dirname(file), {recursive: true});
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, JSON.stringify(asset, null, 2));
    await fs.rename(tmp, file);
    return asset;
  }

  /** List every record (optionally filtered by style). @param {{styleKey?:string, styleVersion?:number}} [filter] */
  async function list(filter = {}) {
    /** @type {BirdAsset[]} */
    const out = [];
    async function walk(dir) {
      let entries;
      try {
        entries = await fs.readdir(dir, {withFileTypes: true});
      } catch {
        return;
      }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.name.endsWith('.json')) {
          try {
            out.push(JSON.parse(await fs.readFile(p, 'utf8')));
          } catch {
            /* skip corrupt record */
          }
        }
      }
    }
    await walk(recordsDir);
    return out.filter(
      (a) =>
        (!filter.styleKey || a.styleKey === filter.styleKey) &&
        (filter.styleVersion === undefined || a.styleVersion === filter.styleVersion)
    );
  }

  /**
   * Acquire an exclusive lock for a species identity. Returns a release fn, or
   * null if another live holder exists. Recovers stale locks automatically.
   * @param {{speciesKey:string, styleKey:string, styleVersion:number}} id
   * @returns {Promise<null | (() => Promise<void>)>}
   */
  async function acquireLock(id) {
    const lockDir = path.join(locksDir, id.styleKey, `v${id.styleVersion}`, `${id.speciesKey}.lock`);
    const metaFile = path.join(lockDir, 'owner.json');
    // Ensure the parent path exists, then create the lock dir non-recursively so
    // the creation is atomic (fails with EEXIST if another run already holds it).
    await fs.mkdir(path.dirname(lockDir), {recursive: true});
    try {
      await fs.mkdir(lockDir, {recursive: false});
    } catch (err) {
      if (/** @type {any} */ (err)?.code !== 'EEXIST') throw err;
      // Lock exists — check staleness.
      let acquiredAt = 0;
      try {
        const meta = JSON.parse(await fs.readFile(metaFile, 'utf8'));
        acquiredAt = Date.parse(meta.acquiredAt) || 0;
      } catch {
        const st = await fs.stat(lockDir).catch(() => null);
        acquiredAt = st ? st.mtimeMs : 0;
      }
      if (Date.now() - acquiredAt < staleLockMs) {
        return null; // held by a live run
      }
      log?.warn('recovered stale lock', {speciesKey: id.speciesKey, ageMs: Date.now() - acquiredAt});
      // fall through to take it over
    }
    await fs.mkdir(lockDir, {recursive: true}).catch(() => {});
    await fs.writeFile(
      metaFile,
      JSON.stringify({pid: process.pid, acquiredAt: new Date().toISOString()})
    );
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      await fs.rm(lockDir, {recursive: true, force: true}).catch(() => {});
    };
  }

  return {get, save, list, acquireLock, recordsDir, locksDir};
}

/** @typedef {ReturnType<typeof createAssetStore>} AssetStore */

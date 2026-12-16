/**
 * Small JSON-file helpers: atomic writes (temp file + rename) so a crash or a
 * concurrent reader never sees half a file.
 * @module util/json-file
 */

import {promises as fs} from 'node:fs';
import path from 'node:path';

/**
 * @template T
 * @param {string} file
 * @param {T} fallback returned when the file is missing or unreadable
 * @returns {Promise<T>}
 */
export async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * @param {string} file
 * @param {unknown} value
 * @param {{mode?: number}} [opts]
 */
export async function writeJson(file, value, opts = {}) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), {mode: opts.mode});
  await fs.rename(tmp, file);
}

/**
 * Minimal .env loader (no dependency). Loads KEY=VALUE lines into process.env
 * without overriding variables already set in the real environment.
 * @module util/dotenv
 */

import {readFileSync} from 'node:fs';

/** @param {string} filePath */
export function loadDotEnv(filePath) {
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    return false; // no .env is fine
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    } else {
      // Unquoted: a ` # comment` after the value is not part of it (standard
      // dotenv behaviour). Quote a value that really contains " #".
      value = value.startsWith('#') ? '' : value.replace(/\s+#.*$/, '').trim();
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

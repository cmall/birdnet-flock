/**
 * Small deterministic hashing helpers (no crypto dependency needed for
 * non-security uses like colour/seed derivation).
 * @module util/hash
 */

/** FNV-1a 32-bit hash → unsigned int. @param {string} str */
export function hashToInt(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

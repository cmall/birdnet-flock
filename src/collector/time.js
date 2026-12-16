/**
 * Time-zone helpers. BirdNET-Pi stores each detection as a local Date + Time with
 * no zone, so the collector needs the station's IANA zone (from the station list)
 * to turn it into a real instant. Uses Intl only — no date library.
 * @module collector/time
 */

/** @type {Map<string, Intl.DateTimeFormat>} */
const formatters = new Map();

/** @param {string} timeZone */
function formatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True when `timeZone` is an IANA zone this runtime knows. @param {string} timeZone */
export function isValidTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en-CA', {timeZone});
    return true;
  } catch {
    return false;
  }
}

/**
 * Wall-clock fields of an instant in a zone.
 * @param {Date} instant
 * @param {string} timeZone
 */
export function zonedParts(instant, timeZone) {
  /** @type {Record<string, number>} */
  const p = {};
  for (const part of formatter(timeZone).formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return {
    year: p.year ?? 0,
    month: p.month ?? 0,
    day: p.day ?? 0,
    hour: p.hour ?? 0,
    minute: p.minute ?? 0,
    second: p.second ?? 0,
  };
}

/** Zone offset (wall clock minus UTC) in ms at an instant. */
function offsetMs(utcMs, timeZone) {
  const p = zonedParts(new Date(utcMs), timeZone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(utcMs / 1000) * 1000;
}

/**
 * Convert a station-local date + time to an instant.
 * @param {string} date  YYYY-MM-DD
 * @param {string} time  HH:MM[:SS]
 * @param {string} timeZone IANA zone, e.g. America/Vancouver
 * @returns {Date | null} null when the inputs don't parse
 */
export function zonedToUtc(date, time, timeZone) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? ''));
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(time ?? ''));
  if (!d || !t) return null;
  const wall = Date.UTC(+(d[1] ?? 0), +(d[2] ?? 1) - 1, +(d[3] ?? 1), +(t[1] ?? 0), +(t[2] ?? 0), +(t[3] ?? 0));
  if (Number.isNaN(wall)) return null;
  // Two passes so a time just after a DST change lands on the right offset.
  let utc = wall - offsetMs(wall, timeZone);
  utc = wall - offsetMs(utc, timeZone);
  return new Date(utc);
}

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** Local calendar date (YYYY-MM-DD) of an instant in a zone. @param {Date} instant @param {string} timeZone */
export function localDate(instant, timeZone) {
  const p = zonedParts(instant, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Shift a YYYY-MM-DD date by whole days. @param {string} date @param {number} days */
export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

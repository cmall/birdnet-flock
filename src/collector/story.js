/**
 * The little stories the family site tells about a bird or a day, worked out from
 * the dates each species has been heard at a house:
 *
 *   streak     "has visited 41 days running"
 *   returned   "back after five months away; last year it arrived on April 3"
 *   milestone  "that makes 100 different birds"
 *   year       the year in review
 *
 * Pure functions over sorted YYYY-MM-DD strings; the feed writer supplies the dates.
 * @module collector/story
 */

import {addDays} from './time.js';

/** Away this long, a bird counts as having left and come back (a season, not a quiet spell). */
export const AWAY_DAYS = 45;
export const MILESTONES = [10, 25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 400, 500];

const dayNumber = (/** @type {string} */ d) => Math.round(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86400000);
/** Whole days from a to b. @param {string} a @param {string} b */
export const daysBetween = (a, b) => dayNumber(b) - dayNumber(a);

/**
 * How many days in a row, ending on `date`, a species has been heard.
 * @param {string[]} dates sorted ascending, may run past `date`
 * @param {string} date
 */
export function streakEnding(dates, date) {
  let i = dates.lastIndexOf(date);
  if (i === -1) return 0;
  let n = 1;
  for (; i > 0 && dates[i - 1] === addDays(dates[i], -1); i--) n++;
  return n;
}

/**
 * Has this bird come back after a long absence?
 * @param {string[]} dates sorted ascending
 * @param {string} date the day in question, which must be one of the dates
 * @returns {{awayDays: number, lastSeen: string, lastYear: string | null} | null}
 *   lastYear: the day it arrived the year before (the first day it was heard that
 *   year after a similar absence), for "last year it arrived on April 3"
 */
export function returnOn(dates, date) {
  const i = dates.indexOf(date);
  if (i < 1) return null;
  const awayDays = daysBetween(dates[i - 1], date);
  if (awayDays < AWAY_DAYS) return null;
  const year = String(Number(date.slice(0, 4)) - 1);
  let lastYear = null;
  for (let j = 1; j < dates.length && dates[j] < date; j++) {
    if (dates[j].startsWith(year) && daysBetween(dates[j - 1], dates[j]) >= AWAY_DAYS) {
      lastYear = dates[j];
      break;
    }
  }
  return {awayDays, lastSeen: dates[i - 1], lastYear};
}

/**
 * The round number a day's new birds carried the house past, if any.
 * @param {number} before different species heard before the day
 * @param {number} after  ... by the end of it
 */
export function milestoneCrossed(before, after) {
  let hit = null;
  for (const m of MILESTONES) if (before < m && m <= after) hit = m;
  return hit;
}

/**
 * One house's year.
 * @param {Object} o
 * @param {number} o.year
 * @param {{date: string, species: number, detections: number}[]} o.days         every day with birds (any year)
 * @param {Map<string, string[]>} o.speciesDates                                 speciesKey → sorted dates (all time)
 * @param {Map<string, {commonName: string, scientificName: string}>} o.names
 * @param {(scientificName: string) => string} [o.speciesUrl]  where a species' own feed is, so the site can link to its page
 */
export function yearReview({year, days, speciesDates, names, speciesUrl}) {
  const y = String(year);
  const inYear = days.filter((d) => d.date.startsWith(y));
  if (inYear.length === 0) return null;
  /** @type {{speciesKey: string, commonName: string, scientificName: string, days: number, first: string, last: string, isNew: boolean, streak: number}[]} */
  const birds = [];
  for (const [speciesKey, all] of speciesDates) {
    const mine = all.filter((d) => d.startsWith(y));
    if (!mine.length) continue;
    let best = 1, run = 1;
    for (let i = 1; i < mine.length; i++) {
      run = mine[i] === addDays(mine[i - 1], 1) ? run + 1 : 1;
      if (run > best) best = run;
    }
    birds.push({speciesKey, commonName: names.get(speciesKey)?.commonName ?? speciesKey, scientificName: names.get(speciesKey)?.scientificName ?? '',
      days: mine.length, first: mine[0], last: mine[mine.length - 1], isNew: all[0].startsWith(y), streak: best});
  }
  const pick = (/** @type {typeof birds[number] | undefined} */ b, /** @type {Record<string, unknown>} */ extra = {}) =>
    b ? {speciesKey: b.speciesKey, commonName: b.commonName, scientificName: b.scientificName, ...(speciesUrl && b.scientificName ? {speciesUrl: speciesUrl(b.scientificName)} : {}), days: b.days, ...extra} : null;
  const byDays = [...birds].sort((a, b) => b.days - a.days || a.commonName.localeCompare(b.commonName));
  // The rarest visitor: heard on the fewest days; among those, the most recent is the freshest memory.
  const rarest = [...birds].sort((a, b) => a.days - b.days || b.last.localeCompare(a.last))[0];
  const longest = [...birds].sort((a, b) => b.streak - a.streak || b.days - a.days)[0];
  const busiest = [...inYear].sort((a, b) => b.species - a.species || b.detections - a.detections)[0];
  const months = Array.from({length: 12}, (_, m) => {
    const prefix = `${y}-${String(m + 1).padStart(2, '0')}`;
    return {month: m + 1, species: birds.filter((b) => speciesDates.get(b.speciesKey)?.some((d) => d.startsWith(prefix))).length};
  });
  const firstBirds = birds.filter((b) => b.first === inYear[inYear.length - 1].date || b.first === [...inYear].sort((a, b2) => a.date.localeCompare(b2.date))[0].date);
  return {
    year,
    daysWithBirds: inYear.length,
    species: birds.length,
    detections: inYear.reduce((n, d) => n + d.detections, 0),
    newSpecies: birds.filter((b) => b.isNew).length,
    busiestDay: {date: busiest.date, species: busiest.species},
    mostLoyal: pick(byDays[0]),
    rarest: pick(rarest, {date: rarest?.last}),
    longestStreak: longest && longest.streak >= 3 ? pick(longest, {streak: longest.streak}) : null,
    regulars: byDays.slice(0, 5).map((b) => pick(b)),
    newcomers: birds.filter((b) => b.isNew).sort((a, b) => a.first.localeCompare(b.first)).map((b) => pick(b, {date: b.first})),
    firstOfYear: firstBirds.length ? [...firstBirds].sort((a, b) => a.first.localeCompare(b.first))[0].first : null,
    months,
  };
}

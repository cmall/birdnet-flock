/**
 * A bird's habits at one house, worked out from everything the house has heard: the hours
 * and months it comes, when it arrived each year, and which birds it comes with.
 * @module collector/habits
 */

import {AWAY_DAYS, daysBetween} from './story.js';

const COMPANIONS = 4;

/**
 * @param {Object} o
 * @param {{localDate: string, localTime: string}[]} o.detections  this bird's, oldest first
 * @param {string[]} o.listened  every date the house heard any bird
 */
export function habits({detections, listened}) {
  // One bird singing for an hour is one visit to that hour, however many times it was heard.
  const slots = new Set(detections.map((d) => `${d.localDate} ${d.localTime.slice(0, 2)}`));
  const hours = Array.from({length: 24}, () => 0);
  for (const s of slots) hours[Number(s.slice(11))]++;
  const dates = [...new Set(detections.map((d) => d.localDate))].sort();
  const byMonth = (/** @type {string[]} */ list) => {
    const out = Array.from({length: 12}, () => 0);
    for (const d of list) out[Number(d.slice(5, 7)) - 1]++;
    return out;
  };
  // An arrival is the first day after a season away, once the house had been listening for as long.
  /** @type {string[]} */
  const arrivals = [];
  const start = listened.length ? listened.reduce((a, b) => (a < b ? a : b)) : null;
  dates.forEach((date, i) => {
    const since = i ? dates[i - 1] : start;
    if (!since || daysBetween(since, date) < AWAY_DAYS) return;
    // One stray visit is not an arrival: the bird has to be heard again soon after.
    const stayed = dates.slice(i).filter((d) => daysBetween(date, d) <= 30).length >= 3;
    if (stayed) arrivals.push(date);
  });
  return {hours, months: byMonth(dates), listening: byMonth(listened), arrivals: arrivals.slice(-6)};
}

/**
 * Birds heard in the same hours as this one more than chance would have it. A bird that is
 * always around is nobody's companion in particular, so it is how much more often that counts.
 * @param {{slots: number, all: number, others: {speciesKey: string, commonName: string, sciName: string, together: number, total: number}[]}} counts
 */
export function companions({slots, all, others}) {
  if (slots < 12 || !all) return [];
  return others
    .map((o) => ({...o, lift: o.together / slots / (o.total / all)}))
    .filter((o) => o.together >= 5 && o.together / slots >= 0.15 && o.lift >= 1.25)
    .sort((a, b) => b.lift * Math.sqrt(b.together) - a.lift * Math.sqrt(a.together))
    .slice(0, COMPANIONS)
    .map(({speciesKey, commonName, sciName}) => ({speciesKey, commonName, scientificName: sciName}));
}

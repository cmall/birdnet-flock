/**
 * Sunrise and sunset for a place and date, by the standard NOAA solar calculation.
 * Good to a minute or two, which is plenty for "before dawn" and "after dark".
 * Needs no service, so it works for every past day as well as today.
 * @module collector/sun
 */

const rad = (/** @type {number} */ d) => (d * Math.PI) / 180;
const deg = (/** @type {number} */ r) => (r * 180) / Math.PI;

/**
 * @param {string} date YYYY-MM-DD (the local calendar day at the place)
 * @param {number} latitude
 * @param {number} longitude  east positive
 * @returns {{sunrise: Date, sunset: Date} | null} null when the sun does not rise or set that day (polar day or night)
 */
export function sunTimes(date, latitude, longitude) {
  const [y, m, d] = date.split('-').map(Number);
  // Julian day at local noon, near enough: noon UTC shifted by the longitude.
  const jd = Date.UTC(y, m - 1, d, 12) / 86400000 + 2440587.5 - longitude / 360;
  const t = (jd - 2451545) / 36525;
  const l0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const mAnom = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const ecc = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const centre = Math.sin(rad(mAnom)) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(rad(2 * mAnom)) * (0.019993 - 0.000101 * t) + Math.sin(rad(3 * mAnom)) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const lambda = l0 + centre - 0.00569 - 0.00478 * Math.sin(rad(omega));
  const obliq = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(rad(omega));
  const decl = deg(Math.asin(Math.sin(rad(obliq)) * Math.sin(rad(lambda))));
  const vy = Math.tan(rad(obliq / 2)) ** 2;
  const eqTime = 4 * deg(vy * Math.sin(2 * rad(l0)) - 2 * ecc * Math.sin(rad(mAnom)) + 4 * ecc * vy * Math.sin(rad(mAnom)) * Math.cos(2 * rad(l0))
    - 0.5 * vy * vy * Math.sin(4 * rad(l0)) - 1.25 * ecc * ecc * Math.sin(2 * rad(mAnom)));
  // 90.833°: the sun's upper edge on the horizon, allowing for refraction.
  const cosH = Math.cos(rad(90.833)) / (Math.cos(rad(latitude)) * Math.cos(rad(decl))) - Math.tan(rad(latitude)) * Math.tan(rad(decl));
  if (cosH < -1 || cosH > 1) return null;
  const hourAngle = deg(Math.acos(cosH));
  const noonMinutesUtc = 720 - 4 * longitude - eqTime;
  const dayStart = Date.UTC(y, m - 1, d);
  return {sunrise: new Date(dayStart + (noonMinutesUtc - 4 * hourAngle) * 60000), sunset: new Date(dayStart + (noonMinutesUtc + 4 * hourAngle) * 60000)};
}

/** A Date as HH:MM on the clock at a place. @param {Date} at @param {string} timeZone */
export function clockAt(at, timeZone) {
  return new Intl.DateTimeFormat('en-GB', {timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(at);
}

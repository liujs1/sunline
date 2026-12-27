// NOAA Solar Calculator (Meeus, Astronomical Algorithms):
// https://gml.noaa.gov/grad/solcalc/calcdetails.html
// https://gml.noaa.gov/grad/solcalc/main.js
const RAD = Math.PI / 180;
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const BEIJING_OFFSET = 8 * 60;
const J2000 = Date.UTC(2000, 0, 1, 12);

// Solar declination (radians) and equation of time (minutes).
function ephemeris(ms) {
  const t = (ms - J2000) / (36525 * DAY);
  const meanLongitude = (280.46646 + t * (36000.76983 + 0.0003032 * t)) * RAD;
  const anomaly = (357.52911 + t * (35999.05029 - 0.0001537 * t)) * RAD;
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const center =
    (1.914602 - t * (0.004817 + 0.000014 * t)) * Math.sin(anomaly) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * anomaly) +
    0.000289 * Math.sin(3 * anomaly);
  const omega = (125.04 - 1934.136 * t) * RAD;
  const longitude = meanLongitude + (center - 0.00569 - 0.00478 * Math.sin(omega)) * RAD;
  const arcseconds = 21.448 - t * (46.815 + t * (0.00059 - 0.001813 * t));
  const tilt = (23 + 26 / 60 + arcseconds / 3600 + 0.00256 * Math.cos(omega)) * RAD;
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude));

  const y = Math.tan(tilt / 2) ** 2;
  const equation =
    y * Math.sin(2 * meanLongitude) -
    2 * e * Math.sin(anomaly) +
    4 * e * y * Math.sin(anomaly) * Math.cos(2 * meanLongitude) -
    0.5 * y ** 2 * Math.sin(4 * meanLongitude) -
    1.25 * e ** 2 * Math.sin(2 * anomaly);
  return { declination, equationMinutes: (4 * equation) / RAD };
}

/** Degrees clockwise from true north and geometric center altitude (no refraction). */
export function solarPosition(instant, lat, lng) {
  const ms = instant.getTime();
  const { declination, equationMinutes } = ephemeris(ms);
  const utcMinutes = (ms % DAY) / MINUTE;
  const hour = ((utcMinutes + equationMinutes) / 4 + lng - 180) * RAD;
  const phi = lat * RAD;
  const east = -Math.cos(declination) * Math.sin(hour);
  const projection = Math.cos(declination) * Math.cos(hour);
  const north = Math.cos(phi) * Math.sin(declination) - Math.sin(phi) * projection;
  const up = Math.sin(phi) * Math.sin(declination) + Math.cos(phi) * projection;
  return {
    azimuth: (Math.atan2(east, north) / RAD + 360) % 360,
    altitude: Math.atan2(up, Math.hypot(east, north)) / RAD,
  };
}

// Standard flat horizon: 16′ solar radius + 34′ atmospheric refraction.
// https://aa.usno.navy.mil/faq/RST_defs
const RISE_ALTITUDE = -(50 / 60) * RAD;

/** Beijing and vicinity. dateISO is the civil date (YYYY-MM-DD, UTC+8). */
export function sunrise(dateISO, lat, lng) {
  const base = new Date(`${dateISO}T00:00:00Z`);
  if (!Number.isFinite(base.getTime()) || base.toISOString().slice(0, 10) !== dateISO) {
    throw new RangeError('Expected a valid YYYY-MM-DD date');
  }

  // Refine the declination and equation of time at the event itself. In Beijing
  // the UTC offset from this midnight is negative (previous UTC evening).
  const phi = lat * RAD;
  let ms = base.getTime();
  for (let i = 0; i < 3; i++) {
    const { declination, equationMinutes } = ephemeris(ms);
    const cosHour =
      (Math.sin(RISE_ALTITUDE) - Math.sin(phi) * Math.sin(declination)) /
      (Math.cos(phi) * Math.cos(declination));
    const utcMinutes = 720 - 4 * (lng + Math.acos(cosHour) / RAD) - equationMinutes;
    ms = base.getTime() + utcMinutes * MINUTE;
  }
  const instant = new Date(ms);
  const { azimuth } = solarPosition(instant, lat, lng);
  const rounded = new Date((Math.round(ms / MINUTE) + BEIJING_OFFSET) * MINUTE);
  return { azimuth, time: rounded.toISOString().slice(11, 16), instant };
}

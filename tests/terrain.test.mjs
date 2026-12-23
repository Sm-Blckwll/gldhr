import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import { mkdirSync, existsSync, readFileSync } from 'fs';
import {
    terrariumElevation,
    curvatureDropM,
    horizonAngleDeg,
    R_EFF_M,
    EARTH_RADIUS_M,
    REFRACTION_K,
    FLAT_HORIZON_DEG,
    destinationPoint,
    horizonAlongRay,
    profileFromElevation,
    applyTerrainBounds,
    loadHorizonProfile,
    resetTerrainCache,
    bearingsForSunWindows,
    sampleDistancesKm,
    elevationFromTiles,
    lngLatToTile,
    TILE_SIZE
} from '../js/terrain.js';
import { goldenHourBounds } from '../js/sun.js';
import { zonedNoon, formatTime } from '../js/time.js';
import { scoreEvent, skyTeaser, ratingFor } from '../js/weather.js';

const require = createRequire(import.meta.url);
globalThis.SunCalc = require('../suncalc.js');
globalThis.tzlookup = require('../lib/tz-lookup/tz.js');

let passed = 0;
let failed = 0;

function assert(cond, msg) {
    if (cond) {
        passed++;
        return;
    }
    failed++;
    console.error('FAIL:', msg);
}

function assertEqual(actual, expected, msg) {
    assert(Object.is(actual, expected) || actual === expected, `${msg} (got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)})`);
}

function sample(over = {}) {
    return { low: 10, mid: 30, high: 50, vis: 20000, precip: 0, rh: 60, ...over };
}

console.log('Terrarium decode and curvature math');
assertEqual(terrariumElevation(128, 0, 0), 0, 'terrarium sea level');
assertEqual(Math.round(terrariumElevation(128, 100, 0)), 100, 'terrarium 100 m');
assert(Math.abs(R_EFF_M - EARTH_RADIUS_M / (1 - REFRACTION_K)) < 1e-6, 'effective radius uses k=0.13');
const drop10 = curvatureDropM(10000);
assert(drop10 > 6.7 && drop10 < 7.0, `10 km drop with refraction is about 6.8 m (got ${drop10})`);
const flatAngle = horizonAngleDeg(10, 10, 5000);
assert(flatAngle < 0, `flat terrain horizon is slightly negative from curvature (got ${flatAngle})`);
const ridgeAngle = horizonAngleDeg(100, 100 + 2000 * Math.tan(3 * Math.PI / 180), 2000);
assert(Math.abs(ridgeAngle - 3) < 0.05, `2 km 3° ridge reads about 3° (got ${ridgeAngle})`);
const near = sampleDistancesKm();
assert(near[0] <= 0.05 && near[near.length - 1] >= 35, 'samples start close to the pin and reach past 35 km');
assert(near[1] - near[0] < near[near.length - 1] - near[near.length - 2], 'near-pin spacing is finer than far spacing');

console.log('ray tracing on a synthetic ridge');
function ridgeElev(angleDeg, ridgeKm = 2) {
    return (lat, lng, distKm) => {
        if (!distKm) return 120;
        if (distKm + 1e-6 >= ridgeKm) return 120 + distKm * 1000 * Math.tan(angleDeg * Math.PI / 180);
        return 120;
    };
}
const obs = 120 + 1.7;
const ray3 = horizonAlongRay(ridgeElev(3), 46.6, 7.9, 128, obs);
assert(Math.abs(ray3.angle - 3) < 0.15, `synthetic 3° ridge horizon (got ${ray3.angle})`);
const ray8 = horizonAlongRay(ridgeElev(8), 46.6, 7.9, 128, obs);
assert(ray8.angle > 7.5, `synthetic 8° ridge horizon (got ${ray8.angle})`);
const flatRay = horizonAlongRay(() => 12, 51.505, -0.09, 128, 13.7);
assert(flatRay.angle < FLAT_HORIZON_DEG, `flat DEM stays below the open-horizon threshold (got ${flatRay.angle})`);

console.log('London 22 Dec stays 08:05–09:07 and 14:53–15:54 on a flat horizon');
const tz = 'Europe/London';
const noon = zonedNoon(2026, 11, 22, tz);
const times = SunCalc.getTimes(noon, 51.505, -0.09);
const bounds = goldenHourBounds(times, 51.505, -0.09, times.sunrise, times.sunset);
assertEqual(formatTime(bounds.amStart, tz), '08:05', 'astro morning start');
assertEqual(formatTime(bounds.amEnd, tz), '09:07', 'astro morning end');
assertEqual(formatTime(bounds.pmStart, tz), '14:53', 'astro evening start');
assertEqual(formatTime(bounds.pmEnd, tz), '15:54', 'astro evening end');

const londonBearings = bearingsForSunWindows(times.sunrise, times.sunset, 51.505, -0.09);
const flatProfile = profileFromElevation(() => 8, 51.505, -0.09, londonBearings);
assert(flatProfile.available, 'flat profile available');
const flatAdj = applyTerrainBounds({
    sunrise: times.sunrise, sunset: times.sunset,
    amStart: bounds.amStart, amEnd: bounds.amEnd, pmStart: bounds.pmStart, pmEnd: bounds.pmEnd,
    noon: bounds.noon
}, 51.505, -0.09, flatProfile);
assertEqual(formatTime(flatAdj.amStart, tz), '08:05', 'flat terrain keeps morning start');
assertEqual(formatTime(flatAdj.amEnd, tz), '09:07', 'flat terrain keeps morning end');
assertEqual(formatTime(flatAdj.pmStart, tz), '14:53', 'flat terrain keeps evening start');
assertEqual(formatTime(flatAdj.pmEnd, tz), '15:54', 'flat terrain keeps evening end');
assertEqual(flatAdj.am.state, 'open', 'flat morning stays open');
assertEqual(flatAdj.pm.state, 'open', 'flat evening stays open');

console.log('partial ridge shortens golden hour');
const ridge3 = profileFromElevation(ridgeElev(3.2), 51.505, -0.09, londonBearings);
assert(ridge3.available, '3° profile available');
const partAdj = applyTerrainBounds({
    sunrise: times.sunrise, sunset: times.sunset,
    amStart: bounds.amStart, amEnd: bounds.amEnd, pmStart: bounds.pmStart, pmEnd: bounds.pmEnd,
    noon: bounds.noon
}, 51.505, -0.09, ridge3);
assert(partAdj.am.minutes < flatAdj.am.minutes - 4, `3° ridge shortens morning golden hour (${partAdj.am.minutes} vs ${flatAdj.am.minutes})`);
assert(partAdj.pm.minutes < flatAdj.pm.minutes - 4, `3° ridge shortens evening golden hour (${partAdj.pm.minutes} vs ${flatAdj.pm.minutes})`);
assert(partAdj.amStart.getTime() > bounds.amStart.getTime(), 'morning starts later behind a 3° ridge');
assert(partAdj.pmEnd.getTime() < bounds.pmEnd.getTime(), 'evening ends earlier behind a 3° ridge');
assertEqual(partAdj.am.state, 'shortened', '3° morning is shortened');
assertEqual(partAdj.pm.state, 'shortened', '3° evening is shortened');
assert(!partAdj.am.blocked && !partAdj.pm.blocked, '3° ridge does not fully block golden hour');

console.log('deep ridge blocks direct golden hour');
const ridge8 = profileFromElevation(ridgeElev(8), 51.505, -0.09, londonBearings);
const blockAdj = applyTerrainBounds({
    sunrise: times.sunrise, sunset: times.sunset,
    amStart: bounds.amStart, amEnd: bounds.amEnd, pmStart: bounds.pmStart, pmEnd: bounds.pmEnd,
    noon: bounds.noon
}, 51.505, -0.09, ridge8);
assert(blockAdj.am.blocked, '8° ridge blocks morning golden hour');
assert(blockAdj.pm.blocked, '8° ridge blocks evening golden hour');
assertEqual(blockAdj.am.minutes, 0, 'blocked morning has 0 minutes');
assertEqual(blockAdj.pm.minutes, 0, 'blocked evening has 0 minutes');

console.log('missing terrain falls back to astronomical times');
const missing = applyTerrainBounds({
    sunrise: times.sunrise, sunset: times.sunset,
    amStart: bounds.amStart, amEnd: bounds.amEnd, pmStart: bounds.pmStart, pmEnd: bounds.pmEnd,
    noon: bounds.noon
}, 51.505, -0.09, { available: false, reason: 'offline' });
assertEqual(missing.available, false, 'missing profile is unavailable');
assertEqual(formatTime(missing.amStart, tz), '08:05', 'fallback morning start');
assertEqual(formatTime(missing.pmEnd, tz), '15:54', 'fallback evening end');

console.log('tile fetch failure falls back cleanly');
resetTerrainCache();
{
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('offline'); };
    try {
        const profile = await loadHorizonProfile(51.505, -0.09, londonBearings);
        assertEqual(profile.available, false, 'offline tiles mark the profile unavailable');
    } finally {
        globalThis.fetch = originalFetch;
        resetTerrainCache();
    }
}

console.log('score penalties stay smooth and never rate a blocked valley Great');
const openScore = scoreEvent(sample(), 10, 128, 'rise');
const partialScore = scoreEvent(sample(), 10, 128, 'rise', partAdj.am);
const blockedScore = scoreEvent(sample({ low: 5, mid: 20, high: 45, vis: 22000, rh: 55 }), 10, 128, 'rise', blockAdj.am);
assert(partialScore.score < openScore.score, `partial ridge lowers the score (${partialScore.score} < ${openScore.score})`);
assert(partialScore.score > blockedScore.score, 'partial ridge scores above a fully blocked valley');
assert(blockedScore.score < 50, `blocked valley stays below Good (got ${blockedScore.score})`);
assert(ratingFor(blockedScore.score).label !== 'Great' && ratingFor(blockedScore.score).label !== 'Epic', 'blocked valley is never Great or Epic');
assert(/ridge/i.test(blockedScore.detail), `blocked explanation names the ridge: ${blockedScore.detail}`);
assert(/ridge/i.test(partialScore.detail), `shortened explanation names the ridge: ${partialScore.detail}`);
assert(!/%/.test(blockedScore.detail) && !/%/.test(partialScore.detail), 'terrain explanations contain no percentages');
assertEqual(skyTeaser(blockedScore), 'Behind the eastern ridge', 'blocked pill teaser');
assert(/cuts it short|delays/i.test(skyTeaser(partialScore) + partialScore.detail), 'shortened copy mentions the shortened window');

let prev = scoreEvent(sample(), 10, 128, 'rise', { available: true, blocked: false, shortened: false, horizonAngle: 0.2, minutes: 62, astroMinutes: 62 }).score;
let maxDrop = 0;
for (let lost = 1; lost <= 100; lost++) {
    const minutes = 62 * (1 - lost / 100);
    const terrain = {
        available: true,
        blocked: lost >= 100,
        shortened: lost > 8 && lost < 98,
        horizonAngle: 0.55 + lost * 0.054,
        minutes,
        astroMinutes: 62
    };
    const s = scoreEvent(sample(), 10, 128, 'rise', terrain).score;
    const drop = prev - s;
    if (drop > maxDrop) maxDrop = drop;
    assert(s <= prev + 0.01, `terrain penalty is monotonic at ${lost}% lost`);
    prev = s;
}
assert(maxDrop <= 6, `terrain penalty has no harsh cliff (max drop ${maxDrop})`);

console.log('ocean and sparse samples fall back');
const ocean = profileFromElevation(() => 0, 50.0, -4.0, londonBearings);
assert(ocean.available, 'sea-level DEM still produces a profile');
const oceanAdj = applyTerrainBounds({
    sunrise: times.sunrise, sunset: times.sunset,
    amStart: bounds.amStart, amEnd: bounds.amEnd, pmStart: bounds.pmStart, pmEnd: bounds.pmEnd,
    noon: bounds.noon
}, 51.505, -0.09, ocean);
assertEqual(formatTime(oceanAdj.amStart, tz), '08:05', 'ocean horizon keeps London morning start');

const sparse = profileFromElevation(() => NaN, 51.505, -0.09, londonBearings);
assertEqual(sparse.available, false, 'missing DEM samples are unavailable');

function decodeRgb(buf) {
    const elev = new Float32Array(TILE_SIZE * TILE_SIZE);
    for (let i = 0, j = 0; i < elev.length; i++, j += 3) {
        elev[i] = terrariumElevation(buf[j], buf[j + 1], buf[j + 2]);
    }
    return elev;
}

function loadLiveElevFn(cacheDir) {
    mkdirSync(cacheDir, { recursive: true });
    const tiles = new Map();
    const load = (z, x, y) => {
        const key = `${z}/${x}/${y}`;
        if (tiles.has(key)) return tiles.get(key);
        const rgbPath = `${cacheDir}/${z}_${x}_${y}.rgb`;
        if (!existsSync(rgbPath)) {
            const webp = rgbPath + '.webp';
            const curl = spawnSync('curl', ['-fsSL', '-A', 'Mozilla/5.0', `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`, '-o', webp], { encoding: 'utf8' });
            if (curl.status !== 0) {
                tiles.set(key, null);
                return null;
            }
            const ff = spawnSync('ffmpeg', ['-y', '-i', webp, '-f', 'rawvideo', '-pix_fmt', 'rgb24', rgbPath], { encoding: 'utf8' });
            if (ff.status !== 0) {
                tiles.set(key, null);
                return null;
            }
        }
        const buf = readFileSync(rgbPath);
        const tile = buf.length === TILE_SIZE * TILE_SIZE * 3 ? decodeRgb(buf) : null;
        tiles.set(key, tile);
        return tile;
    };
    return (lat, lng, distKm) => {
        const z = !distKm || distKm < 4.2 ? 12 : distKm < 16 ? 11 : 10;
        return elevationFromTiles(load, lat, lng, z);
    };
}

const ffmpegOk = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0;
const curlOk = spawnSync('curl', ['--version'], { encoding: 'utf8' }).status === 0;
if (ffmpegOk && curlOk) {
    console.log('live Mapterhorn DEM: London stays open, Lauterbrunnen and Wasdale block winter sun');
    const elevAt = loadLiveElevFn('/tmp/gldhr-dem-cache');

    const liveLondon = profileFromElevation(elevAt, 51.505, -0.09, londonBearings);
    assert(liveLondon.available, 'live London profile available');
    const liveLondonAdj = applyTerrainBounds({
        sunrise: times.sunrise, sunset: times.sunset,
        amStart: bounds.amStart, amEnd: bounds.amEnd, pmStart: bounds.pmStart, pmEnd: bounds.pmEnd,
        noon: bounds.noon
    }, 51.505, -0.09, liveLondon);
    assertEqual(formatTime(liveLondonAdj.amStart, tz), '08:05', 'live London morning start');
    assertEqual(formatTime(liveLondonAdj.amEnd, tz), '09:07', 'live London morning end');
    assertEqual(formatTime(liveLondonAdj.pmStart, tz), '14:53', 'live London evening start');
    assertEqual(formatTime(liveLondonAdj.pmEnd, tz), '15:54', 'live London evening end');

    const lbLat = 46.5935, lbLng = 7.9091;
    const lbTz = 'Europe/Zurich';
    const lbNoon = zonedNoon(2026, 11, 22, lbTz);
    const lbTimes = SunCalc.getTimes(lbNoon, lbLat, lbLng);
    const lbBounds = goldenHourBounds(lbTimes, lbLat, lbLng, lbTimes.sunrise, lbTimes.sunset);
    const lbBearings = bearingsForSunWindows(lbTimes.sunrise, lbTimes.sunset, lbLat, lbLng);
    const lbProfile = profileFromElevation(elevAt, lbLat, lbLng, lbBearings);
    assert(lbProfile.available, 'live Lauterbrunnen profile available');
    const lbAdj = applyTerrainBounds({
        sunrise: lbTimes.sunrise, sunset: lbTimes.sunset,
        amStart: lbBounds.amStart, amEnd: lbBounds.amEnd, pmStart: lbBounds.pmStart, pmEnd: lbBounds.pmEnd,
        noon: lbBounds.noon
    }, lbLat, lbLng, lbProfile);
    assert(lbAdj.am.horizonAngle > 15, `Lauterbrunnen eastern horizon is steep (got ${lbAdj.am.horizonAngle})`);
    assert(lbAdj.pm.horizonAngle > 15, `Lauterbrunnen western horizon is steep (got ${lbAdj.pm.horizonAngle})`);
    assert(lbAdj.am.blocked, 'Lauterbrunnen morning golden hour is blocked on 22 Dec');
    assert(lbAdj.pm.blocked, 'Lauterbrunnen evening golden hour is blocked on 22 Dec');

    const wLat = 54.467, wLng = -3.255;
    const wTz = 'Europe/London';
    const wNoon = zonedNoon(2026, 11, 22, wTz);
    const wTimes = SunCalc.getTimes(wNoon, wLat, wLng);
    const wBounds = goldenHourBounds(wTimes, wLat, wLng, wTimes.sunrise, wTimes.sunset);
    const wBearings = bearingsForSunWindows(wTimes.sunrise, wTimes.sunset, wLat, wLng);
    const wProfile = profileFromElevation(elevAt, wLat, wLng, wBearings);
    assert(wProfile.available, 'live Wasdale profile available');
    const wAdj = applyTerrainBounds({
        sunrise: wTimes.sunrise, sunset: wTimes.sunset,
        amStart: wBounds.amStart, amEnd: wBounds.amEnd, pmStart: wBounds.pmStart, pmEnd: wBounds.pmEnd,
        noon: wBounds.noon
    }, wLat, wLng, wProfile);
    assert(wAdj.am.blocked || wAdj.am.horizonAngle >= 6, `Wasdale morning is blocked or steep (angle ${wAdj.am.horizonAngle}, blocked ${wAdj.am.blocked})`);
} else {
    console.log('skipping live DEM checks; curl or ffmpeg unavailable');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

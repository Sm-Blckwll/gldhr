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
    TILE_SIZE,
    zoomForDistanceKm,
    NEAR_FIELD_KM,
    NEAR_FIELD_NOISE_M
} from '../js/terrain.js';
import { goldenHourBounds, eventDirectionText, bearingAt } from '../js/sun.js';
import { playbackWindow, playbackFraction, playbackTime, MIN_PLAYBACK_MINUTES } from '../js/preview.js';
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
assertEqual(zoomForDistanceKm(0), 12, 'observer-scale zoom is 12');
assertEqual(zoomForDistanceKm(0.04), 12, '40 m samples use zoom 12');
assertEqual(zoomForDistanceKm(0.08), 12, '80 m samples use zoom 12');
assert(NEAR_FIELD_KM >= 0.08 && NEAR_FIELD_NOISE_M >= 3, 'near-field guard covers 40/80 m interpolation noise');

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

console.log('ridge-crest observer does not self-block on 40/80 m interpolation noise');
function noisyCrestElev(lat, lng, distKm) {
    if (!distKm) return 1800;
    if (distKm <= 0.08) return 1802.8;
    return 1800;
}
const noisyObs = 1800 + 1.7;
const noisyRay = horizonAlongRay(noisyCrestElev, 46.2, 6.61, 128, noisyObs);
assert(noisyRay.angle < FLAT_HORIZON_DEG, `crest interpolation noise stays below the open-horizon threshold (got ${noisyRay.angle})`);
function realNearRidgeElev(lat, lng, distKm) {
    if (!distKm) return 1800;
    if (distKm <= 0.08) return 1836;
    return 1800 + Math.max(0, distKm - 0.08) * 8;
}
const wallRay = horizonAlongRay(realNearRidgeElev, 46.2, 6.61, 128, noisyObs);
assert(wallRay.angle > 8, `a real near ridge still raises the horizon (got ${wallRay.angle})`);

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

console.log('Behind ridge and short windows keep a full playback span');
const blockedInfo = {
    state: 'normal',
    amStart: blockAdj.amStart, amEnd: blockAdj.amEnd, pmStart: blockAdj.pmStart, pmEnd: blockAdj.pmEnd,
    astro: bounds, astroSunrise: times.sunrise, astroSunset: times.sunset,
    terrain: blockAdj
};
const blockedAmPlay = playbackWindow('rise', blockedInfo);
const blockedPmPlay = playbackWindow('set', blockedInfo);
assert(blockedAmPlay && blockedAmPlay.end > blockedAmPlay.start, 'blocked morning remains playable');
assert(blockedPmPlay && blockedPmPlay.end > blockedPmPlay.start, 'blocked evening remains playable');
assertEqual(blockedAmPlay.start, bounds.amStart.getTime(), 'blocked morning plays from astronomical start');
assertEqual(blockedAmPlay.end, bounds.amEnd.getTime(), 'blocked morning plays through astronomical end');
assertEqual(blockedPmPlay.start, bounds.pmStart.getTime(), 'blocked evening plays from astronomical start');
assertEqual(blockedPmPlay.end, bounds.pmEnd.getTime(), 'blocked evening plays through astronomical end');
assert(Number.isFinite(playbackFraction(blockedPmPlay.start, blockedPmPlay)), 'blocked playback fraction is finite');
assertEqual(playbackTime(0, blockedPmPlay), blockedPmPlay.start, 'scrubber start is finite');
assertEqual(playbackTime(1, blockedPmPlay), blockedPmPlay.end, 'scrubber end is finite');
assert(playbackTime(0.5, { start: 10, end: 10 }) === null, 'zero-length window does not divide');

const shortEnd = new Date(bounds.pmStart.getTime() + 2 * 60000);
const shortInfo = {
    state: 'normal',
    amStart: bounds.amStart, amEnd: bounds.amEnd,
    pmStart: bounds.pmStart, pmEnd: shortEnd,
    astro: bounds, terrain: { pm: { blocked: false, minutes: 2 } }
};
assert((shortInfo.pmEnd.getTime() - shortInfo.pmStart.getTime()) / 60000 < MIN_PLAYBACK_MINUTES, 'fixture evening window is under 15 minutes');
const shortPlay = playbackWindow('set', shortInfo);
assertEqual(shortPlay.start, bounds.pmStart.getTime(), 'short evening plays the astronomical start');
assertEqual(shortPlay.end, bounds.pmEnd.getTime(), 'short evening plays the astronomical end');
const openPlay = playbackWindow('rise', {
    state: 'normal',
    amStart: bounds.amStart, amEnd: bounds.amEnd, pmStart: bounds.pmStart, pmEnd: bounds.pmEnd,
    astro: bounds, terrain: { am: { blocked: false, minutes: 62 } }
});
assertEqual(openPlay.start, bounds.amStart.getTime(), 'open morning keeps the golden-hour start');
assertEqual(openPlay.end, bounds.amEnd.getTime(), 'open morning keeps the golden-hour end');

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
assert(/steep/i.test(blockedScore.detail), `blocked explanation still says steep: ${blockedScore.detail}`);
assert(/^A steep ridge blocks direct golden-hour sun/i.test(blockedScore.detail), `blocked explanation leads with the ridge: ${blockedScore.detail}`);
assert(/higher ground/i.test(partialScore.detail), `3° shortened explanation names higher ground: ${partialScore.detail}`);
assert(/Higher ground delays direct morning light\.$/i.test(partialScore.detail), `3° terrain note comes at the end: ${partialScore.detail}`);
assert(!/steep|ridge/i.test(partialScore.detail), `3° horizon must not say steep or ridge: ${partialScore.detail}`);
assert(!/\b(eastern|western|east|west)\b/i.test(blockedScore.detail + partialScore.detail), 'terrain explanations have no compass directions');
assert(!/%/.test(blockedScore.detail) && !/%/.test(partialScore.detail), 'terrain explanations contain no percentages');
assertEqual(skyTeaser(blockedScore), 'Behind the eastern ridge', 'blocked pill teaser');
assert(/higher ground delays sunrise/i.test(skyTeaser(partialScore)), `3° morning pill names higher ground: ${skyTeaser(partialScore)}`);
assert(!/steep|ridge/i.test(skyTeaser(partialScore)), `3° pill must not say steep or ridge: ${skyTeaser(partialScore)}`);
assert(/cuts sunset short|delays direct morning light|delays sunrise/i.test(skyTeaser(partialScore) + partialScore.detail), 'shortened copy mentions the shortened window');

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

    console.log('Saint-Jean-d\'Aulps valley uses terrain-adjusted sunrise and sunset bearings');
    const vLat = 46.2355, vLng = 6.6545;
    const vTz = 'Europe/Paris';
    const vNoon = zonedNoon(2026, 11, 23, vTz);
    const vTimes = SunCalc.getTimes(vNoon, vLat, vLng);
    const vBounds = goldenHourBounds(vTimes, vLat, vLng, vTimes.sunrise, vTimes.sunset);
    const vBearings = bearingsForSunWindows(vTimes.sunrise, vTimes.sunset, vLat, vLng);
    const vProfile = profileFromElevation(elevAt, vLat, vLng, vBearings);
    assert(vProfile.available, 'live Saint-Jean-d\'Aulps profile available');
    const vAdj = applyTerrainBounds({
        sunrise: vTimes.sunrise, sunset: vTimes.sunset,
        amStart: vBounds.amStart, amEnd: vBounds.amEnd, pmStart: vBounds.pmStart, pmEnd: vBounds.pmEnd,
        noon: vBounds.noon
    }, vLat, vLng, vProfile);
    assertEqual(formatTime(vAdj.localSunrise, vTz), '09:43', 'valley local sunrise');
    assertEqual(formatTime(vAdj.localSunset, vTz), '14:50', 'valley local sunset');
    assert(vAdj.am.blocked && vAdj.pm.blocked, 'valley golden hour stays behind the ridge');
    const CARD16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    const riseDir = eventDirectionText(vAdj.localSunrise, vTimes.sunrise, vLat, vLng, CARD16);
    const setDir = eventDirectionText(vAdj.localSunset, vTimes.sunset, vLat, vLng, CARD16);
    const astroRiseDir = eventDirectionText(null, vTimes.sunrise, vLat, vLng, CARD16);
    const astroSetDir = eventDirectionText(null, vTimes.sunset, vLat, vLng, CARD16);
    assertEqual(riseDir, 'SE 141°', 'terrain-adjusted sunrise bearing');
    assertEqual(setDir, 'SSW 212°', 'terrain-adjusted sunset bearing');
    assert(riseDir !== astroRiseDir, `sunrise bearing differs from astronomical ${astroRiseDir}`);
    assert(setDir !== astroSetDir, `sunset bearing differs from astronomical ${astroSetDir}`);
    assertEqual(eventDirectionText(null, vTimes.sunrise, vLat, vLng, CARD16), astroRiseDir, 'never-clears falls back to astronomical sunrise bearing');
    const vBlockedPlay = playbackWindow('set', {
        state: 'normal',
        amStart: vAdj.amStart, amEnd: vAdj.amEnd, pmStart: vAdj.pmStart, pmEnd: vAdj.pmEnd,
        astro: vBounds, terrain: vAdj
    });
    assertEqual(formatTime(new Date(vBlockedPlay.start), vTz), '16:01', 'valley evening playback starts at astronomical golden hour');
    assertEqual(formatTime(new Date(vBlockedPlay.end), vTz), '16:51', 'valley evening playback ends at astronomical sunset');
    assert(bearingAt(vAdj.localSunset, vLat, vLng) > 200 && bearingAt(vAdj.localSunset, vLat, vLng) < 220, 'local sunset azimuth is south-southwest');
} else {
    console.log('skipping live DEM checks; curl or ffmpeg unavailable');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

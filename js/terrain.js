/** Topographic horizon from Mapterhorn Terrarium tiles. Curvature and refraction via effective Earth radius. */

export const TILE_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
export const TILE_SIZE = 512;
export const EARTH_RADIUS_M = 6371000;
export const REFRACTION_K = 0.13;
export const R_EFF_M = EARTH_RADIUS_M / (1 - REFRACTION_K);
export const RANGE_KM = 36;
export const EYE_HEIGHT_M = 1.7;
export const FLAT_HORIZON_DEG = 0.55;
export const GOLDEN_TOP_DEG = 6;
export const ASTRO_HORIZON_DEG = -0.833;
/** Near-pin samples share the observer's zoom-12 DEM. Ignore sub-noise bumps from interpolation. */
export const NEAR_FIELD_KM = 0.1;
export const NEAR_FIELD_NOISE_M = 3.5;

const TILE_CACHE = new Map();
const TILE_LOADING = new Map();
const PROFILE_CACHE = new Map();
const TILE_CACHE_MAX = 96;
const PROFILE_TTL_MS = 30 * 60 * 1000;

export function terrariumElevation(r, g, b) {
    return r * 256 + g + b / 256 - 32768;
}

export function curvatureDropM(distM, rEff = R_EFF_M) {
    if (!(distM > 0) || !(rEff > 0)) return 0;
    return (distM * distM) / (2 * rEff);
}

export function horizonAngleDeg(observerElevM, targetElevM, distM, rEff = R_EFF_M) {
    if (!(distM > 0) || !Number.isFinite(observerElevM) || !Number.isFinite(targetElevM)) return NaN;
    const drop = curvatureDropM(distM, rEff);
    return Math.atan2(targetElevM - observerElevM - drop, distM) * (180 / Math.PI);
}

export function destinationPoint(lat, lng, bearingDeg, distKm) {
    const R = 6371;
    const d = distKm / R;
    const br = bearingDeg * Math.PI / 180;
    const p1 = lat * Math.PI / 180;
    const l1 = lng * Math.PI / 180;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(br));
    const l2 = l1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return {
        lat: p2 * 180 / Math.PI,
        lng: ((l2 * 180 / Math.PI + 540) % 360) - 180
    };
}

export function sampleDistancesKm(rangeKm = RANGE_KM) {
    const out = [];
    let d = 0.04;
    while (d <= rangeKm + 1e-9) {
        out.push(Math.round(d * 1000) / 1000);
        d += d < 0.8 ? 0.04 : d < 3 ? 0.12 : d < 10 ? 0.3 : 0.8;
    }
    return out;
}

export function zoomForDistanceKm(distKm) {
    if (distKm < 4.2) return 12;
    if (distKm < 16) return 11;
    return 10;
}

export function lngLatToTile(lat, lng, z) {
    const n = 2 ** z;
    const x = (lng + 180) / 360 * n;
    const latRad = lat * Math.PI / 180;
    const y = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n;
    return { x, y, n };
}

function wrapTileX(x, n) {
    return ((x % n) + n) % n;
}

export function decodeTerrariumRgba(data, size = TILE_SIZE) {
    const elev = new Float32Array(size * size);
    for (let i = 0, j = 0; i < elev.length; i++, j += 4) {
        elev[i] = terrariumElevation(data[j], data[j + 1], data[j + 2]);
    }
    return elev;
}

function bilinear(tile, size, fx, fy) {
    const x = Math.min(size - 1.001, Math.max(0, fx));
    const y = Math.min(size - 1.001, Math.max(0, fy));
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(size - 1, x0 + 1), y1 = Math.min(size - 1, y0 + 1);
    const tx = x - x0, ty = y - y0;
    const v00 = tile[y0 * size + x0], v10 = tile[y0 * size + x1];
    const v01 = tile[y1 * size + x0], v11 = tile[y1 * size + x1];
    return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
}

export function elevationFromTiles(getTile, lat, lng, z) {
    const { x, y, n } = lngLatToTile(lat, lng, z);
    if (y < 0 || y >= n) return NaN;
    const tx = wrapTileX(Math.floor(x), n);
    const ty = Math.max(0, Math.min(n - 1, Math.floor(y)));
    const tile = getTile(z, tx, ty);
    if (!tile) return NaN;
    return bilinear(tile, TILE_SIZE, (x - Math.floor(x)) * TILE_SIZE, (y - Math.floor(y)) * TILE_SIZE);
}

export function horizonAlongRay(elevAt, lat, lng, bearingDeg, observerElevM, rangeKm = RANGE_KM) {
    let best = -90;
    let peakKm = 0;
    let peakElev = observerElevM;
    let samples = 0;
    const observerGround = observerElevM - EYE_HEIGHT_M;
    for (const distKm of sampleDistancesKm(rangeKm)) {
        const pt = destinationPoint(lat, lng, bearingDeg, distKm);
        const h = elevAt(pt.lat, pt.lng, distKm);
        if (!Number.isFinite(h)) continue;
        samples++;
        // 40 m / 80 m samples sit on the same zoom-12 surface as the observer.
        // A few metres of bilinear noise on a crest must not look like a ridge.
        if (distKm <= NEAR_FIELD_KM && h <= observerGround + NEAR_FIELD_NOISE_M) continue;
        const ang = horizonAngleDeg(observerElevM, h, distKm * 1000);
        if (ang > best) {
            best = ang;
            peakKm = distKm;
            peakElev = h;
        }
    }
    if (!samples) return { angle: NaN, peakKm: 0, peakElev: NaN, samples: 0 };
    return { angle: best, peakKm, peakElev, samples };
}

function wrapAz(az) {
    return ((az % 360) + 360) % 360;
}

function azDelta(a, b) {
    return ((a - b + 540) % 360) - 180;
}

export function bearingsAround(centre, span = 18, step = 2) {
    const out = [];
    for (let d = -span; d <= span + 1e-9; d += step) out.push(wrapAz(centre + d));
    return out;
}

export function interpolateHorizon(profile, azimuth) {
    if (!profile || !profile.angles) return NaN;
    const az = wrapAz(azimuth);
    const keys = profile.bearings;
    if (!keys || !keys.length) return NaN;
    let best = keys[0], bestD = Math.abs(azDelta(az, keys[0]));
    for (let i = 1; i < keys.length; i++) {
        const d = Math.abs(azDelta(az, keys[i]));
        if (d < bestD) { bestD = d; best = keys[i]; }
    }
    const v = profile.angles[best];
    return Number.isFinite(v) ? v : NaN;
}

export function effectiveHorizonDeg(rawAngle) {
    if (!Number.isFinite(rawAngle)) return ASTRO_HORIZON_DEG;
    if (rawAngle < FLAT_HORIZON_DEG) return ASTRO_HORIZON_DEG;
    return rawAngle;
}

function sunAltAz(date, lat, lng) {
    const SunCalcRef = globalThis.SunCalc;
    if (!SunCalcRef) return null;
    const sp = SunCalcRef.getPosition(date, lat, lng);
    return {
        alt: sp.altitude * (180 / Math.PI),
        az: ((sp.azimuth * (180 / Math.PI) + 180) % 360 + 360) % 360
    };
}

function sunClears(date, lat, lng, profile) {
    const pos = sunAltAz(date, lat, lng);
    if (!pos) return false;
    const raw = interpolateHorizon(profile, pos.az);
    return pos.alt + 1e-6 >= effectiveHorizonDeg(raw);
}

function refineCrossing(t0, t1, pred, wantRising) {
    let a = t0, b = t1;
    for (let i = 0; i < 18; i++) {
        const mid = (a + b) / 2;
        const hit = pred(mid);
        if (wantRising) {
            if (hit) b = mid; else a = mid;
        } else if (hit) a = mid;
        else b = mid;
    }
    return wantRising ? b : a;
}

function firstClear(startMs, endMs, lat, lng, profile) {
    if (!(endMs > startMs)) return null;
    const step = 20 * 1000;
    let prev = startMs;
    let prevHit = sunClears(new Date(prev), lat, lng, profile);
    if (prevHit) return new Date(startMs);
    for (let t = startMs + step; t <= endMs; t += step) {
        const hit = sunClears(new Date(t), lat, lng, profile);
        if (hit && !prevHit) return new Date(refineCrossing(prev, t, ms => sunClears(new Date(ms), lat, lng, profile), true));
        prev = t;
        prevHit = hit;
    }
    if (sunClears(new Date(endMs), lat, lng, profile) && !prevHit) {
        return new Date(refineCrossing(prev, endMs, ms => sunClears(new Date(ms), lat, lng, profile), true));
    }
    return sunClears(new Date(endMs), lat, lng, profile) ? new Date(endMs) : null;
}

function lastClear(startMs, endMs, lat, lng, profile) {
    if (!(endMs > startMs)) return null;
    const step = 20 * 1000;
    let prev = startMs;
    let prevHit = sunClears(new Date(prev), lat, lng, profile);
    let last = prevHit ? prev : null;
    for (let t = startMs + step; t <= endMs; t += step) {
        const hit = sunClears(new Date(t), lat, lng, profile);
        if (!hit && prevHit) last = refineCrossing(prev, t, ms => sunClears(new Date(ms), lat, lng, profile), false);
        else if (hit) last = t;
        prev = t;
        prevHit = hit;
    }
    if (sunClears(new Date(endMs), lat, lng, profile)) last = endMs;
    return last == null ? null : new Date(last);
}

function minutesBetween(a, b) {
    if (!a || !b) return 0;
    return Math.max(0, (b.getTime() - a.getTime()) / 60000);
}

function windowState(astroMin, localMin, blocked) {
    if (blocked || localMin <= 0.4) return 'blocked';
    if (localMin + 1.5 < astroMin) return 'shortened';
    return 'open';
}

function sectorIsFlat(profile, bearings) {
    const vals = bearings.map(b => interpolateHorizon(profile, b)).filter(Number.isFinite);
    if (!vals.length) return true;
    return Math.max(...vals) < FLAT_HORIZON_DEG;
}

function meanHorizon(profile, bearings) {
    const vals = bearings.map(b => interpolateHorizon(profile, b)).filter(Number.isFinite);
    if (!vals.length) return NaN;
    return vals.reduce((s, v) => s + v, 0) / vals.length;
}

function maxHorizon(profile, bearings) {
    const vals = bearings.map(b => interpolateHorizon(profile, b)).filter(Number.isFinite);
    return vals.length ? Math.max(...vals) : NaN;
}

/**
 * Adjust astronomical golden-hour bounds using a sampled horizon profile.
 * Flat horizons keep the astronomical times unchanged.
 */
export function applyTerrainBounds(astro, lat, lng, profile) {
    const fallback = {
        available: false,
        amStart: astro.amStart,
        amEnd: astro.amEnd,
        pmStart: astro.pmStart,
        pmEnd: astro.pmEnd,
        sunrise: astro.sunrise,
        sunset: astro.sunset,
        am: { available: false, state: 'open', shortened: false, horizonAngle: 0, minutes: minutesBetween(astro.amStart, astro.amEnd), astroMinutes: minutesBetween(astro.amStart, astro.amEnd), blocked: false },
        pm: { available: false, state: 'open', shortened: false, horizonAngle: 0, minutes: minutesBetween(astro.pmStart, astro.pmEnd), astroMinutes: minutesBetween(astro.pmStart, astro.pmEnd), blocked: false }
    };
    if (!profile || !profile.available) return fallback;

    const noon = astro.noon || new Date((astro.sunrise.getTime() + astro.sunset.getTime()) / 2);
    const amAstroMin = minutesBetween(astro.amStart, astro.amEnd);
    const pmAstroMin = minutesBetween(astro.pmStart, astro.pmEnd);

    const riseAz = sunAltAz(astro.sunrise, lat, lng)?.az;
    const setAz = sunAltAz(astro.sunset, lat, lng)?.az;
    const amBearings = Number.isFinite(riseAz) ? bearingsAround(riseAz, 16, 2) : [];
    const pmBearings = Number.isFinite(setAz) ? bearingsAround(setAz, 16, 2) : [];
    const amHorizon = maxHorizon(profile, amBearings);
    const pmHorizon = maxHorizon(profile, pmBearings);
    const amMean = meanHorizon(profile, amBearings);
    const pmMean = meanHorizon(profile, pmBearings);

    const amFlat = sectorIsFlat(profile, amBearings);
    const pmFlat = sectorIsFlat(profile, pmBearings);
    const localSunrise = amFlat ? astro.sunrise : firstClear(astro.sunrise.getTime(), noon.getTime(), lat, lng, profile);
    const localSunset = pmFlat ? astro.sunset : lastClear(noon.getTime(), astro.sunset.getTime(), lat, lng, profile);

    let amStart = astro.amStart;
    let amEnd = astro.amEnd;
    let pmStart = astro.pmStart;
    let pmEnd = astro.pmEnd;

    if (!amFlat && localSunrise && localSunrise.getTime() > amStart.getTime()) amStart = localSunrise;
    if (amStart.getTime() > amEnd.getTime()) amStart = amEnd;
    if (!pmFlat && localSunset && localSunset.getTime() < pmEnd.getTime()) pmEnd = localSunset;
    if (pmEnd.getTime() < pmStart.getTime()) pmEnd = pmStart;

    const amBlocked = !localSunrise || minutesBetween(amStart, amEnd) <= 0.4 || (Number.isFinite(amHorizon) && amHorizon >= GOLDEN_TOP_DEG && minutesBetween(amStart, amEnd) <= 0.4);
    const pmBlocked = !localSunset || minutesBetween(pmStart, pmEnd) <= 0.4 || (Number.isFinite(pmHorizon) && pmHorizon >= GOLDEN_TOP_DEG && minutesBetween(pmStart, pmEnd) <= 0.4);

    if (amBlocked) {
        amStart = astro.amEnd;
        amEnd = astro.amEnd;
    }
    if (pmBlocked) {
        pmStart = astro.pmStart;
        pmEnd = astro.pmStart;
    }

    const amMin = amBlocked ? 0 : minutesBetween(amStart, amEnd);
    const pmMin = pmBlocked ? 0 : minutesBetween(pmStart, pmEnd);

    return {
        available: true,
        amStart,
        amEnd,
        pmStart,
        pmEnd,
        sunrise: localSunrise || astro.sunrise,
        sunset: localSunset || astro.sunset,
        localSunrise,
        localSunset,
        astroSunrise: astro.sunrise,
        astroSunset: astro.sunset,
        am: {
            available: true,
            state: windowState(amAstroMin, amMin, amBlocked),
            shortened: windowState(amAstroMin, amMin, amBlocked) === 'shortened',
            horizonAngle: Number.isFinite(amMean) ? amMean : amHorizon,
            horizonMax: amHorizon,
            minutes: amMin,
            astroMinutes: amAstroMin,
            blocked: amBlocked,
            delayedSunrise: !!(localSunrise && localSunrise.getTime() - astro.sunrise.getTime() > 90 * 1000)
        },
        pm: {
            available: true,
            state: windowState(pmAstroMin, pmMin, pmBlocked),
            shortened: windowState(pmAstroMin, pmMin, pmBlocked) === 'shortened',
            horizonAngle: Number.isFinite(pmMean) ? pmMean : pmHorizon,
            horizonMax: pmHorizon,
            minutes: pmMin,
            astroMinutes: pmAstroMin,
            blocked: pmBlocked,
            advancedSunset: !!(localSunset && astro.sunset.getTime() - localSunset.getTime() > 90 * 1000)
        }
    };
}

export function profileFromElevation(elevAt, lat, lng, bearings, rangeKm = RANGE_KM) {
    const ground = elevAt(lat, lng, 0);
    if (!Number.isFinite(ground)) return { available: false, reason: 'missing' };
    const observer = ground + EYE_HEIGHT_M;
    const angles = {};
    let ok = 0;
    for (const bearing of bearings) {
        const ray = horizonAlongRay(elevAt, lat, lng, bearing, observer, rangeKm);
        if (Number.isFinite(ray.angle) && ray.samples >= 8) {
            angles[bearing] = ray.angle;
            ok++;
        }
    }
    if (ok < Math.max(3, bearings.length * 0.5)) return { available: false, reason: 'sparse', observerElev: observer };
    return { available: true, lat, lng, observerElev: observer, bearings: bearings.slice(), angles, rangeKm };
}

function profileKey(lat, lng) {
    return lat.toFixed(3) + ',' + lng.toFixed(3);
}

async function decodeTileBlob(blob) {
    const img = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const canvas = typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(TILE_SIZE, TILE_SIZE)
        : Object.assign(document.createElement('canvas'), { width: TILE_SIZE, height: TILE_SIZE });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, TILE_SIZE, TILE_SIZE);
    img.close?.();
    return decodeTerrariumRgba(ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data);
}

export async function loadTerrariumTile(z, x, y) {
    const n = 2 ** z;
    const tx = wrapTileX(x, n);
    if (y < 0 || y >= n) return null;
    const key = `${z}/${tx}/${y}`;
    if (TILE_CACHE.has(key)) {
        const hit = TILE_CACHE.get(key);
        TILE_CACHE.delete(key);
        TILE_CACHE.set(key, hit);
        return hit;
    }
    if (TILE_LOADING.has(key)) return TILE_LOADING.get(key);
    const url = TILE_URL.replace('{z}', z).replace('{x}', tx).replace('{y}', y);
    const job = fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined }).then(async res => {
        if (!res.ok) return null;
        const tile = await decodeTileBlob(await res.blob());
        TILE_CACHE.set(key, tile);
        while (TILE_CACHE.size > TILE_CACHE_MAX) TILE_CACHE.delete(TILE_CACHE.keys().next().value);
        return tile;
    }).catch(() => null).finally(() => TILE_LOADING.delete(key));
    TILE_LOADING.set(key, job);
    return job;
}

function tilesForRay(lat, lng, bearings, rangeKm) {
    const need = new Map();
    const add = (z, latP, lngP) => {
        const { x, y, n } = lngLatToTile(latP, lngP, z);
        const tx = wrapTileX(Math.floor(x), n);
        const ty = Math.max(0, Math.min(n - 1, Math.floor(y)));
        need.set(`${z}/${tx}/${ty}`, [z, tx, ty]);
        // bilinear can touch the neighbouring pixel on tile edges
        const fx = (x - Math.floor(x)) * TILE_SIZE;
        const fy = (y - Math.floor(y)) * TILE_SIZE;
        if (fx > TILE_SIZE - 1.01) need.set(`${z}/${wrapTileX(tx + 1, n)}/${ty}`, [z, wrapTileX(tx + 1, n), ty]);
        if (fy > TILE_SIZE - 1.01 && ty + 1 < n) need.set(`${z}/${tx}/${ty + 1}`, [z, tx, ty + 1]);
    };
    add(12, lat, lng);
    for (const bearing of bearings) {
        for (const distKm of sampleDistancesKm(rangeKm)) {
            const pt = destinationPoint(lat, lng, bearing, distKm);
            add(zoomForDistanceKm(distKm), pt.lat, pt.lng);
        }
    }
    return [...need.values()];
}

async function mapPool(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;
    async function worker() {
        while (i < items.length) {
            const idx = i++;
            out[idx] = await fn(items[idx], idx);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

export function resetTerrainCache() {
    TILE_CACHE.clear();
    TILE_LOADING.clear();
    PROFILE_CACHE.clear();
}

export async function loadHorizonProfile(lat, lng, bearings, rangeKm = RANGE_KM) {
    const key = profileKey(lat, lng) + '|' + bearings.map(b => Math.round(b)).join(',');
    const hit = PROFILE_CACHE.get(key);
    if (hit && Date.now() - hit.at < PROFILE_TTL_MS) return hit.value;

    try {
        const tiles = tilesForRay(lat, lng, bearings, rangeKm);
        const loaded = new Map();
        await mapPool(tiles, 8, async ([z, x, y]) => {
            const tile = await loadTerrariumTile(z, x, y);
            if (tile) loaded.set(`${z}/${x}/${y}`, tile);
        });
        if (!loaded.size) {
            const value = { available: false, reason: 'offline' };
            PROFILE_CACHE.set(key, { at: Date.now(), value });
            return value;
        }
        const elevAt = (la, ln, distKm) => {
            // Observer and the first 40 m / 80 m ray samples all use zoom 12.
            const z = !distKm || distKm < 4.2 ? 12 : zoomForDistanceKm(distKm);
            return elevationFromTiles((zz, x, y) => loaded.get(`${zz}/${x}/${y}`) || null, la, ln, z);
        };
        const value = profileFromElevation(elevAt, lat, lng, bearings, rangeKm);
        PROFILE_CACHE.set(key, { at: Date.now(), value });
        return value;
    } catch (e) {
        return { available: false, reason: 'offline' };
    }
}

export function bearingsForSunWindows(sunrise, sunset, lat, lng) {
    const rise = sunAltAz(sunrise, lat, lng);
    const set = sunAltAz(sunset, lat, lng);
    const bearings = [];
    if (rise) bearings.push(...bearingsAround(rise.az, 18, 2));
    if (set) bearings.push(...bearingsAround(set.az, 18, 2));
    return [...new Set(bearings.map(b => Math.round(b * 10) / 10))];
}

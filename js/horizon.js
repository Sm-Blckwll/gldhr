/** Terrain-aware horizon: sample Mapterhorn elevation along sunrise/sunset azimuths. */

const TILE = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
const tileCache = new Map();
const resultCache = new Map();

function dest(lat, lng, bearingDeg, distanceKm) {
    const R = 6371;
    const brng = bearingDeg * Math.PI / 180;
    const lat1 = lat * Math.PI / 180;
    const lng1 = lng * Math.PI / 180;
    const d = distanceKm / R;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng));
    const lng2 = lng1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
    return { lat: lat2 * 180 / Math.PI, lng: lng2 * 180 / Math.PI };
}

function lngLatToTile(lat, lng, z) {
    const n = 2 ** z;
    const x = Math.floor(((lng + 180) / 360) * n);
    const latRad = lat * Math.PI / 180;
    const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
    return { z, x: ((x % n) + n) % n, y: Math.max(0, Math.min(n - 1, y)), n };
}

function decodeElev(data, i) {
    return data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768;
}

async function loadTile(z, x, y) {
    const key = z + '/' + x + '/' + y;
    if (tileCache.has(key)) return tileCache.get(key);
    const job = (async () => {
        const url = TILE.replace('{z}', z).replace('{x}', x).replace('{y}', y);
        const res = await fetch(url);
        if (!res.ok) return null;
        const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        const cv = document.createElement('canvas');
        cv.width = cv.height = 512;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0, 512, 512);
        bmp.close?.();
        return ctx.getImageData(0, 0, 512, 512).data;
    })().catch(() => null);
    tileCache.set(key, job);
    if (tileCache.size > 48) tileCache.delete(tileCache.keys().next().value);
    return job;
}

async function elevationAt(lat, lng, z) {
    const t = lngLatToTile(lat, lng, z);
    const data = await loadTile(t.z, t.x, t.y);
    if (!data) return null;
    const n = t.n;
    const xf = ((lng + 180) / 360) * n;
    const latRad = lat * Math.PI / 180;
    const yf = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n;
    const px = Math.max(0, Math.min(511, Math.floor((xf - t.x) * 512)));
    const py = Math.max(0, Math.min(511, Math.floor((yf - t.y) * 512)));
    return decodeElev(data, (py * 512 + px) * 4);
}

function horizonAngle(observerM, samples) {
    let maxAng = 0;
    for (const s of samples) {
        if (s.elev == null) continue;
        const distM = s.distKm * 1000;
        if (distM < 1000) continue;
        const curve = distM * distM / 12.74e6;
        const ang = Math.atan2(s.elev - observerM - curve, distM) * 180 / Math.PI;
        if (ang > maxAng) maxAng = ang;
    }
    return maxAng;
}

function apparentAltDeg(ms, lat, lng) {
    const sp = SunCalc.getPosition(new Date(ms), lat, lng);
    let h = sp.altitude;
    if (h < 0) h = 0;
    const apparent = sp.altitude + 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179));
    return apparent * 180 / Math.PI;
}

function crossingTime(lat, lng, fromMs, toMs, targetDeg) {
    let a = fromMs, b = toMs;
    const rising = apparentAltDeg(b, lat, lng) > apparentAltDeg(a, lat, lng);
    for (let i = 0; i < 22; i++) {
        const mid = (a + b) / 2;
        const alt = apparentAltDeg(mid, lat, lng);
        if (rising ? alt < targetDeg : alt > targetDeg) a = mid;
        else b = mid;
    }
    return (a + b) / 2;
}

function clipMinutes(lat, lng, eventTime, horizonDeg, rising) {
    if (!eventTime || horizonDeg < 0.5) return 0;
    const t = eventTime.getTime();
    const windowMs = 5 * 3600000;
    const from = t - windowMs;
    const to = t + windowMs;
    const peak = Math.max(apparentAltDeg(from, lat, lng), apparentAltDeg(t, lat, lng), apparentAltDeg(to, lat, lng), apparentAltDeg((from + t) / 2, lat, lng));
    if (peak < horizonDeg) return 999;
    const hit = crossingTime(lat, lng, from, to, horizonDeg);
    const delta = rising ? (hit - t) : (t - hit);
    return Math.max(0, Math.round(delta / 60000));
}

async function profile(lat, lng, bearing, observerM, z) {
    const distances = [1.2, 2, 3, 4.5, 6.5, 9, 12, 16, 22, 30];
    const samples = [];
    for (const distKm of distances) {
        const p = dest(lat, lng, bearing, distKm);
        const elev = await elevationAt(p.lat, p.lng, z);
        samples.push({ distKm, elev });
    }
    return horizonAngle(observerM, samples);
}

export async function checkHorizon({ lat, lng, zoom, sunrise, sunset, riseBearing, setBearing }) {
    if (zoom < 10 || !sunrise || !sunset) return null;
    const key = [lat.toFixed(3), lng.toFixed(3), Math.round(zoom), sunrise.getTime(), sunset.getTime()].join('|');
    if (resultCache.has(key)) return resultCache.get(key);

    const z = Math.max(9, Math.min(12, Math.round(zoom) - 2));
    try {
        const observer = await elevationAt(lat, lng, z);
        if (observer == null) return null;
        const [riseAng, setAng] = await Promise.all([
            profile(lat, lng, riseBearing, observer, z),
            profile(lat, lng, setBearing, observer, z)
        ]);
        const riseMin = riseAng >= 0.6 ? clipMinutes(lat, lng, sunrise, riseAng, true) : 0;
        const setMin = setAng >= 0.6 ? clipMinutes(lat, lng, sunset, setAng, false) : 0;
        const notes = [];
        if (riseMin >= 999) notes.push({ kind: 'rise', minutes: riseMin, text: 'Hills hide sunrise from this spot' });
        else if (riseMin >= 3) notes.push({ kind: 'rise', minutes: riseMin, text: `Hills delay sunrise by ~${riseMin} min` });
        if (setMin >= 999) notes.push({ kind: 'set', minutes: setMin, text: 'Hills hide sunset from this spot' });
        else if (setMin >= 3) notes.push({ kind: 'set', minutes: setMin, text: `Hills shorten sunset by ~${setMin} min` });
        const value = notes.length ? { notes, riseAng, setAng, observer } : null;
        resultCache.set(key, value);
        return value;
    } catch (e) {
        return null;
    }
}

/** Open-Meteo golden-light quality. Free, keyless, degrades offline or outside forecast range. */

const CACHE = new Map();
const TTL_MS = 30 * 60 * 1000;

function cacheKey(lat, lng, dateStr) {
    return lat.toFixed(2) + ',' + lng.toFixed(2) + ',' + dateStr;
}

function isoDate(date) {
    const p = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

function hourIndex(times, isoHour) {
    const i = times.indexOf(isoHour);
    if (i >= 0) return i;
    let best = -1, bestD = Infinity;
    const target = Date.parse(isoHour);
    for (let k = 0; k < times.length; k++) {
        const d = Math.abs(Date.parse(times[k]) - target);
        if (d < bestD) { bestD = d; best = k; }
    }
    return bestD <= 90 * 60 * 1000 ? best : -1;
}

function sampleWindow(hourly, start, end, timeZone) {
    if (!hourly || !hourly.time || !start || !end) return null;
    const samples = [];
    const step = Math.max(10 * 60 * 1000, (end.getTime() - start.getTime()) / 6);
    for (let t = start.getTime(); t <= end.getTime(); t += step) {
        const p = new Intl.DateTimeFormat('en-CA', {
            timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
        }).formatToParts(new Date(t));
        const g = type => p.find(x => x.type === type).value;
        const hour = g('hour') === '24' ? '00' : g('hour');
        const iso = `${g('year')}-${g('month')}-${g('day')}T${hour}:00`;
        const i = hourIndex(hourly.time, iso);
        if (i < 0) continue;
        samples.push({
            low: Number(hourly.cloud_cover_low[i]),
            mid: Number(hourly.cloud_cover_mid[i]),
            high: Number(hourly.cloud_cover_high[i]),
            vis: Number(hourly.visibility[i]),
            precip: Number(hourly.precipitation[i])
        });
    }
    if (!samples.length) return null;
    const avg = key => samples.reduce((s, x) => s + (isFinite(x[key]) ? x[key] : 0), 0) / samples.length;
    return { low: avg('low'), mid: avg('mid'), high: avg('high'), vis: avg('vis'), precip: avg('precip') };
}

/**
 * Photographer's rule: sparse mid/high cloud paints red and gold;
 * thick low cloud blocks the horizon and kills the colour.
 */
export function scoreLight(sample) {
    if (!sample) return null;
    const { low, mid, high, vis, precip } = sample;
    const canvas = Math.max(mid, high);
    let grade, label, detail;
    if (precip >= 0.4 || low >= 78 || vis < 2500) {
        grade = 'overcast';
        label = 'Overcast';
        detail = 'Thick low cloud or rain is likely to hide the horizon and flatten the colour.';
    } else if (low >= 50) {
        grade = 'patchy';
        label = 'Patchy';
        detail = 'Low cloud may break the light. Watch the horizon for gaps.';
    } else if (canvas >= 18 && canvas <= 68 && low < 40) {
        grade = 'vibrant';
        label = 'Vibrant';
        detail = 'Sparse mid or high cloud with a clearer horizon: classic conditions for red and gold skies.';
    } else if (low < 25 && canvas < 18) {
        grade = 'clear';
        label = 'Clear';
        detail = 'A clean sky. Colour is usually softer, with a bright, simple sunset or sunrise.';
    } else {
        grade = 'patchy';
        label = 'Patchy';
        detail = 'Broken cloud. Colour can flare in gaps, then fade as cover thickens.';
    }
    return {
        grade, label, detail,
        low: Math.round(low), mid: Math.round(mid), high: Math.round(high),
        visKm: vis >= 1000 ? Math.round(vis / 100) / 10 : Math.round(vis / 100) / 10,
        precip: Math.round(precip * 10) / 10
    };
}

export async function fetchSkyQuality(lat, lng, date, timeZone, windows) {
    const dateStr = isoDate(date);
    const key = cacheKey(lat, lng, dateStr);
    const hit = CACHE.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const dayMs = 86400000;
    const delta = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()) - start) / dayMs);
    if (delta < 0 || delta > 15) {
        const value = { available: false, reason: 'range' };
        CACHE.set(key, { at: Date.now(), value });
        return value;
    }

    const url = 'https://api.open-meteo.com/v1/forecast'
        + `?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}`
        + '&hourly=cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,precipitation'
        + `&timezone=${encodeURIComponent(timeZone || 'auto')}`
        + '&forecast_days=16';

    try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error('meteo ' + res.status);
        const data = await res.json();
        const hourly = data.hourly;
        const am = scoreLight(sampleWindow(hourly, windows.amStart, windows.amEnd, timeZone));
        const pm = scoreLight(sampleWindow(hourly, windows.pmStart, windows.pmEnd, timeZone));
        const value = { available: !!(am || pm), am, pm, source: 'Open-Meteo' };
        CACHE.set(key, { at: Date.now(), value });
        return value;
    } catch (e) {
        return { available: false, reason: 'offline' };
    }
}

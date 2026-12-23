/** Open-Meteo sunrise and sunset quality. Free, keyless, degrades offline or outside forecast range. */

const CACHE = new Map();
const TTL_MS = 30 * 60 * 1000;
const HORIZON_KM = 70;
const CARDINALS = ['northern', 'north-eastern', 'eastern', 'south-eastern', 'southern', 'south-western', 'western', 'north-western'];

function cacheKey(lat, lng, dateStr) {
    return lat.toFixed(2) + ',' + lng.toFixed(2) + ',' + dateStr;
}

function isoDate(date) {
    const p = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

function clamp(n, a, b) {
    return Math.min(b, Math.max(a, n));
}

function bell(x, peak, sigma) {
    const d = (x - peak) / sigma;
    return Math.exp(-0.5 * d * d);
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

function numAt(arr, i) {
    if (!arr || i < 0 || i >= arr.length) return NaN;
    return Number(arr[i]);
}

function sampleWindow(hourly, start, end, timeZone) {
    if (!hourly || !hourly.time || !start || !end) return null;
    const samples = [];
    const from = Math.min(start.getTime(), end.getTime());
    const to = Math.max(start.getTime(), end.getTime());
    const step = Math.max(10 * 60 * 1000, (to - from) / 6);
    for (let t = from; t <= to; t += step) {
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
            low: numAt(hourly.cloud_cover_low, i),
            mid: numAt(hourly.cloud_cover_mid, i),
            high: numAt(hourly.cloud_cover_high, i),
            vis: numAt(hourly.visibility, i),
            precip: numAt(hourly.precipitation, i),
            rh: numAt(hourly.relative_humidity_2m, i)
        });
    }
    if (!samples.length) return null;
    const avg = key => {
        const vals = samples.map(x => x[key]).filter(v => isFinite(v));
        return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : NaN;
    };
    return { low: avg('low'), mid: avg('mid'), high: avg('high'), vis: avg('vis'), precip: avg('precip'), rh: avg('rh') };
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

function sunBearing(time, lat, lng) {
    if (!time || typeof SunCalc === 'undefined') return null;
    const az = SunCalc.getPosition(time, lat, lng).azimuth * (180 / Math.PI) + 180;
    return ((az % 360) + 360) % 360;
}

function canvasScore(high, mid) {
    const h = clamp(isFinite(high) ? high : 0, 0, 100);
    const m = clamp(isFinite(mid) ? mid : 0, 0, 100);
    if (h < 12 && m < 12) return clamp(56 + (h + m) * 0.12, 54, 62);
    const highFit = h < 8 ? 0.12 : Math.max(bell(h, 50, 26), h > 85 ? 0.32 : 0);
    const midFit = m < 6 ? 0.18 : bell(m, 35, 22);
    return 48 + 30 * (0.64 * highFit + 0.36 * midFit);
}

function lowPenalty(low) {
    const v = clamp(isFinite(low) ? low : 0, 0, 100);
    if (v <= 20) return 0;
    if (v <= 40) return (v - 20) * 0.35;
    if (v <= 60) return 7 + (v - 40) * 0.7;
    if (v <= 80) return 21 + (v - 60) * 0.95;
    return 40 + (v - 80) * 0.55;
}

function horizonAdjust(horizonLow) {
    if (!isFinite(horizonLow)) return 0;
    if (horizonLow < 25) return 4;
    if (horizonLow < 45) return 0;
    if (horizonLow < 60) return -10;
    if (horizonLow < 80) return -22;
    return -32;
}

function visAdjust(visKm) {
    if (!isFinite(visKm)) return 0;
    if (visKm >= 20) return 6;
    if (visKm >= 15) return 4;
    if (visKm >= 10) return 1;
    if (visKm >= 6) return -5;
    if (visKm >= 3) return -12;
    return -20;
}

function humidityAdjust(rh) {
    if (!isFinite(rh)) return 0;
    if (rh <= 65) return 3;
    if (rh <= 78) return 1;
    if (rh <= 88) return 0;
    if (rh <= 94) return -6;
    return -11;
}

function precipAdjust(precip, horizonOpen, upperBroken) {
    const p = isFinite(precip) ? precip : 0;
    if (p < 0.08) return 0;
    if (p < 0.35) return (horizonOpen && upperBroken) ? -4 : -9;
    if (p < 1) return -14;
    return -22;
}

export function ratingFor(score) {
    if (score < 25) return { grade: 'poor', label: 'Poor' };
    if (score < 50) return { grade: 'fair', label: 'Fair' };
    if (score < 70) return { grade: 'good', label: 'Good' };
    if (score < 85) return { grade: 'great', label: 'Great' };
    return { grade: 'epic', label: 'Epic' };
}

function horizonStatus(horizonLow) {
    if (!isFinite(horizonLow)) return null;
    if (horizonLow < 30) return 'open';
    if (horizonLow < 60) return 'patchy';
    return 'blocked';
}

function compassName(bearing) {
    if (!isFinite(bearing)) return '';
    return CARDINALS[Math.round(bearing / 45) % 8];
}

function explain(sample, horizonLow, bearing, kind) {
    const low = sample.low, mid = sample.mid, high = sample.high;
    const visKm = sample.vis / 1000;
    const precip = sample.precip;
    const rh = sample.rh;
    const dir = compassName(bearing) || (kind === 'rise' ? 'eastern' : 'western');
    const canvas = (high >= 25 && high <= 75) || (mid >= 15 && mid <= 55);
    const cloudless = high < 12 && mid < 12 && low < 18;
    const horizonOpen = !isFinite(horizonLow) || horizonLow < 45;

    if (precip >= 0.4 && !(precip < 1 && horizonOpen && canvas && low < 45)) {
        return 'Rain is likely to wash out the colour.';
    }
    if (precip >= 0.1 && horizonOpen && canvas && low < 45) {
        return 'Light showers, but broken upper cloud may still catch colour.';
    }
    if (low >= 70 || visKm < 3) {
        return 'Thick low cloud likely to block the horizon.';
    }
    if (isFinite(horizonLow) && horizonLow >= 60) {
        return `Low cloud on the ${dir} horizon may hide the sun.`;
    }
    if ((isFinite(rh) && rh > 88) || visKm < 8) {
        return 'Hazy, moist air will dull the reds and golds.';
    }
    if (canvas && low < 40 && horizonOpen) {
        const cloud = high >= 25 && high <= 75 ? 'High clouds' : 'Mid clouds';
        return `${cloud} to catch colour with an open ${dir} horizon.`;
    }
    if (cloudless) {
        return 'Clear sky — clean golden light, softer colour.';
    }
    return 'Broken cloud: colour may flare in gaps, then fade.';
}

/**
 * Photographer's model: mid and high cloud paint the colour,
 * low cloud and a blocked horizon kill it, clean dry air keeps it vivid.
 */
export function scoreEvent(sample, horizonLow, bearing, kind) {
    if (!sample) return null;
    const visKm = isFinite(sample.vis) ? sample.vis / 1000 : NaN;
    const cloudless = sample.high < 12 && sample.mid < 12 && sample.low < 18;
    const horizonOpen = !isFinite(horizonLow) || horizonLow < 45;
    const upperBroken = (sample.high >= 18 && sample.high <= 80) || (sample.mid >= 12 && sample.mid <= 65);

    let score = canvasScore(sample.high, sample.mid);
    score -= lowPenalty(sample.low);
    score += horizonAdjust(horizonLow);
    score += visAdjust(visKm);
    score += humidityAdjust(sample.rh);
    score += precipAdjust(sample.precip, horizonOpen, upperBroken);

    if (sample.low >= 85 && visKm < 5) score = Math.min(score, 22);
    if (sample.low >= 80) score = Math.min(score, 28);
    else if (sample.low >= 60) score = Math.min(score, 44);
    if (isFinite(horizonLow) && horizonLow >= 80) score = Math.min(score, 44);
    else if (isFinite(horizonLow) && horizonLow >= 60) score = Math.min(score, 54);
    const cleanAir = visKm >= 10 && !(sample.rh > 88) && sample.precip < 0.1;
    if (cloudless && cleanAir) score = clamp(score, 50, 65);
    else if (cloudless) score = Math.min(score, 65);
    score = Math.round(clamp(score, 0, 100));

    const rating = ratingFor(score);
    const status = horizonStatus(horizonLow);
    return {
        score,
        grade: rating.grade,
        label: rating.label,
        detail: explain(sample, horizonLow, bearing, kind),
        low: Math.round(sample.low),
        mid: Math.round(sample.mid),
        high: Math.round(sample.high),
        visKm: isFinite(visKm) ? Math.round(visKm * 10) / 10 : null,
        rh: isFinite(sample.rh) ? Math.round(sample.rh) : null,
        precip: isFinite(sample.precip) ? Math.round(sample.precip * 10) / 10 : 0,
        horizon: status,
        horizonLow: isFinite(horizonLow) ? Math.round(horizonLow) : null,
        horizonDir: compassName(bearing)
    };
}

function meteoUrl(lats, lngs, timeZone) {
    return 'https://api.open-meteo.com/v1/forecast'
        + `?latitude=${lats.map(v => v.toFixed(4)).join(',')}`
        + `&longitude=${lngs.map(v => v.toFixed(4)).join(',')}`
        + '&hourly=cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,precipitation,relative_humidity_2m'
        + `&timezone=${encodeURIComponent(timeZone || 'auto')}`
        + '&forecast_days=16';
}

async function fetchLocations(lats, lngs, timeZone) {
    const res = await fetch(meteoUrl(lats, lngs, timeZone), { cache: 'no-store' });
    if (!res.ok) throw new Error('meteo ' + res.status);
    const data = await res.json();
    if (data && data.error) throw new Error(data.reason || 'meteo error');
    const list = Array.isArray(data) ? data : [data];
    if (!list.length || !list[0] || !list[0].hourly) throw new Error('meteo empty');
    return list;
}

function eventWindow(kind, windows) {
    if (kind === 'rise') {
        const start = windows.sunrise ? new Date(windows.sunrise.getTime() - 10 * 60 * 1000) : windows.amStart;
        return { start, end: windows.amEnd || windows.sunrise };
    }
    const end = windows.sunset ? new Date(windows.sunset.getTime() + 10 * 60 * 1000) : windows.pmEnd;
    return { start: windows.pmStart || windows.sunset, end };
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

    const riseBearing = sunBearing(windows.sunrise, lat, lng);
    const setBearing = sunBearing(windows.sunset, lat, lng);
    const risePt = isFinite(riseBearing) ? destinationPoint(lat, lng, riseBearing, HORIZON_KM) : null;
    const setPt = isFinite(setBearing) ? destinationPoint(lat, lng, setBearing, HORIZON_KM) : null;

    const scorePair = (localHourly, riseHourly, setHourly) => {
        const amWin = eventWindow('rise', windows);
        const pmWin = eventWindow('set', windows);
        const amLocal = sampleWindow(localHourly, amWin.start, amWin.end, timeZone);
        const pmLocal = sampleWindow(localHourly, pmWin.start, pmWin.end, timeZone);
        const amHor = riseHourly ? sampleWindow(riseHourly, amWin.start, amWin.end, timeZone) : null;
        const pmHor = setHourly ? sampleWindow(setHourly, pmWin.start, pmWin.end, timeZone) : null;
        const am = scoreEvent(amLocal, amHor ? amHor.low : NaN, riseBearing, 'rise');
        const pm = scoreEvent(pmLocal, pmHor ? pmHor.low : NaN, setBearing, 'set');
        return { available: !!(am || pm), am, pm, source: 'Open-Meteo', horizon: !!(amHor || pmHor) };
    };

    try {
        let list;
        if (risePt && setPt) {
            try {
                list = await fetchLocations(
                    [lat, risePt.lat, setPt.lat],
                    [lng, risePt.lng, setPt.lng],
                    timeZone
                );
            } catch (e) {
                list = await fetchLocations([lat], [lng], timeZone);
            }
        } else {
            list = await fetchLocations([lat], [lng], timeZone);
        }
        const local = list[0].hourly;
        const riseHourly = list[1] && list[1].hourly ? list[1].hourly : null;
        const setHourly = list[2] && list[2].hourly ? list[2].hourly : null;
        const value = scorePair(local, riseHourly, setHourly);
        CACHE.set(key, { at: Date.now(), value });
        return value;
    } catch (e) {
        return { available: false, reason: 'offline' };
    }
}

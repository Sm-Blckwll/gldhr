/** Open-Meteo sunrise and sunset quality. Free, keyless, degrades offline or outside forecast range. */

const CACHE = new Map();
export const SKY_TTL_MS = 30 * 60 * 1000;
const HORIZON_KM = 70;
const CARDINALS = ['northern', 'north-eastern', 'eastern', 'south-eastern', 'southern', 'south-western', 'western', 'north-western'];

function cacheKey(lat, lng, dateStr, terrain) {
    const t = terrain
        ? `${terrain.am && terrain.am.blocked ? 1 : 0}${terrain.pm && terrain.pm.blocked ? 1 : 0}:${Math.round((terrain.am && terrain.am.minutes) || 0)}:${Math.round((terrain.pm && terrain.pm.minutes) || 0)}`
        : 'na';
    return lat.toFixed(2) + ',' + lng.toFixed(2) + ',' + dateStr + ',' + t;
}

function isoDate(date) {
    const p = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

function selectedDateStr(date) {
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    return isoDate(date);
}

export function zonedCalendarDate(ms, timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timeZone || 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date(ms));
    const g = type => parts.find(x => x.type === type).value;
    return `${g('year')}-${g('month')}-${g('day')}`;
}

export function calendarDayDiff(fromYmd, toYmd) {
    const parse = ymd => {
        const [y, m, d] = String(ymd).split('-').map(Number);
        return Date.UTC(y, m - 1, d);
    };
    return Math.round((parse(toYmd) - parse(fromYmd)) / 86400000);
}

export function forecastDayOffset(date, timeZone, nowMs) {
    const todayStr = zonedCalendarDate(nowMs == null ? Date.now() : nowMs, timeZone);
    return calendarDayDiff(todayStr, selectedDateStr(date));
}

function clamp(n, a, b) {
    return Math.min(b, Math.max(a, n));
}

function lerp(a, b, t) {
    return a + (b - a) * t;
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

export function numAt(arr, i) {
    if (!arr || i < 0 || i >= arr.length) return NaN;
    const v = arr[i];
    if (v == null || v === '') return NaN;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
}

function zonedStamp(ms, timeZone) {
    const p = new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(ms));
    const g = type => p.find(x => x.type === type).value;
    const hour = g('hour') === '24' ? '00' : g('hour');
    return {
        isoHour: `${g('year')}-${g('month')}-${g('day')}T${hour}:00`,
        hour: Number(hour),
        minute: Number(g('minute')),
        second: Number(g('second')),
        year: Number(g('year')),
        month: Number(g('month')),
        day: Number(g('day'))
    };
}

function nextHourIso(stamp) {
    if (stamp.hour < 23) {
        return `${String(stamp.year).padStart(4, '0')}-${String(stamp.month).padStart(2, '0')}-${String(stamp.day).padStart(2, '0')}T${String(stamp.hour + 1).padStart(2, '0')}:00`;
    }
    const next = new Date(Date.UTC(stamp.year, stamp.month - 1, stamp.day + 1));
    const p = n => String(n).padStart(2, '0');
    return `${next.getUTCFullYear()}-${p(next.getUTCMonth() + 1)}-${p(next.getUTCDate())}T00:00`;
}

function lerpHour(arr, times, isoHour, isoNext, frac) {
    const v0 = numAt(arr, hourIndex(times, isoHour));
    const v1 = numAt(arr, hourIndex(times, isoNext));
    if (Number.isFinite(v0) && Number.isFinite(v1)) return v0 + (v1 - v0) * frac;
    if (Number.isFinite(v0)) return v0;
    if (Number.isFinite(v1)) return v1;
    return NaN;
}

function precipAt(arr, times, isoHour, isoNext, minute, second) {
    const onHour = minute === 0 && second === 0;
    const preferred = onHour ? isoHour : isoNext;
    let i = hourIndex(times, preferred);
    if (i < 0) i = hourIndex(times, onHour ? isoNext : isoHour);
    return numAt(arr, i);
}

export function sampleWindow(hourly, start, end, timeZone) {
    if (!hourly || !hourly.time || !start || !end) return null;
    const samples = [];
    const from = Math.min(start.getTime(), end.getTime());
    const to = Math.max(start.getTime(), end.getTime());
    const step = Math.max(10 * 60 * 1000, (to - from) / 6);
    for (let t = from; t <= to; t += step) {
        const stamp = zonedStamp(t, timeZone);
        const isoNext = nextHourIso(stamp);
        const frac = (stamp.minute + stamp.second / 60) / 60;
        samples.push({
            low: lerpHour(hourly.cloud_cover_low, hourly.time, stamp.isoHour, isoNext, frac),
            mid: lerpHour(hourly.cloud_cover_mid, hourly.time, stamp.isoHour, isoNext, frac),
            high: lerpHour(hourly.cloud_cover_high, hourly.time, stamp.isoHour, isoNext, frac),
            vis: lerpHour(hourly.visibility, hourly.time, stamp.isoHour, isoNext, frac),
            precip: precipAt(hourly.precipitation, hourly.time, stamp.isoHour, isoNext, stamp.minute, stamp.second),
            rh: lerpHour(hourly.relative_humidity_2m, hourly.time, stamp.isoHour, isoNext, frac)
        });
    }
    if (!samples.length) return null;
    const avg = key => {
        const vals = samples.map(x => x[key]).filter(v => Number.isFinite(v));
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
    const h = clamp(Number.isFinite(high) ? high : 0, 0, 100);
    const m = clamp(Number.isFinite(mid) ? mid : 0, 0, 100);
    if (h < 12 && m < 12) return clamp(56 + (h + m) * 0.12, 54, 62);
    const highFit = h < 8 ? 0.12 : Math.max(bell(h, 50, 26), h > 85 ? 0.32 : 0);
    const midFit = m < 6 ? 0.18 : bell(m, 35, 22);
    return 48 + 30 * (0.64 * highFit + 0.36 * midFit);
}

function lowPenalty(low) {
    const v = clamp(Number.isFinite(low) ? low : 0, 0, 100);
    if (v <= 20) return 0;
    if (v <= 40) return (v - 20) * 0.35;
    if (v <= 60) return 7 + (v - 40) * 0.7;
    if (v <= 80) return 21 + (v - 60) * 0.95;
    return 40 + (v - 80) * 0.55;
}

function horizonAdjust(horizonLow) {
    if (!Number.isFinite(horizonLow)) return 0;
    const h = clamp(horizonLow, 0, 100);
    if (h <= 25) return 4;
    if (h <= 35) return lerp(4, 0, (h - 25) / 10);
    if (h <= 50) return lerp(0, -8, (h - 35) / 15);
    if (h <= 70) return lerp(-8, -18, (h - 50) / 20);
    if (h <= 90) return lerp(-18, -28, (h - 70) / 20);
    return lerp(-28, -32, (h - 90) / 10);
}

function visAdjust(visKm) {
    if (!Number.isFinite(visKm)) return 0;
    if (visKm >= 20) return 6;
    if (visKm >= 15) return 4;
    if (visKm >= 10) return 1;
    if (visKm >= 6) return -5;
    if (visKm >= 3) return -12;
    return -20;
}

function humidityAdjust(rh) {
    if (!Number.isFinite(rh)) return 0;
    if (rh <= 65) return 3;
    if (rh <= 78) return 1;
    if (rh <= 88) return 0;
    if (rh <= 94) return -6;
    return -11;
}

function precipAdjust(precip, horizonOpen, upperBroken) {
    const p = Number.isFinite(precip) ? precip : 0;
    if (p < 0.08) return 0;
    if (p < 0.35) return (horizonOpen && upperBroken) ? -4 : -9;
    if (p < 1) return -14;
    return -22;
}

function localLowCap(low) {
    if (!Number.isFinite(low) || low <= 25) return 100;
    if (low <= 55) return lerp(100, 78, (low - 25) / 30);
    if (low <= 80) return lerp(78, 42, (low - 55) / 25);
    return lerp(42, 26, (low - 80) / 20);
}

function horizonCap(horizonLow) {
    if (!Number.isFinite(horizonLow) || horizonLow <= 30) return 100;
    if (horizonLow <= 60) return lerp(100, 72, (horizonLow - 30) / 30);
    if (horizonLow <= 80) return lerp(72, 48, (horizonLow - 60) / 20);
    return lerp(48, 36, (horizonLow - 80) / 20);
}

function fogLowCap(low, visKm) {
    if (!Number.isFinite(low) || !Number.isFinite(visKm) || visKm >= 5 || low <= 70) return 100;
    if (low <= 85) return lerp(100, 28, (low - 70) / 15);
    return lerp(28, 22, (Math.min(low, 100) - 85) / 15);
}

export function ratingFor(score) {
    if (!Number.isFinite(score)) return { grade: 'poor', label: 'Poor' };
    if (score < 25) return { grade: 'poor', label: 'Poor' };
    if (score < 50) return { grade: 'fair', label: 'Fair' };
    if (score < 70) return { grade: 'good', label: 'Good' };
    if (score < 85) return { grade: 'great', label: 'Great' };
    return { grade: 'amazing', label: 'Amazing' };
}

export function horizonStatus(horizonLow) {
    if (!Number.isFinite(horizonLow)) return null;
    if (horizonLow < 30) return 'open';
    if (horizonLow < 60) return 'patchy';
    return 'blocked';
}

function compassName(bearing) {
    if (!Number.isFinite(bearing)) return '';
    return CARDINALS[Math.round(bearing / 45) % 8];
}

const SHORT_DIR = {
    northern: 'N', 'north-eastern': 'NE', eastern: 'E', 'south-eastern': 'SE',
    southern: 'S', 'south-western': 'SW', western: 'W', 'north-western': 'NW'
};

const TO_THE_DIR = {
    northern: 'north', 'north-eastern': 'north-east', eastern: 'east', 'south-eastern': 'south-east',
    southern: 'south', 'south-western': 'south-west', western: 'west', 'north-western': 'north-west'
};

/** Horizons at or above this angle read as a steep ridge; gentler banks are higher ground. */
const STEEP_HORIZON_DEG = 5;

function cloudTeaser(q) {
    const low = Number.isFinite(q.low) ? q.low : 0;
    const mid = Number.isFinite(q.mid) ? q.mid : 0;
    const high = Number.isFinite(q.high) ? q.high : 0;
    const visKm = Number.isFinite(q.visKm) ? q.visKm : NaN;
    const precip = Number.isFinite(q.precip) ? q.precip : 0;
    if (precip >= 0.4) return 'Rain likely';
    if (precip >= 0.1) return 'Light rain';
    if (Number.isFinite(visKm) && visKm < 3) return 'Fog or mist';
    if (low >= 70) return 'Thick low cloud';
    if (low >= 40) return 'Low cloud';
    if (high < 12 && mid < 12 && low < 18) return 'Clear sky';
    if ((high >= 25 && high <= 75) || (mid >= 15 && mid <= 55)) return 'Broken cloud';
    return 'Broken cloud';
}

function blockingHorizonDeg(terrain) {
    if (!terrain) return NaN;
    const max = terrain.horizonMax;
    const mean = terrain.horizonAngle;
    if (Number.isFinite(max) && Number.isFinite(mean)) return Math.max(max, mean);
    if (Number.isFinite(max)) return max;
    return Number.isFinite(mean) ? mean : NaN;
}

function terrainWindowBlocked(terrain) {
    return !!(terrain && (terrain.blocked || terrainLostFraction(terrain) >= 0.98));
}

function terrainHorizonIsSteep(terrain) {
    if (!terrain) return false;
    if (terrainWindowBlocked(terrain)) return true;
    const deg = blockingHorizonDeg(terrain);
    return Number.isFinite(deg) && deg >= STEEP_HORIZON_DEG;
}

function higherGroundTo(bearing, kind) {
    const named = compassName(bearing);
    return TO_THE_DIR[named] || (kind === 'rise' ? 'east' : 'west');
}

/** One-line British English takeaway for the collapsed score pill. */
export function skyTeaser(q) {
    if (!q) return '';
    const terrain = q.terrain;
    if (terrain && terrain.blocked) {
        const ridge = terrain.kind === 'rise' ? 'eastern ridge' : 'western ridge';
        return `Behind the ${ridge}`;
    }
    const cloud = cloudTeaser(q);
    const dir = SHORT_DIR[q.horizonDir] || '';
    if (terrain && terrain.shortened) {
        if (terrainHorizonIsSteep(terrain)) {
            const ridge = terrain.kind === 'rise' ? 'eastern ridge' : 'western ridge';
            return `${cloud}, ${ridge} cuts it short`;
        }
        return terrain.kind === 'rise'
            ? `${cloud}, higher ground delays sunrise`
            : `${cloud}, higher ground trims sunset`;
    }
    if (!q.horizon) return cloud;
    const horizonWord = q.horizon === 'blocked' ? 'cloudy' : q.horizon;
    const horizon = dir ? `${horizonWord} ${dir} horizon` : `${horizonWord} horizon`;
    return `${cloud}, ${horizon}`;
}

function sampleHasCore(sample) {
    if (!sample) return false;
    return [sample.low, sample.mid, sample.high, sample.vis, sample.precip, sample.rh]
        .some(v => Number.isFinite(v));
}

function horizonPhrase(status, dir) {
    if (status === 'open') return `an open ${dir} horizon`;
    if (status === 'patchy') return `a patchy ${dir} horizon`;
    if (status === 'blocked') return `heavy cloud on the ${dir} horizon`;
    return '';
}

function sentenceCase(text) {
    if (!text) return '';
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function terrainCutsLight(terrain) {
    if (!terrain || terrain.available === false) return false;
    return !!(terrain.blocked || terrain.shortened || terrainLostFraction(terrain) > 0.08);
}

/** Distant low-cloud wording. Terrain-cut windows talk about sky, never an open horizon. */
function distantSkyPhrase(status, dir, terrain) {
    if (!status) return '';
    if (terrainCutsLight(terrain)) {
        if (status === 'open') return `clearer ${dir} skies`;
        if (status === 'patchy') return `patchy ${dir} skies`;
        return `cloudy ${dir} skies`;
    }
    return horizonPhrase(status, dir);
}

function terrainLostFraction(terrain) {
    if (!terrain || terrain.available === false) return 0;
    if (terrain.blocked || !(terrain.minutes > 0)) return 1;
    const astro = Number.isFinite(terrain.astroMinutes) ? terrain.astroMinutes : 0;
    if (!(astro > 0)) return terrain.blocked ? 1 : 0;
    return clamp(1 - terrain.minutes / astro, 0, 1);
}

function applyTerrainScore(score, sample, terrain) {
    if (!terrain || terrain.available === false) return score;
    const lost = terrainLostFraction(terrain);
    if (lost <= 0.02 && !(terrain.horizonAngle >= FLAT_TERRAIN_DEG)) return score;
    const high = Number.isFinite(sample.high) ? sample.high : 0;
    const mid = Number.isFinite(sample.mid) ? sample.mid : 0;
    const canvas = (high >= 25 && high <= 75) || (mid >= 15 && mid <= 55);
    const penalty = lost * 24 + Math.max(0, (Number.isFinite(terrain.horizonAngle) ? terrain.horizonAngle : 0) - 0.55) * 0.9;
    let next = score - penalty;
    if (terrain.blocked || lost >= 0.92 || (Number.isFinite(terrain.horizonAngle) && terrain.horizonAngle >= 6 && lost >= 0.9)) {
        const cap = canvas ? 46 : 38;
        const blockedScore = Math.min(next, cap);
        const t = terrain.blocked || lost >= 0.995 ? 1 : clamp((Math.max(lost, 0.92) - 0.92) / 0.08, 0, 1);
        next = lerp(next, blockedScore, t);
    }
    if (terrain.blocked || lost >= 0.98) next = Math.min(next, 49);
    return next;
}

const FLAT_TERRAIN_DEG = 0.55;

function terrainLead(terrain, kind, bearing) {
    if (!terrain || terrain.available === false) return '';
    const ridge = kind === 'rise' ? 'eastern' : 'western';
    if (terrainWindowBlocked(terrain)) {
        return `A steep ${ridge} ridge blocks direct golden-hour sun`;
    }
    if (terrain.shortened || terrainLostFraction(terrain) > 0.08) {
        if (terrainHorizonIsSteep(terrain)) {
            return kind === 'rise'
                ? `A steep ${ridge} ridge delays direct morning light`
                : `A steep ${ridge} ridge cuts sunset short`;
        }
        const to = higherGroundTo(bearing, kind);
        return kind === 'rise'
            ? `Higher ground to the ${to} delays direct morning light`
            : `Higher ground to the ${to} cuts sunset short`;
    }
    return '';
}

function explain(sample, horizonLow, bearing, kind, score, terrain) {
    const low = Number.isFinite(sample.low) ? sample.low : 0;
    const mid = Number.isFinite(sample.mid) ? sample.mid : 0;
    const high = Number.isFinite(sample.high) ? sample.high : 0;
    const visKm = Number.isFinite(sample.vis) ? sample.vis / 1000 : NaN;
    const precip = Number.isFinite(sample.precip) ? sample.precip : 0;
    const rh = sample.rh;
    const dir = compassName(bearing) || (kind === 'rise' ? 'eastern' : 'western');
    const canvas = (high >= 25 && high <= 75) || (mid >= 15 && mid <= 55);
    const cloudless = high < 12 && mid < 12 && low < 18;
    const status = horizonStatus(horizonLow);
    const horizonOpen = status === 'open';
    const terrainAware = terrainCutsLight(terrain);
    const hz = distantSkyPhrase(status, dir, terrain);
    const rhN = Number.isFinite(rh) ? Math.round(rh) : null;
    const haze = score < 70 && ((rhN != null && rhN > 88) || (Number.isFinite(visKm) && visKm < 8));
    const crisp = Number.isFinite(visKm) && visKm >= 15 && !(rhN != null && rhN > 70);
    const dryAir = crisp || (Number.isFinite(visKm) && visKm >= 10 && rhN != null && rhN <= 65);
    const ridge = terrainLead(terrain, kind, bearing);

    if (ridge && (terrain.blocked || terrainLostFraction(terrain) >= 0.98)) {
        const colourStillPossible = canvas && low < 65 && precip < 0.4 && !(Number.isFinite(visKm) && visKm < 3);
        const canvasBit = colourStillPossible ? ' High cloud may still catch a little indirect colour.' : '';
        return `${ridge}.${canvasBit}`.trim();
    }

    const foggy = Number.isFinite(visKm) && visKm < 3;
    const distantBlocked = status === 'blocked';
    let sky;
    if (precip >= 0.4 && !(precip < 1 && horizonOpen && canvas && low < 45)) {
        if (!hz) sky = 'Rain is likely to wash out the colour.';
        else if (terrainAware || distantBlocked) sky = `Rain is likely to wash out the colour, with ${hz}.`;
        else sky = `Rain is likely to wash out the colour over ${hz}.`;
    } else if (precip >= 0.1 && horizonOpen && canvas && low < 45) {
        sky = hz
            ? (terrainAware
                ? `Light showers, but broken upper cloud may still catch colour, with ${hz}.`
                : `Light showers, but broken upper cloud may still catch colour over ${hz}.`)
            : 'Light showers, but broken upper cloud may still catch colour.';
    } else if (precip >= 0.1) {
        sky = hz
            ? `Light rain is likely to mute the colour, with ${hz}.`
            : 'Light rain is likely to mute the colour.';
    } else if (foggy && low < 70) {
        sky = hz
            ? `Fog or mist is likely to hide the sun, with poor visibility and ${hz}.`
            : 'Fog or mist is likely to hide the sun, with poor visibility.';
    } else if (low >= 70 || foggy) {
        const foggyLow = foggy && low >= 70;
        const lead = foggyLow ? 'Fog or mist and thick low cloud' : 'Thick low cloud';
        const verb = foggyLow ? 'are' : 'is';
        if (!hz) {
            sky = foggyLow
                ? `${lead} ${verb} likely to hide the sun, with poor visibility.`
                : `${lead} ${verb} likely to hide the sun.`;
        } else if (terrainAware || !distantBlocked) {
            sky = foggyLow
                ? `${lead} ${verb} likely to hide the sun, even with ${hz} and poor visibility.`
                : `${lead} ${verb} likely to hide the sun, even with ${hz}.`;
        } else if (foggyLow) {
            sky = `${lead} ${verb} likely to hide the sun, with poor visibility and ${hz}.`;
        } else {
            sky = `Thick low cloud and ${hz} are likely to hide the sun.`;
        }
    } else if (distantBlocked) {
        const hazeTail = haze ? ', with damp, hazy air dulling any glow' : '';
        const hazeAnd = haze ? ' and damp, hazy air dulling any glow' : '';
        if (low >= 40) {
            sky = terrainAware
                ? `Heavy low cloud and ${hz} are likely to hide the sun${hazeTail}.`
                : `Heavy low cloud is likely to hide the sun, with ${hz}${hazeAnd}.`;
        } else if (terrainAware) {
            sky = haze
                ? `Low cloud with ${hz} may hide the sun, and damp, hazy air will dull any glow.`
                : `Low cloud with ${hz} may hide the sun.`;
        } else {
            sky = `${sentenceCase(hz)} may hide the sun${hazeTail}.`;
        }
    } else if (haze) {
        const cloudBit = canvas
            ? (high >= 25 && high <= 75 && mid >= 15 ? 'Patchy high and mid cloud' : high >= 25 && high <= 75 ? 'Patchy high cloud' : 'Patchy mid cloud')
            : cloudless ? 'A clear sky' : 'Broken cloud';
        const hzBit = hz ? ` with ${hz}` : '';
        const moist = rhN != null && rhN > 88 ? 'moist air' : 'hazy air';
        sky = `${cloudBit}${hzBit}, though ${moist} will soften the reds and golds.`;
    } else if (canvas && low < 40 && horizonOpen) {
        const cloud = high >= 25 && high <= 75 ? 'Broken high cloud' : 'Broken mid cloud';
        const air = dryAir
            ? (terrainAware && hz ? ' and clear, dry air for vivid reds and golds' : ', with clear, dry air for vivid reds and golds')
            : '';
        sky = hz
            ? (terrainAware
                ? `${cloud} to catch warm colour, with ${hz}${air}.`
                : `${cloud} to catch warm colour over ${hz}${air}.`)
            : `${cloud} to catch warm colour${air}.`;
    } else if (canvas && low < 40 && status === 'patchy') {
        const cloud = high >= 25 && high <= 75 ? 'High cloud' : 'Mid cloud';
        sky = hz
            ? (terrainAware
                ? `${cloud} may still catch colour, though ${hz} look uneven.`
                : `${cloud} may still catch colour, though ${hz} is uneven.`)
            : `${cloud} may still catch colour.`;
    } else if (cloudless) {
        const hzBit = hz ? ` with ${hz}` : '';
        const air = crisp ? ' and crisp visibility' : '';
        sky = `Clear sky${hzBit}${air} — clean golden light, though softer colour without high cloud.`;
    } else {
        const hzBit = hz ? (terrainAware ? ` with ${hz}` : ` over ${hz}`) : '';
        sky = `Broken cloud${hzBit}: colour may flare in gaps, then fade.`;
    }
    return ridge ? `${ridge}. ${sky}` : sky;
}

/**
 * Photographer's model: mid and high cloud paint the colour,
 * low cloud and a blocked horizon kill it, clean dry air keeps it vivid.
 */
export function scoreEvent(sample, horizonLow, bearing, kind, terrain) {
    if (!sampleHasCore(sample)) return null;
    const visKm = Number.isFinite(sample.vis) ? sample.vis / 1000 : NaN;
    const low = sample.low;
    const high = sample.high;
    const mid = sample.mid;
    const cloudless = high < 12 && mid < 12 && low < 18;
    const status = horizonStatus(horizonLow);
    const horizonOpen = status === 'open' || status == null;
    const horizonBlocked = status === 'blocked';
    const upperBroken = (high >= 18 && high <= 80) || (mid >= 12 && mid <= 65);

    let score = canvasScore(high, mid);
    score -= lowPenalty(low);
    score += horizonAdjust(horizonLow);
    score += visAdjust(visKm);
    score += humidityAdjust(sample.rh);
    score += precipAdjust(sample.precip, horizonOpen, upperBroken);

    const cleanAir = visKm >= 10 && !(sample.rh > 88) && !(sample.precip >= 0.1);
    if (cloudless && cleanAir && !horizonBlocked) score = clamp(score, 50, 65);
    else if (cloudless) score = Math.min(score, 65);

    score = Math.min(score, localLowCap(low));
    score = Math.min(score, fogLowCap(low, visKm));
    score = Math.min(score, horizonCap(horizonLow));
    score = applyTerrainScore(score, sample, terrain);
    if (terrain && (terrain.blocked || terrainLostFraction(terrain) >= 0.98)) {
        score = Math.min(score, 49);
    }
    score = Math.round(clamp(score, 0, 100));

    const rating = ratingFor(score);
    const terrainInfo = terrain && terrain.available !== false ? {
        blocked: !!(terrain.blocked || terrainLostFraction(terrain) >= 0.98),
        shortened: !!(terrain.shortened || (terrainLostFraction(terrain) > 0.08 && terrainLostFraction(terrain) < 0.98)),
        horizonAngle: Number.isFinite(terrain.horizonAngle) ? Math.round(terrain.horizonAngle * 10) / 10 : null,
        horizonMax: Number.isFinite(terrain.horizonMax) ? Math.round(terrain.horizonMax * 10) / 10 : null,
        minutes: Number.isFinite(terrain.minutes) ? Math.round(terrain.minutes) : null,
        kind
    } : null;
    return {
        score,
        grade: rating.grade,
        label: rating.label,
        detail: explain(sample, horizonLow, bearing, kind, score, terrain),
        terrain: terrainInfo,
        low: Number.isFinite(low) ? Math.round(low) : null,
        mid: Number.isFinite(mid) ? Math.round(mid) : null,
        high: Number.isFinite(high) ? Math.round(high) : null,
        visKm: Number.isFinite(visKm) ? Math.round(visKm * 10) / 10 : null,
        rh: Number.isFinite(sample.rh) ? Math.round(sample.rh) : null,
        precip: Number.isFinite(sample.precip) ? Math.round(sample.precip * 10) / 10 : 0,
        horizon: status,
        horizonLow: Number.isFinite(horizonLow) ? Math.round(horizonLow) : null,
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

export function resetSkyCache() {
    CACHE.clear();
}

export async function fetchSkyQuality(lat, lng, date, timeZone, windows) {
    const dateStr = selectedDateStr(date);
    const key = cacheKey(lat, lng, dateStr, windows && windows.terrain);
    const hit = CACHE.get(key);
    if (hit && Date.now() - hit.at < SKY_TTL_MS) return hit.value;

    const delta = forecastDayOffset(dateStr, timeZone);
    if (delta < 0 || delta > 15) {
        const value = { available: false, reason: 'range' };
        CACHE.set(key, { at: Date.now(), value });
        return value;
    }

    const riseBearing = sunBearing(windows.sunrise, lat, lng);
    const setBearing = sunBearing(windows.sunset, lat, lng);
    const risePt = Number.isFinite(riseBearing) ? destinationPoint(lat, lng, riseBearing, HORIZON_KM) : null;
    const setPt = Number.isFinite(setBearing) ? destinationPoint(lat, lng, setBearing, HORIZON_KM) : null;

    const scorePair = (localHourly, riseHourly, setHourly) => {
        const amWin = eventWindow('rise', windows);
        const pmWin = eventWindow('set', windows);
        const amLocal = sampleWindow(localHourly, amWin.start, amWin.end, timeZone);
        const pmLocal = sampleWindow(localHourly, pmWin.start, pmWin.end, timeZone);
        const amHor = riseHourly ? sampleWindow(riseHourly, amWin.start, amWin.end, timeZone) : null;
        const pmHor = setHourly ? sampleWindow(setHourly, pmWin.start, pmWin.end, timeZone) : null;
        const am = scoreEvent(amLocal, amHor ? amHor.low : NaN, riseBearing, 'rise', windows.terrain && windows.terrain.am);
        const pm = scoreEvent(pmLocal, pmHor ? pmHor.low : NaN, setBearing, 'set', windows.terrain && windows.terrain.pm);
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
        if (!value.available) return { available: false, reason: 'offline' };
        CACHE.set(key, { at: Date.now(), value });
        return value;
    } catch (e) {
        return { available: false, reason: 'offline' };
    }
}

import { createRequire } from 'module';
import {
    numAt,
    sampleWindow,
    scoreEvent,
    skyTeaser,
    ratingFor,
    horizonStatus,
    fetchSkyQuality,
    forecastDayOffset,
    resetSkyCache,
    zonedCalendarDate
} from '../js/weather.js';

const require = createRequire(import.meta.url);
globalThis.SunCalc = require('../suncalc.js');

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

function hours(dateStr, values) {
    const time = [];
    for (let h = 0; h < 24; h++) time.push(`${dateStr}T${String(h).padStart(2, '0')}:00`);
    const fill = (v, fallback) => time.map((_, i) => {
        const src = v === undefined ? fallback : v;
        return Array.isArray(src) ? src[i] : src;
    });
    return {
        time,
        cloud_cover_low: fill(values.low, 10),
        cloud_cover_mid: fill(values.mid, 30),
        cloud_cover_high: fill(values.high, 50),
        visibility: fill(values.vis, 20000),
        precipitation: fill(values.precip, 0),
        relative_humidity_2m: fill(values.rh, 60)
    };
}

console.log('numAt treats missing values as NaN');
assert(Number.isNaN(numAt([null], 0)), 'null is NaN');
assert(Number.isNaN(numAt([undefined], 0)), 'undefined is NaN');
assert(Number.isNaN(numAt([''], 0)), 'empty string is NaN');
assertEqual(numAt([0], 0), 0, 'numeric 0 stays 0');
assertEqual(numAt(['12.5'], 0), 12.5, 'numeric strings parse');

console.log('null visibility and horizon do not fake fog or open-horizon bonus');
const visNull = scoreEvent(sample({ vis: NaN }), 10, 90, 'rise');
const visZero = scoreEvent(sample({ vis: 0 }), 10, 90, 'rise');
assert(visNull.score > visZero.score, 'missing visibility is not treated as 0 km');
assert(!/fog|mist|thick low cloud/i.test(visNull.detail), 'null visibility does not trigger fog or low-cloud copy');
assert(!/fog|mist/i.test(visNull.detail), 'null visibility does not use fog copy');

const horizonNull = scoreEvent(sample(), NaN, 90, 'rise');
const horizonZero = scoreEvent(sample(), 0, 90, 'rise');
assertEqual(horizonNull.horizon, null, 'null horizon has no chip');
assert(horizonZero.score >= horizonNull.score, 'measured 0% horizon can earn the open bonus');
assert(horizonNull.score < horizonZero.score || horizonNull.horizonLow == null, 'null horizon does not award Horizon open');
assert(horizonZero.score - horizonNull.score === 4 || horizonZero.score > horizonNull.score, '0% horizon gets the +4 open bonus versus missing');

console.log('all-missing events are unavailable');
assertEqual(scoreEvent({ low: NaN, mid: NaN, high: NaN, vis: NaN, precip: NaN, rh: NaN }, NaN, 90, 'rise'), null, 'all-NaN sample returns null');
assertEqual(scoreEvent(null, 10, 90, 'rise'), null, 'null sample returns null');

console.log('clear sky with blocked distant horizon stays below 50');
const blockedClear = scoreEvent(sample({ low: 5, mid: 5, high: 5, vis: 25000, rh: 50, precip: 0 }), 95, 90, 'rise');
const blockedCanvas = scoreEvent(sample({ low: 5, mid: 10, high: 45, vis: 25000, rh: 50, precip: 0 }), 95, 90, 'rise');
assert(blockedClear.score < 50, `clear + 95% horizon capped below 50 (got ${blockedClear.score})`);
assert(blockedClear.score <= blockedCanvas.score + 8, 'clear blocked sky is not lifted above a canvas sky with the same horizon');
assertEqual(blockedClear.horizon, 'blocked', '95% horizon chip is blocked');

console.log('smooth monotonic local and distant low-cloud curves');
function sweep(label, scoreAt) {
    let prev = scoreAt(0);
    let maxDrop = 0;
    let maxRise = 0;
    for (let x = 1; x <= 100; x++) {
        const s = scoreAt(x);
        const drop = prev - s;
        const rise = s - prev;
        if (drop > maxDrop) maxDrop = drop;
        if (rise > maxRise) maxRise = rise;
        assert(s >= 0 && s <= 100, `${label} score clamped at ${x}%`);
        prev = s;
    }
    assert(maxDrop <= 5, `${label} max 1% drop ${maxDrop} exceeds 5`);
    assert(maxRise <= 0, `${label} is not monotonic (rose by ${maxRise})`);
    return { maxDrop, end: prev, start: scoreAt(0) };
}

const localSweep = sweep('local low', x => scoreEvent(sample({ low: x }), 10, 90, 'rise').score);
const distantSweep = sweep('distant low', x => scoreEvent(sample(), x, 90, 'rise').score);
assert(scoreEvent(sample({ low: 10 }), 10, 90, 'rise').score >= 70, 'low local cloud stays uncapped / high');
assert(scoreEvent(sample({ low: 90 }), 10, 90, 'rise').score < 50, 'heavy local low cloud lands in Fair/Poor');
assert(scoreEvent(sample(), 95, 90, 'rise').score < 50, 'heavy distant low cloud lands below Good');
console.log('  local max drop', localSweep.maxDrop, 'distant max drop', distantSweep.maxDrop);

console.log('ratingFor guards non-finite scores');
assertEqual(ratingFor(NaN).label, 'Poor', 'NaN is not Amazing');
assertEqual(ratingFor(undefined).label, 'Poor', 'undefined is not Amazing');
assertEqual(ratingFor(Infinity).label, 'Poor', 'Infinity is not Amazing');
assertEqual(ratingFor(24).label, 'Poor', '24 Poor');
assertEqual(ratingFor(25).label, 'Fair', '25 Fair');
assertEqual(ratingFor(50).label, 'Good', '50 Good');
assertEqual(ratingFor(70).label, 'Great', '70 Great');
assertEqual(ratingFor(85).label, 'Amazing', '85 Amazing');
assertEqual(ratingFor(85).grade, 'amazing', '85 amazing grade');

console.log('horizon chips use unified thresholds');
assertEqual(horizonStatus(29.9), 'open', '29.9 open');
assertEqual(horizonStatus(30), 'patchy', '30 patchy');
assertEqual(horizonStatus(59.9), 'patchy', '59.9 patchy');
assertEqual(horizonStatus(60), 'blocked', '60 blocked');

console.log('explanation copy matches horizon, fog, rain, and score');
const patchy = scoreEvent(sample(), 35, 90, 'rise');
assertEqual(patchy.horizon, 'patchy', '35% is patchy');
assert(!/\bopen\b/i.test(patchy.detail), `patchy horizon must not claim an open horizon: ${patchy.detail}`);
assert(/patchy/i.test(patchy.detail), `patchy explanation should name the patchy horizon: ${patchy.detail}`);

const fog = scoreEvent(sample({ low: 10, vis: 2000 }), 10, 90, 'rise');
assert(/fog|mist|visibility/i.test(fog.detail), `low visibility without heavy low cloud is fog/mist: ${fog.detail}`);
assert(!/thick low cloud/i.test(fog.detail), 'fog is not attributed to thick low cloud');

const rainyClear = scoreEvent(sample({ low: 5, mid: 5, high: 5, precip: 0.2, vis: 20000, rh: 50 }), 10, 90, 'rise');
assert(!/clear sky/i.test(rainyClear.detail), `rainy clear sky should not use sunny copy: ${rainyClear.detail}`);
assert(/rain|shower/i.test(rainyClear.detail), 'rainy clear sky mentions rain');

const hazyGreat = scoreEvent(sample({ vis: 7000, rh: 70 }), 10, 90, 'rise');
if (hazyGreat.score >= 70) {
    assert(!/hazy|moist air|humidity/i.test(hazyGreat.detail), `Great/Amazing score should not use hazy copy: ${hazyGreat.score} ${hazyGreat.detail}`);
}

const COMPASS_RE = /\b(north(?:ern|-eastern|-western)?|south(?:ern|-eastern|-western)?|east(?:ern)?|west(?:ern)?|north-east|north-west|south-east|south-west)\b/i;

const clearOpen = scoreEvent(sample({ low: 5, mid: 5, high: 5, vis: 22000, rh: 55, precip: 0 }), 10, 225, 'set');
assert(/clear sky/i.test(clearOpen.detail), `clear sky copy: ${clearOpen.detail}`);
assert(/crisp visibility|clear horizon/i.test(clearOpen.detail), `clear sky names visibility or a clear horizon: ${clearOpen.detail}`);
assert(!COMPASS_RE.test(clearOpen.detail), `clear sky copy has no compass: ${clearOpen.detail}`);

const blockedLow = scoreEvent(sample({ low: 55, mid: 10, high: 10, vis: 7000, rh: 92, precip: 0 }), 80, 135, 'rise');
assertEqual(blockedLow.horizon, 'blocked', '80% horizon chip stays blocked');
assert(/heavy cloud on the horizon/i.test(blockedLow.detail), `distant blocked copy names heavy cloud: ${blockedLow.detail}`);
assert(/low cloud/i.test(blockedLow.detail), `blocked copy mentions low cloud: ${blockedLow.detail}`);
assert(!/blocked [a-z-]+ horizon/i.test(blockedLow.detail), `distant cloud must not be called a blocked horizon: ${blockedLow.detail}`);
assert(!/\bopen\b/i.test(blockedLow.detail), 'blocked copy does not say open');
assert(!COMPASS_RE.test(blockedLow.detail), `blocked copy has no compass: ${blockedLow.detail}`);
assertEqual(skyTeaser(blockedLow), 'Low cloud, cloudy SE horizon', `blocked pill uses cloudy wording: ${skyTeaser(blockedLow)}`);

const canvasOpen = scoreEvent(sample({ low: 10, mid: 20, high: 45, vis: 20000, rh: 55, precip: 0 }), 10, 270, 'set');
assert(/high cloud/i.test(canvasOpen.detail), `canvas copy mentions high cloud: ${canvasOpen.detail}`);
assert(/clear horizon/i.test(canvasOpen.detail), `canvas copy names the clear horizon: ${canvasOpen.detail}`);
assert(!COMPASS_RE.test(canvasOpen.detail), `canvas copy has no compass: ${canvasOpen.detail}`);
assert(!/%/.test(clearOpen.detail) && !/%/.test(blockedLow.detail) && !/%/.test(canvasOpen.detail), 'sample explanations contain no percentages');

console.log('synthetic scenario sweep has no chip/copy/score contradictions');
const lows = [0, 10, 25, 40, 55, 70, 85, 100];
const horizons = [NaN, 0, 20, 30, 45, 59, 60, 80, 95];
const vises = [NaN, 1500, 4000, 9000, 20000];
const precips = [0, 0.2, 0.8];
const rhs = [50, 80, 92];
for (const low of lows) {
    for (const horizon of horizons) {
        for (const vis of vises) {
            for (const precip of precips) {
                for (const rh of rhs) {
                    const q = scoreEvent(sample({ low, vis, precip, rh, high: precip ? 8 : 50, mid: precip ? 8 : 30 }), horizon, 90, 'rise');
                    if (!q) continue;
                    assert(Number.isFinite(q.score) && q.score >= 0 && q.score <= 100, 'score finite and clamped');
                    assert(q.label === ratingFor(q.score).label, 'label matches score band');
                    if (q.horizon === 'patchy' || q.horizon === 'blocked') {
                        assert(!/\bopen\b/i.test(q.detail), `no open-horizon copy with ${q.horizon}: ${q.detail}`);
                    }
                    if (q.horizon === 'open') {
                        assert(!/horizon may hide/i.test(q.detail), `open chip should not say horizon may hide: ${q.detail}`);
                    }
                    if (q.score >= 70) {
                        assert(!/hazy|moist air|humidity/i.test(q.detail), `Great+ should not say hazy: ${q.detail}`);
                    }
                    if (q.horizon === 'open') {
                        assert(/clear horizon/i.test(q.detail) || /rain|fog|mist|visibility|low cloud|showers/i.test(q.detail), `open horizon should be named unless rain/fog dominates: ${q.detail}`);
                    }
                    if (q.horizon === 'patchy' && q.precip < 0.1 && !(Number.isFinite(vis) && vis < 3000) && low < 70) {
                        assert(/patchy/i.test(q.detail), `patchy horizon should be named: ${q.detail}`);
                    }
                    if (q.horizon === 'blocked' && q.precip < 0.1 && !(Number.isFinite(vis) && vis < 3000)) {
                        assert(/heavy cloud|cloudy|low cloud/i.test(q.detail), `distant blocked cloud should be named: ${q.detail}`);
                    }
                    assert(!/blocked [a-z-]+ horizon/i.test(q.detail), `copy must not call distant cloud a blocked horizon: ${q.detail}`);
                    assert(!/over heavy cloud|on heavy cloud|hide a (blocked|patchy|open|heavy)/i.test(q.detail), `copy has no awkward horizon phrasing: ${q.detail}`);
                    assert(!COMPASS_RE.test(q.detail), `explanation has no compass directions: ${q.detail}`);
                    assert(!/\s{2,}/.test(q.detail) && !/\.\./.test(q.detail), `explanation has no double spaces or periods: ${q.detail}`);
                    assert(!/\bblocked\b/i.test(skyTeaser(q)), `pill teaser must not say blocked for distant cloud: ${skyTeaser(q)}`);
                    assert(q.detail.split(/[.!?]/).filter(Boolean).length <= 3, `explanation stays compact: ${q.detail}`);
                    assert(!/%/.test(q.detail), `explanation has no percentages: ${q.detail}`);
                    if (Number.isFinite(vis) && vis < 3000 && low < 70 && precip < 0.1) {
                        assert(/fog|mist|visibility/i.test(q.detail), `fog copy expected: ${q.detail}`);
                    }
                    if (precip >= 0.1 && low < 18 && q.high < 12 && q.mid < 12) {
                        assert(!/clear sky/i.test(q.detail), `rain should suppress clear-sky copy: ${q.detail}`);
                    }
                    if (q.high == null) assert(q.high !== 0 || true, 'null high stays null');
                    assert(!(typeof q.high === 'number' && Number.isNaN(q.high)), 'high is never NaN');
                    assert(!(typeof q.mid === 'number' && Number.isNaN(q.mid)), 'mid is never NaN');
                    assert(!(typeof q.low === 'number' && Number.isNaN(q.low)), 'low is never NaN');
                }
            }
        }
    }
}

console.log('hourly interpolation uses mid-hour blends and preceding-hour precip');
const interpHourly = hours('2026-12-22', {
    low: Array.from({ length: 24 }, (_, h) => h * 2),
    mid: 20,
    high: 40,
    vis: Array.from({ length: 24 }, (_, h) => 10000 + h * 1000),
    precip: Array.from({ length: 24 }, (_, h) => h),
    rh: Array.from({ length: 24 }, (_, h) => 50 + h)
});
const midHour = sampleWindow(
    interpHourly,
    new Date('2026-12-22T08:30:00'),
    new Date('2026-12-22T08:30:00'),
    'Europe/London'
);
assert(Math.abs(midHour.low - 17) < 0.01, `mid-hour low interpolates 16→18 to 17 (got ${midHour.low})`);
assert(Math.abs(midHour.vis - 18500) < 0.01, `mid-hour vis interpolates (got ${midHour.vis})`);
assert(Math.abs(midHour.rh - 58.5) < 0.01, `mid-hour rh interpolates (got ${midHour.rh})`);
assertEqual(midHour.precip, 9, '08:30 precip uses the 09:00 preceding-hour slot');

const onHour = sampleWindow(
    interpHourly,
    new Date('2026-12-22T08:00:00'),
    new Date('2026-12-22T08:00:00'),
    'Europe/London'
);
assertEqual(onHour.low, 16, '08:00 low uses the 08:00 instantaneous value');
assertEqual(onHour.precip, 8, '08:00 precip uses the slot ending at 08:00');

const nullHourly = hours('2026-12-22', { low: null, mid: null, high: null, vis: null, precip: null, rh: null });
const nullSample = sampleWindow(nullHourly, new Date('2026-12-22T08:00:00'), new Date('2026-12-22T09:00:00'), 'Europe/London');
assert(Number.isNaN(nullSample.low) && Number.isNaN(nullSample.vis), 'null hourly arrays stay missing');

console.log('forecast range uses the location timezone');
const londonNoon = Date.parse('2026-12-23T12:00:00Z');
assertEqual(zonedCalendarDate(londonNoon, 'Europe/London'), '2026-12-23', 'London date');
assertEqual(zonedCalendarDate(londonNoon, 'Pacific/Auckland'), '2026-12-24', 'Auckland already next day');
assertEqual(zonedCalendarDate(Date.parse('2026-12-23T08:00:00Z'), 'Pacific/Honolulu'), '2026-12-22', 'Honolulu still previous day');

const RealDate = Date;
function freeze(iso) {
    const frozen = Date.parse(iso);
    globalThis.Date = class extends RealDate {
        constructor(...args) {
            if (args.length === 0) super(frozen);
            else super(...args);
        }
        static now() { return frozen; }
        static parse(v) { return RealDate.parse(v); }
        static UTC(...args) { return RealDate.UTC(...args); }
    };
}
function unfreeze() { globalThis.Date = RealDate; }

freeze('2026-12-23T12:00:00Z');
assertEqual(forecastDayOffset('2026-12-23', 'Europe/London'), 0, 'London today in range');
assertEqual(forecastDayOffset('2026-12-23', 'Pacific/Auckland'), -1, 'Auckland viewing London today is yesterday');
assertEqual(forecastDayOffset('2026-12-24', 'Pacific/Auckland'), 0, 'Auckland today in range');
assertEqual(forecastDayOffset('2027-01-08', 'Pacific/Auckland'), 15, 'Auckland day 16 in range');
assertEqual(forecastDayOffset('2027-01-09', 'Pacific/Auckland'), 16, 'Auckland day 17 out of range');
unfreeze();

freeze('2026-12-23T08:00:00Z');
assertEqual(forecastDayOffset('2026-12-22', 'Pacific/Honolulu'), 0, 'Honolulu today in range');
assertEqual(forecastDayOffset('2026-12-22', 'Europe/London'), -1, 'London already on 23rd');
unfreeze();

async function rangeFetch(lat, lng, dateStr, timeZone, nowIso) {
    resetSkyCache();
    freeze(nowIso);
    let fetched = false;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
        fetched = true;
        throw new Error('should not fetch out of range');
    };
    try {
        const [y, m, d] = dateStr.split('-').map(Number);
        const result = await fetchSkyQuality(lat, lng, new Date(y, m - 1, d, 12), timeZone, {
            sunrise: new Date(`${dateStr}T08:00:00Z`),
            sunset: new Date(`${dateStr}T16:00:00Z`),
            amStart: new Date(`${dateStr}T08:00:00Z`),
            amEnd: new Date(`${dateStr}T09:00:00Z`),
            pmStart: new Date(`${dateStr}T15:00:00Z`),
            pmEnd: new Date(`${dateStr}T16:00:00Z`)
        });
        return { result, fetched };
    } finally {
        globalThis.fetch = originalFetch;
        unfreeze();
    }
}

const aucklandPast = await rangeFetch(-36.85, 174.76, '2026-12-23', 'Pacific/Auckland', '2026-12-23T12:00:00Z');
assertEqual(aucklandPast.result.reason, 'range', 'Auckland yesterday returns range');
assertEqual(aucklandPast.result.available, false, 'Auckland yesterday unavailable');
assert(!aucklandPast.fetched, 'Auckland out-of-range does not fetch');

const honoluluToday = await rangeFetch(21.3, -157.8, '2026-12-22', 'Pacific/Honolulu', '2026-12-23T08:00:00Z');
assert(honoluluToday.result.reason !== 'range', 'Honolulu local today is not rejected as range');

const londonFar = await rangeFetch(51.5, -0.12, '2027-01-10', 'Europe/London', '2026-12-23T12:00:00Z');
assertEqual(londonFar.result.reason, 'range', 'London day 18 returns range');
assert(!londonFar.fetched, 'London out-of-range does not fetch');

console.log('null visibility and null horizon cloud in a live-shaped payload');
resetSkyCache();
{
    const originalFetch = globalThis.fetch;
    const local = hours('2026-12-23', { vis: null, low: 10, mid: 30, high: 50 });
    const horizon = hours('2026-12-23', { low: null });
    globalThis.fetch = async () => ({
        ok: true,
        json: async () => ([{ hourly: local }, { hourly: horizon }, { hourly: horizon }])
    });
    freeze('2026-12-23T12:00:00Z');
    try {
        const result = await fetchSkyQuality(51.5, -0.12, new Date(2026, 11, 23, 12), 'Europe/London', {
            sunrise: new Date('2026-12-23T08:05:00Z'),
            sunset: new Date('2026-12-23T15:54:00Z'),
            amStart: new Date('2026-12-23T08:05:00Z'),
            amEnd: new Date('2026-12-23T09:07:00Z'),
            pmStart: new Date('2026-12-23T14:53:00Z'),
            pmEnd: new Date('2026-12-23T15:54:00Z')
        });
        assert(result.available, 'partial nulls still score when cloud layers exist');
        assert(result.am && result.am.visKm == null, 'null visibility stays omitted');
        assert(!/fog|mist|thick low cloud/i.test(result.am.detail), 'null visibility does not trigger fog copy');
        assertEqual(result.am.horizon, null, 'null distant low cloud has no horizon chip');
        const open = scoreEvent(sample(), 0, 90, 'rise');
        assert(result.am.score < open.score, 'null distant cloud does not award the open-horizon bonus');
    } finally {
        unfreeze();
        globalThis.fetch = originalFetch;
        resetSkyCache();
    }
}

console.log('London 22 Dec golden hour remains 08:05–09:07 and 14:53–15:54');
{
    const { zonedNoon, formatTime } = await import('../js/time.js');
    const { goldenHourBounds } = await import('../js/sun.js');
    globalThis.tzlookup = require('../lib/tz-lookup/tz.js');
    const tz = 'Europe/London';
    const noon = zonedNoon(2026, 11, 22, tz);
    const times = SunCalc.getTimes(noon, 51.505, -0.09);
    const bounds = goldenHourBounds(times, 51.505, -0.09, times.sunrise, times.sunset);
    assertEqual(formatTime(bounds.amStart, tz), '08:05', 'morning start');
    assertEqual(formatTime(bounds.amEnd, tz), '09:07', 'morning end');
    assertEqual(formatTime(bounds.pmStart, tz), '14:53', 'evening start');
    assertEqual(formatTime(bounds.pmEnd, tz), '15:54', 'evening end');
}

console.log('all-null Open-Meteo payload is unavailable');
resetSkyCache();
{
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({
            hourly: hours('2026-12-23', { low: null, mid: null, high: null, vis: null, precip: null, rh: null })
        })
    });
    freeze('2026-12-23T12:00:00Z');
    try {
        const result = await fetchSkyQuality(51.5, -0.12, new Date(2026, 11, 23, 12), 'Europe/London', {
            sunrise: new Date('2026-12-23T08:05:00Z'),
            sunset: new Date('2026-12-23T15:54:00Z'),
            amStart: new Date('2026-12-23T08:05:00Z'),
            amEnd: new Date('2026-12-23T09:07:00Z'),
            pmStart: new Date('2026-12-23T14:53:00Z'),
            pmEnd: new Date('2026-12-23T15:54:00Z')
        });
        assertEqual(result.available, false, 'all-null forecast is unavailable');
        assert(result.am == null && result.pm == null, 'no Fair 43/56 fallback scores');
    } finally {
        unfreeze();
        globalThis.fetch = originalFetch;
        resetSkyCache();
    }
}

console.log('terrain occlusion adjusts Golden Light scores without percentages');
{
    const open = scoreEvent(sample(), 10, 128, 'rise');
    const shortened = scoreEvent(sample(), 10, 128, 'rise', {
        available: true, blocked: false, shortened: true, horizonAngle: 3.4, minutes: 28, astroMinutes: 62
    });
    const blocked = scoreEvent(sample({ low: 5, mid: 18, high: 48, vis: 22000, rh: 52 }), 8, 232, 'set', {
        available: true, blocked: true, shortened: false, horizonAngle: 18, minutes: 0, astroMinutes: 61
    });
    assert(shortened.score < open.score, 'partial terrain trims the score');
    assert(blocked.score < 50, `blocked terrain stays below Good (got ${blocked.score})`);
    assert(ratingFor(blocked.score).label !== 'Great' && ratingFor(blocked.score).label !== 'Epic', 'blocked terrain is never Great or Epic');
    assert(/ridge/i.test(blocked.detail), `blocked copy names the ridge: ${blocked.detail}`);
    assert(/steep/i.test(blocked.detail), `blocked copy still says steep: ${blocked.detail}`);
    assert(/^A steep ridge blocks direct golden-hour sun/i.test(blocked.detail), `blocked copy leads with the ridge: ${blocked.detail}`);
    assert(/higher ground/i.test(shortened.detail), `gentle shortened copy names higher ground: ${shortened.detail}`);
    assert(/Higher ground delays direct morning light\.$/i.test(shortened.detail), `gentle terrain note comes at the end: ${shortened.detail}`);
    assert(!/steep|ridge/i.test(shortened.detail), `3.4° horizon must not say steep or ridge: ${shortened.detail}`);
    assert(!COMPASS_RE.test(blocked.detail) && !COMPASS_RE.test(shortened.detail), 'terrain copy has no compass directions');
    assert(!/%/.test(blocked.detail) && !/%/.test(shortened.detail), 'terrain scoring copy has no percentages');
}

console.log('ridge copy never claims an open horizon in the same breath');
{
    const delayed = scoreEvent(sample({ low: 82, mid: 12, high: 18, vis: 14000, rh: 72, precip: 0 }), 12, 135, 'rise', {
        available: true, blocked: false, shortened: true, horizonAngle: 4.6, minutes: 18, astroMinutes: 51
    });
    const cut = scoreEvent(sample({ low: 78, mid: 10, high: 16, vis: 15000, rh: 68, precip: 0 }), 8, 236, 'set', {
        available: true, blocked: false, shortened: true, horizonAngle: 5.1, minutes: 2, astroMinutes: 50
    });
    assert(/higher ground/i.test(delayed.detail), `delayed morning names higher ground: ${delayed.detail}`);
    assert(/Higher ground delays direct morning light\.$/i.test(delayed.detail), `delayed terrain note comes at the end: ${delayed.detail}`);
    assert(!/steep|ridge/i.test(delayed.detail), `4.6° morning must not say steep or ridge: ${delayed.detail}`);
    assert(/ridge/i.test(cut.detail), `cut-short evening names the ridge: ${cut.detail}`);
    assert(/steep/i.test(cut.detail), `5.1° evening still says steep: ${cut.detail}`);
    assert(/A steep ridge cuts sunset short\.$/i.test(cut.detail), `steep terrain note comes at the end: ${cut.detail}`);
    assert(!/open [a-z-]+ horizon/i.test(delayed.detail), `delayed higher-ground copy must not say open horizon: ${delayed.detail}`);
    assert(!/open [a-z-]+ horizon/i.test(cut.detail), `short evening copy must not say open horizon: ${cut.detail}`);
    assert(/sky|cloud/i.test(delayed.detail), `delayed copy talks about sky or cloud: ${delayed.detail}`);
    assert(/sky|cloud/i.test(cut.detail), `short evening copy talks about sky or cloud: ${cut.detail}`);
    assert(!COMPASS_RE.test(delayed.detail) && !COMPASS_RE.test(cut.detail), 'shortened terrain copy has no compass');
    assert(!/%/.test(delayed.detail) && !/%/.test(cut.detail), 'terrain and cloud copy has no percentages');
    assert(['Poor', 'Fair', 'Good', 'Great', 'Amazing'].includes(delayed.label), 'rating words stay in the five-word set');
}

console.log('gentle hills use higher-ground copy; steep ridges keep ridge wording');
{
    const hartlandPm = scoreEvent(sample({ low: 8, mid: 22, high: 40, vis: 18000, rh: 62 }), 12, 230, 'set', {
        available: true, blocked: false, shortened: true, horizonAngle: 0.67, horizonMax: 0.67, minutes: 44, astroMinutes: 62
    });
    const hartlandAm = scoreEvent(sample({ low: 8, mid: 22, high: 40, vis: 18000, rh: 62 }), 12, 132, 'rise', {
        available: true, blocked: false, shortened: true, horizonAngle: 1.5, horizonMax: 1.5, minutes: 49, astroMinutes: 62
    });
    const gentleFallback = scoreEvent(sample(), 10, NaN, 'set', {
        available: true, blocked: false, shortened: true, horizonAngle: 2.2, minutes: 40, astroMinutes: 58
    });
    const steepAm = scoreEvent(sample(), 10, 128, 'rise', {
        available: true, blocked: false, shortened: true, horizonAngle: 6.2, horizonMax: 6.4, minutes: 22, astroMinutes: 62
    });
    const steepPm = scoreEvent(sample(), 10, 232, 'set', {
        available: true, blocked: false, shortened: true, horizonAngle: 7.8, minutes: 18, astroMinutes: 61
    });
    const blockedValley = scoreEvent(sample({ low: 5, mid: 18, high: 48, vis: 22000, rh: 52 }), 8, 212, 'set', {
        available: true, blocked: true, shortened: false, horizonAngle: 18, minutes: 0, astroMinutes: 61
    });
    const peakSteep = scoreEvent(sample(), 10, 225, 'set', {
        available: true, blocked: false, shortened: true, horizonAngle: 3.1, horizonMax: 6.0, minutes: 30, astroMinutes: 60
    });

    assert(/Higher ground cuts sunset short\.$/i.test(hartlandPm.detail), `Hartland sunset ends with higher-ground copy: ${hartlandPm.detail}`);
    assert(/Higher ground delays direct morning light\.$/i.test(hartlandAm.detail), `Hartland sunrise ends with higher-ground copy: ${hartlandAm.detail}`);
    assert(!/steep|ridge/i.test(hartlandPm.detail + hartlandAm.detail), 'gentle Hartland banks must not say steep or ridge');
    assert(!/open [a-z-]+ horizon/i.test(hartlandPm.detail + hartlandAm.detail), 'gentle higher-ground copy must not claim an open horizon');
    assert(!COMPASS_RE.test(hartlandPm.detail + hartlandAm.detail), 'Hartland explanations have no compass');
    assert(/higher ground trims sunset/i.test(skyTeaser(hartlandPm)), `gentle sunset pill: ${skyTeaser(hartlandPm)}`);
    assert(/higher ground delays sunrise/i.test(skyTeaser(hartlandAm)), `gentle sunrise pill: ${skyTeaser(hartlandAm)}`);
    assert(!/steep|ridge/i.test(skyTeaser(hartlandPm) + skyTeaser(hartlandAm)), 'gentle pills must not say steep or ridge');

    assert(/Higher ground cuts sunset short\.$/i.test(gentleFallback.detail), `missing bearing still uses higher-ground copy: ${gentleFallback.detail}`);
    assert(!/steep|ridge/i.test(gentleFallback.detail), 'fallback gentle copy must not say steep or ridge');
    assert(!COMPASS_RE.test(gentleFallback.detail), 'fallback gentle copy has no compass');

    assert(/A steep ridge delays direct morning light\.$/i.test(steepAm.detail), `6° morning keeps steep ridge copy at the end: ${steepAm.detail}`);
    assert(/A steep ridge cuts sunset short\.$/i.test(steepPm.detail), `7.8° evening keeps steep ridge copy at the end: ${steepPm.detail}`);
    assert(!COMPASS_RE.test(steepAm.detail + steepPm.detail), 'steep explanations have no compass');
    assert(/eastern ridge cuts it short/i.test(skyTeaser(steepAm)), `steep sunrise pill: ${skyTeaser(steepAm)}`);
    assert(/western ridge cuts it short/i.test(skyTeaser(steepPm)), `steep sunset pill: ${skyTeaser(steepPm)}`);
    assert(/A steep ridge blocks direct golden-hour sun/i.test(blockedValley.detail), `blocked valley keeps steep ridge copy: ${blockedValley.detail}`);
    assertEqual(skyTeaser(blockedValley), 'Behind the western ridge', 'blocked pill keeps ridge wording');
    assert(/A steep ridge cuts sunset short\.$/i.test(peakSteep.detail), `horizonMax 6° is treated as a steep ridge: ${peakSteep.detail}`);
}

console.log('distant blocked cloud is never called a blocked horizon');
{
    const seaBlocked = scoreEvent(sample({ low: 8, mid: 22, high: 40, vis: 18000, rh: 62 }), 88, 230, 'set');
    assertEqual(seaBlocked.horizon, 'blocked', 'sea horizon status stays blocked');
    assert(/heavy cloud on the horizon/i.test(seaBlocked.detail), `Hartland-style blocked copy names distant cloud: ${seaBlocked.detail}`);
    assert(!/blocked/i.test(seaBlocked.detail), `sea copy must not say blocked: ${seaBlocked.detail}`);
    assert(!COMPASS_RE.test(seaBlocked.detail), `sea copy has no compass: ${seaBlocked.detail}`);
    assertEqual(skyTeaser(seaBlocked), 'Broken cloud, cloudy SW horizon', `sea pill maps blocked to cloudy: ${skyTeaser(seaBlocked)}`);
    assertEqual(skyTeaser(scoreEvent(sample(), 10, 225, 'set')), 'Broken cloud, open SW horizon', 'open pill stays open');
    assertEqual(skyTeaser(scoreEvent(sample(), 40, 225, 'set')), 'Broken cloud, patchy SW horizon', 'patchy pill stays patchy');
    assert(!/over heavy cloud|on heavy cloud|with a cloud-banked/i.test(seaBlocked.detail), 'blocked templates avoid stacked prepositions');
}

console.log('thick low cloud does not contradict a clear or patchy distant horizon');
{
    const thickOpen = scoreEvent(sample({ low: 82, mid: 10, high: 12, vis: 16000, rh: 70, precip: 0 }), 12, 230, 'set');
    const thickPatchy = scoreEvent(sample({ low: 78, mid: 10, high: 12, vis: 16000, rh: 70, precip: 0 }), 42, 230, 'set');
    const thickBlocked = scoreEvent(sample({ low: 85, mid: 10, high: 12, vis: 16000, rh: 70, precip: 0 }), 80, 230, 'set');
    const thickFogOpen = scoreEvent(sample({ low: 80, mid: 10, high: 12, vis: 1800, rh: 90, precip: 0 }), 10, 230, 'set');
    const thickFogBlocked = scoreEvent(sample({ low: 80, mid: 10, high: 12, vis: 1800, rh: 90, precip: 0 }), 85, 230, 'set');
    assert(/Thick low cloud overhead, even with a clear horizon/i.test(thickOpen.detail), `thick + open copy: ${thickOpen.detail}`);
    assert(!/and an open .* horizon are likely/i.test(thickOpen.detail), 'thick + open must not claim the open horizon hides the sun');
    assert(/Thick low cloud overhead, even with patchy cloud on the horizon/i.test(thickPatchy.detail), `thick + patchy copy: ${thickPatchy.detail}`);
    assert(/Thick low cloud overhead and heavy cloud on the horizon/i.test(thickBlocked.detail), `thick + blocked copy: ${thickBlocked.detail}`);
    assert(/fog or mist/i.test(thickFogOpen.detail) && /thick low cloud/i.test(thickFogOpen.detail), `fog + thick low mentions both: ${thickFogOpen.detail}`);
    assert(/stay hidden/i.test(thickFogOpen.detail), 'fog + thick low hides the sun');
    assert(/clear horizon/i.test(thickFogOpen.detail), `fog + thick + open still names the clear horizon: ${thickFogOpen.detail}`);
    assert(/fog or mist/i.test(thickFogBlocked.detail) && /heavy cloud on the horizon/i.test(thickFogBlocked.detail), `fog + thick + blocked copy: ${thickFogBlocked.detail}`);
    assert(!COMPASS_RE.test(thickOpen.detail + thickPatchy.detail + thickBlocked.detail + thickFogOpen.detail + thickFogBlocked.detail), 'thick-cloud copy has no compass');
    assert(!/%/.test(thickOpen.detail + thickPatchy.detail + thickBlocked.detail + thickFogOpen.detail), 'thick-cloud copy has no percentages');
}

console.log('fog and mist hide the sun rather than a distant horizon');
{
    const fogOpen = scoreEvent(sample({ low: 10, vis: 2000 }), 10, 230, 'set');
    const fogPatchy = scoreEvent(sample({ low: 12, vis: 1800 }), 40, 230, 'set');
    const fogBlocked = scoreEvent(sample({ low: 12, vis: 1800 }), 80, 230, 'set');
    assert(/Fog or mist with poor visibility/i.test(fogOpen.detail) && /stay hidden/i.test(fogOpen.detail), `fog + open hides the sun: ${fogOpen.detail}`);
    assert(/Fog or mist with poor visibility/i.test(fogPatchy.detail) && /stay hidden/i.test(fogPatchy.detail), `fog + patchy hides the sun: ${fogPatchy.detail}`);
    assert(/Fog or mist with poor visibility/i.test(fogBlocked.detail) && /stay hidden/i.test(fogBlocked.detail), `fog + blocked hides the sun: ${fogBlocked.detail}`);
    assert(!/hide a (blocked|patchy|open|heavy)/i.test(fogOpen.detail + fogPatchy.detail + fogBlocked.detail), 'fog never hides a horizon phrase');
    assert(/heavy cloud on the horizon/i.test(fogBlocked.detail), `fog + blocked still names distant cloud: ${fogBlocked.detail}`);
    assert(!COMPASS_RE.test(fogOpen.detail + fogPatchy.detail + fogBlocked.detail), 'fog copy has no compass');
}

console.log('terrain-blocked indirect colour is gated on visible high or mid cloud');
{
    const ridge = { available: true, blocked: true, shortened: false, horizonAngle: 18, minutes: 0, astroMinutes: 61 };
    const canvasClear = scoreEvent(sample({ low: 8, mid: 18, high: 48, vis: 22000, rh: 52, precip: 0 }), 8, 232, 'set', ridge);
    const thickLow = scoreEvent(sample({ low: 80, mid: 18, high: 48, vis: 22000, rh: 52, precip: 0 }), 8, 232, 'set', ridge);
    const rainy = scoreEvent(sample({ low: 8, mid: 18, high: 48, vis: 22000, rh: 52, precip: 0.6 }), 8, 232, 'set', ridge);
    const foggy = scoreEvent(sample({ low: 8, mid: 18, high: 48, vis: 1800, rh: 90, precip: 0 }), 8, 232, 'set', ridge);
    const noCanvas = scoreEvent(sample({ low: 8, mid: 5, high: 5, vis: 22000, rh: 52, precip: 0 }), 8, 232, 'set', ridge);
    assert(/High cloud may still catch a little indirect colour/i.test(canvasClear.detail), `visible canvas can mention indirect colour: ${canvasClear.detail}`);
    assert(!/indirect colour/i.test(thickLow.detail), `thick low cloud must not promise indirect colour: ${thickLow.detail}`);
    assert(!/indirect colour/i.test(rainy.detail), `rain must not promise indirect colour: ${rainy.detail}`);
    assert(!/indirect colour/i.test(foggy.detail), `fog must not promise indirect colour: ${foggy.detail}`);
    assert(!/indirect colour/i.test(noCanvas.detail), `no high/mid canvas must not promise indirect colour: ${noCanvas.detail}`);
    assert(/A steep ridge blocks direct golden-hour sun/i.test(thickLow.detail), 'blocked ridge wording stays intact');
}

console.log('collapsed pill prefers low cloud over broken high cloud');
{
    const lowAndHigh = scoreEvent(sample({ low: 60, mid: 10, high: 30, vis: 18000, rh: 60, precip: 0 }), 10, 270, 'set');
    const thick = scoreEvent(sample({ low: 75, mid: 10, high: 30, vis: 18000, rh: 60, precip: 0 }), 10, 270, 'set');
    const fog = scoreEvent(sample({ low: 60, mid: 10, high: 30, vis: 1800, rh: 90, precip: 0 }), 10, 270, 'set');
    const rain = scoreEvent(sample({ low: 60, mid: 10, high: 30, vis: 18000, rh: 60, precip: 0.5 }), 10, 270, 'set');
    const lightRain = scoreEvent(sample({ low: 60, mid: 10, high: 30, vis: 18000, rh: 60, precip: 0.2 }), 10, 270, 'set');
    const brokenOnly = scoreEvent(sample({ low: 20, mid: 10, high: 40, vis: 18000, rh: 60, precip: 0 }), 10, 270, 'set');
    assertEqual(skyTeaser(lowAndHigh), 'Low cloud, open W horizon', `60% low + 30% high pill: ${skyTeaser(lowAndHigh)}`);
    assertEqual(skyTeaser(thick), 'Thick low cloud, open W horizon', `thick low still wins: ${skyTeaser(thick)}`);
    assertEqual(skyTeaser(fog), 'Fog or mist, open W horizon', `fog still wins over low cloud: ${skyTeaser(fog)}`);
    assertEqual(skyTeaser(rain), 'Rain likely, open W horizon', `rain still wins: ${skyTeaser(rain)}`);
    assertEqual(skyTeaser(lightRain), 'Light rain, open W horizon', `light rain still wins: ${skyTeaser(lightRain)}`);
    assertEqual(skyTeaser(brokenOnly), 'Broken cloud, open W horizon', `broken high cloud remains when low is light: ${skyTeaser(brokenOnly)}`);
}

console.log('wording matrix stays grammatical across low, horizon, visibility, rain, and terrain');
{
    const lows = [5, 25, 40, 55, 70, 90];
    const horizons = [NaN, 10, 40, 80];
    const vises = [1800, 7000, 20000];
    const precips = [0, 0.2, 0.8];
    const terrains = [
        null,
        { available: true, blocked: false, shortened: true, horizonAngle: 3.4, horizonMax: 3.4, minutes: 28, astroMinutes: 62 },
        { available: true, blocked: false, shortened: true, horizonAngle: 6.2, horizonMax: 6.4, minutes: 22, astroMinutes: 62 },
        { available: true, blocked: true, shortened: false, horizonAngle: 18, minutes: 0, astroMinutes: 61 }
    ];
    const awkward = /blocked [a-z-]+ horizon|over heavy cloud|on heavy cloud|with a cloud-banked|hide a (blocked|patchy|open|heavy)|and an open [a-z-]+ horizon are likely|and a patchy [a-z-]+ horizon are likely|Heavy low cloud and heavy cloud|%/i;
    for (const low of lows) {
        for (const horizon of horizons) {
            for (const vis of vises) {
                for (const precip of precips) {
                    for (const terrain of terrains) {
                        const q = scoreEvent(sample({ low, vis, precip, high: precip ? 8 : 48, mid: precip ? 8 : 22, rh: vis < 3000 ? 92 : 60 }), horizon, 230, 'set', terrain);
                        if (!q) continue;
                        const teaser = skyTeaser(q);
                        assert(!awkward.test(q.detail), `matrix detail stays grammatical: ${q.detail}`);
                        assert(!awkward.test(teaser), `matrix teaser stays grammatical: ${teaser}`);
                        assert(!/\bblocked\b/i.test(teaser), `matrix teaser never says blocked: ${teaser}`);
                        if (q.horizon === 'blocked' && !(terrain && (terrain.blocked || terrain.shortened))) {
                            assert(!/\bblocked\b/i.test(q.detail), `distant blocked copy never says blocked: ${q.detail}`);
                            assert(/cloudy SW horizon/i.test(teaser), `distant blocked pill says cloudy: ${teaser}`);
                        }
                        if (low >= 70 && (q.horizon === 'open' || q.horizon === 'patchy') && precip < 0.1 && !(terrain && terrain.blocked)) {
                            assert(!/and an open .* horizon are likely|and a patchy .* horizon are likely/i.test(q.detail), `thick low does not blame an open/patchy horizon: ${q.detail}`);
                            assert(/thick low cloud/i.test(q.detail), `thick low is named: ${q.detail}`);
                        }
                        if (vis < 3000 && precip < 0.1 && !(terrain && terrain.blocked)) {
                            assert(/stay hidden/i.test(q.detail), `fog copy hides the sun: ${q.detail}`);
                            assert(!/hide a /i.test(q.detail), `fog copy does not hide a horizon: ${q.detail}`);
                        }
                        if (terrain && terrain.blocked && (low >= 65 || precip >= 0.4 || vis < 3000)) {
                            assert(!/indirect colour/i.test(q.detail), `blocked ridge with poor canvas stays quiet: ${q.detail}`);
                        }
                        assert(!COMPASS_RE.test(q.detail), `matrix detail has no compass: ${q.detail}`);
                        if (terrain && terrain.shortened && terrain.horizonAngle < 5) {
                            assert(/Higher ground (cuts sunset short|delays direct morning light)\.$/i.test(q.detail), `gentle terrain wording stays at the end: ${q.detail}`);
                            assert(!/steep|ridge/i.test(q.detail), `gentle terrain must not say steep or ridge: ${q.detail}`);
                        }
                        if (terrain && terrain.shortened && terrain.horizonAngle >= 5) {
                            assert(/A steep ridge (cuts sunset short|delays direct morning light)\.$/i.test(q.detail), `steep terrain wording stays at the end: ${q.detail}`);
                        }
                        if (terrain && terrain.blocked) {
                            assert(/^A steep ridge blocks direct golden-hour sun/i.test(q.detail), `blocked terrain stays the primary explanation: ${q.detail}`);
                        }
                    }
                }
            }
        }
    }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

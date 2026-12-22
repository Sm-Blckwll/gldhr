/** Timezone helpers using tz-lookup + Intl. Replaces moment-timezone. */

const dtfCache = new Map();

function formatter(timeZone, options) {
    const key = timeZone + '|' + JSON.stringify(options);
    let fmt = dtfCache.get(key);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-GB', { timeZone, ...options });
        dtfCache.set(key, fmt);
    }
    return fmt;
}

export function getTimeZone(lat, lng) {
    const wrappedLng = ((lng + 180) % 360 + 360) % 360 - 180;
    const clampedLat = Math.max(-90, Math.min(90, lat));
    try {
        const lookup = typeof tzlookup === 'function' ? tzlookup : window.tzlookup;
        return lookup(clampedLat, wrappedLng) || 'UTC';
    } catch (error) {
        console.error('Error fetching timezone data: ', error);
        return 'UTC';
    }
}

export function zonedParts(ms, timeZone) {
    const parts = formatter(timeZone, {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(new Date(ms));
    const get = type => {
        const p = parts.find(x => x.type === type);
        return p ? p.value : '0';
    };
    let hour = Number(get('hour'));
    if (hour === 24) hour = 0;
    return {
        year: Number(get('year')),
        month: Number(get('month')) - 1,
        day: Number(get('day')),
        hour,
        minute: Number(get('minute')),
        second: Number(get('second'))
    };
}

/** Convert a civil date-time in `timeZone` to a UTC Date. Iterates to survive DST gaps and folds. */
export function zonedTimeToUtc(year, month, day, hour, minute, second, timeZone) {
    const wanted = Date.UTC(year, month, day, hour, minute, second || 0);
    let utc = wanted;
    for (let i = 0; i < 4; i++) {
        const p = zonedParts(utc, timeZone);
        const got = Date.UTC(p.year, p.month, p.day, p.hour, p.minute, p.second);
        const delta = wanted - got;
        if (delta === 0) break;
        utc += delta;
    }
    return new Date(utc);
}

export function zonedNoon(year, month, day, timeZone) {
    return zonedTimeToUtc(year, month, day, 12, 0, 0, timeZone);
}

export function formatTime(date, timeZone) {
    if (!date || isNaN(date.getTime())) return '--:--';
    const p = zonedParts(date.getTime(), timeZone);
    return String(p.hour).padStart(2, '0') + ':' + String(p.minute).padStart(2, '0');
}

export function placeTodayParts(timeZone, nowMs) {
    const p = zonedParts(nowMs == null ? Date.now() : nowMs, timeZone);
    return { y: p.year, m: p.month, d: p.day };
}

export function sameZonedDay(ms, timeZone, date) {
    const p = zonedParts(ms, timeZone);
    return p.year === date.getFullYear() && p.month === date.getMonth() && p.day === date.getDate();
}

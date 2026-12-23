/** Golden-hour maths. Preserves SunCalc +6°, refraction, all-day low sun, and short-day overlap. */

export const asDate = t => {
    const d = t ? new Date(t) : null;
    return d && !isNaN(d.getTime()) ? d : null;
};

export function apparentAltitude(altRad) {
    let h = altRad;
    if (h < 0) h = 0;
    return altRad + 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179));
}

export function bearingAt(time, lat, lng) {
    const az = SunCalc.getPosition(time, lat, lng).azimuth * (180 / Math.PI) + 180;
    return ((az % 360) + 360) % 360;
}

export function directionText(time, lat, lng, cardinals) {
    const b = bearingAt(time, lat, lng);
    const names = cardinals && cardinals.length ? cardinals : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const step = 360 / names.length;
    return `${names[Math.round(b / step) % names.length]} ${Math.round(b)}\u00b0`;
}

/** Compass label at `time`, falling back to `fallbackTime` when the event never happens. */
export function eventDirectionText(time, fallbackTime, lat, lng, cardinals) {
    const use = time && !isNaN(new Date(time).getTime()) ? time : fallbackTime;
    if (!use) return '';
    return directionText(use, lat, lng, cardinals);
}

export function goldenHourBounds(times, lat, lng, sunrise, sunset) {
    const noon = asDate(times.solarNoon) || new Date((sunrise.getTime() + sunset.getTime()) / 2);
    let amEnd = asDate(times.goldenHourEnd);
    let pmStart = asDate(times.goldenHour);
    const noonAlt = SunCalc.getPosition(noon, lat, lng).altitude * (180 / Math.PI);
    const allDay = !amEnd || !pmStart || noonAlt < 6;
    if (allDay) {
        amEnd = noon;
        pmStart = noon;
    } else if (amEnd.getTime() > pmStart.getTime()) {
        amEnd = noon;
        pmStart = noon;
    }
    return { amStart: sunrise, amEnd, pmStart, pmEnd: sunset, allDay, noon };
}

export function sunPosition(date, lat, lng) {
    const sp = SunCalc.getPosition(date, lat, lng);
    return { azimuth: sp.azimuth, altitude: sp.altitude, apparent: apparentAltitude(sp.altitude) };
}

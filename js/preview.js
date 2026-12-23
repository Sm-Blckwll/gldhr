/** Playback span for the golden-hour light preview. */

export const MIN_PLAYBACK_MINUTES = 15;

function timeMs(value) {
    if (value == null) return NaN;
    const ms = value instanceof Date ? value.getTime() : Number(value);
    return Number.isFinite(ms) ? ms : NaN;
}

function validSpan(start, end) {
    return Number.isFinite(start) && Number.isFinite(end) && end > start;
}

function astroBound(info, rise, edge) {
    const astro = info.astro || {};
    if (rise) {
        if (edge === 'start') return timeMs(astro.amStart || info.astroAmStart || info.astroSunrise || info.sunrise);
        return timeMs(astro.amEnd || info.astroAmEnd);
    }
    if (edge === 'start') return timeMs(astro.pmStart || info.astroPmStart);
    return timeMs(astro.pmEnd || info.astroPmEnd || info.astroSunset || info.sunset);
}

/**
 * Morning/evening playback always has a usable span.
 * Behind-ridge windows and windows shorter than 15 minutes use the
 * full astronomical golden-hour interval so the scrubber never collapses.
 */
export function playbackWindow(kind, info) {
    if (!info) return null;
    if (info.state && info.state !== 'normal') return null;

    if (kind === 'day') {
        const start = timeMs(info.astroSunrise || info.sunrise);
        const end = timeMs(info.astroSunset || info.sunset);
        return validSpan(start, end) ? { start, end } : null;
    }

    const rise = kind === 'rise';
    const start = timeMs(rise ? info.amStart : info.pmStart);
    const end = timeMs(rise ? info.amEnd : info.pmEnd);
    const astroStart = astroBound(info, rise, 'start');
    const astroEnd = astroBound(info, rise, 'end');
    const terrain = info.terrain && (rise ? info.terrain.am : info.terrain.pm);
    const blocked = !!(terrain && terrain.blocked);
    const spanMin = validSpan(start, end) ? (end - start) / 60000 : 0;
    const useAstro = blocked || !(spanMin >= MIN_PLAYBACK_MINUTES);

    if (useAstro && validSpan(astroStart, astroEnd)) return { start: astroStart, end: astroEnd };
    if (validSpan(start, end)) return { start, end };
    if (validSpan(astroStart, astroEnd)) return { start: astroStart, end: astroEnd };
    return null;
}

export function playbackFraction(timeMsValue, window) {
    if (!window || !(window.end > window.start) || !Number.isFinite(timeMsValue)) return 0;
    return Math.min(1, Math.max(0, (timeMsValue - window.start) / (window.end - window.start)));
}

export function playbackTime(fraction, window) {
    if (!window || !(window.end > window.start)) return null;
    const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
    return window.start + f * (window.end - window.start);
}

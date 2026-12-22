/** Recent place searches. */

const KEY = 'ghm-recent-v1';
const MAX = 8;

export function readRecent() {
    try {
        const list = JSON.parse(localStorage.getItem(KEY) || '[]');
        return Array.isArray(list) ? list.slice(0, MAX) : [];
    } catch (e) {
        return [];
    }
}

export function pushRecent(item) {
    if (!item || !item.label) return readRecent();
    const list = readRecent().filter(x => x.label !== item.label);
    list.unshift({
        label: item.label,
        lat: item.lat,
        lng: item.lng,
        boundingbox: item.boundingbox || null,
        at: Date.now()
    });
    try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch (e) { }
    return list.slice(0, MAX);
}

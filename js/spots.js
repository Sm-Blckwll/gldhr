/** Saved shooting spots in localStorage. */

const KEY = 'ghm-spots-v1';
const MAX = 24;

export function readSpots() {
    try {
        const list = JSON.parse(localStorage.getItem(KEY) || '[]');
        return Array.isArray(list) ? list.filter(s => s && isFinite(s.lat) && isFinite(s.lng)).slice(0, MAX) : [];
    } catch (e) {
        return [];
    }
}

function writeSpots(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch (e) { }
}

export function saveSpot(spot) {
    const list = readSpots().filter(s => Math.abs(s.lat - spot.lat) > 0.00015 || Math.abs(s.lng - spot.lng) > 0.00015);
    list.unshift({
        lat: +spot.lat.toFixed(5),
        lng: +spot.lng.toFixed(5),
        z: spot.z,
        name: spot.name || `${spot.lat.toFixed(3)}, ${spot.lng.toFixed(3)}`,
        at: Date.now()
    });
    writeSpots(list);
    return list;
}

export function removeSpot(lat, lng) {
    const list = readSpots().filter(s => Math.abs(s.lat - lat) > 0.00015 || Math.abs(s.lng - lng) > 0.00015);
    writeSpots(list);
    return list;
}

export function isSaved(lat, lng) {
    return readSpots().some(s => Math.abs(s.lat - lat) < 0.0002 && Math.abs(s.lng - lng) < 0.0002);
}

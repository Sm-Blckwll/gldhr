#!/usr/bin/env node
/**
 * Record the first-launch showcase GIF from the live UI.
 * Usage: node scripts/record-tour-gifs.mjs
 * Optional: BASE_URL=http://127.0.0.1:8765 node scripts/record-tour-gifs.mjs
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'assets', 'tour');
const tmpRoot = join(root, '.tour-gif-frames');
const dest = join(outDir, 'showcase.gif');
const VIEW = { width: 430, height: 720 };
const DATE = '15-7-2026';
const SPOT = { lat: 46.599, lng: 11.724, z: 12.35 };
const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.woff2': 'font/woff2',
    '.ico': 'image/x-icon'
};

function appUrl() {
    const base = process.env.BASE_URL || 'http://127.0.0.1:8765';
    return `${base}/?lat=${SPOT.lat}&lng=${SPOT.lng}&z=${SPOT.z}&date=${DATE}`;
}

function startServer() {
    if (process.env.BASE_URL) return Promise.resolve(null);
    const server = createServer((req, res) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/') rel = '/index.html';
        const file = normalize(join(root, rel));
        if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
            res.writeHead(404);
            res.end('Not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' });
        createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(8765, '127.0.0.1', () => resolve(server));
    });
}

function run(cmd, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { stdio: 'inherit' });
        child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`)));
    });
}

async function encodeGif(frameDir, fps) {
    await run('ffmpeg', [
        '-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(frameDir, 'f%03d.jpg'),
        '-vf', 'fps=12,scale=430:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=80:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4',
        '-loop', '0', dest
    ]);
}

function hourlyFixture(startYmd, days = 16) {
    const time = [];
    const [y, m, d] = startYmd.split('-').map(Number);
    for (let day = 0; day < days; day++) {
        const dt = new Date(Date.UTC(y, m - 1, d + day));
        const ymd = dt.toISOString().slice(0, 10);
        for (let h = 0; h < 24; h++) time.push(`${ymd}T${String(h).padStart(2, '0')}:00`);
    }
    const fill = (fn) => time.map((stamp, i) => fn(stamp, i));
    return {
        time,
        cloud_cover_low: fill(() => 12),
        cloud_cover_mid: fill(() => 34),
        cloud_cover_high: fill(() => 52),
        visibility: fill(() => 28000),
        precipitation: fill(() => 0),
        relative_humidity_2m: fill(() => 54)
    };
}

function meteoFixture(url) {
    const parsed = new URL(url);
    const lats = (parsed.searchParams.get('latitude') || '46.599').split(',');
    const hourly = hourlyFixture('2026-07-15');
    const one = (lat, i) => ({
        latitude: Number(lat),
        longitude: Number((parsed.searchParams.get('longitude') || '11.724').split(',')[i] || 11.724),
        timezone: 'Europe/Rome',
        hourly: {
            ...hourly,
            cloud_cover_low: hourly.cloud_cover_low.map(v => (i === 0 ? v : Math.max(6, v - 4)))
        }
    });
    return lats.length > 1 ? lats.map(one) : one(lats[0], 0);
}

async function openApp(browser) {
    const context = await browser.newContext({
        viewport: VIEW,
        locale: 'en-GB',
        deviceScaleFactor: 2
    });
    const page = await context.newPage();
    await page.route('https://api.open-meteo.com/**', async route => {
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(meteoFixture(route.request().url()))
        });
    });
    await page.addInitScript(() => {
        localStorage.setItem('ghm-tour-done', '1');
        localStorage.setItem('ghm-consent-v2', JSON.stringify({ c: 'denied', d: new Date().toISOString() }));
        sessionStorage.setItem('ghm-share-hint', '1');
        const realNow = Date.now.bind(Date);
        const fakeOrigin = Date.parse('2026-07-15T14:40:00+02:00');
        const realOrigin = realNow();
        const shift = fakeOrigin - realOrigin;
        const RealDate = Date;
        class FakeDate extends RealDate {
            constructor(...args) {
                if (args.length === 0) super(realNow() + shift);
                else super(...args);
            }
            static now() { return realNow() + shift; }
        }
        FakeDate.parse = RealDate.parse;
        FakeDate.UTC = RealDate.UTC;
        window.Date = FakeDate;
    });
    await page.goto(appUrl(), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    if (await page.locator('#consentDecline').isVisible().catch(() => false)) {
        await page.click('#consentDecline');
        await page.waitForTimeout(250);
    }
    await page.waitForFunction(() => (document.getElementById('pmFrom')?.textContent || '').includes(':'), null, { timeout: 25000 });
    await page.waitForFunction(() => {
        const pm = document.getElementById('miniPm');
        const label = document.getElementById('pmFrom')?.textContent || '';
        return pm && !pm.classList.contains('is-blocked') && label.includes(':');
    }, null, { timeout: 25000 });
    await page.waitForFunction(() => {
        const rating = document.getElementById('scoreRating')?.textContent || '';
        return /Great|Amazing|Good/.test(rating);
    }, null, { timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(2200);
    return { context, page };
}

async function recordShowcase() {
    mkdirSync(outDir, { recursive: true });
    rmSync(tmpRoot, { recursive: true, force: true });
    mkdirSync(tmpRoot, { recursive: true });
    const server = await startServer();
    const browser = await chromium.launch({
        headless: true,
        args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist']
    });
    try {
        const { context, page } = await openApp(browser);
        let i = 0;
        const times = [];
        const shot = async () => {
            await page.screenshot({
                path: join(tmpRoot, `f${String(i).padStart(3, '0')}.jpg`),
                type: 'jpeg',
                quality: 78
            });
            times.push(Date.now());
            i += 1;
        };
        const captureFor = async (ms) => {
            const end = Date.now() + ms;
            do { await shot(); } while (Date.now() < end);
        };

        await captureFor(1100);
        await page.click('#miniPm');
        await captureFor(450);
        await page.click('#miniPm .mini-ic');
        await captureFor(4300);
        await captureFor(650);
        await page.click('#expandBtn');
        await captureFor(700);
        await page.locator('#detail').evaluate(node => { node.scrollTop = 0; });
        await captureFor(2400);
        await context.close();
        const elapsed = Math.max(1, times[times.length - 1] - times[0]);
        const fps = Math.max(8, Math.min(16, ((times.length - 1) * 1000) / elapsed));
        await encodeGif(tmpRoot, fps.toFixed(2));
        const size = statSync(dest).size;
        console.log(`Wrote ${dest} (${Math.round(size / 1024)} KB, ${i} frames, ${fps.toFixed(2)} fps)`);
        if (size > 3.5 * 1024 * 1024) {
            throw new Error(`GIF is ${Math.round(size / 1024)} KB, over the 3.5 MB limit`);
        }
    } finally {
        await browser.close();
        if (server) server.close();
        rmSync(tmpRoot, { recursive: true, force: true });
    }
}

recordShowcase().catch(err => {
    console.error(err);
    process.exit(1);
});

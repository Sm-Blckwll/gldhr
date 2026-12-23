#!/usr/bin/env node
/**
 * Record the five first-launch tour GIFs from the live UI.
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

function dateParam(d = new Date()) {
    return `${d.getDate()}-${d.getMonth() + 1}-${d.getFullYear()}`;
}

function appUrl(extra = '') {
    const base = process.env.BASE_URL || 'http://127.0.0.1:8765';
    return `${base}/?lat=51.5074&lng=-0.1278&z=13.2&date=${dateParam()}${extra}`;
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

async function encodeGif(frameDir, dest) {
    await run('ffmpeg', [
        '-y', '-loglevel', 'error', '-framerate', '7', '-i', join(frameDir, 'f%03d.png'),
        '-vf', 'scale=320:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=56:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4',
        '-loop', '0', dest
    ]);
}

async function openApp(browser, { tourDone = true } = {}) {
    const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        locale: 'en-GB',
        deviceScaleFactor: 1
    });
    const page = await context.newPage();
    if (tourDone) await page.addInitScript(() => localStorage.setItem('ghm-tour-done', '1'));
    await page.addInitScript(() => sessionStorage.setItem('ghm-share-hint', '1'));
    await page.goto(appUrl(), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    if (await page.locator('#consentDecline').isVisible()) {
        await page.click('#consentDecline');
        await page.waitForTimeout(250);
    }
    await page.waitForFunction(() => document.getElementById('amFrom').textContent.includes(':'), null, { timeout: 15000 });
    return { context, page };
}

async function capture(page, dir, name, frames, action) {
    mkdirSync(dir, { recursive: true });
    let i = 0;
    const shot = async () => {
        await page.screenshot({ path: join(dir, `f${String(i).padStart(3, '0')}.png`) });
        i += 1;
    };
    await shot();
    await action(async (ms = 140) => {
        await page.waitForTimeout(ms);
        await shot();
    });
    while (i < frames) await shot();
    await encodeGif(dir, join(outDir, name));
}

async function recordAll() {
    mkdirSync(outDir, { recursive: true });
    rmSync(tmpRoot, { recursive: true, force: true });
    const server = await startServer();
    const browser = await chromium.launch({
        headless: true,
        args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist']
    });
    try {
        {
            const { context, page } = await openApp(browser);
            await capture(page, join(tmpRoot, 'pick-spot'), 'pick-spot.gif', 10, async tick => {
                await page.mouse.move(640, 360);
                await page.mouse.down();
                for (const [x, y] of [[600, 340], [560, 320], [520, 300], [500, 290]]) {
                    await page.mouse.move(x, y, { steps: 4 });
                    await tick(120);
                }
                await page.mouse.up();
                await tick(220);
                await tick(220);
            });
            await context.close();
        }
        {
            const { context, page } = await openApp(browser);
            await capture(page, join(tmpRoot, 'search'), 'search.gif', 14, async tick => {
                await page.click('#searchToggle');
                await tick(180);
                await page.fill('#searchInput', 'Westminster');
                await page.waitForTimeout(1600);
                await tick(180);
                await tick(180);
                const first = page.locator('.result').first();
                if (await first.count()) {
                    await first.click();
                    await tick(280);
                    await tick(280);
                }
            });
            await context.close();
        }
        {
            const { context, page } = await openApp(browser);
            await page.waitForFunction(() => document.getElementById('weatherScore').textContent !== '–', null, { timeout: 20000 }).catch(() => {});
            await capture(page, join(tmpRoot, 'golden-hour'), 'golden-hour.gif', 12, async tick => {
                await page.click('#miniPm');
                await tick(220);
                await tick(220);
                await tick(400);
                await tick(400);
            });
            await context.close();
        }
        {
            const { context, page } = await openApp(browser);
            await page.waitForFunction(() => document.getElementById('weatherScore').textContent !== '–', null, { timeout: 20000 }).catch(() => {});
            await capture(page, join(tmpRoot, 'score-calendar'), 'score-calendar.gif', 14, async tick => {
                await page.click('#expandBtn');
                await tick(220);
                await tick(280);
                await page.click('#expandBtn');
                await tick(220);
                await page.click('#cal');
                await tick(240);
                await tick(240);
                await page.keyboard.press('Escape');
                await tick(180);
            });
            await context.close();
        }
        {
            const { context, page } = await openApp(browser);
            await capture(page, join(tmpRoot, 'menu'), 'menu.gif', 10, async tick => {
                await page.click('#toolsBtn');
                await tick(160);
                await tick(180);
                await tick(220);
                await page.keyboard.press('Escape');
                await tick(160);
            });
            await context.close();
        }
    } finally {
        await browser.close();
        if (server) server.close();
        rmSync(tmpRoot, { recursive: true, force: true });
    }
}

recordAll().catch(err => {
    console.error(err);
    process.exit(1);
});

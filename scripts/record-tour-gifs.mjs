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

function appUrl() {
    const base = process.env.BASE_URL || 'http://127.0.0.1:8765';
    return `${base}/?lat=51.5074&lng=-0.1278&z=13.4&date=${dateParam()}`;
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

async function encodeGif(frameDir) {
    await run('ffmpeg', [
        '-y', '-loglevel', 'error', '-framerate', '12', '-i', join(frameDir, 'f%03d.png'),
        '-vf', 'scale=680:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=96:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3',
        '-loop', '0', dest
    ]);
}

async function openApp(browser) {
    const context = await browser.newContext({
        viewport: { width: 960, height: 900 },
        locale: 'en-GB',
        deviceScaleFactor: 1.5
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
        localStorage.setItem('ghm-tour-done', '1');
        localStorage.setItem('ghm-consent-v2', JSON.stringify({ c: 'denied', d: new Date().toISOString() }));
        sessionStorage.setItem('ghm-share-hint', '1');
    });
    await page.goto(appUrl(), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    if (await page.locator('#consentDecline').isVisible().catch(() => false)) {
        await page.click('#consentDecline');
        await page.waitForTimeout(250);
    }
    await page.waitForFunction(() => document.getElementById('amFrom').textContent.includes(':'), null, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('weatherScore').textContent !== '–', null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1400);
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
        const shot = async () => {
            await page.screenshot({ path: join(tmpRoot, `f${String(i).padStart(3, '0')}.png`) });
            i += 1;
        };
        const hold = async (ms = 700) => {
            const frames = Math.max(1, Math.round(ms / 83));
            for (let n = 0; n < frames; n++) {
                await shot();
                await page.waitForTimeout(83);
            }
        };
        const clickHold = async (sel, ms = 900) => {
            await page.click(sel);
            await hold(ms);
        };

        await hold(900);
        await clickHold('#miniAm', 1300);
        await clickHold('#miniPm', 1300);
        await page.mouse.click(480, 240);
        await hold(350);
        await clickHold('#expandBtn', 1700);
        await page.locator('#detail').evaluate(node => { node.scrollTop = 0; });
        await hold(1100);
        await clickHold('#expandBtn', 700);
        await clickHold('#cal', 900);
        const tomorrow = page.locator('#calGrid button:not([disabled])', { hasText: /^24$/ }).first();
        if (await tomorrow.count()) {
            await tomorrow.click();
            await hold(1100);
        } else {
            await page.keyboard.press('Escape');
            await hold(350);
        }
        if (!(await page.locator('#calendar').isVisible().catch(() => false))) await page.click('#cal');
        await page.click('#calToday');
        await hold(700);
        await page.keyboard.press('Escape');
        await hold(350);
        await page.mouse.move(480, 280);
        for (let z = 0; z < 10; z++) {
            await page.mouse.wheel(0, -480);
            await hold(160);
        }
        await page.waitForTimeout(1800);
        await hold(400);
        await clickHold('#miniPm', 2000);
        await hold(1200);
        while (i < 12) await shot();
        await context.close();
        await encodeGif(tmpRoot);
        const size = statSync(dest).size;
        console.log(`Wrote ${dest} (${Math.round(size / 1024)} KB, ${i} frames)`);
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

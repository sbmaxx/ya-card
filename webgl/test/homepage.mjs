// Run after npm run build. A fresh browser profile talks only to this loopback server.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const mode = process.env.CARD_RENDER || 'lite';
assert.ok(['full', 'lite'].includes(mode));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (!/^\/(?:en\/|card-(?:scene|lite)-[\da-f]{8}\.js)?$/.test(pathname)) {
        response.writeHead(404).end();
        return;
    }
    const html = pathname.endsWith('/');
    const path = pathname + (html ? 'index.html' : '');
    try {
        const data = await readFile(new URL('../dist/home' + path, import.meta.url));
        response.writeHead(200, { 'Content-Type': html ? 'text/html; charset=utf-8' : 'text/javascript' }).end(data);
    } catch {
        response.writeHead(404).end();
    }
});
await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
});
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    for (const [lang, start, motion] of [['ru', 'dark', 'no-preference'], ['en', 'light', 'reduce']]) {
        const page = await browser.newPage({ viewport: { width: 900, height: 600 }, reducedMotion: motion,
            colorScheme: start === 'dark' ? 'light' : 'dark' });
        const errors = [], documents = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('response', response => {
            if (response.status() >= 400) errors.push(response.url());
            if (response.request().resourceType() === 'document') documents.push(response.url());
        });
        await page.route('**/*', route => {
            if (new URL(route.request().url()).origin === origin) return route.continue();
            errors.push(route.request().url());
            return route.abort();
        });

        const path = lang === 'ru' ? '/' : '/en/';
        await page.goto(origin + path + '?render=' + mode + '&theme=' + start);
        await page.waitForSelector('html.webgl-ready #card-canvas');
        assert.equal(await page.locator('html').getAttribute('lang'), lang);
        assert.equal(await page.locator('html').getAttribute('data-theme'), start);
        assert.equal(await page.evaluate(() => globalThis.__cardRenderer.perf.mode), mode);
        const first = await page.evaluate(() => performance.timeOrigin);
        for (const theme of [start === 'light' ? 'dark' : 'light', start]) {
            await page.locator('.theme-switch button').click();
            await page.waitForFunction(value => {
                const root = document.documentElement;
                return root.dataset.theme === value && !root.classList.contains('theme-loading')
                    && globalThis.__cardRenderer?.resumeFade === 1
                    && globalThis.__cardRenderer.backdrop?.edge === (value === 'light' ? '#d8d4cd' : '#2a2623');
            }, theme);
            assert.equal(await page.evaluate(() => performance.timeOrigin), first);
            assert.equal(await page.locator('canvas').count(), 1);
            assert.equal(await page.evaluate(() => globalThis.__cardRenderer.gl.isContextLost()), false);
            assert.equal(new URL(page.url()).searchParams.has('theme'), false);
        }
        await page.locator('.scene').press('Enter');
        assert.equal(new URL(page.url()).pathname, lang === 'ru' ? '/en/' : '/');
        assert.equal(await page.locator('html').getAttribute('lang'), lang === 'ru' ? 'en' : 'ru');
        assert.deepEqual(errors, []);
        assert.equal(documents.length, 1);
        console.log(lang, mode, motion, 'OK: two theme switches and a language flip without reloading');
        await page.close();
    }
} finally {
    await browser?.close();
    server.close();
}

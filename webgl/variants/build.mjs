import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { createHash } from 'node:crypto';
import { build, transform } from 'esbuild';
import { parse } from 'acorn';
import { minify } from 'html-minifier-terser';
import { directions } from './directions.js';
import { decodePreset } from './preset.js';
import { fontOf } from './fonts.js';
import { BACKDROPS, pageColours } from './backdrops.js';
import { LIGHT_SETUPS } from './lights.js';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '..');
// The homepage look: a short code from the lab («Короткая ссылка», `?c=`).
// It is the dark theme's.
const HOME_LOOK = 'ABCCCDDBAAAAAAAAA8AeAHATAJAJAUAUAUAUAJAFAVB4A8AAAC_D8dAeAQAQAKAAAAAAAAAMAAAEABABAOAUAGAGABAAAUAAACAUAA';
// The light theme's: the dark look turned over for a light room. The black PVD
// plate with letters lasered to bare steel becomes bead-blasted silver steel
// with raised letters in black enamel (bright diamond-cut shoulders); the red
// Я is anodised into the metal, where enamel's gloss would mirror the bright
// room and turn it coral; the room is the paper backdrop.
const LIGHT_LOOK = { edition: 'steel', backdrop: 'paper', logoTint: '141518', nameTint: '141518', bodyTint: '141518',
    logoFinish: 'enamel', nameFinish: 'enamel', bodyFinish: 'enamel', logoFirstFinish: 'anod',
    logoMute: '0', textMute: '0.18', exposure: '0.8', sparkle: '0.15' };
// A theme's look as the preset the page is built with (no lab panel).
const themeLook = theme => {
    const look = decodePreset(HOME_LOOK);
    look.delete('panel');
    if (theme === 'light') for (const [key, value] of Object.entries(LIGHT_LOOK)) look.set(key, value);
    return look;
};
async function writeCompressed(path, bytes) {
    await Promise.all([
        writeFile(path, bytes),
        writeFile(path + '.gz', gzipSync(bytes, { level: 9 })),
        writeFile(path + '.br', brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }))
    ]);
}
const page = async (id, html, out) => {
    const bytes = Buffer.from(html), directory = resolve(out, id);
    await mkdir(directory, { recursive: true });
    await writeCompressed(resolve(directory, 'index.html'), bytes);
    console.log(`${bytes.length} bytes → ${directory}`);
};
const homeOut = resolve(root, 'dist/home');
await rm(homeOut, { recursive: true, force: true });
const template = await readFile(resolve(root, 'index.html'), 'utf8');
const baseCss = await readFile(resolve(root, 'styles.css'), 'utf8');
// Only embed the glyphs and weights the homepage actually uses.
async function fontFace() {
    const single = homeWeights.length === 1 ? homeWeights[0] : null;
    const file = homeFont.id + '-card' + (single ? '-' + single : '');
    const bytes = await readFile(resolve(root, `assets/fonts/${file}.woff2`));
    return `@font-face{font-family:'${homeFont.family}';src:url(data:font/woff2;base64,${bytes.toString('base64')}) format('woff2');font-weight:${single ?? '400 600'};font-style:normal;font-display:swap}`;
}
async function fontLicense() {
    const license = await readFile(resolve(root, `assets/fonts/${homeFont.id}-OFL.txt`), 'utf8');
    return `<!-- ${homeFont.title} font license:\n${license.replace(/-->/g, '-- >')}\n-->`;
}
// The dev page's CSS backdrop (`.ambient`, the SVG `.card-shadow`): the built
// pages draw theirs in WebGL and have neither, so its rules go, and the
// selector lists that name it lose it.
const withoutAmbient = css => css.replace(/([^{}]*)\{([^{}]*)\}/g, (rule, selectors, body) => {
    const kept = selectors.split(',').filter(selector => !/\.ambient|\.card-shadow/.test(selector));
    return kept.length === selectors.split(',').length ? rule : kept.length ? `${kept.join(',')}{${body}}` : '';
});
const homeFont = fontOf(Number(decodePreset(HOME_LOOK).get('font') ?? 0));
// The weights the homepage's text is drawn in (settings.js: name 500, the rest 400 by default).
const homeWeights = (look => [...new Set([Number(look.get('nameWeight') ?? 500), Number(look.get('bodyWeight') ?? 400)])])(decodePreset(HOME_LOOK));
// Each theme's backdrop (the lab opens on the dark one): its colours are baked
// into the page, so the first paint, Safari's bars and the loader already match
// the scene that follows.
const backdropOf = look => BACKDROPS[look.get('backdrop')] || BACKDROPS[directions[look.get('edition')]?.backdrop] || BACKDROPS.velvet;
const homeBackdrop = backdropOf(themeLook('dark'));
const THEMES = { dark: homeBackdrop, light: backdropOf(themeLook('light')) };
const themeColor = `<meta name="theme-color" content="${homeBackdrop.edge}">`;
// The homepage's theme, picked in its head before the first paint: the choice
// kept by the theme control (theme.js), or the system's. It shows in
// `data-theme`, which switches the page's colours (loaderCss), and Safari's
// bars follow.
const themeScript = `<script>(() => {
    const root = document.documentElement;
    let choice = null;
    try { choice = localStorage.getItem('card-theme'); } catch {}
    const linked = new URLSearchParams(location.search).get('theme');
    if (linked === 'light' || linked === 'dark') {
        choice = linked;
        root.dataset.themeLinked = '';
    }
    const theme = choice === 'light' || choice === 'dark' ? choice : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    root.dataset.theme = theme;
    if (theme === 'light') document.querySelector('meta[name="theme-color"]').content = '${THEMES.light.edge}';
})();</script>`;
// Show the orbit only if WebGL takes more than 300 ms to start.
// Transform animates on the compositor during shader compilation.
const loaderCss = themes => `${Object.entries(themes).map(([theme, backdrop]) => `${theme === 'dark' ? ':root' : `:root[data-theme=${theme}]`}{${
    Object.entries(pageColours(backdrop)).map(([name, value]) => `${name}:${value}`).join(';')}}`).join('\n')}
:root{background-color:var(--page)}
@media (hover:none) and (pointer:coarse){:root,body{background-color:var(--edge)}}
.card-loader{position:fixed;left:50%;top:50%;width:24px;height:24px;margin:-12px 0 0 -12px;z-index:20;pointer-events:none;
border-radius:50%;box-shadow:inset 0 0 0 1px rgb(var(--loader)/.2);opacity:0;transition:opacity .6s ease}
.webgl-loading .card-loader{opacity:1;transition:opacity .4s ease .3s}
@starting-style{.webgl-loading .card-loader{opacity:0}}
.card-loader::after{content:'';position:absolute;inset:0;border-radius:50%;
background:conic-gradient(transparent 0turn,transparent .5turn,rgb(var(--loader)/.85) .94turn,var(--glint) 1turn);
-webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 1.5px),#000 calc(100% - 1px));
mask:radial-gradient(farthest-side,transparent calc(100% - 1.5px),#000 calc(100% - 1px));
will-change:transform;animation:card-orbit 1.4s linear infinite}
@keyframes card-orbit{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){.card-loader::after{animation:none}}
.webgl-loading.webgl-stage #card-canvas{visibility:visible;animation:card-stage .6s ease both}
@keyframes card-stage{from{opacity:0}}
`;
// Corners stay clean on the WebGL card: language flips with the card itself.
// The HTML fallback keeps both controls.
const cornersCss = '.webgl-ready .languages,.webgl-ready .links-overlay,.webgl-loading .languages,.webgl-loading .links-overlay{display:none}';
// Only show the graphics selector for a device using or explicitly choosing
// a rendering mode. The theme button stays visible across a resumed visit.
const themeCss = `.corner-controls{position:fixed;top:calc(12px + env(safe-area-inset-top,0px));right:calc(12px + env(safe-area-inset-right,0px));z-index:12;
display:flex;gap:8px;opacity:0;pointer-events:none;transition:opacity .8s ease}
.webgl-ready .corner-controls,.card-resumed .corner-controls{opacity:1;pointer-events:auto}
.theme-switch,.render-switch{display:flex;gap:2px;padding:3px;border-radius:999px;border:1px solid rgb(var(--loader)/.16);background:rgb(var(--chip));
-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}
.render-switch[hidden]{display:none}
.corner-controls button{appearance:none;-webkit-appearance:none;margin:0;padding:0;border:0;width:30px;height:30px;border-radius:50%;
display:grid;place-items:center;background:transparent;color:rgb(var(--loader)/.5);cursor:pointer;transition:color .2s,background-color .2s}
.corner-controls button:hover{color:rgb(var(--loader)/.85)}
.corner-controls button[aria-checked=true]{color:rgb(var(--loader));background:rgb(var(--loader)/.13)}
.theme-switch button{color:rgb(var(--loader)/.7)}
.corner-controls button:focus-visible{outline:1px solid rgb(var(--loader)/.8);outline-offset:1px}
.corner-controls svg{width:16px;height:16px}
.theme-leaving #card-canvas{opacity:0;transition:opacity .45s ease}
.theme-switching #card-canvas{visibility:hidden}
.theme-loading .card-loader{opacity:1;transition:opacity .35s ease}
.card-canvas-next{position:absolute;inset:0;display:block;width:100%;height:100%;opacity:0;pointer-events:none}
.theme-leaving,.theme-leaving body{transition:background-color .45s ease}
@media(prefers-reduced-motion:reduce){.corner-controls,.corner-controls button,.theme-leaving #card-canvas,.theme-leaving,.theme-leaving body{transition:none}}`;
const pageCss = async () => (await fontFace()) + '\n'
    + withoutAmbient(baseCss.replace(/^@font-face[^\n]*\n/, '')).replaceAll("'Card Onest'", `'${homeFont.family}'`)
    + '\n' + cornersCss + loaderCss(THEMES) + themeCss;

// Shader sources live in template literals, with the notes that explain them.
// Pages need the code only: comment lines and indentation are dropped from
// every template that reads as GLSL, found by parsing the module, so
// strings elsewhere (the logo's SVG, font names) are left alone. A comment is
// `//` at a line start or after a space (never `http://`); one running into
// an interpolation is kept, as it comments out what follows. Each line keeps
// its place, and the edges of a piece next to `${…}` keep their spaces.
const SHADER = /\b(?:vec[234]|mat[34]|float|uniform)\b/;
function stripShaderNotes(source) {
    const templates = [];
    (function visit(node) {
        if (!node || typeof node.type !== 'string') return;
        if (node.type === 'TemplateLiteral') templates.push(node);
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach(visit);
            else if (value && typeof value.type === 'string') visit(value);
        }
    })(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }));
    const edits = [];
    for (const template of templates) {
        if (!SHADER.test(template.quasis.map(quasi => quasi.value.raw).join(''))) continue;
        template.quasis.forEach((quasi, index) => {
            const first = index === 0, last = index === template.quasis.length - 1;
            const lines = quasi.value.raw.split('\n');
            const kept = lines.map((line, i) => {
                const opensPiece = i === 0 && !first, closesPiece = i === lines.length - 1 && !last;
                const comment = closesPiece ? null : line.match(/(^|[ \t])\/\/.*$/);
                let text = comment ? line.slice(0, comment.index) : line;
                if (!opensPiece) text = text.trimStart();
                if (!closesPiece) text = text.trimEnd();
                return { text, drop: !text && !opensPiece && !closesPiece && i > 0 && i < lines.length - 1 };
            }).filter(line => !line.drop).map(line => line.text);
            if (source.slice(quasi.start, quasi.end) !== quasi.value.raw) throw new Error('template range mismatch');
            edits.push([quasi.start, quasi.end, kept.join('\n')]);
        });
    }
    for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + text + source.slice(end);
    return source;
}

// Light 3D (lite.js) is not in the pages: only a device that draws it fetches
// it (cardFragment in renderer.js), from a content-hashed file beside the page,
// so a new build is never mixed with an old cached one.
const lite = await (async () => {
    const out = await build({
        entryPoints: [resolve(here, 'lite.js')], bundle: true, minify: true, write: false,
        format: 'esm', platform: 'browser', target: 'es2020', legalComments: 'none', charset: 'utf8',
        plugins: [{ name: 'lite-shader', setup(bundler) {
            bundler.onLoad({ filter: /\/variants\/lite\.js$/ }, async args => ({ loader: 'js',
                contents: stripShaderNotes(await readFile(args.path, 'utf8')) }));
        } }]
    });
    const text = out.outputFiles[0].text;
    return { text, name: `card-lite-${createHash('sha256').update(text).digest('hex').slice(0, 8)}.js` };
})();
const writeLite = async directory => {
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, lite.name), lite.text);
    console.log(`${lite.name}: ${Buffer.byteLength(lite.text)} bytes → ${directory}`);
};

// The inline renderer and the scene loaded on a theme change need the
// same editions, lights and shader processing. The latter is an ES module.
function studioBundle({ entry, define, editions, lightSetups, liteBase = './', format = 'iife' }) {
    return build({
        stdin: { contents: entry, resolveDir: here, loader: 'js' },
        bundle: true, minify: true, write: false,
        format, platform: 'browser', target: 'es2020', legalComments: 'none', charset: 'utf8',
        define: { ...define, __CARD_LITE__: JSON.stringify(liteBase + lite.name) },
        // import.meta only names lite.js on the unbuilt page, a branch the define drops.
        logOverride: { 'empty-import-meta': 'silent' },
        plugins: [{ name: 'studio-renderer', setup(bundler) {
            bundler.onLoad({ filter: /\/variants\/renderer\.js$/ }, async args => ({ loader: 'js',
                contents: stripShaderNotes(await readFile(args.path, 'utf8')) }));
            bundler.onResolve({ filter: /(^|\/)renderer\.js$/ }, () => ({ path: resolve(here, 'renderer.js') }));
            // A page of its own looks carries only their editions, the one
            // its preset names chosen as directions.js does…
            if (editions) {
                const runtime = Object.fromEntries(editions.map(({ css: _css, ...edition }) => [edition.id, edition]));
                bundler.onLoad({ filter: /\/directions\.js$/ }, () => ({ loader: 'js',
                    contents: `export const directions = ${JSON.stringify(runtime)};\n`
                        + `const requested = new URLSearchParams(globalThis.__cardPreset ?? location.search).get('edition');\n`
                        + `export const direction = directions[requested] || directions[${JSON.stringify(editions[0].id)}];` }));
                // …and only the lights they are lit with; the lab's other setups stay in the lab.
                bundler.onLoad({ filter: /\/lights\.js$/ }, () => ({ loader: 'js',
                    contents: `export const LIGHT_SETUPS = ${JSON.stringify(Object.fromEntries(lightSetups.map(id => [id, LIGHT_SETUPS[id]])))};` }));
            }
        } }]
    });
}

// The initial scene is inline. Only the other theme needs this extra request.
// Each ?theme= value gets a separate module instance in the browser cache.
async function buildScene(editions, lightSetups) {
    const bundle = await studioBundle({
        entry: "import './settings.js'; export { CardRenderer } from './renderer.js';",
        format: 'esm', editions, lightSetups
    });
    const bytes = bundle.outputFiles[0].contents;
    const name = `card-scene-${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.js`;
    await mkdir(homeOut, { recursive: true });
    await writeCompressed(resolve(homeOut, name), bytes);
    return name;
}

async function studioPage({ fallback, head, source, ...bundle }) {
    const js = await studioBundle(bundle);
    const css = await transform(await pageCss(), { loader: 'css', minify: true, target: 'es2020' });
    let html = source
        // The backdrop is rendered in WebGL: no CSS ambient layer or SVG shadow.
        .replace(/<div class="ambient"[\s\S]*?<div class="ambient-grain"><\/div><\/div>/, '<div class="card-loader" aria-hidden="true"></div>')
        // Without WebGL 2, or if the scene never starts, open the plain card instead.
        // Only time on screen counts: a background tab or a locked phone pauses
        // the frames the warm-up waits for, and that is not a missing WebGL.
        .replace(/window\.cardBootTimeout = setTimeout\(\(\) => \{\n    document\.documentElement\.classList\.remove\('webgl-loading'\);\n\}, 8000\);/, () => `(() => {
    let visible = 0, last = performance.now();
    const tick = () => {
        const now = performance.now();
        if (document.visibilityState === 'visible') visible += Math.min(now - last, 1000);
        last = now;
        if (!document.documentElement.classList.contains('webgl-loading')) return;
        // The last start-up stage reached (renderer.js marks), for reports.
        const marks = performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('card:'));
        const at = marks.length ? marks[marks.length - 1].name.slice(5) : 'start';
        if (visible > 20000) location.replace('${fallback}?why=timeout&at=' + at + (location.hash || (document.documentElement.lang === 'en' ? '#en' : '')));
        else window.cardBootTimeout = setTimeout(tick, 500);
    };
    window.cardBootTimeout = setTimeout(tick, 500);
})();
window.cardFallbackUrl = '${fallback}';`)
        .replace('<meta name="theme-color" content="#101722">', head)
        .replaceAll('stop-color="#02030a"', 'stop-color="#000000"')
        .replace('<link rel="stylesheet" href="./styles.css">', () => `<style>${css.code}</style>`)
        .replace('<script type="module" src="./app.js"></script>', '')
        .replace('</body>', () => `<script>${js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body>`);
    html = await minify(html, { collapseWhitespace: true, removeComments: true, removeRedundantAttributes: true, minifyJS: true });
    const license = await fontLicense();
    return html.replace('</head>', () => `${license}</head>`);
}

// The homepage uses one preset per theme.
// Russian at `/`, English at `/en/`: the same page with its own head, so each
// address is indexed and shared in its language. Flipping the card switches
// the address without a navigation (`cardLanguagePaths` in app.js).
const SITE = 'https://rozhdestvenskiy.ru';
const HOME = {
    ru: { path: '/', locale: 'ru_RU', title: 'Роман Рождественский', first: 'Роман', last: 'Рождественский',
        description: 'Роман Рождественский — руководитель отдела поисковых интерфейсов, Яндекс. Контакты.',
        summary: 'Руководитель отдела поисковых интерфейсов, Яндекс', company: 'Яндекс',
        job: 'Руководитель отдела поисковых интерфейсов', image: 'Металлическая поисковая строка с именем Романа Рождественского' },
    en: { path: '/en/', locale: 'en_US', title: 'Roman Rozhdestvenskiy', first: 'Roman', last: 'Rozhdestvenskiy',
        description: 'Roman Rozhdestvenskiy — head of search interfaces department at Yandex. Contacts.',
        summary: 'Head of search interfaces department, Yandex', company: 'Yandex',
        job: 'Head of search interfaces department', image: 'Metal search bar with the name Roman Rozhdestvenskiy' }
};
// Share images carry a content hash, so chats and social networks fetch a new
// image when it changes instead of showing the cached one.
const ogVersion = Object.fromEntries(await Promise.all(['ru', 'en'].map(async lang => [lang,
    createHash('sha256').update(await readFile(resolve(here, `og/og-${lang}.jpg`))).digest('hex').slice(0, 8)])));
const escapeHtml = value => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function homeSource(lang) {
    const info = HOME[lang], other = HOME[lang === 'ru' ? 'en' : 'ru'];
    const meta = (property, content) => `<meta property="${property}" content="${escapeHtml(content)}">`;
    const person = { '@context': 'https://schema.org', '@type': 'Person', name: info.title, alternateName: other.title,
        jobTitle: info.job, url: SITE + info.path, email: 'sbmaxx@yandex-team.ru',
        worksFor: { '@type': 'Organization', name: info.company }, sameAs: ['https://t.me/sbmaxx', 'https://github.com/sbmaxx'] };
    const head = [
        `<title>${escapeHtml(info.title)}</title>`,
        `<meta name="description" content="${escapeHtml(info.description)}">`,
        `<link rel="canonical" href="${SITE}${info.path}">`,
        `<link rel="alternate" hreflang="ru" href="${SITE}/">`,
        `<link rel="alternate" hreflang="en" href="${SITE}/en/">`,
        `<link rel="alternate" hreflang="x-default" href="${SITE}/">`,
        meta('og:type', 'profile'), meta('og:site_name', info.title),
        meta('og:title', info.title), meta('og:description', info.summary), meta('og:url', SITE + info.path),
        meta('og:locale', info.locale), meta('og:locale:alternate', other.locale),
        meta('og:image', `${SITE}/og-${lang}.jpg?v=${ogVersion[lang]}`), meta('og:image:width', '1200'), meta('og:image:height', '630'),
        meta('og:image:alt', info.image), meta('profile:first_name', info.first), meta('profile:last_name', info.last),
        '<meta name="twitter:card" content="summary_large_image">'
    ].join('\n');
    const replaced = template
        .replace('<html lang="ru">', `<html lang="${lang}">`)
        .replace(/<title>[\s\S]*?<link rel="canonical" href="[^"]*">/, () => head)
        .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, () => `<script type="application/ld+json">${JSON.stringify(person)}</script>`)
        // The favicon follows the page language (and old `#en` links).
        .replace('location.hash === "#en"', '(location.hash ? location.hash === "#en" : document.documentElement.lang === "en")')
        .replace('href="#ru" data-lang="ru"', 'href="/" data-lang="ru"').replace('href="#en" data-lang="en"', 'href="/en/" data-lang="en"')
        .replace("document.documentElement.classList.add('webgl-loading');", "document.documentElement.classList.add('webgl-loading');\nwindow.cardLanguagePaths = { ru: '/', en: '/en/' };");
    for (const check of [`lang="${lang}"`, 'hreflang="x-default"', 'og:image', 'cardLanguagePaths', 'href="/en/" data-lang', `"jobTitle":"${info.job}"`]) {
        if (!replaced.includes(check)) throw new Error(`homepage ${lang}: ${check} missing`);
    }
    return replaced;
}
{
    // Both themes, each its own look (home.js picks the one the head chose).
    const looks = { dark: themeLook('dark'), light: themeLook('light') };
    const editions = [...new Set(Object.values(looks).map(look => directions[look.get('edition')]))];
    const lightSetups = [...new Set(Object.values(looks).map(look => look.get('lightSetup') || 'studio'))];
    const sceneName = await buildScene(editions, lightSetups);
    for (const lang of ['ru', 'en']) {
        await page(lang === 'ru' ? '' : 'en', await studioPage({
            entry: "import './home.js';\nimport './settings.js';\nimport './theme.js';\nimport '../app.js';",
            define: {
                __CARD_PRESETS__: JSON.stringify(Object.fromEntries(Object.entries(looks).map(([theme, look]) => [theme, look.toString()]))),
                __CARD_SCENE__: JSON.stringify((lang === 'ru' ? './' : '../') + sceneName)
            },
            editions, lightSetups,
            fallback: '/plain/',
            head: themeColor + themeScript,
            source: homeSource(lang),
            // `/en/` is a directory down from the file at the root.
            liteBase: lang === 'ru' ? './' : '../'
        }), homeOut);
    }
    await writeLite(homeOut);
}

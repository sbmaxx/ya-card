// The head selects the initial theme before paint. A single button switches
// scenes in place. A graphics change, or a failed switch, reloads the page.
const THEME_KEY = 'card-theme', RENDER_KEY = 'card-render';
const root = document.documentElement;
const system = matchMedia('(prefers-color-scheme: light)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const LABELS = {
    ru: { light: 'Включить светлую тему', dark: 'Включить тёмную тему',
        render: 'Графика', full: 'Полная графика', lite: 'Облегчённая графика' },
    en: { light: 'Switch to the light theme', dark: 'Switch to the dark theme',
        render: 'Graphics', full: 'Full graphics', lite: 'Light graphics' }
};
const svg = body => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICONS = {
    light: svg('<circle cx="12" cy="12" r="3.6"/>' + Array.from({ length: 8 }, (_, i) => {
        const a = i * Math.PI / 4, c = Math.cos(a), s = Math.sin(a), f = n => (12 + n).toFixed(2);
        return `<path d="M${f(c * 6.4)} ${f(s * 6.4)}L${f(c * 8.4)} ${f(s * 8.4)}"/>`;
    }).join('')),
    dark: svg('<path d="M18.5 14.6A7 7 0 0 1 9.4 5.5a7 7 0 1 0 9.1 9.1z"/>'),
    // The studio: a glint on metal. Light 3D: a flat plate.
    full: svg('<path d="M12 4.5l1.7 5.3 5.3 1.7-5.3 1.7L12 18.5l-1.7-5.3L5 11.5l5.3-1.7z"/>'),
    lite: svg('<rect x="5" y="7.5" width="14" height="9" rx="1.5"/>')
};
const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
const remove = key => { try { localStorage.removeItem(key); } catch {} };
const systemTheme = () => system.matches ? 'light' : 'dark';
const opposite = theme => theme === 'light' ? 'dark' : 'light';

const corner = document.createElement('div');
corner.className = 'corner-controls';

function applyTheme(theme) {
    root.dataset.theme = theme;
    const edge = getComputedStyle(root).getPropertyValue('--edge').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', edge);
    for (const element of [root, document.body]) {
        if (element?.style.backgroundColor) element.style.backgroundColor = edge;
    }
    label();
}

let leaving = false;
function leave(theme = root.dataset.theme) {
    if (leaving) return;
    leaving = true;
    applyTheme(theme);
    root.classList.add('theme-leaving');
    setTimeout(() => {
        globalThis.__cardRenderer?.handOver?.();
        location.reload();
    }, reducedMotion.matches ? 0 : 450);
}

const theme = document.createElement('div');
theme.className = 'theme-switch';
const toggle = Object.assign(document.createElement('button'), { type: 'button' });
theme.append(toggle);
let switching = false;
const preload = () => globalThis.__cardPreloadTheme?.(opposite(root.dataset.theme));
for (const event of ['pointerenter', 'pointerdown', 'focus']) toggle.addEventListener(event, preload);
toggle.addEventListener('click', async () => {
    if (switching || leaving) return;
    const next = opposite(root.dataset.theme);
    // Choosing the system's theme restores automatic changes. A shared
    // ?theme= link overrides the preference only until the first click.
    if (next === systemTheme()) remove(THEME_KEY);
    else write(THEME_KEY, next);
    if (linked()) {
        const url = new URL(location.href);
        url.searchParams.delete('theme');
        history.replaceState(history.state, '', url);
        delete root.dataset.themeLinked;
    }
    const change = globalThis.__cardSwitchTheme;
    if (change) {
        switching = true;
        const done = await change(next, () => applyTheme(next)).catch(() => false);
        switching = false;
        if (done) return;
    }
    leave(next);
});
const linked = () => 'themeLinked' in root.dataset;
function syncTheme() {
    if (linked() || leaving || switching) return;
    const next = (['light', 'dark'].includes(read(THEME_KEY)) ? read(THEME_KEY) : null) || systemTheme();
    if (next !== root.dataset.theme) leave(next);
}

// A radio group of icon buttons; arrow keys move within it.
function radioGroup(className, choices, choose) {
    const group = document.createElement('div');
    group.className = className;
    group.setAttribute('role', 'radiogroup');
    const buttons = choices.map(choice => {
        const button = Object.assign(document.createElement('button'), { type: 'button', innerHTML: ICONS[choice] });
        button.dataset.choice = choice;
        button.setAttribute('role', 'radio');
        button.addEventListener('click', () => choose(choice));
        group.append(button);
        return button;
    });
    group.addEventListener('keydown', event => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length];
        next.focus();
        choose(next.dataset.choice);
    });
    return {
        group,
        mark(choice) {
            for (const button of buttons) {
                const on = button.dataset.choice === choice;
                button.setAttribute('aria-checked', String(on));
                button.tabIndex = on ? 0 : -1;
            }
        },
        label(words, name) {
            group.setAttribute('aria-label', words[name]);
            for (const button of buttons) {
                button.setAttribute('aria-label', words[button.dataset.choice]);
                button.title = words[button.dataset.choice];
            }
        }
    };
}

// Graphics: shown once the card is on light 3D, or after a choice was made.
const graphics = radioGroup('render-switch', ['full', 'lite'], choice => {
    graphics.mark(choice);
    const current = globalThis.__cardRenderer?.perf?.mode;
    write(RENDER_KEY, choice);
    if (choice !== current) leave();
});
graphics.group.hidden = true;
function showGraphics() {
    const perf = globalThis.__cardRenderer?.perf;
    // `?render=` in the address wins over any choice: nothing to offer.
    if (!perf || perf.reason === 'forced') return;
    if (perf.mode !== 'lite' && perf.reason !== 'chosen') return;
    graphics.mark(perf.mode);
    graphics.group.hidden = false;
}

function label() {
    const words = LABELS[root.lang === 'en' ? 'en' : 'ru'];
    const next = opposite(root.dataset.theme);
    toggle.innerHTML = ICONS[next];
    toggle.setAttribute('aria-label', words[next]);
    toggle.title = words[next];
    graphics.label(words, 'render');
}

label();
corner.append(graphics.group, theme);
new MutationObserver(label).observe(root, { attributes: true, attributeFilter: ['lang'] });
new MutationObserver(() => { if (root.classList.contains('webgl-ready')) showGraphics(); })
    .observe(root, { attributes: true, attributeFilter: ['class'] });
window.addEventListener('card-mode', showGraphics);
// Auto follows the system as it changes; a choice made in another tab applies here too.
system.addEventListener('change', syncTheme);
window.addEventListener('storage', event => { if (event.key === THEME_KEY) syncTheme(); });
window.addEventListener('pageshow', event => { if (event.persisted) syncTheme(); });
document.body.append(corner);

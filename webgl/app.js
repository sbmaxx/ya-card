import { CardRenderer } from './renderer.js';

(async () => {
    'use strict';
    const root = document.documentElement;
    const scene = document.querySelector('.scene');
    let canvas = document.querySelector('#card-canvas');
    const ambient = document.querySelector('.ambient');
    const shadow = document.querySelector('.card-shadow polygon');
    const shadowDensity = document.querySelector('#shadow-density');
    const shadowFilter = document.querySelector('#shadow-soften');
    let renderer = null;
    let paused = false;
    let contextLost = false;
    let previousTime = performance.now();
    let lastDraw = 0;
    const faces = [...document.querySelectorAll('.face')];
    const languageLinks = [...document.querySelectorAll('[data-lang]')];
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
    const pointers = new Map();
    let lang = 'ru';
    let zoom = 1;
    let rx = 0;
    let ry = 0;
    let rz = 0;
    let frame = 0;
    let gesture = null;
    let suppressClick = false;
    let pendingClick = null;
    let bounds = null;
    let lastPointerMove = 0;
    let baseRx = 0, baseRy = 0, baseRz = 0;
    let hoverRx = 0, hoverRy = 0, hoverRz = 0;
    let hoverAnchor = null;
    let focusedAnchor = null;
    let pointerOverLink = false;
    let focusRect = null;
    let userControlled = false;
    let flipLocked = false;
    let motionSettling = false;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    // A warm phone can slow the studio down after the start: frames in motion
    // slower than 50 ms (median of the last 40) hand over to light 3D.
    const frameGaps = [], statGaps = [];
    let watchFrom = Infinity;
    // `?stats=1`: what draws the card and how fast, for reports from other
    // devices. Remembered in this browser until `?stats=0`.
    const statsNote = (() => {
        const asked = new URLSearchParams(location.search).get('stats');
        try {
            if (asked === '1') localStorage.setItem('card-stats', '1');
            else if (asked === '0') localStorage.removeItem('card-stats');
            return localStorage.getItem('card-stats') === '1';
        } catch {
            return asked === '1';
        }
    })() ? document.createElement('div') : null;
    let statsShown = 0;
    // How long the card's shaders took to compile (renderer.js marks).
    const compileNote = () => {
        const [from] = performance.getEntriesByName('card:create'), [to] = performance.getEntriesByName('card:compiled');
        return from && to ? `compile ${Math.round(to.startTime - from.startTime)} ms` : '';
    };
    const sceneLabels = {
        ru: 'Визитная карточка. Enter — переворот, стрелки — наклон, плюс и минус — масштаб, Escape — сброс.',
        en: 'Business card. Enter to flip, arrows to tilt, plus and minus to zoom, Escape to reset.'
    };

    function setLanguage(next, announce = true) {
        const nextLang = next === 'en' ? 'en' : 'ru';
        if (nextLang !== lang && renderer && !reducedMotion.matches) flipLocked = true;
        if (nextLang !== lang) lastPointerMove = performance.now();
        lang = nextLang;
        const active = faces.find(face => face.lang === lang);
        // Do not leave keyboard focus on the now-hidden side.
        if (faces.some(face => face !== active && face.contains(document.activeElement))) scene.focus({ preventScroll: true });
        faces.forEach(face => {
            const inactive = face !== active;
            face.querySelectorAll('a').forEach(link => {
                if (inactive) link.tabIndex = -1;
                else link.removeAttribute('tabindex');
            });
            face.setAttribute('aria-hidden', String(inactive));
            face.toggleAttribute('inert', inactive);
        });
        if (focusedAnchor && !active.contains(focusedAnchor)) {
            focusedAnchor = null;
            focusRect = null;
        }
        if (root.classList.contains('webgl-fallback')) {
            active.hidden = false;
            faces.filter(face => face !== active).forEach(face => { face.hidden = true; });
        } else faces.forEach(face => { face.hidden = false; });
        schedule();
        languageLinks.forEach(link => {
            if (link.dataset.lang === lang) link.setAttribute('aria-current', 'true');
            else link.removeAttribute('aria-current');
        });
        root.lang = lang;
        const favicon = document.getElementById('favicon');
        favicon.href = favicon.dataset[lang];
        document.title = active.querySelector('h1').textContent;
        scene.setAttribute('aria-label', sceneLabels[lang]);
        if (announce) document.querySelector('#announcement').textContent = lang === 'ru' ? 'Русская сторона' : 'English side';
        schedule();
    }

    // A page may give each language its own address (`{ ru: '/', en: '/en/' }`):
    // flipping the card then changes the address without a navigation.
    // Without it, and for old `#en` links, the language lives in the hash.
    const languagePaths = window.cardLanguagePaths || null;
    const languageFromUrl = () => {
        if (location.hash === '#en' || location.hash === '#ru') return location.hash.slice(1);
        if (languagePaths) return location.pathname === languagePaths.en ? 'en' : 'ru';
        return 'ru';
    };
    const urlFor = next => languagePaths ? languagePaths[next] + location.search : `#${next}`;
    function navigate(next) {
        if (next === lang) return;
        history.pushState(null, '', urlFor(next));
        setLanguage(next);
    }
    const flip = () => navigate(lang === 'ru' ? 'en' : 'ru');
    languageLinks.forEach(link => link.addEventListener('click', event => {
        event.preventDefault();
        navigate(link.dataset.lang);
    }));
    window.addEventListener('hashchange', () => setLanguage(languageFromUrl()));
    window.addEventListener('popstate', () => setLanguage(languageFromUrl()));

    // Native WebGL: 3 draw calls, capped to 30 fps at rest, 60 fps during interaction.
    // Reduced-motion scenes stop requesting frames once the flip settles.
    function render(now = performance.now()) {
        frame = 0;
        if (!renderer || contextLost || document.hidden || paused) return;
        const animate = !reducedMotion.matches;
        const interacting = gesture || renderer.flipProgress < 1 || renderer.spinning || motionSettling || renderer.wantsHighFrameRate || now - lastPointerMove < 500;
        const interval = interacting ? 1000 / 60 : 1000 / 30;
        if (now - lastDraw < interval - 1) { schedule(); return; }
        const delta = Math.max(.001, (now - previousTime) / 1000);
        // A hand spin whose gesture was dropped (window blur, a system gesture)
        // must not hang mid-turn: let go, and it settles on the nearest side.
        if (renderer.spinning && !gesture) renderer.spinRelease();
        watchFrames(now - lastDraw, now);
        previousTime = now;
        lastDraw = now;
        // Hold a hovered link long enough to click, then let a parked mouse
        // return to idle motion. Keyboard focus keeps a stable target.
        const poseHeld = Boolean(focusedAnchor || (pointerOverLink && now - lastPointerMove < 1800));
        const idle = !gesture && !flipLocked && !poseHeld && (!userControlled || now - lastPointerMove > 1400);
        const settling = renderer.draw({ rx, ry, rz, zoom, dragging: Boolean(gesture), flipped: lang === 'en', animate, idle, freezeTilt: flipLocked || poseHeld, freezeHover: flipLocked, focusLink: focusRect, reduced: reducedMotion.matches, delta });
        motionSettling = settling && userControlled && !idle;
        const overCard = renderer.hoverPointer && renderer.surfacePoint(renderer.hoverPointer.x, renderer.hoverPointer.y);
        canvas.style.cursor = gesture ? 'grabbing' : renderer.hoveredLink ? 'pointer' : overCard ? 'grab' : 'default';
        syncAmbient();
        if (flipLocked && renderer.flipProgress === 1) {
            flipLocked = false;
            applyHover();
        }
        if (animate || settling) schedule();
    }
    function watchFrames(gap, now) {
        if (gap > 400) { frameGaps.length = statGaps.length = 0; return; }
        statGaps.push(gap);
        if (statGaps.length > 40) statGaps.shift();
        if (statsNote && now - statsShown > 500) {
            statsShown = now;
            const perf = renderer.perf || {};
            const median = statGaps.length ? [...statGaps].sort((a, b) => a - b)[statGaps.length >> 1] : 0;
            statsNote.textContent = [perf.gpu, `${perf.mode || 'full'}${perf.reason ? ` (${perf.reason})` : ''}`,
                `${canvas.width}×${canvas.height}`, `${median.toFixed(1)} ms`,
                perf.probe ? `probe ${perf.probe.estimate} ms` : '', compileNote()].filter(Boolean).join(' · ');
        }
        if (!renderer.useLite || renderer.lite || now < watchFrom) return;
        frameGaps.push(gap);
        if (frameGaps.length > 40) frameGaps.shift();
        if (frameGaps.length === 40 && [...frameGaps].sort((a, b) => a - b)[20] > 50) {
            renderer.useLite('runtime');
            frameGaps.length = 0;
        }
    }
    function syncAmbient() {
        // Pages whose backdrop is rendered in WebGL have no CSS ambient layer.
        if (!ambient) return;
        ambient.style.setProperty('--ambient-opacity', renderer.ambientOpacity.toFixed(4));
        if (renderer.ambientShift) {
            ambient.style.setProperty('--ambient-x', `${renderer.ambientShift[0].toFixed(3)}vw`);
            ambient.style.setProperty('--ambient-y', `${renderer.ambientShift[1].toFixed(3)}vh`);
        }
        if (renderer.shadowPoints) shadow.setAttribute('points', renderer.shadowPoints);
        if (renderer.shadowGradient) {
            ['x1', 'y1', 'x2', 'y2'].forEach((name, i) => shadowDensity.setAttribute(name, renderer.shadowGradient[i].toFixed(2)));
            shadowDensity.children[0].setAttribute('stop-opacity', renderer.shadowGradient[4].toFixed(4));
            shadowDensity.children[1].setAttribute('stop-opacity', renderer.shadowGradient[5].toFixed(4));
            ['x', 'y', 'width', 'height'].forEach((name, i) => shadowFilter.setAttribute(name, renderer.shadowBounds[i].toFixed(1)));
        }
    }
    function schedule() {
        if (!frame && renderer && !contextLost && !document.hidden) frame = requestAnimationFrame(render);
    }
    function setZoom(value) { lastPointerMove = performance.now(); zoom = clamp(value, 0.5, 2.5); schedule(); }
    function reset() {
        lastPointerMove = performance.now();
        baseRx = baseRy = baseRz = hoverRx = hoverRy = hoverRz = rx = ry = rz = 0;
        hoverAnchor = null;
        userControlled = true;
        zoom = 1;
        schedule();
    }
    scene.addEventListener('wheel', event => {
        // Preserve the browser's own accessibility zoom (Ctrl/Cmd + wheel).
        if (event.ctrlKey || event.metaKey) return;
        if (!renderer || contextLost || !root.classList.contains('webgl-ready')) return;
        event.preventDefault();
        const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1);
        setZoom(zoom - delta * 0.001);
    }, { passive: false });

    const distance = () => {
        const [a, b] = [...pointers.values()];
        return Math.hypot(a.x - b.x, a.y - b.y);
    };
    function hoverTilt(event) {
        bounds ||= scene.getBoundingClientRect();
        const centerX = bounds.left + bounds.width / 2;
        const centerY = bounds.top + bounds.height / 2;
        const x = clamp((event.clientX - centerX) / (bounds.width * .3), -1, 1);
        const y = clamp((event.clientY - centerY) / (bounds.height * .3), -1, 1);
        // A rigid plate: only its orientation changes. The near edge lifts
        // towards the viewer, without translating or deforming its surface.
        hoverRx = -y * 7;
        hoverRy = -x * 9;
        hoverRz = -x * y * .7;
        userControlled = true;
        applyHover();
        lastPointerMove = performance.now();
        schedule();
    }
    function applyHover() {
        if (flipLocked || gesture) return;
        rx = clamp(baseRx + hoverRx, -45, 45);
        ry = clamp(baseRy + hoverRy, -45, 45);
        rz = clamp(baseRz + hoverRz, -3, 3);
    }
    function clearPointerHover() {
        pointerOverLink = false;
        if (renderer) renderer.hoverPointer = null;
        if (!gesture) {
            hoverRx = hoverRy = hoverRz = 0;
            applyHover();
        }
        schedule();
    }
    scene.addEventListener('pointerdown', event => {
        if (event.button !== 0 || event.target.closest('a, button')) return;
        // Capture a gesture on the canvas, leaving HTML links to the browser.
        pendingClick = null;
        if (!renderer || contextLost || !root.classList.contains('webgl-ready') || flipLocked) { suppressClick = true; return; }
        lastPointerMove = performance.now();
        suppressClick = false;
        bounds = scene.getBoundingClientRect();
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        scene.setPointerCapture(event.pointerId);
        if (pointers.size === 1) {
            // A plate still spinning from a fling can be caught and held.
            const caught = Boolean(renderer.spinning);
            gesture = {
                x: event.clientX, y: event.clientY,
                rx: (renderer.rotationX - renderer.restPose[0]) * 180 / Math.PI,
                ry: (renderer.rotationY - renderer.restPose[1]) * 180 / Math.PI,
                onCard: caught || Boolean(renderer.surfacePoint(event.clientX, event.clientY)),
                url: caught ? null : renderer.hitTest(event.clientX, event.clientY),
                moved: caught, pinch: false, mode: null, samples: []
            };
            if (caught) startSpin(event);
        }
        if (pointers.size === 2) {
            gesture.pinch = true;
            gesture.moved = true;
            gesture.distance = gesture.onCard && renderer.surfacePoint(event.clientX, event.clientY) ? distance() : 0;
            gesture.zoom = zoom;
        }
    });
    scene.addEventListener('pointermove', event => {
        if (!renderer || contextLost || !root.classList.contains('webgl-ready')) return;
        if (pointers.has(event.pointerId)) {
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointers.size === 2 && gesture.distance > 0) {
                setZoom(gesture.zoom * distance() / gesture.distance);
            } else if (pointers.size === 1 && !gesture.pinch) {
                const dx = event.clientX - gesture.x;
                const dy = event.clientY - gesture.y;
                if (Math.hypot(dx, dy) > 5) gesture.moved = true;
                if (gesture.moved && gesture.onCard) {
                    root.classList.add('is-dragging');
                    userControlled = true;
                    // A landscape plate turns over top to bottom, a portrait one side
                    // to side. A drag mostly across that axis turns it over by hand;
                    // otherwise it tilts, as before.
                    const along = renderer.vertical ? dx : dy;
                    const across = renderer.vertical ? dy : dx;
                    if (!gesture.mode) {
                        gesture.mode = Math.abs(along) > Math.abs(across) * 1.1 ? 'spin' : 'tilt';
                        if (gesture.mode === 'spin') startSpin(event);
                    }
                    if (gesture.mode === 'spin') {
                        const position = renderer.vertical ? event.clientX : event.clientY;
                        const now = performance.now();
                        gesture.samples.push({ time: now, position });
                        while (gesture.samples.length > 2 && now - gesture.samples[0].time > 90) gesture.samples.shift();
                        const first = gesture.samples[0];
                        const speed = now - first.time > 8 ? (position - first.position) / (now - first.time) * 1000 : 0;
                        renderer.spinDrag(gesture.spinAngle + (position - gesture.spinFrom) * SPIN_PER_PIXEL, speed * SPIN_PER_PIXEL);
                        // The other axis tilts a little while the plate turns, and
                        // springs back on release (see below).
                        if (renderer.vertical) rx = clamp(gesture.rx + dy * 0.22, -15, 15);
                        else ry = clamp(gesture.ry + dx * 0.22, -15, 15);
                    } else {
                        rx = clamp(gesture.rx + dy * 0.22, -40, 40);
                        ry = clamp(gesture.ry + dx * 0.22, -40, 40);
                    }
                    schedule();
                }
            }
        }
        canvas.style.cursor = renderer?.hitTest(event.clientX, event.clientY) ? 'pointer'
            : renderer?.surfacePoint(event.clientX, event.clientY) ? 'grab' : 'default';
    });
    // Keep tracking over RU/EN too, so entering an overlay does not reset tilt.
    window.addEventListener('pointermove', event => {
        if (renderer && !contextLost && root.classList.contains('webgl-ready') && event.pointerType === 'mouse') {
            lastPointerMove = performance.now();
            renderer.hoverPointer = scene.contains(event.target) ? { x: event.clientX, y: event.clientY } : null;
            const overLink = finePointer.matches && !reducedMotion.matches
                && Boolean(renderer.linkAt(event.clientX, event.clientY));
            if (overLink !== pointerOverLink) {
                pointerOverLink = overLink;
                // freezeTilt holds the rendered pose; do not bake the current
                // idle angle into the user's base rotation on every hover.
                if (!overLink) { hoverRx = hoverRy = hoverRz = 0; applyHover(); }
            }
            schedule();
        }
        if (renderer && !contextLost && root.classList.contains('webgl-ready') && !gesture && !pointerOverLink && !focusedAnchor
            && event.pointerType === 'mouse' && finePointer.matches && !reducedMotion.matches) hoverTilt(event);
    });
    function updateFocusedAnchor(target) {
        focusedAnchor = target?.closest('.face a') || null;
        focusRect = null;
        if (focusedAnchor && renderer) {
            const face = focusedAnchor.closest('.face');
            const side = faces.indexOf(face);
            const index = [...face.querySelectorAll('a')].filter(link => link.getClientRects().length > 0).indexOf(focusedAnchor);
            const link = renderer.surfaces[side]?.links[index];
            if (link) focusRect = { ...link, side };
        }
        schedule();
    }
    function refreshFocusedAnchor() {
        if (document.activeElement.matches('.face a')) updateFocusedAnchor(document.activeElement);
        else if (focusedAnchor) updateFocusedAnchor(null);
    }
    scene.addEventListener('focusin', event => updateFocusedAnchor(event.target));
    scene.addEventListener('focusout', event => {
        if (event.target === focusedAnchor) {
            focusedAnchor = null;
            focusRect = null;
            schedule();
        }
    });
    // Half a turn per 260 px of drag; a fling carries the finger's speed.
    const SPIN_PER_PIXEL = Math.PI / 260;
    function startSpin(event) {
        gesture.mode = 'spin';
        renderer.spinStart();
        gesture.spinAngle = renderer.flipAngle;
        gesture.spinFrom = renderer.vertical ? event.clientX : event.clientY;
        gesture.samples = [{ time: performance.now(), position: gesture.spinFrom }];
    }
    function release(event) {
        if (!pointers.has(event.pointerId)) return;
        if (gesture?.mode === 'spin' && pointers.size === 1) {
            // A finger that stopped before lifting leaves no speed behind.
            const last = gesture.samples.at(-1);
            if (!last || performance.now() - last.time > 90) renderer.spinDrag(renderer.flipAngle, 0);
            renderer.spinRelease();
        }
        lastPointerMove = performance.now();
        suppressClick = Boolean(gesture?.moved || event.type !== 'pointerup');
        pointers.delete(event.pointerId);
        if (!pointers.size) {
            const moved = gesture?.moved && gesture.onCard;
            const spun = gesture?.mode === 'spin';
            if (!suppressClick) pendingClick = {
                onCard: gesture.onCard, url: gesture.url, time: performance.now()
            };
            gesture = null;
            root.classList.remove('is-dragging');
            if (moved && spun) {
                // After a hand spin the plate settles square: a sideways tilt left
                // by a diagonal fling would turn its face to the dark room.
                rx = baseRx; ry = baseRy; rz = baseRz;
                hoverRx = hoverRy = hoverRz = 0;
            } else if (moved) {
                // Keep the orientation the user chose; subsequent hover is a small offset.
                baseRx = rx; baseRy = ry; baseRz = rz;
                hoverRx = hoverRy = hoverRz = 0;
                hoverAnchor = { x: event.clientX, y: event.clientY };
            }
            schedule();
        }
    }
    scene.addEventListener('pointerup', release);
    scene.addEventListener('pointercancel', release);
    scene.addEventListener('lostpointercapture', release);
    scene.addEventListener('pointerleave', () => {
        bounds = null;
        clearPointerHover();
    });
    document.documentElement.addEventListener('pointerleave', () => {
        clearPointerHover();
    });
    scene.addEventListener('click', event => {
        if (event.target.closest('a, button')) return;
        if (!renderer || contextLost || !root.classList.contains('webgl-ready')) return;
        if (!flipLocked && !suppressClick && !getSelection()?.toString() && renderer?.flipProgress === 1) {
            // Touch click may arrive after the plate has moved. Use the surface
            // picked at pointerdown, rather than re-picking a different pose.
            const tap = pendingClick && event.detail !== 0 && performance.now() - pendingClick.time < 1000 ? pendingClick : null;
            const url = tap ? tap.url : renderer.hitTest(event.clientX, event.clientY);
            const onCard = tap ? tap.onCard : Boolean(renderer.surfacePoint(event.clientX, event.clientY));
            if (url) window.location.href = url;
            else if (onCard) flip();
            else reset();
        }
        pendingClick = null;
        suppressClick = false;
    });
    scene.addEventListener('keydown', event => {
        if (event.target !== scene) return;
        const actions = {
            Enter: flip, ' ': flip, Escape: reset,
            '+': () => setZoom(zoom + 0.1), '=': () => setZoom(zoom + 0.1), '-': () => setZoom(zoom - 0.1),
            ArrowLeft: () => { baseRy = clamp(baseRy - 5, -40, 40); }, ArrowRight: () => { baseRy = clamp(baseRy + 5, -40, 40); },
            ArrowUp: () => { baseRx = clamp(baseRx - 5, -40, 40); }, ArrowDown: () => { baseRx = clamp(baseRx + 5, -40, 40); }
        };
        if (actions[event.key]) { event.preventDefault(); lastPointerMove = performance.now(); userControlled = true; actions[event.key](); applyHover(); schedule(); }
    });
    const onResize = () => {
        bounds = null;
        if (renderer && !contextLost) {
            renderer.resize();
            refreshFocusedAnchor();
            schedule();
        }
    };
    window.addEventListener('resize', onResize);
    // iOS sends `resize` while a rotation is still settling, and Safari's
    // toolbars can change the page's height with no event at all: the canvas
    // kept a buffer for the old size and the card was drawn squashed. The
    // canvas's own box, observed after layout, is the size that counts.
    const observer = 'ResizeObserver' in window ? new ResizeObserver(onResize) : null;
    observer?.observe(canvas);
    window.addEventListener('blur', () => {
        renderer?.spinRelease();
        pendingClick = null;
        pointers.clear(); gesture = null; suppressClick = true;
        root.classList.remove('is-dragging');
        baseRx = rx; baseRy = ry; baseRz = rz; hoverRx = hoverRy = hoverRz = 0;
        pointerOverLink = false;
        if (renderer) renderer.hoverPointer = null;
        schedule();
    });
    document.addEventListener('visibilitychange', () => {
        root.classList.toggle('page-hidden', document.hidden);
        if (document.hidden) { cancelAnimationFrame(frame); frame = 0; }
        else schedule();
        schedule();
    });
    reducedMotion.addEventListener('change', () => { schedule(); });
    scene.tabIndex = 0;
    scene.setAttribute('role', 'group');

    setLanguage(languageFromUrl(), false);
    // An old `/#en` link on a page with per-language addresses moves to `/en/`.
    if (languagePaths && location.hash && location.pathname !== languagePaths[lang]) history.replaceState(null, '', urlFor(lang));
    async function initialize() {
        try {
            renderer = await CardRenderer.create(canvas);
            // A hand spin ends on a side: that side's language becomes current.
            renderer.onSpinSettle = side => {
                const next = side ? 'en' : 'ru';
                if (next !== lang) navigate(next);
                schedule();
            };
            root.classList.remove('webgl-fallback');
            root.classList.add('webgl-loading');
            canvas.hidden = false;
            renderer.resize();
            refreshFocusedAnchor();
            // Prepare the correct side before exposing the canvas to the first paint.
            renderer.draw({ rx, ry, rz, zoom, flipped: lang === 'en', animate: false, reduced: true, focusLink: focusRect, delta: 1 });
            syncAmbient();
            root.classList.add('webgl-ready');
            root.classList.remove('webgl-loading');
            clearTimeout(window.cardBootTimeout);

            contextLost = false;
            previousTime = performance.now();
            watchFrom = previousTime + 2000;
            if (statsNote) {
                statsNote.style.cssText = 'position:fixed;left:calc(10px + env(safe-area-inset-left,0px));top:calc(10px + env(safe-area-inset-top,0px));z-index:30;'
                    + 'max-width:calc(100vw - 20px);font:11px/1.4 ui-monospace,Menlo,monospace;color:#ffffffb3;background:#0009;padding:4px 7px;border-radius:5px;pointer-events:none';
                document.body.append(statsNote);
            }
            schedule();
        } catch (error) {
            console.warn('WebGL card unavailable; showing HTML contacts.', error);
            // Pages may name a separate plain version instead of the inline fallback.
            if (window.cardFallbackUrl) {
                // A context lost while loading (memory pressure, a background tab)
                // is not a missing WebGL: wait behind the loader for its restoration.
                if (canvas.getContext('webgl2')?.isContextLost()) return;
                const why = encodeURIComponent(String(error?.message || error).slice(0, 80));
                location.replace(`${window.cardFallbackUrl}?why=${why}${location.hash || (lang === 'en' ? '#en' : '')}`);
                return;
            }
            showFallback();
        }
    }
    function showFallback() {
        root.classList.remove('webgl-ready', 'webgl-loading');
        root.classList.add('webgl-fallback');
        clearTimeout(window.cardBootTimeout);
        pendingClick = null;
        suppressClick = true;
        gesture = null;
        pointerOverLink = false;
        const capturedPointers = [...pointers.keys()];
        pointers.clear();
        capturedPointers.forEach(pointerId => {
            if (scene.hasPointerCapture(pointerId)) scene.releasePointerCapture(pointerId);
        });
        root.classList.remove('is-dragging');
        faces.forEach(face => { face.hidden = face.lang !== lang; });
        setLanguage(lang, false);
        scene.removeAttribute('tabindex');
    }
    let contextEvents = new AbortController();
    function listenForContext() {
        const signal = contextEvents.signal;
        canvas.addEventListener('webglcontextlost', event => {
            event.preventDefault();
            contextLost = true;
            cancelAnimationFrame(frame); frame = 0;
            // With a separate plain version, wait for restoration behind the loader.
            if (window.cardFallbackUrl) {
                root.classList.remove('webgl-ready');
                root.classList.add('webgl-loading');
                return;
            }
            showFallback();
        }, { signal });
        canvas.addEventListener('webglcontextrestored', async () => {
            renderer = null;
            await initialize();
            scene.tabIndex = 0;
            setLanguage(lang, false);
            if (document.activeElement.matches('.face a')) updateFocusedAnchor(document.activeElement);
        }, { signal });
    }
    listenForContext();

    // Only the two home pages include the second scene. The entry renderer
    // stays inline so a first visit doesn't require an extra round trip.
    let switching = false;
    const sceneUrl = theme => {
        const url = new URL(__CARD_SCENE__, document.baseURI);
        url.searchParams.set('theme', theme);
        return url.href;
    };
    const preloaded = new Set();

    async function blendColours(from, to, duration) {
        const meta = document.querySelector('meta[name="theme-color"]');
        const inline = [root, document.body].map(element => element.style.backgroundColor);
        const mix = (a, b, weight) => a.map((v, i) => Math.round(v + (b[i] - v) * weight));
        const start = performance.now();
        for (let t = 0; t < 1;) {
            t = Math.min(1, (performance.now() - start) / duration);
            const weight = t < .5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2;
            const background = `rgb(${mix(from.background, to.background, weight).join(',')})`;
            root.style.backgroundColor = document.body.style.backgroundColor = background;
            meta?.setAttribute('content', background);
            root.style.setProperty('--loader', mix(from.loader, to.loader, weight).join(' '));
            root.style.setProperty('--glint', `rgb(${mix(from.glint, to.glint, weight).join(',')})`);
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
        const end = `rgb(${to.background.join(',')})`;
        [root, document.body].forEach((element, index) => {
            element.style.backgroundColor = inline[index] ? end : '';
        });
        meta?.setAttribute('content', getComputedStyle(root).getPropertyValue('--edge').trim());
        root.style.removeProperty('--loader');
        root.style.removeProperty('--glint');
    }

    // Read resolved colours so the transition also follows Safari's edge
    // colour and the theme-specific custom properties used by the loader.
    const colours = () => {
        const swatch = Object.assign(document.createElement('i'), { hidden: true });
        document.body.append(swatch);
        const rgb = value => {
            swatch.style.color = value;
            return getComputedStyle(swatch).color.match(/[\d.]+/g).slice(0, 3).map(Number);
        };
        const style = getComputedStyle(root);
        const result = {
            background: rgb(getComputedStyle(root).backgroundColor),
            loader: style.getPropertyValue('--loader').trim().split(/\s+/).map(Number),
            glint: rgb(style.getPropertyValue('--glint').trim())
        };
        swatch.remove();
        return result;
    };

    if (typeof __CARD_SCENE__ !== 'undefined') {
        globalThis.__cardSwitchTheme = async function (theme, apply) {
            if (!__CARD_PRESETS__[theme] || switching || !renderer || contextLost || !root.classList.contains('webgl-ready')) return false;
            switching = true;
            const old = renderer, oldCanvas = canvas, oldPreset = globalThis.__cardPreset;
            root.classList.add('theme-loading');
            if (reducedMotion.matches) old.resumeFade = 0;
            else old.fadeCard(0, .4);
            schedule();
            for (const start = performance.now(); old.resumeFade > 0 && performance.now() - start < 1500;) {
                await new Promise(resolve => setTimeout(resolve, 16));
            }
            paused = true;
            const before = colours();
            root.classList.add('theme-switching');
            apply();
            if (!reducedMotion.matches) await blendColours(before, colours(), 450);

            // Warm up in a second context. The old canvas remains available
            // until the new renderer can draw the same pose and language.
            const nextCanvas = Object.assign(document.createElement('canvas'), { className: 'card-canvas-next' });
            nextCanvas.setAttribute('aria-hidden', 'true');
            oldCanvas.after(nextCanvas);
            let next = null;
            try {
                globalThis.__cardPreset = __CARD_PRESETS__[theme];
                old.handOver();
                const { CardRenderer: NextRenderer } = await import(sceneUrl(theme));
                const ready = NextRenderer.create(nextCanvas, { quiet: true }).then(value => next = value);
                const timeout = new Promise((resolve, reject) => setTimeout(() => reject(new Error('scene too slow')), 15000));
                await Promise.race([ready, timeout]);
                globalThis.__cardRenderer = old;
                if (contextLost || renderer !== old) throw new Error('scene changed meanwhile');
                next.onSpinSettle = old.onSpinSettle;
                next.takeOver(old);
                if (reducedMotion.matches) next.resumeFade = 1;

                contextEvents.abort();
                contextEvents = new AbortController();
                observer?.unobserve(oldCanvas);
                oldCanvas.remove();
                old.destroy();
                old.gl.getExtension('WEBGL_lose_context')?.loseContext();
                root.classList.remove('theme-switching', 'theme-loading');
                nextCanvas.className = '';
                nextCanvas.id = 'card-canvas';
                renderer = next;
                canvas = nextCanvas;
                listenForContext();
                observer?.observe(nextCanvas);
                next.resize();
                next.show();
                globalThis.__cardRenderer = next;
                window.dispatchEvent(new Event('card-mode'));
                watchFrom = performance.now() + 2000;
                previousTime = performance.now();
                paused = false;
                schedule();
                return true;
            } catch (error) {
                console.warn('Theme switch without a reload failed; reloading.', error);
                globalThis.__cardPreset = oldPreset;
                globalThis.__cardRenderer = old;
                if (next) {
                    next.destroy();
                    next.gl.getExtension('WEBGL_lose_context')?.loseContext();
                }
                nextCanvas.remove();
                return false;
            } finally {
                switching = false;
            }
        };
        globalThis.__cardPreloadTheme = function (theme) {
            if (preloaded.has(theme)) return;
            preloaded.add(theme);
            document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href: sceneUrl(theme) }));
        };
    }
    window.addEventListener('pagehide', event => {
        cancelAnimationFrame(frame); frame = 0;
        if (!event.persisted) renderer?.destroy();
    });
    window.addEventListener('pageshow', event => { if (event.persisted) schedule(); });
    await initialize();
})();

// Bump this version and the asset query strings together on each release.
const RELEASE = '24';
const CACHE_PREFIX = `rep-count:${self.registration.scope}:`;
const CACHE_NAME = `${CACHE_PREFIX}${RELEASE}`;
const SHELL_PATHS = [
    './index.html', './style.css?v=24', './workouts.js?v=24',
    './script.js?v=24', './pwa.js?v=24', './storage.js?v=24', './storage-ui.js?v=24', './manifest.webmanifest',
    './icons/icon.svg', './icons/apple-touch-icon.png',
    './icons/icon-192.png', './icons/icon-512.png',
    './video_examples/gifs/barbell-split-squat.gif', './video_examples/gifs/push-up.gif',
    './video_examples/gifs/one-arm-dumbbell-row.gif', './video_examples/gifs/barbell-romanian-deadlift.gif',
    './video_examples/gifs/dumbbell-shoulder-press.gif', './video_examples/gifs/hammer-curl.gif',
    './video_examples/gifs/reverse-crunch.gif'
];
const SHELL_URLS = SHELL_PATHS.map(path => new URL(path, self.registration.scope).href);
const INDEX_URL = new URL('./index.html', self.registration.scope).href;

self.addEventListener('install', event => {
    // Fail the installation if any required file is missing; keep the old release.
    event.waitUntil(caches.open(CACHE_NAME).then(cache =>
        cache.addAll(SHELL_URLS.map(url => new Request(url, { cache: 'reload' })))
    ));
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(names.filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME).map(name => caches.delete(name)));
        await self.clients.claim();
    })());
});

self.addEventListener('message', event => {
    if (event.data?.type === 'ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    const scopePath = new URL(self.registration.scope).pathname;
    const isAppPage = request.mode === 'navigate' && (url.pathname === scopePath || url.pathname === new URL(INDEX_URL).pathname);
    if (!isAppPage && !SHELL_URLS.includes(url.href)) return;
    // Serve one complete release, including HTML, until its replacement activates.
    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(isAppPage ? INDEX_URL : request);
        return cached || fetch(request);
    })());
});

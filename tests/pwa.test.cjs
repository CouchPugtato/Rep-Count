const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const release = fs.readFileSync(path.join(root, 'sw.js'), 'utf8').match(/const RELEASE = '([^']+)'/)[1];

function worker(scope = 'https://example.test/Rep-Count/') {
    const handlers = {}, cached = new Map(), deleted = [];
    const context = {
        URL, Request, fetch: async () => { throw Error('offline'); },
        caches: {
            open: async () => ({
                addAll: async requests => { for (const request of requests) cached.set(request.url, { url: request.url }); },
                match: async request => cached.get(typeof request === 'string' ? request : request.url)
            }),
            keys: async () => [`rep-count:${scope}:old`, `rep-count:${scope}:${release}`, 'unrelated-cache'],
            delete: async name => { deleted.push(name); return true; }
        },
        self: { registration: { scope }, location: new URL(scope + 'sw.js'), clients: { claim: async () => {} }, skipWaiting: async () => {}, addEventListener: (type, fn) => handlers[type] = fn }
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'sw.js'), 'utf8'), context);
    return { handlers, cached, deleted };
}

test('manifest and precache resolve to existing files under a GitHub Pages subpath', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest')));
    assert.equal(manifest.start_url, './');
    assert.equal(manifest.scope, './');
    assert.equal(manifest.display, 'standalone');
    const { handlers, cached } = worker();
    let installation;
    handlers.install({ waitUntil: promise => installation = promise });
    await installation;
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    for (const url of cached.keys()) {
        const relative = new URL(url).pathname.replace('/Rep-Count/', '');
        assert.ok(fs.existsSync(path.join(root, relative)), relative);
        if (url.includes('?v=')) assert.ok(html.includes(url.split('/').at(-1)), url);
    }
    for (const [filename, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
        const png = fs.readFileSync(path.join(root, 'icons', filename));
        assert.equal(png.readUInt32BE(16), size);
        assert.equal(png.readUInt32BE(20), size);
    }
});

test('offline navigation and assets return the installed release at root and subpath', async () => {
    for (const scope of ['https://example.test/', 'https://example.test/Rep-Count/']) {
        const { handlers, cached } = worker(scope);
        let installation;
        handlers.install({ waitUntil: promise => installation = promise });
        await installation;
        for (const url of [scope, scope + 'index.html?launch=home']) {
            let response;
            handlers.fetch({ request: { url, method: 'GET', mode: 'navigate' }, respondWith: promise => response = promise });
            assert.equal((await response).url, scope + 'index.html');
        }
        for (const url of cached.keys()) {
            let response;
            handlers.fetch({ request: { url, method: 'GET' }, respondWith: promise => response = promise });
            assert.equal((await response).url, url);
        }
    }
});

test('worker leaves unrelated requests and other caches alone', async () => {
    const { handlers, deleted } = worker();
    for (const url of ['https://fonts.googleapis.com/css2', 'https://example.test/other/', 'https://example.test/Rep-Count/video_examples/demo.mp4']) {
        handlers.fetch({ request: { url, method: 'GET', mode: 'navigate' }, respondWith: () => assert.fail('unrelated request intercepted') });
    }
    let activation;
    handlers.activate({ waitUntil: promise => activation = promise });
    await activation;
    assert.deepEqual(deleted, ['rep-count:https://example.test/Rep-Count/:old']);
});

test('update button waits for the active workout and reloads only after activation', async () => {
    const windowHandlers = {}, serviceHandlers = {};
    const buttons = [];
    let tick, messages = 0, reloads = 0, storedSession = null;
    const registration = { waiting: { postMessage: () => messages++ }, addEventListener() {}, update: async () => {} };
    const context = {
        console, session: {}, location: { protocol: 'https:', reload: () => reloads++ },
        localStorage: { getItem: () => storedSession },
        navigator: { serviceWorker: { controller: {}, addEventListener: (type, fn) => serviceHandlers[type] = fn, register: async () => registration } },
        document: { body: { appendChild: button => buttons.push(button) }, addEventListener() {}, createElement: () => ({ addEventListener(type, fn) { this[type] = fn; }, remove() { this.removed = true; } }) }
    };
    context.window = { isSecureContext: true, addEventListener: (type, fn) => windowHandlers[type] = fn, setInterval: fn => tick = fn };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'pwa.js'), 'utf8'), context);
    await windowHandlers.load();
    assert.equal(buttons.length, 0);
    context.session = null;
    storedSession = '{}';
    tick();
    assert.equal(buttons.length, 0);
    storedSession = null;
    tick();
    assert.equal(buttons.length, 1);
    buttons[0].click();
    assert.equal(messages, 1);
    serviceHandlers.controllerchange();
    assert.equal(reloads, 1);
    context.session = {};
    serviceHandlers.controllerchange();
    assert.equal(reloads, 1);
});

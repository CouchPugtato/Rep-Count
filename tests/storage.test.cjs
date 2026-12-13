const test = require('node:test');
const assert = require('node:assert/strict');
const Storage = require('../storage.js');

function environment(seed = {}) {
    const data = new Map(Object.entries(seed));
    let fail = false;
    return {
        navigator: { storage: { persisted: async () => false, persist: async () => true } },
        localStorage: {
            getItem: key => data.get(key) || null,
            setItem: (key, value) => { if (fail) throw Error('Storage full'); data.set(key, value); },
            removeItem: key => { if (fail) throw Error('Storage full'); data.delete(key); }
        },
        crypto: { randomUUID: () => Math.random().toString(36).slice(2) },
        data,
        failWrites: value => fail = value
    };
}

test('storage requests protection, loads existing data and retains five automatic recovery copies', async () => {
    const env = environment({ 'rep-count-coach-v3': JSON.stringify({ workouts: [{ id: 'old' }], setting: 'keep' }) });
    const store = new Storage(env);
    await store.ready;
    assert.equal(store.status.persistence, 'Protected from automatic eviction');
    assert.equal(store.data.setting, 'keep');
    assert.equal(store.status.backend, 'Local storage fallback');
    for (let index = 0; index < 7; index++) assert.equal(await store.saveState({ workouts: Array.from({ length: index + 1 }, (_, n) => ({ id: `w${n}` })) }), true);
    const copies = await store.snapshots();
    assert.equal(copies.length, 5);
    assert.ok(copies.some(copy => copy.data.workouts.length === 7));
    assert.equal(store.status.local, 'Saved on this device');
});

test('save errors are visible and retries save the newest state and active session', async () => {
    const env = environment();
    const store = new Storage(env);
    await store.ready;
    env.failWrites(true);
    assert.equal(await store.saveState({ workouts: [{ id: 'latest' }] }), false);
    assert.equal(store.status.local, 'Save failed');
    assert.match(store.status.error, /Storage full/);
    env.failWrites(false);
    assert.equal(await store.saveSession({ id: 'in-progress', setIndex: 2 }), true);
    const reopened = new Storage(env);
    await reopened.ready;
    assert.equal(reopened.data.workouts[0].id, 'latest');
    assert.equal(reopened.activeSession.setIndex, 2);
});

test('unreadable saved data is never silently overwritten', async () => {
    const env = environment({ 'rep-count-coach-v3': '{broken' });
    const store = new Storage(env);
    await store.ready;
    assert.equal(store.blocked, true);
    assert.equal(await store.saveState({ workouts: [] }), false);
    assert.equal(env.data.get('rep-count-coach-v3'), '{broken');
    assert.equal(await store.replace({ workouts: [{ id: 'recovered' }] }), true);
    assert.equal(store.blocked, false);
});

test('failed explicit restore keeps the original in-memory data', async () => {
    const env = environment({ 'rep-count-coach-v3': JSON.stringify({ workouts: [{ id: 'original' }] }) });
    const store = new Storage(env);
    await store.ready;
    env.failWrites(true);
    assert.equal(await store.replace({ workouts: [{ id: 'replacement' }] }), false);
    assert.equal(store.data.workouts[0].id, 'original');
});

test('finished sessions are not resumed from primary storage or recovery copies', async () => {
    const env = environment();
    const store = new Storage(env);
    await store.ready;
    await store.saveSession({ id: 'done' });
    await store.saveState({ workouts: [{ id: 'done' }] });
    const reopened = new Storage(env);
    await reopened.ready;
    assert.equal(reopened.activeSession, null);
    assert.equal((await store.snapshots())[0].session, null);
});

test('rapid queued edits persist in order and do not keep references to mutable input', async () => {
    const env = environment();
    const store = new Storage(env);
    await store.ready;
    const data = { workouts: [{ id: 'first' }] };
    const first = store.saveState(data);
    data.workouts.push({ id: 'second' });
    const second = store.saveState(data);
    const third = store.saveSession({ id: 'active', setIndex: 3 });
    await Promise.all([first, second, third]);
    const reopened = new Storage(env);
    await reopened.ready;
    assert.equal(reopened.data.workouts.length, 2);
    assert.equal(reopened.activeSession.setIndex, 3);
});

test('denied persistence and recovery-copy failures are reported separately from primary saves', async () => {
    const env = environment();
    env.navigator.storage.persist = async () => false;
    const write = env.localStorage.setItem;
    env.localStorage.setItem = (key, value) => { if (key.endsWith('-recovery')) throw Error('No room for copies'); write(key, value); };
    const store = new Storage(env);
    await store.ready;
    assert.equal(store.status.persistence, 'Not granted');
    assert.equal(await store.saveState({ workouts: [{ id: 'saved' }] }), true);
    assert.equal(store.status.local, 'Saved on this device');
    assert.match(store.status.recoveryError, /recovery copy/);
    env.localStorage.setItem = write;
    assert.ok(await store.createSnapshot());
    assert.equal(store.status.recoveryError, '');
});

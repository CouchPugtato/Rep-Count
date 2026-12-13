/* Local persistence only. Recovery copies stay on this device. */
class RepCountStorage {
    constructor(env = globalThis) {
        this.env = env;
        this.key = 'rep-count-coach-v3';
        this.db = null;
        this.data = null;
        this.activeSession = null;
        this.listeners = new Set();
        this.queue = Promise.resolve(true);
        this.pending = 0;
        this.revision = 0;
        this.committedRevision = 0;
        this.workoutRows = new Map();
        this.recoveryDay = '';
        this.status = { backend: 'Opening storage', local: 'Opening', savedAt: null, persistence: 'Checking', recoveryAt: null, recoveryError: '', error: '' };
        this.ready = this.initialize();
    }

    copy(value) { return value == null ? null : JSON.parse(JSON.stringify(value)); }
    subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
    notify() { for (const listener of this.listeners) listener(this.status); }
    request(request) { return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
    transactionDone(tx) { return new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error || Error('Transaction failed')); }); }

    async checkPersistence(request = true) {
        const storage = this.env.navigator?.storage;
        try {
            if (!storage?.persisted) this.status.persistence = 'Unavailable';
            else {
                let granted = await storage.persisted();
                if (!granted && request && storage.persist) granted = await storage.persist();
                this.status.persistence = granted ? 'Protected from automatic eviction' : 'Not granted';
            }
        } catch { this.status.persistence = 'Could not check'; }
        this.notify();
    }

    readLegacy(key) {
        const raw = this.env.localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    }

    async initialize() {
        // Persistence is requested before migration; a denial does not block saving.
        await this.checkPersistence();
        try {
            if (!this.env.indexedDB) throw Error('IndexedDB is unavailable');
            this.db = await new Promise((resolve, reject) => {
                const opening = this.env.indexedDB.open('rep-count-data', 1);
                opening.onupgradeneeded = () => {
                    const db = opening.result;
                    db.createObjectStore('meta');
                    db.createObjectStore('workouts', { keyPath: 'key' });
                    db.createObjectStore('sessions');
                    db.createObjectStore('snapshots', { keyPath: 'id' });
                };
                opening.onsuccess = () => resolve(opening.result);
                opening.onerror = () => reject(opening.error);
                opening.onblocked = () => reject(Error('Close other Rep Count windows and reopen'));
            });
            this.db.onversionchange = () => { this.db.close(); this.status.local = 'Save failed'; this.status.error = 'Storage changed in another window. Reopen the app.'; this.notify(); };
            const tx = this.db.transaction(['meta', 'workouts', 'sessions', 'snapshots'], 'readonly');
            const [meta, rows, active, snapshots] = await Promise.all([
                this.request(tx.objectStore('meta').get('state')),
                this.request(tx.objectStore('workouts').getAll()),
                this.request(tx.objectStore('sessions').get('active')),
                this.request(tx.objectStore('snapshots').getAll())
            ]);
            this.status.backend = 'IndexedDB';
            this.activeSession = active || null;
            this.workoutRows = new Map(rows.map(row => [row.key, JSON.stringify(row.value)]));
            if (meta) {
                this.revision = meta.revision || 0;
                this.committedRevision = this.revision;
                const byKey = new Map(rows.map(row => [row.key, row.value]));
                this.data = { ...meta.data, workouts: meta.workoutKeys.map(key => {
                    if (!byKey.has(key)) throw Error('A saved workout is missing');
                    return byKey.get(key);
                }) };
                this.revision = meta.revision || 0;
                this.committedRevision = this.revision;
                this.status.savedAt = meta.savedAt;
            } else {
                this.data = this.readLegacy(this.key);
                this.activeSession = this.readLegacy(`${this.key}-active-session`);
                if (this.data) {
                    if (!Array.isArray(this.data.workouts)) throw Error('Existing workout data is unreadable');
                    await this.write({ data: this.data, session: this.activeSession, revision: ++this.revision });
                    try {
                        await this.snapshotNow('Before storage migration', this.data, this.activeSession);
                        // Keep the original data until both migration and recovery succeed.
                        this.env.localStorage.removeItem(this.key);
                        this.env.localStorage.removeItem(`${this.key}-active-session`);
                    } catch { this.status.recoveryError = 'Migration saved, but the recovery copy failed. Original local data was retained.'; }
                }
            }
            const newest = snapshots.sort((a, b) => b.createdAt - a.createdAt)[0];
            if (newest) { this.status.recoveryAt = newest.createdAt; this.recoveryDay = new Date(newest.createdAt).toISOString().slice(0, 10); }
            this.status.local = this.data ? 'Saved on this device' : 'Ready';
        } catch (error) {
            if (this.db) {
                // Never replace unreadable database contents with an empty state.
                this.status.backend = 'IndexedDB';
                this.status.local = 'Recovery needed';
                this.status.error = error.message || 'Could not open saved data';
                this.blocked = true;
            } else {
                this.status.backend = 'Local storage fallback';
                try {
                    this.data = this.readLegacy(this.key);
                    this.activeSession = this.readLegacy(`${this.key}-active-session`);
                    if (this.data && !Array.isArray(this.data.workouts)) throw Error('Unreadable saved data');
                    this.status.local = this.data ? 'Saved on this device' : 'Ready';
                } catch {
                    this.blocked = true;
                    this.status.local = 'Recovery needed';
                    this.status.error = 'Saved data could not be read. Import a backup or open an on-device recovery copy.';
                }
            }
        }
        if (this.data) this.lastSnapshotWorkouts = this.copy(this.data.workouts);
        this.notify();
        return this;
    }

    saveState(data) { if (this.blocked) return Promise.resolve(false); this.data = this.copy(data); return this.schedule(); }
    saveSession(session) { if (this.blocked) return Promise.resolve(false); this.activeSession = this.copy(session); return this.schedule(); }

    schedule() {
        const payload = { data: this.copy(this.data), session: this.copy(this.activeSession), revision: ++this.revision };
        this.pending++;
        this.status.local = 'Saving…';
        this.notify();
        const task = async () => {
            let saved = false;
            try {
                if (this.blocked) throw Error(this.status.error || 'Recovery is required before saving');
                const historyChanged = JSON.stringify(payload.data?.workouts || []) !== JSON.stringify(this.lastSnapshotWorkouts);
                await this.write(payload);
                saved = true;
                this.status.error = '';
                const day = new Date().toISOString().slice(0, 10);
                if (payload.data && (historyChanged || this.recoveryDay !== day)) {
                    try {
                        await this.snapshotNow(historyChanged ? 'Workout history saved' : 'Daily recovery', payload.data, payload.session);
                        this.lastSnapshotWorkouts = this.copy(payload.data.workouts);
                        this.status.recoveryError = '';
                    } catch { this.status.recoveryError = 'Could not create a recovery copy. Export a backup.'; }
                }
            } catch (error) {
                this.status.error = error.message || 'Saving failed. Keep the app open and export a backup.';
            } finally {
                this.pending--;
                this.status.local = this.pending ? 'Saving…' : saved ? 'Saved on this device' : 'Save failed';
                this.notify();
            }
            return saved;
        };
        this.queue = this.queue.then(task, task);
        return this.queue;
    }

    async write({ data, session, revision }) {
        const savedAt = Date.now();
        if (session?.id && data?.workouts?.some(record => record.id === session.id)) session = null;
        if (!this.db) {
            if (data) this.env.localStorage.setItem(this.key, JSON.stringify(data));
            if (session) this.env.localStorage.setItem(`${this.key}-active-session`, JSON.stringify(session));
            else this.env.localStorage.removeItem(`${this.key}-active-session`);
        } else {
            const tx = this.db.transaction(['meta', 'workouts', 'sessions'], 'readwrite');
            const completed = this.transactionDone(tx);
            const nextRows = new Map((data?.workouts || []).map((value, index) => [`${index}:${value.id || ''}`, JSON.stringify(value)]));
            let conflict = false;
            const current = tx.objectStore('meta').get('state');
            current.onsuccess = () => {
                if ((current.result?.revision || 0) !== this.committedRevision) {
                    conflict = true;
                    tx.abort();
                    return;
                }
                if (data) {
                    const settings = { ...data };
                    delete settings.workouts;
                    tx.objectStore('meta').put({ data: settings, workoutKeys: [...nextRows.keys()], revision, savedAt }, 'state');
                    for (const [key, value] of nextRows) {
                        if (this.workoutRows.get(key) !== value) tx.objectStore('workouts').put({ key, value: JSON.parse(value) });
                    }
                    for (const key of this.workoutRows.keys()) if (!nextRows.has(key)) tx.objectStore('workouts').delete(key);
                }
                if (session) tx.objectStore('sessions').put(session, 'active');
                else tx.objectStore('sessions').delete('active');
            };
            try { await completed; }
            catch (error) { if (conflict) throw Error('Data changed in another window. Export any unsaved work, then reopen the app.'); throw error; }
            this.committedRevision = revision;
            if (data) this.workoutRows = nextRows;
        }
        this.status.savedAt = savedAt;
    }

    async snapshotNow(label, data = this.data, session = this.activeSession) {
        if (!data) return null;
        if (session?.id && data.workouts?.some(record => record.id === session.id)) session = null;
        const createdAt = Date.now();
        const id = `${createdAt}-${this.env.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)}`;
        const snapshot = { id, label, createdAt, data: this.copy(data), session: this.copy(session) };
        if (this.db) {
            const tx = this.db.transaction('snapshots', 'readwrite');
            const completed = this.transactionDone(tx);
            const store = tx.objectStore('snapshots');
            const reading = store.getAll();
            reading.onsuccess = () => {
                const older = reading.result.sort((a, b) => b.createdAt - a.createdAt);
                for (const entry of older.slice(4)) store.delete(entry.id);
                store.put(snapshot);
            };
            await completed;
        } else {
            const older = this.readLegacy(`${this.key}-recovery`) || [];
            this.env.localStorage.setItem(`${this.key}-recovery`, JSON.stringify([snapshot, ...older].slice(0, 5)));
        }
        this.status.recoveryAt = createdAt;
        this.status.recoveryError = '';
        this.recoveryDay = new Date(createdAt).toISOString().slice(0, 10);
        this.notify();
        return snapshot;
    }

    async createSnapshot(label = 'Recovery copy') {
        await this.queue;
        try { return await this.snapshotNow(label); }
        catch { this.status.recoveryError = 'Could not create a recovery copy. Export a backup.'; this.notify(); return null; }
    }

    async snapshots() {
        const snapshots = this.db ? await this.request(this.db.transaction('snapshots', 'readonly').objectStore('snapshots').getAll()) : this.readLegacy(`${this.key}-recovery`) || [];
        return snapshots.sort((a, b) => b.createdAt - a.createdAt);
    }

    async replace(data, session = null) {
        // A user-selected restore can repair unreadable primary data.
        await this.queue;
        const previous = { data: this.data, session: this.activeSession, blocked: this.blocked };
        this.blocked = false;
        this.data = this.copy(data);
        this.activeSession = this.copy(session);
        const saved = await this.schedule();
        if (!saved) { this.data = previous.data; this.activeSession = previous.session; this.blocked = previous.blocked; }
        return saved;
    }
}

if (typeof module !== 'undefined' && module.exports) module.exports = RepCountStorage;
if (typeof window !== 'undefined') window.RepStorage = new RepCountStorage(window);

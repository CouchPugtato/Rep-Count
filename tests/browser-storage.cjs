// Optional integration check: real Edge, IndexedDB and offline service-worker reload.
// Run on Windows with: node tests/browser-storage.cjs
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rep-count-storage-'));
const screenshot = path.join(os.tmpdir(), 'rep-count-storage-check.png');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = path.resolve(root, pathname.replace(/^\/Rep-Count\//, '') || 'index.html');
    if (!pathname.startsWith('/Rep-Count/') || !file.startsWith(root + path.sep)) return res.writeHead(404).end();
    fs.readFile(file, (error, data) => {
        if (error) return res.writeHead(404).end();
        res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(data);
    });
});

(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const browser = spawn(process.env.REP_COUNT_BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--no-first-run', '--disable-extensions', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
    let cdp, socket;
    try {
        const portFile = path.join(profile, 'DevToolsActivePort');
        for (let i = 0; i < 80 && !fs.existsSync(portFile); i++) await delay(100);
        const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
        await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
        let sequence = 0;
        const pending = new Map();
        socket.addEventListener('message', event => {
            const message = JSON.parse(event.data);
            if (!pending.has(message.id)) return;
            const job = pending.get(message.id);
            clearTimeout(job.timeout);
            pending.delete(message.id);
            message.error ? job.reject(Error(JSON.stringify(message.error))) : job.resolve(message.result);
        });
        cdp = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++sequence;
            const timeout = setTimeout(() => { pending.delete(id); reject(Error(`Timeout: ${method}`)); }, 12000);
            pending.set(id, { resolve, reject, timeout });
            socket.send(JSON.stringify({ id, method, params }));
        });
        async function evaluate(expression) {
            const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
            if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
            return result.result.value;
        }
        async function ready() {
            for (let i = 0; i < 100; i++) {
                if (await evaluate(`Boolean(window.RepStorage && document.querySelector('.storage-summary'))`)) return;
                await delay(100);
            }
            throw Error('App did not finish opening');
        }
        await cdp('Page.enable');
        await cdp('Network.enable');
        await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
            if (!localStorage.getItem('storage-test-seeded')) {
                localStorage.setItem('storage-test-seeded','yes');
                localStorage.setItem('rep-count-coach-v3', JSON.stringify({programStart:'2026-01-01',homeVolumeStart:'2026-01-01',workouts:[{id:'legacy-workout',date:'2026-01-01',workoutId:'upperPush',name:'Upper Push',exercises:[{exerciseId:'dbBench',name:'Dumbbell Bench Press',sets:[{weight:15,reps:10,rir:'2'}]}]}]}));
                localStorage.setItem('rep-count-coach-v3-active-session',JSON.stringify({id:'legacy-active',workoutId:'homeA',startedAt:Date.now(),exerciseIndex:0,setIndex:1,drafts:{},exercises:['homeSplit','homePush','homeRow','homeRdl','homePress'].map((id,index)=>({exerciseId:id,programExerciseId:id,name:id,targetSets:2,sets:index?[]:[{weight:0,reps:8,rir:'2'}],warmups:[]})),restTimer:{endAt:Date.now()+120000,timerType:'set',nextSet:2,exerciseName:'Split Squat'}}));
            }` });
        await cdp('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/Rep-Count/` });
        await ready();
        assert.equal(await evaluate(`(async()=>{await RepStorage.queue;return RepStorage.status.backend})()`), 'IndexedDB');
        assert.equal(await evaluate(`state.workouts[0].id`), 'legacy-workout');
        assert.equal(await evaluate(`session.exercises[0].sets.length`), 1);
        assert.equal(await evaluate(`localStorage.getItem(STORAGE_KEY)`), null);
        assert.ok(await evaluate(`(async()=> (await RepStorage.snapshots()).length)()`));
        await evaluate(`(async()=>{await navigator.serviceWorker.ready;for(let i=0;i<80&&!navigator.serviceWorker.controller;i++)await new Promise(r=>setTimeout(r,100));})()`);
        await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
        await cdp('Page.reload');
        await ready();
        assert.equal(await evaluate(`session.id`), 'legacy-active');
        assert.equal(await evaluate(`Boolean(document.getElementById('rest-clock'))`), true);
        await evaluate(`closeRestTimer()`);
        assert.equal(await evaluate(`(async()=>{for(const id of Object.keys(EXERCISE_DEMOS)){showExerciseInfo(id);const image=document.querySelector('.exercise-demo img');await image.decode();if(image.naturalWidth!==480||image.naturalHeight!==270)throw Error('Bad demo: '+id);}closeModal();return true;})()`), true);
        await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await evaluate(`showExerciseInfo('homeSplit')`);
        assert.equal(await evaluate(`!document.querySelector('.exercise-demo img')&&document.querySelector('.demo-note').textContent.includes('Barbell')`), true);
        await evaluate(`toggleExerciseDemo('homeSplit')`);
        assert.equal(await evaluate(`(async()=>{await document.querySelector('.exercise-demo img').decode();return true;})()`), true);
        await evaluate(`toggleExerciseDemo('homeSplit')`);
        assert.equal(await evaluate(`!document.querySelector('.exercise-demo img')`), true);
        await cdp('Emulation.setEmulatedMedia', { features: [] });
        await evaluate(`showExerciseInfo('homeRdl')`);
        await delay(300);
        fs.writeFileSync(path.join(os.tmpdir(), 'rep-count-demo-check.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
        await evaluate(`closeModal()`);
        assert.equal(await evaluate(`(async()=>{const original=RepStorage.write;RepStorage.write=async()=>{throw Error('Injected save failure')};const result=await saveState();const shown=document.querySelector('.storage-summary strong').textContent;RepStorage.write=original;await saveState();return !result&&shown==='Save failed';})()`), true);
        await evaluate(`discardWorkout();`);
        await evaluate(`(async()=>{for(let i=1;i<=7;i++){state.workouts.push({id:'new-'+i,date:dateKey(),name:'Workout A',workoutId:'homeA',exercises:[]});await saveState();}})()`);
        assert.equal(await evaluate(`(async()=> (await RepStorage.snapshots()).length)()`), 5);
        const target = await evaluate(`(async()=> (await RepStorage.snapshots()).find(copy=>copy.data.workouts.length===5).id)()`);
        await evaluate(`previewRecovery(${JSON.stringify(target)})`);
        assert.equal(await evaluate(`document.querySelector('#modal h2').textContent`), 'Restore recovery copy?');
        await evaluate(`restoreRecoveryCopy()`);
        await delay(300);
        await ready();
        assert.equal(await evaluate(`state.workouts.length`), 5);
        assert.equal(await evaluate(`state.workouts[0].id`), 'legacy-workout');
        assert.equal(await evaluate(`(async()=> (await RepStorage.snapshots()).some(copy=>copy.label==='Before restoring a recovery copy'&&copy.data.workouts.length===8))()`), true);
        await evaluate(`showStorageDetails()`);
        await delay(300);
        fs.writeFileSync(screenshot, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
        assert.equal(await evaluate(`(async()=>{const other=new RepCountStorage(window);await other.ready;await other.saveState({...state,conflictTest:true});const result=await RepStorage.saveSession(null);return !result&&RepStorage.status.error.includes('another window');})()`), true);
        console.log('PASS: IndexedDB migration, active-session recovery, offline reload, all 7 offline GIFs, reduced-motion and demo visibility controls, visible save failure, snapshot retention, confirmed restore with rollback copy, and stale-window conflict protection.');
        console.log(`Preview: ${screenshot}`);
        await cdp('Browser.close');
        socket.close();
    } finally {
        browser.kill();
        server.close();
        await delay(300);
        if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('rep-count-storage-')) {
            try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
        }
    }
})().catch(error => { console.error(error); process.exitCode = 1; });

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function appContext(savedState) {
    const storage = new Map();
    if (savedState) storage.set('rep-count-coach-v3', JSON.stringify(savedState));
    const app = { innerHTML: '' };
    const element = () => ({ innerHTML: '', classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, remove() {}, querySelector() { return null; }, setAttribute() {} });
    const context = {
        console, Date, Math, JSON, crypto: { randomUUID: () => 'test-session' }, navigator: {},
        setTimeout: () => 0, setInterval: () => 0, clearInterval() {},
        localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
        document: { getElementById: id => id === 'app' ? app : null, querySelector: () => null, querySelectorAll: () => [], createElement: element, body: { appendChild() {} }, addEventListener() {}, removeEventListener() {} }
    };
    context.window = context;
    vm.createContext(context);
    const root = path.resolve(__dirname, '..');
    vm.runInContext(fs.readFileSync(path.join(root, 'workouts.js'), 'utf8') + '\n' + fs.readFileSync(path.join(root, 'script.js'), 'utf8'), context);
    return { run: code => vm.runInContext(code, context), app };
}

test('RIR remains unknown until explicitly selected, including old records and reloads', () => {
    const { run } = appContext();
    assert.equal(run(`sanitizeSetLog({weight:15,reps:25,rir:'2'}).rirSource`), 'legacy');
    assert.equal(run(`confirmedEffort({rir:'2'})`), false);
    assert.equal(run(`startWorkout('homeA'); currentSetDraft().rir`), '');
    assert.equal(run(`selectDraftRir('2'); session=loadSession(); currentSetDraft().rirSource`), 'reported');
    assert.equal(run(`selectDraftRir(''); currentSetDraft().rirSource`), 'unreported');
});

test('same-weight comparisons and reps graph exclude other loads and variations', () => {
    const { run } = appContext();
    run(`state.variations.homeRdl='standard';
        state.workouts=[
            {date:'2026-12-01',exercises:[{exerciseId:'homeRdl',name:EXERCISES.homeRdl.name,variation:'standard',sets:[{weight:15,reps:12},{weight:15,reps:11},{weight:20,reps:8}]}]},
            {date:'2026-12-03',exercises:[{exerciseId:'homeRdl',name:EXERCISES.homeRdl.name,variation:'kickstand',sets:[{weight:15,reps:20}]}]},
            {date:'2026-12-05',exercises:[{exerciseId:'homeRdl',name:EXERCISES.homeRdl.name,variation:'standard',sets:[{weight:15,reps:14},{weight:15,reps:12},{weight:10,reps:25}]}]}
        ];`);
    assert.equal(run(`exerciseMetricHistory('homeRdl','reps').map(p=>p.value).join(',')`), '12,14');
    const comparison = run(`renderSameWeightComparison('homeRdl')`);
    assert.match(comparison, /12, 11/);
    assert.match(comparison, /14, 12/);
    assert.doesNotMatch(comparison, /2026-12-03/);
});

test('outcomes, skipped exercises, deferrals and prescriptions survive backup and session restore', () => {
    const { run } = appContext();
    run(`startWorkout('homeA',true); moveExerciseToEnd();`);
    assert.equal(run(`session.exercises[0].exerciseId`), 'homeSplit');
    run(`closeModal(); session=loadSession();`);
    assert.equal(run(`session.exercises[0].exerciseId`), 'homeSplit');
    run(`moveExerciseToEnd(); confirmMoveExerciseToEnd(); session=loadSession();`);
    assert.equal(run(`session.exercises.at(-1).deferredCount`), 1);
    assert.equal(run(`session.exercises[0].targetReps.join(',')`), '6,20');
    run(`confirmSkipExercise(); confirmFinishWorkoutEarly();`);
    assert.equal(run(`state.workouts[0].quick`), true);
    assert.equal(run(`state.workouts[0].outcome`), 'finished-early');
    assert.equal(run(`state.workouts[0].exercises.length`), 4);
    assert.equal(run(`state.workouts[0].exercises[0].status`), 'skipped');
    assert.equal(run(`normalizeBackupState(state).workouts[0].exercises.at(-1).deferredCount`), 1);
    assert.equal(run(`normalizeBackupState(state).workouts[0].routineVersion`), 'home-volume-v2');
});

test('variations are remembered and cannot change after working sets', () => {
    const { run } = appContext();
    run(`startWorkout('homeA'); chooseVariation('homeSplit','weighted','session'); currentSetDraft().weight=15; completeSet(); chooseVariation('homeSplit','bodyweight','session'); session=loadSession();`);
    assert.equal(run(`session.exercises[0].variation`), 'weighted');
    assert.equal(run(`state.variations.homeSplit`), 'weighted');
    assert.equal(run(`normalizeBackupState(state).variations.homeSplit`), 'weighted');
    assert.equal(run(`session.exercises[0].sets[0].completedAt > 0`), true);
});

test('suggestions and steppers use owned weights; progression needs explicit effort and sufficient sets', () => {
    const { run } = appContext();
    run(`state.homeVolumeStart=addDays(dateKey(),-21); state.availableWeights=[15,20];
        state.workouts=[{date:dateKey(),workoutId:'homeA',exercises:[{exerciseId:'homeRow',name:EXERCISES.homeRow.name,targetSets:3,sets:Array.from({length:3},()=>({weight:15,reps:25,rir:'2'}))}]}];`);
    assert.equal(run(`suggestedWeight('homeRow').value`), 15);
    run(`state.workouts[0].exercises[0].sets.forEach(set=>set.rirSource='reported')`);
    assert.equal(run(`suggestedWeight('homeRow').value`), 20);
    run(`state.availableWeights=[15]`);
    assert.equal(run(`suggestedWeight('homeRow').value`), 15);
    assert.equal(run(`suggestedWeight('homePress').value`), 0);
    run(`state.availableWeights=[5,15,20]; startWorkout('homeA'); adjustDraftValue('weight',1);`);
    assert.equal(run(`currentSetDraft().weight`), 5);
    run(`adjustDraftValue('weight',1)`);
    assert.equal(run(`currentSetDraft().weight`), 15);
    assert.equal(run(`normalizeBackupState(state).availableWeights.join(',')`), '5,15,20');
});

test('old backups retain historical exercises and mark effort provenance as unknown', () => {
    const { run } = appContext();
    assert.equal(run(`normalizeBackupState({workouts:[{workoutId:'upperPush',date:'2026-10-01',exercises:[{exerciseId:'dbBench',name:'Dumbbell Bench Press',sets:[{weight:20,reps:12,rir:'2'}]}]}]}).workouts[0].exercises[0].sets[0].rirSource`), 'legacy');
    assert.equal(run(`normalizeBackupState({workouts:[]}).availableWeights.join(',')`), '15');
});

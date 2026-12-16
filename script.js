const STORAGE_KEY = "rep-count-coach-v3";
const SESSION_STORAGE_KEY = `${STORAGE_KEY}-active-session`;
const app = document.getElementById("app");

let activeView = "home";
let activeWorkoutId = null;
let workoutReturnView = "plan";
let session = null;
let restTimer = null;
let restTimerCleanup = null;
let audioContext = null;
let pendingRestoreState = null;
let equipmentDraftWeight = 15;

function dateKey(date = new Date()) {
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function addDays(key, amount) {
    const date = new Date(`${key}T12:00:00`);
    date.setDate(date.getDate() + amount);
    return dateKey(date);
}

function normalizeClimbingDay(value) {
    return value === "thu" ? "thu" : "tue";
}

function defaultState() {
    return {
        programStart: dateKey(),
        homeVolumeStart: null,
        climbingDay: "tue",
        substitutions: {},
        workouts: [],
        weighIns: [],
        nutrition: {},
        measurements: [],
        statsExerciseId: null,
        statsMetric: "weight",
        variations: {},
        availableWeights: [15],
        lastBackupAt: null
    };
}

function loadState() {
    try {
        const saved = window.RepStorage ? window.RepStorage.data : JSON.parse(localStorage.getItem(STORAGE_KEY));
        const loaded = saved ? { ...defaultState(), ...saved } : defaultState();
        loaded.climbingDay = normalizeClimbingDay(loaded.climbingDay);
        loaded.variations = sanitizeVariations(loaded.variations);
        loaded.availableWeights = sanitizeAvailableWeights(loaded.availableWeights);
        return loaded;
    } catch (error) {
        return defaultState();
    }
}

let state = defaultState();

function saveState() {
    if (window.RepStorage) return window.RepStorage.saveState(state);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
}

function saveSession() {
    if (window.RepStorage) return window.RepStorage.saveSession(session);
    try {
        if (session) localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
        else localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (error) {
        toast("Could not save this session. Keep the app open and export a backup.");
    }
}

function loadSession() {
    try {
        const saved = window.RepStorage ? window.RepStorage.activeSession : JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY));
        const workout = WORKOUTS[saved?.workoutId];
        const expectedIds = workout ? (saved?.quick ? workout.exercises.slice(0, 4) : workout.exercises) : [];
        if (!saved || !workout || !Array.isArray(saved.exercises) || saved.exercises.length !== expectedIds.length) {
            if (!window.RepStorage) localStorage.removeItem(SESSION_STORAGE_KEY);
            return null;
        }

        const programExerciseIds = saved.exercises.map((item, index) => EXERCISES[item?.programExerciseId] ? item.programExerciseId : workout.exercises[index]);
        const expectedExerciseIds = [...expectedIds].sort();
        if ([...programExerciseIds].sort().some((id, index) => id !== expectedExerciseIds[index])) {
            if (!window.RepStorage) localStorage.removeItem(SESSION_STORAGE_KEY);
            return null;
        }

        const exercises = saved.exercises.map((item, index) => {
            const programExerciseId = programExerciseIds[index];
            const allowedExerciseIds = [programExerciseId, EXERCISES[programExerciseId].alternateId].filter(Boolean);
            const exerciseId = allowedExerciseIds.includes(item?.exerciseId) ? item.exerciseId : programExerciseId;
            const exercise = EXERCISES[exerciseId];
            return {
                ...sanitizeExerciseLog(item, saved.workoutId),
                exerciseId,
                programExerciseId,
                name: exercise.name,
                targetSets: Math.round(safeNumber(item?.targetSets, 1, 20)),
                sets: Array.isArray(item?.sets) ? item.sets.slice(0, 20).map(sanitizeSetLog) : [],
                warmups: Array.isArray(item?.warmups) ? item.warmups.slice(0, 20).map(sanitizeSetLog) : []
            };
        });
        const exerciseIndex = Math.round(safeNumber(saved.exerciseIndex, 0, exercises.length - 1));
        const setIndex = Math.round(safeNumber(saved.setIndex, 0, exercises[exerciseIndex].targetSets));
        const drafts = {};
        if (saved.drafts && typeof saved.drafts === "object") {
            Object.entries(saved.drafts).forEach(([key, draft]) => {
                const legacyMatch = key.match(/^(\d+):(\d+)$/);
                const stableMatch = key.match(/^([A-Za-z][A-Za-z0-9_-]*):(\d+)$/);
                if (legacyMatch && programExerciseIds[Number(legacyMatch[1])]) {
                    drafts[`${programExerciseIds[Number(legacyMatch[1])]}:${Math.round(safeNumber(legacyMatch[2], 0, 20))}`] = sanitizeSetLog(draft);
                } else if (stableMatch && workout.exercises.includes(stableMatch[1])) {
                    drafts[`${stableMatch[1]}:${Math.round(safeNumber(stableMatch[2], 0, 20))}`] = sanitizeSetLog(draft);
                }
            });
        }
        const timer = saved.restTimer;
        const restTimerState = timer && Number.isFinite(Number(timer.endAt)) && ["set", "exercise"].includes(timer.timerType)
            ? {
                endAt: Number(timer.endAt),
                timerType: timer.timerType,
                nextSet: Math.round(safeNumber(timer.nextSet, 1, 20)),
                exerciseName: typeof timer.exerciseName === "string" ? timer.exerciseName.slice(0, 100) : "",
                completedName: typeof timer.completedName === "string" ? timer.completedName.slice(0, 100) : "",
                nextName: typeof timer.nextName === "string" ? timer.nextName.slice(0, 100) : "",
                minimized: timer.minimized === true
            }
            : null;
        return {
            id: typeof saved.id === "string" ? saved.id.slice(0, 100) : String(Date.now()),
            workoutId: saved.workoutId,
            quick: saved.quick === true,
            startedAt: Number.isFinite(Number(saved.startedAt)) ? Number(saved.startedAt) : Date.now(),
            routineVersion: typeof saved.routineVersion === "string" ? saved.routineVersion : "legacy",
            exerciseIndex,
            setIndex,
            drafts,
            exercises,
            restTimer: restTimerState
        };
    } catch (error) {
        if (!window.RepStorage) localStorage.removeItem(SESSION_STORAGE_KEY);
        return null;
    }
}

function escapeHtml(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function programWeek() {
    const start = new Date(`${state.programStart}T12:00:00`);
    const today = new Date(`${dateKey()}T12:00:00`);
    return Math.max(1, Math.floor((today - start) / 604800000) + 1);
}

function getSchedule() {
    const schedule = BASE_SCHEDULE.map(item => ({ ...item }));
    const climbIndex = normalizeClimbingDay(state.climbingDay) === "thu" ? 3 : 1;
    schedule[climbIndex] = { ...schedule[climbIndex], type: "climb", title: "Rock climbing" };
    return schedule;
}

function todaySchedule() {
    const dayIndex = (new Date().getDay() + 6) % 7;
    return getSchedule()[dayIndex];
}

function selectedExerciseId(id) {
    const exercise = EXERCISES[id];
    return state.substitutions[id] && exercise.alternateId ? exercise.alternateId : id;
}

function hasSubstitution(id) {
    const exercise = EXERCISES[id];
    return Boolean(exercise.alternateId || exercise.alternate);
}

function exerciseName(id) {
    const exercise = EXERCISES[id];
    const selectedId = selectedExerciseId(id);
    if (selectedId !== id) return EXERCISES[selectedId].name;
    return state.substitutions[id] && exercise.alternate ? exercise.alternate : exercise.name;
}

function exerciseReps(id) {
    const exercise = EXERCISES[id];
    const selectedId = selectedExerciseId(id);
    if (selectedId !== id) return EXERCISES[selectedId].reps;
    return state.substitutions[id] && exercise.alternateReps ? exercise.alternateReps : exercise.reps;
}

function homeVolumeWeek() {
    const elapsed = (new Date(`${dateKey()}T12:00:00`) - new Date(`${state.homeVolumeStart}T12:00:00`)) / 604800000;
    return Math.max(1, Math.floor(elapsed) + 1);
}

function homeVolumeSummary() {
    const week = homeVolumeWeek();
    return week === 1 ? "Build-up week 1: 2 sets each. Next week adds a set to squats and push-ups." : week === 2 ? "Build-up week 2: 3 sets for squats and push-ups, 2 for the others." : "3 sets for the first 4 exercises; 2 sets for the fifth.";
}

function prescribedSets(workoutId, exerciseId) {
    if (session?.workoutId === workoutId && session.quick) return 1;
    const workout = WORKOUTS[workoutId];
    const normal = workout.setOverrides?.[exerciseId] ?? EXERCISES[exerciseId].sets;
    if (ACTIVE_WORKOUT_IDS.includes(workoutId)) {
        if (homeVolumeWeek() === 1) return Math.min(2, normal);
        if (homeVolumeWeek() === 2 && !HOME_CORE.slice(0, 2).includes(exerciseId)) return Math.min(2, normal);
        return normal;
    }
    return programWeek() === 1 ? Math.min(2, normal) : normal;
}

function confirmedEffort(set) {
    return set.rirSource === "reported" && set.rir !== "" && Number(set.rir) >= 1;
}

function currentVariation(id) {
    const log = session?.exercises?.find(item => item.exerciseId === id);
    return log ? log.variation || "" : state.variations?.[id] || "";
}

function variationLabel(id, value) {
    return EXERCISE_VARIATIONS[id]?.[value] || "Not recorded";
}

function renderVariationControl(id, value, context) {
    const options = EXERCISE_VARIATIONS[id];
    if (!options) return "";
    return `<div class="variation-control"><span>${!value && context !== "chart" ? "Variation · choose once" : "Variation"}</span><div>${Object.entries(options).map(([key, label]) => `<button class="${value === key ? "selected" : ""}" aria-pressed="${value === key}" onclick="chooseVariation('${id}', '${key}', '${context}')">${label}</button>`).join("")}${context === "chart" ? `<button class="${!value ? "selected" : ""}" onclick="chooseVariation('${id}', '', 'chart')">Not recorded</button>` : ""}</div></div>`;
}

window.chooseVariation = function(id, value, context) {
    if (value && !EXERCISE_VARIATIONS[id]?.[value]) return;
    if (context === "session" && currentSessionExercise().sets.length) return toast("Change variation before logging sets");
    state.variations[id] = value;
    if (context === "session") {
        currentSessionExercise().variation = value;
        delete session.drafts[currentDraftKey()];
        if (id === "homeSplit" && value === "bodyweight") currentSetDraft().weight = 0;
        saveSession();
    }
    saveState();
    if (context === "session") renderActiveExercise();
    else if (context === "chart") refreshProgressChart();
    else renderWorkoutOverview();
};

function matchingExerciseHistory(id, variation = state.variations?.[id] || "") {
    return state.workouts.flatMap(workout => (workout.exercises || [])
        .filter(log => log.exerciseId === id && log.name === EXERCISES[id].name && (log.variation || "") === variation && log.sets?.length)
        .map(log => ({ date: workout.date, log })));
}

function renderSameWeightComparison(id, variation = state.variations?.[id] || "") {
    const history = matchingExerciseHistory(id, variation);
    const latest = history.at(-1);
    if (!latest) return `<div class="same-weight-comparison">Log a session to compare reps at the same weight.</div>`;
    const weight = Number(latest.log.sets[0].weight);
    const matches = history.filter(entry => entry.log.sets.some(set => Number(set.weight) === weight)).slice(-2);
    return `<div class="same-weight-comparison"><strong>${formatWeight(weight)} lb · reps per set</strong>${matches.map(entry => `<div><span>${escapeHtml(entry.date)}</span><b>${entry.log.sets.filter(set => Number(set.weight) === weight).map(set => set.reps).join(", ")}</b></div>`).join("")}<small>${matches.length < 2 ? "One session at this weight. " : ""}Reps graph uses this weight. Compare matching sets; more sets alone does not mean stronger.</small></div>`;
}

function refreshProgressChart() {
    const section = document.getElementById("progress-chart-section");
    if (section) section.outerHTML = renderProgressChart();
}

function previousExerciseSafe(exerciseId, selectedName = EXERCISES[exerciseId].name, variation = currentVariation(exerciseId)) {
    const aliases = {
        machineChest: [{ exerciseId: "dbBench", name: "Machine Chest Press" }],
        latPulldown: [{ exerciseId: "pullup", name: "Lat Pulldown" }],
        legPress: [{ exerciseId: "hackSquat", name: "Leg Press" }]
    };
    for (let i = state.workouts.length - 1; i >= 0; i--) {
        const found = state.workouts[i].exercises?.find(item =>
            (item.exerciseId === exerciseId && item.name === selectedName && (item.variation || "") === variation)
            || aliases[exerciseId]?.some(alias => item.exerciseId === alias.exerciseId && item.name === alias.name)
        );
        if (found?.sets?.length) {
            const priorWorkout = WORKOUTS[state.workouts[i].workoutId];
            const targetSets = Number(found.targetSets) || priorWorkout?.setOverrides?.[exerciseId] || EXERCISES[exerciseId].sets;
            return { ...found, targetSets };
        }
    }
    return null;
}

function setSummary(sets) {
    if (!sets?.length) return "No previous sets yet";
    const weights = [...new Set(sets.map(set => Number(set.weight || 0)))];
    const weight = weights.length === 1 ? `${weights[0]} lb · ` : "";
    return `${weight}${sets.map(set => set.reps).join(", ")} reps`;
}

function progressionAdvice(exerciseId) {
    const previous = previousExerciseSafe(exerciseId);
    if (!previous) return "Use a light starting weight.";
    if (programWeek() < 3) return "Repeat the weight with controlled reps.";
    const [, top] = exerciseReps(exerciseId);
    const goodSets = previous.sets.filter(set => Number(set.reps) >= top && confirmedEffort(set));
    if (goodSets.length === previous.sets.length) {
        if (EXERCISES[exerciseId].bodyweight && !state.substitutions[exerciseId]) {
            return "Top reps reached. Add reps before using added weight.";
        }
        return "Top reps reached on every set. Use the smallest weight increase.";
    }
    const targetSet = previous.sets.find(set => Number(set.reps) < top);
    return `Repeat the weight and try for ${Math.min(top, Number(targetSet?.reps || 0) + 1)} clean reps on one set.`;
}

function weightStep(exerciseId) {
    return WEIGHT_GUIDE[exerciseId]?.step || 5;
}

function sanitizeVariations(raw) {
    return Object.fromEntries(Object.entries(raw && typeof raw === "object" ? raw : {}).filter(([id, value]) => EXERCISE_VARIATIONS[id]?.[value]));
}

function sanitizeAvailableWeights(raw) {
    if (!Array.isArray(raw)) return [15];
    return [...new Set(raw.filter(value => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000))].sort((a, b) => a - b).slice(0, 100);
}

function availableLoad(id, desired, direction = "down") {
    if (!id.startsWith("home")) return desired;
    const weights = [0, ...sanitizeAvailableWeights(state.availableWeights)];
    return direction === "up" ? weights.find(weight => weight > desired) ?? desired : weights.filter(weight => weight <= desired).at(-1) ?? 0;
}

window.showEquipment = function() {
    const choices = [...new Set([2.5, 5, 7.5, 10, 12.5, 15, 20, 25, 30, 35, 40, 45, 50, ...state.availableWeights])].sort((a, b) => a - b);
    showModal(`<h2>Available weights</h2><p>Select the weights you own, per dumbbell. Add lighter household weights here too. Changes save automatically.</p><div class="equipment-options">${choices.map(weight => `<button class="${state.availableWeights.includes(weight) ? "selected" : ""}" aria-pressed="${state.availableWeights.includes(weight)}" onclick="toggleAvailableWeight(${weight})">${formatWeight(weight)} lb</button>`).join("")}</div><div class="stepper equipment-stepper"><button onclick="adjustEquipmentWeight(-0.5)" aria-label="Decrease custom weight">−</button><div class="stepper-value"><strong id="equipment-weight">${formatWeight(equipmentDraftWeight)}</strong><small>lb per dumbbell</small></div><button onclick="adjustEquipmentWeight(0.5)" aria-label="Increase custom weight">+</button></div><button class="button soft full" onclick="addAvailableWeight()">Add this weight</button><button class="button primary full equipment-done" onclick="finishEquipmentSettings()">Done</button>`);
};

window.adjustEquipmentWeight = function(amount) {
    equipmentDraftWeight = Math.max(0.5, Math.min(1000, equipmentDraftWeight + amount));
    document.getElementById("equipment-weight").textContent = formatWeight(equipmentDraftWeight);
};

window.toggleAvailableWeight = function(weight) {
    state.availableWeights = state.availableWeights.includes(weight) ? state.availableWeights.filter(value => value !== weight) : sanitizeAvailableWeights([...state.availableWeights, weight]);
    saveState();
    showEquipment();
};

window.addAvailableWeight = function() {
    state.availableWeights = sanitizeAvailableWeights([...state.availableWeights, equipmentDraftWeight]);
    saveState();
    showEquipment();
};

window.finishEquipmentSettings = function() {
    closeModal();
    if (session) renderActiveExercise();
    else if (activeView === "workout") renderWorkoutOverview();
    else if (activeView === "plan") renderPlan();
    else renderHome();
};

function formatWeight(value) {
    return Number(value).toFixed(Number(value) % 1 === 0 ? 0 : 1);
}

function suggestedWeight(exerciseId, selectedName = EXERCISES[exerciseId].name) {
    const exercise = EXERCISES[exerciseId];
    const guide = WEIGHT_GUIDE[exerciseId] || { start: 0, step: 5 };
    const usingAlternate = Boolean(state.substitutions[exerciseId] && exercise.alternate && !exercise.alternateId);
    const previous = previousExerciseSafe(exerciseId, selectedName);
    const step = guide.step || 5;

    if (!previous?.sets?.length) {
        const desired = Number(usingAlternate && guide.alternateStart !== undefined ? guide.alternateStart : guide.start || 0);
        const value = availableLoad(exerciseId, desired);
        if (exercise.bodyweight && !usingAlternate) return { value: 0, label: "Bodyweight", reason: "No added weight." };
        if (exerciseId.startsWith("home") && !value) return { value: 0, label: "Lighter weight needed", reason: "Add a manageable lighter weight in Equipment before logging this lift. No suitable owned load is set." };
        return { value, label: `${formatWeight(value)} lb`, reason: exerciseId.startsWith("home") ? "Per dumbbell. Use lighter weights if needed; leave 1–2 clean reps." : "First-session trial. Adjust for 1–2 RIR." };
    }

    const [minimum, maximum] = exercise.reps;
    const sets = previous.sets;
    const baseWeight = Number(sets[0].weight || 0);
    if (exercise.bodyweight && !usingAlternate && baseWeight === 0) {
        return { value: 0, label: "Bodyweight", reason: "Add reps first, then use a harder variation or added weight when appropriate." };
    }

    const sameWeight = sets.every(set => Number(set.weight || 0) === baseWeight);
    const currentWorkoutId = ACTIVE_WORKOUT_IDS.find(id => WORKOUTS[id].exercises.includes(exerciseId));
    const requiredSets = currentWorkoutId ? prescribedSets(currentWorkoutId, exerciseId) : previous.targetSets;
    const allAtTop = sets.length >= Math.max(previous.targetSets, requiredSets) && sameWeight && sets.every(set => Number(set.reps) >= maximum && confirmedEffort(set));
    const hardSets = sets.filter(set => Number(set.reps) < minimum || (set.rirSource === "reported" && String(set.rir) === "0" && Number(set.reps) <= minimum)).length;

    if (allAtTop && (exerciseId.startsWith("home") || programWeek() >= 3)) {
        const value = exerciseId.startsWith("home") ? availableLoad(exerciseId, baseWeight, "up") : baseWeight + step;
        if (value === baseWeight) return { value, label: `${formatWeight(value)} lb`, reason: "Top reps reached. A heavier weight or harder variation is needed; update Equipment when ready." };
        return { value, label: `${formatWeight(value)} lb`, reason: `Last time: ${setSummary(sets)}. Increase one step.` };
    }
    if (hardSets >= Math.ceil(sets.length / 2) && baseWeight > 0) {
        const value = availableLoad(exerciseId, Math.max(0, baseWeight - step));
        return { value, label: `${formatWeight(value)} lb`, reason: `Last time: ${setSummary(sets)}. Reduce one step.` };
    }
    const owned = !exerciseId.startsWith("home") || baseWeight === 0 || state.availableWeights.includes(baseWeight);
    return { value: owned ? baseWeight : availableLoad(exerciseId, baseWeight), label: `${formatWeight(owned ? baseWeight : availableLoad(exerciseId, baseWeight))} lb`, reason: owned ? `Last time: ${setSummary(sets)}. Repeat the weight; report RIR to confirm readiness for an increase.` : "Previous weight is not in Equipment. Select an owned load or update Equipment." };
}

function icon(name) {
    const paths = {
        home: '<path d="M3 11.5 12 4l9 7.5V21h-6v-6H9v6H3z"/>',
        train: '<path d="M6 8v8M3 10v4m15-6v8m3-6v4M6 12h12"/>',
        nutrition: '<path d="M12 21c5-3 7-7 7-11-4 0-7 1-9 4m2 7C7 19 5 15 5 10c3 0 5 .5 7 2"/>',
        chevron: '<path d="m9 18 6-6-6-6"/>',
        swap: '<path d="m7 7-3 3 3 3m-3-3h13M17 17l3-3-3-3m3 3H7"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        check: '<path d="m5 12 4 4L19 6"/>',
        play: '<path d="m8 5 11 7-11 7z"/>'
    };
    return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
}

function layout(content, view = activeView) {
    return `<main class="app-shell">${window.renderStorageSummary?.() || ""}${content}</main>${session ? "" : `
        <nav class="bottom-nav" aria-label="Main navigation">
            ${navButton("home", "Today", "home", view)}
            ${navButton("plan", "Workouts", "train", view)}
            ${navButton("nutrition", "Food", "nutrition", view)}
        </nav>`}`;
}

function navButton(target, label, iconName, current) {
    return `<button class="nav-item ${current === target ? "active" : ""}" onclick="navigate('${target}')">${icon(iconName)}<span>${label}</span></button>`;
}

window.navigate = function(view) {
    activeView = view;
    if (view === "home") renderHome();
    if (view === "plan") renderPlan();
    if (view === "nutrition") renderNutrition();
};

function renderHome() {
    activeView = "home";
    const nextId = nextHomeWorkoutId();
    const today = { type: "workout", workout: nextId, long: "Up next" };
    const completedToday = state.workouts.some(item => ACTIVE_WORKOUT_IDS.includes(item.workoutId) && item.date === dateKey());
    app.innerHTML = layout(`
        <section class="screen home-screen">
            <header class="topbar">
                <div><p class="app-name">REP COUNT</p><h1>Today</h1></div>
                <button class="week-chip" onclick="showProgramSettings()">Home routine</button>
            </header>

            ${homeTodayCard(today)}

            <div class="weight-method home-routine-note"><strong>${completedToday ? "Today's workout is saved" : "3 sessions a week · Any days"}</strong><span>${completedToday ? "Rest today and return to the next workout when ready." : "Follow A → B → C. Aim for a day between sessions. Missed a day? Continue where you left off."}</span></div>
            <button class="button soft full" onclick="showWorkoutPicker()">Choose a different workout</button>

        </section>
    `, "home");
}

function nextHomeWorkoutId() {
    const last = state.workouts.slice().reverse().find(item => ACTIVE_WORKOUT_IDS.includes(item.workoutId));
    return ACTIVE_WORKOUT_IDS[(ACTIVE_WORKOUT_IDS.indexOf(last?.workoutId) + 1) % ACTIVE_WORKOUT_IDS.length];
}

function homeTodayCard(today) {
    if (today.type === "workout") {
        const workout = WORKOUTS[today.workout];
        const sets = workout.exercises.reduce((sum, id) => sum + prescribedSets(today.workout, id), 0);
        const completed = state.workouts.some(item => item.date === dateKey() && item.workoutId === today.workout);
        return `<section class="today-workout-card">
            <div class="today-card-label"><span>${today.long}</span><strong>${completed ? "Completed" : "Workout"}</strong></div>
            <h2>${workout.name}</h2>
            <p>${workout.focus}</p>
            <div class="today-workout-meta"><span>${workout.exercises.length} exercises</span><span>${sets} working sets</span></div>
            <div class="home-exercise-preview">${workout.exercises.slice(0, 3).map((id, index) => `<span><i>${index + 1}</i>${exerciseName(id)}</span>`).join("")}<span><i>+</i>${workout.exercises.length - 3} more</span></div>
            <button class="button primary full home-start" onclick="startWorkout('${today.workout}')">${icon("play")} ${completed ? "Start again" : "Start workout"}</button>
            <button class="home-details" onclick="openWorkout('${today.workout}', 'home')">View exercises</button>
        </section>`;
    }
    if (today.type === "climb") {
        return `<section class="today-workout-card climb"><div class="today-card-label"><span>${today.long}</span><strong>Climbing</strong></div><h2>Rock climbing</h2><p>Pulling, grip, forearms, biceps, lats + upper back.</p><button class="button primary full home-start" onclick="markClimbing()">Mark complete ${icon("check")}</button></section>`;
    }
    return `<section class="today-workout-card rest"><div class="today-card-label"><span>${today.long}</span><strong>Rest</strong></div><h2>Rest day</h2><p>No workout scheduled.</p><button class="button soft full home-start" onclick="showWorkoutPicker()">Choose a workout ${icon("chevron")}</button></section>`;
}

window.showWorkoutPicker = function() {
    activeView = "workout-picker";
    app.innerHTML = layout(`
        <section class="screen workout-picker-screen">
            <button class="text-back" onclick="navigate('home')">← Today</button>
            <header class="picker-header"><h1>Choose a workout</h1></header>
            <div class="workout-choice-list">
                ${ACTIVE_WORKOUT_IDS.map(workoutChoiceCard).join("")}
            </div>
        </section>
    `, "home");
};

function workoutChoiceCard(workoutId) {
    const workout = WORKOUTS[workoutId];
    const day = workoutId === nextHomeWorkoutId() ? "Up next" : "Home workout";
    const sets = workout.exercises.reduce((sum, exerciseId) => sum + prescribedSets(workoutId, exerciseId), 0);
    const preview = workout.exercises.slice(0, 3).map(exerciseName).join(" · ");
    return `<button class="workout-choice" onclick="openWorkout('${workoutId}', 'picker')"><span class="workout-choice-day">${day}</span><strong>${escapeHtml(workout.name)}</strong><small>${workout.exercises.length} exercises · ${sets} sets</small><span class="workout-choice-preview">${escapeHtml(preview)}</span><span class="workout-choice-open">View workout ${icon("chevron")}</span></button>`;
}

function isTodayIndex(index) {
    return index === (new Date().getDay() + 6) % 7;
}

window.setClimbingDay = function(day) {
    const nextDay = normalizeClimbingDay(day);
    if (state.climbingDay === nextDay) return;
    state.climbingDay = nextDay;
    saveState();
    activeView === "plan" ? renderPlan() : renderHome();
    toast(`Climbing set for ${nextDay === "tue" ? "Tuesday" : "Thursday"}`);
};

window.toggleClimbingDay = function() {
    window.setClimbingDay(state.climbingDay === "tue" ? "thu" : "tue");
};

window.openScheduleDay = function(index) {
    const day = getSchedule()[index];
    if (day.type === "workout") openWorkout(day.workout, activeView === "home" ? "home" : "plan");
    else {
        activeView = "plan";
        renderPlan(index);
    }
};

window.markClimbing = function() {
    const today = dateKey();
    const existing = state.workouts.find(item => item.date === today && item.type === "climb");
    if (!existing) state.workouts.push({ id: crypto.randomUUID?.() || String(Date.now()), date: today, type: "climb", name: "Rock climbing", exercises: [], duration: 0 });
    saveState();
    toast("Climbing logged");
    renderHome();
};

function renderPlan(selectedDay = null) {
    activeView = "plan";
    const stats = workoutStats();
    app.innerHTML = layout(`
        <section class="screen">
            <header class="page-header"><div><h1>Workouts</h1></div><button class="week-chip" onclick="showProgramSettings()">Home routine</button></header>
            <div class="weight-method"><strong>3 sessions a week · Allow 40–55 minutes at full volume</strong><span>A → B → C, on any days. Aim for a day between sessions. ${homeVolumeSummary()}</span></div>
            <div class="home-workout-list workout-page-list">
                ${ACTIVE_WORKOUT_IDS.map(id => workoutPageRow(id, WORKOUTS[id])).join("")}
            </div>
            <div class="weight-method home-routine-note"><strong>Dumbbells + floor space</strong><span>Use bodyweight or lighter weights when needed. Dumbbell loads are per hand; unilateral reps are per side. Increase reps before weight. On busy days, use the quick workout: 1 set of the first 4 exercises.</span></div>
            <button class="button soft full" onclick="showEquipment()">Equipment · ${state.availableWeights.length ? state.availableWeights.map(formatWeight).join(", ") + " lb" : "No weights selected"}</button>
            <div class="safety-inline"><strong>Stop for unusual pain.</strong><p>Stop for sharp or joint pain, numbness, dizziness, chest pain, or feeling faint. Seek medical attention when needed.</p></div>
            <section class="history-section">
                <div class="section-heading"><h2>Recent activity</h2></div>
                ${state.workouts.length ? state.workouts.slice().reverse().slice(0, 5).map(historyRow).join("") : `<div class="empty-state">Completed workouts appear here.</div>`}
            </section>
            <section class="backup-section">
                <div><h2>Backup</h2><p>${state.lastBackupAt ? `Last export: ${formatBackupDate(state.lastBackupAt)}` : "Export your data to Files or iCloud Drive."}</p></div>
                <div class="backup-actions"><button class="button soft" onclick="backupData()">Back up</button><button class="button outline" onclick="chooseRestoreFile()">Restore</button></div>
                <button class="button text full" onclick="showStorageDetails()">Storage & recovery</button>
                <input id="restore-file" type="file" accept="application/json,.json" hidden onchange="restoreData(event)">
            </section>
            ${renderProgressChart()}
            <section class="stats-section" aria-label="Training stats">
                <h2>Stats</h2>
                <div class="stats-grid">
                    <div><strong>${stats.workouts}</strong><span>workouts</span></div>
                    <div><strong>${stats.sets}</strong><span>sets</span></div>
                    <div><strong>${stats.minutes}</strong><span>minutes</span></div>
                    <div><strong>${state.workouts.filter(item => ACTIVE_WORKOUT_IDS.includes(item.workoutId)).length}</strong><span>home sessions</span></div>
                </div>
            </section>
        </section>
    `, "plan");
}

function workoutStats() {
    const activities = Array.isArray(state.workouts) ? state.workouts : [];
    const lifting = activities.filter(item => item?.type !== "climb");
    return {
        workouts: lifting.length,
        sets: lifting.reduce((total, workout) => total + (workout.exercises || []).reduce((sum, exercise) => sum + (exercise.sets?.length || 0), 0), 0),
        minutes: lifting.reduce((total, workout) => total + Math.max(0, Number(workout.duration) || 0), 0),
        climbs: activities.filter(item => item?.type === "climb").length
    };
}

function statsExerciseIds() {
    const current = ACTIVE_WORKOUT_IDS.flatMap(workoutId => WORKOUTS[workoutId].exercises);
    const historical = state.workouts.flatMap(item => (item.exercises || []).map(log => log.exerciseId)).filter(id => EXERCISES[id]);
    return [...new Set([...current, ...historical].flatMap(id => [id, EXERCISES[id].alternateId].filter(Boolean)))];
}

function selectedStatsExerciseId() {
    const ids = statsExerciseIds();
    if (ids.includes(state.statsExerciseId)) return state.statsExerciseId;
    const workouts = Array.isArray(state.workouts) ? state.workouts : [];
    for (let workoutIndex = workouts.length - 1; workoutIndex >= 0; workoutIndex--) {
        const exercises = workouts[workoutIndex].exercises || [];
        for (let exerciseIndex = exercises.length - 1; exerciseIndex >= 0; exerciseIndex--) {
            if (ids.includes(exercises[exerciseIndex].exerciseId)) return exercises[exerciseIndex].exerciseId;
        }
    }
    return ids[0];
}

function selectedStatsMetric() {
    return state.statsMetric === "reps" ? "reps" : "weight";
}

function exerciseMetricHistory(exerciseId, metric) {
    const selectedName = EXERCISES[exerciseId].name;
    const referenceWeight = Number(matchingExerciseHistory(exerciseId).at(-1)?.log.sets[0]?.weight || 0);
    const byDate = new Map();
    const workouts = Array.isArray(state.workouts) ? state.workouts : [];
    workouts.forEach(workout => {
        const exercise = (workout.exercises || []).find(item => item.exerciseId === exerciseId && item.name === selectedName && (item.variation || "") === (state.variations?.[exerciseId] || ""));
        const values = (exercise?.sets || []).filter(set => metric !== "reps" || Number(set.weight) === referenceWeight).map(set => Number(set[metric])).filter(value => Number.isFinite(value) && (metric === "weight" ? value >= 0 : value > 0));
        if (!values.length || !validDate(workout.date)) return;
        const best = Math.max(...values);
        byDate.set(workout.date, Math.max(byDate.get(workout.date) ?? -Infinity, best));
    });
    return [...byDate.entries()].sort(([left], [right]) => left.localeCompare(right)).slice(-12).map(([date, value]) => ({ date, value }));
}

function metricValueLabel(value, metric) {
    return metric === "weight" ? `${formatWeight(value)} lb` : `${Math.round(value)} reps`;
}

function renderProgressChart() {
    const exerciseId = selectedStatsExerciseId();
    const metric = selectedStatsMetric();
    const points = exerciseMetricHistory(exerciseId, metric);
    const name = EXERCISES[exerciseId].name;
    let graph;
    if (!points.length) {
        graph = `<div class="chart-empty">No logged ${metric === "weight" ? "weights" : "reps"} yet.</div>`;
    } else {
        const width = 300;
        const height = 105;
        const left = 12;
        const right = 12;
        const top = 19;
        const bottom = 18;
        const plotWidth = width - left - right;
        const plotHeight = height - top - bottom;
        const values = points.map(point => point.value);
        const low = Math.min(...values);
        const high = Math.max(...values);
        const increment = metric === "weight" ? weightStep(exerciseId) : 1;
        const padding = high === low ? Math.max(increment, high * .1, metric === "weight" ? 2.5 : 1) : Math.max((high - low) * .15, increment);
        const minimum = Math.max(0, Math.floor((low - padding) / increment) * increment);
        const maximum = Math.max(minimum + increment, Math.ceil((high + padding) / increment) * increment);
        const xAt = index => points.length === 1 ? left + plotWidth / 2 : left + index / (points.length - 1) * plotWidth;
        const yAt = value => top + (maximum - value) / (maximum - minimum) * plotHeight;
        const coordinates = points.map((point, index) => `${xAt(index).toFixed(1)},${yAt(point.value).toFixed(1)}`).join(" ");
        const dots = points.map((point, index) => `<circle cx="${xAt(index).toFixed(1)}" cy="${yAt(point.value).toFixed(1)}" r="4"><title>${escapeHtml(point.date)} · ${metricValueLabel(point.value, metric)}</title></circle>`).join("");
        const firstDate = new Date(`${points[0].date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
        const lastDate = new Date(`${points.at(-1).date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
        const firstX = xAt(0);
        const lastX = xAt(points.length - 1);
        const ariaMetric = metric === "weight" ? "heaviest working-set weight" : "highest working-set reps";
        graph = `<svg class="progress-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(name)} ${ariaMetric} over time">${points.length > 1 ? `<polyline points="${coordinates}"/>` : ""}<g class="chart-dots">${dots}</g><g class="chart-labels"><text x="${firstX}" y="${Math.max(10, yAt(points[0].value) - 9)}" text-anchor="${points.length === 1 ? "middle" : "start"}">${metricValueLabel(points[0].value, metric)}</text>${points.length > 1 ? `<text x="${lastX}" y="${Math.max(10, yAt(points.at(-1).value) - 9)}" text-anchor="end">${metricValueLabel(points.at(-1).value, metric)}</text>` : ""}<text x="${firstX}" y="${height - 3}" text-anchor="${points.length === 1 ? "middle" : "start"}">${firstDate}</text>${points.length > 1 ? `<text x="${lastX}" y="${height - 3}" text-anchor="end">${lastDate}</text>` : ""}</g></svg>`;
    }
    return `<section class="weight-history-section" id="progress-chart-section"><div class="progress-chart-heading"><h2>Progress</h2><div class="chart-metric-toggle" aria-label="Graph metric"><button class="${metric === "weight" ? "selected" : ""}" aria-pressed="${metric === "weight"}" onclick="setStatsMetric('weight')">Weight</button><button class="${metric === "reps" ? "selected" : ""}" aria-pressed="${metric === "reps"}" onclick="setStatsMetric('reps')">Reps</button></div></div><div class="chart-frame">${graph}</div><div class="chart-selector"><button onclick="changeStatsExercise(-1)" aria-label="Previous exercise">‹</button><strong aria-live="polite">${escapeHtml(name)}</strong><button onclick="changeStatsExercise(1)" aria-label="Next exercise">›</button></div>${renderVariationControl(exerciseId, state.variations?.[exerciseId] || "", "chart")}${renderSameWeightComparison(exerciseId)}</section>`;
}

window.setStatsMetric = function(metric) {
    state.statsMetric = metric === "reps" ? "reps" : "weight";
    saveState();
    const section = document.getElementById("progress-chart-section");
    if (section) section.outerHTML = renderProgressChart();
};

window.changeStatsExercise = function(direction) {
    const ids = statsExerciseIds();
    const currentIndex = Math.max(0, ids.indexOf(selectedStatsExerciseId()));
    state.statsExerciseId = ids[(currentIndex + direction + ids.length) % ids.length];
    saveState();
    const section = document.getElementById("progress-chart-section");
    if (section) section.outerHTML = renderProgressChart();
};

function workoutPageRow(id, workout) {
    const sets = workout.exercises.reduce((sum, exerciseId) => sum + prescribedSets(id, exerciseId), 0);
    return `<article class="home-workout-row"><button class="home-workout-copy" onclick="openWorkout('${id}')"><strong>${workout.name}</strong><span>${workout.focus} · ${workout.exercises.length} exercises · ${sets} sets</span></button><button class="play-button" onclick="startWorkout('${id}')" aria-label="Start ${workout.name}">${icon("play")}<span>Start</span></button></article>`;
}

function scheduleRow(item, index, selectedDay) {
    const description = item.type === "workout" ? `${WORKOUTS[item.workout].focus} · ${WORKOUTS[item.workout].exercises.length} exercises` : item.type === "climb" ? "Grip, forearms, biceps, lats + upper back" : "Recovery, food + sleep";
    return `<button class="schedule-row ${item.type} ${isTodayIndex(index) ? "today" : ""} ${selectedDay === index ? "selected" : ""}" onclick="openScheduleDay(${index})">
        <span class="schedule-day">${item.day}</span><span class="schedule-icon">${item.type === "workout" ? "↗" : item.type === "climb" ? "◇" : "○"}</span>
        <span class="schedule-copy"><strong>${item.title}</strong><small>${description}</small></span>${item.type === "workout" ? icon("chevron") : ""}
    </button>`;
}

function historyRow(item) {
    const date = new Date(`${item.date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const sets = item.exercises?.reduce((sum, exercise) => sum + exercise.sets.length, 0) || 0;
    const outcome = item.outcome === "finished-early" ? "Finished early" : item.outcome === "partial" ? "Partial" : item.outcome === "completed" ? "Completed" : "";
    return `<div class="history-row"><span><strong>${escapeHtml(item.name)}</strong><small>${date}${item.quick ? " · Quick" : ""}${outcome ? ` · ${outcome}` : ""}</small></span><span>${item.type === "climb" ? "Completed" : `${sets} sets · ${item.duration || 0} min elapsed`}</span></div>`;
}

window.openWorkout = function(workoutId, returnView = "plan") {
    activeWorkoutId = workoutId;
    workoutReturnView = returnView;
    activeView = "workout";
    renderWorkoutOverview();
};

function renderWorkoutOverview() {
    const workout = WORKOUTS[activeWorkoutId];
    const totalSets = workout.exercises.reduce((sum, id) => sum + prescribedSets(activeWorkoutId, id), 0);
    const backAction = workoutReturnView === "picker" ? "showWorkoutPicker()" : workoutReturnView === "home" ? "navigate('home')" : "navigate('plan')";
    const backLabel = workoutReturnView === "picker" ? "Choose a workout" : workoutReturnView === "home" ? "Today" : "Workouts";
    app.innerHTML = layout(`
        <section class="screen workout-overview">
            <button class="text-back" onclick="${backAction}">← ${backLabel}</button>
            <header class="workout-title"><p class="eyebrow">WEEK ${programWeek()}</p><h1>${workout.name}</h1><p>${workout.focus} · ${totalSets} working sets</p></header>
            <div class="coach-banner"><span>NOTE</span><p>${workout.note}</p></div>
            <ol class="exercise-list">
                ${workout.exercises.map((id, index) => overviewExercise(id, index)).join("")}
            </ol>
            <div class="sticky-action"><button class="button primary full" onclick="startWorkout('${activeWorkoutId}')">${icon("play")} Start workout</button>${ACTIVE_WORKOUT_IDS.includes(activeWorkoutId) ? `<button class="button text full" onclick="startWorkout('${activeWorkoutId}', true)">Quick workout · 4 exercises · 1 set each</button>` : ""}</div>
        </section>
    `, "workout");
}

function overviewExercise(id, index) {
    const selectedId = selectedExerciseId(id);
    const exercise = EXERCISES[selectedId];
    const name = exerciseName(id);
    const reps = exerciseReps(id);
    const previous = previousExerciseSafe(selectedId, name);
    const suggestion = suggestedWeight(selectedId, name);
    return `<li class="exercise-row">
        <span class="exercise-number">${String(index + 1).padStart(2, "0")}</span>
        <button class="exercise-copy" onclick="showExerciseInfo('${id}')"><strong>${name}</strong><small>${prescribedSets(activeWorkoutId, id)} × ${reps[0]}–${reps[1]} · ${formatTime(exerciseRestSeconds(selectedId))} rest</small><em>Suggested · ${suggestion.label}</em>${previous ? `<em class="previous-result">Last · ${setSummary(previous.sets)}</em>` : ""}</button>
        ${hasSubstitution(id) ? `<button class="sub-button" onclick="toggleSubstitution('${id}')">Swap</button>` : ""}
        ${EXERCISE_VARIATIONS[selectedId] ? `<div class="overview-variation">${renderVariationControl(selectedId, state.variations?.[selectedId] || "", "overview")}</div>` : ""}
    </li>`;
}

window.toggleSubstitution = function(id) {
    state.substitutions[id] = !state.substitutions[id];
    saveState();
    if (session) renderActiveExercise(); else renderWorkoutOverview();
};

function renderExerciseDemo(id) {
    const demo = EXERCISE_DEMOS[id];
    if (!demo) return "";
    const variation = currentVariation(id);
    const notes = [demo.note];
    if (id === "homePush" && variation === "elevated") notes.push("Shows floor push-ups. Use your elevated setup for the selected variation.");
    if (id === "homeRdl" && variation === "kickstand") notes.push("Shows a standard stance, not the selected kickstand variation.");
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    return `<figure class="exercise-demo"><div class="demo-image">${reducedMotion ? "" : exerciseDemoImage(id)}</div><figcaption>${escapeHtml(demo.label)} · PureGym</figcaption><button class="demo-toggle" onclick="toggleExerciseDemo('${id}')">${reducedMotion ? "Show demo" : "Hide demo"}</button>${notes.filter(Boolean).map(note => `<p class="demo-note">${escapeHtml(note)}</p>`).join("")}</figure>`;
}

function exerciseDemoImage(id) {
    const demo = EXERCISE_DEMOS[id];
    return `<img src="video_examples/gifs/${demo.file}" alt="${escapeHtml(demo.label)} demonstration" width="480" height="270" decoding="async" onerror="this.parentElement.innerHTML='Demo could not load. Follow the instructions below.'">`;
}

window.toggleExerciseDemo = function(id) {
    const figure = document.querySelector('.exercise-demo');
    if (!figure) return;
    const container = figure.querySelector('.demo-image');
    const visible = Boolean(container.querySelector('img'));
    container.innerHTML = visible ? "" : exerciseDemoImage(id);
    figure.querySelector('.demo-toggle').textContent = visible ? "Show demo" : "Hide demo";
};

window.showExerciseInfo = function(id) {
    const selectedId = selectedExerciseId(id);
    const exercise = EXERCISES[selectedId];
    const instructions = exercise.instructions?.length ? `<ul class="form-steps">${exercise.instructions.map(step => `<li>${escapeHtml(step)}</li>`).join("")}</ul>` : "";
    showModal(`<p class="eyebrow">${escapeHtml(exercise.muscles)}</p><h2>${escapeHtml(exerciseName(id))}</h2>${renderExerciseDemo(selectedId)}<p>${escapeHtml(exercise.cue)}</p>${instructions}<div class="coach-note"><span>Effort</span>${programWeek() <= 2 ? "Stop with about 2 clean reps left." : "Stop with 1–2 clean reps left."}</div>`);
};

window.startWorkout = function(workoutId, quick = false) {
    restTimerCleanup?.();
    session = null;
    session = {
        id: crypto.randomUUID?.() || String(Date.now()),
        workoutId,
        quick,
        startedAt: Date.now(),
        routineVersion: "home-volume-v2",
        exerciseIndex: 0,
        setIndex: 0,
        drafts: {},
        exercises: (quick ? WORKOUTS[workoutId].exercises.slice(0, 4) : WORKOUTS[workoutId].exercises).map(id => ({ exerciseId: selectedExerciseId(id), programExerciseId: id, name: exerciseName(id), variation: state.variations?.[selectedExerciseId(id)] || "", targetSets: quick ? 1 : prescribedSets(workoutId, id), targetReps: [...exerciseReps(id)], restSeconds: exerciseRestSeconds(selectedExerciseId(id)), weightConvention: id.startsWith("home") ? ["homePush", "homeCrunch"].includes(id) ? "added" : "per-hand" : "legacy", status: "pending", deferredCount: 0, sets: [], warmups: [] })),
        restTimer: null
    };
    saveSession();
    renderActiveExercise();
};

function currentSessionExercise() {
    return session.exercises[session.exerciseIndex];
}

function currentDraftKey() {
    const log = currentSessionExercise();
    return `${log.programExerciseId || log.exerciseId}:${session.setIndex}`;
}

function currentSetDraft() {
    const key = currentDraftKey();
    if (!session.drafts[key]) {
        const log = currentSessionExercise();
        const id = log.exerciseId;
        const programId = log.programExerciseId || id;
        const [minimum, maximum] = log.targetReps || exerciseReps(programId);
        const previousSet = previousExerciseSafe(id, log.name)?.sets?.[session.setIndex];
        const lastSet = log.sets.at(-1);
        const suggestion = suggestedWeight(id, log.name);
        const weight = lastSet ? Number(lastSet.weight) : suggestion.value;
        const priorWeight = Number(previousSet?.weight || 0);
        const reps = previousSet && weight === priorWeight
            ? Math.min(maximum, Math.max(minimum, Number(previousSet.reps) + 1))
            : minimum;
        session.drafts[key] = { weight, reps, rir: "", rirSource: "unreported" };
        saveSession();
    }
    return session.drafts[key];
}

function renderActiveExercise() {
    const workout = WORKOUTS[session.workoutId];
    const log = currentSessionExercise();
    const id = log.exerciseId;
    const programId = log.programExerciseId || id;
    const exercise = EXERCISES[id];
    const reps = log.targetReps || exerciseReps(programId);
    const setCount = Number(log.targetSets) || prescribedSets(session.workoutId, programId);
    const previous = previousExerciseSafe(id, log.name);
    const previousSet = previous?.sets?.[session.setIndex];
    const suggestion = suggestedWeight(id, log.name);
    const draft = currentSetDraft();
    const completed = session.exercises.reduce((sum, item) => sum + item.sets.length, 0);
    const total = session.exercises.reduce((sum, item) => sum + (Number(item.targetSets) || prescribedSets(session.workoutId, item.programExerciseId || item.exerciseId)), 0);
    const progressPercent = total ? Math.min(100, completed / total * 100) : 0;
    const step = weightStep(id);
    const addedWeight = Boolean(exercise.bodyweight);
    app.innerHTML = layout(`
        <section class="screen active-session">
            <header class="session-header">
                <button class="icon-button" onclick="confirmExitWorkout()" aria-label="Exit workout">×</button>
                <span>${workout.name}</span><strong>${completed}/${total} sets</strong>
            </header>
            <div class="session-progress" role="progressbar" aria-label="Workout progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(progressPercent)}"><i style="width:${progressPercent}%"></i></div>
            <div class="exercise-position-row"><div class="exercise-position">EXERCISE ${session.exerciseIndex + 1} OF ${session.exercises.length}</div>${session.exerciseIndex < session.exercises.length - 1 ? `<button class="defer-exercise" onclick="moveExerciseToEnd()">Move to end</button>` : ""}</div>
            <div class="active-title-row"><div><h1>${escapeHtml(log.name)}</h1><p>${exercise.muscles}</p></div><div class="active-title-actions"><button class="sub-button" onclick="showExerciseInfo('${programId}')">Form</button>${hasSubstitution(programId) ? `<button class="sub-button" onclick="swapDuringSession('${programId}')">Swap</button>` : ""}</div></div>
            <div class="prescription-row"><span><strong>${setCount}</strong> sets</span><span><strong>${reps[0]}–${reps[1]}</strong> reps</span><span>${icon("clock")}<strong>${formatTime(exerciseRestSeconds(id))}</strong> rest</span></div>
            ${renderVariationControl(id, log.variation || "", "session")}
            <div class="set-tabs">${Array.from({ length: setCount }, (_, i) => `<span class="${i < log.sets.length ? "done" : i === session.setIndex ? "current" : ""}">${i < log.sets.length ? icon("check") : i + 1}</span>`).join("")}</div>
            <section class="set-card">
                <div class="set-card-head"><div><span>CURRENT SET</span><strong>Set ${Math.min(session.setIndex + 1, setCount)} of ${setCount}</strong></div><div><span>LAST TIME</span><strong>${previousSet ? `${previousSet.weight || 0} lb × ${previousSet.reps}` : "—"}</strong></div></div>
                <div class="suggested-weight">
                    <div><span>SUGGESTED WEIGHT</span><strong>${suggestion.label}</strong></div>
                    <p>${escapeHtml(suggestion.reason)}</p>
                </div>
                <div class="tap-controls">
                    <div class="tap-control">
                        <span>${id.startsWith("home") && !["homePush", "homeCrunch"].includes(id) ? "WEIGHT PER HAND" : addedWeight ? "ADDED WEIGHT" : "WEIGHT"}</span>
                        <div class="stepper"><button class="stepper-button" onclick="adjustDraftValue('weight', -1)" aria-label="Decrease weight">−</button><div class="stepper-value" aria-live="polite"><strong id="weight-display">${formatWeight(draft.weight)}</strong><small>lb</small></div><button class="stepper-button" onclick="adjustDraftValue('weight', 1)" aria-label="Increase weight">+</button></div>
                        <small>${id.startsWith("home") ? `<button class="equipment-link" onclick="showEquipment()">Owned weights · Equipment</button>` : `${formatWeight(step)} lb steps`}</small>
                    </div>
                    <div class="tap-control">
                        <span>${["homeSplit", "homeRow"].includes(id) ? "REPS PER SIDE" : "REPS"}</span>
                        <div class="stepper"><button class="stepper-button" onclick="adjustDraftValue('reps', -1)" aria-label="Decrease reps">−</button><div class="stepper-value" aria-live="polite"><strong id="reps-display">${draft.reps}</strong><small>reps</small></div><button class="stepper-button" onclick="adjustDraftValue('reps', 1)" aria-label="Increase reps">+</button></div>
                        <small>Target ${reps[0]}–${reps[1]}</small>
                    </div>
                </div>
                <div class="rir-picker"><div><span>REPS IN RESERVE</span><small>Optional · needed to suggest increases</small></div><div class="rir-buttons">${[["", "Skip"], ["3", "3+"], ["2", "2"], ["1", "1"], ["0", "0"]].map(([value, label]) => `<button class="${draft.rirSource === "reported" && draft.rir === value ? "selected" : ""}" data-rir="${value}" onclick="selectDraftRir('${value}')">${label}</button>`).join("")}</div></div>
                <button class="button primary full complete-set-button" onclick="completeSet()">Complete set ${icon("check")}</button>
                <button class="button text full warmup-button" onclick="logWarmup()">Log warm-up</button>
            </section>
            <div class="session-bottom"><button onclick="skipExercise()">Skip exercise</button><button onclick="finishWorkoutEarly()">Finish workout</button></div>
        </section>
    `, "workout");
}

window.swapDuringSession = function(id) {
    if (currentSessionExercise().sets.length) return toast("Finish this exercise before swapping");
    delete session.drafts[currentDraftKey()];
    state.substitutions[id] = !state.substitutions[id];
    currentSessionExercise().exerciseId = selectedExerciseId(id);
    currentSessionExercise().programExerciseId = id;
    currentSessionExercise().name = exerciseName(id);
    saveState();
    saveSession();
    renderActiveExercise();
};

window.adjustDraftValue = function(field, direction) {
    const draft = currentSetDraft();
    if (field === "weight") {
        const id = currentSessionExercise().exerciseId;
        const log = currentSessionExercise();
        const next = id.startsWith("home") ? direction > 0 ? availableLoad(id, draft.weight, "up") : availableLoad(id, draft.weight - 0.01) : Math.max(0, Math.round((draft.weight + weightStep(id) * direction) * 10) / 10);
        if (id === "homeSplit" && log.variation === "bodyweight" && next > 0) {
            if (log.sets.length) return toast("Choose Weighted before logging sets next time");
            log.variation = "weighted";
            state.variations[id] = "weighted";
            saveState();
        }
        draft.weight = next;
        const display = document.getElementById("weight-display");
        if (display) display.textContent = formatWeight(draft.weight);
        if (id === "homeSplit") renderActiveExercise();
    } else {
        draft.reps = Math.max(0, Math.min(99, draft.reps + direction));
        const display = document.getElementById("reps-display");
        if (display) display.textContent = draft.reps;
    }
    saveSession();
};

window.selectDraftRir = function(value) {
    currentSetDraft().rir = value;
    currentSetDraft().rirSource = value === "" ? "unreported" : "reported";
    saveSession();
    document.querySelectorAll(".rir-buttons button").forEach(button => button.classList.toggle("selected", button.dataset.rir === value));
};

window.logWarmup = function() {
    currentSessionExercise().warmups.push({ ...currentSetDraft() });
    saveSession();
    toast(`Warm-up ${currentSessionExercise().warmups.length} logged`);
};

window.completeSet = function() {
    const values = { ...currentSetDraft(), completedAt: Date.now() };
    const log = currentSessionExercise();
    const exercise = EXERCISES[log.exerciseId];
    if (log.exerciseId.startsWith("home") && !exercise.bodyweight && values.weight <= 0) return toast("Select a manageable weight in Equipment first");
    if (log.exerciseId.startsWith("home") && values.weight > 0 && !state.availableWeights.includes(values.weight)) return toast("Add this weight in Equipment or select an owned weight");
    if (log.exerciseId === "homeSplit" && log.variation === "weighted" && values.weight <= 0) return toast("Choose Bodyweight or select an added weight");
    log.sets.push(values);
    session.setIndex++;
    saveSession();
    const exerciseDone = session.setIndex >= (Number(log.targetSets) || prescribedSets(session.workoutId, log.programExerciseId || log.exerciseId));
    log.status = exerciseDone ? "completed" : "in-progress";
    saveSession();
    const workoutDone = exerciseDone && session.exerciseIndex === session.exercises.length - 1;
    if (workoutDone) return finishWorkout();
    if (exerciseDone) {
        const completedName = log.name;
        const completedId = log.exerciseId;
        advanceExercise();
        const nextName = currentSessionExercise().name;
        const nextId = currentSessionExercise().exerciseId;
        renderActiveExercise();
        showRestTimer({
            seconds: Math.max(exerciseRestSeconds(completedId), exerciseRestSeconds(nextId)),
            timerType: "exercise",
            completedName,
            nextName
        });
    } else {
        renderActiveExercise();
        showRestTimer({
            seconds: exerciseRestSeconds(log.exerciseId),
            timerType: "set",
            nextSet: session.setIndex + 1,
            exerciseName: log.name
        });
    }
};

function advanceExercise() {
    session.exerciseIndex++;
    session.setIndex = currentSessionExercise()?.sets.length || 0;
    saveSession();
}

window.moveExerciseToEnd = function() {
    if (!session || session.exerciseIndex >= session.exercises.length - 1) return toast("Already at the end");
    const exercise = currentSessionExercise();
    showModal(`<h2>Move ${escapeHtml(exercise.name)} to the end?</h2><p>Remaining sets will move to the end of this workout. Completed sets will be kept.</p><div class="modal-actions"><button class="button soft" onclick="closeModal()">Keep training</button><button class="button danger" onclick="confirmMoveExerciseToEnd()">Move to end</button></div>`);
};

window.confirmMoveExerciseToEnd = function() {
    closeModal();
    if (!session || session.exerciseIndex >= session.exercises.length - 1) return toast("Already at the end");
    const activeTimer = session.restTimer ? { ...session.restTimer } : null;
    restTimerCleanup?.();
    const [movedExercise] = session.exercises.splice(session.exerciseIndex, 1);
    movedExercise.deferredCount = (movedExercise.deferredCount || 0) + 1;
    session.exercises.push(movedExercise);
    session.setIndex = currentSessionExercise().sets.length;
    if (activeTimer?.timerType === "exercise") {
        activeTimer.nextName = currentSessionExercise().name;
        session.restTimer = activeTimer;
    } else {
        session.restTimer = null;
    }
    saveSession();
    renderActiveExercise();
    if (session.restTimer) showRestTimer(session.restTimer);
    toast(`${movedExercise.name} moved to the end`);
};

window.skipExercise = function() {
    const exercise = currentSessionExercise();
    const isLast = session.exerciseIndex >= session.exercises.length - 1;
    const savedSets = exercise.sets.length
        ? `${exercise.sets.length} completed ${exercise.sets.length === 1 ? "set" : "sets"} will still be saved.`
        : "No sets will be logged for this exercise.";
    showModal(`<h2>Skip ${escapeHtml(exercise.name)}?</h2><p>${savedSets}</p><div class="modal-actions"><button class="button soft" onclick="closeModal()">Keep training</button><button class="button danger" onclick="confirmSkipExercise()">${isLast ? "Skip and finish" : "Skip exercise"}</button></div>`);
};

window.confirmSkipExercise = function() {
    const isLast = session.exerciseIndex >= session.exercises.length - 1;
    currentSessionExercise().status = "skipped";
    closeModal();
    if (isLast) return finishWorkout();
    restTimerCleanup?.();
    session.restTimer = null;
    advanceExercise();
    renderActiveExercise();
    toast("Exercise skipped");
};

window.finishWorkoutEarly = function() {
    const completed = session.exercises.reduce((sum, item) => sum + item.sets.length, 0);
    if (!completed) return showModal(`<h2>Leave this workout?</h2><p>No completed sets will be saved.</p><div class="modal-actions"><button class="button soft" onclick="closeModal()">Keep training</button><button class="button danger" onclick="discardWorkout()">Leave workout</button></div>`);
    const total = session.exercises.reduce((sum, item) => sum + Number(item.targetSets || 0), 0);
    showModal(`<h2>Finish workout?</h2><p>${completed} of ${total} sets are complete. Completed sets will be saved.</p><div class="modal-actions"><button class="button soft" onclick="closeModal()">Keep training</button><button class="button danger" onclick="confirmFinishWorkoutEarly()">Finish workout</button></div>`);
};

window.confirmFinishWorkoutEarly = function() {
    closeModal();
    finishWorkout("finished-early");
};

window.confirmExitWorkout = function() {
    showModal(`<h2>Leave this workout?</h2><p>Sets from an unfinished session are not saved.</p><div class="modal-actions"><button class="button soft" onclick="closeModal()">Keep training</button><button class="button danger" onclick="discardWorkout()">Leave</button></div>`);
};

window.discardWorkout = function() {
    restTimerCleanup?.();
    session = null;
    saveSession();
    closeModal();
    renderHome();
};

function finishWorkout(outcome) {
    restTimerCleanup?.();
    const workout = WORKOUTS[session.workoutId];
    const completedExercises = session.exercises.filter(item => item.sets.length);
    const duration = Math.max(1, Math.round((Date.now() - session.startedAt) / 60000));
    const allComplete = session.exercises.every(item => item.sets.length >= item.targetSets);
    const record = { id: session.id, date: dateKey(), type: "workout", name: workout.name, workoutId: session.workoutId, duration, startedAt: session.startedAt, finishedAt: Date.now(), quick: session.quick === true, routineVersion: session.routineVersion || "legacy", outcome: outcome || (allComplete ? "completed" : "partial"), exercises: session.exercises.map(item => ({ ...item, status: item.status === "skipped" ? "skipped" : item.sets.length >= item.targetSets ? "completed" : "unfinished" })) };
    const personalBests = completedExercises.filter(isPersonalBest).map(item => item.name);
    const increase = completedExercises.filter(item => shouldIncrease(item)).map(item => item.name);
    const repeat = completedExercises.filter(item => !increase.includes(item.name)).map(item => item.name);
    state.workouts.push(record);
    saveState();
    const allSets = completedExercises.flatMap(item => item.sets);
    const totalReps = allSets.reduce((sum, set) => sum + Number(set.reps), 0);
    const volume = allSets.reduce((sum, set) => sum + Number(set.reps) * Number(set.weight), 0);
    session = null;
    saveSession();
    playCompleteSound();
    app.innerHTML = `<main class="app-shell">${window.renderStorageSummary?.() || ""}<section class="screen finish-screen"><div class="success-mark">${icon("check")}</div><h1>${record.outcome === "completed" ? "Workout complete" : "Workout saved"}</h1><p>${workout.name}${record.quick ? " · Quick" : ""}</p>
        <div class="summary-grid"><div><strong>${completedExercises.length}</strong><span>exercises</span></div><div><strong>${allSets.length}</strong><span>working sets</span></div><div><strong>${totalReps}</strong><span>total reps</span></div><div><strong>${duration}</strong><span>elapsed min</span></div></div>
        ${volume ? `<p class="volume-note">${Math.round(volume).toLocaleString()} lb total volume</p>` : ""}
        <div class="summary-callout"><span>NEXT TIME</span>${personalBests.length ? `<p><strong>Personal best:</strong> ${personalBests.join(", ")}.</p>` : ""}${increase.length ? `<p><strong>Small increase:</strong> ${increase.join(", ")}.</p>` : ""}${repeat.length ? `<p><strong>Repeat and add reps:</strong> ${repeat.join(", ")}.</p>` : ""}</div>
        <button class="button soft full summary-backup" onclick="backupData()">Back up data</button>
        <button class="button primary full" onclick="navigate('home')">Back to today</button></section></main>`;
}

function isPersonalBest(item) {
    const currentScore = Math.max(...item.sets.map(set => Number(set.weight || 0) > 0 ? Number(set.weight) * Number(set.reps) : Number(set.reps)));
    const priorScores = state.workouts.flatMap(workout => workout.exercises || [])
        .filter(exercise => exercise.exerciseId === item.exerciseId && exercise.name === item.name && (exercise.variation || "") === (item.variation || ""))
        .flatMap(exercise => exercise.sets || [])
        .map(set => Number(set.weight || 0) > 0 ? Number(set.weight) * Number(set.reps) : Number(set.reps));
    return priorScores.length > 0 && currentScore > Math.max(...priorScores);
}

function shouldIncrease(item) {
    if (!item.exerciseId.startsWith("home") && programWeek() < 3) return false;
    const exercise = EXERCISES[item.exerciseId];
    const top = item.targetReps?.[1] || exercise.reps[1];
    const targetSets = Number(item.targetSets) || prescribedSets(session?.workoutId || activeWorkoutId || "upperPush", item.programExerciseId || item.exerciseId);
    const weight = Number(item.sets[0]?.weight || 0);
    if (exercise.bodyweight && weight === 0) return false;
    if (!item.sets.every(set => Number(set.weight) === weight)) return false;
    if (item.exerciseId.startsWith("home") && availableLoad(item.exerciseId, weight, "up") <= weight) return false;
    return item.sets.length === targetSets && item.sets.every(set => Number(set.reps) >= top && confirmedEffort(set));
}

function exerciseRestSeconds(exerciseId) {
    return EXERCISES[exerciseId].restSeconds || (EXERCISES[exerciseId].rest === "long" ? 150 : 90);
}

function showRestTimer({ seconds = 0, endAt, timerType, nextSet, exerciseName, completedName, nextName, minimized = false }) {
    restTimerCleanup?.();
    const deadline = Number.isFinite(Number(endAt)) ? Number(endAt) : Date.now() + seconds * 1000;
    let remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    let finished = false;
    const isExerciseTransition = timerType === "exercise";
    const label = isExerciseTransition ? "EXERCISE DONE" : "REST";
    const title = isExerciseTransition ? completedName : `Set ${nextSet} next`;
    const description = isExerciseTransition
        ? `Next: ${nextName}`
        : `${exerciseName} · set ${nextSet}`;
    const continueLabel = isExerciseTransition ? "Next exercise" : `Start set ${nextSet}`;
    const bubbleLabel = isExerciseTransition ? "NEXT EXERCISE" : `SET ${nextSet}`;
    const bubbleDetail = isExerciseTransition ? nextName : exerciseName;
    const overlay = document.createElement("div");
    overlay.className = `rest-overlay ${isExerciseTransition ? "exercise-rest" : "set-rest"}`;
    if (minimized) overlay.classList.add("minimized");
    overlay.innerHTML = `<div class="rest-sheet"><button class="rest-minimize" onclick="minimizeRestTimer()" aria-label="Minimize timer">—</button><div class="timer-kind"><span>${label}</span><small>${isExerciseTransition ? "Between exercises" : "Between sets"}</small></div><h2 id="rest-title">${escapeHtml(title)}</h2><div class="rest-clock" id="rest-clock">${formatTime(remaining)}</div><p>${escapeHtml(description)}</p><button class="button primary full rest-continue" id="rest-continue" onclick="closeRestTimer()">${escapeHtml(continueLabel)}</button></div><button class="rest-bubble" onclick="restoreRestTimer()" aria-label="Open rest timer"><span id="rest-bubble-label">${escapeHtml(bubbleLabel)}</span><strong id="rest-bubble-clock">${formatTime(remaining)}</strong><small>${escapeHtml(bubbleDetail)}</small></button>`;
    overlay.addEventListener("click", event => {
        if (event.target === overlay && !overlay.classList.contains("minimized")) window.minimizeRestTimer();
    });
    document.body.appendChild(overlay);
    if (session) {
        session.restTimer = { endAt: deadline, timerType, nextSet, exerciseName, completedName, nextName, minimized: Boolean(minimized) };
        saveSession();
    }
    function finishRest(announce) {
        if (finished) return;
        finished = true;
        clearInterval(restTimer);
        overlay.classList.add("timer-finished");
        const restTitle = document.getElementById("rest-title");
        if (restTitle) restTitle.textContent = "Rest complete";
        const bubbleStatus = document.getElementById("rest-bubble-label");
        if (bubbleStatus) bubbleStatus.textContent = "READY";
        if (announce) {
            playTimerSound();
            navigator.vibrate?.([150, 100, 150]);
        }
    }
    function updateRestDisplay(announce = true) {
        remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        const display = document.getElementById("rest-clock");
        if (display) display.textContent = formatTime(remaining);
        const bubbleClock = document.getElementById("rest-bubble-clock");
        if (bubbleClock) bubbleClock.textContent = formatTime(remaining);
        const bubble = overlay.querySelector(".rest-bubble");
        if (bubble) bubble.setAttribute("aria-label", `Open rest timer, ${formatTime(remaining)} remaining`);
        if (remaining === 0) finishRest(announce);
    }
    const syncOnReturn = () => {
        if (!document.hidden) updateRestDisplay();
    };
    const cleanup = () => {
        clearInterval(restTimer);
        document.removeEventListener("visibilitychange", syncOnReturn);
        overlay.remove();
        if (restTimerCleanup === cleanup) restTimerCleanup = null;
    };
    restTimerCleanup = cleanup;
    window.minimizeRestTimer = () => {
        overlay.classList.add("minimized");
        if (session?.restTimer) {
            session.restTimer.minimized = true;
            saveSession();
        }
    };
    window.restoreRestTimer = () => {
        overlay.classList.remove("minimized");
        if (session?.restTimer) {
            session.restTimer.minimized = false;
            saveSession();
        }
    };
    window.closeRestTimer = () => {
        if (session) {
            session.restTimer = null;
            saveSession();
        }
        cleanup();
    };
    function startCountdown() {
        clearInterval(restTimer);
        updateRestDisplay(false);
        if (remaining > 0) restTimer = setInterval(updateRestDisplay, 1000);
    }
    document.addEventListener("visibilitychange", syncOnReturn);
    startCountdown();
}

function formatTime(seconds) {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function beep(frequencies) {
    try {
        audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
        frequencies.forEach((frequency, index) => {
            const oscillator = audioContext.createOscillator();
            const gain = audioContext.createGain();
            oscillator.connect(gain).connect(audioContext.destination);
            oscillator.frequency.value = frequency;
            gain.gain.setValueAtTime(0.08, audioContext.currentTime + index * 0.12);
            gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + index * 0.12 + 0.3);
            oscillator.start(audioContext.currentTime + index * 0.12);
            oscillator.stop(audioContext.currentTime + index * 0.12 + 0.3);
        });
    } catch (error) { /* Sound is an enhancement only. */ }
}

function playTimerSound() { beep([523, 659, 784]); }
function playCompleteSound() { beep([392, 523, 659, 784]); }

function renderNutrition() {
    activeView = "nutrition";
    const latestWeight = state.weighIns.filter(entry => validDate(entry.date) && entry.date <= dateKey() && Number(entry.weight) > 0).slice().sort((a, b) => b.date.localeCompare(a.date))[0];
    const proteinTarget = latestWeight ? `${Math.round(Number(latestWeight.weight) / 2.20462 * 1.6)}g` : "0.73g/lb";
    const activity = "Muscle gain";
    const timing = "On training days, have the snack before or after your workout. Keep eating consistently on rest days.";
    app.innerHTML = layout(`
        <section class="screen food-screen">
            <header class="page-header"><div><h1>Meals</h1><p>${activity}</p></div></header>

            <section class="goal-panel">
                <p class="eyebrow">GOALS</p>
                <div class="goal-grid">
                    <div><strong>${proteinTarget}</strong><span>protein / day</span></div>
                    <div><strong>+300</strong><span>calories, roughly</span></div>
                    <div><strong>0.25–0.5</strong><span>lb gained / week</span></div>
                </div>
            </section>

            <div class="today-food-note"><span>TIMING</span><p>${timing}</p></div>

            <div class="section-heading meal-heading"><h2>Meals</h2><span>Adjust portions to your target</span></div>
            <p class="medical-note">${latestWeight ? `Protein target uses your ${formatWeight(latestWeight.weight)} lb weigh-in from ${latestWeight.date}.` : "Aim for about 1.6 g protein per kg of body weight daily (0.73 g per lb)."} These meal examples provide about 80–100 g; adjust protein portions to meet your target.</p>
            <div class="meal-plan">
                ${mealCard("01", "Breakfast", "≈ 25g protein", ["2 eggs", "¾–1 cup Greek yogurt", "1 bagel or 2 slices toast", "1 piece of fruit"])}
                ${mealCard("02", "Lunch", "≈ 22–30g protein", ["3–4 oz chicken, turkey, or beef — about 1 small palm", "1½ cups rice or pasta, or 1 large potato", "1 cup vegetables", "1 oz cheese or 1 tbsp olive oil for extra energy"])}
                ${mealCard("03", "Snack", "≈ 10–15g protein", ["12–16 oz milk", "or ¾ cup Greek yogurt with ½ cup granola", "Add a banana before training if hungry"])}
                ${mealCard("04", "Dinner", "≈ 22–30g protein", ["3–4 oz chicken, turkey, or beef — about 1 small palm", "1½ cups rice, pasta, or potatoes", "1 cup vegetables", "1 roll or 2 slices bread if still hungry"])}
            </div>

            <section class="dining-swaps">
                <h2>Food swaps</h2>
                <div><span>Protein</span><p>3 eggs + ¾ cup Greek yogurt, a 3–4 oz burger patty, sliced turkey, cottage cheese, or beans with cheese.</p></div>
                <div><span>Carbs</span><p>1½ cups cereal with milk, 1 bagel, 2 cups potatoes, 1½ cups rice or pasta, or 2–3 slices bread.</p></div>
                <div><span>Extra calories</span><p>Choose one: 12 oz milk, 1 bagel with 1 oz cheese, 1 cup rice, or 1 tbsp olive oil plus a dinner roll.</p></div>
            </section>

            <div class="adjustment-note"><strong>If your nutrition app shows no gain after about 2 weeks</strong><p>Add one extra item each day—such as 1 cup whole milk or ¾ cup cooked rice—providing roughly another 150–200 calories.</p></div>
            <p class="medical-note">Keep drinking regularly, especially around workouts. If you are losing weight unintentionally or cannot gain despite consistently trying, consider talking with a doctor or registered dietitian.</p>
        </section>
    `, "nutrition");
}

function mealCard(number, title, protein, items) {
    return `<article class="meal-card"><div class="meal-title"><span>${number}</span><div><h3>${title}</h3><small>${protein}</small></div></div><ul>${items.map(item => `<li>${item}</li>`).join("")}</ul></article>`;
}

function formatBackupDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "recently";
    return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

window.backupData = async function() {
    const exportedAt = new Date().toISOString();
    const snapshot = { ...state, lastBackupAt: exportedAt };
    const payload = JSON.stringify({ app: "Rep Count", version: 1, exportedAt, data: snapshot }, null, 2);
    const filename = `rep-count-backup-${dateKey()}.json`;
    const blob = new Blob([payload], { type: "application/json" });

    try {
        if (typeof File !== "undefined" && navigator.share) {
            const file = new File([blob], filename, { type: "application/json" });
            if (!navigator.canShare || navigator.canShare({ files: [file] })) {
                await navigator.share({ title: "Rep Count backup", files: [file] });
                markBackupComplete(exportedAt);
                return;
            }
        }
        downloadBackup(blob, filename);
        markBackupComplete(exportedAt);
    } catch (error) {
        if (error?.name === "AbortError") return;
        downloadBackup(blob, filename);
        markBackupComplete(exportedAt);
    }
};

function downloadBackup(blob, filename) {
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function markBackupComplete(exportedAt) {
    state.lastBackupAt = exportedAt;
    saveState();
    const status = document.querySelector(".backup-section p");
    if (status) status.textContent = `Last export: ${formatBackupDate(exportedAt)}`;
    toast("Backup exported");
}

window.chooseRestoreFile = function() {
    document.getElementById("restore-file")?.click();
};

window.restoreData = async function(event) {
    const input = event.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return toast("Backup file is too large");
    try {
        const parsed = JSON.parse(await file.text());
        const rawState = parsed?.app === "Rep Count" ? parsed.data : parsed;
        pendingRestoreState = normalizeBackupState(rawState);
        showModal(`<h2>Restore backup?</h2><p>This replaces the data stored on this device.</p><div class="restore-summary"><strong>${pendingRestoreState.workouts.length}</strong><span>saved activities</span></div><div class="modal-actions"><button class="button soft" onclick="cancelRestore()">Cancel</button><button class="button primary" onclick="confirmRestore()">Restore</button></div>`);
    } catch (error) {
        pendingRestoreState = null;
        toast("Invalid backup file");
    }
};

window.cancelRestore = function() {
    pendingRestoreState = null;
    closeModal();
};

window.confirmRestore = async function() {
    if (!pendingRestoreState) return;
    if (window.RepStorage) {
        if (window.RepStorage.data && !await window.RepStorage.createSnapshot('Before importing a backup')) return toast('Recovery copy failed. Your current data has not been replaced.');
        if (!await window.RepStorage.replace(pendingRestoreState)) return toast('Restore could not be saved. Your current data has not been replaced.');
    }
    restTimerCleanup?.();
    state = pendingRestoreState;
    pendingRestoreState = null;
    session = null;
    saveState();
    saveSession();
    closeModal();
    renderPlan();
    toast("Backup restored");
};

function normalizeBackupState(raw, retainAll = false) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.workouts)) throw new Error("Invalid backup");
    const clean = defaultState();
    clean.programStart = validDate(raw.programStart) ? raw.programStart : dateKey();
    clean.homeVolumeStart = validDate(raw.homeVolumeStart) ? raw.homeVolumeStart : dateKey();
    clean.climbingDay = normalizeClimbingDay(raw.climbingDay);
    clean.lastBackupAt = typeof raw.lastBackupAt === "string" && !Number.isNaN(Date.parse(raw.lastBackupAt)) ? raw.lastBackupAt : null;
    clean.substitutions = {};
    Object.keys(EXERCISES).forEach(id => {
        if (raw.substitutions?.[id] === true) clean.substitutions[id] = true;
    });
    clean.workouts = raw.workouts.slice(retainAll ? 0 : -1000).map(sanitizeWorkout).filter(Boolean);
    clean.weighIns = Array.isArray(raw.weighIns) ? raw.weighIns.slice(retainAll ? 0 : -1000).map(entry => ({ date: validDate(entry?.date) ? entry.date : dateKey(), weight: safeNumber(entry?.weight, 0, 1500) })).filter(entry => entry.weight > 0) : [];
    clean.nutrition = raw.nutrition && typeof raw.nutrition === "object" ? Object.fromEntries(Object.entries(raw.nutrition).filter(([day]) => validDate(day)).slice(retainAll ? 0 : -1000)) : {};
    clean.measurements = Array.isArray(raw.measurements) ? raw.measurements.slice(retainAll ? 0 : -500) : [];
    clean.statsExerciseId = EXERCISES[raw.statsExerciseId] ? raw.statsExerciseId : null;
    clean.statsMetric = raw.statsMetric === "reps" ? "reps" : "weight";
    clean.variations = sanitizeVariations(raw.variations);
    clean.availableWeights = sanitizeAvailableWeights(raw.availableWeights);
    return clean;
}

function sanitizeWorkout(record, index) {
    if (!record || typeof record !== "object") return null;
    const isClimb = record.type === "climb";
    const workoutId = Object.hasOwn(WORKOUTS, record.workoutId) ? record.workoutId : null;
    if (!isClimb && !workoutId) return null;
    const exercises = isClimb || !Array.isArray(record.exercises) ? [] : record.exercises.map(log => sanitizeExerciseLog(log, workoutId)).filter(Boolean);
    return {
        id: typeof record.id === "string" ? record.id.slice(0, 100) : `restored-${index}-${Date.now()}`,
        date: validDate(record.date) ? record.date : dateKey(),
        type: isClimb ? "climb" : "workout",
        name: isClimb ? "Rock climbing" : typeof record.name === "string" && record.name.trim() ? record.name.trim().slice(0, 100) : WORKOUTS[workoutId].name,
        workoutId: isClimb ? undefined : workoutId,
        duration: Math.round(safeNumber(record.duration, 0, 1440)),
        startedAt: Number.isFinite(record.startedAt) ? record.startedAt : null,
        finishedAt: Number.isFinite(record.finishedAt) ? record.finishedAt : null,
        quick: record.quick === true,
        outcome: ["completed", "partial", "finished-early"].includes(record.outcome) ? record.outcome : "legacy",
        routineVersion: typeof record.routineVersion === "string" ? record.routineVersion.slice(0, 50) : "legacy",
        exercises
    };
}

function sanitizeExerciseLog(log, workoutId) {
    const exercise = EXERCISES[log?.exerciseId];
    if (!exercise) return null;
    const allowedNames = [exercise.name, exercise.alternate].filter(Boolean);
    const programExerciseId = EXERCISES[log.programExerciseId] ? log.programExerciseId : log.exerciseId;
    const fallbackSets = WORKOUTS[workoutId]?.setOverrides?.[programExerciseId] || exercise.sets;
    return {
        exerciseId: log.exerciseId,
        programExerciseId,
        variation: EXERCISE_VARIATIONS[log.exerciseId]?.[log.variation] ? log.variation : "",
        targetReps: Array.isArray(log.targetReps) && log.targetReps.length === 2 ? log.targetReps.map(n => Math.round(safeNumber(n, 1, 100))) : null,
        restSeconds: Number.isFinite(log.restSeconds) ? safeNumber(log.restSeconds, 0, 3600) : null,
        weightConvention: ["per-hand", "added"].includes(log.weightConvention) ? log.weightConvention : "legacy",
        status: ["pending", "in-progress", "completed", "skipped", "unfinished"].includes(log.status) ? log.status : "legacy",
        deferredCount: Math.round(safeNumber(log.deferredCount, 0, 1000)),
        name: allowedNames.includes(log.name) ? log.name : exercise.name,
        targetSets: Number.isFinite(Number(log.targetSets)) ? Math.round(safeNumber(log.targetSets, 1, 20)) : fallbackSets,
        sets: Array.isArray(log.sets) ? log.sets.slice(0, 20).map(sanitizeSetLog) : [],
        warmups: Array.isArray(log.warmups) ? log.warmups.slice(0, 20).map(sanitizeSetLog) : []
    };
}

function sanitizeSetLog(set) {
    const rir = ["", "0", "1", "2", "3"].includes(String(set?.rir ?? "")) ? String(set?.rir ?? "") : "";
    const rirSource = set?.rirSource === "reported" && rir !== "" ? "reported" : set?.rirSource === "unreported" || rir === "" ? "unreported" : "legacy";
    return { weight: safeNumber(set?.weight, 0, 10000), reps: Math.round(safeNumber(set?.reps, 0, 1000)), rir, rirSource, completedAt: Number.isFinite(set?.completedAt) ? set.completedAt : null };
}

function safeNumber(value, minimum, maximum) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : minimum;
}

function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T12:00:00`);
    return !Number.isNaN(parsed.getTime()) && dateKey(parsed) === value;
}

window.showProgramSettings = function() {
    showModal(`<h2>Home routine</h2><p>Follow A → B → C on any three days, ideally with a day between sessions. ${homeVolumeSummary()} From week 3, each session has 14 working sets. The quick option stays at 1 set of the first 4 exercises.</p><p>Leave 1–2 clean reps in reserve. Add reps, then increase weight when every set reaches the top of its range. Use a harder variation or heavier adjustable dumbbells when 15 lb becomes too easy. Reduce the added sets if recovery or performance suffers.</p><label class="modal-date"><span>Volume build-up start</span><input id="program-start" type="date" value="${state.homeVolumeStart}"></label><button class="button primary full" onclick="saveProgramStart()">Save</button>`);
};

window.saveProgramStart = function() {
    const value = document.getElementById("program-start").value;
    if (!value) return;
    if (!validDate(value)) return;
    state.homeVolumeStart = value;
    saveState();
    closeModal();
    navigate(activeView === "plan" ? "plan" : "home");
};

function showModal(content) {
    closeModal();
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.id = "modal";
    modal.addEventListener("click", event => {
        if (event.target === modal) closeModal();
    });
    modal.innerHTML = `<div class="modal-sheet"><button class="modal-close" onclick="closeModal()" aria-label="Close">×</button>${content}</div>`;
    document.body.appendChild(modal);
}

window.closeModal = function() { document.getElementById("modal")?.remove(); };

function toast(message) {
    document.querySelector(".toast")?.remove();
    const element = document.createElement("div");
    element.className = "toast";
    element.textContent = message;
    document.body.appendChild(element);
    setTimeout(() => element.remove(), 2400);
}

async function initializeApp() {
    if (window.RepStorage) await window.RepStorage.ready;
    state = loadState();
    if (!validDate(state.homeVolumeStart)) {
        state.homeVolumeStart = dateKey();
        try { saveState(); } catch (error) { /* Storage status reports failures. */ }
    }
    session = loadSession();
    if (session) {
        activeWorkoutId = session.workoutId;
        activeView = "workout";
        renderActiveExercise();
        if (session.restTimer) showRestTimer(session.restTimer);
    } else {
        renderHome();
    }
}
initializeApp();

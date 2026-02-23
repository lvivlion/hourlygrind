// ============================================
// Hourly Grind — App Logic
// Passwordless login, offline-first, cloud sync
// Dynamic exercise configuration
// ============================================

// App State
let appState = null;
let currentKey = '';
let syncTimeout = null;
let userId = '';
let userIdentifier = '';
let streakCount = 0;
let deferredInstallPrompt = null;
let setupCustomExercises = []; // temp list during setup

// DOM Elements (resolved after DOMContentLoaded)
let gridContainer, progressFraction, progressBarFill, dateDisplay,
    syncPing, syncDot, syncLabel, statsContainer, streakEl, todayProgressEl, totalRepsEl;

// Constants
const DEFAULT_START_HOUR = 9;
const DEFAULT_END_HOUR = 17;
let activeHours = [];

// Default exercise catalog — users pick from these + custom during setup
const DEFAULT_EXERCISES = {
    pushups: { name: 'Pushups', type: 'reps', unit: 'x', defaultReps: 10, defaultFreq: 4, color: 'indigo' },
    squats: { name: 'Squats', type: 'reps', unit: 'x', defaultReps: 10, defaultFreq: 4, color: 'emerald' },
    situps: { name: 'Situps', type: 'reps', unit: 'x', defaultReps: 10, defaultFreq: 4, color: 'rose' },
};

// Get the active exercise config from appState or fall back to defaults
function getExerciseConfig() {
    const exercises = appState?.settings?.exercises;
    if (exercises && Object.keys(exercises).length > 0) {
        return exercises;
    }
    return DEFAULT_EXERCISES;
}

// ============================================
// INITIALIZATION
// ============================================

document.addEventListener('DOMContentLoaded', init);

async function init() {
    gridContainer = document.getElementById('hourly-grid-container');
    progressFraction = document.getElementById('progress-fraction');
    progressBarFill = document.getElementById('progress-bar-fill');
    dateDisplay = document.getElementById('current-date');
    syncPing = document.getElementById('sync-ping');
    syncDot = document.getElementById('sync-dot');
    syncLabel = document.getElementById('sync-label');
    statsContainer = document.getElementById('stats-container');
    streakEl = document.getElementById('streak-count');
    todayProgressEl = document.getElementById('today-progress');
    totalRepsEl = document.getElementById('total-reps-today');

    setupInstallPrompt();
    setupConnectivityListeners();

    userId = localStorage.getItem('workout_user_id') || '';
    userIdentifier = localStorage.getItem('workout_profile_id') || '';

    if (userId && userIdentifier) {
        // Only show app screen if they've actually completed setup (have saved localData)
        currentKey = getDailyKey();
        const localData = localStorage.getItem(`${userId}_${currentKey}`);

        if (localData) {
            showAppScreen();
            await finalizeInit();
        } else {
            // They have an ID but haven't finished setup
            showSetupScreen();
        }
    } else {
        showLoginScreen();
    }

    // Enter key on login
    const loginInput = document.getElementById('login-identifier');
    if (loginInput) loginInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') handleLogin(); });

    // Enter key on setup custom exercise
    const setupCustomInput = document.getElementById('setup-custom-name');
    if (setupCustomInput) setupCustomInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') addSetupCustomExercise(); });
}

function showLoginScreen() {
    document.getElementById('login-screen').classList.remove('hidden');
    document.getElementById('setup-screen').classList.add('hidden');
    document.getElementById('app-screen').classList.add('hidden');
    const fab = document.getElementById('timer-fab');
    if (fab) fab.classList.add('hidden');
}

function showSetupScreen() {
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('setup-screen').classList.remove('hidden');
    document.getElementById('app-screen').classList.add('hidden');
    const fab = document.getElementById('timer-fab');
    if (fab) fab.classList.add('hidden');
    populateSetupHours();
}

function showAppScreen() {
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('setup-screen').classList.add('hidden');
    document.getElementById('app-screen').classList.remove('hidden');
    const fab = document.getElementById('timer-fab');
    if (fab) fab.classList.remove('hidden');
}

async function finalizeInit() {
    setDateDisplay();
    currentKey = getDailyKey();

    const localData = localStorage.getItem(`${userId}_${currentKey}`);
    if (localData) {
        try {
            appState = JSON.parse(localData);
            if (!appState.settings) appState.settings = getDefaultSettings();
            migrateExerciseConfig();
            syncActiveHoursWithState();
            renderApp();
        } catch (e) {
            console.error("Bad local data", e);
            appState = buildFreshState();
            renderApp();
        }
    } else {
        appState = buildFreshState();
        renderApp();
    }

    await fetchSync();
    await calculateStreak();
    flushOfflineQueue();
    setupNotifications();
}

// ============================================
// LOGIN / AUTH (Passwordless)
// ============================================

window.handleLogin = async function () {
    const input = document.getElementById('login-identifier');
    const errorEl = document.getElementById('login-error');
    const btnText = document.getElementById('login-btn-text');
    const spinner = document.getElementById('login-spinner');
    const identifier = input.value.trim();

    if (!identifier) {
        errorEl.textContent = 'Please enter your email or phone number.';
        errorEl.classList.remove('hidden');
        return;
    }

    errorEl.classList.add('hidden');
    btnText.textContent = 'Checking...';
    spinner.classList.remove('hidden');

    try {
        const res = await fetch(`/api/sync?action=lookup&identifier=${encodeURIComponent(identifier)}`);
        const data = await res.json();

        if (data.found) {
            // Existing user — restore
            userId = data.userId;
            userIdentifier = data.identifier;
            localStorage.setItem('workout_user_id', userId);
            localStorage.setItem('workout_profile_id', userIdentifier);
            showAppScreen();
            await finalizeInit();
            showToast('Welcome back! Your progress has been restored.', 'success');
        } else {
            // New user — show setup screen
            userId = crypto.randomUUID();
            userIdentifier = identifier.toLowerCase().trim();
            localStorage.setItem('workout_user_id', userId);
            localStorage.setItem('workout_profile_id', userIdentifier);

            // Register mapping in KV
            await fetch('/api/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'register', identifier: userIdentifier, userId }),
            });

            // Show setup instead of going straight to app
            showSetupScreen();
            showToast('Account created! Now pick your exercises.', 'success');
        }
    } catch (err) {
        console.error('Login error:', err);
        userId = crypto.randomUUID();
        userIdentifier = identifier.toLowerCase().trim();
        localStorage.setItem('workout_user_id', userId);
        localStorage.setItem('workout_profile_id', userIdentifier);
        queueOfflineAction({ action: 'register', identifier: userIdentifier, userId });
        showSetupScreen();
        showToast('Offline — configure your exercises, will sync later.', 'error');
    } finally {
        btnText.textContent = 'Continue';
        spinner.classList.add('hidden');
    }
};

window.handleLogout = function () {
    localStorage.removeItem('workout_user_id');
    localStorage.removeItem('workout_profile_id');
    userId = '';
    userIdentifier = '';
    appState = null;
    const modal = document.getElementById('account-modal');
    modal.classList.remove('flex');
    modal.classList.add('hidden');
    showLoginScreen();
    showToast('Logged out successfully.');
};

// ============================================
// EXERCISE SETUP SCREEN
// ============================================

function populateSetupHours() {
    const startSel = document.getElementById('setup-start-hour');
    const endSel = document.getElementById('setup-end-hour');
    if (!startSel || !endSel) return;
    startSel.innerHTML = '';
    endSel.innerHTML = '';
    for (let i = 0; i < 24; i++) {
        const ampm = i >= 12 ? 'PM' : 'AM';
        const displayH = i > 12 ? i - 12 : (i === 0 ? 12 : i);
        const text = `${displayH}:00 ${ampm}`;
        startSel.add(new Option(text, i, false, i === 9));
        endSel.add(new Option(text, i, false, i === 17));
    }
}

window.addSetupCustomExercise = function () {
    const input = document.getElementById('setup-custom-name');
    const name = input.value.trim();
    if (!name) return;

    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '_');

    // Check for duplicates
    if (setupCustomExercises.find(e => e.key === key)) {
        showToast('Exercise already added!', 'error');
        return;
    }

    setupCustomExercises.push({ key, name });
    input.value = '';

    // Render the custom exercise list
    renderSetupCustomList();
};

function renderSetupCustomList() {
    const container = document.getElementById('setup-custom-list');
    if (!container) return;
    container.innerHTML = '';

    setupCustomExercises.forEach((ex, idx) => {
        const div = document.createElement('div');
        div.className = 'flex items-center gap-4 p-3 rounded-xl bg-gray-950/40 border border-purple-500/30';
        div.innerHTML = `
            <div class="w-10 h-10 rounded-lg bg-purple-500/20 flex items-center justify-center flex-shrink-0">
                <span class="text-lg">⭐</span>
            </div>
            <div class="flex-1">
                <div class="font-semibold text-gray-200 text-sm">${ex.name}</div>
            </div>
            <div class="flex items-center gap-2 text-xs text-gray-500">
                <div class="flex flex-col items-center">
                    <span class="mb-0.5">Sets</span>
                    <input type="number" value="4" min="1" max="10" data-custom-idx="${idx}" data-field="freq" class="w-12 bg-gray-900 border border-gray-700 rounded-lg px-2 py-1 text-white text-center text-sm outline-none focus:border-indigo-500">
                </div>
                <span class="text-gray-600 mt-4">×</span>
                <div class="flex flex-col items-center">
                    <span class="mb-0.5">Reps</span>
                    <input type="number" value="10" min="1" max="100" data-custom-idx="${idx}" data-field="reps" class="w-12 bg-gray-900 border border-gray-700 rounded-lg px-2 py-1 text-white text-center text-sm outline-none focus:border-indigo-500">
                </div>
            </div>
            <button onclick="removeSetupCustom(${idx})" class="text-gray-500 hover:text-rose-400 p-1 flex-shrink-0 transition-colors">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="w-5 h-5"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
        `;
        container.appendChild(div);
    });
}

window.removeSetupCustom = function (idx) {
    setupCustomExercises.splice(idx, 1);
    renderSetupCustomList();
};

window.handleSetupComplete = function () {
    const errorEl = document.getElementById('setup-error');
    const exerciseEls = document.querySelectorAll('#setup-exercises input[data-exercise]');

    // Collect selected exercises
    const exercises = {};

    exerciseEls.forEach(checkbox => {
        if (checkbox.checked) {
            const key = checkbox.dataset.exercise;
            const row = checkbox.closest('label');
            const freqInput = row.querySelector('input[data-field="freq"]');
            const repsInput = row.querySelector('input[data-field="reps"]');
            const freq = Math.max(1, Math.min(10, parseInt(freqInput.value) || 4));
            const reps = Math.max(1, parseInt(repsInput.value) || 10);

            const colorMap = { pushups: 'indigo', squats: 'emerald', situps: 'rose', pullups: 'amber', burpees: 'cyan' };

            exercises[key] = {
                name: row.querySelector('.font-semibold').textContent.trim(),
                type: 'reps', unit: 'x',
                defaultReps: reps, defaultFreq: freq,
                color: colorMap[key] || 'purple',
            };
        }
    });

    // Collect custom exercises from the setup list
    setupCustomExercises.forEach((custom, idx) => {
        const container = document.getElementById('setup-custom-list');
        const freqInput = container.querySelector(`input[data-custom-idx="${idx}"][data-field="freq"]`);
        const repsInput = container.querySelector(`input[data-custom-idx="${idx}"][data-field="reps"]`);
        const freq = Math.max(1, Math.min(10, parseInt(freqInput?.value) || 4));
        const reps = Math.max(1, parseInt(repsInput?.value) || 10);

        exercises[custom.key] = {
            name: custom.name,
            type: 'reps', unit: 'x',
            defaultReps: reps, defaultFreq: freq,
            color: 'purple',
        };
    });

    if (Object.keys(exercises).length === 0) {
        errorEl.textContent = 'Please select at least one exercise!';
        errorEl.classList.remove('hidden');
        return;
    }
    errorEl.classList.add('hidden');

    // Collect hours
    const startHour = parseInt(document.getElementById('setup-start-hour').value);
    const endHour = parseInt(document.getElementById('setup-end-hour').value);
    if (startHour >= endHour) {
        errorEl.textContent = 'Start hour must be before end hour!';
        errorEl.classList.remove('hidden');
        return;
    }

    // Build settings
    const settings = {
        exercises,
        startHour,
        endHour,
    };

    // Also set old-format keys for backwards compat in rendering
    Object.entries(exercises).forEach(([key, ex]) => {
        settings[key] = ex.defaultReps;
        settings[`freq_${key}`] = ex.defaultFreq;
    });

    // Build the full app state
    appState = { settings };
    buildActiveHours(startHour, endHour);
    for (const h of activeHours) {
        const hourBlock = { custom: [] };
        Object.entries(exercises).forEach(([key, ex]) => {
            hourBlock[key] = Array(ex.defaultFreq).fill(false);
        });
        appState[`hour_${h}`] = hourBlock;
    }

    saveLocal();
    triggerSync();

    setupCustomExercises = [];

    // Handle notification opt-in
    const notifToggle = document.getElementById('setup-notif-toggle');
    if (notifToggle && notifToggle.checked) {
        if ('Notification' in window) {
            Notification.requestPermission().then(permission => {
                if (permission === 'granted') {
                    localStorage.setItem('notif_enabled', 'true');
                    updateNotifToggleUI(true);
                    startNotifChecker();
                    showToast('Workout plan created & Reminders enabled! 🔔');
                } else {
                    localStorage.setItem('notif_enabled', 'false');
                    showToast('Workout plan created, but notifications were denied.');
                }
            });
        }
    } else {
        localStorage.setItem('notif_enabled', 'false');
        showToast('Workout plan created! Let\'s grind! 💪');
    }

    showAppScreen();
    setDateDisplay();
    currentKey = getDailyKey();
    renderApp();
    calculateStreak();
    setupNotifications();
};

// ============================================
// MIGRATION (old format → new exercises config)
// ============================================

function migrateExerciseConfig() {
    if (appState.settings.exercises) return; // Already migrated

    // Build exercises from old flat settings
    const exercises = {};
    const oldExercises = ['pushups', 'squats', 'situps'];
    oldExercises.forEach(key => {
        if (appState.settings[key] !== undefined || appState.settings[`freq_${key}`] !== undefined) {
            exercises[key] = {
                name: key.charAt(0).toUpperCase() + key.slice(1),
                type: 'reps', unit: 'x',
                defaultReps: appState.settings[key] || 10,
                defaultFreq: appState.settings[`freq_${key}`] || 4,
                color: key === 'pushups' ? 'indigo' : key === 'squats' ? 'emerald' : 'rose',
            };
        }
    });

    if (Object.keys(exercises).length > 0) {
        appState.settings.exercises = exercises;
    }
}

function getDefaultSettings() {
    return {
        exercises: { ...DEFAULT_EXERCISES },
        pushups: 10, squats: 10, situps: 10,
        freq_pushups: 4, freq_squats: 4, freq_situps: 4,
        startHour: DEFAULT_START_HOUR,
        endHour: DEFAULT_END_HOUR,
    };
}

// ============================================
// DATE / KEYS
// ============================================

function setDateDisplay() {
    const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
    if (dateDisplay) dateDisplay.textContent = new Date().toLocaleDateString(undefined, options);
}

function getDailyKey() {
    const d = new Date();
    const year = d.getUTCFullYear();
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `workout_${year}_${month}_${day}`;
}

// ============================================
// STATE MANAGEMENT
// ============================================

function buildActiveHours(start, end) {
    activeHours = [];
    for (let i = start; i <= end; i++) activeHours.push(i);
}

function buildFreshState() {
    const settings = getDefaultSettings();
    const state = { settings };
    buildActiveHours(settings.startHour, settings.endHour);
    const exercises = getExerciseConfig();
    for (const h of activeHours) {
        const hourBlock = { custom: [] };
        Object.entries(exercises).forEach(([key, ex]) => {
            hourBlock[key] = Array(ex.defaultFreq || 4).fill(false);
        });
        state[`hour_${h}`] = hourBlock;
    }
    return state;
}

function syncActiveHoursWithState() {
    const start = appState.settings?.startHour || DEFAULT_START_HOUR;
    const end = appState.settings?.endHour || DEFAULT_END_HOUR;
    buildActiveHours(start, end);
    const exercises = getExerciseConfig();
    for (const h of activeHours) {
        const hKey = `hour_${h}`;
        if (!appState[hKey]) {
            const hourBlock = { custom: [] };
            Object.entries(exercises).forEach(([key, ex]) => {
                hourBlock[key] = Array(appState.settings?.[`freq_${key}`] || ex.defaultFreq || 4).fill(false);
            });
            appState[hKey] = hourBlock;
        } else {
            // Ensure all exercises exist in existing hour blocks
            Object.entries(exercises).forEach(([key, ex]) => {
                if (!appState[hKey][key]) {
                    appState[hKey][key] = Array(appState.settings?.[`freq_${key}`] || ex.defaultFreq || 4).fill(false);
                }
            });
        }
    }
}

// ============================================
// SYNCING & OFFLINE QUEUE
// ============================================

async function fetchSync() {
    showSyncing(true);
    try {
        const res = await fetch(`/api/sync?date=${currentKey}&userId=${userId}`);
        if (res.ok) {
            const data = await res.json();
            if (data.offline) return;
            if (data && Object.keys(data).length > 0 &&
                JSON.stringify(appState) !== JSON.stringify(data)) {
                appState = data;
                if (!appState.settings) appState.settings = getDefaultSettings();
                migrateExerciseConfig();
                syncActiveHoursWithState();
                saveLocal();
                renderApp();
                showToast("Synced from Cloud");
            }
        }
    } catch (e) {
        console.warn("Could not sync with cloud", e);
    } finally {
        showSyncing(false);
    }
}

function triggerSync() {
    if (syncTimeout) clearTimeout(syncTimeout);
    syncTimeout = setTimeout(async () => {
        showSyncing(true);
        try {
            const res = await fetch('/api/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId, date: currentKey, state: appState })
            });
            if (!res.ok) throw new Error("Sync failed");
        } catch (e) {
            console.error("BG Sync failed", e);
            queueOfflineAction({ userId, date: currentKey, state: appState });
            showToast("Offline — Saved locally", "error");
        } finally {
            showSyncing(false);
        }
    }, 1500);
}

function saveLocal() {
    localStorage.setItem(`${userId}_${currentKey}`, JSON.stringify(appState));
}

function showSyncing(isSync) {
    if (!syncDot || !syncPing) return;
    if (isSync) {
        syncPing.classList.remove('hidden');
        syncDot.classList.replace('bg-emerald-500', 'bg-indigo-400');
        if (syncLabel) syncLabel.textContent = 'Syncing...';
    } else {
        syncPing.classList.add('hidden');
        syncDot.classList.replace('bg-indigo-400', 'bg-emerald-500');
        if (syncLabel) syncLabel.textContent = 'Synced';
    }
}

function queueOfflineAction(action) {
    const queue = JSON.parse(localStorage.getItem('offline_sync_queue') || '[]');
    queue.push({ ...action, timestamp: Date.now() });
    localStorage.setItem('offline_sync_queue', JSON.stringify(queue));
}

async function flushOfflineQueue() {
    const queue = JSON.parse(localStorage.getItem('offline_sync_queue') || '[]');
    if (queue.length === 0) return;
    const remaining = [];
    for (const item of queue) {
        try {
            const res = await fetch('/api/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(item),
            });
            if (!res.ok) remaining.push(item);
        } catch { remaining.push(item); }
    }
    localStorage.setItem('offline_sync_queue', JSON.stringify(remaining));
    if (remaining.length === 0 && queue.length > 0) showToast('Offline changes synced!');
}

function setupConnectivityListeners() {
    window.addEventListener('online', () => {
        showToast('Back online — syncing...', 'success');
        flushOfflineQueue();
        if (userId && currentKey) fetchSync();
    });
    window.addEventListener('offline', () => {
        showToast('You are offline — changes saved locally', 'error');
    });
}

// ============================================
// STREAK CALCULATION
// ============================================

async function calculateStreak() {
    let streak = 0;
    try {
        const res = await fetch(`/api/sync?action=list&userId=${userId}`);
        if (!res.ok) return;
        const data = await res.json();
        const history = data.history || [];
        if (history.length === 0) { updateStreakDisplay(0); return; }

        const todayStr = getDailyKey().replace('workout_', '').replace(/_/g, '-');
        const allDates = history.map(h => h.dateStr).sort().reverse();

        // Check today's local progress
        if (!allDates.includes(todayStr) && appState) {
            let todayDone = 0;
            const exercises = getExerciseConfig();
            Object.keys(appState).forEach(k => {
                if (k.startsWith('hour_')) {
                    Object.keys(exercises).forEach(ex => {
                        const arr = appState[k]?.[ex] || [];
                        todayDone += arr.filter(Boolean).length;
                    });
                }
            });
            if (todayDone > 0) allDates.unshift(todayStr);
        }

        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);
        let checkDate = new Date(today);
        const dateSet = new Set(allDates);

        const todayKey = formatDateKey(checkDate);
        const yesterday = new Date(checkDate);
        yesterday.setUTCDate(yesterday.getUTCDate() - 1);
        const yesterdayKey = formatDateKey(yesterday);

        if (!dateSet.has(todayKey) && !dateSet.has(yesterdayKey)) { updateStreakDisplay(0); return; }
        if (!dateSet.has(todayKey)) checkDate = yesterday;

        while (dateSet.has(formatDateKey(checkDate))) {
            const dayData = history.find(h => h.dateStr === formatDateKey(checkDate));
            if (dayData) {
                let t = 0, c = 0;
                Object.keys(dayData.data || {}).forEach(k => {
                    if (k.startsWith('hour_')) {
                        const hourData = dayData.data[k];
                        Object.keys(hourData).forEach(ex => {
                            if (ex === 'custom') return;
                            const arr = hourData[ex] || [];
                            t += arr.length;
                            c += arr.filter(Boolean).length;
                        });
                    }
                });
                if (t === 0 || c === 0) break;
            } else if (formatDateKey(checkDate) !== todayKey) {
                break;
            }
            streak++;
            checkDate.setUTCDate(checkDate.getUTCDate() - 1);
        }
        updateStreakDisplay(streak);
    } catch (e) {
        console.warn('Could not calculate streak', e);
        updateStreakDisplay(0);
    }
}

function formatDateKey(date) {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function updateStreakDisplay(count) {
    streakCount = count;
    if (streakEl) {
        streakEl.innerHTML = `${count} <span class="text-sm font-normal text-gray-500">day${count !== 1 ? 's' : ''}</span>`;
    }
}

// ============================================
// PWA INSTALL PROMPT
// ============================================

function setupInstallPrompt() {
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        const dismissed = localStorage.getItem('install_banner_dismissed');
        if (!dismissed || Date.now() - parseInt(dismissed) > 7 * 24 * 60 * 60 * 1000) {
            setTimeout(() => showInstallBanner(), 3000);
        }
    });

    const installBtn = document.getElementById('install-btn');
    const dismissBtn = document.getElementById('install-dismiss');
    if (installBtn) {
        installBtn.addEventListener('click', async () => {
            if (deferredInstallPrompt) {
                deferredInstallPrompt.prompt();
                const result = await deferredInstallPrompt.userChoice;
                if (result.outcome === 'accepted') showToast('App installed! 🎉');
                deferredInstallPrompt = null;
                hideInstallBanner();
            }
        });
    }
    if (dismissBtn) {
        dismissBtn.addEventListener('click', () => {
            localStorage.setItem('install_banner_dismissed', Date.now().toString());
            hideInstallBanner();
        });
    }
}

function showInstallBanner() {
    const banner = document.getElementById('install-banner');
    if (banner) banner.classList.remove('hidden');
}

function hideInstallBanner() {
    const banner = document.getElementById('install-banner');
    if (banner) banner.classList.add('hidden');
}

// ============================================
// NOTIFICATIONS
// ============================================

let notificationInterval = null;

function setupNotifications() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'granted') {
        startNotificationSchedule();
    } else if (Notification.permission !== 'denied') {
        Notification.requestPermission().then(p => { if (p === 'granted') startNotificationSchedule(); });
    }
}

function startNotificationSchedule() {
    if (notificationInterval) clearInterval(notificationInterval);
    notificationInterval = setInterval(() => {
        const d = new Date();
        const currentHour = d.getHours();
        const minutes = d.getMinutes();
        const startHour = appState?.settings?.startHour || 9;
        const endHour = appState?.settings?.endHour || 17;

        if (currentHour >= startHour && currentHour <= endHour) {
            const hourKey = `hour_${currentHour}`;
            const hourData = appState?.[hourKey];
            if (hourData) {
                let hourTotal = 0, hourCompleted = 0;
                const exercises = getExerciseConfig();
                Object.keys(exercises).forEach(ex => {
                    const arr = hourData[ex] || [];
                    hourTotal += arr.length;
                    hourCompleted += arr.filter(Boolean).length;
                });
                if (hourCompleted < hourTotal && minutes === 50) {
                    if (!sessionStorage.getItem(`notified_${currentHour}`)) {
                        new Notification('Hourly Grind Reminder!', {
                            body: `Time is running out for the ${currentHour}:00 block. Drop and give me 10!`,
                            icon: '/icon-512.png',
                        });
                        sessionStorage.setItem(`notified_${currentHour}`, 'true');
                    }
                }
            }
        }
    }, 60000);
}

// ============================================
// UI RENDERING
// ============================================

function renderApp() {
    if (!gridContainer) return;
    gridContainer.innerHTML = '';

    const exercises = getExerciseConfig();
    let totalTasks = 0, completedTasks = 0, totalRepsCount = 0;

    // Build dynamic stats
    const stats = {};
    Object.entries(exercises).forEach(([key, ex]) => {
        stats[key] = { total: 0, completed: 0, mult: appState.settings?.[key] || ex.defaultReps || 10, name: ex.name, color: ex.color };
    });
    stats.custom = { total: 0, completed: 0, mult: 1, name: 'Custom', color: 'amber' };

    syncActiveHoursWithState();

    activeHours.forEach(hour => {
        const hourKey = `hour_${hour}`;
        const hourData = appState[hourKey];
        const isCurrentHour = new Date().getHours() === hour;

        let hourTotal = 0, hourCompleted = 0;

        Object.entries(exercises).forEach(([exKey, config]) => {
            const arr = hourData[exKey] || [];
            hourTotal += arr.length;
            hourCompleted += arr.filter(Boolean).length;
            if (stats[exKey]) {
                stats[exKey].total += arr.length;
                stats[exKey].completed += arr.filter(Boolean).length;
            }
        });

        const customArr = hourData.custom || [];
        hourTotal += customArr.length;
        hourCompleted += customArr.filter(c => c.completed).length;
        stats.custom.total += customArr.length;
        stats.custom.completed += customArr.filter(c => c.completed).length;

        totalTasks += hourTotal;
        completedTasks += hourCompleted;

        const isHourDone = hourTotal > 0 && hourTotal === hourCompleted;

        // Build Card
        const card = document.createElement('div');
        card.className = `glass-panel rounded-2xl p-4 sm:p-6 relative overflow-hidden transition-all duration-300 ${isCurrentHour ? 'ring-2 ring-indigo-500/50 shadow-[0_0_30px_rgba(99,102,241,0.15)] bg-indigo-950/20' : ''} ${isHourDone ? 'opacity-70 bg-emerald-950/10' : 'hover:bg-gray-800/20'}`;

        const timeMarker = document.createElement('div');
        timeMarker.className = `absolute left-[-2px] sm:left-[-6px] top-6 sm:top-8 w-3 h-3 rounded-full border-2 ${isCurrentHour ? 'bg-indigo-500 border-indigo-300 shadow-[0_0_10px_#6366f1]' : isHourDone ? 'bg-emerald-500 border-emerald-900' : 'bg-gray-800 border-gray-600'}`;

        const header = document.createElement('div');
        header.className = "flex items-center justify-between mb-4 pl-2 sm:pl-4";
        const ampm = hour >= 12 ? 'PM' : 'AM';
        const displayH = hour > 12 ? hour - 12 : hour;
        header.innerHTML = `
            <div class="flex items-center gap-3">
                <h3 class="font-display text-lg sm:text-xl font-bold ${isCurrentHour ? 'text-indigo-400' : isHourDone ? 'text-emerald-500' : 'text-gray-200'}">
                    ${displayH}:00 ${ampm}
                </h3>
                ${isCurrentHour ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-400 uppercase tracking-wider">Now</span>' : ''}
            </div>
            <div class="text-sm font-medium ${isHourDone ? 'text-emerald-400' : 'text-gray-500'}">${hourCompleted}/${hourTotal}</div>
        `;

        // Dynamic exercise count determines grid columns
        const exCount = Object.keys(exercises).length + 1; // +1 for custom
        const colsClass = exCount <= 2 ? 'grid-cols-1 sm:grid-cols-2' : exCount <= 3 ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';

        const exercisesGrid = document.createElement('div');
        exercisesGrid.className = `grid ${colsClass} gap-3 pl-2 sm:pl-4`;

        // Render each exercise
        Object.entries(exercises).forEach(([exKey, config]) => {
            const currentFreq = appState.settings?.[`freq_${exKey}`] || config.defaultFreq || 4;
            let arr = hourData[exKey] || [];
            if (arr.length !== currentFreq) {
                const newArr = Array(currentFreq).fill(false);
                for (let i = 0; i < Math.min(arr.length, currentFreq); i++) newArr[i] = arr[i];
                arr = newArr;
                appState[hourKey][exKey] = arr;
            }

            const isExDone = arr.length > 0 && arr.every(Boolean);
            const currentReps = appState.settings?.[exKey] || config.defaultReps || 10;
            const colorClass = config.color || 'indigo';

            const exDiv = document.createElement('div');
            exDiv.className = `bg-gray-900/50 rounded-xl p-3 sm:p-4 border border-gray-800 transition-colors ${isExDone ? 'bg-gray-800/30 border-gray-700/50' : ''}`;

            let checkboxesHtml = '';
            arr.forEach((isChecked, i) => {
                checkboxesHtml += `
                    <div class="check-anim">
                        <input type="checkbox" class="custom-checkbox ${exKey}"
                            data-hour="${hourKey}" data-type="${exKey}" data-index="${i}"
                            ${isChecked ? 'checked' : ''} aria-label="${config.name} set ${i + 1}">
                    </div>
                `;
            });

            const isFirstHour = hour === activeHours[0];
            const repDisplayHtml = isFirstHour
                ? `<input type="number" class="rep-input" data-setting="${exKey}" value="${currentReps}" title="Change reps">`
                : `<span class="text-xs font-normal text-gray-500">${currentReps}</span>`;

            exDiv.innerHTML = `
                <div class="text-sm font-semibold text-gray-400 mb-3 flex items-center justify-between pr-1">
                    <span class="${isExDone ? 'strikethrough-text' : 'text-gray-300'}">${config.name} <span class="text-xs font-normal text-gray-500">(${currentFreq}${config.unit || 'x'}</span>${repDisplayHtml}<span class="text-xs font-normal text-gray-500">)</span></span>
                    ${isExDone ? '<svg class="w-4 h-4 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>' : ''}
                </div>
                <div class="flex gap-3 mt-1 flex-wrap">${checkboxesHtml}</div>
            `;
            exercisesGrid.appendChild(exDiv);
        });

        // Custom Exercise Area
        const customDiv = document.createElement('div');
        customDiv.className = "bg-gray-900/30 rounded-xl p-3 sm:p-4 border border-gray-800/50 border-dashed flex flex-col justify-between";
        let customContentHtml = `<div class="text-sm font-semibold text-gray-500 mb-2">Custom</div>`;
        const customItems = hourData.custom || [];

        if (customItems.length > 0) {
            customContentHtml += `<div class="space-y-1.5 mb-3">`;
            customItems.forEach((cItem, i) => {
                customContentHtml += `
                    <label class="flex items-center gap-2.5 p-1.5 rounded-lg hover:bg-gray-800/50 cursor-pointer group transition-colors">
                        <div class="check-anim">
                            <input type="checkbox" class="custom-checkbox custom" data-hour="${hourKey}" data-type="custom" data-index="${i}" ${cItem.completed ? 'checked' : ''}>
                        </div>
                        <span class="text-sm ${cItem.completed ? 'strikethrough-text' : 'text-gray-300 group-hover:text-gray-100 transition-colors'} truncate">${cItem.text}</span>
                    </label>
                `;
            });
            customContentHtml += `</div>`;
        } else {
            customContentHtml += `<div class="text-xs text-gray-600 italic mb-3">No extra tasks.</div>`;
        }

        customContentHtml += `
            <div class="mt-auto relative">
                <input type="text" id="custom-input-${hourKey}"
                    class="w-full bg-gray-950/50 border border-gray-700 text-sm rounded-lg px-3 py-2 text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent placeholder-gray-600"
                    placeholder="Add custom task..." autocomplete="off">
                <button class="absolute top-1/2 right-2 -translate-y-1/2 text-gray-500 hover:text-indigo-400 p-1" onclick="addCustom('${hourKey}')">
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="w-4 h-4">
                        <path d="M10.75 4.75a.75.75 0 00-1.5 0v4.5h-4.5a.75.75 0 000 1.5h4.5v4.5a.75.75 0 001.5 0v-4.5h4.5a.75.75 0 000-1.5h-4.5v-4.5z" />
                    </svg>
                </button>
            </div>
        `;

        customDiv.innerHTML = customContentHtml;
        exercisesGrid.appendChild(customDiv);

        card.appendChild(timeMarker);
        card.appendChild(header);
        card.appendChild(exercisesGrid);
        gridContainer.appendChild(card);

        const inputEl = document.getElementById(`custom-input-${hourKey}`);
        if (inputEl) inputEl.addEventListener('keypress', (e) => { if (e.key === 'Enter') addCustom(hourKey); });
    });

    // Total reps
    Object.entries(stats).forEach(([key, s]) => {
        if (key !== 'custom') totalRepsCount += s.completed * s.mult;
    });

    updateProgress(totalTasks, completedTasks, stats, totalRepsCount);
    attachListeners();
}

function updateProgress(total, completed, stats, totalReps) {
    const percentage = total === 0 ? 0 : Math.round((completed / total) * 100);

    if (todayProgressEl) todayProgressEl.innerHTML = `${percentage}<span class="text-sm font-normal text-gray-500">%</span>`;
    if (totalRepsEl) totalRepsEl.textContent = totalReps;
    if (progressFraction) progressFraction.textContent = `${completed}/${total} sets`;
    if (progressBarFill) {
        setTimeout(() => {
            progressBarFill.style.width = `${percentage}%`;
            progressBarFill.className = percentage === 100
                ? "bg-gradient-to-r from-emerald-400 to-emerald-600 h-3 rounded-full transition-all duration-1000 ease-out relative overflow-hidden"
                : "bg-gradient-to-r from-indigo-500 to-purple-500 h-3 rounded-full transition-all duration-1000 ease-out relative overflow-hidden";
        }, 50);
    }

    if (!statsContainer) return;
    statsContainer.innerHTML = '';

    const colorMap = {
        indigo: 'text-indigo-400', emerald: 'text-emerald-400', rose: 'text-rose-400',
        amber: 'text-amber-400', cyan: 'text-cyan-400', purple: 'text-purple-400',
    };

    Object.entries(stats).forEach(([key, s]) => {
        const totalAmount = s.total * s.mult;
        const compAmount = s.completed * s.mult;
        const textColor = colorMap[s.color] || 'text-gray-400';
        const div = document.createElement('div');
        div.className = "text-center bg-gray-900/30 p-3 rounded-xl border border-gray-800/50";
        div.innerHTML = `
            <div class="text-[10px] text-gray-500 uppercase tracking-wider font-bold mb-1">${s.name}</div>
            <div class="font-display font-bold text-base ${textColor}">
                ${compAmount} <span class="text-xs text-gray-600">/ ${totalAmount}</span>
            </div>
        `;
        statsContainer.appendChild(div);
    });
}

function attachListeners() {
    document.querySelectorAll('.custom-checkbox').forEach(box => {
        box.addEventListener('change', (e) => {
            const hour = e.target.dataset.hour;
            const type = e.target.dataset.type;
            const index = parseInt(e.target.dataset.index);
            const isChecked = e.target.checked;

            if (type === 'custom') {
                appState[hour].custom[index].completed = isChecked;
            } else {
                appState[hour][type][index] = isChecked;
            }

            saveLocal();
            triggerSync();
            requestAnimationFrame(() => renderApp());
        });
    });

    document.querySelectorAll('.rep-input').forEach(input => {
        input.addEventListener('change', (e) => {
            let val = parseInt(e.target.value);
            if (isNaN(val) || val < 1) val = 1;
            const settingKey = e.target.dataset.setting;
            if (!appState.settings) appState.settings = {};
            appState.settings[settingKey] = val;
            // Also update the exercises config
            if (appState.settings.exercises && appState.settings.exercises[settingKey]) {
                appState.settings.exercises[settingKey].defaultReps = val;
            }
            saveLocal();
            triggerSync();
            requestAnimationFrame(() => renderApp());
        });
    });
}

window.addCustom = function (hourKey) {
    const input = document.getElementById(`custom-input-${hourKey}`);
    const text = input.value.trim();
    if (!text) return;
    if (!appState[hourKey].custom) appState[hourKey].custom = [];
    appState[hourKey].custom.push({ text, completed: false });
    saveLocal();
    triggerSync();
    renderApp();
};

// ============================================
// SETTINGS MODAL
// ============================================

window.toggleSettings = function () {
    const modal = document.getElementById('settings-modal');
    const content = document.getElementById('settings-content');

    if (modal.classList.contains('hidden')) {
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        populateSettingsDropdowns();

        // Populate frequency inputs dynamically
        const exercises = getExerciseConfig();
        Object.entries(exercises).forEach(([key, ex]) => {
            const el = document.getElementById(`setting-freq-${key}`);
            if (el) el.value = appState.settings?.[`freq_${key}`] || ex.defaultFreq || 4;
        });

        requestAnimationFrame(() => {
            content.classList.remove('scale-95', 'opacity-0');
            content.classList.add('scale-100', 'opacity-100');
        });
    } else {
        content.classList.remove('scale-100', 'opacity-100');
        content.classList.add('scale-95', 'opacity-0');
        setTimeout(() => { modal.classList.remove('flex'); modal.classList.add('hidden'); }, 300);
    }
};

function populateSettingsDropdowns() {
    const startSel = document.getElementById('setting-start-time');
    const endSel = document.getElementById('setting-end-time');
    startSel.innerHTML = '';
    endSel.innerHTML = '';
    const curStart = appState.settings?.startHour || 9;
    const curEnd = appState.settings?.endHour || 17;
    for (let i = 0; i < 24; i++) {
        const ampm = i >= 12 ? 'PM' : 'AM';
        const displayH = i > 12 ? i - 12 : (i === 0 ? 12 : i);
        const text = `${displayH}:00 ${ampm}`;
        startSel.add(new Option(text, i, false, i === curStart));
        endSel.add(new Option(text, i, false, i === curEnd));
    }

    // Dynamically build the frequency section
    const freqContainer = document.getElementById('settings-freq-container');
    if (freqContainer) {
        freqContainer.innerHTML = '';
        const exercises = getExerciseConfig();
        Object.entries(exercises).forEach(([key, ex]) => {
            const div = document.createElement('div');
            div.className = 'flex justify-between items-center';
            div.innerHTML = `
                <label class="text-sm text-gray-300 font-medium">${ex.name}</label>
                <input type="number" id="setting-freq-${key}" min="1" max="10" value="${appState.settings?.[`freq_${key}`] || ex.defaultFreq || 4}"
                    class="w-20 bg-gray-900 border border-gray-700 rounded-lg px-3 py-1 text-white text-center text-sm outline-none focus:border-indigo-500">
            `;
            freqContainer.appendChild(div);
        });
    }
}

window.saveSettings = function () {
    const sStart = parseInt(document.getElementById('setting-start-time').value);
    const sEnd = parseInt(document.getElementById('setting-end-time').value);
    if (sStart >= sEnd) { showToast("Start must be before end!", "error"); return; }

    const oldH = Object.keys(appState).filter(k => k.startsWith('hour_'));
    appState.settings.startHour = sStart;
    appState.settings.endHour = sEnd;

    // Read dynamic frequency inputs
    const exercises = getExerciseConfig();
    Object.entries(exercises).forEach(([key, ex]) => {
        const el = document.getElementById(`setting-freq-${key}`);
        if (el) {
            let val = parseInt(el.value);
            val = isNaN(val) ? (ex.defaultFreq || 4) : Math.max(1, Math.min(10, val));
            appState.settings[`freq_${key}`] = val;
            if (appState.settings.exercises && appState.settings.exercises[key]) {
                appState.settings.exercises[key].defaultFreq = val;
            }
        }
    });

    oldH.forEach(k => delete appState[k]);
    syncActiveHoursWithState();
    saveLocal();
    triggerSync();
    renderApp();
    toggleSettings();
    showToast("Settings applied!");
};

// ============================================
// ACCOUNT MODAL
// ============================================

window.toggleAccount = function () {
    const modal = document.getElementById('account-modal');
    const content = document.getElementById('account-content');

    if (modal.classList.contains('hidden')) {
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        document.getElementById('account-identifier').textContent = userIdentifier || 'Unknown';
        document.getElementById('account-user-id').textContent = userId || 'Unknown';
        requestAnimationFrame(() => {
            content.classList.remove('scale-95', 'opacity-0');
            content.classList.add('scale-100', 'opacity-100');
        });
    } else {
        content.classList.remove('scale-100', 'opacity-100');
        content.classList.add('scale-95', 'opacity-0');
        setTimeout(() => { modal.classList.remove('flex'); modal.classList.add('hidden'); }, 300);
    }
};

// ============================================
// HISTORY MODAL
// ============================================

window.toggleHistory = function () {
    const modal = document.getElementById('history-modal');
    const content = document.getElementById('history-content');
    const listContainer = document.getElementById('history-list');

    if (modal.classList.contains('hidden')) {
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        listContainer.innerHTML = `
            <div class="text-center text-gray-500 py-8">
                <div class="animate-pulse flex flex-col items-center">
                    <div class="h-8 w-8 rounded-full border-4 border-indigo-500 border-t-transparent animate-spin mb-4"></div>
                    Loading history...
                </div>
            </div>
        `;
        requestAnimationFrame(() => {
            content.classList.remove('scale-95', 'opacity-0');
            content.classList.add('scale-100', 'opacity-100');
            fetchHistory();
        });
    } else {
        content.classList.remove('scale-100', 'opacity-100');
        content.classList.add('scale-95', 'opacity-0');
        setTimeout(() => { modal.classList.remove('flex'); modal.classList.add('hidden'); }, 300);
    }
};

async function fetchHistory() {
    const listContainer = document.getElementById('history-list');
    try {
        const res = await fetch(`/api/sync?action=list&userId=${userId}`);
        if (!res.ok) throw new Error("Failed");
        const data = await res.json();
        renderHistory(data.history || []);
    } catch (err) {
        console.error(err);
        listContainer.innerHTML = `
            <div class="text-center text-red-400 py-8 bg-black/20 rounded-2xl border border-red-900/50">
                <p>Failed to load history.</p>
                <button onclick="fetchHistory()" class="mt-4 px-4 py-2 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded-lg text-sm transition-colors">Try Again</button>
            </div>
        `;
    }
}

function renderHistory(historyData) {
    const listContainer = document.getElementById('history-list');
    if (!historyData || historyData.length === 0) {
        listContainer.innerHTML = `
            <div class="text-center text-gray-500 py-12">
                <div class="bg-gray-800/50 w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-4">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="w-10 h-10 text-gray-600">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
                    </svg>
                </div>
                <p class="font-medium text-gray-400">No workout history yet.</p>
                <p class="text-sm text-gray-500 mt-1">Check back after you've completed some sets!</p>
            </div>
        `;
        return;
    }

    historyData.sort((a, b) => new Date(b.dateStr) - new Date(a.dateStr));
    let html = '';

    historyData.forEach(day => {
        const state = day.data;
        if (!state) return;
        let total = 0, completed = 0;
        const summaryEx = {};

        Object.keys(state).forEach(hourKey => {
            if (hourKey.startsWith('hour_')) {
                const hourData = state[hourKey];
                Object.keys(hourData).forEach(exType => {
                    if (exType === 'custom') return;
                    const arr = hourData[exType] || [];
                    if (!Array.isArray(arr)) return;
                    total += arr.length;
                    const repsDone = arr.filter(Boolean).length;
                    completed += repsDone;
                    const mult = state.settings?.[exType] || 10;
                    summaryEx[exType] = (summaryEx[exType] || 0) + (repsDone * mult);
                });
            }
        });

        const pct = total === 0 ? 0 : Math.round((completed / total) * 100);
        const colorClass = pct === 100 ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/5' :
            pct >= 50 ? 'text-indigo-400 border-indigo-500/30 bg-indigo-500/5' :
                'text-gray-400 border-gray-800 bg-gray-900/50';

        const displayDate = new Date(day.dateStr).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

        // Build dynamic exercise summary grid
        const exKeys = Object.keys(summaryEx);
        const gridCols = exKeys.length <= 3 ? `grid-cols-${exKeys.length}` : 'grid-cols-3';

        let exGridHtml = '';
        exKeys.forEach(exType => {
            const displayName = exType.charAt(0).toUpperCase() + exType.slice(1);
            exGridHtml += `
                <div class="p-2.5 bg-black/40 rounded-xl border border-white/5">
                    <div class="text-[10px] text-gray-500 uppercase tracking-wider font-bold mb-0.5">${displayName}</div>
                    <div class="text-lg font-display font-bold text-gray-200">${summaryEx[exType]}</div>
                </div>
            `;
        });

        html += `
            <div class="p-4 rounded-2xl border ${colorClass} transition-all hover:bg-gray-800/80">
                <div class="flex justify-between items-center gap-4 mb-3">
                    <h3 class="font-bold text-white text-sm sm:text-base">${displayDate}</h3>
                    <span class="text-sm font-medium opacity-80">${pct}%</span>
                </div>
                <div class="grid ${gridCols} gap-2">${exGridHtml}</div>
            </div>
        `;
    });

    listContainer.innerHTML = html;
}

function showToast(message, type = "success") {
    const toast = document.createElement('div');
    const color = type === "success"
        ? "border-emerald-500/50 bg-emerald-900/20 text-emerald-400"
        : "border-rose-500/50 bg-rose-900/20 text-rose-400";
    toast.className = `glass-panel ${color} px-4 py-3 rounded-xl shadow-lg border flex items-center gap-3 transform translate-y-10 opacity-0 transition-all duration-300 pointer-events-auto`;
    const icon = type === "success"
        ? `<svg class="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>`
        : `<svg class="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>`;
    toast.innerHTML = `${icon} <span class="font-medium text-sm">${message}</span>`;
    const container = document.getElementById('toast-container');
    if (container) container.appendChild(toast);
    requestAnimationFrame(() => { toast.className = toast.className.replace('translate-y-10 opacity-0', 'translate-y-0 opacity-100'); });
    setTimeout(() => {
        toast.className = toast.className.replace('translate-y-0 opacity-100', 'translate-y-10 opacity-0');
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// ============================================
// REST TIMER
// ============================================

let timerInterval = null;
let timerRemaining = 0;
let timerTotal = 0;
let timerRunning = false;

window.toggleTimer = function () {
    if (timerRunning) {
        // Pause
        clearInterval(timerInterval);
        timerRunning = false;
        document.getElementById('timer-btn-text').textContent = 'Resume';
    } else {
        // Start or resume
        if (timerRemaining <= 0) {
            timerTotal = parseInt(document.getElementById('timer-duration').value);
            timerRemaining = timerTotal;
        }
        timerRunning = true;
        document.getElementById('timer-btn-text').textContent = 'Pause';
        timerInterval = setInterval(() => {
            timerRemaining--;
            updateTimerDisplay();
            if (timerRemaining <= 0) {
                clearInterval(timerInterval);
                timerRunning = false;
                document.getElementById('timer-btn-text').textContent = 'Start';
                playTimerBeep();
                showToast('Timer done! Get back to it! 💪');
            }
        }, 1000);
        updateTimerDisplay();
    }
};

window.resetTimer = function () {
    clearInterval(timerInterval);
    timerRunning = false;
    timerTotal = parseInt(document.getElementById('timer-duration').value);
    timerRemaining = timerTotal;
    document.getElementById('timer-btn-text').textContent = 'Start';
    updateTimerDisplay();
};

window.cancelTimer = function () {
    clearInterval(timerInterval);
    timerRunning = false;
    timerRemaining = 0;
    timerTotal = parseInt(document.getElementById('timer-duration').value);
    timerRemaining = timerTotal;
    document.getElementById('timer-btn-text').textContent = 'Start';
    updateTimerDisplay();
};

function updateTimerDisplay() {
    const display = document.getElementById('timer-display');
    const ring = document.getElementById('timer-ring');
    const mins = Math.floor(timerRemaining / 60);
    const secs = timerRemaining % 60;
    display.textContent = `${mins}:${secs.toString().padStart(2, '0')}`;

    // Update circular progress
    const circumference = 2 * Math.PI * 42; // r=42
    const total = timerTotal || parseInt(document.getElementById('timer-duration').value);
    const progress = total > 0 ? timerRemaining / total : 1;
    ring.style.strokeDashoffset = circumference * (1 - progress);

    // Color changes as time runs low
    if (timerRemaining <= 5 && timerRemaining > 0) {
        ring.style.stroke = '#ef4444'; // red
        display.className = 'font-display text-2xl font-black text-red-400';
    } else if (timerRemaining <= 15) {
        ring.style.stroke = '#f59e0b'; // amber
        display.className = 'font-display text-2xl font-black text-amber-400';
    } else {
        ring.style.stroke = '#f43f5e'; // rose
        display.className = 'font-display text-2xl font-black text-white';
    }
}

function playTimerBeep() {
    try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        // Play 3 short beeps
        [0, 200, 400].forEach(delay => {
            const oscillator = audioCtx.createOscillator();
            const gainNode = audioCtx.createGain();
            oscillator.connect(gainNode);
            gainNode.connect(audioCtx.destination);
            oscillator.frequency.value = 880;
            oscillator.type = 'sine';
            gainNode.gain.value = 0.3;
            oscillator.start(audioCtx.currentTime + delay / 1000);
            oscillator.stop(audioCtx.currentTime + delay / 1000 + 0.15);
        });
    } catch (e) { /* Audio not available */ }
}

// Initialize timer display on load
document.addEventListener('DOMContentLoaded', () => {
    const durationSelect = document.getElementById('timer-duration');
    if (durationSelect) {
        const savedDuration = localStorage.getItem('timer_duration');
        if (savedDuration) durationSelect.value = savedDuration;
        durationSelect.addEventListener('change', () => {
            localStorage.setItem('timer_duration', durationSelect.value);
            if (!timerRunning) {
                timerTotal = parseInt(durationSelect.value);
                timerRemaining = timerTotal;
                updateTimerDisplay();
            }
        });
        timerTotal = parseInt(durationSelect.value);
        timerRemaining = timerTotal;
        updateTimerDisplay();
    }
});

// ============================================
// DAILY GOALS
// ============================================

window.setDailyGoal = function () {
    const input = document.getElementById('goal-input');
    const val = parseInt(input.value);
    if (isNaN(val) || val < 1) {
        showToast('Enter a valid goal number!', 'error');
        return;
    }
    localStorage.setItem('daily_goal', val);
    input.value = '';
    updateDailyGoal();
    showToast(`Goal set: ${val} reps today! 🎯`);
};

function updateDailyGoal() {
    const goal = parseInt(localStorage.getItem('daily_goal') || '0');
    const goalTarget = document.getElementById('goal-target');
    const goalCurrent = document.getElementById('goal-current');
    const goalPercent = document.getElementById('goal-percent');
    const goalRing = document.getElementById('goal-ring');

    if (!goalTarget || !goalCurrent) return;

    // Calculate current total reps
    let currentReps = 0;
    if (appState) {
        const exercises = getExerciseConfig();
        Object.keys(appState).forEach(k => {
            if (k.startsWith('hour_')) {
                Object.entries(exercises).forEach(([exKey, ex]) => {
                    const arr = appState[k]?.[exKey] || [];
                    const completed = arr.filter(Boolean).length;
                    currentReps += completed * (appState.settings?.[exKey] || ex.defaultReps || 10);
                });
            }
        });
    }

    goalTarget.textContent = `${goal} reps`;
    goalCurrent.textContent = currentReps;

    const pct = goal > 0 ? Math.min(100, Math.round((currentReps / goal) * 100)) : 0;
    goalPercent.textContent = `${pct}%`;

    // Update ring
    const circumference = 2 * Math.PI * 40; // r=40
    const offset = circumference * (1 - pct / 100);
    goalRing.style.strokeDashoffset = offset;

    // Change ring color when goal reached
    if (pct >= 100) {
        goalRing.style.stroke = '#10b981'; // emerald
        goalPercent.className = 'font-display text-lg font-black text-emerald-400';
    } else {
        goalRing.style.stroke = '#6366f1'; // indigo
        goalPercent.className = 'font-display text-lg font-black text-indigo-400';
    }
}

// ============================================
// MOTIVATIONAL QUOTES
// ============================================

const QUOTES = [
    { text: "The only bad workout is the one that didn't happen.", author: "Unknown" },
    { text: "No pain, no gain.", author: "Benjamin Franklin" },
    { text: "Your body can stand almost anything. It's your mind that you have to convince.", author: "Unknown" },
    { text: "The pain you feel today will be the strength you feel tomorrow.", author: "Arnold Schwarzenegger" },
    { text: "Don't count the days, make the days count.", author: "Muhammad Ali" },
    { text: "Success isn't always about greatness. It's about consistency.", author: "Dwayne Johnson" },
    { text: "The secret of getting ahead is getting started.", author: "Mark Twain" },
    { text: "Take care of your body. It's the only place you have to live.", author: "Jim Rohn" },
    { text: "Strength does not come from physical capacity. It comes from an indomitable will.", author: "Mahatma Gandhi" },
    { text: "The difference between try and triumph is just a little umph!", author: "Marvin Phillips" },
    { text: "Motivation gets you going, but discipline keeps you growing.", author: "John C. Maxwell" },
    { text: "It never gets easier. You just get stronger.", author: "Unknown" },
    { text: "Sweat is fat crying.", author: "Unknown" },
    { text: "The body achieves what the mind believes.", author: "Unknown" },
    { text: "Push yourself because no one else is going to do it for you.", author: "Unknown" },
    { text: "Fall in love with taking care of yourself.", author: "Unknown" },
    { text: "A one-hour workout is 4% of your day. No excuses.", author: "Unknown" },
    { text: "Sore today, strong tomorrow.", author: "Unknown" },
    { text: "What seems impossible today will one day become your warm-up.", author: "Unknown" },
    { text: "Don't wish for it, work for it.", author: "Unknown" },
    { text: "Champions keep playing until they get it right.", author: "Billie Jean King" },
    { text: "You don't have to be extreme, just consistent.", author: "Unknown" },
    { text: "Fitness is not about being better than someone else. It's about being better than you used to be.", author: "Khloe Kardashian" },
    { text: "The clock is ticking. Are you becoming the person you want to be?", author: "Greg Plitt" },
    { text: "Once you learn to quit, it becomes a habit.", author: "Vince Lombardi" },
    { text: "Exercise is king. Nutrition is queen. Put them together and you've got a kingdom.", author: "Jack LaLanne" },
    { text: "A year from now you'll wish you had started today.", author: "Karen Lamb" },
    { text: "Dead last finish is greater than did not finish, which trumps did not start.", author: "Unknown" },
    { text: "If it doesn't challenge you, it doesn't change you.", author: "Fred DeVito" },
    { text: "We are what we repeatedly do. Excellence is not an act but a habit.", author: "Aristotle" },
];

function setDailyQuote() {
    // Use the date as seed for consistent daily quote
    const today = new Date().toDateString();
    const seed = today.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    const idx = seed % QUOTES.length;
    displayQuote(QUOTES[idx]);
}

window.refreshQuote = function () {
    const idx = Math.floor(Math.random() * QUOTES.length);
    displayQuote(QUOTES[idx]);
};

function displayQuote(q) {
    const quoteEl = document.getElementById('daily-quote');
    const authorEl = document.getElementById('daily-quote-author');
    if (quoteEl) quoteEl.textContent = `"${q.text}"`;
    if (authorEl) authorEl.textContent = `— ${q.author}`;
}

// ============================================
// WEEKLY CHART
// ============================================

async function updateWeeklyChart() {
    const chartContainer = document.getElementById('weekly-chart');
    const weeklyTotalEl = document.getElementById('weekly-total');
    if (!chartContainer) return;

    try {
        const res = await fetch(`/api/sync?action=list&userId=${userId}`);
        if (!res.ok) return;
        const data = await res.json();
        const history = data.history || [];

        // Get this week's dates (Mon-Sun)
        const now = new Date();
        const dayOfWeek = now.getDay(); // 0=Sun
        const monday = new Date(now);
        monday.setDate(now.getDate() - ((dayOfWeek + 6) % 7));
        monday.setHours(0, 0, 0, 0);

        const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        const weekData = [];
        let weekTotalReps = 0;

        for (let i = 0; i < 7; i++) {
            const d = new Date(monday);
            d.setDate(monday.getDate() + i);
            const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

            let total = 0, completed = 0, dayReps = 0;
            const dayEntry = history.find(h => h.dateStr === dateStr);

            if (dayEntry && dayEntry.data) {
                Object.keys(dayEntry.data).forEach(k => {
                    if (k.startsWith('hour_')) {
                        Object.keys(dayEntry.data[k]).forEach(ex => {
                            if (ex === 'custom') return;
                            const arr = dayEntry.data[k][ex] || [];
                            if (Array.isArray(arr)) {
                                total += arr.length;
                                const done = arr.filter(Boolean).length;
                                completed += done;
                                const mult = dayEntry.data.settings?.[ex] || 10;
                                dayReps += done * mult;
                            }
                        });
                    }
                });
            }

            // Check today's local state
            if (dateStr === formatDateKey(now) && appState) {
                total = 0; completed = 0; dayReps = 0;
                const exercises = getExerciseConfig();
                Object.keys(appState).forEach(k => {
                    if (k.startsWith('hour_')) {
                        Object.entries(exercises).forEach(([exKey, ex]) => {
                            const arr = appState[k]?.[exKey] || [];
                            total += arr.length;
                            const done = arr.filter(Boolean).length;
                            completed += done;
                            dayReps += done * (appState.settings?.[exKey] || ex.defaultReps || 10);
                        });
                    }
                });
            }

            const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
            weekData.push({ day: days[i], pct, reps: dayReps, isToday: dateStr === formatDateKey(now) });
            weekTotalReps += dayReps;
        }

        // Render chart
        chartContainer.innerHTML = '';
        weekData.forEach(d => {
            const col = document.createElement('div');
            col.className = 'flex-1 flex flex-col items-center gap-1';
            const height = Math.max(4, d.pct);
            const bgColor = d.pct >= 100 ? 'bg-emerald-500' : d.pct > 0 ? 'bg-indigo-500' : 'bg-gray-800';
            const textColor = d.isToday ? 'text-indigo-400 font-bold' : 'text-gray-600';
            col.innerHTML = `
                <div class="relative w-full flex flex-col justify-end" style="height: 100px">
                    <div class="w-full ${bgColor} rounded-t-lg transition-all duration-500 relative group" style="height: ${height}%">
                        <div class="absolute -top-6 left-1/2 -translate-x-1/2 text-[10px] text-gray-400 opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
                            ${d.pct}% · ${d.reps}r
                        </div>
                    </div>
                </div>
                <span class="text-[10px] ${textColor}">${d.day}</span>
            `;
            chartContainer.appendChild(col);
        });

        if (weeklyTotalEl) {
            weeklyTotalEl.innerHTML = `
                <div class="text-xs text-gray-500 uppercase tracking-wider font-bold">Week Total</div>
                <div class="font-display font-bold text-lg text-indigo-400">${weekTotalReps.toLocaleString()} <span class="text-xs text-gray-500">reps</span></div>
            `;
        }
    } catch (e) {
        console.warn('Weekly chart error:', e);
    }
}

// ============================================
// ACHIEVEMENTS & BADGES
// ============================================

const ACHIEVEMENTS = [
    { id: 'first_set', name: 'First Rep', icon: '🌱', desc: 'Complete your first set', check: (s) => s.totalCompleted >= 1 },
    { id: 'ten_sets', name: '10 Sets Down', icon: '🔥', desc: 'Complete 10 sets total', check: (s) => s.totalCompleted >= 10 },
    { id: 'fifty_sets', name: 'Half Century', icon: '💪', desc: 'Complete 50 sets total', check: (s) => s.totalCompleted >= 50 },
    { id: 'hundred_reps', name: 'Century Club', icon: '💯', desc: 'Do 100 reps in a day', check: (s) => s.todayReps >= 100 },
    { id: 'five_hundred_reps', name: 'Rep Machine', icon: '🏋️', desc: 'Do 500 reps in a day', check: (s) => s.todayReps >= 500 },
    { id: 'streak_3', name: 'Hat Trick', icon: '🎩', desc: '3-day workout streak', check: (s) => s.streak >= 3 },
    { id: 'streak_7', name: 'Iron Week', icon: '🗓️', desc: '7-day workout streak', check: (s) => s.streak >= 7 },
    { id: 'streak_30', name: 'Monthly Beast', icon: '👑', desc: '30-day workout streak', check: (s) => s.streak >= 30 },
    { id: 'full_hour', name: 'Hour Crusher', icon: '⏰', desc: 'Complete 100% of an hour', check: (s) => s.hasFullHour },
    { id: 'full_day', name: 'Perfect Day', icon: '⭐', desc: '100% completion in a day', check: (s) => s.dayPercent >= 100 },
    { id: 'goal_hit', name: 'Goal Getter', icon: '🎯', desc: 'Hit your daily goal', check: (s) => s.goalHit },
    { id: 'early_bird', name: 'Early Bird', icon: '🌅', desc: 'Complete a set before 7 AM', check: (s) => s.earlyBird },
];

function updateAchievements() {
    const grid = document.getElementById('achievements-grid');
    const badgesUnlocked = document.getElementById('badges-unlocked');
    const badgesTotal = document.getElementById('badges-total');
    if (!grid) return;

    // Build current stats
    const stats = computeAchievementStats();
    const unlocked = JSON.parse(localStorage.getItem(`${userId}_achievements`) || '{}');

    // Check each achievement
    let unlockedCount = 0;
    ACHIEVEMENTS.forEach(a => {
        if (!unlocked[a.id] && a.check(stats)) {
            unlocked[a.id] = { unlockedAt: new Date().toISOString() };
            showToast(`🏆 Achievement unlocked: ${a.name}!`, 'success');
        }
        if (unlocked[a.id]) unlockedCount++;
    });

    localStorage.setItem(`${userId}_achievements`, JSON.stringify(unlocked));

    if (badgesUnlocked) badgesUnlocked.textContent = unlockedCount;
    if (badgesTotal) badgesTotal.textContent = ACHIEVEMENTS.length;

    // Render
    grid.innerHTML = '';
    ACHIEVEMENTS.forEach(a => {
        const isUnlocked = !!unlocked[a.id];
        const card = document.createElement('div');
        card.className = `p-3 rounded-xl border text-center transition-all ${isUnlocked ? 'bg-gray-800/50 border-amber-500/30' : 'bg-gray-900/30 border-gray-800 opacity-40'}`;
        card.innerHTML = `
            <div class="text-2xl mb-1 ${isUnlocked ? '' : 'grayscale'}">${a.icon}</div>
            <div class="text-xs font-bold ${isUnlocked ? 'text-amber-400' : 'text-gray-500'}">${a.name}</div>
            <div class="text-[10px] text-gray-500 mt-0.5">${a.desc}</div>
        `;
        grid.appendChild(card);
    });
}

function computeAchievementStats() {
    let totalCompleted = 0, todayReps = 0, dayTotal = 0, dayCompleted = 0;
    let hasFullHour = false, earlyBird = false, goalHit = false;

    if (appState) {
        const exercises = getExerciseConfig();
        Object.keys(appState).forEach(k => {
            if (k.startsWith('hour_')) {
                const hourNum = parseInt(k.replace('hour_', ''));
                let hourTotal = 0, hourDone = 0;

                Object.entries(exercises).forEach(([exKey, ex]) => {
                    const arr = appState[k]?.[exKey] || [];
                    const done = arr.filter(Boolean).length;
                    totalCompleted += done;
                    hourTotal += arr.length;
                    hourDone += done;
                    todayReps += done * (appState.settings?.[exKey] || ex.defaultReps || 10);
                    dayTotal += arr.length;
                    dayCompleted += done;

                    if (done > 0 && hourNum < 7) earlyBird = true;
                });

                if (hourTotal > 0 && hourTotal === hourDone) hasFullHour = true;
            }
        });
    }

    const dayPercent = dayTotal > 0 ? Math.round((dayCompleted / dayTotal) * 100) : 0;
    const goal = parseInt(localStorage.getItem('daily_goal') || '0');
    if (goal > 0 && todayReps >= goal) goalHit = true;

    return { totalCompleted, todayReps, streak: streakCount, hasFullHour, dayPercent, goalHit, earlyBird };
}

// ============================================
// PERSONAL RECORDS
// ============================================

function updatePersonalRecords() {
    const grid = document.getElementById('records-grid');
    if (!grid || !appState) return;

    const records = JSON.parse(localStorage.getItem(`${userId}_records`) || '{}');
    const exercises = getExerciseConfig();
    let updated = false;

    // Calculate today's reps per exercise
    const todayPerExercise = {};
    Object.keys(appState).forEach(k => {
        if (k.startsWith('hour_')) {
            Object.entries(exercises).forEach(([exKey, ex]) => {
                const arr = appState[k]?.[exKey] || [];
                const done = arr.filter(Boolean).length;
                const reps = done * (appState.settings?.[exKey] || ex.defaultReps || 10);
                todayPerExercise[exKey] = (todayPerExercise[exKey] || 0) + reps;
            });
        }
    });

    // Check for new records
    Object.entries(todayPerExercise).forEach(([exKey, reps]) => {
        if (!records[exKey] || reps > records[exKey].value) {
            records[exKey] = { value: reps, date: new Date().toISOString().split('T')[0] };
            updated = true;
        }
    });

    if (updated) localStorage.setItem(`${userId}_records`, JSON.stringify(records));

    // Render
    const entries = Object.entries(records);
    if (entries.length === 0) {
        grid.innerHTML = '<div class="text-center text-gray-600 text-xs italic p-4 col-span-full">Complete workouts to track records!</div>';
        return;
    }

    grid.innerHTML = '';
    entries.forEach(([exKey, rec]) => {
        const exConfig = exercises[exKey];
        const name = exConfig ? exConfig.name : exKey.charAt(0).toUpperCase() + exKey.slice(1);
        const card = document.createElement('div');
        card.className = 'bg-gray-900/50 rounded-xl p-3 border border-gray-800 text-center';
        card.innerHTML = `
            <div class="text-[10px] text-gray-500 uppercase tracking-wider font-bold mb-1">${name}</div>
            <div class="font-display text-xl font-bold text-amber-400">${rec.value}</div>
            <div class="text-[10px] text-gray-600 mt-0.5">reps · ${rec.date}</div>
        `;
        grid.appendChild(card);
    });
}

// ============================================
// EXPORT HISTORY (CSV)
// ============================================

window.exportHistory = async function () {
    showToast('Generating export...');
    try {
        const res = await fetch(`/api/sync?action=list&userId=${userId}`);
        if (!res.ok) throw new Error('Failed');
        const data = await res.json();
        const history = data.history || [];

        if (history.length === 0) {
            showToast('No history to export.', 'error');
            return;
        }

        // Build CSV
        const exercises = getExerciseConfig();
        const exKeys = Object.keys(exercises);
        let csv = 'Date,' + exKeys.map(k => exercises[k].name).join(',') + ',Total Reps,Completion %\n';

        history.sort((a, b) => a.dateStr.localeCompare(b.dateStr));

        history.forEach(day => {
            const state = day.data;
            if (!state) return;
            let total = 0, completed = 0;
            const exReps = {};

            Object.keys(state).forEach(k => {
                if (k.startsWith('hour_')) {
                    exKeys.forEach(ex => {
                        const arr = state[k]?.[ex] || [];
                        if (Array.isArray(arr)) {
                            total += arr.length;
                            const done = arr.filter(Boolean).length;
                            completed += done;
                            const mult = state.settings?.[ex] || 10;
                            exReps[ex] = (exReps[ex] || 0) + done * mult;
                        }
                    });
                }
            });

            const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
            const totalReps = Object.values(exReps).reduce((a, b) => a + b, 0);
            csv += `${day.dateStr},${exKeys.map(k => exReps[k] || 0).join(',')},${totalReps},${pct}%\n`;
        });

        // Download
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `hourly-grind-export-${new Date().toISOString().split('T')[0]}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Export downloaded! 📥');
    } catch (e) {
        console.error('Export error:', e);
        showToast('Export failed.', 'error');
    }
};

// ============================================
// POST-RENDER HOOKS (called after renderApp)
// ============================================

// Patch renderApp to trigger secondary updates
const _originalRenderApp = renderApp;
renderApp = function () {
    _originalRenderApp();
    // Secondary updates after render
    setTimeout(() => {
        updateDailyGoal();
        updateAchievements();
        updatePersonalRecords();
    }, 100);
};

// One-time init for features that need it
document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
        setDailyQuote();
    }, 500);
});

// Update weekly chart after finalize
const _originalFinalizeInit = finalizeInit;
finalizeInit = async function () {
    await _originalFinalizeInit();
    updateWeeklyChart();
    updateDailyGoal();
    updateAchievements();
    updatePersonalRecords();
    setDailyQuote();
    initNotifications();
    checkProgressiveOverload();
};

// ============================================
// HOURLY NOTIFICATIONS
// ============================================

let notifCheckInterval = null;
let lastNotifHour = -1;

function initNotifications() {
    const enabled = localStorage.getItem('notif_enabled') === 'true';
    updateNotifToggleUI(enabled);

    if (enabled && 'Notification' in window && Notification.permission === 'granted') {
        startNotifChecker();
    }
}

window.toggleNotifications = async function () {
    const currently = localStorage.getItem('notif_enabled') === 'true';

    if (!currently) {
        // Enable
        if (!('Notification' in window)) {
            showToast('Notifications not supported in this browser.', 'error');
            return;
        }

        const permission = await Notification.requestPermission();
        if (permission === 'granted') {
            localStorage.setItem('notif_enabled', 'true');
            updateNotifToggleUI(true);
            startNotifChecker();
            showToast('Hourly reminders enabled! 🔔');
        } else {
            showToast('Notification permission denied.', 'error');
            const statusEl = document.getElementById('notif-status');
            if (statusEl) statusEl.textContent = 'Permission denied. Enable in browser settings.';
        }
    } else {
        // Disable
        localStorage.setItem('notif_enabled', 'false');
        updateNotifToggleUI(false);
        stopNotifChecker();
        showToast('Reminders disabled.');
    }
};

function updateNotifToggleUI(enabled) {
    const toggle = document.getElementById('notif-toggle');
    const dot = document.getElementById('notif-toggle-dot');
    const statusEl = document.getElementById('notif-status');

    if (!toggle) return;

    if (enabled) {
        toggle.className = toggle.className.replace('bg-gray-700', 'bg-indigo-600');
        toggle.setAttribute('aria-checked', 'true');
        if (dot) dot.className = dot.className.replace('translate-x-1', 'translate-x-6');
        if (statusEl) statusEl.textContent = 'Active — you\'ll get a reminder each workout hour';
    } else {
        toggle.className = toggle.className.replace('bg-indigo-600', 'bg-gray-700');
        toggle.setAttribute('aria-checked', 'false');
        if (dot) dot.className = dot.className.replace('translate-x-6', 'translate-x-1');
        if (statusEl) statusEl.textContent = '';
    }
}

function startNotifChecker() {
    if (notifCheckInterval) return;
    lastNotifHour = new Date().getHours();

    notifCheckInterval = setInterval(() => {
        const now = new Date();
        const currentHour = now.getHours();

        // Fire at the top of each new hour
        if (currentHour !== lastNotifHour) {
            lastNotifHour = currentHour;

            // Check if this hour is an active workout hour
            if (appState && appState.settings) {
                const start = appState.settings.startHour || 9;
                const end = appState.settings.endHour || 17;

                if (currentHour >= start && currentHour < end) {
                    sendWorkoutNotification(currentHour);
                }
            }
        }
    }, 30000); // Check every 30 seconds
}

function stopNotifChecker() {
    if (notifCheckInterval) {
        clearInterval(notifCheckInterval);
        notifCheckInterval = null;
    }
}

function sendWorkoutNotification(hour) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;

    const exercises = getExerciseConfig();
    const exNames = Object.values(exercises).map(e => e.name).join(', ');
    const hourLabel = hour > 12 ? `${hour - 12}:00 PM` : hour === 0 ? '12:00 AM' : `${hour}:00 AM`;

    const messages = [
        `⏰ ${hourLabel} — Time for your sets! ${exNames}`,
        `💪 Hour ${hour} — Let's crush those reps!`,
        `🔥 ${hourLabel} grind time! Don't skip this hour.`,
        `🏋️ Workout alert: Your ${hourLabel} sets are waiting!`,
        `⚡ ${hourLabel} — Keep the streak alive! Get those reps in.`,
    ];

    const msg = messages[Math.floor(Math.random() * messages.length)];

    try {
        new Notification('Hourly Grind 💪', {
            body: msg,
            icon: '/icon-512.png',
            badge: '/icon-512.png',
            tag: `hourly-${hour}`,
            renotify: true,
        });
    } catch (e) {
        console.warn('Notification error:', e);
    }
}

// ============================================
// PROGRESSIVE OVERLOAD
// ============================================

let overloadSuggestions = [];

async function checkProgressiveOverload() {
    try {
        const res = await fetch(`/api/sync?action=list&userId=${userId}`);
        if (!res.ok) return;
        const data = await res.json();
        const history = data.history || [];
        if (history.length < 3) return; // Need at least 3 days of data

        const exercises = getExerciseConfig();
        const exerciseStats = {};

        // Analyze last 7 days
        const recent = history.slice(-7);

        Object.keys(exercises).forEach(exKey => {
            let totalSets = 0, completedSets = 0;

            recent.forEach(day => {
                if (!day.data) return;
                Object.keys(day.data).forEach(k => {
                    if (k.startsWith('hour_')) {
                        const arr = day.data[k]?.[exKey] || [];
                        if (Array.isArray(arr)) {
                            totalSets += arr.length;
                            completedSets += arr.filter(Boolean).length;
                        }
                    }
                });
            });

            const rate = totalSets > 0 ? completedSets / totalSets : 0;
            exerciseStats[exKey] = { rate, totalSets, completedSets };
        });

        // Generate suggestions for exercises with >80% completion
        overloadSuggestions = [];
        Object.entries(exerciseStats).forEach(([exKey, stats]) => {
            if (stats.rate >= 0.8 && stats.totalSets >= 10) {
                const ex = exercises[exKey];
                const currentReps = appState?.settings?.[exKey] || ex.defaultReps || 10;
                const increase = stats.rate >= 0.95 ? Math.ceil(currentReps * 0.2) : Math.ceil(currentReps * 0.1);
                const newReps = currentReps + increase;

                overloadSuggestions.push({
                    key: exKey,
                    name: ex.name,
                    currentReps,
                    newReps,
                    rate: Math.round(stats.rate * 100),
                });
            }
        });

        // Store last check date
        localStorage.setItem(`${userId}_overload_checked`, new Date().toDateString());
    } catch (e) {
        console.warn('Progressive overload check error:', e);
    }
}

function showOverloadSuggestions() {
    const section = document.getElementById('overload-section');
    const container = document.getElementById('overload-suggestions');
    if (!section || !container) return;

    if (overloadSuggestions.length === 0) {
        section.classList.add('hidden');
        return;
    }

    // Don't show if already dismissed today
    const dismissed = localStorage.getItem(`${userId}_overload_dismissed`);
    if (dismissed === new Date().toDateString()) {
        section.classList.add('hidden');
        return;
    }

    section.classList.remove('hidden');
    container.innerHTML = '';

    overloadSuggestions.forEach(s => {
        const div = document.createElement('div');
        div.className = 'flex items-center justify-between bg-gray-900/50 rounded-lg p-3 border border-gray-800';
        div.innerHTML = `
            <div>
                <span class="text-sm font-medium text-gray-300">${s.name}</span>
                <span class="text-xs text-gray-500 ml-2">(${s.rate}% completion)</span>
            </div>
            <div class="text-sm">
                <span class="text-gray-500">${s.currentReps}</span>
                <span class="text-amber-400 mx-1">→</span>
                <span class="text-amber-400 font-bold">${s.newReps}</span>
                <span class="text-xs text-gray-500 ml-1">reps</span>
            </div>
        `;
        container.appendChild(div);
    });
}

window.applyOverload = function () {
    if (!appState || overloadSuggestions.length === 0) return;

    overloadSuggestions.forEach(s => {
        if (appState.settings) {
            appState.settings[s.key] = s.newReps;
        }
        // Update exercise config too
        if (appState.settings?.exercises?.[s.key]) {
            appState.settings.exercises[s.key].defaultReps = s.newReps;
        }
    });

    saveLocal();
    triggerSync();

    const section = document.getElementById('overload-section');
    if (section) section.classList.add('hidden');

    showToast(`Progressive overload applied! 📈 Reps increased for ${overloadSuggestions.length} exercise(s).`);
    overloadSuggestions = [];

    // Rebuild the app with new settings
    renderApp();
};

window.dismissOverload = function () {
    localStorage.setItem(`${userId}_overload_dismissed`, new Date().toDateString());
    const section = document.getElementById('overload-section');
    if (section) section.classList.add('hidden');
    showToast('Overload skipped for today.');
};

// Hook into settings modal open to show overload suggestions
const _originalToggleSettings = window.toggleSettings;
window.toggleSettings = function () {
    _originalToggleSettings();
    // After the modal opens, show overload suggestions
    setTimeout(() => {
        showOverloadSuggestions();
    }, 300);
};

// ============================================
// FLOATING TIMER FAB
// ============================================

window.toggleTimerPopup = function () {
    const popup = document.getElementById('timer-popup');
    if (!popup) return;
    popup.classList.toggle('hidden');
};

// Close timer popup when clicking outside
document.addEventListener('click', (e) => {
    const fab = document.getElementById('timer-fab');
    const popup = document.getElementById('timer-popup');
    if (fab && popup && !fab.contains(e.target)) {
        popup.classList.add('hidden');
    }
});

// Update FAB to show countdown when timer is running
const _origUpdateTimerDisplay = updateTimerDisplay;
updateTimerDisplay = function () {
    _origUpdateTimerDisplay();

    const fabIcon = document.getElementById('timer-fab-icon');
    const fabCountdown = document.getElementById('timer-fab-countdown');

    if (fabIcon && fabCountdown) {
        if (timerRunning && timerRemaining > 0) {
            fabIcon.classList.add('hidden');
            fabCountdown.classList.remove('hidden');
            const mins = Math.floor(timerRemaining / 60);
            const secs = timerRemaining % 60;
            fabCountdown.textContent = mins > 0 ? `${mins}:${secs.toString().padStart(2, '0')}` : `${secs}`;
        } else {
            fabIcon.classList.remove('hidden');
            fabCountdown.classList.add('hidden');
        }
    }
};

// ============================================
// CLEAR ALL DATA
// ============================================

window.clearAllData = async function () {
    if (!confirm('⚠️ This will permanently delete ALL your workout data, settings, achievements, and records. You will see the setup screen again.\n\nAre you sure?')) {
        return;
    }

    // Delete mapping from backend so same email triggers full onboarding again
    if (userIdentifier) {
        try {
            await fetch('/api/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'deleteAccount', identifier: userIdentifier }),
            });
        } catch (e) {
            console.error('Failed to delete backend mapping', e);
        }
    }

    // Clear all localStorage
    localStorage.clear();

    // Unregister service worker and clear caches
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations().then(regs => {
            regs.forEach(reg => reg.unregister());
        });
    }
    if ('caches' in window) {
        caches.keys().then(names => {
            names.forEach(name => caches.delete(name));
        });
    }

    showToast('All data cleared. Restarting...');

    setTimeout(() => {
        window.location.reload();
    }, 500);
};


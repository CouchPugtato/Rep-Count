(() => {
    const store = window.RepStorage;
    if (!store) return;
    let selectedRecovery = null;

    function time(value) {
        return value ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'None yet';
    }

    window.renderStorageSummary = function() {
        const status = store.status;
        const warning = status.error || status.recoveryError;
        return `<div class="storage-summary ${warning ? 'storage-warning' : ''}" role="status" aria-live="polite"><div><strong>${escapeHtml(status.local)}</strong><span>${escapeHtml(status.recoveryError ? 'Recovery copy failed' : status.recoveryAt ? `On-device copy: ${time(status.recoveryAt)}` : 'On-device recovery: pending')}</span>${status.error ? `<span>${escapeHtml(status.error)}</span>` : ''}</div><button onclick="showStorageDetails()">Storage</button></div>`;
    };

    store.subscribe(() => {
        document.querySelectorAll('.storage-summary').forEach(node => { node.outerHTML = window.renderStorageSummary(); });
    });

    window.showStorageDetails = async function() {
        await store.ready;
        let copies = [];
        let recoveryError = '';
        try { copies = await store.snapshots(); }
        catch { recoveryError = 'Recovery copies could not be read.'; }
        const status = store.status;
        showModal(`<h2>Storage & recovery</h2><dl class="storage-details"><div><dt>Local save</dt><dd>${escapeHtml(status.local)} · ${escapeHtml(status.backend)}</dd></div><div><dt>Last successful save</dt><dd>${time(status.savedAt)}</dd></div><div><dt>Storage protection</dt><dd>${escapeHtml(status.persistence)}</dd></div><div><dt>On-device recovery</dt><dd>${time(status.recoveryAt)}</dd></div><div><dt>External backup</dt><dd>Deferred · not connected</dd></div><div><dt>Last manual export</dt><dd>${state.lastBackupAt ? escapeHtml(formatBackupDate(state.lastBackupAt)) : 'None yet'}</dd></div></dl>${status.error || status.recoveryError || recoveryError ? `<p class="storage-error">${escapeHtml(status.error || status.recoveryError || recoveryError)}</p>` : ''}<p>Up to 5 recovery copies are kept on this device after workout-history changes, once daily when saving, and before a restore. Clearing app data or losing this phone also loses these copies.</p><div class="storage-actions"><button class="button soft" onclick="requestStorageProtection()">Request protection</button><button class="button soft" onclick="retryLocalSave()">Retry save</button><button class="button soft" onclick="createRecoveryCopy()">Create recovery copy</button><button class="button outline" onclick="backupData()">Export to Files</button></div><h3 class="recovery-heading">Recovery copies</h3><div class="recovery-list">${copies.length ? copies.map(copy => `<div><span><strong>${escapeHtml(copy.label)}</strong><small>${time(copy.createdAt)} · ${copy.data.workouts?.length || 0} activities</small></span><button class="sub-button" onclick="previewRecovery('${copy.id}')">Review</button></div>`).join('') : '<p>No recovery copies yet.</p>'}</div>`);
    };

    window.requestStorageProtection = async function() {
        await store.checkPersistence();
        showStorageDetails();
    };

    window.retryLocalSave = async function() {
        if (store.blocked) return toast('Review a recovery copy or import a backup first.');
        await store.saveState(state);
        await store.saveSession(session);
        showStorageDetails();
    };

    window.createRecoveryCopy = async function() {
        if (store.blocked) return toast('Review an existing recovery copy first.');
        const saved = await store.createSnapshot('Manual recovery copy');
        if (!saved) toast('Recovery copy failed. Export to Files instead.');
        showStorageDetails();
    };

    window.previewRecovery = async function(id) {
        try {
            selectedRecovery = (await store.snapshots()).find(copy => copy.id === id);
            if (!selectedRecovery) return toast('This recovery copy is no longer available.');
            // Validate before offering the destructive action.
            normalizeBackupState(selectedRecovery.data);
            showModal(`<h2>Restore recovery copy?</h2><p>${time(selectedRecovery.createdAt)} · ${selectedRecovery.data.workouts.length} activities. This replaces the current local data and unfinished workout. A recovery copy of the current data will be saved first.</p><div class="modal-actions"><button class="button soft" onclick="showStorageDetails()">Cancel</button><button class="button danger" onclick="restoreRecoveryCopy()">Restore copy</button></div>`);
        } catch { selectedRecovery = null; toast('This recovery copy could not be read.'); }
    };

    window.restoreRecoveryCopy = async function() {
        if (!selectedRecovery) return;
        const selected = selectedRecovery;
        selectedRecovery = null;
        const restored = normalizeBackupState(selected.data, true);
        if (store.data && !store.blocked && !await store.createSnapshot('Before restoring a recovery copy')) return toast('Recovery copy failed. Current data was not replaced.');
        if (!await store.replace(restored, selected.session || null)) return toast('Restore failed. Current data was not replaced.');
        location.reload();
    };
})();

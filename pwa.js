(() => {
    if (!('serviceWorker' in navigator) || !window.isSecureContext || location.protocol === 'file:') return;

    function hasActiveWorkout() {
        if (window.RepStorage?.pending || window.RepStorage?.activeSession) return true;
        if (typeof session !== 'undefined' && session) return true;
        try {
            return Boolean(localStorage.getItem('rep-count-coach-v3-active-session'));
        } catch (error) {
            // Defer updates if the saved session cannot be checked.
            return true;
        }
    }

    let refreshOnChange = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshOnChange && !hasActiveWorkout()) location.reload();
        refreshOnChange = true;
    });

    window.addEventListener('load', async () => {
        try {
            if (window.RepStorage) await window.RepStorage.ready;
            const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
            let updateButton = null;
            function offerUpdate() {
                if (!registration.waiting || hasActiveWorkout()) {
                    updateButton?.remove();
                    updateButton = null;
                    return;
                }
                if (updateButton) return;
                updateButton = document.createElement('button');
                updateButton.className = 'pwa-update';
                updateButton.textContent = 'Update app';
                updateButton.addEventListener('click', () => {
                    if (hasActiveWorkout()) return offerUpdate();
                    registration.waiting?.postMessage({ type: 'ACTIVATE_UPDATE' });
                    updateButton.disabled = true;
                });
                document.body.appendChild(updateButton);
            }
            offerUpdate();
            registration.addEventListener('updatefound', () => {
                const installing = registration.installing;
                installing?.addEventListener('statechange', () => {
                    if (installing.state === 'installed') offerUpdate();
                });
            });
            window.setInterval(offerUpdate, 15000);
            document.addEventListener('visibilitychange', () => {
                if (!document.hidden) {
                    offerUpdate();
                    registration.update().catch(() => {});
                }
            });
        } catch (error) {
            // The online app remains usable if installation is unavailable or offline.
            console.warn('Offline setup unavailable:', error);
        }
    });
})();

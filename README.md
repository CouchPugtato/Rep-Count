# Rep Count

For tracking my personal workout.

Install on iPhone: open the deployed GitHub Pages URL in Safari, choose Share → Add to Home Screen, and enable Open as Web App if offered. Open it once online and let the offline files finish downloading before relying on offline access. The workout UI, timers, logs, graphs, and seven Form-popup GIFs work offline; external fonts and linked videos may need a connection. The GIFs add about 16 MB to the initial cache. Barbell examples and variation differences are labelled, and reduced-motion settings keep demonstrations hidden until requested.

Export a JSON backup before switching from Chrome, then restore it in the Home Screen app. Browser/app storage can be separate. Home Screen installation does not add closed-app timer alerts.

Updates download in the background. When a new release is ready and no workout or local save is active, tap **Update app** to reload it. All asset URLs and the service worker scope are relative, so both root hosting and a GitHub Pages repository path work. The service worker caches application files only.

Workout records, settings, and unfinished sessions are saved transactionally in IndexedDB. Existing local-storage data migrates automatically; the original is removed only after the migration and a recovery copy succeed. If IndexedDB is unavailable, the app uses a labelled local-storage fallback. The save indicator reports failures, and **Storage & recovery** shows whether the browser granted persistent storage. Persistence protects against automatic eviction, not deliberate deletion or device loss.

The app automatically keeps the latest five on-device recovery copies after workout-history changes and once daily when saving. Restore actions create a copy of the current data first. These copies share the app's device storage, so they are not external backups. External automatic backup is deferred; **External backup: Deferred · not connected** is shown explicitly. Export to Files/iCloud remains available.

Development: serve this directory over localhost (for example, `npx --yes http-server . -c-1`). Service workers require HTTPS or localhost and do not run from `file://`. Run checks with `node --test tests/*.test.cjs`. Regenerate PNG icons on Windows with `pwsh -File scripts/generate-icons.ps1`.

Run `node tests/browser-storage.cjs` for the real-browser migration, offline reload, recovery, save-failure, and stale-window checks on Windows with Edge installed. `REP_COUNT_BROWSER` can point to another Chromium executable. The check uses an isolated temporary browser profile and synthetic data.

For releases, increment `RELEASE` in `sw.js` and update the asset query versions in both `sw.js` and `index.html` together. Keep all required files in the deployment; incomplete downloads leave the previous worker active.

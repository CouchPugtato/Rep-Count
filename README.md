# Rep Count

For tracking my personal workout.

Install on iPhone: open the deployed GitHub Pages URL in Safari, choose Share → Add to Home Screen, and enable Open as Web App if offered. Open it once online and let the offline files finish downloading before relying on offline access. The workout UI, timers, logs, and graphs work offline; external fonts and linked videos may need a connection.

Export a JSON backup before switching from Chrome, then restore it in the Home Screen app. Browser/app storage can be separate. Home Screen installation does not add closed-app timer alerts.

Updates download in the background. When a new release is ready and no workout is active, tap **Update app** to reload it. All asset URLs and the service worker scope are relative, so both root hosting and a GitHub Pages repository path work. The service worker caches application files only; workout data stays in local storage and JSON backups.

Development: serve this directory over localhost (for example, `npx --yes http-server . -c-1`). Service workers require HTTPS or localhost and do not run from `file://`. Run checks with `node --test tests/*.test.cjs`. Regenerate PNG icons on Windows with `pwsh -File scripts/generate-icons.ps1`.

For releases, increment `RELEASE` in `sw.js` and update the asset query versions in both `sw.js` and `index.html` together. Keep all required files in the deployment; incomplete downloads leave the previous worker active.

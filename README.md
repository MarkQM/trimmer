# Trimmer

A minimal, frame-accurate video trimmer: open, play, cut, export MP4.

- Start: double-click `Trimmer.cmd`, or drop a video onto it. (`npm start` also works.)
- Other PCs: run `dist/Trimmer-Setup-1.0.0.exe`; nothing else is needed.
- Rebuild the installer: `npm run build:installer` (needs NSIS and rcedit; see `installer/build.js`).
- Develop on another PC: install Node.js, then run `npm install` and `node node_modules/electron/install.js`.
- Press `?` in the app for all keyboard shortcuts.
- Tests: `npm test` (editing and export), `npm run test:e2e` (drives the real app).

The original video is never modified. Edits live only in the open window until exported.

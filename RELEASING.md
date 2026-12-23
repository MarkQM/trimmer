# Working on Trimmer and releasing it

## Set up a PC

64-bit Windows 10 or later and Node.js 22.12 or later. `npm install` fetches everything, including FFmpeg.

Building the installer also needs NSIS 3 and rcedit. `installer/build.js` looks in electron-builder's cache (`%LOCALAPPDATA%\electron-builder\Cache`). Otherwise, set `MAKENSIS` and `RCEDIT` to the full paths of the two programs.

## Make a new version

1. Make the change, with a test for it.
2. Run `npm test`, `npm run test:e2e` and `npm run test:leaks`. The last two open Trimmer's window: leave the mouse and keyboard alone until they finish.
3. Run `npm audit`, and check for newer Electron and FFmpeg versions (see below).
4. Set the version with `npm version <x.y.z> --no-git-tag-version`. Everything else reads it from `package.json`.
5. Update `CHANGELOG.md`, then commit.
6. Run `npm run build:installer`. The result is `dist/Trimmer-Setup-<version>.exe`.
7. Install the previous version, install the new one over it, export a video, then uninstall. Claude's `package-for-release` skill can do most of this step.
8. Mark the commit: `git tag -a v<x.y.z> -m "Trimmer <x.y.z>"`.

Keep every released installer. The latest is needed to test the next update.

## Update the bundled programs

- **Electron:** `npm install --save-dev --save-exact electron@<version>`. Stay on a version that still gets security fixes.
- **FFmpeg:** change `VERSION` and `SHA256` in `scripts/get-ffmpeg.js`, then run `npm install`. Options are sometimes renamed between major versions, so the export tests matter most here.
- Put the new versions and source links in `THIRD-PARTY-NOTICES.md`.

## Where things are

The README lists the source files. The tests start the app through `test/driver.js`, and `test/helpers.js` makes videos whose frames carry a number, so a test can tell exactly which frame it sees.

## Decisions

- **Licences:** Trimmer is MIT. FFmpeg is GPL v3 and is shipped unmodified as a separate program, with its licence and source links. Whoever publishes the installer must also make the matching source of FFmpeg and its libraries available.
- **Exports are always re-encoded,** so cuts can fall on any frame.
- **The installer is not signed,** so Windows may show a SmartScreen warning.
- **Never change** the name `Trimmer`, its uninstall registry key or its install folder. Updates find the old version through them.
- **`src/app.js` is one file on purpose:** its parts share the same playback state. Split it if it grows much further.
- **Odd-looking numbers** in the playback code are tuned so removed frames never flash up. Run the end-to-end tests after touching them.

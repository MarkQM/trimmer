# Trimmer

A minimal, frame-accurate video trimmer for Windows. Open a video, cut out what you don't want, export an MP4.

- Plays and steps through video one exact frame at a time, including variable-frame-rate footage
- Razor, ripple-trim by dragging edges, trim to playhead, mark and remove ranges, undo/redo
- Exports H.264 MP4 on the CPU or an NVIDIA GPU
- Opens MP4, MOV, MKV, WebM, AVI, TS and most other formats FFmpeg can read
- Never modifies the original file

## Run from source

Needs [Node.js](https://nodejs.org) 22.12 or later. Electron and FFmpeg are downloaded automatically.

```
npm install
npm start
```

After that, `Trimmer.cmd` starts the app with a double-click, and a video can be dropped onto it.

## Shortcuts

| Key | Action |
|---|---|
| Space | Play / pause |
| Left / Right | Step one frame (Shift: five) |
| Up / Down | Previous / next cut |
| J / K / L | Reverse / stop / forward |
| V / C | Select-and-trim tool / razor tool |
| Ctrl+K or S | Cut at playhead |
| Q / W | Trim clip start / end to playhead |
| I / O, then Delete or Shift+K | Mark a range, then remove or keep it |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Ctrl+E | Export |

Press `?` in the app for the full list.

## Development

| Command | Purpose |
|---|---|
| `npm test` | Editing model and frame-exact export |
| `npm run test:e2e` | Drives the real app with mouse and keyboard |
| `npm run test:leaks` | Checks that memory and temporary files do not pile up |
| `npm run build:installer` | Builds `dist/Trimmer-Setup-<version>.exe` (needs NSIS and rcedit; see `installer/build.js`) |

| File | Role |
|---|---|
| `src/timeline.js` | Edit model: pure functions over a list of clips |
| `src/media.js` | FFmpeg: frame index, waveform, preview, export |
| `src/main.js`, `src/preload.js` | Electron window, dialogs and the bridge to the page |
| `src/app.js` | Player, timeline and shortcuts |
| `scripts/get-ffmpeg.js` | Downloads the pinned FFmpeg build |

See [RELEASING.md](RELEASING.md) for how to make a new version.

## Licence

Trimmer's code is under the [MIT licence](LICENSE). The installer also contains FFmpeg (GPL v3) and Electron (MIT); see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

# Third-party software

Trimmer's own code is under the MIT licence (see `LICENSE`). The installer also contains the separate programs below, each under its own licence. Paths are relative to the folder where Trimmer is installed.

## FFmpeg 9.1

- Licence: GNU General Public License, version 3. Full text: `resources/app/vendor/ffmpeg/LICENSE`
- Build: the unmodified "essentials" build from https://www.gyan.dev/ffmpeg/builds/, downloaded from https://github.com/GyanD/codexffmpeg/releases/tag/9.1
- FFmpeg source code: https://github.com/FFmpeg/FFmpeg/commit/74e4393595
- The build includes other libraries, such as x264 and x265. Their names and exact versions, and the build configuration, are listed in `resources/app/vendor/ffmpeg/README.txt`

Trimmer runs FFmpeg as a separate program and does not modify it. You may replace `ffmpeg.exe` with your own build.

## Electron 45.8.2

- Licence: MIT. Full text: `LICENSE.electron.txt`
- Source code: https://github.com/electron/electron/tree/v45.8.2
- Includes Chromium, Node.js and other components. Their licences are in `LICENSES.chromium.html`

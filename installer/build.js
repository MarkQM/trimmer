'use strict';
/* Builds dist/Trimmer-Setup-<version>.exe. Run: npm run build:installer
 * Uses NSIS and rcedit from electron-builder's cache; override with MAKENSIS / RCEDIT. */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const cache = path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache');
const tool = (env, file) => {
  const p = process.env[env] ?? path.join(cache, file);
  if (!fs.existsSync(p)) throw new Error(`Not found: ${p}\nSet ${env} to its location.`);
  return p;
};
const makensis = tool('MAKENSIS', 'nsis/nsis-3.0.4.1/Bin/makensis.exe');
const rcedit = tool('RCEDIT', 'winCodeSign/winCodeSign-2.6.0/rcedit-x64.exe');

const dist = path.join(root, 'dist');
const stage = path.join(dist, 'stage');
const icon = path.join(root, 'src', 'icon.ico');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

// Electron runtime, renamed so Windows shows "Trimmer". The UI is English only.
const electron = path.join(root, 'node_modules', 'electron', 'dist');
fs.cpSync(electron, stage, {
  recursive: true,
  filter: (s) => !(/[\\/]locales[\\/]/.test(s) && !s.endsWith('en-US.pak')) && path.basename(s) !== 'default_app.asar',
});
const exe = path.join(stage, 'Trimmer.exe');
fs.renameSync(path.join(stage, 'electron.exe'), exe);
fs.renameSync(path.join(stage, 'LICENSE'), path.join(stage, 'LICENSE.electron.txt'));
execFileSync(rcedit, [exe, '--set-icon', icon, '--set-file-version', pkg.version, '--set-product-version', pkg.version,
  ...Object.entries({ ProductName: 'Trimmer', FileDescription: 'Trimmer', InternalName: 'Trimmer', OriginalFilename: 'Trimmer.exe', CompanyName: '' })
    .flatMap(([k, v]) => ['--set-version-string', k, v])]);

// The app and FFmpeg
const app = path.join(stage, 'resources', 'app');
fs.cpSync(path.join(root, 'src'), path.join(app, 'src'), { recursive: true });
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, main: pkg.main }, null, 2));
const ff = path.join('vendor', 'ffmpeg');
for (const f of ['ffmpeg.exe', 'LICENSE', 'README.txt']) fs.cpSync(path.join(root, ff, f), path.join(app, ff, f));
for (const f of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) fs.cpSync(path.join(root, f), path.join(stage, f));

// Explicit list of what the uninstaller may delete
const lines = [];
let bytes = 0;
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const target = `$INSTDIR\\${path.relative(stage, p)}`;
    if (e.isDirectory()) {
      walk(p);
      lines.push(`RMDir "${target}"`);
    } else {
      bytes += fs.statSync(p).size;
      lines.push(`Delete "${target}"`);
    }
  }
})(stage);
const list = path.join(dist, 'uninstall-files.nsh');
fs.writeFileSync(list, lines.join('\r\n'));

const out = path.join(dist, `Trimmer-Setup-${pkg.version}.exe`);
execFileSync(makensis, ['/V2', `/DVERSION=${pkg.version}`, `/DSTAGE=${stage}`, `/DOUTFILE=${out}`, `/DICON=${icon}`,
  `/DFILELIST=${list}`, `/DSIZE_KB=${Math.round(bytes / 1024)}`, path.join(__dirname, 'installer.nsi')], { stdio: 'inherit' });
fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(list);
console.log(`${out}  ${(fs.statSync(out).size / 1e6).toFixed(0)} MB (installs ${(bytes / 1e6).toFixed(0)} MB)`);

'use strict';
const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const media = require('./media');

const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', '3gp', 'ogv'];

// Keep playing (and honouring cuts) while another window covers this one.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

let win;
let current = null; // the loaded media
let loadJob = null; // AbortController covering load + waveform + proxy
let exportJob = null;
let dirty = false;
let lastExport = null;
let proxyDir = null;
let proxyCount = 0;

const send = (channel, value) => { if (win && !win.isDestroyed()) win.webContents.send(channel, value); };

/** Taskbar progress, 0 to 1; -1 hides it. The window may already be gone when quitting. */
const showProgress = (p) => { if (win && !win.isDestroyed()) win.setProgressBar(p); };

// Results travel as {ok,...} so error text reaches the UI without Electron's prefix.
const handle = (name, fn) => ipcMain.handle(name, async (_e, ...args) => {
  try {
    return { ok: true, value: await fn(...args) };
  } catch (e) {
    return { ok: false, cancelled: e.name === 'Cancelled', error: e.message };
  }
});

async function confirm(message, yes, no, detail) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: [yes, no], defaultId: 1, cancelId: 1, noLink: true, message, detail,
  });
  return response === 0;
}
const confirmDiscard = async (action) => !dirty
  || confirm('You have edits that have not been exported.', action, 'Cancel', 'They will be lost.');

handle('open-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Video', extensions: VIDEO_EXT }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

/** Remove earlier preview copies. One still in use is left for the next call. */
function clearPreviews() {
  if (!proxyDir) return;
  for (const f of fs.readdirSync(proxyDir)) {
    try { fs.rmSync(path.join(proxyDir, f), { force: true }); } catch { /* still in use */ }
  }
}

handle('load', async (file) => {
  if (exportJob) throw new Error('Wait for the export to finish first.');
  if (!(await confirmDiscard('Open anyway'))) return null;
  loadJob?.abort();
  const job = (loadJob = new AbortController());
  const m = await media.load(file, job.signal);
  if (job.signal.aborted) throw new media.Cancelled();
  current = m;
  dirty = false;
  clearPreviews();
  win.setTitle(`${m.name} – Trimmer`);
  return { ...m, url: pathToFileURL(file).href };
});

handle('waveform', () => media.waveform(current.path, loadJob.signal));

handle('proxy', async () => {
  proxyDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'trimmer-proxy-'));
  clearPreviews();
  const out = path.join(proxyDir, `${++proxyCount}.mp4`);
  await media.makeProxy(current, out, { signal: loadJob.signal, onProgress: (p) => send('proxy-progress', p) });
  return pathToFileURL(out).href;
});

handle('export', async (ranges, options) => {
  if (exportJob || !current) return null;
  const src = path.parse(current.path);
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(src.dir, `${src.name}_trimmed.mp4`),
    filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
  });
  if (r.canceled || !r.filePath) return null;
  const out = /\.mp4$/i.test(r.filePath) ? r.filePath : `${r.filePath}.mp4`;
  exportJob = new AbortController();
  send('export-progress', 0);
  try {
    await media.exportVideo(current, ranges, out, {
      ...options,
      signal: exportJob.signal,
      onProgress: (p) => { showProgress(p); send('export-progress', p); },
    });
    lastExport = out;
    return { path: out, size: fs.statSync(out).size };
  } finally {
    exportJob = null;
    showProgress(-1);
  }
});

let gpu; // checked once, the first time it is needed
handle('has-gpu', () => (gpu ??= media.hasGpuEncoder()));
ipcMain.on('export-cancel', () => exportJob?.abort());
ipcMain.on('dirty', (_e, v) => { dirty = !!v; });
ipcMain.on('show-export', () => { if (lastExport) shell.showItemInFolder(lastExport); });
ipcMain.on('fullscreen', () => win.setFullScreen(!win.isFullScreen()));

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 820, minHeight: 520,
    backgroundColor: '#17181a', title: 'Trimmer', show: false,
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  let closing = false;
  win.on('close', async (e) => {
    if (closing || (!dirty && !exportJob)) return;
    e.preventDefault();
    if (exportJob) {
      if (!(await confirm('An export is still running.', 'Stop export and quit', 'Keep exporting'))) return;
      exportJob?.abort();
    } else if (!(await confirmDiscard('Quit anyway'))) return;
    closing = true;
    win.close();
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  // "Open with" / drag a file onto the launcher
  const file = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-') && fs.existsSync(a) && fs.statSync(a).isFile());
  if (file) win.webContents.once('did-finish-load', () => send('open-file', path.resolve(file)));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  loadJob?.abort();
  exportJob?.abort();
  if (proxyDir) try { fs.rmSync(proxyDir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still in use */ }
});

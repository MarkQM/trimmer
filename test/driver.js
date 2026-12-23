'use strict';
/* Starts the real app with its dialogs answered automatically. Shared by e2e.js and leaks.js.
 * Everything the app writes, including preview files, goes into `dir`. finish() removes what it
 * can; files still open in the app are cleared by a later run. */
const { app, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PREFIX = 'trimmer-test-';
const HOUR = 3600e3; // younger folders may belong to a test that is still running
for (const name of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(PREFIX))) {
  const old = path.join(os.tmpdir(), name);
  try { if (Date.now() - fs.statSync(old).mtimeMs > HOUR) fs.rmSync(old, { recursive: true, force: true }); } catch { /* in use */ }
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
process.env.TEMP = process.env.TMP = path.join(dir, 'temp');
fs.mkdirSync(process.env.TEMP);
app.setPath('userData', path.join(dir, 'user-data'));

const dialogs = { saveTo: null, warnings: 0 };
dialog.showSaveDialog = async () => (dialogs.saveTo ? { filePath: dialogs.saveTo, canceled: false } : { canceled: true });
dialog.showMessageBox = async () => { dialogs.warnings++; return { response: 0 }; };
require('../src/main.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pageErrors = [];
let wc;
const js = (code) => wc.executeJavaScript(code);

async function until(code, what = code, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await js(code))) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(15);
  }
}

async function start() {
  await app.whenReady();
  await sleep(300);
  const win = BrowserWindow.getAllWindows()[0];
  wc = win.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error') { pageErrors.push(e.message); console.log('page error:', e.message); } });
  if (wc.isLoading()) await new Promise((r) => wc.once('did-finish-load', r));
  win.focus();
  wc.focus();
  return wc;
}

async function load(file) {
  await js(`load(${JSON.stringify(file)})`);
  await until(`media?.name === ${JSON.stringify(path.basename(file))} && front.readyState >= 2 && back.readyState >= 2 && $("status").hidden`);
}

function finish(code) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 }); } catch { /* still in use by the app */ }
  app.exit(code);
}

module.exports = { dir, dialogs, sleep, js, until, start, load, finish, pageErrors };

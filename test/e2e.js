'use strict';
/* Drives the real app with real input events. Run: npm run test:e2e */
const { app, dialog, BrowserWindow } = require('electron');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeClip, readNumbers } = require('./helpers');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'trimmer-e2e-ud-')));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trimmer-e2e-'));
const shots = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let saveTo = null;
dialog.showSaveDialog = async () => (saveTo ? { filePath: saveTo, canceled: false } : { canceled: true });
let boxes = 0;
dialog.showMessageBox = async () => { boxes++; return { response: 0 }; };
require('../src/main.js');

let wc;
const js = (code) => wc.executeJavaScript(code);
async function until(code, what = code, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await js(code))) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(15);
  }
}
async function key(k, modifiers = []) {
  wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers });
  await sleep(40);
}
const clipsNow = () => js('clips.map(c => [c.in, c.out])');
/** Barcode of the frame actually visible. */
const READ = `(() => { const c = document.createElement('canvas'); c.width = 320; c.height = 180;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(front, 0, 0, 320, 180); let n = 0;
  for (let i = 0; i < 16; i++) if (x.getImageData(i*20+10, 20, 1, 1).data[0] > 125) n |= 1 << i; return n; })()`;
async function screen() {
  await until('!front.seeking && wanted === null');
  await sleep(60);
  return js(READ);
}
const sourceNow = () => js('T.locate(clips, playhead).src');
async function xy(expr) {
  const r = await js('(() => { const r = canvas.getBoundingClientRect(); return { x: r.left, y: r.top, h: r.height }; })()');
  return { x: Math.round(r.x + (await js(expr))), y: Math.round(r.y + r.h / 2), top: Math.round(r.y + 8) };
}
const mouse = (type, x, y, extra = {}) => wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra });
async function click(x, y) {
  mouse('mouseMove', x, y); mouse('mouseDown', x, y, { modifiers: ['leftButtonDown'] }); mouse('mouseUp', x, y);
  await sleep(60);
}
async function dragFrom(x, y, dx, release = true) {
  mouse('mouseMove', x, y); await sleep(20);
  mouse('mouseDown', x, y, { modifiers: ['leftButtonDown'] });
  for (let i = 1; i <= 8; i++) { mouse('mouseMove', x + Math.round((dx * i) / 8), y, { modifiers: ['leftButtonDown'] }); await sleep(15); }
  if (release) mouse('mouseUp', x + dx, y);
  await sleep(60);
}
async function shot(name) {
  if (!shots) return;
  await sleep(150);
  fs.writeFileSync(path.join(shots, `${name}.png`), (await wc.capturePage()).toPNG());
}
async function load(file) {
  await js(`load(${JSON.stringify(file)})`);
  await until('media && front.readyState >= 2 && back.readyState >= 2 && $("status").hidden');
}
const results = [];
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); } catch (e) { results.push(false); console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 14).join('\n     ')}`); }
}

app.whenReady().then(async () => {
  await sleep(300);
  const win = BrowserWindow.getAllWindows()[0];
  wc = win.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') console.log('console:', e.message); });
  if (wc.isLoading()) await new Promise((r) => wc.once('did-finish-load', r));
  win.focus(); wc.focus();
  const f30 = await makeClip(path.join(dir, 'clip #1 100%.mp4'));
  const f2997 = await makeClip(path.join(dir, 'ntsc.mp4'), { rate: '30000/1001' });
  const f60 = await makeClip(path.join(dir, 'sixty.mp4'), { rate: '60', frames: 1200 });
  const mkv = await makeClip(path.join(dir, 'film.mkv'), { rate: '24000/1001' });
  const vfr = await makeClip(path.join(dir, 'vfr.mp4'), { vf: 'settb=1/90000,setpts=(N/30+if(gt(mod(N\\,7)\\,3)\\,0.012\\,0)+floor(N/100)*0.2)/TB' });
  const avi = await makeClip(path.join(dir, 'old.avi'), { codec: ['-c:v', 'mpeg4', '-bf', '2', '-q:v', '3'], acodec: ['-c:a', 'mp3'] });
  const ts = await makeClip(path.join(dir, 'tv.ts'), { rate: '25', codec: ['-c:v', 'mpeg2video', '-bf', '2', '-q:v', '3'], acodec: ['-c:a', 'ac3'] });
  await shot('0-empty');

  for (const f of [f30, f2997, f60, mkv, vfr, avi, ts]) {
    await check(`displayed frame is exact: ${path.basename(f)}`, async () => {
      await load(f);
      assert.equal(await screen(), 0);
      const n = await js('media.frameCount');
      for (const t of [1, 2, 119, 120, 121, 299, 300, n - 2, n - 1, 451]) {
        await js(`setPlayhead(${t})`);
        assert.equal(await screen(), t);
      }
      for (let i = 1; i <= 12; i++) { await key('Right'); assert.equal(await screen(), 451 + i); }
      for (let i = 11; i >= 0; i--) { await key('Left'); assert.equal(await screen(), 451 + i); }
    });
  }

  await load(f30);
  await until('peaks && peaks.length');
  await shot('1-loaded');
  await check('play, pause, and paused frame matches playhead', async () => {
    await js('setPlayhead(0)');
    const t0 = Date.now();
    await key('Space');
    await sleep(1500);
    await key('Space');
    const p = await js('playhead');
    const expect = ((Date.now() - t0) / 1000) * 30;
    assert.ok(p > expect - 15 && p < expect + 3, `${p} vs ${expect}`);
    assert.equal(await js('playing'), 0);
    assert.equal(await screen(), p);
  });
  await check('J reverse and L forward', async () => {
    await js('setPlayhead(300)');
    await key('j'); await sleep(700); await key('k');
    const p = await js('playhead');
    assert.ok(p < 290 && p > 270, `${p}`);
    assert.equal(await screen(), p);
    await key('l'); await key('l'); assert.equal(await js('front.playbackRate'), 2);
    await key('k');
  });
  await check('scrub on ruler', async () => {
    const p = await xy('toX(200.5)');
    await dragFrom(p.x, p.top, 150);
    const at = await js('playhead');
    assert.ok(at > 200);
    assert.equal(await screen(), at);
  });
  await check('razor tool, cut at playhead, select and delete', async () => {
    await key('c');
    const p = await xy('toX(150)');
    await click(p.x, p.y);
    const c = await clipsNow();
    assert.equal(c.length, 2);
    assert.ok(Math.abs(c[0][1] - 150) <= 2);
    await key('v');
    await js('setPlayhead(300)');
    await key('k', ['control']);
    await js('setPlayhead(400)');
    await key('s');
    assert.deepEqual((await clipsNow()).map((x) => x[0]), [0, c[0][1], 300, 400]);
    const q = await xy('toX(350)');
    await click(q.x, q.y);
    await shot('2-selected');
    await key('Delete');
    assert.deepEqual((await clipsNow()).slice(1), [[c[0][1], 300], [400, 600]]);
    assert.equal(await sourceNow(), 400);
    assert.equal(await screen(), 400);
  });
  await check('undo and redo', async () => {
    const now = await clipsNow();
    for (let i = 0; i < 4; i++) await key('z', ['control']);
    assert.deepEqual(await clipsNow(), [[0, 600]]);
    for (let i = 0; i < 4; i++) await key('z', ['control', 'shift']);
    assert.deepEqual(await clipsNow(), now);
    for (let i = 0; i < 4; i++) await key('z', ['control']);
  });
  await check('drag edges to trim, restore, escape', async () => {
    let p = await xy('toX(600) - 3');
    const ppf = await js('ppf');
    await dragFrom(p.x, p.y, -Math.round(100 * ppf), false);
    const during = (await js('clips[0].out'));
    assert.ok(Math.abs(during - 500) <= 1, `${during}`);
    assert.equal(await screen(), during - 1);
    await shot('3-trim-drag');
    await key('Escape');
    mouse('mouseUp', p.x, p.y);
    assert.deepEqual(await clipsNow(), [[0, 600]]);
    await js('setPlayhead(300)');
    await dragFrom(p.x, p.y, -Math.round(100 * ppf));
    const out = (await clipsNow())[0][1];
    assert.ok(Math.abs(out - 500) <= 1);
    p = await xy('toX(0) + 2');
    const ppf2 = await js('ppf');
    await dragFrom(p.x, p.y, Math.round(60 * ppf2));
    assert.ok(Math.abs((await clipsNow())[0][0] - 60) <= 1, `${await clipsNow()}`);
    assert.equal(await sourceNow(), 300);
    await dragFrom(p.x, p.y, -300);
    assert.deepEqual(await clipsNow(), [[0, out]]);
    while (await js('undoStack.length')) await key('z', ['control']);
  });
  await check('trim drag snaps to playhead', async () => {
    await js('setPlayhead(250)');
    const p = await xy('toX(0) + 2');
    const px = await js('Math.round(250 * ppf)');
    await dragFrom(p.x, p.y, px + 4);
    assert.deepEqual(await clipsNow(), [[250, 600]]);
    await key('z', ['control']);
  });
  await check('Q / W, mark in/out remove and keep', async () => {
    await js('setPlayhead(40)'); await key('q');
    assert.deepEqual(await clipsNow(), [[40, 600]]);
    assert.equal(await screen(), 40);
    await js('setPlayhead(460)'); await key('w');
    assert.deepEqual(await clipsNow(), [[40, 500]]);
    await js('setPlayhead(60)'); await key('i');
    await js('setPlayhead(159)'); await key('o');
    await shot('4-marks');
    await key('Delete');
    assert.deepEqual(await clipsNow(), [[40, 100], [200, 500]]);
    assert.equal(await js('marks.in'), null);
    await js('setPlayhead(50)'); await key('i');
    await js('setPlayhead(99)'); await key('o'); await key('k', ['shift']);
    assert.deepEqual(await clipsNow(), [[90, 100], [200, 240]]);
    while (await js('undoStack.length')) await key('z', ['control']);
  });
  await check('remove everything, then undo', async () => {
    await key('i'); await js('selected = new Set(clips.map(c => c.id))');
    await key('Delete');
    assert.equal(await js('total()'), 0);
    for (const k of ['Space', 'Right', 's', 'q', 'i', 'j', 'l', 'Up', 'Delete']) await key(k);
    assert.equal(await js('$("export").disabled'), true);
    await key('z', ['control']);
    assert.deepEqual(await clipsNow(), [[0, 600]]);
    await js('commands.clearMarks()');
  });

  await check('playback crosses cuts and never shows removed frames', async () => {
    await js(`clips = T.ranges([{in:0,out:40},{in:100,out:140},{in:300,out:302},{in:350,out:400}]).map((r,i)=>({id:9000+i,...r})); fitOrClampView(); setPlayhead(0)`);
    await screen();
    await js(`window.seen = []; window.gaps = []; (function w(){ if (window.stopW) return;
      if (playing) { const now = performance.now(); if (window.lastT) gaps.push(now - lastT); window.lastT = now; seen.push(${READ}); }
      requestAnimationFrame(w); })()`);
    const t0 = Date.now();
    await key('Space');
    await until('!playing', 'end of playback', 12000);
    const took = (Date.now() - t0) / 1000;
    await js('window.stopW = true');
    const seen = [...new Set(await js('seen'))];
    const kept = (n) => (n < 40) || (n >= 100 && n < 140) || (n >= 300 && n < 302) || (n >= 350 && n < 400);
    const bad = seen.filter((n) => !kept(n));
    console.log(`     132 frames in ${took.toFixed(2)}s (ideal 4.40), ${seen.length} distinct shown, removed frames shown: ${JSON.stringify(bad)}`);
    assert.ok(bad.length === 0, `showed removed frames ${bad}`);
    assert.ok(took < 5.4, `took ${took}`);
    assert.ok(seen.length > 110, `${seen.length}`);
    assert.equal(await js('playhead'), 131);
    assert.equal(await screen(), 399);
  });

  await check('export through the dialog', async () => {
    await js('updateDirty()');
    saveTo = path.join(dir, 'result.mp4');
    await key('e', ['control']);
    assert.equal(await js('$("exportDialog").open'), true);
    await shot('5-export');
    await js('$("exportGo").click()');
    await until('!$("exportShow").hidden || $("exportMessage").classList.contains("error")', 'export');
    await shot('6-exported');
    const got = readNumbers(saveTo);
    assert.equal(got.length, 132);
    assert.deepEqual([got[0], got[39], got[40], got[79], got[80], got[81], got[82], got[131]], [0, 39, 100, 139, 300, 301, 350, 399]);
    await js('$("exportCancel").click()');
  });
  await check('export to the source file is refused', async () => {
    saveTo = f30;
    await key('e', ['control']);
    await js('$("exportGo").click()');
    await until('$("exportMessage").classList.contains("error")', 'refusal');
    await js('$("exportCancel").click()');
    assert.equal(await js('$("exportDialog").open'), false);
    assert.equal(readNumbers(f30).length, 600);
  });
  await check('zoom and scroll', async () => {
    await js('setPlayhead(50)');
    for (let i = 0; i < 12; i++) await key('=');
    assert.ok(await js('ppf > fitPpf() * 3 && maxScroll() > 0 && toX(playhead) > 0 && toX(playhead) < cw'));
    await shot('7-zoomed');
    await key('\\');
    assert.ok(await js('fitted && scrollX === 0'));
  });
  await check('unsaved-edit prompt and bad file', async () => {
    boxes = 0;
    await load(f2997); // edits were exported: no prompt
    assert.equal(boxes, 0);
    await js('setPlayhead(50)'); await key('q');
    await sleep(50);
    await load(f30);
    assert.equal(boxes, 1);
    await js(`load(${JSON.stringify(__filename)})`);
    await until('$("status").classList.contains("error")');
    assert.equal(await js('media.name'), path.basename(f30));
  });
  await js('$("status").hidden = true; $("helpDialog").showModal()');
  await shot('8-help');

  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  const code = results.every(Boolean) ? 0 : 1;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
  app.exit(code);
}).catch((e) => { console.error(e); app.exit(2); });

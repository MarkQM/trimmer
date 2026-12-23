'use strict';
/* Repeats open, edit, play and export, and fails if memory, preview files or FFmpeg
 * processes pile up. Run: npm run test:leaks (about a minute) */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const v8 = require('v8');
const vm = require('vm');

app.commandLine.appendSwitch('js-flags', '--expose-gc');
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');
const { dir, dialogs, sleep, js, until, start, load, finish, pageErrors } = require('./driver');
const { makeClip } = require('./helpers');

const WARM_UP = 6;
const CYCLES = 30;
const MAX_GROWTH = 1; // MB per cycle, well above the noise between readings

/** Files Trimmer left in the temporary folder; Electron keeps one of its own there. */
const tempFiles = () => fs.readdirSync(process.env.TEMP, { recursive: true }).filter((f) => /^trimmer-.*\.\w+$/.test(f)).length;
const processes = () => process.getActiveResourcesInfo().filter((r) => r === 'ProcessWrap').length;

async function reading() {
  await js('gc()');
  gc();
  await sleep(150);
  const total = app.getAppMetrics().reduce((n, p) => n + p.memory.privateBytes, 0) / 1024;
  return { total, heap: (await js('performance.memory.usedJSHeapSize')) / 1e6, files: tempFiles(), processes: processes() };
}
/** Average growth per cycle (least-squares slope). */
function slope(points) {
  const mx = points.reduce((n, [x]) => n + x, 0) / points.length;
  const my = points.reduce((n, [, y]) => n + y, 0) / points.length;
  return points.reduce((n, [x, y]) => n + (x - mx) * (y - my), 0) / points.reduce((n, [x]) => n + (x - mx) ** 2, 0);
}

(async () => {
  await start();
  const mp4 = await makeClip(path.join(dir, 'a.mp4'), { frames: 300 });
  // AVI needs a preview copy, so it exercises temporary files too.
  const avi = await makeClip(path.join(dir, 'b.avi'), { frames: 300, codec: ['-c:v', 'mpeg4', '-q:v', '3'], acodec: ['-c:a', 'mp3'] });
  dialogs.saveTo = path.join(dir, 'out.mp4');
  const rows = [];
  for (let i = 1; i <= WARM_UP + CYCLES; i++) {
    await load(i % 2 ? mp4 : avi);
    await until('peaks');
    await js('clips = T.extract(clips, 50, 200); afterEdit(0); for (let i = 1; i < 20; i++) { setPlayhead(i * 5); splitAt(i * 5); } play()');
    await sleep(250);
    await js('pause(); commit(T.keep(clips, 10, 40)); runExport()');
    await until('!$("exportShow").hidden', 'export finished');
    if (i > WARM_UP && i % 3 === 0) {
      const r = await reading();
      rows.push([i, r]);
      console.log(`cycle ${i}: ${r.total.toFixed(0)} MB in all, page heap ${r.heap.toFixed(1)} MB, ${r.files} temporary file(s), ${r.processes} FFmpeg`);
    }
  }
  const growth = slope(rows.map(([i, r]) => [i, r.total]));
  const last = rows.at(-1)[1];
  const problems = [
    growth > MAX_GROWTH && 'memory keeps growing',
    last.files > 1 && 'temporary files pile up',
    last.processes > 0 && 'FFmpeg processes are left running',
    pageErrors.length && 'the page reported errors',
  ].filter(Boolean);
  console.log(`growth ${growth.toFixed(2)} MB per cycle\n${problems.length ? `FAIL: ${problems.join('; ')}` : 'ok: nothing piles up'}`);
  finish(problems.length ? 1 : 0);
})().catch((e) => { console.error(e); finish(2); });

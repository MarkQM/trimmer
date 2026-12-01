'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const media = require('../src/media');
const { makeClip, readNumbers, readBeeps } = require('./helpers');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trimmer-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const expand = (ranges) => ranges.flatMap((x) => Array.from({ length: x.out - x.in }, (_, i) => x.in + i));

const VFR = 'settb=1/90000,setpts=(N/30+if(gt(mod(N\\,7)\\,3)\\,0.012\\,0)+floor(N/100)*0.2)/TB';
const cases = {
  'h264-30.mp4': {},
  'h264-29.97.mp4': { rate: '30000/1001' },
  'h264-23.976.mkv': { rate: '24000/1001' },
  'h264-60-silent.mp4': { rate: '60', audio: false },
  'vfr.mp4': { vf: VFR },
  "it's [odd], name;50%.mov": { rate: '50' },
  'vp9.webm': { codec: ['-c:v', 'libvpx', '-deadline', 'realtime', '-g', '100'], acodec: ['-c:a', 'libopus'] },
  'xvid.avi': { codec: ['-c:v', 'mpeg4', '-bf', '2', '-q:v', '3'], acodec: ['-c:a', 'mp3'] },
  'mpeg2.ts': { rate: '25', codec: ['-c:v', 'mpeg2video', '-bf', '2', '-q:v', '3'], acodec: ['-c:a', 'ac3'] },
};
// Covers the first frame, a one-frame clip, a one-frame gap and the last frame.
const ranges = [{ in: 0, out: 33 }, { in: 34, out: 35 }, { in: 101, out: 260 }, { in: 399, out: 455 }, { in: 590, out: 600 }];

for (const [name, opt] of Object.entries(cases)) {
  test(`exact frames: ${name}`, async () => {
    const f = await makeClip(path.join(dir, name), opt);
    const m = await media.load(f);
    assert.equal(m.frameCount, 600);
    const [num, den = 1] = (opt.rate ?? '30').split('/').map(Number);
    if (opt.vf) assert.equal(m.rate, null);
    else assert.deepEqual(m.rate, { num, den });
    const out = path.join(dir, `${name}.out.mp4`);
    await media.exportVideo(m, ranges, out);
    assert.deepEqual(readNumbers(out), expand(ranges));
    const o = await media.load(out);
    const want = ranges.reduce((d, x) => d + m.times[x.out] - m.times[x.in], 0);
    assert.ok(Math.abs(o.times[o.frameCount] - o.times[0] - want) < 0.05, `duration ${o.times[o.frameCount]} vs ${want}`);
    if (!opt.vf) assert.deepEqual(o.rate, m.rate);
    if (opt.audio !== false && !opt.vf) {
      const expected = expand(ranges).map((s, i) => (s % 50 === 0 ? i / m.fps : -1)).filter((x) => x >= 0);
      const got = readBeeps(out);
      for (const e of expected) assert.ok(got.some((b) => Math.abs(b - e) < 0.03), `beep at ${e}: ${got}`);
    }
    assert.ok(!fs.existsSync(`${out}.part`));
  });
}

test('late cuts (seeking), GPU, and many clips', async () => {
  const f = await makeClip(path.join(dir, 'long.mp4'), { frames: 3000 });
  const m = await media.load(f);
  const late = [{ in: 1777, out: 1801 }, { in: 2500, out: 2555 }];
  const out = path.join(dir, 'late.mp4');
  for (const gpu of await media.hasGpuEncoder() ? [false, true] : [false]) {
    await media.exportVideo(m, late, out, { gpu });
    assert.deepEqual(readNumbers(out), expand(late), `gpu=${gpu}`);
  }
  // Distant clips open the file several times; order and audio must still be right.
  const far = [{ in: 10, out: 40 }, { in: 1000, out: 1060 }, { in: 1100, out: 1110 }, { in: 2400, out: 2460 }];
  await media.exportVideo(m, far, out);
  assert.equal(media.buildGraph(m, far).inputs.length, 3);
  assert.deepEqual(readNumbers(out), expand(far));
  const beeps = readBeeps(out);
  expand(far).forEach((f, i) => { if (f % 50 === 0) assert.ok(beeps.some((b) => Math.abs(b - i / 30) < 0.03), `beep ${f}: ${beeps}`); });
  const many = Array.from({ length: 200 }, (_, i) => ({ in: i * 15 + 3, out: i * 15 + 10 }));
  await media.exportVideo(m, many, out);
  assert.deepEqual(readNumbers(out), expand(many));
});

test('edit-list source, cancel, overwrite protection, bad file', async () => {
  const src = await makeClip(path.join(dir, 'a.mp4'));
  const cut = path.join(dir, 'cut.mp4'); // a stream copy from mid-GOP leaves an edit list
  await media.run(['-y', '-ss', '5.5', '-i', src, '-c', 'copy', cut]);
  const m = await media.load(cut);
  const all = readNumbers(cut);
  assert.equal(m.frameCount, all.length);
  const out = path.join(dir, 'cut.out.mp4');
  await media.exportVideo(m, [{ in: 10, out: 50 }, { in: 200, out: 230 }], out);
  assert.deepEqual(readNumbers(out), [...all.slice(10, 50), ...all.slice(200, 230)]);

  await assert.rejects(media.exportVideo(m, [{ in: 0, out: 5 }], cut), /cannot be overwritten/);
  const ac = new AbortController();
  const gone = path.join(dir, 'gone.mp4');
  const p = media.exportVideo(m, [{ in: 0, out: 100 }], gone, { signal: ac.signal });
  ac.abort();
  await assert.rejects(p, media.Cancelled);
  assert.ok(!fs.existsSync(gone) && !fs.existsSync(`${gone}.part`));
  await assert.rejects(media.load(__filename), /No video stream|readable/);
});

test('waveform and proxy', async () => {
  const f = await makeClip(path.join(dir, 'w.mp4'));
  const m = await media.load(f);
  const w = await media.waveform(f);
  assert.ok(Math.abs(w.length - 2000) < 10, `${w.length}`);
  assert.ok(w[5] > 100 && w[60] < 10);
  const proxy = path.join(dir, 'p.mp4');
  await media.makeProxy(m, proxy);
  assert.deepEqual(readNumbers(proxy), expand([{ in: 0, out: 600 }]));
});

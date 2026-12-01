'use strict';
/* Test clips carry their frame number as a 16-bit barcode, so any frame can be identified. */
const { spawn, spawnSync } = require('child_process');
const { FFMPEG } = require('../src/media');
const W = 320;
const H = 180;
const CELL = 20;

function frame(n) {
  const b = Buffer.alloc(W * H, 60);
  for (let y = 0; y < CELL * 2; y++) for (let x = 0; x < W; x++) b[y * W + x] = (n >> Math.floor(x / CELL)) & 1 ? 235 : 16;
  for (let y = 100; y < 140; y++) for (let x = 0; x < 20; x++) b[y * W + ((n * 4 + x) % W)] = 200;
  return b;
}

/** Audio beeps during frames k where k % 50 < 5, so sync can be measured too. */
function makeClip(out, { frames = 600, rate = '30', args = [], vf = null, audio = true,
  codec = ['-c:v', 'libx264', '-g', '120', '-bf', '3'], acodec = ['-c:a', 'aac'] } = {}) {
  const [a, b = 1] = rate.split('/').map(Number);
  const fps = a / b;
  return new Promise((resolve, reject) => {
    const c = spawn(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', rate, '-i', 'pipe:0',
      ...(audio ? ['-f', 'lavfi', '-i', `aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(t*${fps}+0.001,50),5)':s=48000:d=${frames / fps}`] : []),
      ...(vf ? ['-vf', vf, '-fps_mode', 'passthrough', '-enc_time_base', '1:90000'] : []),
      '-pix_fmt', 'yuv420p', ...codec, ...(audio ? acodec : []), ...args, out], { stdio: ['pipe', 'inherit', 'inherit'] });
    c.stdin.on('error', () => {});
    c.on('close', (code) => (code ? reject(new Error(`clip ${code}`)) : resolve(out)));
    (async () => {
      for (let i = 0; i < frames; i++) if (!c.stdin.write(frame(i))) await new Promise((r) => c.stdin.once('drain', r));
      c.stdin.end();
    })();
  });
}

/** Decode a file to the list of barcode numbers it contains. */
function readNumbers(file) {
  const r = spawnSync(FFMPEG, ['-loglevel', 'error', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough',
    '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 2 ** 30 });
  const out = [];
  for (let o = 0; o + W * H <= r.stdout.length; o += W * H) {
    let n = 0;
    for (let i = 0; i < 16; i++) if (r.stdout[o + 20 * W + i * CELL + 10] > 125) n |= 1 << i;
    out.push(n);
  }
  return out;
}

/** Start times (seconds) of beeps in the audio. */
function readBeeps(file) {
  const r = spawnSync(FFMPEG, ['-loglevel', 'error', '-i', file, '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0',
    '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { maxBuffer: 2 ** 30 });
  const b = r.stdout;
  const beeps = [];
  let quiet = 1e9;
  for (let i = 0; i + 1 < b.length; i += 2) {
    if (Math.abs(b.readInt16LE(i)) > 3000) {
      if (quiet > 400) beeps.push(i / 16000);
      quiet = 0;
    } else quiet++;
  }
  return beeps;
}

module.exports = { makeClip, readNumbers, readBeeps, W, H, CELL };

'use strict';
/* Everything that talks to FFmpeg: probing, frame index, waveform, proxy, export. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const FFMPEG = path.join(__dirname, '..', 'vendor', 'ffmpeg', 'ffmpeg.exe'); // fetched by scripts/get-ffmpeg.js
const BASE = ['-hide_banner', '-nostdin', '-nostats'];

class Cancelled extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'Cancelled';
  }
}

/** Run ffmpeg. `onLine` / `onData` consume stdout. Errors carry the full log as `stderr`. */
function run(args, { onLine, onData, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Cancelled());
    const child = spawn(FFMPEG, [...BASE, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { err = (err + d).slice(-1e6); });
    let lines = Promise.resolve();
    if (onLine) {
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', onLine);
      lines = new Promise((r) => rl.once('close', r));
    } else if (onData) child.stdout.on('data', onData);
    else child.stdout.resume();
    const abort = () => child.kill();
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', reject);
    child.on('close', async (code) => {
      signal?.removeEventListener('abort', abort);
      await lines;
      if (signal?.aborted) reject(new Cancelled());
      else if (code === 0) resolve();
      else {
        const message = err.trim().split('\n').slice(-6).join('\n') || `FFmpeg exited with code ${code}`;
        reject(Object.assign(new Error(message), { stderr: err }));
      }
    });
  });
}

/** Stream info, parsed from the `ffmpeg -i` banner (no ffprobe needed). */
async function probe(file, signal) {
  // Without an output file ffmpeg always "fails", after printing what we need.
  const text = await run(['-i', file], { signal }).then(() => '', (e) => {
    if (e.stderr === undefined) throw e;
    return e.stderr;
  });
  const video = text.split('\n').find((l) => /Stream #0:\d+.*: Video:/.test(l) && !/attached pic/.test(l));
  if (!video) throw new Error('No video stream found in this file.');
  const audio = text.match(/Stream #0:\d+.*: Audio: (\w+)/);
  const dur = text.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return {
    duration: dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : 0,
    format: text.match(/Input #0, ([\w,]+),? from/)?.[1].replace(/,$/, '') ?? '',
    fps: +(video.match(/([\d.]+) fps/)?.[1] ?? 0),
    audioCodec: audio?.[1] ?? null,
  };
}

/** Presentation time (seconds) of every frame, from a framecrc dump. */
async function readFrameTimes(args, signal) {
  let tb = 0;
  let bad = false;
  let lastDuration = 0;
  let lastTime = -Infinity;
  const times = [];
  await run([...args, '-f', 'framecrc', 'pipe:1'], {
    signal,
    onLine(line) {
      if (line[0] === '#') {
        const m = line.match(/^#tb 0: (\d+)\/(\d+)/);
        if (m) tb = +m[1] / +m[2];
        return;
      }
      const p = line.split(',');
      const pts = Number(p[2]);
      if (!Number.isFinite(pts) || Math.abs(pts) > 2 ** 60) { bad = true; return; }
      const t = pts * tb;
      if (t < -1e-6) return; // hidden by an edit list
      times.push(t);
      if (t > lastTime) { lastTime = t; lastDuration = Number(p[3]) * tb; }
    },
  });
  times.sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] < 1e-6) bad = true;
  return { times, bad: bad || !times.length, lastDuration };
}

const TOLERANCE = 0.0021; // seconds; allows for millisecond timestamps (MKV)
const STANDARD = [[24000, 1001], [24, 1], [25, 1], [30000, 1001], [30, 1], [48, 1], [50, 1], [60000, 1001], [60, 1],
  [12, 1], [15, 1], [20, 1], [100, 1], [120000, 1001], [120, 1], [144, 1], [240, 1]];

/** Decide whether the frame times are a constant rate; returns {num, den} or null. */
function constantRate(times) {
  const n = times.length;
  if (n < 2) return null;
  const mean = (n - 1) / (times[n - 1] - times[0]);
  const worst = (period) => {
    let w = 0;
    for (let i = 0; i < n && w <= TOLERANCE; i++) w = Math.max(w, Math.abs(times[i] - times[0] - i * period));
    return w;
  };
  const fits = (list) => list.map(([num, den]) => ({ num, den, err: worst(den / num) }))
    .filter((c) => c.err <= TOLERANCE)
    .sort((a, b) => a.err - b.err)[0];
  const best = fits(STANDARD.filter(([a, b]) => Math.abs(a / b / mean - 1) < 0.02)) ?? fits([[Math.round(mean * 1000), 1000]]);
  return best && { num: best.num, den: best.den };
}

/** Renumber decoded frames evenly, ignoring their timestamps. */
const countFilter = ({ counted, fps }) => (counted ? `settb=1/90000,setpts=N/${fps || 25}/TB,` : '');

async function frameIndex(file, info, signal) {
  // Packet timestamps need no decoding, so this normally runs at disk speed.
  // These containers store no presentation times: decode and count frames instead.
  const counted = /^(avi|mpeg|h264|hevc|m4v|mpegvideo)$/.test(info.format);
  let r = counted ? { bad: true } : await readFrameTimes(['-i', file, '-map', '0:V:0', '-c', 'copy'], signal).catch((e) => {
    if (e instanceof Cancelled) throw e;
    return { bad: true };
  });
  if (r.bad) {
    r = await readFrameTimes(['-i', file, '-map', '0:V:0', '-vf', `${countFilter({ counted, fps: info.fps })}scale=16:16`,
      '-fps_mode', 'passthrough', '-enc_time_base', '1:90000', '-c:v', 'rawvideo'], signal);
    r.times = r.times.filter((t, i) => i === 0 || t - r.times[i - 1] >= 1e-6);
  }
  const { times } = r;
  if (!times.length) throw new Error('This video has no readable frames.');
  const rate = constantRate(times) ?? null;
  if (rate) for (let i = 1; i < times.length; i++) times[i] = times[0] + (i * rate.den) / rate.num; // undo container rounding
  const fps = rate ? rate.num / rate.den
    : times.length > 1 ? (times.length - 1) / (times[times.length - 1] - times[0]) : info.fps || 30;
  // `times` gets one extra entry: the end of the last frame.
  times.push(times[times.length - 1] + (rate || !(r.lastDuration > 0) ? 1 / fps : r.lastDuration));
  return { times: Float64Array.from(times), rate, fps, counted };
}

async function load(file, signal) {
  const info = await probe(file, signal);
  const index = await frameIndex(file, info, signal);
  return { path: file, name: path.basename(file), ...info, ...index, frameCount: index.times.length - 1 };
}

/** Peak levels (0-255), 100 per second, aligned to the video's time zero. */
async function waveform(file, signal) {
  const RATE = 8000;
  const STEP = RATE / 100;
  const peaks = [];
  let peak = 0;
  let count = 0;
  let odd = null;
  await run(['-i', file, '-map', '0:a:0', '-vn', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', `${RATE}`, '-f', 's16le', 'pipe:1'], {
    signal,
    onData(buf) {
      if (odd) { buf = Buffer.concat([odd, buf]); odd = null; }
      if (buf.length & 1) { odd = Buffer.from(buf.subarray(-1)); buf = buf.subarray(0, -1); }
      for (let i = 0; i < buf.length; i += 2) {
        const v = Math.abs(buf.readInt16LE(i));
        if (v > peak) peak = v;
        if (++count === STEP) { peaks.push(peak >> 7); peak = 0; count = 0; }
      }
    },
  });
  return Uint8Array.from(peaks, (v) => Math.min(255, v));
}

function progressReader(duration, onProgress) {
  return (line) => {
    const m = line.match(/^out_time_us=(\d+)/);
    if (m && duration > 0) onProgress?.(Math.min(1, +m[1] / 1e6 / duration));
  };
}

/** Preview-only copy for formats Chromium cannot play. Keeps frame timing. */
async function makeProxy(media, outFile, { onProgress, signal } = {}) {
  await run(['-y', '-i', media.path, '-map', '0:V:0', '-map', '0:a:0?', '-sn', '-dn',
    '-vf', `${countFilter(media)}scale='trunc(min(1,1280/iw)*iw/2)*2':'trunc(min(1,1280/iw)*ih/2)*2',format=yuv420p`,
    '-fps_mode', 'passthrough', '-enc_time_base', '1:90000', '-video_track_timescale', '90000',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-g', '30', '-bf', '0',
    '-c:a', 'aac', '-b:a', '160k', '-progress', 'pipe:1', outFile],
  { signal, onLine: progressReader(media.duration, onProgress) });
}

const QUALITY = {
  high: { crf: 16, cq: 18, audio: '256k' },
  standard: { crf: 20, cq: 23, audio: '192k' },
  small: { crf: 26, cq: 29, audio: '128k' },
};

/**
 * Split ranges into groups separated by long removed stretches. Each group opens the
 * file separately and seeks, so long removed stretches are not decoded.
 */
function groupRanges(media, ranges, minGap = 12, maxGroups = 12) {
  if (media.counted) return [ranges];
  const { times: t } = media;
  const gaps = ranges.slice(1).map((r, i) => ({ at: i + 1, gap: t[r.in] - t[ranges[i].out] }));
  const cuts = gaps.filter((g) => g.gap >= minGap).sort((x, y) => y.gap - x.gap).slice(0, maxGroups - 1)
    .map((g) => g.at).sort((x, y) => x - y);
  return [0, ...cuts].map((from, i) => ranges.slice(from, cuts[i] ?? ranges.length));
}

/** Build the inputs and filter graph that select exactly the requested frames. */
function buildGraph(media, ranges) {
  const { times: t, rate, frameCount: n } = media;
  const audio = !!media.audioCodec;
  const g = [];
  const inputs = [];
  let joined = '';
  let id = 0;
  groupRanges(media, ranges).forEach((group, k) => {
    const first = t[group[0].in];
    // Leave a margin before the cut so seeking stays exact.
    const seek = first > 10 && !media.counted ? Math.floor(first - 5) : 0;
    const s = (v) => Math.max(0, v - seek).toFixed(6);
    inputs.push({ seek, readFor: t[group[group.length - 1].out] - seek + 1 });
    const ids = group.map(() => id++);
    const labels = (p) => ids.map((i) => `[${p}${i}]`).join('');
    g.push(`[${k}:V:0]${countFilter(media)}crop=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p,split=${ids.length}${labels('v')}`);
    if (audio) g.push(`[${k}:a:0]aresample=async=1:first_pts=0,asplit=${ids.length}${labels('a')}`);
    group.forEach((r, j) => {
      const i = ids[j];
      // Cut between frames so timestamp rounding can never gain or lose one.
      const from = r.in > 0 ? `start=${s((t[r.in - 1] + t[r.in]) / 2)}` : 'start=0';
      const to = r.out < n ? `:end=${s((t[r.out - 1] + t[r.out]) / 2)}` : '';
      g.push(`[v${i}]trim=${from}${to},setpts=PTS-STARTPTS[cv${i}]`);
      if (audio) g.push(`[a${i}]atrim=start=${s(t[r.in])}:end=${s(t[r.out])},asetpts=PTS-STARTPTS[ca${i}]`);
      joined += `[cv${i}]${audio ? `[ca${i}]` : ''}`;
    });
  });
  g.push(`${joined}concat=n=${ranges.length}:v=1:a=${audio ? 1 : 0}[jv]${audio ? '[outa]' : ''}`);
  // Constant-rate sources get mathematically even timestamps.
  g.push(rate ? `[jv]settb=${rate.den}/${rate.num},setpts=N[outv]` : '[jv]null[outv]');
  return { graph: g.join(';\n'), inputs, audio };
}

async function exportVideo(media, ranges, outFile, { quality = 'high', gpu = false, onProgress, signal } = {}) {
  if (!ranges.length) throw new Error('The timeline is empty.');
  const same = (p) => path.resolve(p).toLowerCase();
  if (same(outFile) === same(media.path)) throw new Error('Choose a different file name: the original video cannot be overwritten.');

  const q = QUALITY[quality] ?? QUALITY.high;
  const { graph, inputs, audio } = buildGraph(media, ranges);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trimmer-'));
  const script = path.join(tmp, 'graph.txt');
  fs.writeFileSync(script, graph);
  const part = `${outFile}.part`;
  const duration = ranges.reduce((d, r) => d + media.times[r.out] - media.times[r.in], 0);

  const args = ['-y'];
  for (const i of inputs) {
    if (i.seek) args.push('-ss', `${i.seek}`);
    args.push('-t', i.readFor.toFixed(3), '-i', media.path);
  }
  // "-/option file" reads the option's value from a file; the graph can outgrow a command line.
  args.push('-/filter_complex', script, '-map', '[outv]');
  if (audio) args.push('-map', '[outa]', '-c:a', 'aac', '-b:a', q.audio);
  args.push(...(gpu
    ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', `${q.cq}`, '-b:v', '0']
    : ['-c:v', 'libx264', '-preset', 'medium', '-crf', `${q.crf}`]));
  args.push('-fps_mode', 'passthrough');
  if (media.rate) args.push('-enc_time_base', `${media.rate.den}:${media.rate.num}`);
  else args.push('-enc_time_base', '1:90000', '-video_track_timescale', '90000');
  args.push('-movflags', '+faststart', '-map_metadata', '0', '-map_chapters', '-1', '-progress', 'pipe:1', '-f', 'mp4', part);

  try {
    await run(args, { signal, onLine: progressReader(duration, onProgress) });
    fs.renameSync(part, outFile); // only a finished export ever gets the real name
  } finally {
    fs.rmSync(part, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** True when the NVIDIA encoder really works on this machine. */
async function hasGpuEncoder() {
  try {
    await run(['-f', 'lavfi', '-i', 'color=s=320x240:d=0.1', '-pix_fmt', 'yuv420p', '-c:v', 'h264_nvenc', '-f', 'null', '-']);
    return true;
  } catch {
    return false;
  }
}

module.exports = { FFMPEG, Cancelled, run, load, waveform, makeProxy, buildGraph, exportVideo, hasGpuEncoder };

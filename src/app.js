'use strict';
/* global Timeline, api */
const $ = (id) => document.getElementById(id);
const T = Timeline;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/* ---------- state ---------- */
let media = null; // { times, fps, frameCount, name, ... }
let peaks = null; // waveform, 0-255
const PEAKS_PER_SECOND = 100; // as produced by waveform() in media.js
let clips = [];
let selected = new Set();
let marks = { in: null, out: null }; // sequence frames; `out` is inclusive
let playhead = 0; // sequence frame
let tool = 'select';
let undoStack = [];
let redoStack = [];
let savedClips = null; // what was last exported (or the untouched original)

const total = () => T.total(clips);
const lastFrame = () => Math.max(0, total() - 1);

/* ---------- time ---------- */
/** Index of the source frame on screen at time t. */
function frameAt(t) {
  const a = media.times;
  let lo = 0;
  let hi = media.frameCount - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a[mid] <= t + 1e-4) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
/** Time at a fractional source frame. */
function timeAt(f) {
  const i = clamp(Math.floor(f), 0, media.frameCount - 1);
  return media.times[i] + (f - i) * (media.times[i + 1] - media.times[i]);
}
/** A time safely inside a frame, so seeking never lands on its neighbour. */
const insideFrame = (f) => media.times[f] + Math.min(0.4 * (media.times[f + 1] - media.times[f]), 0.02);

function timecode(frame) {
  if (!media) return '00:00:00:00';
  const fps = media.fps;
  const s = Math.floor(frame / fps + 1e-6);
  const ff = frame - Math.ceil(s * fps - 1e-6);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(ff)}`;
}

/* ---------- video display ----------
 * Two <video> elements: `front` is visible; `back` waits, already seeked, at the
 * start of the next clip so playback crosses a cut without a visible pause. */
let front = $('va');
let back = $('vb');
let wanted = null; // source frame that should be on screen while paused
let presented = null; // source frame last actually painted by `front` in playback
let presentedAt = 0;

function showSource(src) {
  wanted = src;
  pump();
}
/** Only one seek in flight; the newest request wins. Keeps scrubbing responsive. */
function pump() {
  if (wanted === null || front.seeking || !media || front.readyState === 0) return;
  const t = insideFrame(wanted);
  wanted = null;
  if (Math.abs(front.currentTime - t) > 1e-5) front.currentTime = t;
}
for (const v of [front, back]) {
  v.addEventListener('seeked', () => { if (v === front) pump(); });
  // Keeps cuts working if the window is hidden and animation frames stop.
  v.addEventListener('timeupdate', () => { if (playing > 0 && v === front && performance.now() - lastLoop > 100) tickPlayback(); });
  const painted = (now, meta) => {
    if (v === front && media) {
      presented = frameAt(meta.mediaTime);
      presentedAt = now;
    }
    v.requestVideoFrameCallback(painted);
  };
  v.requestVideoFrameCallback(painted);
}
function applyVisibility() {
  front.classList.remove('off');
  back.classList.add('off');
  // With nothing left on the timeline there is nothing to show.
  front.style.opacity = media && clips.length ? 1 : 0;
  applyVolume();
}
let muted = false;
function applyVolume() {
  for (const v of [front, back]) v.volume = +$('volume').value;
  front.muted = muted;
  back.muted = true;
  document.body.classList.toggle('muted', muted);
}

/* ---------- playback ---------- */
let playing = 0; // 0 = stopped, >0 forward speed, <0 reverse speed
let playIndex = 0; // clip being played
let reverse = null; // { time, frame }
let holding = false; // frozen on a clip's last frame until the next clip is ready

function cueNext() {
  // Next clip that is not simply the continuation of this one in the source.
  let i = playIndex + 1;
  while (i < clips.length && clips[i].in === clips[i - 1].out) i++;
  if (i < clips.length) {
    back.pause();
    back.currentTime = media.times[clips[i].in] + 0.0005;
  }
}

function play(speed = 1) {
  if (!media || !clips.length || trimDrag) return;
  halt();
  if (speed > 0 && playhead >= lastFrame()) setPlayhead(0);
  if (speed < 0 && playhead === 0) return;
  playing = speed;
  presented = null;
  holding = false;
  document.body.classList.add('playing');
  changed();
  if (speed < 0) {
    reverse = { time: performance.now(), frame: playhead };
    return;
  }
  const at = T.locate(clips, playhead);
  playIndex = at.index;
  wanted = null;
  front.currentTime = media.times[at.src] + 0.0005;
  front.playbackRate = back.playbackRate = speed;
  front.play().catch(() => {});
  cueNext();
}
function halt() {
  front.pause();
  back.pause();
  playing = 0;
  document.body.classList.remove('playing');
}
function pause() {
  if (!playing) return;
  const forward = playing > 0;
  halt();
  if (forward && presented !== null) {
    // Stop on the frame the viewer saw last, provided it belongs to this clip.
    const c = clips[playIndex];
    if (c && presented >= c.in && presented < c.out) playhead = T.startOf(clips, playIndex) + presented - c.in;
  }
  setPlayhead(playhead);
}
const togglePlay = () => (playing ? pause() : play(1));

let refresh = 1 / 60; // display refresh interval, measured in onFrame
/** Has this clip run its course? Answers slightly early (about a refresh), because the
 *  browser paints ahead and being late would flash the first removed frame. */
function clipOver(c) {
  if (front.ended) return true;
  const end = media.times[c.out];
  const length = end - media.times[c.out - 1]; // duration of the clip's last frame
  const margin = Math.min(Math.max(refresh * 1.5, 0.016) * front.playbackRate, 0.7 * length);
  if (front.currentTime >= end - margin) return true;
  // The media clock can lag the picture just after a start, so check what was painted too.
  if (presented === null || presented < c.out - 1) return false;
  return presented >= c.out
    || ((performance.now() - presentedAt) / 1000) * front.playbackRate >= length - margin;
}

function tickPlayback() {
  if (playing < 0) {
    const f = reverse.frame - Math.floor(((performance.now() - reverse.time) / 1000) * media.fps * -playing);
    setPlayhead(f, false);
    if (f <= 0) pause();
    return;
  }
  let c = clips[playIndex];
  // Cross any joins that continue straight on in the source.
  while (clips[playIndex + 1]?.in === c.out && clipOver(c)) c = clips[++playIndex];
  if (holding || clipOver(c)) {
    if (playIndex + 1 >= clips.length) {
      presented = null;
      playhead = lastFrame();
      pause();
      return;
    }
    if (back.seeking || back.readyState < 2) { // next clip still loading: hold
      if (!holding) {
        holding = true;
        front.pause();
        front.currentTime = insideFrame(c.out - 1);
      }
      return;
    }
    holding = false;
    playIndex++;
    front.pause();
    [front, back] = [back, front];
    presented = null;
    applyVisibility();
    front.play().catch(() => {});
    c = clips[playIndex];
    cueNext();
  }
  const src = clamp(frameAt(front.currentTime), c.in, c.out - 1);
  playhead = T.startOf(clips, playIndex) + src - c.in;
  followPlayhead();
  changed();
}

function setPlayhead(frame, stop = true) {
  if (stop && playing) halt();
  playhead = clamp(Math.round(frame), 0, lastFrame());
  const at = T.locate(clips, playhead);
  if (at && !trimDrag) showSource(at.src);
  followPlayhead();
  changed();
}
const step = (n) => setPlayhead(pauseThenGet() + n);
function pauseThenGet() {
  pause();
  return playhead;
}
function jumpEdit(dir) {
  const at = pauseThenGet();
  const pts = T.editPoints(clips).map((p) => Math.min(p, lastFrame()));
  const to = dir > 0 ? pts.find((p) => p > at) : pts.reverse().find((p) => p < at);
  if (to !== undefined) setPlayhead(to);
}

/* ---------- editing ---------- */
const snapshot = () => ({ clips, marks });
/** Apply a new clip list as one undoable step; the playhead and marks stay on their footage. */
function commit(next) {
  if (next === clips) return;
  pause();
  undoStack.push(snapshot());
  redoStack = [];
  // An In mark on removed footage moves forward to what follows; an Out mark moves back.
  const src = (f) => (f === null ? null : T.locate(clips, f)?.src ?? null);
  const anchor = src(playhead);
  const mi = src(marks.in);
  const mo = src(marks.out);
  clips = next;
  const n = total();
  let a = mi === null ? null : T.srcToSeq(clips, mi);
  let b = mo === null ? null : T.srcToSeq(clips, mo + 1) - 1;
  if (a !== null && a >= n) a = null;
  if (b !== null && b < 0) b = null;
  if (a !== null && b !== null && b < a) a = b = null;
  marks = { in: a, out: b };
  afterEdit(anchor === null ? 0 : T.srcToSeq(clips, anchor));
}
function afterEdit(frame) {
  const ids = new Set(clips.map((c) => c.id));
  selected = new Set([...selected].filter((id) => ids.has(id)));
  hover = null; // it refers to a position in the old clip list
  fitOrClampView();
  setPlayhead(frame);
  applyVisibility();
  updateDirty();
  updateButtons();
}
function travel(from, to) {
  if (!from.length || trimDrag) return;
  pause();
  const anchor = T.locate(clips, playhead)?.src ?? 0;
  to.push(snapshot());
  ({ clips, marks } = from.pop());
  afterEdit(T.srcToSeq(clips, anchor));
}
const sameEdit = (a, b) => JSON.stringify(T.ranges(a)) === JSON.stringify(T.ranges(b));
const updateDirty = () => api.setDirty(!sameEdit(clips, savedClips));

function splitAt(frame) { commit(T.split(clips, frame)); }
function trimToPlayhead(edge) {
  const at = T.locate(clips, pauseThenGet());
  if (!at) return;
  commit(T.trim(clips, at.index, edge, at.src, media.frameCount));
}
const markedRange = () => (marks.in === null && marks.out === null ? null
  : { a: marks.in ?? 0, b: (marks.out ?? lastFrame()) + 1 });
function remove() {
  pause();
  if (selected.size) return commit(T.remove(clips, selected));
  const r = markedRange();
  if (!r) return;
  commit(T.extract(clips, r.a, r.b));
  clearMarks();
}
function keepRange() {
  const r = markedRange();
  if (!r) return;
  commit(T.keep(clips, r.a, r.b));
  clearMarks();
}
function clearMarks() {
  marks = { in: null, out: null };
  updateButtons();
}
function setMark(which) {
  const f = pauseThenGet();
  if (!clips.length) return;
  marks = { ...marks, [which]: f };
  if (marks.in !== null && marks.out !== null && marks.out < marks.in) marks[which === 'in' ? 'out' : 'in'] = null;
  selected = new Set(); // Remove now means "remove the marked range"
  updateButtons();
}
function setTool(t) {
  tool = t;
  $('tool-select').classList.toggle('on', t === 'select');
  $('tool-razor').classList.toggle('on', t === 'razor');
  changed();
}
function updateButtons() {
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
  $('keep').disabled = $('clear').disabled = !markedRange();
  $('del').disabled = !selected.size && !markedRange();
  $('export').disabled = !media || !clips.length;
  changed();
}

/* ---------- timeline view ---------- */
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
// Ruler, clips and waveform are costly to draw, so they are kept on a layer of their
// own that is only redrawn when they change - not for every playhead movement.
const layer = document.createElement('canvas');
const lctx = layer.getContext('2d');
let layerKey = [];
const RULER = 26;
const PAD = 12;
const EDGE = 7;
const ACCENT = '#e8a33d'; // selection, marks and trim handles; same as --accent in style.css
let cw = 0;
let ch = 0;
let ppf = 1; // pixels per frame
let scrollX = 0;
let fitted = true;
let queued = false;
/** Ask for one redraw. Nothing runs between requests, so an idle window uses no CPU. */
function changed() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(onFrame);
}

const cursorX = (e) => e.clientX - canvas.getBoundingClientRect().left;
const toX = (f) => PAD + f * ppf - scrollX;
const toFrame = (x) => (x - PAD + scrollX) / ppf;
const fitPpf = () => (cw - PAD * 2) / Math.max(1, total());
const maxPpf = () => Math.max(40, fitPpf());
const maxScroll = () => Math.max(0, total() * ppf + PAD * 2 - cw);

function clampView() {
  ppf = clamp(ppf, Math.min(fitPpf(), maxPpf()), maxPpf());
  scrollX = clamp(scrollX, 0, maxScroll());
  changed();
}
function fitOrClampView() {
  if (fitted) { ppf = fitPpf(); scrollX = 0; }
  clampView();
}
function zoom(factor, x = toX(playhead)) {
  if (!media) return;
  if (x < 0 || x > cw) x = cw / 2;
  const f = toFrame(x);
  ppf *= factor;
  ppf = clamp(ppf, fitPpf(), maxPpf());
  fitted = ppf <= fitPpf() * 1.0001;
  scrollX = f * ppf + PAD - x;
  clampView();
}
function zoomFit() { fitted = true; fitOrClampView(); }
function followPlayhead() {
  if (fitted || drag) return;
  const x = toX(playhead);
  if (x < 0 || x > cw - 10) { scrollX += playing > 0 ? x - 40 : x - cw / 2; clampView(); }
}

new ResizeObserver(() => {
  const r = canvas.getBoundingClientRect();
  cw = r.width;
  ch = r.height;
  canvas.width = Math.round(cw * devicePixelRatio);
  canvas.height = Math.round(ch * devicePixelRatio);
  fitOrClampView();
}).observe(canvas);

function drawRuler() {
  const fps = media.fps;
  const steps = [1, 2, 5, 10, ...[1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].map((s) => s * fps)].filter((s, i) => i > 3 || s < fps);
  const major = steps.find((s) => s * ppf >= 96) ?? steps[steps.length - 1];
  lctx.font = '11px "Segoe UI", sans-serif';
  lctx.textBaseline = 'alphabetic';
  const from = Math.max(0, Math.floor(toFrame(0) / major));
  const to = Math.ceil(toFrame(cw) / major);
  for (let i = from; i <= to; i++) {
    const x = Math.round(toX(i * major)) + 0.5;
    lctx.fillStyle = '#4b4f54';
    lctx.fillRect(x, RULER - 8, 1, 8);
    for (let k = 1; k < 5; k++) if (major * ppf > 60) lctx.fillRect(Math.round(x + (k * major * ppf) / 5), RULER - 4, 1, 4);
    lctx.fillStyle = '#92979c';
    lctx.fillText(timecode(Math.round(i * major)), x + 4, 13);
  }
}

function drawClip(g, c, x0, x1, isSelected) {
  const y = RULER + 6;
  const h = ch - RULER - 12;
  const l = Math.max(x0, -4);
  const r = Math.min(x1, cw + 4);
  if (r <= l) return;
  g.fillStyle = isSelected ? '#4d6b85' : '#34495b';
  g.beginPath();
  g.roundRect(x0 + 0.5, y, Math.max(1, x1 - x0 - 1), h, 3);
  g.fill();
  if (peaks) {
    g.fillStyle = isSelected ? '#a9c6dd' : '#7fa0ba';
    const mid = y + h / 2;
    const amp = h / 2 - 6;
    for (let x = Math.ceil(l) + 1; x < r - 1; x++) {
      const f0 = c.in + (x - x0) / ppf;
      const a = Math.floor(timeAt(f0) * PEAKS_PER_SECOND);
      const b = Math.max(a + 1, Math.ceil(timeAt(f0 + 1 / ppf) * PEAKS_PER_SECOND));
      let p = 0;
      for (let i = a; i < b; i++) if (peaks[i] > p) p = peaks[i];
      const v = Math.max(0.5, (p / 255) * amp);
      g.fillRect(x, mid - v, 1, v * 2);
    }
  }
  if (isSelected) {
    g.strokeStyle = ACCENT;
    g.lineWidth = 2;
    g.stroke();
  }
}

function drawLayer() {
  const key = [media, peaks, clips, selected, trimDrag, ppf, scrollX, canvas.width, canvas.height, devicePixelRatio];
  if (key.every((v, i) => v === layerKey[i])) return;
  layerKey = key;
  layer.width = canvas.width; // also clears it
  layer.height = canvas.height;
  lctx.scale(devicePixelRatio, devicePixelRatio);
  drawRuler();
  let s = 0;
  clips.forEach((c, i) => {
    const len = c.out - c.in;
    if (trimDrag?.index !== i) drawClip(lctx, c, toX(s), toX(s + len), selected.has(c.id));
    s += len;
  });
}

function draw() {
  if (!media || !canvas.width || !canvas.height) return;
  drawLayer();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(layer, 0, 0);
  ctx.scale(devicePixelRatio, devicePixelRatio);
  const y = RULER + 6;
  const h = ch - RULER - 12;
  if (trimDrag) {
    // The dragged edge follows the cursor; a head trim closes its gap on release.
    const c = clips[trimDrag.index];
    const x0 = toX(T.startOf(clips, trimDrag.index) + (trimDrag.edge === 'in' ? c.in - trimDrag.original.in : 0));
    drawClip(ctx, c, x0, x0 + (c.out - c.in) * ppf, true);
    const ex = trimDrag.edge === 'in' ? x0 : x0 + (c.out - c.in) * ppf;
    ctx.fillStyle = ACCENT;
    ctx.fillRect(ex - 2, y - 3, 4, h + 6);
  } else if (hover?.edge) {
    const x = toX(hover.edge === 'in' ? hover.start : hover.start + clips[hover.index].out - clips[hover.index].in);
    ctx.fillStyle = ACCENT;
    ctx.fillRect(hover.edge === 'in' ? x : x - 3, y, 3, h);
  } else if (tool === 'razor' && hover?.frame != null) {
    ctx.fillStyle = '#ff6b5e';
    ctx.fillRect(Math.round(toX(hover.frame)), y, 1, h);
  }

  const r = markedRange();
  if (r) {
    ctx.fillStyle = 'rgba(232,163,61,.22)';
    ctx.fillRect(toX(r.a), 0, (r.b - r.a) * ppf, ch);
    ctx.fillStyle = ACCENT;
    if (marks.in !== null) ctx.fillRect(toX(r.a), 0, 2, RULER);
    if (marks.out !== null) ctx.fillRect(toX(r.b) - 2, 0, 2, RULER);
  }

  if (clips.length) {
    const x = Math.round(toX(playhead));
    ctx.fillStyle = 'rgba(255,255,255,.14)'; // width of the current frame when zoomed in
    if (ppf > 3) ctx.fillRect(x, RULER, ppf, ch);
    ctx.fillStyle = '#f2f3f4';
    ctx.fillRect(x, RULER - 8, 1, ch);
    ctx.beginPath();
    ctx.moveTo(x - 6, RULER - 14);
    ctx.lineTo(x + 7, RULER - 14);
    ctx.lineTo(x + 7, RULER - 8);
    ctx.lineTo(x + 0.5, RULER - 1);
    ctx.lineTo(x - 6, RULER - 8);
    ctx.fill();
  } else {
    ctx.fillStyle = '#92979c';
    ctx.font = '13px "Segoe UI", sans-serif';
    ctx.fillText('Timeline is empty. Press Ctrl+Z to undo.', PAD, y + h / 2);
  }

  const full = maxScroll() <= 0.5;
  const thumb = $('thumb');
  thumb.classList.toggle('full', full);
  if (!full) {
    const content = total() * ppf + PAD * 2;
    const w = Math.max(24, (cw * cw) / content);
    thumb.style.width = `${w}px`;
    thumb.style.left = `${(scrollX / maxScroll()) * (cw - w)}px`;
  }
  $('tc').textContent = timecode(playhead);
  $('duration').textContent = timecode(total());
}

/* ---------- timeline mouse ---------- */
let hover = null;
let drag = null; // 'scrub' while moving the playhead
let trimDrag = null; // { index, edge, original, base, startX }

function hit(e) {
  const r = canvas.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  if (!media || y < RULER + 2) return { x, y };
  const f = toFrame(x);
  if (tool === 'razor') {
    // Cut at the nearest frame boundary; snap to the playhead when close.
    let frame = Math.round(f);
    if (Math.abs(toX(playhead) - x) < EDGE) frame = playhead;
    return frame > 0 && frame < total() ? { x, y, frame } : { x, y };
  }
  let s = 0;
  for (let i = 0; i < clips.length; i++) {
    const len = clips[i].out - clips[i].in;
    const zone = Math.min(EDGE, (len * ppf) / 3);
    const before = i === 0 ? EDGE : 0; // the outer ends can be grabbed from outside
    const after = i === clips.length - 1 ? EDGE : 0;
    const x0 = toX(s);
    const x1 = toX(s + len);
    if (x >= x0 - before && x < x0 + zone) return { x, y, index: i, edge: 'in', start: s };
    if (x >= x1 - zone && x < x1 + after) return { x, y, index: i, edge: 'out', start: s };
    if (x >= x0 && x < x1) return { x, y, index: i, start: s };
    s += len;
  }
  return { x, y };
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !media || !clips.length) return;
  document.activeElement?.blur();
  pause();
  const h = hit(e);
  canvas.setPointerCapture(e.pointerId);
  if (h.y < RULER + 2) {
    drag = 'scrub';
    setPlayhead(Math.floor(toFrame(h.x)));
  } else if (tool === 'razor') {
    if (h.frame != null) splitAt(h.frame);
  } else if (h.edge) {
    trimDrag = { index: h.index, edge: h.edge, original: clips[h.index], base: clips, startX: e.clientX };
    selected = new Set([clips[h.index].id]);
    updateButtons();
    showTrim(e);
  } else if (h.index !== undefined) {
    const id = clips[h.index].id;
    if (e.ctrlKey || e.shiftKey) {
      selected = new Set(selected);
      if (!selected.delete(id)) selected.add(id);
    } else selected = new Set([id]);
    updateButtons();
  } else {
    selected = new Set();
    updateButtons();
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (drag === 'scrub') {
    const x = cursorX(e);
    if (!fitted && (x < 0 || x > cw)) { scrollX += x < 0 ? x / 4 : (x - cw) / 4; clampView(); }
    setPlayhead(Math.floor(toFrame(clamp(x, 0, cw))));
    return;
  }
  if (trimDrag) {
    const { base, index, edge, original, startX } = trimDrag;
    let target = original[edge] + Math.round((e.clientX - startX) / ppf);
    // Snap to the playhead, like Premiere, unless Alt is held.
    const at = T.locate(base, playhead);
    if (!e.altKey && at?.index === index && Math.abs(target - at.src) * ppf < EDGE) target = at.src;
    clips = T.trim(base, index, edge, target, media.frameCount);
    showTrim(e);
    return;
  }
  hover = hit(e);
  canvas.style.cursor = hover.edge ? 'ew-resize' : hover.frame != null ? 'crosshair' : 'default';
  changed();
});

function showTrim(e) {
  const { index, edge, original } = trimDrag;
  const c = clips[index];
  showSource(edge === 'in' ? c.in : c.out - 1);
  const change = edge === 'in' ? original.in - c.in : c.out - original.out;
  const tip = $('tip');
  tip.hidden = false;
  tip.textContent = `${change < 0 ? '−' : '+'}${timecode(Math.abs(change))}   Clip ${timecode(c.out - c.in)}`;
  tip.style.left = `${clamp(cursorX(e) + 14, 4, cw - tip.offsetWidth - 4)}px`;
  changed();
}

function endDrag(apply) {
  drag = null;
  if (!trimDrag) return;
  const result = clips;
  const { base } = trimDrag;
  clips = base;
  trimDrag = null;
  $('tip').hidden = true;
  if (apply && result !== base) commit(result);
  else setPlayhead(playhead);
}
canvas.addEventListener('pointerup', () => endDrag(true));
canvas.addEventListener('pointercancel', () => endDrag(false));
canvas.addEventListener('pointerleave', () => { if (!trimDrag) { hover = null; changed(); } });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!media || trimDrag) return;
  if (e.ctrlKey || e.altKey) zoom(Math.exp(-e.deltaY * 0.002), cursorX(e));
  else { scrollX += e.deltaY + e.deltaX; clampView(); }
}, { passive: false });

$('thumb').addEventListener('pointerdown', (e) => {
  const thumb = $('thumb');
  thumb.setPointerCapture(e.pointerId);
  const x0 = e.clientX;
  const s0 = scrollX;
  const move = (ev) => {
    scrollX = s0 + ((ev.clientX - x0) / Math.max(1, cw - thumb.offsetWidth)) * maxScroll();
    clampView();
  };
  thumb.addEventListener('pointermove', move);
  thumb.addEventListener('lostpointercapture', () => thumb.removeEventListener('pointermove', move), { once: true });
});

/* ---------- loading ---------- */
let statusTimer;
function status(text, error = false) {
  clearTimeout(statusTimer);
  const s = $('status');
  s.hidden = !text;
  s.textContent = text ?? '';
  s.classList.toggle('error', error);
  if (error) statusTimer = setTimeout(() => status(null), 8000);
}

/** Resolve once the element can show a frame; false when it cannot play the file. */
function attach(v, url) {
  return new Promise((resolve) => {
    const done = (ok) => () => {
      v.removeEventListener('loadeddata', yes);
      v.removeEventListener('error', no);
      resolve(ok && v.videoWidth > 0);
    };
    const yes = done(true);
    const no = done(false);
    v.addEventListener('loadeddata', yes);
    v.addEventListener('error', no);
    v.src = url;
  });
}
const PLAYABLE_AUDIO = /^(aac|mp3|opus|vorbis|flac|pcm_(s16le|s24le|f32le|u8))$/;

let loadId = 0;
async function load(file) {
  if (!file || exporting) return;
  if (trimDrag) endDrag(false);
  pause();
  const id = ++loadId;
  status('Loading…');
  const r = await api.load(file);
  if (id !== loadId) return;
  if (!r.ok) return status(r.cancelled ? null : `Could not open this file.\n${r.error}`, !r.cancelled);
  if (!r.value) return status(null);

  media = r.value;
  peaks = null;
  clips = savedClips = T.create(media.frameCount);
  selected = new Set();
  marks = { in: null, out: null };
  undoStack = [];
  redoStack = [];
  playhead = 0;
  fitted = true;
  wanted = null;
  hover = null;
  document.body.classList.remove('empty');
  $('name').textContent = media.name;
  for (const v of [front, back]) v.removeAttribute('src');
  fitOrClampView();
  applyVisibility();
  updateButtons();

  let ok = !media.counted && (!media.audioCodec || PLAYABLE_AUDIO.test(media.audioCodec));
  if (ok) ok = await attach(front, media.url);
  if (id !== loadId) return;
  if (!ok) {
    status('Preparing preview…');
    const p = await api.proxy();
    if (id !== loadId) return;
    if (!p.ok) return status(p.cancelled ? null : `Could not prepare a preview.\n${p.error}`, !p.cancelled);
    media.url = p.value;
    await attach(front, media.url);
  }
  await attach(back, media.url);
  if (id !== loadId) return;
  status(null);
  setPlayhead(playhead);

  if (media.audioCodec) {
    const w = await api.waveform();
    if (id === loadId && w.ok) { peaks = w.value; changed(); }
  }
}
api.onProxyProgress((p) => status(`Preparing preview… ${Math.round(p * 100)}%`));
api.onOpenFile(load);

async function openDialog() {
  const r = await api.openDialog();
  if (r.ok && r.value) load(r.value);
}
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('drop');
  const f = e.dataTransfer.files[0];
  if (f) load(api.pathOf(f));
});

/* ---------- export ---------- */
let exporting = false;
let gpuChecked = false;
function openExport() {
  if (!media || !clips.length || $('exportDialog').open) return;
  pause();
  exportView('ready');
  $('exportInfo').textContent = `${timecode(total())} from ${clips.length} clip${clips.length === 1 ? '' : 's'}. Video is re-encoded so cuts land on the exact frame.`;
  $('exportDialog').showModal();
  if (gpuChecked) return;
  gpuChecked = true;
  api.hasGpu().then((r) => { if (r.ok && r.value) $('encoder').add(new Option('GPU (fastest)', 'gpu')); });
}
function exportView(state, message = '') {
  const running = state === 'running';
  exporting = running;
  $('exportOptions').hidden = state !== 'ready' && state !== 'error';
  $('exportProgress').hidden = !running;
  $('exportGo').hidden = running || state === 'done';
  $('exportShow').hidden = state !== 'done';
  $('exportCancel').textContent = running ? 'Stop' : state === 'done' ? 'Close' : 'Cancel';
  $('exportMessage').textContent = message;
  $('exportMessage').classList.toggle('error', state === 'error');
}
async function runExport() {
  const edit = clips;
  $('exportGo').disabled = true;
  const r = await api.export(T.ranges(edit), { quality: $('quality').value, gpu: $('encoder').value === 'gpu' });
  $('exportGo').disabled = false;
  if (r.ok && !r.value) return exportView('ready'); // save dialog dismissed
  if (!r.ok) return exportView(r.cancelled ? 'ready' : 'error', r.cancelled ? 'Export stopped.' : r.error);
  savedClips = edit;
  updateDirty();
  exportView('done', `Saved ${r.value.path}\n${r.value.size < 1e6 ? `${Math.ceil(r.value.size / 1e3)} KB` : `${(r.value.size / 1e6).toFixed(1)} MB`}`);
}
api.onExportProgress((p) => {
  if (!exporting) exportView('running');
  $('exportProgress').value = p;
  $('exportMessage').textContent = `Exporting… ${Math.round(p * 100)}%`;
});
$('exportGo').onclick = runExport;
$('exportShow').onclick = () => api.showExport();
$('exportCancel').onclick = () => (exporting ? api.cancelExport() : $('exportDialog').close());
$('exportDialog').addEventListener('cancel', (e) => { if (exporting || $('exportGo').disabled) e.preventDefault(); });

/* ---------- commands ---------- */
const commands = {
  togglePlay,
  stepBack: () => step(-1),
  stepForward: () => step(1),
  prevEdit: () => jumpEdit(-1),
  nextEdit: () => jumpEdit(1),
  mute: () => { muted = !muted; applyVolume(); },
  selectTool: () => setTool('select'),
  razorTool: () => setTool('razor'),
  split: () => splitAt(pauseThenGet()),
  trimStart: () => trimToPlayhead('in'),
  trimEnd: () => trimToPlayhead('out'),
  del: remove,
  markIn: () => setMark('in'),
  markOut: () => setMark('out'),
  keepRange,
  clearMarks,
  undo: () => travel(undoStack, redoStack),
  redo: () => travel(redoStack, undoStack),
  zoomIn: () => zoom(1.6),
  zoomOut: () => zoom(1 / 1.6),
  zoomFit,
  back5: () => step(-5),
  forward5: () => step(5),
  home: () => setPlayhead(0),
  end: () => setPlayhead(lastFrame()),
  stop: pause,
  forward: () => play(playing > 0 ? Math.min(4, playing * 2) : 1),
  reverse: () => play(playing < 0 ? Math.max(-4, playing * 2) : -1),
};
const keys = {
  ' ': 'togglePlay', arrowleft: 'stepBack', arrowright: 'stepForward', arrowup: 'prevEdit', arrowdown: 'nextEdit',
  'shift+arrowleft': 'back5', 'shift+arrowright': 'forward5', home: 'home', end: 'end',
  j: 'reverse', k: 'stop', l: 'forward', m: 'mute', v: 'selectTool', c: 'razorTool',
  s: 'split', 'ctrl+k': 'split', q: 'trimStart', w: 'trimEnd', delete: 'del', backspace: 'del',
  i: 'markIn', o: 'markOut', x: 'clearMarks', 'shift+k': 'keepRange',
  'ctrl+z': 'undo', 'ctrl+shift+z': 'redo', 'ctrl+y': 'redo',
  '=': 'zoomIn', '+': 'zoomIn', 'shift++': 'zoomIn', '-': 'zoomOut', '\\': 'zoomFit',
};
const repeatable = new Set(['stepBack', 'stepForward', 'back5', 'forward5', 'prevEdit', 'nextEdit', 'undo', 'redo', 'zoomIn', 'zoomOut']);

window.addEventListener('keydown', (e) => {
  const key = `${e.ctrlKey ? 'ctrl+' : ''}${e.shiftKey ? 'shift+' : ''}${e.key.toLowerCase()}`;
  if (key === 'f11') { e.preventDefault(); api.toggleFullscreen(); return; }
  if (document.querySelector('dialog[open]')) return;
  if (trimDrag) {
    e.preventDefault();
    if (key === 'escape') endDrag(false);
    return;
  }
  if (key === 'ctrl+o') { e.preventDefault(); openDialog(); return; }
  if (key === 'ctrl+e' || key === 'ctrl+m') { e.preventDefault(); openExport(); return; }
  if (key === 'shift+?' || key === 'f1') { e.preventDefault(); $('helpDialog').showModal(); return; }
  if (key === 'escape') { selected = new Set(); updateButtons(); return; }
  const cmd = keys[key];
  if (!cmd || !media) return;
  e.preventDefault();
  if (e.repeat && !repeatable.has(cmd)) return;
  commands[cmd]();
});
// Buttons must not keep focus, or Space would press them again instead of playing.
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.closest('dialog')) return;
  if (b.dataset.cmd && media && !trimDrag) commands[b.dataset.cmd]();
  b.blur();
});
$('viewer').addEventListener('click', (e) => { if (media && e.target.tagName === 'VIDEO') togglePlay(); });
$('open').onclick = $('open2').onclick = openDialog;
$('export').onclick = openExport;
$('help').onclick = () => $('helpDialog').showModal();
$('volume').oninput = () => { muted = false; applyVolume(); };
$('volume').onchange = () => $('volume').blur();

let lastLoop = 0;
function onFrame(now) {
  queued = false;
  const dt = (now - lastLoop) / 1000;
  lastLoop = now;
  if (playing) {
    if (dt > 0.002 && dt < 0.04) refresh += (dt - refresh) * 0.1;
    changed();
    tickPlayback();
  }
  draw();
}
applyVisibility();
updateButtons();

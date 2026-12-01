/*
 * Pure edit model. Used by the renderer (as a <script>) and by node tests.
 *
 * A timeline is a list of clips { id, in, out } in SOURCE frames, `out` exclusive.
 * Invariant: clips are sorted and never overlap, so each source frame appears at
 * most once and the timeline is always gapless (every edit ripples).
 * Functions never mutate their input; they return the same array if nothing changed.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Timeline = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  let nextId = 1;
  const make = (a, b) => ({ id: nextId++, in: a, out: b });
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const create = (frameCount) => (frameCount > 0 ? [make(0, frameCount)] : []);

  const total = (clips) => clips.reduce((n, c) => n + c.out - c.in, 0);

  /** Sequence frame at which clip i starts. */
  function startOf(clips, i) {
    let s = 0;
    for (let k = 0; k < i; k++) s += clips[k].out - clips[k].in;
    return s;
  }

  /** Sequence frame -> { index, start, src }, or null when out of range. */
  function locate(clips, seq) {
    if (seq < 0) return null;
    let start = 0;
    for (let index = 0; index < clips.length; index++) {
      const len = clips[index].out - clips[index].in;
      if (seq < start + len) return { index, start, src: clips[index].in + seq - start };
      start += len;
    }
    return null;
  }

  /** Source frame -> sequence frame; a removed frame maps to the point where it was. */
  function srcToSeq(clips, src) {
    let seq = 0;
    for (const c of clips) {
      if (src < c.in) break;
      if (src < c.out) return seq + src - c.in;
      seq += c.out - c.in;
    }
    return seq;
  }

  /** All edit points as sequence frames, including 0 and the end. */
  function editPoints(clips) {
    const points = [0];
    for (const c of clips) points.push(points[points.length - 1] + c.out - c.in);
    return points;
  }

  /** Cut so that a new clip begins at sequence frame `seq`. */
  function split(clips, seq) {
    const at = locate(clips, seq);
    if (!at || seq === at.start) return clips;
    const c = clips[at.index];
    const next = clips.slice();
    next.splice(at.index, 1, { ...c, out: at.src }, make(at.src, c.out));
    return next;
  }

  function remove(clips, ids) {
    const next = clips.filter((c) => !ids.has(c.id));
    return next.length === clips.length ? clips : next;
  }

  /** Remove sequence frames [a, b). */
  function extract(clips, a, b) {
    if (b <= a) return clips;
    const next = [];
    let start = 0;
    let changed = false;
    for (const c of clips) {
      const end = start + c.out - c.in;
      const lo = clamp(a, start, end);
      const hi = clamp(b, start, end);
      if (hi <= lo) next.push(c);
      else {
        changed = true;
        if (lo > start) next.push({ ...c, out: c.in + lo - start });
        if (hi < end) {
          const tail = c.in + hi - start;
          next.push(lo > start ? make(tail, c.out) : { ...c, in: tail });
        }
      }
      start = end;
    }
    return changed ? next : clips;
  }

  /** Keep only sequence frames [a, b). */
  function keep(clips, a, b) {
    return extract(extract(clips, b, total(clips)), 0, a);
  }

  /**
   * Ripple-trim one edge of clip i to source frame `frame`. An edge can be pulled
   * back out to restore trimmed footage, up to the neighbouring clip or media end.
   */
  function trim(clips, i, edge, frame, frameCount) {
    const c = clips[i];
    if (!c) return clips;
    const lo = edge === 'in' ? (i > 0 ? clips[i - 1].out : 0) : c.in + 1;
    const hi = edge === 'in' ? c.out - 1 : i < clips.length - 1 ? clips[i + 1].in : frameCount;
    const v = clamp(Math.round(frame), lo, hi);
    if (v === c[edge]) return clips;
    const next = clips.slice();
    next[i] = { ...c, [edge]: v };
    return next;
  }

  /** Ranges to render: joins clips that are still contiguous in the source. */
  function ranges(clips) {
    const out = [];
    for (const c of clips) {
      const last = out[out.length - 1];
      if (last && last.out === c.in) last.out = c.out;
      else out.push({ in: c.in, out: c.out });
    }
    return out;
  }

  return { create, total, startOf, locate, srcToSeq, editPoints, split, remove, extract, keep, trim, ranges };
});

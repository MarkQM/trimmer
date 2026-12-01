'use strict';
const test = require('node:test');
const assert = require('node:assert');
const T = require('../src/timeline');
const r = (c) => c.map((x) => [x.in, x.out]);

test('split, remove, locate, srcToSeq', () => {
  let c = T.create(100);
  assert.equal(T.split(c, 0), c);
  assert.equal(T.split(c, 100), c);
  c = T.split(T.split(c, 30), 60);
  assert.deepEqual(r(c), [[0, 30], [30, 60], [60, 100]]);
  c = T.remove(c, new Set([c[1].id]));
  assert.deepEqual(r(c), [[0, 30], [60, 100]]);
  assert.equal(T.locate(c, 29).src, 29);
  assert.equal(T.locate(c, 30).src, 60);
  assert.equal(T.locate(c, 70), null);
  assert.equal(T.srcToSeq(c, 45), 30);
  assert.equal(T.srcToSeq(c, 61), 31);
  assert.deepEqual(T.editPoints(c), [0, 30, 70]);
});

test('extract and keep', () => {
  let c = T.create(100);
  assert.deepEqual(r(T.extract(c, 20, 40)), [[0, 20], [40, 100]]);
  assert.deepEqual(r(T.keep(c, 20, 40)), [[20, 40]]);
  c = T.extract(c, 20, 40);
  assert.deepEqual(r(T.extract(c, 10, 30)), [[0, 10], [50, 100]]);
  assert.deepEqual(r(T.keep(c, 10, 30)), [[10, 20], [40, 50]]);
  assert.deepEqual(T.extract(c, 0, 80), []);
  assert.equal(new Set(T.extract(T.create(10), 3, 5).map((x) => x.id)).size, 2);
});

test('trim clamps to neighbours and media, and restores footage', () => {
  const c = T.extract(T.create(100), 20, 40);
  assert.deepEqual(r(T.trim(c, 0, 'out', 99, 100)), [[0, 40], [40, 100]]);
  assert.deepEqual(r(T.trim(c, 1, 'in', -5, 100)), [[0, 20], [20, 100]]);
  assert.deepEqual(r(T.trim(c, 1, 'in', 500, 100)), [[0, 20], [99, 100]]);
  assert.deepEqual(r(T.trim(c, 1, 'out', 0, 100)), [[0, 20], [40, 41]]);
  assert.deepEqual(r(T.trim(c, 1, 'out', 500, 100)), [[0, 20], [40, 100]]);
});

test('ranges joins contiguous clips', () => {
  const c = T.split(T.extract(T.create(100), 20, 40), 50);
  assert.equal(c.length, 3);
  assert.deepEqual(T.ranges(c), [{ in: 0, out: 20 }, { in: 40, out: 100 }]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_LAYERS,
  DEFAULT_MIN_LAYERS,
  DEFAULT_VRAM_BUDGET_BYTES,
  RingBufferState,
  computeRingCapacity,
} from '../src/ring-buffer.js';

test('computeRingCapacity respects minLayers for small delays within VRAM budget', () => {
  const cap = computeRingCapacity(960, 540, 4);
  assert.equal(cap, DEFAULT_MIN_LAYERS);
});

test('computeRingCapacity scales to requestedDelay + 1 when above minLayers', () => {
  const cap = computeRingCapacity(960, 540, 30);
  assert.equal(cap, 31);
});

test('computeRingCapacity clamps to maxLayers when budget permits more', () => {
  const cap = computeRingCapacity(320, 240, 500, DEFAULT_MAX_LAYERS, DEFAULT_VRAM_BUDGET_BYTES);
  assert.equal(cap, DEFAULT_MAX_LAYERS);
});

test('computeRingCapacity clamps strictly to VRAM budget at 4K and 8K resolutions', () => {
  const cap4k = computeRingCapacity(3840, 2160, 60);
  // 3840 * 2160 * 4 = 33,177,600 bytes -> floor(512 MiB / 33,177,600) = 16
  assert.equal(cap4k, 16);
  assert.ok(cap4k * 3840 * 2160 * 4 <= DEFAULT_VRAM_BUDGET_BYTES);

  const cap8k = computeRingCapacity(7680, 4320, 60);
  // 7680 * 4320 * 4 = 132,710,400 bytes -> floor(512 MiB / 132,710,400) = 4
  assert.equal(cap8k, 4);
  assert.ok(cap8k * 7680 * 4320 * 4 <= DEFAULT_VRAM_BUDGET_BYTES);
});

test('computeRingCapacity honors custom vramBudgetBytes even below minLayers', () => {
  const budget = 10 * 1024 * 1024;
  // 1000 * 1000 * 4 = 4,000,000 bytes -> 2 layers
  const cap = computeRingCapacity(1000, 1000, 10, 128, budget);
  assert.equal(cap, 2);
});

test('computeRingCapacity rejects invalid dimensions, minLayers, maxLayers, or budgets', () => {
  assert.throws(() => computeRingCapacity(0, 540, 4), RangeError);
  assert.throws(() => computeRingCapacity(0.5, 540, 4), RangeError);
  assert.throws(() => computeRingCapacity(960, 0.9, 4), RangeError);
  assert.throws(() => computeRingCapacity(960, -1, 4), RangeError);
  assert.throws(() => computeRingCapacity(960, 540, 4, 0), RangeError);
  assert.throws(() => computeRingCapacity(960, 540, 4, 0.5), RangeError);
  assert.throws(() => computeRingCapacity(960, 540, 4, 128, 0), RangeError);
  assert.throws(() => computeRingCapacity(960, 540, 4, 128, 1e9, 0), RangeError);
  assert.throws(() => computeRingCapacity(960, 540, 4, 128, 1e9, Number.NaN), RangeError);
  assert.throws(() => computeRingCapacity(960, 540, 4, 128, 1e9, Number.POSITIVE_INFINITY), RangeError);
});

test('RingBufferState clamps delay before fill and wraps around cleanly', () => {
  const rb = new RingBufferState(4, 320, 240);
  assert.equal(rb.getIndex(0), -1);
  assert.equal(rb.getFreezeIndex(), -1);

  assert.equal(rb.push(), 0);
  assert.equal(rb.getIndex(0), 0);
  // Only 1 frame pushed, delay 3 clamps to index 0
  assert.equal(rb.getIndex(3), 0);

  assert.equal(rb.push(), 1);
  assert.equal(rb.push(), 2);
  assert.equal(rb.getIndex(0), 2);
  assert.equal(rb.getIndex(1), 1);
  assert.equal(rb.getIndex(2), 0);
  assert.equal(rb.getIndex(10), 0);

  // Overflow wrap-around: push 2 more (total 5 -> head = 0)
  assert.equal(rb.push(), 3);
  assert.equal(rb.push(), 0);
  assert.equal(rb.count, 4);
  assert.equal(rb.totalFrames, 5);
  assert.equal(rb.getIndex(0), 0);
  assert.equal(rb.getIndex(1), 3);
  assert.equal(rb.getIndex(2), 2);
  assert.equal(rb.getIndex(3), 1);
  assert.equal(rb.getIndex(99), 1);
});

test('RingBufferState tracks freeze anchor, overwrite state, reset, and VRAM', () => {
  const rb = new RingBufferState(4, 640, 360);
  assert.equal(rb.vramBytes(), 4 * 640 * 360 * 4);

  rb.push(); // 0
  rb.push(); // 1
  assert.equal(rb.getFreezeIndex(), 1);
  assert.equal(rb.setFreeze(0), 0);
  assert.equal(rb.getFreezeIndex(), 0);
  assert.equal(rb.isFreezeOverwritten(), false);

  rb.push(); // 2
  rb.push(); // 3
  rb.push(); // 0
  rb.push(); // 1 -> 4 pushes since freeze
  assert.equal(rb.isFreezeOverwritten(), true);

  rb.reset();
  assert.equal(rb.head, -1);
  assert.equal(rb.count, 0);
  assert.equal(rb.totalFrames, 0);
  assert.equal(rb.getFreezeIndex(), -1);
  assert.equal(rb.isFreezeOverwritten(), false);
});

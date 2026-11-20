import test from 'node:test';
import assert from 'node:assert/strict';
import { FILTERGRAPH_MODES, buildFiltergraph } from '../src/filtergraph.js';

test('FILTERGRAPH_MODES exposes expected CLI modes', () => {
  assert.deepEqual(FILTERGRAPH_MODES, ['classic', 'absdiff', 'rgb-shift', 'freeze']);
});

test('buildFiltergraph generates valid classic Posy blend graph with PTS normalization and 127.5 pivot', () => {
  const fg = buildFiltergraph({ mode: 'classic', delay: 5, gain: 2.5 });
  assert.match(fg, /^\[0:v\]setpts=PTS-STARTPTS,format=rgb24,split=2/);
  assert.match(fg, /tpad=start=5:start_mode=clone,negate/);
  assert.match(fg, /blend=all_mode=average:shortest=1/);
  assert.match(fg, /lutrgb=r='clip\(\(val-127\.5\)\*2\.5\+127\.5,0,255\)'/);
  assert.match(fg, /\[out\]$/);
  assert.doesNotMatch(fg, /format=gray/);
});

test('buildFiltergraph omits lutrgb at unity gain and adds format=gray when grayscale=true', () => {
  const fg = buildFiltergraph({ mode: 'classic', delay: 2, gain: 1, grayscale: true });
  assert.doesNotMatch(fg, /lutrgb/);
  assert.match(fg, /,format=gray\[out\]$/);
});

test('buildFiltergraph generates absdiff graph with PTS normalization and gain scaling', () => {
  const fg = buildFiltergraph({ mode: 'absdiff', delay: 8, gain: 4, grayscale: true });
  assert.match(fg, /^\[0:v\]setpts=PTS-STARTPTS,format=rgb24,split=2/);
  assert.match(fg, /tpad=start=8:start_mode=clone/);
  assert.match(fg, /blend=all_mode=difference:shortest=1/);
  assert.match(fg, /lutrgb=r='clip\(val\*4,0,255\)'/);
  assert.match(fg, /,format=gray\[out\]$/);
});

test('buildFiltergraph generates rgb-shift graph with per-channel tpad, mergeplanes, and normal blend', () => {
  const fg = buildFiltergraph({ mode: 'rgb-shift', rgbDelays: [1, 4, 9], grayscale: false });
  assert.match(fg, /^\[0:v\]setpts=PTS-STARTPTS,format=gbrp,split=4\[ref\]\[r\]\[g\]\[b\]/);
  assert.match(fg, /\[r\]tpad=start=1:start_mode=clone\[rt\]/);
  assert.match(fg, /\[g\]tpad=start=4:start_mode=clone\[gt\]/);
  assert.match(fg, /\[b\]tpad=start=9:start_mode=clone\[bt\]/);
  assert.match(fg, /mergeplanes=.*format=gbrp\[rgb\]/);
  assert.match(fg, /\[rgb\]\[ref\]blend=all_mode=normal:shortest=1\[out\]$/);
});

test('buildFiltergraph generates freeze graph anchored at frame 0 with 127.5 pivot', () => {
  const fg = buildFiltergraph({ mode: 'freeze', gain: 3, grayscale: true });
  assert.match(fg, /^\[0:v\]setpts=PTS-STARTPTS,format=rgb24,split=2/);
  assert.match(fg, /loop=-1:size=1:start=0,negate\[frozen\]/);
  assert.match(fg, /blend=all_mode=average:shortest=1/);
  assert.match(fg, /lutrgb=r='clip\(\(val-127\.5\)\*3\+127\.5,0,255\)'/);
  assert.match(fg, /,format=gray\[out\]$/);
});

test('buildFiltergraph rejects invalid options', () => {
  assert.throws(() => buildFiltergraph({ mode: 'unknown' }), /Unsupported mode/);
  assert.throws(() => buildFiltergraph({ delay: 0 }), RangeError);
  assert.throws(() => buildFiltergraph({ delay: 2.5 }), RangeError);
  assert.throws(() => buildFiltergraph({ gain: 0 }), RangeError);
  assert.throws(() => buildFiltergraph({ gain: Number.NaN }), RangeError);
  assert.throws(() => buildFiltergraph({ rgbDelays: [1, 2] }), TypeError);
  assert.throws(() => buildFiltergraph({ rgbDelays: [1, -1, 3] }), RangeError);
  assert.throws(() => buildFiltergraph({ grayscale: 'yes' }), TypeError);
});

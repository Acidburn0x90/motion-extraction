export const FILTERGRAPH_MODES = Object.freeze([
  'classic',
  'absdiff',
  'rgb-shift',
  'freeze',
]);

function formatGain(gain) {
  return Number(gain.toFixed(4)).toString();
}

function validateOptions(opts) {
  const {
    mode = 'classic',
    delay = 4,
    gain = 2.0,
    rgbDelays = [2, 6, 10],
    grayscale = false,
  } = opts ?? {};

  if (!FILTERGRAPH_MODES.includes(mode)) {
    throw new Error(
      `Unsupported mode "${mode}". Expected one of: ${FILTERGRAPH_MODES.join(', ')}`
    );
  }
  if (!Number.isInteger(delay) || delay < 1) {
    throw new RangeError(`delay must be an integer >= 1, got ${delay}`);
  }
  if (!Number.isFinite(gain) || gain <= 0) {
    throw new RangeError(`gain must be a finite number > 0, got ${gain}`);
  }
  if (!Array.isArray(rgbDelays) || rgbDelays.length !== 3) {
    throw new TypeError('rgbDelays must be an array of 3 integers [r, g, b]');
  }
  for (const d of rgbDelays) {
    if (!Number.isInteger(d) || d < 0) {
      throw new RangeError(`rgbDelays entries must be integers >= 0, got ${d}`);
    }
  }
  if (typeof grayscale !== 'boolean') {
    throw new TypeError(`grayscale must be a boolean, got ${typeof grayscale}`);
  }

  return { mode, delay, gain, rgbDelays, grayscale };
}

function buildTail(gain, grayscale, { applyGain = true, centered = true } = {}) {
  const filters = [];
  if (applyGain && gain !== 1) {
    const gStr = formatGain(gain);
    const expr = centered
      ? `'clip((val-127.5)*${gStr}+127.5,0,255)'`
      : `'clip(val*${gStr},0,255)'`;
    filters.push(`lutrgb=r=${expr}:g=${expr}:b=${expr}`);
  }
  if (grayscale) {
    filters.push('format=gray');
  }
  return filters.length > 0 ? `,${filters.join(',')}` : '';
}

/**
 * Build an FFmpeg -filter_complex graph consuming [0:v] and producing [out].
 */
export function buildFiltergraph(options = {}) {
  const { mode, delay, gain, rgbDelays, grayscale } = validateOptions(options);

  if (mode === 'classic') {
    const tail = buildTail(gain, grayscale, { applyGain: true, centered: true });
    return (
      `[0:v]setpts=PTS-STARTPTS,format=rgb24,split=2[curr][src];` +
      `[src]tpad=start=${delay}:start_mode=clone,negate[delayed];` +
      `[curr][delayed]blend=all_mode=average:shortest=1${tail}[out]`
    );
  }

  if (mode === 'absdiff') {
    const tail = buildTail(gain, grayscale, { applyGain: true, centered: false });
    return (
      `[0:v]setpts=PTS-STARTPTS,format=rgb24,split=2[curr][src];` +
      `[src]tpad=start=${delay}:start_mode=clone[delayed];` +
      `[curr][delayed]blend=all_mode=difference:shortest=1${tail}[out]`
    );
  }

  if (mode === 'rgb-shift') {
    const [dr, dg, db] = rgbDelays;
    const tail = buildTail(gain, grayscale, { applyGain: false });
    return (
      `[0:v]setpts=PTS-STARTPTS,format=gbrp,split=4[ref][r][g][b];` +
      `[r]tpad=start=${dr}:start_mode=clone[rt];` +
      `[g]tpad=start=${dg}:start_mode=clone[gt];` +
      `[b]tpad=start=${db}:start_mode=clone[bt];` +
      `[gt][bt][rt]mergeplanes=map0s=0:map0p=0:map1s=1:map1p=1:map2s=2:map2p=2:format=gbrp[rgb];` +
      `[rgb][ref]blend=all_mode=normal:shortest=1${tail}[out]`
    );
  }

  // mode === 'freeze'
  const tail = buildTail(gain, grayscale, { applyGain: true, centered: true });
  return (
    `[0:v]setpts=PTS-STARTPTS,format=rgb24,split=2[curr][src];` +
    `[src]loop=-1:size=1:start=0,negate[frozen];` +
    `[curr][frozen]blend=all_mode=average:shortest=1${tail}[out]`
  );
}

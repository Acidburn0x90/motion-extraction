export const DEFAULT_VRAM_BUDGET_BYTES = 512 * 1024 * 1024;
export const DEFAULT_MIN_LAYERS = 16;
export const DEFAULT_MAX_LAYERS = 128;

/**
 * Compute GPU TEXTURE_2D_ARRAY layer capacity within a VRAM budget.
 * Ensures capacity never exceeds maxLayers or the pixel-memory budget.
 */
export function computeRingCapacity(
  width,
  height,
  requestedDelay = 1,
  maxLayers = DEFAULT_MAX_LAYERS,
  vramBudgetBytes = DEFAULT_VRAM_BUDGET_BYTES,
  minLayers = DEFAULT_MIN_LAYERS
) {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    Math.floor(width) < 1 ||
    Math.floor(height) < 1
  ) {
    throw new RangeError(`Invalid frame dimensions: ${width}x${height}`);
  }
  if (!Number.isFinite(maxLayers) || Math.floor(maxLayers) < 1) {
    throw new RangeError(`Invalid maxLayers: ${maxLayers}`);
  }
  if (!Number.isFinite(minLayers) || Math.floor(minLayers) < 1) {
    throw new RangeError(`Invalid minLayers: ${minLayers}`);
  }
  if (!Number.isFinite(vramBudgetBytes) || vramBudgetBytes <= 0) {
    throw new RangeError(`Invalid vramBudgetBytes: ${vramBudgetBytes}`);
  }

  const bytesPerLayer = Math.floor(width) * Math.floor(height) * 4;
  const budgetLayers = Math.max(1, Math.floor(vramBudgetBytes / bytesPerLayer));
  const effectiveMax = Math.min(Math.floor(maxLayers), budgetLayers);
  const effectiveMin = Math.min(Math.floor(minLayers), effectiveMax);
  const delayFrames = Math.max(0, Math.floor(requestedDelay));
  const needed = delayFrames + 1;

  return Math.min(effectiveMax, Math.max(effectiveMin, needed));
}

/**
 * Pure ring-buffer state tracker for WebGL2 TEXTURE_2D_ARRAY layer indexing.
 */
export class RingBufferState {
  constructor(capacity, width = 0, height = 0) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`RingBufferState capacity must be an integer >= 1, got ${capacity}`);
    }
    this.capacity = capacity;
    this.width = Math.max(0, Math.floor(width));
    this.height = Math.max(0, Math.floor(height));
    this.head = -1;
    this.count = 0;
    this.totalFrames = 0;
    this.freezeIndex = -1;
    this.freezeFrameSeq = -1;
  }

  /**
   * Advance the ring buffer by one frame and return the target layer index to upload into.
   */
  push() {
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }
    this.totalFrames += 1;
    return this.head;
  }

  /**
   * Return the layer index `delay` frames behind the latest frame (clamped to valid history).
   * Returns -1 when no frames have been pushed yet.
   */
  getIndex(delay = 0) {
    if (this.count === 0) {
      return -1;
    }
    const clampedDelay = Math.max(0, Math.min(Math.floor(delay), this.count - 1));
    return (this.head - clampedDelay + this.capacity) % this.capacity;
  }

  /**
   * Pin a layer index as the freeze reference (defaults to current head).
   */
  setFreeze(layerIndex = this.head) {
    if (this.count === 0) {
      this.freezeIndex = -1;
      this.freezeFrameSeq = -1;
      return -1;
    }
    const normalized = ((Math.floor(layerIndex) % this.capacity) + this.capacity) % this.capacity;
    this.freezeIndex = normalized;
    this.freezeFrameSeq = this.totalFrames;
    return this.freezeIndex;
  }

  /**
   * Return the pinned freeze layer index, or current head if not pinned, or -1 if empty.
   */
  getFreezeIndex() {
    if (this.count === 0) {
      return -1;
    }
    return this.freezeIndex !== -1 ? this.freezeIndex : this.head;
  }

  /**
   * True if the ring buffer has wrapped enough times since setFreeze() to overwrite freezeIndex.
   */
  isFreezeOverwritten() {
    if (this.freezeFrameSeq < 0) {
      return false;
    }
    return this.totalFrames - this.freezeFrameSeq >= this.capacity;
  }

  /**
   * Reset buffer state without changing allocated capacity or dimensions.
   */
  reset() {
    this.head = -1;
    this.count = 0;
    this.totalFrames = 0;
    this.freezeIndex = -1;
    this.freezeFrameSeq = -1;
  }

  /**
   * Estimated RGBA8 texture memory footprint in bytes.
   */
  vramBytes() {
    return this.capacity * this.width * this.height * 4;
  }
}

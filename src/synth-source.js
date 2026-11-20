const ORBIT_BODIES = Object.freeze([
  { ax: 0.34, ay: 0.30, fx: 1.7, fy: 2.3, p: 0.0, r: 22, color: '#f4f4f5' },
  { ax: 0.28, ay: 0.34, fx: 2.9, fy: 1.3, p: 1.4, r: 16, color: '#a1a1aa' },
  { ax: 0.38, ay: 0.18, fx: 3.1, fy: 4.1, p: 2.6, r: 12, color: '#22c55e' },
]);

function createNoiseTile(size, cellSize, seed, palette) {
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const ctx = tile.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;

  // Deterministic xorshift32 PRNG for reproducible high-contrast grain
  let state = seed >>> 0;
  const nextRand = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };

  for (let y = 0; y < size; y += cellSize) {
    for (let x = 0; x < size; x += cellSize) {
      const val = palette[nextRand() % palette.length];
      for (let dy = 0; dy < cellSize && y + dy < size; dy++) {
        for (let dx = 0; dx < cellSize && x + dx < size; dx++) {
          const idx = ((y + dy) * size + (x + dx)) * 4;
          data[idx] = val;
          data[idx + 1] = val;
          data[idx + 2] = val;
          data[idx + 3] = 255;
        }
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return tile;
}

function createOrbitBackground(width, height) {
  const bg = document.createElement('canvas');
  bg.width = width;
  bg.height = height;
  const ctx = bg.getContext('2d', { alpha: false });

  ctx.fillStyle = '#0b0b0d';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = '#18181d';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x < width; x += 60) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
  }
  for (let y = 0; y < height; y += 60) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
  }
  ctx.stroke();

  ctx.strokeStyle = '#26262b';
  ctx.beginPath();
  ctx.moveTo(width / 2, 0);
  ctx.lineTo(width / 2, height);
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  ctx.stroke();

  return bg;
}

/**
 * Built-in synthetic generator featuring Posy's Camouflage Noise illusion and Harmonic Orbits.
 */
export class SynthSource {
  constructor(width = 960, height = 540) {
    this.width = width;
    this.height = height;
    this.preset = 'camo';
    this.time = 0;

    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.ctx.imageSmoothingEnabled = false;

    const palette = [18, 86, 168, 238];
    const bgTile = createNoiseTile(256, 2, 0x9e3779b9, palette);
    const fgTile = createNoiseTile(256, 2, 0x85ebca6b, palette);

    this.bgCanvas = document.createElement('canvas');
    this.bgCanvas.width = width;
    this.bgCanvas.height = height;
    const bgCtx = this.bgCanvas.getContext('2d', { alpha: false });
    bgCtx.imageSmoothingEnabled = false;
    bgCtx.fillStyle = bgCtx.createPattern(bgTile, 'repeat');
    bgCtx.fillRect(0, 0, width, height);

    this.orbitBgCanvas = createOrbitBackground(width, height);
    this.fgPattern = this.ctx.createPattern(fgTile, 'repeat');
  }

  setPreset(preset) {
    if (preset === 'camo' || preset === 'orbit') {
      this.preset = preset;
    }
  }

  _renderCamo(t) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.drawImage(this.bgCanvas, 0, 0);
    ctx.fillStyle = this.fgPattern;

    // 1. Large orbiting stealth ring (invisible raw, razor sharp under motion extraction)
    const cx1 = Math.round(w * 0.5 + Math.cos(t * 1.15) * (w * 0.24));
    const cy1 = Math.round(h * 0.5 + Math.sin(t * 0.85) * (h * 0.24));
    ctx.setTransform(1, 0, 0, 1, cx1, cy1);
    ctx.beginPath();
    ctx.arc(0, 0, 78, 0, Math.PI * 2);
    ctx.moveTo(36, 0);
    ctx.arc(0, 0, 36, 0, Math.PI * 2, true);
    ctx.fill();

    // 2. Rotating camouflaged square
    const cx2 = Math.round(w * 0.5 + Math.cos(t * 0.65 + 2.1) * (w * 0.30));
    const cy2 = Math.round(h * 0.5 + Math.sin(t * 1.35 + 1.0) * (h * 0.22));
    const angle = t * 1.4;
    const r = 46;
    ctx.setTransform(1, 0, 0, 1, cx2, cy2);
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = angle + (i * Math.PI) / 2;
      const px = Math.round(Math.cos(a) * r);
      const py = Math.round(Math.sin(a) * r);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();

    // 3. Fast horizontal triangle glider
    const cx3 = Math.round(((t * 210) % (w + 160)) - 80);
    const cy3 = Math.round(h * 0.22 + Math.sin(t * 3.2) * 34);
    ctx.setTransform(1, 0, 0, 1, cx3, cy3);
    ctx.beginPath();
    ctx.moveTo(42, 0);
    ctx.lineTo(-28, -26);
    ctx.lineTo(-28, 26);
    ctx.closePath();
    ctx.fill();

    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  _renderOrbit(t) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.drawImage(this.orbitBgCanvas, 0, 0);

    // Sweeping radar bar
    const sweepAngle = t * 1.1;
    ctx.strokeStyle = '#e4e4e7';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(w / 2, h / 2);
    ctx.lineTo(w / 2 + Math.cos(sweepAngle) * 190, h / 2 + Math.sin(sweepAngle) * 190);
    ctx.stroke();

    // High-contrast Lissajous bodies
    for (const b of ORBIT_BODIES) {
      const bx = w / 2 + Math.cos(t * b.fx + b.p) * (w * b.ax);
      const by = h / 2 + Math.sin(t * b.fy + b.p) * (h * b.ay);
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(bx, by, b.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Orbiting square satellite using setTransform instead of save/restore
    const sx = w / 2 + Math.cos(-t * 2.1) * 130;
    const sy = h / 2 + Math.sin(-t * 2.1) * 130;
    const c = Math.cos(t * 3.0);
    const s = Math.sin(t * 3.0);
    ctx.setTransform(c, s, -s, c, sx, sy);
    ctx.fillStyle = '#f4f4f5';
    ctx.fillRect(-14, -14, 28, 28);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  render(dtSeconds) {
    this.time += Math.max(0, Math.min(dtSeconds, 0.1));
    if (this.preset === 'camo') {
      this._renderCamo(this.time);
    } else {
      this._renderOrbit(this.time);
    }
    return this.canvas;
  }
}

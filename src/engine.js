import {
  DEFAULT_MAX_LAYERS,
  DEFAULT_VRAM_BUDGET_BYTES,
  RingBufferState,
  computeRingCapacity,
} from './ring-buffer.js';
import {
  EXTRACT_FRAGMENT_SHADER,
  FULLSCREEN_VERTEX_SHADER,
  PRESENT_FRAGMENT_SHADER,
} from './shaders.js';

export const ENGINE_MODES = Object.freeze({
  classic: 0,
  absdiff: 1,
  'rgb-shift': 2,
  'rgb-motion': 3,
  freeze: 4,
});

const ENERGY_W = 32;
const ENERGY_H = 18;
const ENERGY_INTERVAL_MS = 120;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function linkProgram(gl, vertSrc, fragSrc) {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'Unknown program link error';
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

function createRenderTarget(gl, width, height) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  return { tex, fbo };
}

function pickRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined') {
    return null;
  }
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export class MotionEngine {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.vramBudgetBytes = options.vramBudgetBytes ?? DEFAULT_VRAM_BUDGET_BYTES;
    this.maxLayers = options.maxLayers ?? DEFAULT_MAX_LAYERS;

    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      desynchronized: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL2 is unavailable in this browser/GPU context.');
    }
    this.gl = gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

    this.contextLost = false;
    this._onContextLost = (e) => {
      e.preventDefault();
      this.contextLost = true;
    };
    this._onContextRestored = () => {
      this.contextLost = false;
    };
    canvas.addEventListener('webglcontextlost', this._onContextLost);
    canvas.addEventListener('webglcontextrestored', this._onContextRestored);

    this.params = {
      mode: 'classic',
      delay: 4,
      rgbDelays: [2, 6, 10],
      gain: 2.5,
      threshold: 0.0,
      trailDecay: 0.0,
      grayscale: false,
      splitPos: 0.0,
    };

    this.width = 0;
    this.height = 0;
    this.ring = null;
    this.framesTex = null;
    this.freezeTex = null;
    this.stagingTex = null;
    this.stagingFbo = gl.createFramebuffer();
    this.copyFbo = gl.createFramebuffer();

    // Lazy-allocated only when trailDecay > 0.001
    this.trailTargets = [null, null];
    this.trailReadIdx = 0;

    // Tiny async readback target + PBO for non-stalling motion energy telemetry
    this.energyTarget = createRenderTarget(gl, ENERGY_W, ENERGY_H);
    this.energyPbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.energyPbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, ENERGY_W * ENERGY_H * 4, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.energyBytes = new Uint8Array(ENERGY_W * ENERGY_H * 4);
    this.energyFence = null;
    this.lastEnergyTs = 0;
    this.motionPct = 0;

    // Telemetry
    this.lastPushTs = 0;
    this.fps = 0;
    this.frameMs = 0;

    // Recording state
    this.recorder = null;
    this.recordStream = null;
    this.recordChunks = [];

    // Empty VAO for gl_VertexID fullscreen triangle
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this._initPrograms();
  }

  _initPrograms() {
    const gl = this.gl;
    this.extractProg = linkProgram(gl, FULLSCREEN_VERTEX_SHADER, EXTRACT_FRAGMENT_SHADER);
    this.uExtract = {
      frames: gl.getUniformLocation(this.extractProg, 'uFrames'),
      freezeTex: gl.getUniformLocation(this.extractProg, 'uFreezeTex'),
      prevTrailTex: gl.getUniformLocation(this.extractProg, 'uPrevTrailTex'),
      currLayer: gl.getUniformLocation(this.extractProg, 'uCurrLayer'),
      delayLayer: gl.getUniformLocation(this.extractProg, 'uDelayLayer'),
      rgbLayers: gl.getUniformLocation(this.extractProg, 'uRgbLayers'),
      mode: gl.getUniformLocation(this.extractProg, 'uMode'),
      gain: gl.getUniformLocation(this.extractProg, 'uGain'),
      threshold: gl.getUniformLocation(this.extractProg, 'uThreshold'),
      grayscale: gl.getUniformLocation(this.extractProg, 'uGrayscale'),
      trailDecay: gl.getUniformLocation(this.extractProg, 'uTrailDecay'),
      splitPos: gl.getUniformLocation(this.extractProg, 'uSplitPos'),
      applySplit: gl.getUniformLocation(this.extractProg, 'uApplySplit'),
      resolution: gl.getUniformLocation(this.extractProg, 'uResolution'),
    };

    this.presentProg = linkProgram(gl, FULLSCREEN_VERTEX_SHADER, PRESENT_FRAGMENT_SHADER);
    this.uPresent = {
      frames: gl.getUniformLocation(this.presentProg, 'uFrames'),
      currLayer: gl.getUniformLocation(this.presentProg, 'uCurrLayer'),
      trailTex: gl.getUniformLocation(this.presentProg, 'uTrailTex'),
      splitPos: gl.getUniformLocation(this.presentProg, 'uSplitPos'),
      resolution: gl.getUniformLocation(this.presentProg, 'uResolution'),
    };
  }

  _deleteTarget(target) {
    if (!target) return;
    const gl = this.gl;
    gl.deleteFramebuffer(target.fbo);
    gl.deleteTexture(target.tex);
  }

  _dropTrailTargets() {
    this._deleteTarget(this.trailTargets[0]);
    this._deleteTarget(this.trailTargets[1]);
    this.trailTargets = [null, null];
    this.trailReadIdx = 0;
  }

  _ensureTrailTargets() {
    if (this.trailTargets[0] && this.trailTargets[1]) {
      return;
    }
    if (this.width <= 0 || this.height <= 0) {
      return;
    }
    this.trailTargets = [
      createRenderTarget(this.gl, this.width, this.height),
      createRenderTarget(this.gl, this.width, this.height),
    ];
    this.trailReadIdx = 0;
    this.clearTrails();
  }

  _createRingTexture(width, height, capacity) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, width, height, capacity);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _allocateRing(width, height, requestedDelay, preserveHistory = false) {
    const gl = this.gl;
    const capacity = computeRingCapacity(
      width,
      height,
      requestedDelay,
      this.maxLayers,
      this.vramBudgetBytes
    );

    const newTex = this._createRingTexture(width, height, capacity);
    const newRing = new RingBufferState(capacity, width, height);

    if (preserveHistory && this.framesTex && this.ring && this.ring.count > 0) {
      const keepCount = Math.min(this.ring.count, capacity);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.copyFbo);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, newTex);
      for (let d = keepCount - 1; d >= 0; d--) {
        const srcLayer = this.ring.getIndex(d);
        const dstLayer = newRing.push();
        gl.framebufferTextureLayer(
          gl.READ_FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          this.framesTex,
          0,
          srcLayer
        );
        gl.copyTexSubImage3D(
          gl.TEXTURE_2D_ARRAY,
          0,
          0,
          0,
          dstLayer,
          0,
          0,
          width,
          height
        );
      }
      gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    }

    if (this.framesTex) {
      gl.deleteTexture(this.framesTex);
    }
    this.framesTex = newTex;
    this.ring = newRing;
  }

  _allocateStagingAndFreeze(width, height) {
    const gl = this.gl;
    if (this.freezeTex) gl.deleteTexture(this.freezeTex);
    if (this.stagingTex) gl.deleteTexture(this.stagingTex);

    const freezeTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, freezeTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.freezeTex = freezeTex;

    const stagingTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, stagingTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.stagingTex = stagingTex;

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.stagingFbo);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, stagingTex, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }

  _maybeGrowRing() {
    if (!this.ring || this.width <= 0 || this.height <= 0) {
      return;
    }
    const maxDelay = Math.max(this.params.delay, ...this.params.rgbDelays, 1);
    if (maxDelay < this.ring.capacity) {
      return;
    }
    const targetCap = computeRingCapacity(
      this.width,
      this.height,
      Math.min(this.maxLayers - 1, maxDelay + 16),
      this.maxLayers,
      this.vramBudgetBytes
    );
    if (targetCap > this.ring.capacity) {
      this._allocateRing(this.width, this.height, targetCap - 1, true);
    }
  }

  _ensureStorage(width, height) {
    const dimsChanged = width !== this.width || height !== this.height;
    if (dimsChanged) {
      const maxDelay = Math.max(this.params.delay, ...this.params.rgbDelays, 60);
      this.width = width;
      this.height = height;
      this.canvas.width = width;
      this.canvas.height = height;

      this._allocateStagingAndFreeze(width, height);
      this._dropTrailTargets();
      if (this.params.trailDecay > 0.001) {
        this._ensureTrailTargets();
      }
      this._allocateRing(width, height, maxDelay, false);
      return;
    }

    this._maybeGrowRing();
  }

  setParams(next) {
    const prevMode = this.params.mode;
    const prevDecay = this.params.trailDecay;
    Object.assign(this.params, next);

    if (this.params.trailDecay > 0.001) {
      this._ensureTrailTargets();
      if (this.params.mode !== prevMode || prevDecay <= 0.001) {
        this.clearTrails();
      }
    }

    this._maybeGrowRing();
  }

  clearTrails() {
    if (!this.trailTargets[0] || !this.trailTargets[1]) {
      return;
    }
    const gl = this.gl;
    const neutral = this.params.mode === 'absdiff' || this.params.mode === 'rgb-shift' ? 0.0 : 0.5;
    gl.clearColor(neutral, neutral, neutral, 1.0);
    for (const target of this.trailTargets) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  resetHistory() {
    if (this.ring) {
      this.ring.reset();
    }
    if (this.energyFence) {
      this.gl.deleteSync(this.energyFence);
      this.energyFence = null;
    }
    this.lastEnergyTs = 0;
    this.lastPushTs = 0;
    this.fps = 0;
    this.motionPct = 0;
    this.clearTrails();
  }

  /**
   * Upload a frame once into stagingTex and GPU-copy into the next TEXTURE_2D_ARRAY slice.
   */
  pushFrame(source) {
    if (this.contextLost || !source) return false;
    const w = source.videoWidth || source.width || 0;
    const h = source.videoHeight || source.height || 0;
    if (w <= 0 || h <= 0) return false;
    if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement && source.readyState < 2) {
      return false;
    }

    const now = performance.now();
    if (this.lastPushTs > 0) {
      const dt = now - this.lastPushTs;
      if (dt > 0.25 && dt < 2000) {
        const instFps = 1000 / dt;
        this.fps = this.fps === 0 ? instFps : this.fps * 0.85 + instFps * 0.15;
      }
    }
    this.lastPushTs = now;

    this._ensureStorage(w, h);
    const layer = this.ring.push();
    const gl = this.gl;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.stagingTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.stagingFbo);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.framesTex);
    gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, 0, 0, w, h);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);

    if (this.ring.totalFrames === 1) {
      this.freezeReference();
    }
    return true;
  }

  /**
   * Copy the current head layer on GPU into a persistent freeze texture so wraparound never overwrites it.
   */
  freezeReference() {
    if (this.contextLost || !this.ring || this.ring.count === 0 || !this.freezeTex || !this.framesTex) {
      return false;
    }
    const gl = this.gl;
    const head = this.ring.setFreeze();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.copyFbo);
    gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.framesTex, 0, head);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.freezeTex);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, this.width, this.height);
    gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    return true;
  }

  _bindExtractUniforms(applySplit, trailDecayValue, prevTrailTex) {
    const gl = this.gl;
    const u = this.uExtract;
    const modeId = ENGINE_MODES[this.params.mode] ?? 0;
    const [dr, dg, db] = this.params.rgbDelays;

    gl.useProgram(this.extractProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.framesTex);
    gl.uniform1i(u.frames, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.freezeTex);
    gl.uniform1i(u.freezeTex, 1);

    if (prevTrailTex) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, prevTrailTex);
      gl.uniform1i(u.prevTrailTex, 2);
    } else {
      // Bind neutral freezeTex when trails are disabled so sampler2D unit 2 is always valid
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.freezeTex);
      gl.uniform1i(u.prevTrailTex, 2);
    }

    gl.uniform1i(u.currLayer, this.ring.getIndex(0));
    gl.uniform1i(u.delayLayer, this.ring.getIndex(this.params.delay));
    gl.uniform3i(
      u.rgbLayers,
      this.ring.getIndex(dr),
      this.ring.getIndex(dg),
      this.ring.getIndex(db)
    );

    gl.uniform1i(u.mode, modeId);
    gl.uniform1f(u.gain, this.params.gain);
    gl.uniform1f(u.threshold, this.params.threshold);
    gl.uniform1i(u.grayscale, this.params.grayscale ? 1 : 0);
    gl.uniform1f(u.trailDecay, trailDecayValue);
    gl.uniform1f(u.splitPos, this.params.splitPos);
    gl.uniform1i(u.applySplit, applySplit);
    gl.uniform2f(u.resolution, this.width, this.height);
  }

  _pollEnergyReadback(now) {
    const gl = this.gl;
    if (this.energyFence) {
      const status = gl.clientWaitSync(this.energyFence, 0, 0);
      if (status === gl.WAIT_FAILED) {
        gl.deleteSync(this.energyFence);
        this.energyFence = null;
        return;
      }
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.energyPbo);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.energyBytes);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteSync(this.energyFence);
        this.energyFence = null;

        const mode = this.params.mode;
        let sum = 0;
        const pixels = ENERGY_W * ENERGY_H;
        const bytes = this.energyBytes;

        if (mode === 'absdiff') {
          for (let i = 0; i < bytes.length; i += 4) {
            sum += (bytes[i] + bytes[i + 1] + bytes[i + 2]) / (3 * 255);
          }
        } else if (mode === 'rgb-shift') {
          for (let i = 0; i < bytes.length; i += 4) {
            const rg = Math.abs(bytes[i] - bytes[i + 1]);
            const gb = Math.abs(bytes[i + 1] - bytes[i + 2]);
            sum += (rg + gb) / (2 * 255);
          }
        } else {
          for (let i = 0; i < bytes.length; i += 4) {
            const d0 = Math.abs(bytes[i] - 127.5);
            const d1 = Math.abs(bytes[i + 1] - 127.5);
            const d2 = Math.abs(bytes[i + 2] - 127.5);
            sum += (d0 + d1 + d2) / (3 * 127.5);
          }
        }
        this.motionPct = Math.min(100, (sum / pixels) * 100);
      }
      return;
    }

    if (now - this.lastEnergyTs < ENERGY_INTERVAL_MS) {
      return;
    }
    this.lastEnergyTs = now;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.energyTarget.fbo);
    gl.viewport(0, 0, ENERGY_W, ENERGY_H);
    this._bindExtractUniforms(0, 0.0, null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.energyPbo);
    gl.readPixels(0, 0, ENERGY_W, ENERGY_H, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.energyFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  render(advanceTrails = true) {
    if (this.contextLost || !this.ring || this.ring.count === 0) {
      return false;
    }
    const t0 = performance.now();
    const gl = this.gl;
    gl.bindVertexArray(this.vao);

    if (this.params.trailDecay <= 0.001) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.width, this.height);
      this._bindExtractUniforms(1, 0.0, null);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      this._ensureTrailTargets();
      const writeIdx = 1 - this.trailReadIdx;

      // Pass 1: Extract + folded trail accumulation directly into trailTargets[writeIdx]
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailTargets[writeIdx].fbo);
      gl.viewport(0, 0, this.width, this.height);
      this._bindExtractUniforms(0, this.params.trailDecay, this.trailTargets[this.trailReadIdx].tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (advanceTrails) {
        this.trailReadIdx = writeIdx;
      }

      // Pass 2: Present with optional split-wipe against original live frame
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.width, this.height);
      gl.useProgram(this.presentProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.framesTex);
      gl.uniform1i(this.uPresent.frames, 0);
      gl.uniform1i(this.uPresent.currLayer, this.ring.getIndex(0));
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.trailTargets[writeIdx].tex);
      gl.uniform1i(this.uPresent.trailTex, 1);
      gl.uniform1f(this.uPresent.splitPos, this.params.splitPos);
      gl.uniform2f(this.uPresent.resolution, this.width, this.height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    this._pollEnergyReadback(t0);

    const elapsed = performance.now() - t0;
    this.frameMs = this.frameMs === 0 ? elapsed : this.frameMs * 0.85 + elapsed * 0.15;
    return true;
  }

  async capturePNG() {
    this.render(false);
    return new Promise((resolve, reject) => {
      this.canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode PNG snapshot.'));
      }, 'image/png');
    });
  }

  _releaseRecordingStream(stream) {
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
  }

  startRecording(fps = 60) {
    if (this.recorder && this.recorder.state === 'recording') {
      return false;
    }
    const mimeType = pickRecorderMimeType();
    if (mimeType === null) {
      throw new Error('MediaRecorder API is unavailable in this browser.');
    }
    const stream = this.canvas.captureStream(fps);
    this.recordStream = stream;
    this.recordChunks = [];
    const options = mimeType ? { mimeType, videoBitsPerSecond: 8_000_000 } : { videoBitsPerSecond: 8_000_000 };
    const rec = new MediaRecorder(stream, options);
    this.recorder = rec;
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.recordChunks.push(e.data);
      }
    };
    rec.onerror = () => {
      this._releaseRecordingStream(stream);
      if (this.recorder === rec) {
        this.recorder = null;
        this.recordStream = null;
        this.recordChunks = [];
      }
    };
    rec.start(250);
    return true;
  }

  stopRecording() {
    return new Promise((resolve, reject) => {
      if (!this.recorder || this.recorder.state === 'inactive') {
        this._releaseRecordingStream(this.recordStream);
        this.recorder = null;
        this.recordStream = null;
        this.recordChunks = [];
        resolve(null);
        return;
      }
      const rec = this.recorder;
      const stream = this.recordStream;
      rec.onstop = () => {
        this._releaseRecordingStream(stream);
        const blob = new Blob(this.recordChunks, { type: rec.mimeType || 'video/webm' });
        this.recorder = null;
        this.recordStream = null;
        this.recordChunks = [];
        resolve(blob);
      };
      rec.onerror = (err) => {
        this._releaseRecordingStream(stream);
        this.recorder = null;
        this.recordStream = null;
        this.recordChunks = [];
        reject(err.error || new Error('MediaRecorder failed'));
      };
      rec.stop();
    });
  }

  getStats() {
    const ringBytes = this.ring ? this.ring.vramBytes() : 0;
    const auxCount = 2 + (this.trailTargets[0] ? 2 : 0);
    const auxBytes = this.width * this.height * 4 * auxCount;
    return {
      fps: this.fps,
      frameMs: this.frameMs,
      vramMb: (ringBytes + auxBytes) / (1024 * 1024),
      motionPct: this.motionPct,
      width: this.width,
      height: this.height,
      capacity: this.ring ? this.ring.capacity : 0,
      count: this.ring ? this.ring.count : 0,
      totalFrames: this.ring ? this.ring.totalFrames : 0,
      isRecording: Boolean(this.recorder && this.recorder.state === 'recording'),
    };
  }

  dispose() {
    if (this.recorder && this.recorder.state === 'recording') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore teardown stop error
      }
    }
    this._releaseRecordingStream(this.recordStream);
    this.recorder = null;
    this.recordStream = null;
    this.recordChunks = [];

    this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);

    const gl = this.gl;
    if (this.energyFence) gl.deleteSync(this.energyFence);
    if (this.energyPbo) gl.deleteBuffer(this.energyPbo);
    this._deleteTarget(this.energyTarget);
    this._dropTrailTargets();
    if (this.framesTex) gl.deleteTexture(this.framesTex);
    if (this.freezeTex) gl.deleteTexture(this.freezeTex);
    if (this.stagingTex) gl.deleteTexture(this.stagingTex);
    if (this.stagingFbo) gl.deleteFramebuffer(this.stagingFbo);
    if (this.copyFbo) gl.deleteFramebuffer(this.copyFbo);
    if (this.extractProg) gl.deleteProgram(this.extractProg);
    if (this.presentProg) gl.deleteProgram(this.presentProg);
    if (this.vao) gl.deleteVertexArray(this.vao);
  }
}

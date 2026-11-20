import { MotionEngine } from './engine.js';
import { SynthSource } from './synth-source.js';

const MODE_LIST = ['classic', 'absdiff', 'rgb-shift', 'rgb-motion', 'freeze'];
const MODE_SUMMARIES = {
  classic: '50% inverted blend',
  absdiff: 'OLED black |curr - delayed|',
  'rgb-shift': 'R/G/B temporal offset',
  'rgb-motion': 'R/G/B signed motion',
  freeze: 'diff vs frozen frame',
};

const SOURCE_LABELS = {
  camo: 'SYNTH:CAMO',
  orbit: 'SYNTH:ORBIT',
  file: 'FILE',
  webcam: 'WEBCAM',
  screen: 'SCREEN',
};

const SOURCE_HINTS = {
  camo: 'camouflage grain',
  orbit: 'harmonic Lissajous',
  file: 'decoded video file',
  webcam: 'camera capture',
  screen: 'display capture',
};

const PLAYBACK_RATES = [0.5, 1.0, 2.0];

function formatTimecode(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

class MotionApp {
  constructor() {
    this.canvas = document.getElementById('viewport');
    this.stage = document.getElementById('viewport-stage');
    this.canvasFrame = document.getElementById('canvas-frame');
    this.videoEl = document.getElementById('video-el');
    this.fileInput = document.getElementById('file-input');

    this.ui = {
      wsPills: [...document.querySelectorAll('.ws-pill')],
      srcPills: [...document.querySelectorAll('.src-pill')],
      pillSource: document.getElementById('pill-source'),
      pillMotion: document.getElementById('pill-motion'),
      pillState: document.getElementById('pill-state'),
      viewportMeta: document.getElementById('viewport-meta'),
      wipeOverlay: document.getElementById('wipe-overlay'),
      wipeHandle: document.getElementById('wipe-handle'),
      wipeTag: document.getElementById('wipe-tag'),
      dropOverlay: document.getElementById('drop-overlay'),
      transportBar: document.getElementById('transport-bar'),
      btnPlayPause: document.getElementById('btn-play-pause'),
      videoTimecode: document.getElementById('video-timecode'),
      videoScrub: document.getElementById('video-scrub'),
      btnLoop: document.getElementById('btn-loop'),
      btnRate: document.getElementById('btn-rate'),
      statFps: document.getElementById('stat-fps'),
      statFrameMs: document.getElementById('stat-framems'),
      statDeltaT: document.getElementById('stat-deltat'),
      statVram: document.getElementById('stat-vram'),
      sourceHint: document.getElementById('source-hint'),
      modeSummary: document.getElementById('mode-summary'),
      rgbBlock: document.getElementById('rgb-delays-block'),
      ctrlDelay: document.getElementById('ctrl-delay'),
      ctrlGain: document.getElementById('ctrl-gain'),
      ctrlThreshold: document.getElementById('ctrl-threshold'),
      ctrlTrail: document.getElementById('ctrl-trail'),
      ctrlWipe: document.getElementById('ctrl-wipe'),
      ctrlRDelay: document.getElementById('ctrl-rdelay'),
      ctrlGDelay: document.getElementById('ctrl-gdelay'),
      ctrlBDelay: document.getElementById('ctrl-bdelay'),
      valDelay: document.getElementById('val-delay'),
      valGain: document.getElementById('val-gain'),
      valThreshold: document.getElementById('val-threshold'),
      valTrail: document.getElementById('val-trail'),
      valWipe: document.getElementById('val-wipe'),
      valRDelay: document.getElementById('val-rdelay'),
      valGDelay: document.getElementById('val-gdelay'),
      valBDelay: document.getElementById('val-bdelay'),
      btnGrayscale: document.getElementById('btn-grayscale'),
      btnFreeze: document.getElementById('btn-freeze'),
      btnRecord: document.getElementById('btn-record'),
      btnSnap: document.getElementById('btn-snap'),
      statusMsg: document.getElementById('status-msg'),
    };

    this.engine = new MotionEngine(this.canvas);
    this.synth = new SynthSource(960, 540);
    this.hasRvfc = 'requestVideoFrameCallback' in this.videoEl;

    this.sourceType = 'camo';
    this.sourceSeq = 0;
    this.paused = false;
    this.mediaStream = null;
    this.objectUrl = null;
    this.rvfcId = null;
    this.lastVideoTime = -1;
    this.rateIdx = 1;
    this.scrubbing = false;
    this.draggingWipe = false;
    this.wipeDragRect = null;
    this.drawW = 0;
    this.drawH = 0;
    this.lastEngineW = 0;
    this.lastEngineH = 0;
    this._pendingPausedRender = false;
    this.lastFrameTs = performance.now();
    this.lastTelemetryTs = 0;

    this._bindEvents();
    this._syncLayoutSize();
    this._syncUI();
    this._startLoop();
  }

  _setStatus(text, isError = false) {
    this.ui.statusMsg.textContent = text;
    this.ui.statusMsg.classList.toggle('is-error', isError);
  }

  _schedulePausedRender() {
    if (!this.paused || this._pendingPausedRender) {
      return;
    }
    this._pendingPausedRender = true;
    requestAnimationFrame(() => {
      this._pendingPausedRender = false;
      if (this.paused) {
        this.engine.render(false);
      }
    });
  }

  _syncLayoutIfResized() {
    if (this.engine.width !== this.lastEngineW || this.engine.height !== this.lastEngineH) {
      this.lastEngineW = this.engine.width;
      this.lastEngineH = this.engine.height;
      this._syncLayoutSize();
    }
  }

  _syncLayoutSize() {
    const sw = this.stage.clientWidth;
    const sh = this.stage.clientHeight;
    if (sw <= 0 || sh <= 0) return;

    const vw = this.engine.width || this.synth.width;
    const vh = this.engine.height || this.synth.height;
    const scale = Math.min(sw / vw, sh / vh);
    const drawW = Math.max(1, Math.floor(vw * scale));
    const drawH = Math.max(1, Math.floor(vh * scale));

    if (drawW === this.drawW && drawH === this.drawH) {
      return;
    }
    this.drawW = drawW;
    this.drawH = drawH;

    this.canvas.style.width = `${drawW}px`;
    this.canvas.style.height = `${drawH}px`;
    this.canvasFrame.style.width = `${drawW}px`;
    this.canvasFrame.style.height = `${drawH}px`;
    this._syncWipeOverlay();
  }

  _syncWipeOverlay() {
    const pos = this.engine.params.splitPos;
    const pct = Math.round(pos * 100);
    this.ui.ctrlWipe.value = String(pct);
    this.ui.valWipe.textContent = `${pct}%`;

    if (pct > 0 && pct < 100) {
      const width = this.drawW || this.canvas.clientWidth;
      const px = Math.round(pos * width);
      this.ui.wipeOverlay.classList.remove('is-hidden');
      this.ui.wipeHandle.style.transform = `translateX(${px}px)`;
      this.ui.wipeTag.textContent = `RAW | EXT ${pct}%`;
    } else {
      this.ui.wipeOverlay.classList.add('is-hidden');
    }
  }

  _syncUI() {
    const p = this.engine.params;

    for (const pill of this.ui.wsPills) {
      pill.classList.toggle('is-active', pill.dataset.mode === p.mode);
    }
    for (const pill of this.ui.srcPills) {
      pill.classList.toggle('is-active', pill.dataset.source === this.sourceType);
    }

    this.ui.pillSource.textContent = SOURCE_LABELS[this.sourceType];
    this.ui.sourceHint.textContent = SOURCE_HINTS[this.sourceType];
    this.ui.modeSummary.textContent = MODE_SUMMARIES[p.mode];

    const isRgbMode = p.mode === 'rgb-shift' || p.mode === 'rgb-motion';
    this.ui.rgbBlock.classList.toggle('is-hidden', !isRgbMode);

    this.ui.ctrlDelay.value = String(p.delay);
    this.ui.valDelay.textContent = `${p.delay}f`;

    this.ui.ctrlGain.value = String(p.gain);
    this.ui.valGain.textContent = `${p.gain.toFixed(1)}x`;

    this.ui.ctrlThreshold.value = String(p.threshold);
    this.ui.valThreshold.textContent = p.threshold.toFixed(3);

    this.ui.ctrlTrail.value = String(p.trailDecay);
    this.ui.valTrail.textContent = p.trailDecay.toFixed(2);

    this.ui.ctrlRDelay.value = String(p.rgbDelays[0]);
    this.ui.valRDelay.textContent = `${p.rgbDelays[0]}f`;
    this.ui.ctrlGDelay.value = String(p.rgbDelays[1]);
    this.ui.valGDelay.textContent = `${p.rgbDelays[1]}f`;
    this.ui.ctrlBDelay.value = String(p.rgbDelays[2]);
    this.ui.valBDelay.textContent = `${p.rgbDelays[2]}f`;

    this.ui.btnGrayscale.classList.toggle('is-active', p.grayscale);
    this.ui.transportBar.classList.toggle('is-hidden', this.sourceType !== 'file');
    this.ui.btnPlayPause.textContent = this.paused ? 'PLAY' : 'PAUSE';

    const stats = this.engine.getStats();
    this.ui.btnRecord.classList.toggle('is-recording', stats.isRecording);
    this.ui.btnRecord.textContent = stats.isRecording ? 'STOP REC [r]' : 'REC WEBM [r]';

    this.ui.pillState.classList.remove('is-live', 'is-paused', 'is-rec');
    if (stats.isRecording) {
      this.ui.pillState.textContent = 'REC ●';
      this.ui.pillState.classList.add('is-rec');
    } else if (this.paused) {
      this.ui.pillState.textContent = 'PAUSED';
      this.ui.pillState.classList.add('is-paused');
    } else {
      this.ui.pillState.textContent = 'LIVE';
      this.ui.pillState.classList.add('is-live');
    }

    this._syncWipeOverlay();
  }

  _updateTelemetry(now) {
    if (now - this.lastTelemetryTs < 120) return;
    this.lastTelemetryTs = now;

    const stats = this.engine.getStats();
    const fps = stats.fps > 0 ? stats.fps : 60;
    const delayFrames = this.engine.params.delay;
    const deltaMs = (delayFrames / fps) * 1000;

    this.ui.statFps.textContent = stats.fps > 0 ? stats.fps.toFixed(1) : '--';
    this.ui.statFrameMs.textContent = stats.frameMs > 0 ? `${stats.frameMs.toFixed(2)}` : '--';
    this.ui.statDeltaT.textContent = `${deltaMs.toFixed(0)}ms`;
    this.ui.statVram.textContent = `${stats.vramMb.toFixed(1)}`;
    this.ui.pillMotion.textContent = `Δ ${stats.motionPct.toFixed(1)}%`;

    if (stats.width > 0) {
      this.ui.viewportMeta.textContent =
        `${stats.width}×${stats.height} · ring ${stats.count}/${stats.capacity} · drag canvas to wipe`;
    }

    if (this.sourceType === 'file' && Number.isFinite(this.videoEl.duration) && this.videoEl.duration > 0) {
      const cur = this.videoEl.currentTime;
      const dur = this.videoEl.duration;
      this.ui.videoTimecode.textContent = `${formatTimecode(cur)} / ${formatTimecode(dur)}`;
      if (!this.scrubbing) {
        this.ui.videoScrub.value = String(Math.round((cur / dur) * 1000));
      }
    }
  }

  setMode(mode) {
    if (!MODE_LIST.includes(mode)) return;
    this.engine.setParams({ mode });
    this._schedulePausedRender();
    this._syncUI();
    this._setStatus(`mode -> ${mode}`);
  }

  setDelay(nextDelay) {
    const clamped = Math.max(1, Math.min(60, Math.round(nextDelay)));
    this.engine.setParams({ delay: clamped });
    this._schedulePausedRender();
    this._syncUI();
  }

  togglePause() {
    this.paused = !this.paused;
    if (this.sourceType === 'file') {
      if (this.paused) {
        this.videoEl.pause();
      } else {
        this.videoEl.play().catch(() => {});
      }
    }
    this._syncUI();
    this._setStatus(this.paused ? 'paused' : 'resumed');
  }

  triggerFreeze() {
    const ok = this.engine.freezeReference();
    if (!ok) return;
    if (this.engine.params.mode !== 'freeze') {
      this.engine.setParams({ mode: 'freeze' });
    }
    this._schedulePausedRender();
    this._syncUI();
    this._setStatus('frozen reference frame captured');
  }

  toggleWipe() {
    const next = this.engine.params.splitPos > 0.01 ? 0.0 : 0.5;
    this.engine.setParams({ splitPos: next });
    this._schedulePausedRender();
    this._syncWipeOverlay();
  }

  toggleGrayscale() {
    this.engine.setParams({ grayscale: !this.engine.params.grayscale });
    this._schedulePausedRender();
    this._syncUI();
  }

  async captureSnapshot() {
    try {
      const blob = await this.engine.capturePNG();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      triggerDownload(blob, `motion-extract-${this.engine.params.mode}-${stamp}.png`);
      this._setStatus('PNG snapshot saved');
    } catch (err) {
      this._setStatus(`snapshot failed: ${err.message}`, true);
    }
  }

  async toggleRecording() {
    const stats = this.engine.getStats();
    try {
      if (stats.isRecording) {
        const blob = await this.engine.stopRecording();
        this._syncUI();
        if (blob && blob.size > 0) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          triggerDownload(blob, `motion-extract-${this.engine.params.mode}-${stamp}.webm`);
          this._setStatus(`WebM saved (${(blob.size / (1024 * 1024)).toFixed(2)} MB)`);
        } else {
          this._setStatus('recording stopped (empty stream)');
        }
      } else {
        const fps = stats.fps > 10 ? Math.min(60, Math.round(stats.fps)) : 60;
        this.engine.startRecording(fps);
        this._syncUI();
        this._setStatus(`recording WebM at ${fps}fps`);
      }
    } catch (err) {
      this._setStatus(`recording error: ${err.message}`, true);
    }
  }

  _stopActiveVideoInput() {
    if (this.rvfcId !== null && 'cancelVideoFrameCallback' in this.videoEl) {
      this.videoEl.cancelVideoFrameCallback(this.rvfcId);
      this.rvfcId = null;
    }
    this.videoEl.onloadeddata = null;
    this.videoEl.onseeked = null;
    this.videoEl.onended = null;
    this.videoEl.pause();
    this.videoEl.removeAttribute('src');
    this.videoEl.srcObject = null;
    this.lastVideoTime = -1;

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }

  _attachVideoFrameSync(expectedSourceType, seq) {
    const video = this.videoEl;
    if (!this.hasRvfc) return;

    const onFrame = () => {
      if (this.sourceSeq !== seq || this.sourceType !== expectedSourceType) {
        return;
      }
      if (!this.paused || expectedSourceType !== 'file') {
        if (this.engine.pushFrame(video)) {
          this.engine.render(true);
          this._syncLayoutIfResized();
        }
      }
      this.rvfcId = video.requestVideoFrameCallback(onFrame);
    };
    this.rvfcId = video.requestVideoFrameCallback(onFrame);
  }

  async switchSource(type) {
    if (type === 'file') {
      this.fileInput.click();
      return;
    }

    const seq = ++this.sourceSeq;
    this._stopActiveVideoInput();
    this.paused = false;

    if (type === 'camo' || type === 'orbit') {
      this.sourceType = type;
      this.synth.setPreset(type);
      this.engine.resetHistory();
      this.engine.pushFrame(this.synth.render(0));
      this.engine.render(true);
      this._syncLayoutIfResized();
      this._syncUI();
      this._setStatus(`synthetic ${type} active`);
      return;
    }

    if (type === 'webcam' || type === 'screen') {
      let stream = null;
      try {
        stream =
          type === 'webcam'
            ? await navigator.mediaDevices.getUserMedia({
                video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
                audio: false,
              })
            : await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: { ideal: 60 } },
                audio: false,
              });

        if (seq !== this.sourceSeq) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        this.mediaStream = stream;
        this.sourceType = type;
        this.engine.resetHistory();
        this.videoEl.loop = false;
        this.videoEl.srcObject = stream;
        await this.videoEl.play();

        if (seq !== this.sourceSeq) {
          this._stopActiveVideoInput();
          return;
        }

        const [track] = stream.getVideoTracks();
        if (track) {
          track.onended = () => {
            if (this.sourceSeq === seq && this.sourceType === type) {
              this.switchSource('camo');
              this._setStatus(`${type} stream ended -> reverted to synth:camo`);
            }
          };
        }

        this._attachVideoFrameSync(type, seq);
        this._syncUI();
        this._setStatus(`${type} capture active`);
      } catch (err) {
        if (stream) {
          for (const track of stream.getTracks()) track.stop();
        }
        if (seq === this.sourceSeq) {
          this._setStatus(`${type} unavailable: ${err.message}`, true);
        }
      }
    }
  }

  async loadVideoFile(file) {
    if (!file) return;
    const seq = ++this.sourceSeq;
    this._stopActiveVideoInput();
    this.sourceType = 'file';
    this.paused = false;
    this.engine.resetHistory();

    this.objectUrl = URL.createObjectURL(file);
    this.videoEl.src = this.objectUrl;
    this.videoEl.loop = this.ui.btnLoop.classList.contains('is-on');
    this.videoEl.playbackRate = PLAYBACK_RATES[this.rateIdx];

    this.videoEl.onloadeddata = () => {
      if (this.sourceSeq !== seq || this.sourceType !== 'file') return;
      if (!this.hasRvfc || this.paused) {
        this.engine.pushFrame(this.videoEl);
        this.engine.render(false);
        this._syncLayoutIfResized();
      }
      this._syncUI();
    };

    this.videoEl.onseeked = () => {
      if (this.sourceSeq !== seq || this.sourceType !== 'file') return;
      if (!this.hasRvfc || this.paused) {
        this.engine.pushFrame(this.videoEl);
        this.engine.render(false);
      }
    };

    this.videoEl.onended = () => {
      if (this.sourceSeq !== seq || this.sourceType !== 'file') return;
      if (!this.videoEl.loop) {
        this.paused = true;
        this._syncUI();
        this._setStatus('video ended');
      }
    };

    try {
      await this.videoEl.play();
      if (seq !== this.sourceSeq) {
        return;
      }
      this._attachVideoFrameSync('file', seq);
      this._syncUI();
      this._setStatus(`loaded: ${file.name}`);
    } catch (err) {
      if (seq === this.sourceSeq) {
        this._stopActiveVideoInput();
        this._setStatus(`failed to play file: ${err.message}`, true);
      }
    }
  }

  _updateWipeFromPointer(clientX) {
    const rect = this.wipeDragRect || this.canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pos = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    this.engine.setParams({ splitPos: pos });
    this._schedulePausedRender();
    this._syncWipeOverlay();
  }

  _bindEvents() {
    window.addEventListener('resize', () => this._syncLayoutSize());
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this._syncLayoutSize()).observe(this.stage);
    }

    for (const pill of this.ui.wsPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.setMode(pill.dataset.mode);
      });
    }

    for (const pill of this.ui.srcPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.switchSource(pill.dataset.source);
      });
    }

    this.fileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.loadVideoFile(file);
      this.fileInput.value = '';
    });

    // Drag & Drop video file onto viewport
    let dragDepth = 0;
    this.stage.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth += 1;
      this.ui.dropOverlay.classList.remove('is-hidden');
    });
    this.stage.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    this.stage.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        this.ui.dropOverlay.classList.add('is-hidden');
      }
    });
    this.stage.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.ui.dropOverlay.classList.add('is-hidden');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        this.loadVideoFile(file);
      }
    });

    // Pointer wipe drag on canvas & wipe handle
    this.stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.draggingWipe = true;
      this.wipeDragRect = this.canvas.getBoundingClientRect();
      this.stage.setPointerCapture(e.pointerId);
      this._updateWipeFromPointer(e.clientX);
    });
    this.stage.addEventListener('pointermove', (e) => {
      if (!this.draggingWipe) return;
      this._updateWipeFromPointer(e.clientX);
    });
    const endWipeDrag = (e) => {
      if (!this.draggingWipe) return;
      this.draggingWipe = false;
      this.wipeDragRect = null;
      if (this.stage.hasPointerCapture(e.pointerId)) {
        this.stage.releasePointerCapture(e.pointerId);
      }
    };
    this.stage.addEventListener('pointerup', endWipeDrag);
    this.stage.addEventListener('pointercancel', endWipeDrag);

    // Parameter sliders
    this.ui.ctrlDelay.addEventListener('input', (e) => {
      this.setDelay(Number(e.target.value));
    });
    this.ui.ctrlGain.addEventListener('input', (e) => {
      const gain = Number(e.target.value);
      this.engine.setParams({ gain });
      this._schedulePausedRender();
      this.ui.valGain.textContent = `${gain.toFixed(1)}x`;
    });
    this.ui.ctrlThreshold.addEventListener('input', (e) => {
      const threshold = Number(e.target.value);
      this.engine.setParams({ threshold });
      this._schedulePausedRender();
      this.ui.valThreshold.textContent = threshold.toFixed(3);
    });
    this.ui.ctrlTrail.addEventListener('input', (e) => {
      const trailDecay = Number(e.target.value);
      this.engine.setParams({ trailDecay });
      this._schedulePausedRender();
      this.ui.valTrail.textContent = trailDecay.toFixed(2);
    });
    this.ui.ctrlWipe.addEventListener('input', (e) => {
      const pct = Number(e.target.value);
      this.engine.setParams({ splitPos: pct / 100 });
      this._schedulePausedRender();
      this._syncWipeOverlay();
    });

    const updateRgbDelays = () => {
      const r = Number(this.ui.ctrlRDelay.value);
      const g = Number(this.ui.ctrlGDelay.value);
      const b = Number(this.ui.ctrlBDelay.value);
      this.engine.setParams({ rgbDelays: [r, g, b] });
      this._schedulePausedRender();
      this.ui.valRDelay.textContent = `${r}f`;
      this.ui.valGDelay.textContent = `${g}f`;
      this.ui.valBDelay.textContent = `${b}f`;
    };
    this.ui.ctrlRDelay.addEventListener('input', updateRgbDelays);
    this.ui.ctrlGDelay.addEventListener('input', updateRgbDelays);
    this.ui.ctrlBDelay.addEventListener('input', updateRgbDelays);

    // Action buttons
    this.ui.btnGrayscale.addEventListener('click', () => {
      this.ui.btnGrayscale.blur();
      this.toggleGrayscale();
    });
    this.ui.btnFreeze.addEventListener('click', () => {
      this.ui.btnFreeze.blur();
      this.triggerFreeze();
    });
    this.ui.btnRecord.addEventListener('click', () => {
      this.ui.btnRecord.blur();
      this.toggleRecording();
    });
    this.ui.btnSnap.addEventListener('click', () => {
      this.ui.btnSnap.blur();
      this.captureSnapshot();
    });

    // Video transport bar
    this.ui.btnPlayPause.addEventListener('click', () => {
      this.ui.btnPlayPause.blur();
      this.togglePause();
    });
    this.ui.btnLoop.addEventListener('click', () => {
      const next = !this.ui.btnLoop.classList.contains('is-on');
      this.ui.btnLoop.classList.toggle('is-on', next);
      this.videoEl.loop = next;
    });
    this.ui.btnRate.addEventListener('click', () => {
      this.rateIdx = (this.rateIdx + 1) % PLAYBACK_RATES.length;
      const rate = PLAYBACK_RATES[this.rateIdx];
      this.videoEl.playbackRate = rate;
      this.ui.btnRate.textContent = `${rate.toFixed(1)}x`;
    });
    this.ui.videoScrub.addEventListener('pointerdown', () => {
      this.scrubbing = true;
    });
    this.ui.videoScrub.addEventListener('pointerup', () => {
      this.scrubbing = false;
    });
    this.ui.videoScrub.addEventListener('input', (e) => {
      if (Number.isFinite(this.videoEl.duration) && this.videoEl.duration > 0) {
        this.videoEl.currentTime = (Number(e.target.value) / 1000) * this.videoEl.duration;
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key;

      if (key >= '1' && key <= '5') {
        e.preventDefault();
        this.setMode(MODE_LIST[Number(key) - 1]);
        return;
      }
      if (key === '[') {
        e.preventDefault();
        this.setDelay(this.engine.params.delay - 1);
        return;
      }
      if (key === ']') {
        e.preventDefault();
        this.setDelay(this.engine.params.delay + 1);
        return;
      }
      if (key === ' ') {
        e.preventDefault();
        this.togglePause();
        return;
      }
      switch (key.toLowerCase()) {
        case 'f':
          e.preventDefault();
          this.triggerFreeze();
          break;
        case 'w':
          e.preventDefault();
          this.toggleWipe();
          break;
        case 'g':
          e.preventDefault();
          this.toggleGrayscale();
          break;
        case 's':
          e.preventDefault();
          this.captureSnapshot();
          break;
        case 'r':
          e.preventDefault();
          this.toggleRecording();
          break;
        case 'o':
          e.preventDefault();
          this.fileInput.click();
          break;
        default:
          break;
      }
    });
  }

  _startLoop() {
    const tick = (now) => {
      const dt = (now - this.lastFrameTs) / 1000;
      this.lastFrameTs = now;

      if (!this.paused) {
        if (this.sourceType === 'camo' || this.sourceType === 'orbit') {
          const frame = this.synth.render(dt);
          this.engine.pushFrame(frame);
          this.engine.render(true);
          this._syncLayoutIfResized();
        } else if (!this.hasRvfc) {
          if (this.sourceType === 'file') {
            if (this.videoEl.readyState >= 2 && this.videoEl.currentTime !== this.lastVideoTime) {
              this.lastVideoTime = this.videoEl.currentTime;
              this.engine.pushFrame(this.videoEl);
              this.engine.render(true);
              this._syncLayoutIfResized();
            }
          } else if (this.videoEl.readyState >= 2) {
            this.engine.pushFrame(this.videoEl);
            this.engine.render(true);
            this._syncLayoutIfResized();
          }
        }
      }

      this._updateTelemetry(now);
      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  try {
    new MotionApp();
  } catch (err) {
    const status = document.getElementById('status-msg');
    if (status) {
      status.textContent = err.message;
      status.classList.add('is-error');
    }
  }
});

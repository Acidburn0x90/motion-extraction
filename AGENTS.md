# AGENTS.md — motion-extraction

## Architecture & Tech Stack
- **Type:** Zero-dependency ES Modules (`"type": "module"`) running in both modern browsers (WebGL2) and Node.js (`>=20`).
- **Browser Pipeline:** WebGL2 (`GLSL ES 3.00`) using an immutable `TEXTURE_2D_ARRAY` (`RGBA8`) ring buffer populated via `stagingTex` `texSubImage2D` + GPU `copyTexSubImage3D` (zero per-frame texture reallocations).
- **CLI Pipeline:** Node.js entrypoint spawning `ffmpeg` (`libavfilter`) with programmatically constructed `-filter_complex` pipelines.
- **UI System:** Arch Linux / Hyprland / Waybar 0-gap charcoal monotone aesthetic (`#0b0b0d` canvas, `#131316` surface, `#16161a` tiles, `1px solid #26262b` borders, `'Silkscreen'` + `'JetBrains Mono'`).

## Directory & File Map
- `src/ring-buffer.js` — Pure `computeRingCapacity()` VRAM budget allocator (`512 MiB` default, `16..128` layer bounds) and `RingBufferState` circular index tracker.
- `src/filtergraph.js` — Pure `buildFiltergraph()` generator for FFmpeg (`classic`, `absdiff`, `rgb-shift`, `freeze`).
- `src/shaders.js` — GLSL ES 3.00 fullscreen vertex shader (`gl_VertexID`), extraction shader with folded trail pass (`uFrames`, `uFreezeTex`, `uPrevTrailTex`, split-wipe), and present shader.
- `src/engine.js` — `MotionEngine` WebGL2 manager: `stagingTex` + `copyTexSubImage3D` ring uploads, ring history preservation on grow, GPU `copyTexSubImage2D` freeze capture, lazy 2-pass ping-pong trail FBOs, non-blocking `32x18` PBO + `fenceSync` motion energy readback, PNG snapshot, `MediaRecorder` WebM capture.
- `src/synth-source.js` — Real-time `960x540` offscreen canvas generator (`camo` Posy Camouflage Noise + `orbit` Harmonic Orbits).
- `src/app.js` — UI controller, `requestVideoFrameCallback` frame sync, drag-and-drop video loader, pointer split-wipe handle, keyboard shortcuts.
- `index.html`, `src/styles.css` — 0-gap Waybar + tiling workspace layout.
- `bin/motion-extract` — Executable FFmpeg CLI wrapper (`--input`, `--output`, `--mode`, `--delay`, `--gain`, `--rgb-delays`, `--grayscale`, `--dry-run`, `--help`).
- `bin/motion-serve` — Zero-dependency static HTTP dev server.
- `tests/ring-buffer.test.mjs`, `tests/filtergraph.test.mjs` — `node:test` suites for pure core modules.

## Endpoints, Ports & Protocol Specs
- **Local HTTP Server (`bin/motion-serve`):**
  - Default bind: `http://127.0.0.1:4173` (configurable via `--host` and `-p`/`--port`).
  - Containment: resolves paths strictly within repository root (`403` on traversal, `Cache-Control: no-store`).
  - No external backend APIs, webhooks, or credentials required.
- **Hosting / Deployment:** Pure static site (`index.html` + `src/`). If deployed to GitHub Pages with a custom domain, preserve any root `CNAME` file.

## Local Execution & Testing
- **Start browser app:** `npm run serve` or `./bin/motion-serve --port 4173`
- **Run unit tests:** `npm test` (`node --test tests/*.test.mjs`)
- **Run CLI dry-run:** `./bin/motion-extract -i clip.mp4 --dry-run`
- **CLI exit codes:** `0` success, `1` runtime / missing input / ffmpeg error, `2` invalid CLI flags or filtergraph parameters. `stdout` emits only output path / dry-run command / `--help`; `stderr` receives logs and errors.

## Maintenance & Git Conventions
- Use Conventional Commits (`feat:`, `fix:`, `refactor:`, `chore:`, `docs:`, `test:`).
- Keep `src/ring-buffer.js` and `src/filtergraph.js` free of DOM/browser globals so Node tests run directly.
- Never commit generated media (`*.mp4`, `*.webm`, `*.mkv`, `*.mov`), secrets, or `graphify-out/`.
- Run `npm test` and verify `ffmpeg` CLI smoke output before committing changes.

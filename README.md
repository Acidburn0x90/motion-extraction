# motion-extraction

An amateur GPU and FFmpeg CLI sandbox recreating [Posy's (Michiel de Boer)](https://www.youtube.com/watch?v=NSS6yAMZF78) **Motion Extraction** technique.

> **Note:** This is a personal hobbyist learning experiment built with zero runtime dependencies (plain ESM, WebGL2 GLSL ES 3.00, and `ffmpeg` filtergraphs).

## How It Works

Motion extraction reveals temporal change by subtracting or blending a frame with a time-shifted copy of itself:

- **`classic`**: Posy's 50% blend with an inverted delayed frame (`0.5 + 0.5 * (curr - delayed) * gain`). Static areas vanish into flat neutral gray.
- **`absdiff`**: Absolute frame delta (`max(abs(curr - delayed) - threshold, 0) * gain`) against a `#000000` OLED-friendly background.
- **`rgb-shift`**: Independent temporal offsets for R, G, and B channels, splitting moving edges into chromatic echoes.
- **`rgb-motion`**: Signed Posy difference against a temporally staggered RGB composite.
- **`freeze`**: Compares every incoming frame against a pinned reference frame (`f` in browser, frame `0` in CLI).

## Browser App (WebGL2)

```sh
npm run serve
# or: ./bin/motion-serve --port 4173
```

Open `http://127.0.0.1:4173`. It launches straight into the built-in **Posy Camouflage Noise** synthetic generator so motion extraction is immediately visible at 60–120fps. Drop any video file onto the viewport or switch to `FILE`, `WEBCAM`, or `SCREEN`.

### Keybinds

| Key | Action |
| --- | --- |
| `1` – `5` | Switch mode (`classic`, `absdiff`, `rgb-shift`, `rgb-motion`, `freeze`) |
| `[` / `]` | Decrease / increase frame delay |
| `Space` | Play / pause |
| `f` | Capture frozen reference frame |
| `w` | Toggle 50% split-screen comparison wipe |
| `g` | Toggle grayscale / luma output |
| `s` | Save PNG snapshot |
| `r` | Start / stop WebM recording |
| `o` | Open local video file |

## FFmpeg CLI

Requires `ffmpeg` in `PATH`.

```sh
./bin/motion-extract -i input.mp4 -o out.mp4 --mode classic --delay 4 --gain 2.5
./bin/motion-extract -i input.mp4 -o out-abs.mp4 --mode absdiff --delay 6 --gain 4 --grayscale
./bin/motion-extract -i input.mp4 -o out-rgb.mp4 --mode rgb-shift --rgb-delays 2,6,10
./bin/motion-extract -i input.mp4 -o out-freeze.mp4 --mode freeze --gain 3
./bin/motion-extract -i input.mp4 --dry-run
```

## Tests

```sh
npm test
```

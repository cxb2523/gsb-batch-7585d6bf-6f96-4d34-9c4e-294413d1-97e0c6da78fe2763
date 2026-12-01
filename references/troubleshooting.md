# Troubleshooting

## The renderer says the scene "never set window.__ready"
Look at the lines printed above that message: page exceptions, `[load failed]` lines and 404s explain it almost every time.
- `[load failed] https://cdn.jsdelivr.net/...`: the machine is offline or blocks the CDN. Use the vendored copy (below).
- A module `import` that cannot be resolved: the import map in `index.html` is missing a `three/addons/` entry or has a typo,
  or the addon is not in `vendor/three` (404 on `vendor/three/examples/jsm/...`; see below).
- An error thrown inside your scene code before `installTimeline(...)` ran: fix it; the page never reaches the end of the script.
- A `GLTFLoader`/texture request that 404s: the file is outside the served folder. Put assets next to `index.html` (or pass `--root`).

## Offline / vendored Three.js
Nothing to do for the starter: Three.js r170 lives in `templates/starter/vendor/three` and the import map points there,
so a copied scene folder is self-contained (`render.mjs` serves the scene's folder). Only the addons the starter uses or
these references mention are included (post-processing, BokehPass, RoomEnvironment, GLTFLoader, RGBELoader). For another
one, copy it from the same version into `vendor/three/examples/jsm/`, or map that single file to the CDN in the import
map; `vendor/three/README.md` shows both.

Other remote files (fonts, models, CDN addons) are cached in `~/.cache/cinematic-3d-video` the first time the renderer
sees them and served from disk afterwards (`--cache-dir` moves it, `--no-cache` disables it), so only the first render
that uses them needs internet.

## Black, empty or flickering frames
- Missing `preserveDrawingBuffer: true` on the WebGL renderer (the starter sets it).
- `seek()` is asynchronous. It must draw before it returns.
- The first frame is black: `installTimeline` calls `seek(0)` once; custom scenes must do the same before `__ready = true`.
- Lights/shadows flicker between frames: something depends on previous state or on `Math.random()`/real time.

## Very slow rendering
- The log line `WebGL renderer: ... SwiftShader` means software rendering (no GPU access). That is 10-50x slower. On a
  normal desktop with a GPU it should show your graphics card (`ANGLE (NVIDIA ... RTX ...)`). If it does not, update the
  GPU driver, close other Chrome headless instances, or try `--gl gpu` to see the real error instead of silently falling back.
- No GPU and several CPU cores: `--workers 4` renders different parts of the video in parallel Chrome instances.
- Lower the cost per frame: `--scale 1` while iterating, shadow `mapSize` 1024, fewer particles, and `bloom: null` in
  `createStage()` if the shot does not need the glow (the starter has no setting for the bloom resolution).
- `--crf 18 --preset veryfast` is the default; slower presets cost minutes for tiny gains. For small files raise `--crf` (23-28).
- Time budget: `frames x seconds-per-frame`. Measure with `--stills` or a 2-second `--start/--end` range first.

## Odd sizes and formats
- `--width` and `--height` must be even (H.264 `yuv420p`).
- 4K: `--width 3840 --height 2160` works if the GPU has the memory; first test a still at that size.
- Vertical: `--width 1080 --height 1920`. Make the scene respond to aspect ratio (`camera.aspect = w/h` is set from `innerWidth/innerHeight`; widen the FOV or pull the camera back for portrait).
- Transparent video: `--alpha --out clip.webm` (VP9) or `clip.mov` (ProRes 4444). The page itself must be transparent:
  `createStage({ alpha: true })` (or passing `--query alpha` to the starter) enables WebGL alpha, clears to transparent,
  omits `scene.background`, sets `html, body { background: transparent }`, and skips `UnrealBloomPass` (which writes
  opaque alpha). For custom Three.js stages, configure `new WebGLRenderer({ alpha: true })`, no `scene.background`, and
  `html, body { background: transparent }` without bloom.
- Viewports shorter than about 160 px make headless Chrome stop answering screenshot requests. The renderer refuses
  `--height` below 160 (and a screenshot that takes over 60 s aborts with a message instead of hanging).

## Command-line errors
- `Unknown option --foo (did you mean --bar?)`: the renderer rejects flags it does not know instead of ignoring them.
  Use the suggested spelling, or check `node scripts/render.mjs --help`.
- `CHROME_PATH does not exist: ...`: the variable points to a missing file and is used instead of auto-detection.
  Fix the path or unset it; `node scripts/render.mjs --doctor` shows which browser it finds (or the same error).
- `the scene reported N error(s) during the render`: the page threw outside `seek()` (a timer, promise or `requestAnimationFrame`
  callback), called `console.error`, or failed a load. The video or stills are written, but the exit code is 1 because
  they may be wrong. Fix the errors listed, or pass `--allow-errors` if they are harmless.
- `contact sheet: drawtext failed, writing it without time labels`: the ffmpeg build has no `drawtext` (check
  `--doctor`) or no font was found. The sheet is still written; install a full FFmpeg build to get the labels.
- `--start Ns is at or past the end of the scene`: the range starts after `window.__duration`. Pick an earlier `--start`,
  or pass `--end`/`--duration` to render past the scene's own length. `--end` must be after `--start`; with both
  `--end` and `--duration`, `--end` wins and a warning says so.
- Ctrl+C (SIGINT) or SIGTERM stops Chrome and ffmpeg and deletes the temporary `<out>.work` folder; the exit code is
  130 for Ctrl+C and 143 for SIGTERM. `--out` is only written when a render finishes, so just run it again.

## Platform notes
- **Windows:** Chrome and Edge are found automatically. Use PowerShell or CMD with backslashes
  (`node scripts\render.mjs templates\starter\index.html --out video.mp4`). Install tools with
  `winget install OpenJS.NodeJS.LTS` and `winget install Gyan.FFmpeg`, then open a new terminal.
- **macOS:** `brew install node ffmpeg`; Chrome is found under `/Applications`.
- **Linux/containers:** install `google-chrome` or `chromium`; running as root adds `--no-sandbox` automatically. Without a
  GPU the renderer falls back to SwiftShader (works, slowly).
- Set `CHROME_PATH` to use a specific browser binary.

## ffmpeg
- `ffmpeg not found on PATH`: install it and reopen the terminal.
- Output plays but is huge: raise `--crf`. Output looks soft: lower `--crf` (16-18) and use `--scale 2`.
- Colours look shifted in a player compared with the browser preview: every video output (MP4, and WebM/MOV with
  `--alpha`) is converted with the BT.709 matrix and tagged BT.709 (`ffprobe` shows `color_space=bt709`). If you re-encode it yourself, keep
  `-colorspace bt709 -color_primaries bt709 -color_trc bt709` so players do not guess.
- The MP4 will not play on a phone: the pipeline already uses `yuv420p` and `+faststart`; check the file with `ffprobe` and re-render only if the size/fps differ from what you asked for.

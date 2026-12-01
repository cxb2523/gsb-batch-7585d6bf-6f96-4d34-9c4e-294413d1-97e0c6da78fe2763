# Several scenes, audio, other formats

- **Multi-scene videos:** render each scene to its own MP4 with identical size, fps and encoder settings, then join
  without re-encoding: write a `list.txt` with `file 'a.mp4'` lines and run
  `ffmpeg -f concat -safe 0 -i list.txt -c copy out.mp4`. Put crossfades inside a scene's own timeline (the last second
  of one scene and first second of the next both fade through black/colour) rather than blending finished files,
  which would encode everything twice.
- **Audio:** `--audio track.mp3` muxes it in and trims to the video (aligned with `--start` too). To change only the sound later:
  `ffmpeg -i video.mp4 -i new.mp3 -map 0:v -map 1:a -c:v copy -shortest out.mp4`.
- **Music-reactive scenes:** with `--audio`, the loudness of the rendered range is analysed up front and exposed to
  the page, so a scene can stay a pure function of `t`: `import { audio } from './lib/stage.js'; const { low, mid, high, rms } = audio(t);`
  (each 0..1; `low` is the bass). `audio(t)` is the loudness of the track at `t` itself, also with `--start`. Use it
  for scale pulses, light intensity, bloom strength. Without `--audio` it returns zeros.
- **Transparent video:** `--alpha --out clip.webm` (or `.mov`, ProRes 4444). The scene must have a transparent background
  (no `scene.background`, a transparent clear colour, `body { background: transparent }`); check one still first.
  The page can read `--query alpha` from `location.search` to switch its background off.
- **GIF / WebM / smaller copy:** re-encode the finished MP4 with ffmpeg; never re-render for a format change.
  For a GIF, build a palette from the clip itself (`palettegen`) and map the frames with it (`paletteuse`) in one pass;
  without them ffmpeg uses a generic 256-colour palette and gradients band and crawl:
  ```bash
  ffmpeg -i video.mp4 -vf "fps=15,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" -loop 0 clip.gif
  ```
  Lower `fps` and the width for smaller files; `-loop 0` loops forever. Keep GIFs short (a few seconds).
- **Changing one scene** means re-rendering that scene's file (and the next one only if a crossfade lives in it).

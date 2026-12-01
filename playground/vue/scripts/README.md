# Playground local media fixtures

The source-switch convergence playground runs entirely against **local** media —
no network streams required. The fixtures are generated, not committed (see the
root `.gitignore`).

## Generate the fixtures

From the repo root:

```bash
pnpm --filter @vue-player/playground-vue media
# or, from this directory:
node scripts/generate-media.mjs
```

This writes to `public/media/`:

| Path | Contents |
| --- | --- |
| `stream-a/master.m3u8` | HLS ladder **720p / 480p / 360p** |
| `stream-b/master.m3u8` | HLS ladder **1080p / 720p / 240p** |
| `movie.mp4` | progressive MP4 (no quality menu) |
| `subs-en.vtt`, `subs-ru.vtt` | subtitles present on every source |
| `subs-fr.vtt` | subtitles only on stream B (fallback demo) |

## ffmpeg resolution

The generator needs an `ffmpeg` binary and resolves it in this order:

1. the `FFMPEG_PATH` environment variable
2. an `ffmpeg-static` package resolvable from this workspace
3. a system `ffmpeg` on `PATH`

Example with an externally installed static build (kept out of the repo):

```bash
FFMPEG_PATH=/path/to/ffmpeg node scripts/generate-media.mjs
```

## Why these exact ladders?

- **720p exists on both HLS streams** → a manual 720p pick is restored after a
  switch (the `preferredQuality` convergence path).
- **480p exists only on stream A** → picking 480p then switching to stream B
  honestly falls back to `Auto` because the height is missing.
- **MP4 has no levels** → the Quality entry is hidden entirely.
- **French exists only on stream B** → selecting it then switching to the MP4
  exercises the subtitle default/off fallback, while English/Russian demonstrate
  track retention across HLS → HLS → MP4.

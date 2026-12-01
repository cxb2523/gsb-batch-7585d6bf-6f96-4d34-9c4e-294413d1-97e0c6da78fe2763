/**
 * Generates the fully local media fixtures used by the playground to verify
 * source-switch convergence (two HLS ladders + one MP4, plus WebVTT tracks).
 *
 * Resolves an ffmpeg binary from, in order:
 *   1. the FFMPEG_PATH environment variable
 *   2. an externally installed ffmpeg-static package (see scripts/README.md)
 *   3. a system `ffmpeg` on PATH
 *
 * Run from the repo root:  node playground/vue/scripts/generate-media.mjs
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(here, '..', 'public', 'media')
const require = createRequire(import.meta.url)

function resolveFfmpeg() {
  if (process.env.FFMPEG_PATH && existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH
  }
  try {
    const staticPath = require('ffmpeg-static')
    if (staticPath && existsSync(staticPath)) return staticPath
  } catch {
    // ffmpeg-static is an optional, externally managed tool — fall through.
  }
  return 'ffmpeg'
}

const FFMPEG = resolveFfmpeg()

function run(args, label) {
  console.log(`\n▶ ${label}`)
  const result = spawnSync(FFMPEG, args, { stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`✖ ffmpeg failed (${label})`)
    process.exit(result.status ?? 1)
  }
}

// Builds the ffmpeg args for a multi-variant VOD HLS ladder with a master
// playlist. One lavfi input per rendition; the hls muxer emits both the
// master playlist and one sub-playlist + segments per variant.
function hlsArgs({ variantSubdir, masterName, ladder, label }) {
  const inputs = []
  ladder.forEach((level) => {
    // testsrc2 generates the frames; drawtext is a chained filter (its own
    // option, not a testsrc2 parameter).
    const filter =
      `testsrc2=size=${level.size}:rate=30:duration=12` +
      `,drawtext=text='${label} ${level.height}p':fontsize=48:fontcolor=white:x=40:y=40`
    inputs.push('-f', 'lavfi', '-i', filter)
  })

  const maps = ladder.flatMap((_, i) => ['-map', `${i}:v`])
  // This ffmpeg build parses var_stream_map keyvals with a colon (`name:`),
  // not an equals sign — the `=` form is rejected with "Invalid keyval".
  const varStreamMap = ladder.map((_level, i) => `v:${i},name:${ladder[i].height}p`).join(' ')

  // Per-rendition target bitrates; without them ffmpeg cannot write the
  // EXT-X-STREAM-INF BANDWIDTH/RESOLUTION tags into the master playlist.
  const bitrateArgs = ladder.flatMap((level, i) => [
    `-b:v:${i}`,
    `${level.bitrate}k`,
    `-maxrate:v:${i}`,
    `${level.bitrate}k`,
    `-bufsize:v:${i}`,
    `${level.bitrate * 2}k`,
  ])

  return [
    '-y',
    ...inputs,
    ...maps,
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    ...bitrateArgs,
    '-g',
    '30',
    '-keyint_min',
    '30',
    '-sc_threshold',
    '0',
    '-var_stream_map',
    varStreamMap,
    '-master_pl_name',
    masterName,
    '-f',
    'hls',
    '-hls_time',
    '4',
    '-hls_playlist_type',
    'vod',
    '-hls_flags',
    'independent_segments',
    '-strftime',
    '0',
    '-hls_segment_filename',
    resolve(outDir, variantSubdir, 'seg_%v_%03d.ts'),
    // With multiple variants both the playlist and segment filenames need %v.
    resolve(outDir, variantSubdir, 'playlist_%v.m3u8'),
  ]
}

function writeVtt(name, cues) {
  const body = [
    'WEBVTT',
    '',
    ...cues.flatMap((cue) => [`${cue.start} --> ${cue.end}`, cue.text, '']),
  ].join('\n')
  writeFileSync(resolve(outDir, name), body, 'utf8')
}

console.log(`Using ffmpeg: ${FFMPEG}`)
console.log(`Output dir:   ${outDir}`)

rmSync(outDir, { recursive: true, force: true })
mkdirSync(resolve(outDir, 'stream-a'), { recursive: true })
mkdirSync(resolve(outDir, 'stream-b'), { recursive: true })

// HLS A — ladder 720p/480p/360p (the 480p manual pick can be restored on B too).
run(
  hlsArgs({
    variantSubdir: 'stream-a',
    masterName: 'master.m3u8',
    label: 'HLS-A',
    ladder: [
      { size: '1280x720', height: 720, bitrate: 2500 },
      { size: '854x480', height: 480, bitrate: 1400 },
      { size: '640x360', height: 360, bitrate: 800 },
    ],
  }),
  'HLS stream A (720p/480p/360p)',
)

// HLS B — different ladder 1080p/720p/240p (480p missing -> Auto fallback).
run(
  hlsArgs({
    variantSubdir: 'stream-b',
    masterName: 'master.m3u8',
    label: 'HLS-B',
    ladder: [
      { size: '1920x1080', height: 1080, bitrate: 4000 },
      { size: '1280x720', height: 720, bitrate: 2500 },
      { size: '426x240', height: 240, bitrate: 500 },
    ],
  }),
  'HLS stream B (1080p/720p/240p)',
)

// MP4 — single 720p progressive file, no quality menu.
run(
  [
    '-y',
    '-f',
    'lavfi',
    '-i',
    "testsrc=size=1280x720:rate=30:duration=12,drawtext=text='MP4 720p':fontsize=48:fontcolor=cyan:x=40:y=40",
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    resolve(outDir, 'movie.mp4'),
  ],
  'MP4 progressive file',
)

// ─── Subtitle fixtures ───
// English/Russian exist on all three sources (track retention across switches).
writeVtt('subs-en.vtt', [
  { start: '00:00:00.500', end: '00:00:04.000', text: 'English subtitle — shared by every source.' },
  { start: '00:00:04.500', end: '00:00:08.500', text: 'This track survives HLS → HLS → MP4 switches.' },
  { start: '00:00:09.000', end: '00:00:11.500', text: 'No cue from the previous stream should linger.' },
])

writeVtt('subs-ru.vtt', [
  { start: '00:00:00.500', end: '00:00:04.000', text: 'Русские субтитры — общие для всех источников.' },
  { start: '00:00:04.500', end: '00:00:08.500', text: 'Дорожка сохраняется при смене HLS и MP4.' },
])

// French exists only on stream B — selecting it then switching to the MP4
// (which lacks French) demonstrates the default/off fallback path.
writeVtt('subs-fr.vtt', [
  { start: '00:00:00.500', end: '00:00:05.000', text: 'Sous-titres français — uniquement sur le flux B.' },
  { start: '00:00:05.500', end: '00:00:10.000', text: 'Absents du MP4 : repli sur la piste par défaut.' },
])

writeFileSync(
  resolve(outDir, 'README.md'),
  [
    '# Local media fixtures',
    '',
    'Generated by `../scripts/generate-media.mjs` — do not edit by hand.',
    '',
    '- `stream-a/master.m3u8` — HLS ladder 720p / 480p / 360p',
    '- `stream-b/master.m3u8` — HLS ladder 1080p / 720p / 240p',
    '- `movie.mp4` — progressive MP4 (no quality menu)',
    '- `subs-en.vtt` / `subs-ru.vtt` — present on every source',
    '- `subs-fr.vtt` — only on stream B (fallback demo)',
    '',
  ].join('\n'),
  'utf8',
)

console.log('\n✓ Media fixtures generated.')

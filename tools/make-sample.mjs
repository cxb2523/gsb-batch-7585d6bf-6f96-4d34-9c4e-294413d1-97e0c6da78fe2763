// Generates the offline dual-edition sample fixtures under streams/sample/ and wires them into
// streams/catalog.json. No media encoder is required: the playlists are text manifests consumed by the
// mock hls.js engine (js/sample.js); the VTT files are real WebVTT so the player's subtitle pipeline runs
// end to end.
//
//   node tools/make-sample.mjs
//
// Layout:
//   streams/sample/e01/sub|dub/master.m3u8 + en.vtt   (episode 1: both editions)
//   streams/sample/e02/sub/master.m3u8 + en.vtt        (episode 2: sub only — dub switch must fail over)
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = join(root, 'streams', 'sample');
const SAMPLE_ID = 999001;

const LADDER = [
  { name: '1080p', w: 1920, h: 1080, bw: 5_200_000 },
  { name: '720p', w: 1280, h: 720, bw: 2_800_000 },
  { name: '480p', w: 854, h: 480, bw: 1_400_000 },
];

function masterPlaylist(edition, ep) {
  const variants = LADDER.map(
    (l) =>
      `#EXT-X-STREAM-INF:BANDWIDTH=${l.bw},RESOLUTION=${l.w}x${l.h},NAME="${l.name}",AUDIO="aud",SUBTITLES="sub"\nmedia/${l.name}.m3u8`
  ).join('\n');
  const audioLabel = edition === 'dub' ? 'English' : 'Japanese';
  const audioLang = edition === 'dub' ? 'en' : 'ja';
  return [
    '#EXTM3U',
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="${audioLabel}",LANGUAGE="${audioLang}",DEFAULT=YES,AUTOSELECT=YES,URI="audio/main.m3u8"`,
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="subs/en.m3u8"',
    variants,
    '',
  ].join('\n');
}

// Media playlist referencing tiny synthetic segment paths (never fetched by the mock engine, but valid HLS).
function mediaPlaylist() {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MAP:URI="init.mp4"',
    ...Array.from({ length: 12 }, (_, i) => `#EXTINF:2.0,\nseg${i}.m4s`),
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
}

function audioPlaylist(edition) {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-TARGETDURATION:2',
    `#EXT-X-MEDIA:TYPE=AUDIO,LANGUAGE="${edition === 'dub' ? 'en' : 'ja'}"`,
    ...Array.from({ length: 12 }, (_, i) => `#EXTINF:2.0,\na${i}.m4s`),
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
}

function subPlaylist() {
  return ['#EXTM3U', '#EXT-X-TARGETDURATION:24', '#EXTINF:24.0,', 'en.vtt', '#EXT-X-ENDLIST', ''].join('\n');
}

function vtt(edition, ep) {
  const who = edition === 'dub' ? '[English dub]' : '[Japanese sub]';
  return [
    'WEBVTT',
    '',
    '00:00:01.000 --> 00:00:04.000',
    `${who} Episode ${ep} — first cue`,
    '',
    '00:00:05.000 --> 00:00:09.000',
    'Subtitle language must match the selected edition.',
    '',
    '00:00:10.000 --> 00:00:14.000',
    'Switching versions keeps playback position and resets this track.',
    '',
  ].join('\n');
}

async function write(rel, body) {
  const file = join(out, rel);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, body, 'utf8');
}

async function main() {
  const plan = {
    1: ['sub', 'dub'],
    2: ['sub'], // dub intentionally missing
  };
  for (const [ep, editions] of Object.entries(plan)) {
    for (const edition of editions) {
      const base = `e0${ep}/${edition}`;
      await write(`${base}/master.m3u8`, masterPlaylist(edition, ep));
      for (const l of LADDER) await write(`${base}/media/${l.name}.m3u8`, mediaPlaylist());
      await write(`${base}/audio/main.m3u8`, audioPlaylist(edition));
      await write(`${base}/subs/en.m3u8`, subPlaylist());
      await write(`${base}/en.vtt`, vtt(edition, ep));
    }
  }

  // Merge into the owned catalogue without disturbing any existing entries.
  const catalogPath = join(root, 'streams', 'catalog.json');
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  catalog.titles ||= {};
  catalog.titles[String(SAMPLE_ID)] = {
    _sample: true,
    episodes: {
      1: {
        credits: 18,
        intro: [2, 6],
        editions: {
          sub: {
            src: 'streams/sample/e01/sub/master.m3u8',
            subtitles: [{ lang: 'en', label: 'English', src: 'streams/sample/e01/sub/en.vtt' }],
          },
          dub: {
            src: 'streams/sample/e01/dub/master.m3u8',
            subtitles: [{ lang: 'en', label: 'English', src: 'streams/sample/e01/dub/en.vtt' }],
          },
        },
      },
      2: {
        credits: 18,
        intro: [2, 6],
        editions: {
          sub: {
            src: 'streams/sample/e02/sub/master.m3u8',
            subtitles: [{ lang: 'en', label: 'English', src: 'streams/sample/e02/sub/en.vtt' }],
          },
        },
      },
    },
  };
  await writeFile(catalogPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  console.log(`Sample fixtures written to ${out} and catalog.json updated (title ${SAMPLE_ID}).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

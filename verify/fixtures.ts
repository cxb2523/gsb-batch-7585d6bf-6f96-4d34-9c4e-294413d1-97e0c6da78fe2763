/**
 * Locally crafted WebVTT chapter fixtures and URL constants used by the
 * chapter race / cache verification. No network or real video files involved:
 * every VTT is hand-written here and served through a controllable fetch.
 */

export const LOCAL_HOST = 'https://chapters.verify.local';

export const URLS = {
  // Source A (the "race" source with en/fr/de translations)
  raceVideo: `${LOCAL_HOST}/race/demo.mp4`,
  raceBase: `${LOCAL_HOST}/race/demo.mp4/ik-genchapter.vtt`,
  raceEn: `${LOCAL_HOST}/race/demo.mp4/ik-genchapter.vtt?tr=lang-en`,
  raceFr: `${LOCAL_HOST}/race/demo.mp4/ik-genchapter.vtt?tr=lang-fr`,
  raceDe: `${LOCAL_HOST}/race/demo.mp4/ik-genchapter.vtt?tr=lang-de`,

  // Source A vs Source B for the source-switch pollution scenario
  sourceAVideo: `${LOCAL_HOST}/source-a/video.mp4`,
  sourceABase: `${LOCAL_HOST}/source-a/video.mp4/ik-genchapter.vtt`,
  sourceAFr: `${LOCAL_HOST}/source-a/video.mp4/ik-genchapter.vtt?tr=lang-fr`,

  sourceBVideo: `${LOCAL_HOST}/source-b/video.mp4`,
  sourceBBase: `${LOCAL_HOST}/source-b/video.mp4/ik-genchapter.vtt`,
  sourceBFr: `${LOCAL_HOST}/source-b/video.mp4/ik-genchapter.vtt?tr=lang-fr`,

  // Manual VTT URL entry
  manualUrlVtt: `${LOCAL_HOST}/manual/custom-chapters.vtt`,

  // Auto source without translations (baseline entry)
  simpleAutoBase: `${LOCAL_HOST}/simple/demo.mp4/ik-genchapter.vtt`,
} as const;

export type CueSpec = [startSeconds: number, endSeconds: number, label: string];

/** Format seconds as WebVTT timestamp `HH:MM:SS.mmm`. */
export function vttTimestamp(seconds: number): string {
  const totalMs = Math.round(seconds * 1000);
  const hh = Math.floor(totalMs / 3_600_000);
  const mm = Math.floor((totalMs % 3_600_000) / 60_000);
  const ss = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}.${pad(ms, 3)}`;
}

/** Build a valid chapter VTT document from cue specs. */
export function buildVtt(cues: CueSpec[]): string {
  const blocks = cues.map(
    ([start, end, label]) => `${vttTimestamp(start)} --> ${vttTimestamp(end)}\n${label}`
  );
  return `WEBVTT\n\n${blocks.join('\n\n')}\n`;
}

export const EN_VTT = buildVtt([
  [0, 10, 'EN Opening Chapter'],
  [10, 25, 'EN Main Topic'],
  [25, 40, 'EN Closing Chapter'],
]);

export const FR_VTT = buildVtt([
  [0, 10, 'FR Chapitre Ouverture'],
  [10, 25, 'FR Sujet Principal'],
  [25, 40, 'FR Chapitre Conclusion'],
]);

export const DE_VTT = buildVtt([
  [0, 10, 'DE Kapitel Anfang'],
  [10, 25, 'DE Hauptthema'],
  [25, 40, 'DE Kapitel Ende'],
]);

export const SOURCE_A_BASE_VTT = buildVtt([
  [0, 20, 'A-BASE Opening'],
  [20, 45, 'A-BASE Body'],
]);

export const SOURCE_A_FR_VTT = buildVtt([
  [0, 12, 'A-FR Ouverture ancienne source'],
  [12, 30, 'A-FR Contenu ancienne source'],
]);

export const SOURCE_B_BASE_VTT = buildVtt([
  [0, 20, 'B-BASE Opening nouvelle source'],
  [20, 45, 'B-BASE Body nouvelle source'],
]);

export const SOURCE_B_FR_VTT = buildVtt([
  [0, 12, 'B-FR Ouverture nouvelle source'],
  [12, 30, 'B-FR Contenu nouvelle source'],
]);

export const MANUAL_URL_VTT = buildVtt([
  [0, 30, 'URL Entry Chapter One'],
  [30, 90, 'URL Entry Chapter Two'],
]);

export const SIMPLE_AUTO_VTT = buildVtt([
  [0, 15, 'Simple Auto Chapter 1'],
  [15, 30, 'Simple Auto Chapter 2'],
]);

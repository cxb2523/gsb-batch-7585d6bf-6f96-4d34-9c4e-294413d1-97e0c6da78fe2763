/**
 * Framework-agnostic WebVTT chapter parsing and chapter marker types.
 *
 * This module has NO dependency on video.js or the DOM so the chapter
 * concurrency/cache core and its verification can run in plain Node.
 */

export interface ChapterMarker {
  startTime: number;
  endTime: number;
  label: string;
}

/**
 * Parses a WebVTT string into an array of chapter objects,
 * each of which contains startTime, endTime, and label.
 *
 * @param vttData - Raw VTT file string content
 * @returns An array of chapter markers
 */
export function parseChaptersFromVTT(vttData: string): ChapterMarker[] {
  const chapters: ChapterMarker[] = [];

  // 1) Normalize newlines and split into cue blocks
  const rawBlocks = vttData.replace(/\r\n|\r|\n/g, '\n').split(/\n{2,}/);

  for (const block of rawBlocks) {
    const lines = block.trim().split('\n');
    // A valid cue block has a line containing "-->"
    const timeLine = lines.find((l) => /-->/.test(l));
    if (!timeLine) continue;

    // 2) Extract start and end timestamps (like "00:00:05.000 --> 00:00:12.000")
    const [startRaw, endRaw] = timeLine.split('-->').map((s) => s.trim());
    const startTime = timestampToSeconds(startRaw);
    const endTime = timestampToSeconds(endRaw);

    // 3) The next line(s) after the timeLine are the chapter label
    //    (If you had multiple lines of text, you could join them.)
    const labelLine = lines[1] || '';
    const label = labelLine.trim();

    // Only add if label is non-empty and times are valid
    if (
      label &&
      !isNaN(startTime) &&
      !isNaN(endTime) &&
      endTime > startTime
    ) {
      chapters.push({ startTime, endTime, label });
    }
  }

  return chapters;
}

/** Convert "HH:MM:SS.mmm" → seconds */
export function timestampToSeconds(timestamp: string): number {
  // e.g. "00:00:05.000"
  const [hh, mm, ssMs] = timestamp.split(':');
  if (!hh || !mm || !ssMs) return NaN;

  const [ss, ms] = ssMs.split('.');
  const hours = parseInt(hh, 10);
  const minutes = parseInt(mm, 10);
  const seconds = parseInt(ss, 10);
  const millis = parseInt(ms || '0', 10);
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

import * as Media from "@react-av/core";
import {
    Editor,
    TimelineContainer,
    TimelineControlBar,
    TimelineEditor,
    TimelineHeader,
    TimelineSubtitleCueEditor,
    TimelineSubtitlesTrack,
} from "@react-av/editor";
import VTT, { TextTrack, VTTCue } from "@react-av/vtt-core";
import { useEffect, useRef, StrictMode } from "react";
import { render } from "vitest-browser-react";
import clip from "./fixtures/clip.webm";

export interface EditorTestHandle {
    video: HTMLVideoElement;
    /** direct references to the cues rendered in the editor's track */
    cues: { current: VTTCue[] };
    /** number of onTrackCuesChanged notifications (one per committed change) */
    changeCount: { current: number };
}

const TRACK_ID = "e2e-editor-track";

/**
 * Adds two non-overlapping cues to the editor's own (id-matched) track so the
 * tests can exercise overlap/avoidance against a second cue.
 */
function TrackSeeder({ cues }: { cues: { current: VTTCue[] } }) {
    const media = Media.useMediaElement();
    useEffect(() => {
        if (!media) return;
        let track = VTT.getTrackById(media, TRACK_ID);
        if (!track) {
            // the editor only auto-creates a track for its internal draft id;
            // an explicitly-id'd track has to be registered explicitly
            track = new TextTrack("subtitles", "showing", "English", "en", TRACK_ID);
            VTT.addTrack(media, track);
        }
        if (track.cues?.length) return;
        const first = new VTTCue(0.2, 1.0, "First subtitle");
        const second = new VTTCue(1.5, 2.3, "Second subtitle");
        track.addCue(first);
        track.addCue(second);
        first.track = track;
        second.track = track;
        cues.current = [first, second];
        VTT.getContext(media)?.tracksChanged.dispatchEvent(
            new CustomEvent("cuechange", { detail: track })
        );
    }, [media, cues]);
    return null;
}

export async function renderEditor(): Promise<EditorTestHandle> {
    const cues: { current: VTTCue[] } = { current: [] };
    const changeCount = { current: 0 };

    const screen = await render(
        <StrictMode>
            <Media.Root>
                <Editor mediaComponent={<Media.Video src={clip} playsInline />}>
                    <TimelineEditor>
                        <TimelineControlBar />
                        <TimelineContainer>
                            <TimelineHeader />
                            <TimelineSubtitlesTrack
                                id={TRACK_ID}
                                onTrackCuesChanged={() => {
                                    changeCount.current++;
                                }}
                            >
                                <TimelineSubtitleCueEditor />
                            </TimelineSubtitlesTrack>
                        </TimelineContainer>
                    </TimelineEditor>
                </Editor>
                <TrackSeeder cues={cues} />
            </Media.Root>
        </StrictMode>
    );

    const video = screen.container.querySelector("video")!;
    return { video, cues, changeCount };
}

/**
 * Wait until the media duration and the seeded cues are available.
 */
export async function waitForEditorReady(handle: EditorTestHandle) {
    const { expect } = await import("vitest");
    await expect
        .poll(() => handle.video.duration, { timeout: 10000 })
        .toBeGreaterThan(0);
    await expect
        .poll(() => handle.cues.current.length, { timeout: 10000 })
        .toBe(2);
}

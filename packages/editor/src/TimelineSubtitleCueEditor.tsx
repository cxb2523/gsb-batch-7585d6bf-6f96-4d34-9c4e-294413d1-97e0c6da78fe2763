import { useTimelineSubtitleCueEditor } from "./TimelineSubtitlesTrack";
import React, { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { toTimestampString } from "@react-av/vtt-core";
import { useTimelineDragSession } from "./TimelineDragSession";

export interface TimelineSubtitleCueEditorStylingProps {
    timelineSubtitleCueEditorPanelTitleText?: string,
    timelineSubtitleCueEditorPanelTitleContainer?: string | CSSProperties,
    timelineSubtitleCueEditorContainer?: string | CSSProperties,
    timelineSubtitleCueEditorCueContentLabel?: string | CSSProperties,
    timelineSubtitleCueEditorCueContentField?: string | CSSProperties,
    timelineSubtitleCueEditorTimeFieldsContainer?: string | CSSProperties,
    timelineSubtitleCueEditorTimeField?: string | CSSProperties,
    timelineSubtitleCueEditorCueContentLabelText?: string,
    timelineSubtitleCueEditorActionsContainer?: string | CSSProperties,
    timelineSubtitleCueEditorBaseButton?: string | CSSProperties,
    timelineSubtitleCueEditorFocusTimelineButton?: string | CSSProperties,
    timelineSubtitleCueEditorFocusTimelineButtonText?: string,
    timelineSubtitleCueEditorFocusTimelineIcon?: React.ReactElement,
    timelineSubtitleCueEditorDeleteButton?: string | CSSProperties,
    timelineSubtitleCueEditorDeleteButtonText?: string,
    timelineSubtitleCueEditorDeleteIcon?: React.ReactElement,
    timelineSubtitleCueEditorDoneButton?: string | CSSProperties,
    timelineSubtitleCueEditorDoneButtonText?: string,
    timelineSubtitleCueEditorDoneIcon?: React.ReactElement
}

export interface TimelineSubtitleCueEditorProps {
    styling?: TimelineSubtitleCueEditorStylingProps
}

function parseTimestampString(timestamp: string): number {
    const [hms, ms] = timestamp.split(".");
    if (!hms) {
        if (ms) {
            const msInt = parseInt(ms);
            if (Number.isNaN(msInt)) return 0;
            return msInt / 1000;
        }
        return 0;
    }
    let timeUnits = hms.split(":");
    if (timeUnits.length > 3) timeUnits = timeUnits.slice(timeUnits.length - 3);
    if (timeUnits.length < 3)
        timeUnits = new Array<string>(3 - timeUnits.length).fill("0").concat(timeUnits);
    const [hours, minutes, seconds] = timeUnits.map(unit => parseInt(unit));
    const msInt = ms ? parseInt(ms) : 0;
    if (Number.isNaN(hours) || Number.isNaN(minutes) || Number.isNaN(seconds) || Number.isNaN(msInt))
        return 0;
    return hours * 3600 + minutes * 60 + seconds + msInt / 1000;
}

function CueTimeField({
    label,
    ariaLabel,
    value,
    readOnly,
    onChange,
    styling,
}: {
    label: string,
    ariaLabel: string,
    value: number,
    readOnly: boolean,
    onChange?: (value: number) => void,
    styling?: TimelineSubtitleCueEditorStylingProps,
}) {
    const [internal, setInternal] = useState<string | false>(false);
    return <label style={{ display: "flex", flexDirection: "column", gap: "0.25rem", flex: 1 }}>
        <span style={{ fontSize: "0.75em" }}>{label}</span>
        <input
            type="text"
            aria-label={ariaLabel}
            readOnly={readOnly}
            value={internal !== false ? internal : toTimestampString(value)}
            onChange={e => {
                const cleaned = e.target.value.replace(/[^0-9:.]/g, "");
                setInternal(cleaned);
                onChange?.(parseTimestampString(cleaned));
            }}
            onBlur={() => setInternal(false)}
            style={typeof styling?.timelineSubtitleCueEditorTimeField === "string" ? {} : styling?.timelineSubtitleCueEditorTimeField}
            className={typeof styling?.timelineSubtitleCueEditorTimeField === "string" ? styling.timelineSubtitleCueEditorTimeField : undefined}
        />
    </label>;
}

export function TimelineSubtitleCueEditor({
    styling
}: TimelineSubtitleCueEditorProps) {
    const cueEditor = useTimelineSubtitleCueEditor();
    const labelId = useId();

    const entry = cueEditor.entry;

    // while this cue is being dragged, preview times come from the shared drag
    // session so the panel tracks the pointer in real time.
    // The hook is called unconditionally to satisfy the rules of hooks; when
    // no cue is selected it simply returns undefined.
    const dragPreview = useTimelineDragSession(entry);
    const isDragging = !!dragPreview;
    const displayStart = dragPreview ? dragPreview.start : (entry?.startTime ?? 0);
    const displayEnd = dragPreview ? dragPreview.end : (entry?.endTime ?? 0);

    // Local text draft: once the user starts editing the textarea, external
    // updates (e.g. cue refreshes triggered by a drag) must not overwrite the
    // in-progress text. It flushes back to the cue when the field loses focus
    // or a different cue is selected.
    const [textDraft, setTextDraft] = useState<string | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        if (!entry) {
            setTextDraft(null);
            return;
        }
        // adopt the cue's text only when not actively editing (or on cue switch)
        if (document.activeElement !== textareaRef.current) {
            setTextDraft(null);
        }
    }, [entry]);

    if (!entry) return null;

    function commitTextDraft() {
        if (textDraft === null || !entry) return;
        entry.text = textDraft;
        setTextDraft(null);
        cueEditor.sync();
    }

    return <>
        <div
            style={typeof styling?.timelineSubtitleCueEditorPanelTitleContainer === 'string' ? {} : styling?.timelineSubtitleCueEditorPanelTitleContainer}
            className={typeof styling?.timelineSubtitleCueEditorPanelTitleContainer === 'string' ? styling.timelineSubtitleCueEditorPanelTitleContainer : undefined}
        >
            {styling?.timelineSubtitleCueEditorPanelTitleText ?? 'Properties'}
        </div>
        <div
            ref={cueEditor.focusRef}
            style={typeof styling?.timelineSubtitleCueEditorContainer === 'string' ? {} : styling?.timelineSubtitleCueEditorContainer}
            className={typeof styling?.timelineSubtitleCueEditorContainer === 'string' ? styling.timelineSubtitleCueEditorContainer : undefined}
        >
            <div
                style={{
                    display: "flex",
                    gap: "0.5rem",
                    ...(typeof styling?.timelineSubtitleCueEditorTimeFieldsContainer === "string" ? {} : styling?.timelineSubtitleCueEditorTimeFieldsContainer)
                }}
                className={typeof styling?.timelineSubtitleCueEditorTimeFieldsContainer === "string" ? styling.timelineSubtitleCueEditorTimeFieldsContainer : undefined}
                data-dragging={isDragging ? "true" : "false"}
            >
                <CueTimeField
                    label="Start"
                    ariaLabel="Cue start time"
                    value={displayStart}
                    readOnly={isDragging}
                    styling={styling}
                    onChange={value => {
                        if (isDragging) return;
                        entry.startTime = value;
                        cueEditor.sync();
                    }}
                />
                <CueTimeField
                    label="End"
                    ariaLabel="Cue end time"
                    value={displayEnd}
                    readOnly={isDragging}
                    styling={styling}
                    onChange={value => {
                        if (isDragging) return;
                        entry.endTime = value;
                        cueEditor.sync();
                    }}
                />
            </div>
            <label
                htmlFor={"cue_text" + labelId}
                style={typeof styling?.timelineSubtitleCueEditorCueContentLabel === 'string' ? {} : styling?.timelineSubtitleCueEditorCueContentLabel}
                className={typeof styling?.timelineSubtitleCueEditorCueContentLabel === 'string' ? styling.timelineSubtitleCueEditorCueContentLabel : undefined}
            >
                {styling?.timelineSubtitleCueEditorCueContentLabelText ?? 'Cue Content'}
            </label>
            <div>
                <textarea
                    ref={textareaRef}
                    aria-multiline="true"
                    id={"cue_text" + labelId}
                    value={textDraft ?? entry.text}
                    onChange={e => {
                        setTextDraft(e.target.value);
                    }}
                    onBlur={commitTextDraft}
                    style={typeof styling?.timelineSubtitleCueEditorCueContentField === 'string' ? {} : styling?.timelineSubtitleCueEditorCueContentField}
                    className={typeof styling?.timelineSubtitleCueEditorCueContentField === 'string' ? styling.timelineSubtitleCueEditorCueContentField : undefined}
                />
            </div>
            <div
                style={typeof styling?.timelineSubtitleCueEditorActionsContainer === 'string' ? {} : styling?.timelineSubtitleCueEditorActionsContainer}
                className={typeof styling?.timelineSubtitleCueEditorActionsContainer === 'string' ? styling.timelineSubtitleCueEditorActionsContainer : undefined}
            >
                <button
                    type="button"
                    className={
                        [
                            typeof styling?.timelineSubtitleCueEditorBaseButton === 'string' ? styling.timelineSubtitleCueEditorBaseButton : undefined,
                            typeof styling?.timelineSubtitleCueEditorFocusTimelineButton === 'string' ? styling.timelineSubtitleCueEditorFocusTimelineButton : undefined
                        ].join(' ')
                    }
                    style={{
                        ...(
                            typeof styling?.timelineSubtitleCueEditorBaseButton === 'string' ? {} : styling?.timelineSubtitleCueEditorBaseButton
                        ),
                        ...(
                            typeof styling?.timelineSubtitleCueEditorFocusTimelineButton === 'string' ? {} : styling?.timelineSubtitleCueEditorFocusTimelineButton
                        )
                    }}
                    onClick={() => {
                        cueEditor.focusTimeline();
                    }}
                >
                    {styling?.timelineSubtitleCueEditorFocusTimelineIcon}
                    {styling?.timelineSubtitleCueEditorFocusTimelineButtonText ?? 'Back to Timeline'}
                </button>
                <button
                    type="button"
                    className={
                        [
                            typeof styling?.timelineSubtitleCueEditorBaseButton === 'string' ? styling.timelineSubtitleCueEditorBaseButton : undefined,
                            typeof styling?.timelineSubtitleCueEditorDeleteButton === 'string' ? styling.timelineSubtitleCueEditorDeleteButton : undefined
                        ].join(' ')
                    }
                    style={{
                        ...(
                            typeof styling?.timelineSubtitleCueEditorBaseButton === 'string' ? {} : styling?.timelineSubtitleCueEditorBaseButton
                        ),
                        ...(
                            typeof styling?.timelineSubtitleCueEditorDeleteButton === 'string' ? {} : styling?.timelineSubtitleCueEditorDeleteButton
                        )
                    }}
                    onClick={() => {
                        cueEditor.delete();
                    }}
                >
                    {styling?.timelineSubtitleCueEditorDeleteIcon}
                    {styling?.timelineSubtitleCueEditorDeleteButtonText ?? 'Delete'}
                </button>
                <button
                    type="button"
                    className={
                        [
                            typeof styling?.timelineSubtitleCueEditorBaseButton === 'string' ? styling.timelineSubtitleCueEditorBaseButton : undefined,
                            typeof styling?.timelineSubtitleCueEditorDoneButton === 'string' ? styling.timelineSubtitleCueEditorDoneButton : undefined
                        ].join(' ')
                    }
                    style={{
                        ...(
                            typeof styling?.timelineSubtitleCueEditorBaseButton === 'string' ? {} : styling?.timelineSubtitleCueEditorBaseButton
                        ),
                        ...(
                            typeof styling?.timelineSubtitleCueEditorDoneButton === 'string' ? {} : styling?.timelineSubtitleCueEditorDoneButton
                        )
                    }}
                    onClick={() => {
                        commitTextDraft();
                        cueEditor.deselect();
                    }}
                >
                    {styling?.timelineSubtitleCueEditorDoneIcon}
                    {styling?.timelineSubtitleCueEditorDoneButtonText ?? 'Done'}
                </button>
            </div>
        </div>
    </>
}

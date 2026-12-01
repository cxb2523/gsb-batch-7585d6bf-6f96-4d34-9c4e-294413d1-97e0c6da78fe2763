import React, { createContext, useContext, useMemo, useRef, useState } from "react";
import type { VTTCue } from "@react-av/vtt-core";

/**
 * A drag session captures the state of a single cue interaction (move or
 * resize) from pointer down to pointer up/cancel.
 *
 * The cue's original timing is frozen when the session starts so that:
 *  - every intermediate view (track strips, header, properties panel) reads
 *    the same live preview values through {@link useTimelineDragSession}
 *  - cancelling (Esc or releasing the pointer outside of the container) can
 *    roll the cue back to its exact original timing
 *  - committing happens exactly once, when the interaction ends normally
 */
export interface TimelineDragSession {
    cue: VTTCue;
    kind: "move" | "resize";
    originalStart: number;
    originalEnd: number;
    /** live preview times, updated on every pointer move */
    previewStart: number;
    previewEnd: number;
}

export interface TimelineDragSessionContextValue {
    /** the active session, or null when no interaction is in progress */
    session: TimelineDragSession | null;
    /** begin a session and freeze the cue's original timing */
    begin: (cue: VTTCue, kind: "move" | "resize") => TimelineDragSession;
    /** push a new live preview for the active session */
    update: (start: number, end: number) => void;
    /**
     * Commit the preview onto the cue exactly once and end the session.
     * Returns the cue that was committed, or null if there was no session.
     */
    commit: () => VTTCue | null;
    /**
     * Restore the cue's original timing and end the session without
     * committing. No data-mutating callback is fired, so no history record is
     * produced. Returns the rolled-back cue, or null if there was no session.
     */
    cancel: () => VTTCue | null;
    /** end any active session without touching the cue */
    end: () => void;
    isActive: (cue: VTTCue) => boolean;
    /**
     * Register a handler invoked whenever a session is cancelled, including
     * cancellations triggered from outside the owning track (e.g. a selection
     * switch). Returns an unregister function.
     */
    onCancel: (handler: () => void) => () => void;
}

const TimelineDragSessionContext = createContext<TimelineDragSessionContextValue | null>(null);

export function useTimelineDragSessionContext() {
    const context = useContext(TimelineDragSessionContext);
    if (!context)
        throw new Error("useTimelineDragSessionContext must be used within a TimelineDragSessionProvider");
    return context;
}

/**
 * Returns the live preview timing of the given cue while it is being dragged,
 * otherwise undefined. Views must use these values rather than reading the
 * cue directly so every view renders the same in-flight data.
 */
export function useTimelineDragSession(cue: VTTCue | undefined): { start: number; end: number } | undefined {
    const { session } = useTimelineDragSessionContext();
    return useMemo(() => {
        if (!cue || !session || session.cue !== cue) return undefined;
        return { start: session.previewStart, end: session.previewEnd };
    }, [session, cue]);
}

export function TimelineDragSessionProvider({ children }: { children?: React.ReactNode }) {
    // The ref is the authoritative store for event handlers (always current,
    // no stale closures); state mirrors it to trigger renders.
    const sessionRef = useRef<TimelineDragSession | null>(null);
    const [session, setSession] = useState<TimelineDragSession | null>(null);
    const cancelHandlersRef = useRef(new Set<() => void>());

    const value = useMemo<TimelineDragSessionContextValue>(() => ({
        session,
        begin(cue, kind) {
            const next: TimelineDragSession = {
                cue,
                kind,
                originalStart: cue.startTime,
                originalEnd: cue.endTime,
                previewStart: cue.startTime,
                previewEnd: cue.endTime,
            };
            sessionRef.current = next;
            setSession(next);
            return next;
        },
        update(start, end) {
            const current = sessionRef.current;
            if (!current) return;
            const next = { ...current, previewStart: start, previewEnd: end };
            sessionRef.current = next;
            setSession(next);
        },
        commit() {
            const current = sessionRef.current;
            if (!current) return null;
            current.cue.startTime = current.previewStart;
            current.cue.endTime = current.previewEnd;
            sessionRef.current = null;
            setSession(null);
            return current.cue;
        },
        cancel() {
            const current = sessionRef.current;
            if (!current) return null;
            current.cue.startTime = current.originalStart;
            current.cue.endTime = current.originalEnd;
            sessionRef.current = null;
            setSession(null);
            cancelHandlersRef.current.forEach(handler => handler());
            return current.cue;
        },
        end() {
            if (!sessionRef.current) return;
            sessionRef.current = null;
            setSession(null);
        },
        isActive(cue) {
            return sessionRef.current?.cue === cue;
        },
        onCancel(handler) {
            cancelHandlersRef.current.add(handler);
            return () => {
                cancelHandlersRef.current.delete(handler);
            };
        },
    }), [session]);

    return <TimelineDragSessionContext.Provider value={value}>
        {children}
    </TimelineDragSessionContext.Provider>;
}

---
"@react-av/editor": patch
---

Make subtitle-cue drags use a single frozen drag session so every view (track strips, timeline, properties panel) reads the same in-flight timing. The dragged cue is no longer mutated until release; Esc or releasing outside the container now fully rolls back to the original timing without an extra history record, and switching selection mid-drag cancels the uncommitted drag first. Properties-panel text being edited is preserved during a drag while the time fields follow the live preview.

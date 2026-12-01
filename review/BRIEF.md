# BRIEF — film-fix (review tool for every code-animations film)

_Locked: pending Beri's approval, 2026-09-29_

**Audience:** Beri, watching a finished render of ANY film built with the code-animations skill.
**The job:** turn "something is wrong at 0:42" into a fix request that ANY AI (Claude, Codex, ChatGPT, Gemini) can act on without this conversation.

**How:** one self-contained `film-fix.html` (no server, no build, no install). Open it, pick the film's `index.html`. It plays and scrubs the real film frame-accurately through the skill contract (`window.__anim.seek(t)`, `shots`). Click the frame and write a note. Export a **fix pack** into the film's folder: `FIXES.md` (instructions + one numbered defect per note with timecode, shot id, x/y), `fixes.json`, and `frames/fix-NN.png` with the click marked. Give that pack plus `index.html` to any AI and it knows what to change and which range to re-render.

**Voice sample (UI):** "0:42.3 · shot 4 — click where it's wrong, then say what should happen instead."

**Anti-goals:**
1. Not tied to Claude, Fix Engine or any server; the pack must be readable by a stranger AI.
2. Not a timeline editor (no clip splicing, no audio editing). Direct edits are limited to minor visual tweaks — move / scale an element (phase 2, added by Beri 2026-09-29); everything else stays a defect note.
3. Does not require changing existing films; any film that follows the contract works as-is.

**Done =** opens a real film (ironmind-ch1) from file://, 3 notes → pack written, and a fresh AI with only the pack fixes one defect correctly.

**Phase 2 — minor direct edits (Beri, 2026-09-29):**
- Any film (no hooks): "Nudge" — box a region, drag/scale a ghost copy; becomes an exact numeric fix (dx, dy, scale, shot) with before/after PNG for the AI to apply.
- Films with hooks: skill gains `E(id, box, draw)` + a `/*TUNE*/{}/*END*/` block in index.html. The tool hit-tests registered elements, drag = move, handles = scale, live preview, and writes the TUNE block back into index.html via the folder handle, so a render picks it up with no AI in the loop.
- Added: scroll drives the film (sticky stage) and the soundtrack scrubs with scroll (forward, reverse, rate follows speed).

**References:** Frame.io (frame-accurate comments + on-frame markers), the skill's own `shoot.mjs` contact sheets.

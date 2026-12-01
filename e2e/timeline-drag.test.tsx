import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { renderEditor, waitForEditorReady } from "./editor";

function tick() {
    // 10ms rather than 0: gives React time to flush each synthetic pointer
    // event's state update before the next event is dispatched
    return new Promise<void>(resolve => setTimeout(resolve, 10));
}

/**
 * The default timeline interval is 5s which makes the short test cues only a
 * few pixels wide. Zoom in four times (5s -> 1s) so pointer movements map to
 * comfortably measurable distances: at 1s per 8rem(128px), 64px == 0.5s.
 */
async function zoomToFineInterval() {
    const zoomIn = page.getByRole("button", { name: "Zoom in" });
    for (let i = 0; i < 4; i++) {
        await zoomIn.click();
        await tick();
    }
    // settle at the 1-second interval floor
    await expect
        .poll(async () => page.getByText(/^\d+(?:\.\d+)? sec$/).first().element().textContent)
        .toBe("1 sec");
}

function cueLocator(index: number) {
    return page.getByTestId(`timeline-cue-${index}`);
}

async function selectCue(index: number) {
    const strip = cueLocator(index);
    await strip.element().focus();
    await expect
        .poll(async () => strip.element().getAttribute("data-timeline-selected"))
        .toBe("true");
    return strip;
}

function fireMouse(
    target: HTMLElement,
    type: "mousedown" | "mousemove" | "mouseup" | "mouseenter" | "mouseleave",
    clientX: number,
    clientY: number,
) {
    target.dispatchEvent(
        new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: type === "mouseup" ? 0 : 1,
            clientX,
            clientY,
            view: window,
        }),
    );
}

/**
 * Simulate the pointer leaving the container. React implements onMouseLeave
 * via the bubbling `mouseout` event, so dispatch that with a relatedTarget
 * outside the container rather than a non-bubbling `mouseleave`.
 */
function firePointerLeave(target: HTMLElement, clientX: number, clientY: number) {
    target.dispatchEvent(
        new MouseEvent("mouseout", {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: 1,
            clientX,
            clientY,
            relatedTarget: document.body,
            view: window,
        }),
    );
}

/**
 * Press the primary button on the cue center and move the pointer by deltaX.
 * The move events target the track container, matching real browser bubbling.
 * Each event is followed by a macrotask yield so React's state updates from
 * the previous event are flushed before the next one is dispatched.
 */
async function dragCueBy(index: number, deltaX: number) {
    const strip = cueLocator(index).element() as HTMLElement;
    const container = page.getByTestId("timeline-track-container").element() as HTMLElement;
    const box = strip.getBoundingClientRect();
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;

    fireMouse(strip, "mousedown", startX, startY);
    await tick();
    // several intermediate moves like a real pointer drag
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
        fireMouse(container, "mousemove", startX + deltaX * fraction, startY);
        await tick();
    }
    return { startX, startY, strip, container };
}

async function releaseAt(container: HTMLElement, x: number, y: number) {
    fireMouse(container, "mouseup", x, y);
    await tick();
}

/**
 * Replicates TimelineTrack's pointer-x -> time conversion:
 *   t = currentTime + ((x - rect.left) - rect.width / 2) / (8 * 16) * interval
 * so the expected committed delta for a horizontal pixel move is
 *   deltaX / 128 * interval.
 */
function expectedTimeDelta(deltaX: number, interval: number) {
    return deltaX / (8 * 16) * interval;
}

async function currentInterval() {
    // the control bar renders "<n> sec"; zooming in 4x from the default 5s
    // reaches the 1s floor (5 -> 4 -> 3 -> 2 -> 1)
    const label = page.getByText(/^\d+(?:\.\d+)? sec$/).first().element().textContent ?? "";
    const match = label.match(/(\d+(?:\.\d+)?)\s*sec/);
    if (!match) throw new Error(`could not parse interval from label: ${JSON.stringify(label)}`);
    return parseFloat(match[1]!);
}

test("dragging a subtitle cue commits one change with the pixel-derived times", async () => {
    const editor = await renderEditor();
    await waitForEditorReady(editor);
    await zoomToFineInterval();
    const interval = await currentInterval();

    const [first] = editor.cues.current;
    const originalStart = first.startTime;
    const originalEnd = first.endTime;

    await selectCue(0);
    const changesBefore = editor.changeCount.current;

    const { startX, startY, container } = await dragCueBy(0, 64);
    // while held, the panel time fields track the live preview...
    const startField = page.getByRole("textbox", { name: "Cue start time" });
    const previewStart = await expect
        .poll(async () => parseFloat((startField.element() as HTMLInputElement).value.split(":")[2]!), { timeout: 2000 })
        .toBeGreaterThan(originalStart);
    void previewStart;
    const liveStart = parseFloat((startField.element() as HTMLInputElement).value.split(":")[2]!);
    // ...but the cue object itself is not mutated until release
    expect(first.startTime).toBe(originalStart);
    expect(first.endTime).toBe(originalEnd);

    await releaseAt(container, startX + 64, startY);

    // exactly one change notification/history record for the whole drag
    expect(editor.changeCount.current).toBe(changesBefore + 1);
    // the committed times match the preview shown during the drag and the
    // component's pixel -> time conversion
    const expectedDelta = expectedTimeDelta(64, interval);
    expect(first.startTime).toBeCloseTo(originalStart + expectedDelta, 2);
    expect(first.endTime).toBeCloseTo(originalEnd + expectedDelta, 2);
    expect(first.startTime).toBeCloseTo(liveStart, 2);

    // values remain stable after release (no stale residual values)
    await expect
        .poll(() => first.startTime, { timeout: 1000 })
        .toBeCloseTo(originalStart + expectedDelta, 2);

    // the strip re-renders at the committed position
    const box = cueLocator(0).element().getBoundingClientRect();
    expect(box.x).toBeGreaterThan(startX);
});

test("pressing Esc during a drag rolls the cue back without any change record", async () => {
    const editor = await renderEditor();
    await waitForEditorReady(editor);
    await zoomToFineInterval();

    const [first] = editor.cues.current;
    const originalStart = first.startTime;
    const originalEnd = first.endTime;

    await selectCue(0);
    const changesBefore = editor.changeCount.current;

    const { startX, startY, container } = await dragCueBy(0, 64);
    // preview is visibly in flight
    const startField = page.getByRole("textbox", { name: "Cue start time" });
    await expect
        .poll(async () => parseFloat((startField.element() as HTMLInputElement).value.split(":")[2]!), { timeout: 2000 })
        .toBeGreaterThan(0.3);

    await userEvent.keyboard("{Escape}");
    await releaseAt(container, startX + 64, startY);

    // full rollback to the frozen original timing
    expect(first.startTime).toBe(originalStart);
    expect(first.endTime).toBe(originalEnd);
    // cancellation must not produce a history record
    expect(editor.changeCount.current).toBe(changesBefore);

    // panel reflects the restored times
    await expect
        .poll(async () => (startField.element() as HTMLInputElement).value.startsWith("00:00:00.200"), { timeout: 2000 })
        .toBe(true);
});

test("releasing the pointer outside the container cancels and rolls back the drag", async () => {
    const editor = await renderEditor();
    await waitForEditorReady(editor);
    await zoomToFineInterval();

    const [first] = editor.cues.current;
    const originalStart = first.startTime;
    const originalEnd = first.endTime;

    await selectCue(0);
    const changesBefore = editor.changeCount.current;

    const { startX, startY, container } = await dragCueBy(0, 64);

    // pointer leaves the container (React onMouseLeave via mouseout), then
    // the button is released well outside it
    firePointerLeave(container, startX + 64, startY - 120);
    await tick();
    await releaseAt(container, startX + 64, startY - 120);

    expect(first.startTime).toBe(originalStart);
    expect(first.endTime).toBe(originalEnd);
    expect(editor.changeCount.current).toBe(changesBefore);
});

test("switching selection mid-drag cancels the uncommitted drag before selecting the other cue", async () => {
    const editor = await renderEditor();
    await waitForEditorReady(editor);
    await zoomToFineInterval();

    const [first, second] = editor.cues.current;
    const firstStart = first.startTime;
    const firstEnd = first.endTime;

    await selectCue(0);
    const changesBefore = editor.changeCount.current;

    const { startX, startY, container } = await dragCueBy(0, 64);
    // the first cue shows an in-flight preview
    const startField = page.getByRole("textbox", { name: "Cue start time" });
    await expect
        .poll(async () => parseFloat((startField.element() as HTMLInputElement).value.split(":")[2]!), { timeout: 2000 })
        .toBeGreaterThan(0.3);

    // focus the other cue: selection may only change after the drag is cancelled
    const otherStrip = cueLocator(1);
    (otherStrip.element() as HTMLElement).focus();
    await releaseAt(container, startX + 64, startY);

    // first cue was rolled back, no commit/history record was emitted
    expect(first.startTime).toBe(firstStart);
    expect(first.endTime).toBe(firstEnd);
    expect(editor.changeCount.current).toBe(changesBefore);

    // the second cue is now the selected one and drives the panel
    await expect
        .poll(async () => otherStrip.element().getAttribute("data-timeline-selected"))
        .toBe("true");
    const textarea = page.getByRole("textbox", { name: "Cue Content" });
    await expect.element(textarea).toHaveValue("Second subtitle");
    const secondStartField = page.getByRole("textbox", { name: "Cue start time" });
    await expect
        .poll(async () => (secondStartField.element() as HTMLInputElement).value.startsWith("00:00:01.500"), { timeout: 2000 })
        .toBe(true);
    // and the second cue's own timing was never touched
    expect(second.startTime).toBe(1.5);
    expect(second.endTime).toBe(2.3);
});

test("text being edited in the properties panel is not overwritten while a cue is dragged", async () => {
    const editor = await renderEditor();
    await waitForEditorReady(editor);
    await zoomToFineInterval();

    const [first] = editor.cues.current;

    await selectCue(0);
    const textareaLocator = page.getByRole("textbox", { name: "Cue Content" });
    const textarea = () => textareaLocator.element() as HTMLTextAreaElement;

    await userEvent.fill(textareaLocator, "Typed but not committed");
    textarea().blur();
    // blur flushes the draft to the cue
    expect(first.text).toBe("Typed but not committed");

    // edit again but keep the draft uncommitted for the drag
    await userEvent.fill(textareaLocator, "Kept during drag");
    expect(textarea().value).toBe("Kept during drag");

    // drag the selected cue while the textarea holds an uncommitted draft
    const { startX, startY, container } = await dragCueBy(0, 64);
    await releaseAt(container, startX + 64, startY);

    // the draft text survives the whole drag untouched
    expect(textarea().value).toBe("Kept during drag");
    expect(first.text).toBe("Typed but not committed");
    // it is only flushed to the cue on blur
    textarea().blur();
    expect(first.text).toBe("Kept during drag");
});

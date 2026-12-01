/**
 * test/tooltip-hover.test.ts
 *
 * Verifies the tooltip overlay behaves safely when:
 *   - the pointer leaves the plotting area (overlay is removed);
 *   - data is deleted while a tooltip is active (hover index goes out of
 *     bounds) so no non-existent data point is ever read;
 *   - the graph's line animation is running (no overlay is stacked and no
 *     redraw is driven by the tooltip).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import BasicGraph from "../src/basic.graph";
import TooltipManager from "../src/tooltip/manager";
import { createGraph, CreatedGraph } from "./graph-factory";
import { installDomMock, InstalledDom, MockCanvas } from "./dom-mock";

function getTooltipManager(graph: BasicGraph): TooltipManager {
    const manager = (graph as unknown as { tooltipManager?: TooltipManager })
        .tooltipManager;
    if (!manager) {
        throw new Error("TooltipManager was not initialised");
    }
    return manager;
}

/** Dispatch a mousemove at CSS pixel coordinates on the canvas. */
function moveMouse(canvas: MockCanvas, clientX: number, clientY: number): void {
    canvas.dispatch("mousemove", { clientX, clientY } as MouseEvent);
}

describe("tooltip hover safety", () => {
    let dom: InstalledDom;
    let created: CreatedGraph;
    let graph: BasicGraph;
    let canvas: MockCanvas;
    let tooltip: TooltipManager;

    beforeEach(() => {
        dom = installDomMock();
        created = createGraph(dom, {
            tooltip: { enabled: true, mode: "nearest" },
        });
        graph = created.graph;
        canvas = created.canvas;
        graph.draw();
        tooltip = getTooltipManager(graph);
    });

    it("activates inside the plotting area and tracks a real data index", () => {
        const insideX = graph.lengths.xBegin + graph.lengths.xLength / 2;
        const insideY = graph.lengths.yBegin + graph.lengths.yLength / 2;

        moveMouse(canvas, insideX, insideY);
        dom.raf.flushAll();

        expect(tooltip.isActive()).toBe(true);
        const state = tooltip.getState();
        const maxLen = graph.dataManager.maxLen();
        expect(state.dataX).toBeGreaterThanOrEqual(0);
        expect(state.dataX).toBeLessThanOrEqual(maxLen - 1);
        expect(state.lineValues.length).toBeGreaterThan(0);
    });

    it("hides the overlay when the pointer leaves the plotting area", () => {
        const insideX = graph.lengths.xBegin + 10;
        const insideY = graph.lengths.yBegin + 10;
        moveMouse(canvas, insideX, insideY);
        dom.raf.flushAll();
        expect(tooltip.isActive()).toBe(true);

        // Move well outside the plotting area.
        moveMouse(canvas, -50, -50);
        dom.raf.flushAll();

        expect(tooltip.isActive()).toBe(false);
        expect(tooltip.getState().active).toBe(false);
        expect(tooltip.getState().lineValues).toEqual([]);
    });

    it("hides the overlay on mouseleave even mid snap-animation", () => {
        // Hover at the far left first so the snap starts at a low index.
        moveMouse(
            canvas,
            graph.lengths.xBegin + 1,
            graph.lengths.yBegin + graph.lengths.yLength / 2
        );
        dom.raf.flushAll();
        expect(tooltip.isActive()).toBe(true);

        // Jump to the far right: the target moves a long way, so the smooth
        // snap animation stays in flight across multiple frames.
        moveMouse(
            canvas,
            graph.lengths.xEnd - 1,
            graph.lengths.yBegin + graph.lengths.yLength / 2
        );
        expect(dom.raf.pendingCount).toBeGreaterThan(0);

        canvas.dispatch("mouseleave", {} as MouseEvent);
        dom.raf.flushAll();

        expect(tooltip.isActive()).toBe(false);
        expect(dom.raf.pendingCount).toBe(0);
    });

    it("does not read out-of-range points when the hovered line is removed", () => {
        // Hover near the right edge so the data index is high.
        const insideX = graph.lengths.xEnd - 2;
        const insideY = graph.lengths.yBegin + graph.lengths.yLength / 2;
        moveMouse(canvas, insideX, insideY);
        dom.raf.flushAll();
        expect(tooltip.isActive()).toBe(true);

        const activeIndex = tooltip.getState().dataX;

        // Remove the line the tooltip is describing. The remaining data may be
        // shorter than the active hover index.
        graph.removeLineByLabel("alpha");
        dom.raf.flushAll();

        // The overlay must not retain a now-out-of-range index. It is either
        // deactivated or clamped to a valid in-range index; it can never point
        // past the end of the current data.
        const maxLen = graph.dataManager.maxLen();
        const state = tooltip.getState();
        if (state.active) {
            expect(state.dataX).toBeGreaterThanOrEqual(0);
            expect(state.dataX).toBeLessThanOrEqual(maxLen - 1);
            for (const value of state.lineValues) {
                expect(Number.isFinite(value.value)).toBe(true);
            }
        }
        expect(activeIndex).toBeGreaterThanOrEqual(0);
    });

    it("deactivates a stale tooltip when data shrinks below the hover index", () => {
        // Force an active tooltip at the last available index.
        moveMouse(
            canvas,
            graph.lengths.xEnd - 1,
            graph.lengths.yBegin + graph.lengths.yLength / 2
        );
        dom.raf.flushAll();
        expect(tooltip.isActive()).toBe(true);

        // Replace the data with a much shorter data set, leaving the stored
        // hover index out of bounds. This simulates a data deletion without
        // going through a full redraw that would reposition the pointer.
        const shortData = [
            {
                label: "alpha",
                colour: "#ff0000",
                interpolation: "linear" as const,
                data: [1, 2],
            },
        ];
        graph.dataManager.data = shortData.map((entry) => ({
            ...entry,
            style: "solid" as const,
            data: new Float64Array(entry.data),
        }));

        // draw() must purge the stale overlay rather than reading index 7 of a
        // 2-point data set.
        expect(() => graph.draw()).not.toThrow();
        expect(tooltip.isActive()).toBe(false);
    });

    it("never renders the tooltip while the line animation is in progress", () => {
        const animDom = installDomMock();
        const anim = createGraph(animDom, {
            tooltip: { enabled: true, mode: "nearest" },
            animation: { enabled: true, duration: 1000 },
        });

        const drawSpy = vi.spyOn(anim.graph, "draw");
        anim.graph.draw();
        expect(anim.graph.isLineAnimating()).toBe(true);

        const animTooltip = getTooltipManager(anim.graph);
        const renderer = (
            animTooltip as unknown as {
                renderer: { render: (...args: unknown[]) => void };
            }
        ).renderer;
        const renderSpy = vi.spyOn(renderer, "render");

        // Pointer movement during the animation must be ignored.
        moveMouse(
            anim.canvas,
            anim.graph.lengths.xBegin + 10,
            anim.graph.lengths.yBegin + 10
        );
        expect(animTooltip.isActive()).toBe(false);

        // Run several animation frames; the overlay renderer is never invoked.
        animDom.raf.flush(100);
        animDom.raf.flush(100);
        expect(renderSpy).not.toHaveBeenCalled();
        expect(anim.graph.isLineAnimating()).toBe(true);

        drawSpy.mockRestore();
        renderSpy.mockRestore();
    });
});

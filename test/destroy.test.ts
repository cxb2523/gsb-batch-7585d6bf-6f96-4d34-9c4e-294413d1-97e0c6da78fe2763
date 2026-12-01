/**
 * test/destroy.test.ts
 *
 * Verifies that destroying a graph fully stops all activity:
 *   - pending line-animation and tooltip frames are cancelled;
 *   - canvas event listeners are removed;
 *   - the renderer and legend/tooltip managers are released;
 *   - no residual callback can trigger another `draw()`;
 * and that the normal redraw path (no legend, no tooltip) is unchanged.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import BasicGraph from "../src/basic.graph";
import TooltipManager from "../src/tooltip/manager";
import { createGraph, CreatedGraph } from "./graph-factory";
import { installDomMock, InstalledDom, MockCanvas } from "./dom-mock";

function getTooltip(graph: BasicGraph): TooltipManager {
    const manager = (graph as unknown as { tooltipManager?: TooltipManager })
        .tooltipManager;
    if (!manager) {
        throw new Error("TooltipManager was not initialised");
    }
    return manager;
}

describe("destroy teardown", () => {
    let dom: InstalledDom;
    let created: CreatedGraph;
    let graph: BasicGraph;
    let canvas: MockCanvas;

    beforeEach(() => {
        dom = installDomMock();
        created = createGraph(dom, {
            legend: { draw: true, position: "top" },
            tooltip: { enabled: true, mode: "nearest" },
        });
        graph = created.graph;
        canvas = created.canvas;
        graph.draw();
    });

    it("cancels pending tooltip redraw frames on destroy", () => {
        const tooltip = getTooltip(graph);

        // Activate the tooltip, then move the pointer out so a redraw frame is
        // scheduled.
        canvas.dispatch("mousemove", {
            clientX: graph.lengths.xBegin + 10,
            clientY: graph.lengths.yBegin + 10,
        } as MouseEvent);
        dom.raf.flushAll();
        expect(tooltip.isActive()).toBe(true);

        canvas.dispatch("mouseleave", {} as MouseEvent);
        expect(dom.raf.pendingCount).toBeGreaterThan(0);

        const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame");
        graph.destroy();

        // At least one pending frame was cancelled.
        expect(cancelSpy).toHaveBeenCalled();
        expect(dom.raf.pendingCount).toBe(0);
        cancelSpy.mockRestore();
    });

    it("removes canvas event listeners on destroy", () => {
        expect(canvas.listenerCount("mousemove")).toBe(1);
        expect(canvas.listenerCount("mouseleave")).toBe(1);

        graph.destroy();

        expect(canvas.listenerCount("mousemove")).toBe(0);
        expect(canvas.listenerCount("mouseleave")).toBe(0);
    });

    it("never redraws from residual callbacks after destroy", () => {
        const ctx = created.canvas.getContext();

        // Activate a tooltip so the manager holds live state and may have
        // pending frames.
        canvas.dispatch("mousemove", {
            clientX: graph.lengths.xBegin + 10,
            clientY: graph.lengths.yBegin + 10,
        } as MouseEvent);
        dom.raf.flushAll();

        graph.destroy();
        ctx.resetCalls();

        // A queued mouse event must be a no-op because the listener is gone.
        canvas.dispatch("mousemove", {
            clientX: graph.lengths.xBegin + 10,
            clientY: graph.lengths.yBegin + 10,
        } as MouseEvent);
        canvas.dispatch("mouseleave", {} as MouseEvent);

        // Flushing any frame that may still be referenced cannot draw either.
        dom.raf.flushAll();

        // Explicit post-destroy calls are guarded no-ops: they must not touch
        // the canvas at all.
        graph.draw();
        graph.removeLineByLabel("alpha");
        dom.raf.flushAll();

        expect(ctx.calls.length).toBe(0);
    });

    it("cancels an in-flight line animation frame on destroy", () => {
        const animDom = installDomMock();
        const anim = createGraph(animDom, {
            animation: { enabled: true, duration: 1000 },
        });

        anim.graph.draw();
        expect(anim.graph.isLineAnimating()).toBe(true);
        expect(animDom.raf.pendingCount).toBe(1);

        anim.graph.destroy();
        expect(animDom.raf.pendingCount).toBe(0);

        // Even if a frame reference survived, it must be a guarded no-op.
        animDom.raf.flushAll();
        const ctx = anim.canvas.getContext();
        ctx.resetCalls();
        animDom.raf.flushAll();
        expect(ctx.calls.length).toBe(0);
    });

    it("releases the tooltip renderer and ignores subsequent draws", () => {
        const tooltip = getTooltip(graph);
        const renderer = (
            tooltip as unknown as {
                renderer: { destroy: () => void; render: () => void };
            }
        ).renderer;
        const rendererDestroy = vi.spyOn(renderer, "destroy");

        graph.destroy();

        expect(rendererDestroy).toHaveBeenCalledOnce();
        // Drawing on a destroyed manager is a safe no-op.
        expect(() => tooltip.draw()).not.toThrow();
        rendererDestroy.mockRestore();
    });

    it("is idempotent when destroyed more than once", () => {
        expect(() => {
            graph.destroy();
            graph.destroy();
        }).not.toThrow();
    });
});

describe("normal redraw path without legend or tooltip", () => {
    it("redraws identically across repeated draws and stays enabled", () => {
        const dom = installDomMock();
        const created = createGraph(dom, {
            legend: { draw: false },
            tooltip: { enabled: false },
        });
        const graph = created.graph;

        // Discard construction-time context calls (setupCanvas applies an
        // initial DPI scale) so we compare two genuine redraws.
        const ctx = created.canvas.getContext();
        ctx.resetCalls();
        graph.draw();
        const firstCalls = structuredClone(
            ctx.calls.map((call) => ({
                name: call.name,
                args: call.args,
            }))
        );

        ctx.resetCalls();
        graph.draw();
        const secondCalls = ctx.calls.map((call) => ({
            name: call.name,
            args: call.args,
        }));

        // Without dynamic components, two redraws issue the same draw calls.
        expect(secondCalls).toEqual(firstCalls);

        // And geometry stays stable.
        const lengthsSnapshot = { ...graph.lengths };
        const paddingSnapshot = { ...graph.padding };
        graph.draw();
        expect(graph.lengths).toEqual(lengthsSnapshot);
        expect(graph.padding).toEqual(paddingSnapshot);
    });
});

/**
 * test/legend-update.test.ts
 *
 * Verifies that the legend converges to the graph's current data on every
 * redraw:
 *   - entries are added/removed together with lines;
 *   - required space and reserved padding are recomputed (never accumulated)
 *     on repeated draws;
 *   - remaining entries are re-positioned correctly after a line is removed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import BasicGraph from "../src/basic.graph";
import { createGraph, CreatedGraph, sampleDataSources } from "./graph-factory";
import { installDomMock, InstalledDom } from "./dom-mock";

describe("legend updates on redraw", () => {
    let dom: InstalledDom;
    let created: CreatedGraph;
    let graph: BasicGraph;

    beforeEach(() => {
        dom = installDomMock();
        created = createGraph(dom, {
            legend: { draw: true, position: "top", alignment: "center" },
        });
        graph = created.graph;
    });

    it("renders one legend entry per current data source", () => {
        const ctx = created.canvas.getContext();
        ctx.resetCalls();

        graph.draw();

        // Each legend item issues a strokeRect for its key box.
        const boxes = ctx.callsNamed("strokeRect");
        expect(boxes).toHaveLength(sampleDataSources().length);

        // The labels drawn must match the current data sources.
        const labels = ctx
            .callsNamed("fillText")
            .map((call) => call.args[0])
            .filter((text) =>
                sampleDataSources().some((source) => source.label === text)
            );
        expect(labels).toEqual(
            sampleDataSources().map((source) => source.label)
        );
    });

    it("removes a legend entry and repositions the remaining items when a line is deleted", () => {
        graph.draw();
        const ctx = created.canvas.getContext();

        const beforeLabels = ctx
            .callsNamed("fillText")
            .map((call) => call.args[0])
            .filter((text) => typeof text === "string")
            .filter((text) =>
                sampleDataSources().some((source) => source.label === text)
            );
        expect(beforeLabels).toContain("alpha");
        expect(beforeLabels).toContain("beta");
        expect(beforeLabels).toContain("gamma");

        // Capture where each legend key box is drawn before removal.
        const boxBeforeX = new Set(
            ctx
                .callsNamed("strokeRect")
                .map((call) => (call.args as number[])[0])
        );
        expect(boxBeforeX.size).toBeGreaterThanOrEqual(3);

        // Clear the recorded calls so we only inspect the redraw triggered by
        // the line removal.
        ctx.resetCalls();
        graph.removeLineByLabel("beta");

        const afterLabels = ctx
            .callsNamed("fillText")
            .map((call) => call.args[0])
            .filter((text) => typeof text === "string");
        expect(afterLabels).not.toContain("beta");
        expect(afterLabels).toContain("alpha");
        expect(afterLabels).toContain("gamma");

        // Exactly two key boxes remain, and they must not share a position.
        const boxesAfter = ctx.callsNamed("strokeRect");
        const xPositions = new Set(
            boxesAfter.map((call) => (call.args as number[])[0])
        );
        expect(boxesAfter).toHaveLength(2);
        expect(xPositions.size).toBe(2);
    });

    it("recomputes required space from the current data instead of accumulating it", () => {
        const legendManager = (
            graph as unknown as {
                legendManager?: { requiredSpace: number };
            }
        ).legendManager;
        expect(legendManager).toBeDefined();

        graph.draw();
        const spaceAfterFirstDraw = legendManager!.requiredSpace;

        graph.draw();
        graph.draw();
        graph.draw();

        // Repeated redraws must keep the required space stable (no additive drift).
        expect(legendManager!.requiredSpace).toBe(spaceAfterFirstDraw);

        // Removing a line shrinks the data the legend describes. For a
        // horizontal legend the box height is constant, but the manager's data
        // set must shrink, which is observable through the drawn entries.
        const ctx = created.canvas.getContext();
        ctx.resetCalls();
        graph.removeLineByLabel("alpha");
        expect(ctx.callsNamed("strokeRect")).toHaveLength(2);
    });

    it("does not accumulate padding across repeated redraws", () => {
        graph.draw();
        const topAfterFirst = graph.padding.top;
        const leftAfterFirst = graph.padding.left;

        graph.draw();
        graph.draw();
        graph.draw();

        expect(graph.padding.top).toBe(topAfterFirst);
        expect(graph.padding.left).toBe(leftAfterFirst);
    });

    it("recomputes side legend required space when lines change (left position)", () => {
        const sideDom = installDomMock();
        const side = createGraph(sideDom, {
            legend: { draw: true, position: "left", alignment: "start" },
        });

        side.graph.draw();
        const legendManager = (
            side.graph as unknown as {
                legendManager: { requiredSpace: number };
            }
        ).legendManager;
        const spaceWithThree = legendManager.requiredSpace;
        const leftWithThree = side.graph.padding.left;

        side.graph.removeLineByLabel("gamma");

        // With one fewer line the longest-label-driven reserved space and the
        // resulting left padding must be recomputed, and remain internally
        // consistent (padding includes the legend's required space).
        expect(legendManager.requiredSpace).toBeLessThanOrEqual(spaceWithThree);
        expect(side.graph.padding.left).toBeLessThanOrEqual(leftWithThree);

        // Repeated draws stay stable.
        const leftNow = side.graph.padding.left;
        side.graph.draw();
        side.graph.draw();
        expect(side.graph.padding.left).toBe(leftNow);
    });

    it("stops drawing once the graph is destroyed", () => {
        graph.draw();
        const ctx = created.canvas.getContext();
        ctx.resetCalls();

        graph.destroy();
        graph.draw();

        expect(ctx.calls.length).toBe(0);
    });

    it("does not throw when drawing after every line is removed", () => {
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

        expect(() => {
            graph.removeLineByLabel("alpha");
            graph.removeLineByLabel("beta");
            graph.removeLineByLabel("gamma");
        }).not.toThrow();

        // No legend key boxes should be drawn for an empty data set.
        const ctx = created.canvas.getContext();
        ctx.resetCalls();
        graph.draw();
        expect(ctx.callsNamed("strokeRect")).toHaveLength(0);

        warnSpy.mockRestore();
    });
});

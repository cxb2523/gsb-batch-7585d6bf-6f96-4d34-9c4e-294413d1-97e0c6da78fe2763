/**
 * test/graph-factory.ts
 *
 * Helpers for constructing Graphika `BasicGraph` instances against the mock
 * DOM, plus shared sample data and options.
 */

import BasicGraph, { BasicGraphOptions } from "../src/basic.graph";
import { DataSource } from "../src/core/data-manager";
import {
    createGraphCanvas,
    InstalledDom,
    MockCanvas,
    MockContainer,
} from "./dom-mock";

let counter = 0;

/** Build a unique graph container id for a test. */
export function uniqueGraphId(): string {
    counter += 1;
    return `graph-under-test-${counter}`;
}

/** Sample data sources with distinct labels/colours. */
export function sampleDataSources(): DataSource[] {
    return [
        {
            label: "alpha",
            colour: "#ff0000",
            interpolation: "linear",
            data: [1, 2, 3, 4, 5, 6, 7, 8],
        },
        {
            label: "beta",
            colour: "#00ff00",
            interpolation: "linear",
            data: [8, 7, 6, 5, 4, 3, 2, 1],
        },
        {
            label: "gamma",
            colour: "#0000ff",
            interpolation: "linear",
            data: [2, 4, 6, 8, 7, 5, 3, 1],
        },
    ];
}

export interface CreatedGraph {
    graph: BasicGraph;
    canvas: MockCanvas;
    container: MockContainer;
    id: string;
}

/**
 * Mount a canvas in the mock DOM and construct a `BasicGraph` around it.
 * Animations default to disabled unless the caller opts in.
 */
export function createGraph(
    dom: InstalledDom,
    options: Partial<BasicGraphOptions> = {},
    data: DataSource[] = sampleDataSources()
): CreatedGraph {
    const id = uniqueGraphId();
    const { container, canvas } = createGraphCanvas(dom, id);

    const graph = new BasicGraph(
        id,
        {
            // Keep the title out of the way by default to make padding
            // assertions focused; individual tests can re-enable it.
            title: { draw: false, content: "Test" },
            animation: { enabled: false },
            ...options,
        },
        data
    );

    return { graph, canvas, container, id };
}

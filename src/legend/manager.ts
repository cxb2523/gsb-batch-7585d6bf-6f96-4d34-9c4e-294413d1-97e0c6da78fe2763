/**
 * src/legends/legend.ts
 *
 * Module description:
 *
 * This module is responsible for drawing the legend on the graph. The legend is a
 * component that is used to describe the data that is being displayed on the graph.
 *
 * Find documentation and examples in the `docs/api/legend-options.md`
 *
 * @author Alexander. E. Fedotov
 * @email <alexander.fedotov.uk@gmail.com>
 */

import config from "../config";
import * as arrays from "../utils/arrays";
import colours from "../utils/colours";
import BasicGraph from "../basic.graph";
import { DataSource } from "../core/data-manager";
import { BorderStyle } from "../core/drawing";
import { drawLegendItem } from "./draw-item";

export type LegendOptions = {
    draw?: boolean;
    position?: LegendPosition;
    alignment?: LegendAlignment;
};

export type LegendAlignment = "start" | "center" | "end";
export type LegendPosition = "left" | "right" | "top" | "bottom";

class LegendManager {
    private static PADDING = 4;

    /**
     *  @since v0.0.1 The position of where the legend box is drawn on the graph.
     */
    public position: LegendPosition;

    /**
     * @since v0.0.1 The alignment of the legend box on the graph.
     */
    public alignment: LegendAlignment;

    /**
     * @since v0.0.1 The required space for the legend box to be drawn.
     *
     * This value is recomputed every time the legend is synchronised with the
     * graph's current data (see {@link LegendManager.syncData}), so it always
     * reflects the data sources that are currently on the graph.
     */
    public requiredSpace: number = 0;

    /**
     * The legend entries currently being rendered. This is refreshed from the
     * graph's {@link DataManager} on every draw so that removed or added lines
     * are reflected in the legend.
     */
    private data: DataSource[] = [];

    private readonly boxSize: number;

    /**
     * Set to `true` once {@link LegendManager.destroy} has been called. A
     * destroyed manager no longer draws or updates itself.
     */
    private destroyed: boolean = false;

    /**
     * Constructor for a legend manager object. This object is responsible for drawing the legend
     * on the graph.
     *
     * @param graph - The graph object that the legend is drawn on
     * @param data - The data sources that the legend is drawn for
     */
    public constructor(
        private readonly graph: BasicGraph,
        data: DataSource[]
    ) {
        this.position = this.graph.options.legend?.position ?? "top";
        this.alignment = this.graph.options.legend?.alignment ?? "center";

        // the actual legend box size
        const labelFontSize =
            this.graph.options.labelFontSize ?? config.axisLabelFontSize;
        this.boxSize = labelFontSize + 4; // 2px padding each side

        this.syncData(data);
    }

    /**
     * Synchronise the legend entries with the graph's current data sources and
     * recompute the space required to draw the legend.
     *
     * This is invoked on every `draw()` so the legend always converges to the
     * currently plotted data: entries are removed/added together with their
     * lines and {@link requiredSpace} is recalculated from scratch instead of
     * accumulating across redraws.
     *
     * @param data - The data sources the legend should describe.
     */
    public syncData(data: DataSource[]): void {
        if (this.destroyed) {
            return;
        }

        this.data = [...data];
        this.requiredSpace = this.#calculateRequiredSpace();
    }

    /**
     * Compute the space the legend needs based solely on the currently
     * synchronised data. This is a pure calculation: it does not mutate any
     * state, so calling it repeatedly never accumulates padding.
     */
    #calculateRequiredSpace(): number {
        switch (this.position) {
            // @@Todo: if the `title` position changes here, we may or may not need to
            // account for the `base` padding, since it means that the drawn legend
            // item is between the title and the graph area.
            case "top":
                return this.boxSize;
            case "bottom":
                // We need to account for the offset of the `base` padding that is
                // applied to the graph.
                return this.boxSize + this.graph.padding.base;
            case "left":
            case "right": {
                // determine the relevant size that the padding needs to increase by based on the position
                // of the legend. If the orientation of the legend is vertical, only the 'max width' matters,
                // and if the orientation is horizontal, only the height of the legend matters.
                if (this.data.length === 0) {
                    return 0;
                }

                const longestItem = arrays.longest(
                    this.data.map((item) => item.label)
                );
                return this.getRequiredSpaceFor(longestItem);
            }
        }
    }

    getRequiredSpaceFor(item: string): number {
        // add add 2px padding on top and bottom
        let size = this.graph.fontSize() + LegendManager.PADDING;

        size += this.graph.ctx.measureText(item).width + LegendManager.PADDING;

        return size;
    }

    /**
     * Function to draw a label with a key box denoting one of the graph legends.
     *
     * @param label - The name of the line that represents this legend.
     * @param colour - The colour of the key box.
     * @param style - Border style of the key box.
     * @param x - X coordinate of where to draw the label.
     * @param y - Y coordinate of where to draw the label.
     */
    drawLegend(
        label: string,
        colour: string,
        style: BorderStyle,
        x: number,
        y: number
    ) {
        const labelFontSize =
            this.graph.options.labelFontSize ?? config.axisLabelFontSize;
        const axisColour = this.graph.options.axisColour ?? config.axisColour;
        const labelFont = this.graph.options.labelFont ?? config.labelFont;

        drawLegendItem(this.graph.ctx, {
            label,
            colour,
            style,
            x,
            y,
            fontSize: labelFontSize,
            textColour: axisColour,
            font: labelFont,
        });
    }

    /**
     * Function that draws this component.
     *
     * The entries drawn are the ones last synchronised via {@link syncData},
     * which `BasicGraph.draw()` invokes with the graph's current data before
     * every redraw.
     */
    draw() {
        if (this.destroyed || this.data.length === 0) {
            return;
        }

        let { orientation, xBegin, yBegin } = (() => {
            switch (this.position) {
                case "top": {
                    let yBegin = this.graph.padding.base;

                    const isTopTitle =
                        this.graph.options.title?.draw &&
                        this.graph.options.title.position === "top";
                    if (isTopTitle) {
                        yBegin +=
                            (this.graph.options.title?.fontSize ?? 24) +
                            this.graph.padding.textPadding;
                    }

                    return {
                        orientation: "horizontal" as const,
                        xBegin: this.graph.lengths.xBegin,
                        yBegin,
                    };
                }
                case "bottom": {
                    return {
                        orientation: "horizontal" as const,
                        // offset the requiredSpace by textPadding so we avoid not having any padding
                        // between the legend and the x-axis label.
                        yBegin:
                            this.graph.canvas.height -
                            this.requiredSpace +
                            this.graph.padding.textPadding,
                        xBegin: this.graph.lengths.xBegin,
                    };
                }
                case "left":
                    return {
                        orientation: "vertical" as const,
                        xBegin: LegendManager.PADDING,
                        yBegin: this.graph.lengths.yBegin,
                    };
                case "right": {
                    return {
                        orientation: "vertical" as const,
                        xBegin:
                            this.graph.lengths.xEnd + LegendManager.PADDING * 2,
                        yBegin: this.graph.lengths.yBegin,
                    };
                }
            }
        })();

        // pre-compute all the required space per legend
        const requiredSpaces = this.data.map((item, index) => {
            const initial = LegendManager.PADDING * 2;

            if (orientation === "horizontal") {
                // add padding between each item if it's not the end item
                const additional =
                    index !== this.data.length - 1 ? initial * 2 : 0;
                return (
                    initial + this.getRequiredSpaceFor(item.label) + additional
                );
            } else {
                // add padding between each item if it's not the end item
                const additional =
                    index !== this.data.length - 1 ? initial : initial / 2;
                return additional + this.boxSize;
            }
        });

        // adjust begin values in correspondence to alignment
        if (orientation === "horizontal") {
            switch (this.alignment) {
                case "start":
                    break; // we don't need to do anything here since we assume that it is the initial condition
                case "center": {
                    const offset = arrays.sum(
                        requiredSpaces.slice(
                            0,
                            Math.round(requiredSpaces.length / 2)
                        )
                    );

                    // we add one padding unit to account for the space between each legend
                    xBegin =
                        this.graph.lengths.xCenter -
                        offset +
                        LegendManager.PADDING;
                    break;
                }
                case "end": {
                    const offset = arrays.sum(requiredSpaces);
                    xBegin = this.graph.lengths.xEnd - offset;
                    break;
                }
            }
        } else {
            switch (this.alignment) {
                case "start":
                    break; // we don't need to do anything here since we assume that it is the initial condition
                case "center": {
                    const offset = arrays.sum(requiredSpaces) / 2;
                    yBegin = this.graph.lengths.yCenter - offset;
                    break;
                }
                case "end": {
                    const offset = arrays.sum(requiredSpaces);
                    yBegin =
                        this.graph.lengths.yBegin +
                        this.graph.lengths.yLength -
                        offset;
                    break;
                }
            }
        }

        // if we need to draw debug boundary, then do so
        if (this.graph.options.debug) {
            const lineWidth = this.graph.ctx.lineWidth;
            const strokeStyle = this.graph.ctx.strokeStyle;

            this.graph.ctx.lineWidth = 2;
            this.graph.ctx.strokeStyle = colours.PURPLE;

            const xLength =
                orientation === "horizontal"
                    ? arrays.sum(requiredSpaces)
                    : this.requiredSpace - LegendManager.PADDING;
            const yLength =
                orientation === "vertical"
                    ? arrays.sum(requiredSpaces)
                    : this.requiredSpace - LegendManager.PADDING;

            this.graph.ctx.strokeRect(xBegin, yBegin, xLength, yLength);

            // reset stroke width and stroke colour
            this.graph.ctx.lineWidth = lineWidth;
            this.graph.ctx.strokeStyle = strokeStyle;
        }

        // draw legend for each provided line from the basics
        for (let idx = 0; idx < this.data.length; idx++) {
            const item = this.data[idx];

            this.drawLegend(
                item.label,
                item.colour,
                item.style ?? "solid",
                xBegin,
                yBegin
            );

            // compute new offsets
            if (orientation === "horizontal") {
                xBegin += requiredSpaces[idx];
            } else {
                // we have to use vertical spacing rather than horizontal spacing.
                yBegin += requiredSpaces[idx];
            }
        }
    }

    /**
     * Tear down the legend manager. After destruction the manager ignores any
     * further data synchronisations and draw requests.
     */
    destroy(): void {
        this.destroyed = true;
        this.data = [];
        this.requiredSpace = 0;
    }
}

export default LegendManager;

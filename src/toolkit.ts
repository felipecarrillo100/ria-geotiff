/**
 * The lower-level parts of ria-geotiff, for applications that build on them: a style editor that checks an
 * expression as it is typed, a legend drawn by hand, statistics of values of your own.
 *
 * **Not part of the 1.0 freeze.** Everything here is documented and tested, and may change in a minor release when
 * the internals it exposes change; such a change is listed in the changelog. What the main entry (`ria-geotiff`)
 * exports does not change before 2.0.
 *
 * ```ts
 * import {parseExpression, expressionBands} from "ria-geotiff/toolkit";
 * ```
 *
 * @packageDocumentation
 */
export {compileStyle, legendOf} from "./rs/render.js";
export type {CompiledStyle} from "./rs/render.js";
export {computeStatistics, percentile, resolveStretch, statisticsFromSummary} from "./rs/stats.js";
export {
    buildRampLut, cssGradient, formatColor, GREY_RAMP, isColorTable, LUT_SIZE, parseColor, rampFromColors, rampFromValues, resolveColorTable,
    resolveRamp, reverseRamp, sampleRamp,
} from "./rs/colormaps.js";
export type {ResolvedRamp} from "./rs/colormaps.js";
export {compileExpression, expressionBands, formatExpression, parseExpression, toExpressionNode} from "./rs/expression.js";
export type {CompiledExpression, ExpressionNode} from "./rs/expression.js";
export {DEFAULT_ELEVATION_TILE_SIZE} from "./elevation.js";

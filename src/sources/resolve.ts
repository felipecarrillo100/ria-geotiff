/**
 * From the source options of `GeoTiffTileSetModel.create()` (url, file, sources, manifest) to the sources of the model.
 */
import type {GeoTiffSource, CreateModelOptions, ModelSource} from "../GeoTiffTileSetModel.js";
import {manifestToOptions, readManifest} from "./manifest.js";

const SOURCES = ["url", "file", "sources", "manifest"] as const;

/**
 * The sources, the model options without the source, and a description of the source.
 *
 * @internal
 *
 * @category Sources
 */
export async function resolveSource(options: CreateModelOptions): Promise<{ sources: GeoTiffSource[]; options: CreateModelOptions; source: ModelSource }> {
    if (!options || typeof options !== "object") throw new RangeError("GeoTiffTileSetModel.create needs options with a source");
    const given = SOURCES.filter((k) => options[k] !== undefined);
    if ((options as { stac?: unknown }).stac !== undefined) {
        throw new RangeError("GeoTiffTileSetModel.create takes no stac option: a model opens a list of files. Build the list from the items "
            + "(for example with cogSources of stac-finder/cog, or your own code) and pass it as sources");
    }
    if (given.length !== 1) {
        throw new RangeError(`Give exactly one source (url, file, sources or manifest)${given.length ? `, not ${given.join(" and ")}` : ""}`);
    }
    const {url, file, sources, manifest, bands, ...rest} = options;
    // `bands` describes the one file of `url` or `file`; several files each have their own.
    if (bands !== undefined && url === undefined && file === undefined) {
        throw new RangeError(`bands goes with url or file: with ${given[0]}, give each source its own bands`);
    }
    if (url !== undefined) return {sources: [{url, ...(bands ? {bands} : {})}], options: rest, source: {kind: "sources"}};
    if (file !== undefined) return {sources: [{file, ...(bands ? {bands} : {})}], options: rest, source: {kind: "sources"}};
    if (sources !== undefined) return {sources, options: rest, source: {kind: "sources"}};
    const {manifest: m, base} = await readManifest(manifest!, rest);
    const fromFile = await manifestToOptions(m, rest.base ?? base, rest.resolve);
    const overrides = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as CreateModelOptions;
    const merged: CreateModelOptions = {...fromFile, ...overrides};
    const {sources: manifestInputs, ...modelOptions} = merged;
    return {sources: manifestInputs!, options: modelOptions, source: {kind: "manifest", manifest: m}};
}

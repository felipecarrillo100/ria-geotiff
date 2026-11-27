/**
 * From the source options of `GeoTiffTileSetModel.create()` (url, file, sources, stac, manifest) to band sources.
 */
import type {GeoTiffSource, CreateModelOptions, ModelSource} from "../GeoTiffTileSetModel.js";
import {originOf} from "../http.js";
import {manifestToOptions, readManifest} from "./manifest.js";

const SOURCES = ["url", "file", "sources", "stac", "manifest"] as const;

/**
 * The sources, the model options without the source, and a description of the source.
 *
 * @internal
 *
 * @category Sources
 */
export async function resolveSource(options: CreateModelOptions): Promise<{ sources: GeoTiffSource[]; deferred?: Set<GeoTiffSource>; options: CreateModelOptions; source: ModelSource }> {
    if (!options || typeof options !== "object") throw new RangeError("GeoTiffTileSetModel.create needs options with a source");
    const given = SOURCES.filter((k) => options[k] !== undefined);
    if (given.length !== 1) {
        throw new RangeError(`Give exactly one source (url, file, sources, stac or manifest)${given.length ? `, not ${given.join(" and ")}` : ""}`);
    }
    const {url, file, sources, stac, manifest, bands, ...rest} = options;
    // `bands` describes the one file of `url` or `file`; several files each have their own.
    if (bands !== undefined && url === undefined && file === undefined) {
        throw new RangeError(`bands goes with url or file: with ${given[0]}, give each source its own bands`);
    }
    if (url !== undefined) return {sources: [{url, ...(bands ? {bands} : {})}], options: rest, source: {kind: "sources"}};
    if (file !== undefined) return {sources: [{file, ...(bands ? {bands} : {})}], options: rest, source: {kind: "sources"}};
    if (sources !== undefined) return {sources, options: rest, source: {kind: "sources"}};
    if (stac !== undefined) {
        const {resolveStac} = await import("../stac/source.js");
        const r = await resolveStac(stac, rest);
        return {sources: r.sources, deferred: r.deferred, options: {...rest, style: r.style}, source: {kind: "stac", ...r.info}};
    }
    const {manifest: m, base} = await readManifest(manifest!, rest);
    const fromFile = await manifestToOptions(m, rest.base ?? base, rest.resolve);
    const overrides = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as CreateModelOptions;
    const merged: CreateModelOptions = {...fromFile, ...overrides};
    const {sources: manifestInputs, stac: manifestStac, ...modelOptions} = merged;
    if (manifestInputs) return {sources: manifestInputs, options: modelOptions, source: {kind: "manifest", manifest: m}};
    const {resolveStac} = await import("../stac/source.js");
    // Item URLs listed by the manifest get the options only on the manifest's own origin.
    const manifestBase = rest.base ?? base;
    const r = await resolveStac(manifestStac!, modelOptions, manifestBase ? originOf(manifestBase) : null);
    return {sources: r.sources, deferred: r.deferred, options: {...modelOptions, style: r.style}, source: {kind: "manifest", manifest: m, ...r.info}};
}

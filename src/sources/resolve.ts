/**
 * From the input of `GeoTiffTileSetModel.create(spec, runtime)` to what the engine opens: a flat list of sources
 * (the spec's defaults applied) and one list of options.
 */
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import type {EngineOptions, EngineSource, ModelSource} from "../GeoTiffTileSetModel.js";
import {discoveredInputs, originOf} from "../http.js";
import type {BandStyle} from "../rs/style.js";
import type {GeoTiffRuntime, GeoTiffSource, GeoTiffSpec, SourceDefaults, SourcesSpec, TerrainOptions} from "../spec.js";
import {readManifest, resolveUrl} from "./manifest.js";

const SOURCES = ["url", "file", "sources", "manifest"] as const;

/** What a spec may hold, by form. */
const COMMON_KEYS = ["period", "style", "terrain", "reference", "tileSize"];
const SPEC_KEYS: Record<typeof SOURCES[number], string[]> = {
    url: ["url", "bands", ...COMMON_KEYS],
    file: ["file", "bands", ...COMMON_KEYS],
    sources: ["sources", "defaults", "bandDescriptions", "combine", "type", "version", "$schema", "title", "description", "attribution", "styles", ...COMMON_KEYS],
    manifest: ["manifest", "base", ...COMMON_KEYS],
};
/** @internal */
export const SOURCE_KEYS = ["url", "file", "bands", "period", "scale", "offset", "nodata", "resampling", "sign", "lazy", "access", "crsName",
    "credentials", "requestHeaders", "requestParameters"];
/** @internal */
export const DEFAULT_KEYS: (keyof SourceDefaults)[] = ["nodata", "resampling", "scale", "offset", "crsName", "sign", "access", "lazy"];
const RUNTIME_KEYS = ["credentials", "requestHeaders", "requestParameters", "access", "signers", "rewriteUrl", "resolveReference", "resolve",
    "onRequest", "onProgress", "onReadError", "pool", "cache", "limits", "signal"];
const CACHE_KEYS = ["tiles", "bytes", "blocks", "blockBytes"];
const LIMIT_KEYS = ["concurrentReads", "concurrentOpens", "readSize", "memory", "statisticsSize"];

/** Where the options of earlier versions went: named in the message, so that the fix is one edit. */
const MOVED: Record<string, string> = {
    dataType: "terrain: true in the spec (terrain: {height, tileSize, noDataHeight} for the details)",
    elevation: "terrain in the spec: terrain: {height, tileSize, noDataHeight}",
    cacheSize: "cache: {tiles} in the runtime (the second argument)",
    byteCacheSize: "cache: {bytes} in the runtime (the second argument)",
    decodedBlocks: "cache: {blocks} in the runtime (the second argument)",
    maxConcurrentReads: "limits: {concurrentReads} in the runtime (the second argument)",
    maxReadSize: "limits: {readSize} in the runtime (the second argument)",
    statisticsSize: "limits: {statisticsSize} in the runtime (the second argument)",
    stac: "a list of files: build it from the items (for example with cogSources of stac-finder/cog, or your own code) and pass it as sources",
};

function checkKeys(value: object, known: string[], what: string): void {
    for (const key of Object.keys(value)) {
        if ((value as Record<string, unknown>)[key] === undefined || known.includes(key)) continue;
        if (MOVED[key]) throw new RangeError(`${what} has no ${key}: it is now ${MOVED[key]}`);
        if (what === "The spec" && RUNTIME_KEYS.includes(key)) {
            throw new RangeError(`The spec has no ${key}: it says how the model is run, and goes in the runtime, the second argument of create(spec, runtime)`);
        }
        throw new RangeError(`${what} has no property "${key}". It may have: ${known.join(", ")}`);
    }
}

/** A source with the spec's defaults, as the engine opens it. */
function engineSource(source: GeoTiffSource, index: number, defaults: SourceDefaults | undefined, catalog: SourcesSpec["bandDescriptions"]): EngineSource {
    const at = `sources[${index}]`;
    if (!source || typeof source !== "object") throw new RangeError(`${at} must be a source: {url} or {file}, with what it holds; got ${JSON.stringify(source)}`);
    for (const gone of ["extent", "resolution"]) {
        if ((source as unknown as Record<string, unknown>)[gone] !== undefined) {
            throw new RangeError(`${at}.${gone} is no longer an option: files are no longer opened by area. Remove it; and remove lazy from the tiles of a mosaic, `
                + "which are opened when the model is created (lazy is for the files of bands that the first style does not show)");
        }
    }
    checkKeys(source, SOURCE_KEYS, at);
    if (typeof source.sign === "function") {
        throw new RangeError(`${at}.sign must be the id of a signer: a signing function goes in the runtime, as one of signers ({id, matches, sign}), and the source names it`);
    }
    if (source.sign !== undefined && typeof source.sign !== "string") throw new RangeError(`${at}.sign must be the id of a signer; got ${JSON.stringify(source.sign)}`);
    if (typeof source.access === "function") {
        throw new RangeError(`${at}.access must be "none": a function that decides per request goes in the runtime, as access (url, kind) => options`);
    }
    if (source.access !== undefined && source.access !== "none") throw new RangeError(`${at}.access must be "none"; got ${JSON.stringify(source.access)}`);
    const merged: Record<string, unknown> = {...source};
    for (const key of DEFAULT_KEYS) if (merged[key] === undefined && defaults?.[key] !== undefined) merged[key] = defaults[key];
    // What a band name means, said once in the spec: what the source says about its own band wins.
    if (catalog && Array.isArray(source.bands)) {
        merged.bands = source.bands.map((b) => {
            const name = typeof b === "string" ? b : b?.name;
            const said = typeof name === "string" ? catalog[name] : undefined;
            if (!said) return b;
            return typeof b === "string" ? {...said, name: b} : {...said, ...b};
        });
    }
    // JSON cannot hold NaN: a spec that came from a manifest writes "nan".
    if (merged.nodata === "nan") merged.nodata = Number.NaN;
    return merged as EngineSource;
}

/**
 * The sources and the options of the engine for a spec and a runtime, and a note of what the model was opened from.
 *
 * @internal
 */
export async function resolveSpec(spec: GeoTiffSpec, runtime: GeoTiffRuntime = {}): Promise<{ sources: EngineSource[]; options: EngineOptions; source: ModelSource }> {
    if (!spec || typeof spec !== "object") throw new RangeError("GeoTiffTileSetModel.create needs a spec: {url}, {file}, {sources} or {manifest}");
    if (runtime === null || typeof runtime !== "object") throw new RangeError("The runtime, the second argument of create(spec, runtime), must be an object");
    const bag = spec as unknown as Record<string, unknown>;
    const given = SOURCES.filter((k) => bag[k] !== undefined);
    // What moved is said before what is missing: the message then names the one edit to make.
    for (const key of Object.keys(spec)) if (MOVED[key] && bag[key] !== undefined) throw new RangeError(`The spec has no ${key}: it is now ${MOVED[key]}`);
    if (given.length !== 1) {
        throw new RangeError(`Give exactly one source (url, file, sources or manifest)${given.length ? `, not ${given.join(" and ")}` : ""}`);
    }
    const form = given[0];
    if ((spec as { bands?: unknown }).bands !== undefined && form !== "url" && form !== "file") {
        throw new RangeError(`bands goes with url or file: with ${form}, give each source its own bands`);
    }
    checkKeys(spec, SPEC_KEYS[form], "The spec");
    checkKeys(runtime, RUNTIME_KEYS, "The runtime");
    if (runtime.cache !== undefined) checkKeys(runtime.cache, CACHE_KEYS, "The runtime's cache");
    if (runtime.limits !== undefined) checkKeys(runtime.limits, LIMIT_KEYS, "The runtime's limits");

    let list: SourcesSpec;
    let source: ModelSource = {kind: "sources"};
    let base: string | undefined;
    let fromManifest = false;
    // What every spec may say (style, period, terrain, reference, tile size), whatever its form.
    const common = Object.fromEntries(COMMON_KEYS.filter((k) => bag[k] !== undefined).map((k) => [k, bag[k]]));
    if (spec.url !== undefined) list = {...common, sources: [{url: spec.url, ...(spec.bands ? {bands: spec.bands} : {})}]};
    else if (spec.file !== undefined) list = {...common, sources: [{file: spec.file, ...(spec.bands ? {bands: spec.bands} : {})}]};
    else if (spec.sources !== undefined) list = spec;
    else {
        const read = await readManifest(spec.manifest!, runtime);
        // What the spec says next to the manifest overrides the manifest's.
        list = {...(read.manifest as SourcesSpec), ...common};
        base = spec.base ?? read.base;
        source = {kind: "manifest", manifest: read.manifest};
        fromManifest = true;
    }
    if (!Array.isArray(list.sources) || !list.sources.length) throw new RangeError("GeoTiffTileSetModel needs at least one source");
    if (list.defaults !== undefined) checkKeys(list.defaults, DEFAULT_KEYS, "The spec's defaults");
    if (list.bandDescriptions !== undefined) {
        if (!list.bandDescriptions || typeof list.bandDescriptions !== "object" || Array.isArray(list.bandDescriptions)) {
            throw new RangeError("bandDescriptions must map band names to what they mean: {red: {role: \"red\", scale: 0.0001}}");
        }
        for (const [name, said] of Object.entries(list.bandDescriptions)) {
            if (!said || typeof said !== "object") throw new RangeError(`bandDescriptions.${name} must be an object`);
            checkKeys(said, ["role", "aliases", "title", "unit", "wavelength", "dataType", "scale", "offset", "statistics"], `bandDescriptions.${name}`);
        }
    }
    if (list.combine !== undefined && !["bands", "mosaic", "time"].includes(list.combine)) {
        throw new RangeError(`combine must be "bands", "mosaic" or "time"; got ${JSON.stringify(list.combine)}`);
    }

    const sources: EngineSource[] = [];
    // The files a manifest lists get the runtime's credentials, headers and parameters only on the manifest's origin.
    const origin = base ? originOf(base) : null;
    for (const [i, entry] of list.sources.entries()) {
        const input = engineSource(entry, i, list.defaults, list.bandDescriptions);
        if (fromManifest) {
            const written = String(input.url);
            const target = runtime.resolve ? await runtime.resolve(written) : resolveUrl(written, base);
            if (typeof target === "string" || target instanceof URL) {
                input.url = String(target);
                // A manifest may come from anywhere: the files it lists are read over http or https, and nothing else
                // (no javascript:, data: or file: URL is opened because a document said so). What the application's
                // own resolve returns is the application's.
                const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(input.url)?.[1]?.toLowerCase();
                if (!runtime.resolve && scheme !== "http" && scheme !== "https") {
                    throw new RangeError(`sources[${i}] of the manifest has a ${scheme ?? "relative"} URL: a manifest lists files by http or https URLs`);
                }
            } else input.file = target;
            if (!runtime.resolve) discoveredInputs.set(input, {kind: "file", origin});
        }
        sources.push(input);
    }

    const terrain: TerrainOptions | null = list.terrain === true ? {} : list.terrain ? list.terrain : null;
    if (list.terrain !== undefined && list.terrain !== null && typeof list.terrain !== "boolean" && typeof list.terrain !== "object") {
        throw new RangeError(`terrain must be true, or {height, tileSize, noDataHeight}; got ${JSON.stringify(list.terrain)}`);
    }
    if (terrain) checkKeys(terrain, ["height", "tileSize", "noDataHeight"], "The spec's terrain");
    if (list.reference !== undefined && (typeof list.reference !== "string" || !list.reference.trim())) {
        throw new RangeError(`reference must be the identifier of a coordinate reference, such as "EPSG:32633"; got ${JSON.stringify(list.reference)}`);
    }
    let style: EngineOptions["style"];
    if (typeof list.style === "string") {
        // The id of a ready-made style.
        const {presetStyle} = await import("../rs/presets.js");
        style = presetStyle(list.style) as BandStyle;
    } else style = list.style;

    const {cache, limits, ...wiring} = runtime;
    const options: EngineOptions = {
        ...wiring,
        ...(list.period !== undefined ? {period: list.period} : {}),
        ...(style !== undefined ? {style} : {}),
        ...(terrain ? {dataType: RasterDataType.ELEVATION, elevation: terrain} : {}),
        ...(list.reference !== undefined ? {referenceId: list.reference} : {}),
        ...(list.tileSize !== undefined ? {tileSize: list.tileSize} : {}),
        ...(list.bandDescriptions !== undefined ? {bandDescriptions: list.bandDescriptions} : {}),
        ...(list.combine !== undefined ? {combine: list.combine} : {}),
        ...(cache?.tiles !== undefined ? {cacheSize: cache.tiles} : {}),
        ...(cache?.bytes !== undefined ? {byteCacheSize: cache.bytes} : {}),
        ...(cache?.blocks !== undefined ? {decodedBlocks: cache.blocks} : {}),
        ...(cache?.blockBytes !== undefined ? {decodedBlockBytes: cache.blockBytes} : {}),
        ...(limits?.concurrentReads !== undefined ? {maxConcurrentReads: limits.concurrentReads} : {}),
        ...(limits?.concurrentOpens !== undefined ? {maxConcurrentOpens: limits.concurrentOpens} : {}),
        ...(limits?.readSize !== undefined ? {maxReadSize: limits.readSize} : {}),
        ...(limits?.memory !== undefined ? {maxMemory: limits.memory} : {}),
        ...(limits?.statisticsSize !== undefined ? {statisticsSize: limits.statisticsSize} : {}),
        ...(base !== undefined ? {base} : {}),
    };
    return {sources, options, source};
}

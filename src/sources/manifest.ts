/**
 * The ria-geotiff manifest: a spec of `GeoTiffTileSetModel.create()` as a JSON file. It holds what a
 * {@link SourcesSpec} holds (`sources`, `defaults`, `bandDescriptions`, `combine`, `style`, `terrain`, `period`,
 * `reference`, `tileSize`), plus what only a file needs: `type` and `version`, a title and description, named
 * `styles`, URLs relative to the file, and `"nodata": "nan"` for NaN. Nothing of the runtime is ever in it.
 *
 * Specification: docs/manifest.md. JSON Schema: schema/ria-geotiff-stack-1.schema.json.
 */
import type {EngineOptions, EngineSource, GeoTiffTileSetModel} from "../GeoTiffTileSetModel.js";
import {modelDefaults, modelInputs, modelSources} from "../GeoTiffTileSetModel.js";
import {DEFAULT_ELEVATION_TILE_SIZE} from "../elevation.js";
import {presetStyle, STYLE_PRESETS} from "../rs/presets.js";
import type {HttpAccessOptions} from "../fileutils.js";
import {accessFetch, readText, withoutQuery, type AccessHook, type RiaGeoTiffRequest, type RiaGeoTiffRequestListener} from "../http.js";
import {RiaGeoTiffError, type RiaGeoTiffProblem} from "../errors.js";
import type {BandStyle} from "../rs/style.js";
import {describedBands, PERIOD, type BandDescription} from "../bands.js";
import type {BandDetails, GeoTiffSource, SourceDefaults, SourcesSpec, TerrainOptions} from "../spec.js";

/** The value of the `type` property of every manifest: `"ria-geotiff/stack"`.
 *
 * @category Manifests */
export const MANIFEST_TYPE = "ria-geotiff/stack";

/** A {@link GeoTiffSource} in JSON: `url` may be relative to the manifest, and `nodata: "nan"` stands for NaN.
 *
 * @category Manifests */
export interface ManifestSource extends Omit<GeoTiffSource, "url" | "file" | "nodata" | "credentials" | "requestHeaders" | "requestParameters"> {
    /** URL of the COG: absolute, or relative to the manifest (or to the spec's `base`). */
    url: string;
    /** Raw value that marks missing data; `"nan"` stands for NaN, `null` for none. Default: the file's GDAL_NODATA tag. */
    nodata?: number | "nan" | null;
}

/** The largest manifest read from a URL or a file, in bytes. */
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;

/**
 * A ria-geotiff manifest (`"type": "ria-geotiff/stack"`, version 1): a {@link SourcesSpec} in JSON, with its
 * envelope. Credentials, headers, parameters and everything else of the runtime are never in a manifest: they are
 * given when it is opened.
 *
 * @category Manifests
 */
export interface StackManifest extends Omit<SourcesSpec, "sources" | "defaults" | "style" | "type" | "version" | "bands" | "url" | "file" | "manifest"> {
    /** Always {@link MANIFEST_TYPE}. */
    type: typeof MANIFEST_TYPE;
    /** Version of the manifest format: 1. */
    version: 1;
    /** The files that provide the bands. */
    sources: ManifestSource[];
    /** What is true for every source that does not say otherwise, see {@link SourcesSpec.defaults}. */
    defaults?: Omit<SourceDefaults, "nodata"> & {
        /** Raw value that marks missing data in every source; `"nan"` stands for NaN, `null` for none. */
        nodata?: number | "nan" | null;
    };
    /** The style the model opens with (imagery): a style, or the id of a ready-made one. Default: {@link autoStyle}. */
    style?: BandStyle | string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const KNOWN = new Set(["$schema", "type", "version", "title", "description", "attribution", "reference", "sources", "defaults", "bandDescriptions",
    "combine", "style", "styles", "terrain", "period", "tileSize"]);
const INPUT_KEYS = new Set(["url", "bands", "period", "scale", "offset", "nodata", "resampling", "sign", "crsName", "lazy", "access"]);
const DEFAULTS_KEYS = new Set(["nodata", "resampling", "scale", "offset", "crsName", "sign", "access", "lazy"]);
const BAND_KEYS = new Set(["name", "band", "role", "aliases", "title", "unit", "wavelength", "dataType", "scale", "offset", "statistics"]);
const DETAIL_KEYS = new Set([...BAND_KEYS].filter((k) => k !== "name" && k !== "band"));
/** What earlier manifests could hold, and what to write now. */
const GONE: Record<string, string> = {
    dataType: 'is no longer part of the format: write "terrain": true for terrain, and nothing for imagery',
    elevation: 'is no longer part of the format: write it as "terrain": {"height": ..., "tileSize": ..., "noDataHeight": ...}',
    cacheSize: "is no longer part of the format: memory limits are given when the manifest is opened (the runtime's cache)",
    byteCacheSize: "is no longer part of the format: memory limits are given when the manifest is opened (the runtime's cache)",
    decodedBlocks: "is no longer part of the format: memory limits are given when the manifest is opened (the runtime's cache)",
    statisticsSize: "is no longer part of the format: it is given when the manifest is opened (the runtime's limits)",
    credentials: "is no longer part of the format: credentials are given when the manifest is opened (the runtime)",
};
/**
 * Checks a parsed manifest against the manifest format: `type` and `version`, unknown properties, the sources and their
 * properties, band names and locations, the data type and the positive numbers. Styles are only
 * checked for being objects: their content is checked when the model is created.
 *
 * @param value the parsed JSON
 * @returns the problems found, each with its JSON path; an empty array when the manifest is valid
 *
 * @example
 * ```ts
 * const json = ...;                        // text of a manifest, provided by the application
 * const problems = validateManifest(JSON.parse(json));
 * for (const p of problems) console.log(`${p.path || "manifest"}: ${p.message}`);
 * ```
 *
 * @category Manifests
 */
export function validateManifest(value: unknown): RiaGeoTiffProblem[] {
    const problems: RiaGeoTiffProblem[] = [];
    const add = (path: string, message: string) => problems.push({code: "manifest.invalid", path, severity: "error", message});
    if (!isObject(value)) return [{code: "manifest.invalid", path: "", severity: "error", message: "a manifest is a JSON object"}];
    if (value.type !== MANIFEST_TYPE) add("type", `must be "${MANIFEST_TYPE}"`);
    if (value.version !== 1) add("version", "must be 1");
    for (const k of Object.keys(value)) {
        if (GONE[k]) add(k, GONE[k]);
        else if (!KNOWN.has(k) && k !== "stac" && k !== "bands") add(k, "unknown property");
    }
    // Manifests of earlier versions could hold a STAC search: a manifest lists files now.
    if (value.stac !== undefined) {
        problems.push({code: "manifest.stac-unsupported", path: "stac", severity: "error",
            message: "a manifest lists its files in sources: a STAC search is no longer part of a manifest. Search the catalog in the application and save the model again (toManifest)"});
    } else if (value.sources === undefined) add("sources", "is required: the files of the model");
    if (value.sources !== undefined) {
        if (!Array.isArray(value.sources) || value.sources.length === 0) add("sources", "must be a non-empty array");
        else value.sources.forEach((input: unknown, i: number) => {
            const p = `sources[${i}]`;
            if (!isObject(input)) return add(p, "must be an object");
            for (const k of Object.keys(input)) if (!INPUT_KEYS.has(k) && k !== "extent" && k !== "resolution") add(`${p}.${k}`, "unknown property");
            if (typeof input.url !== "string" || !input.url) add(`${p}.url`, "must be a URL or a path relative to the manifest");
            if (input.bands !== undefined) {
                // The same check as for the option: one message, with the place of the problem.
                try { describedBands(input.bands, `${p}.bands`); } catch (e) {
                    const m = /^(\S+?)(?::| must)/.exec((e as Error).message);
                    add(m ? m[1] : `${p}.bands`, (e as Error).message.replace(/^\S+?:? /, ""));
                }
                if (Array.isArray(input.bands)) input.bands.forEach((b: unknown, j: number) => {
                    if (!isObject(b)) return;
                    for (const k of Object.keys(b)) if (!BAND_KEYS.has(k)) add(`${p}.bands[${j}].${k}`, "unknown property");
                    for (const k of ["wavelength", "scale", "offset"] as const) if (b[k] !== undefined && typeof b[k] !== "number") add(`${p}.bands[${j}].${k}`, "must be a number");
                    for (const k of ["title", "unit", "dataType"] as const) if (b[k] !== undefined && typeof b[k] !== "string") add(`${p}.bands[${j}].${k}`, "must be text");
                });
            }
            if (input.period !== undefined && (typeof input.period !== "string" || !PERIOD.test(input.period))) add(`${p}.period`, 'must be a label of letters, digits, - and _, such as "2024-07"');
            for (const k of ["scale", "offset"] as const) if (input[k] !== undefined && typeof input[k] !== "number") add(`${p}.${k}`, "must be a number");
            if (input.nodata !== undefined && input.nodata !== null && input.nodata !== "nan" && typeof input.nodata !== "number") add(`${p}.nodata`, 'must be a number, "nan" or null');
            if (input.resampling !== undefined && input.resampling !== "nearest" && input.resampling !== "bilinear") add(`${p}.resampling`, 'must be "nearest" or "bilinear"');
            if (input.sign !== undefined && (typeof input.sign !== "string" || !input.sign)) add(`${p}.sign`, 'must be the id of a signer, such as "planetary-computer"');
            if (input.lazy !== undefined && typeof input.lazy !== "boolean") add(`${p}.lazy`, "must be true or false");
            if (input.access !== undefined && input.access !== "none") add(`${p}.access`, 'must be "none"');
            for (const gone of ["extent", "resolution"]) {
                if (input[gone] !== undefined) add(`${p}.${gone}`, "is no longer part of the format: files are no longer opened by area. Remove it, and lazy from the tiles of a mosaic");
            }
            if (input.crsName !== undefined && (typeof input.crsName !== "string" || !input.crsName.trim())) add(`${p}.crsName`, 'must be a reference identifier such as "EPSG:2056"');
        });
    }
    if (value.bands !== undefined) add("bands", "a manifest has no bands of its own: each source lists its bands (sources[n].bands)");
    if (value.defaults !== undefined) {
        if (!isObject(value.defaults)) add("defaults", "must be an object");
        else {
            const d = value.defaults;
            for (const k of Object.keys(d)) if (!DEFAULTS_KEYS.has(k)) add(`defaults.${k}`, "unknown property");
            for (const k of ["scale", "offset"] as const) if (d[k] !== undefined && typeof d[k] !== "number") add(`defaults.${k}`, "must be a number");
            if (d.nodata !== undefined && d.nodata !== null && d.nodata !== "nan" && typeof d.nodata !== "number") add("defaults.nodata", 'must be a number, "nan" or null');
            if (d.resampling !== undefined && d.resampling !== "nearest" && d.resampling !== "bilinear") add("defaults.resampling", 'must be "nearest" or "bilinear"');
            if (d.sign !== undefined && (typeof d.sign !== "string" || !d.sign)) add("defaults.sign", 'must be the id of a signer, such as "planetary-computer"');
            if (d.lazy !== undefined && typeof d.lazy !== "boolean") add("defaults.lazy", "must be true or false");
            if (d.access !== undefined && d.access !== "none") add("defaults.access", 'must be "none"');
            if (d.crsName !== undefined && (typeof d.crsName !== "string" || !d.crsName.trim())) add("defaults.crsName", 'must be a reference identifier such as "EPSG:2056"');
        }
    }
    if (value.bandDescriptions !== undefined) {
        if (!isObject(value.bandDescriptions)) add("bandDescriptions", "must map band names to what they mean");
        else for (const [name, said] of Object.entries(value.bandDescriptions)) {
            const p = `bandDescriptions.${name}`;
            if (!isObject(said)) { add(p, "must be an object"); continue; }
            for (const k of Object.keys(said)) if (!DETAIL_KEYS.has(k)) add(`${p}.${k}`, k === "name" || k === "band" ? "is not said here: the key is the name, and a source says which band of its file it is" : "unknown property");
            for (const k of ["wavelength", "scale", "offset"] as const) if (said[k] !== undefined && typeof said[k] !== "number") add(`${p}.${k}`, "must be a number");
            for (const k of ["title", "unit", "dataType", "role"] as const) if (said[k] !== undefined && typeof said[k] !== "string") add(`${p}.${k}`, "must be text");
        }
    }
    if (value.combine !== undefined && value.combine !== "bands" && value.combine !== "mosaic" && value.combine !== "time") add("combine", 'must be "bands", "mosaic" or "time"');
    if (value.terrain !== undefined) {
        if (typeof value.terrain !== "boolean" && !isObject(value.terrain)) add("terrain", 'must be true, or an object: {"height", "tileSize", "noDataHeight"}');
        else if (isObject(value.terrain)) {
            for (const k of Object.keys(value.terrain)) if (!["height", "tileSize", "noDataHeight"].includes(k)) add(`terrain.${k}`, "unknown property");
        }
        if (value.terrain && value.style !== undefined) add("style", "a terrain manifest has no style");
    }
    if (value.style !== undefined && !isObject(value.style) && (typeof value.style !== "string" || !value.style)) add("style", "must be a style object, or the id of a ready-made style");
    if (value.styles !== undefined && !isObject(value.styles)) add("styles", "must map names to styles");
    if (value.reference !== undefined && (typeof value.reference !== "string" || !value.reference.trim())) add("reference", 'must be a reference identifier such as "EPSG:32633"');
    if (value.period !== undefined && (typeof value.period !== "string" || !PERIOD.test(value.period))) add("period", 'must be a label of letters, digits, - and _, such as "2024-07"');
    // A manifest may come from anywhere: its numbers are held to what a model can reasonably be asked for.
    if (value.tileSize !== undefined) {
        const v = value.tileSize;
        if (typeof v !== "number" || !Number.isInteger(v) || v < 16 || v > 4096) add("tileSize", "must be a whole number from 16 to 4,096");
    }
    return problems;
}

/**
 * Rejection of `GeoTiffTileSetModel.create({manifest})` and {@link readManifest} when a manifest is invalid. The message lists every
 * problem; {@link ManifestError.problems} holds them one by one.
 *
 * @category Errors
 */
export class ManifestError extends RiaGeoTiffError {
    /**
     * Creates the error.
     *
     * @param problems the problems found by {@link validateManifest}
     */
    constructor(problems: RiaGeoTiffProblem[]) {
        // One problem that is not about the manifest's content (it could not be fetched, it is not JSON) is the error.
        const single = problems.length === 1 && problems[0].code !== "manifest.invalid" && problems[0].code !== "manifest.stac-unsupported" ? problems[0] : null;
        super(single ? single.message : `Invalid manifest: ${problems.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message)).join("; ")}`, problems,
            {code: single ? single.code : "manifest.invalid", ...(single?.params ? {params: single.params} : {})});
        this.name = "ManifestError";
    }
}

/**
 * Reads and validates a manifest from a URL, a File or Blob, a JSON string or an object, without opening it: for
 * showing its title and styles first. `GeoTiffTileSetModel.create({manifest})` reads it the same way.
 *
 * A string that starts with `{` is parsed as JSON; any other string is a URL, resolved against the page location
 * in browsers and fetched with the HTTP options (or those `options.access` gives for kind `"manifest"`).
 *
 * @param source a URL (string or `URL`), a `File` / `Blob` with JSON text, a JSON string, or a parsed manifest
 * @param options HTTP options for fetching the manifest (credentials, headers, parameters), and an optional
 *   `access` hook that decides them instead. Default none.
 * @returns a promise for the validated `manifest` and, when it was fetched from a URL, its absolute URL as `base`
 *   (for relative input URLs)
 * @throws {@link ManifestError} with the `problems` when the manifest is invalid
 * @throws `Error` when the URL cannot be fetched (HTTP error status); `SyntaxError` when the text is not JSON
 *
 * @example
 * ```ts
 * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
 *
 * const map = ...;                         // your LuciadRIA WebGLMap
 * const manifestUrl = ...;                 // URL of a manifest, provided by the application
 * const {manifest, base} = await readManifest(manifestUrl);
 * console.log(manifest.title, Object.keys(manifest.styles ?? {}));
 * const model = await GeoTiffTileSetModel.create({manifest, base});
 * map.layerTree.addChild(new RasterTileSetLayer(model, {label: manifest.title ?? "Manifest"}));
 * ```
 *
 * @category Manifests
 */
export async function readManifest(source: string | URL | Blob | StackManifest, options: HttpAccessOptions & {
    /** Decides the options of the request instead, see {@link GeoTiffRuntime.access}. */
    access?: AccessHook;
    /** Called after the request (kind `"manifest"`), see {@link RiaGeoTiffRequest}. */
    onRequest?: RiaGeoTiffRequestListener;
} = {}): Promise<{
    /** The validated manifest. */
    manifest: StackManifest;
    /** Absolute URL the manifest was fetched from (the base for relative input URLs); unset otherwise. */
    base?: string;
}> {
    let value: unknown, base: string | undefined;
    if (source instanceof URL || (typeof source === "string" && !source.trimStart().startsWith("{"))) {
        base = new URL(String(source), typeof location !== "undefined" ? location.href : undefined).toString();
        let response: Response;
        try {
            response = await accessFetch(base, options.access ? await options.access(new URL(base), "manifest") : options, {}, fetch,
                {onRequest: options.onRequest, kind: "manifest"});
        } catch (e) {
            // No answer at all (the network, CORS, a refused redirect): the same code, without a status.
            throw problem("manifest.fetch-failed", `Cannot fetch manifest ${withoutQuery(String(source))}: ${(e as Error)?.message ?? String(e)}`, {}, e);
        }
        if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            throw problem("manifest.fetch-failed", `Cannot fetch manifest ${withoutQuery(String(source))}: HTTP ${response.status}`, {status: response.status});
        }
        let text: string;
        try {
            text = await readText(response, MAX_MANIFEST_BYTES, "The manifest");
        } catch (e) {
            throw problem("manifest.too-large", (e as Error).message, {}, e);
        }
        value = parse(text);
    } else if (typeof source === "string") {
        value = parse(source);
    } else if (typeof Blob !== "undefined" && source instanceof Blob) {
        if (source.size > MAX_MANIFEST_BYTES) throw problem("manifest.too-large", `The manifest is larger than ${MAX_MANIFEST_BYTES / 1048576} MiB`, {});
        value = parse(await source.text());
    } else {
        value = source;
    }
    const problems = validateManifest(value);
    if (problems.length) throw new ManifestError(problems);
    return {manifest: value as StackManifest, base};
}

/** A manifest error with one problem that is not about its content. */
function problem(code: string, message: string, params: Record<string, unknown>, cause?: unknown): ManifestError {
    const error = new ManifestError([{code, path: "", severity: "error", message, ...(Object.keys(params).length ? {params} : {})}]);
    if (cause !== undefined) error.cause = cause;
    return error;
}

function parse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch (e) {
        throw problem("manifest.not-json", `The manifest is not JSON: ${(e as Error).message}`, {}, e);
    }
}

/**
 * A source URL of a manifest as an absolute URL.
 *
 * @internal
 */
export function resolveUrl(url: string, base: string | undefined): string {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
    if (!base) throw new RangeError(`Relative URL "${url}" needs a base: open the manifest from a URL, or give base next to it ({manifest, base})`);
    return new URL(url, base).toString();
}

/**
 * What {@link toManifest} adds to a manifest, and how it writes it.
 *
 * @category Manifests
 * @since 1.2.0
 */
export interface ManifestDetails extends Pick<StackManifest, "title" | "description" | "attribution" | "styles"> {
    /**
     * Leaves out what opening the manifest finds again (the file's bands and metadata, the default style and
     * terrain options, the last period): a shorter manifest that opens the same model. Default `false`: everything
     * is written. Never written into the manifest.
     */
    compact?: boolean;
}

/**
 * The manifest of a model whose sources were opened from URLs: {@link GeoTiffTileSetModel.spec} with a manifest's
 * envelope (`type`, `version`, and the `title`, `description`, `attribution` and named `styles` given here).
 *
 * Each source gets its `url` (as given when the model was created) and its band names in file order; what all
 * sources share is written once in `defaults`, and what a band name means once in `bandDescriptions`. The current
 * style (imagery) or the terrain options are written, the period shown, `tileSize` when it was set, and
 * `reference` when the spec named one. Sources without any band in the model are left out.
 *
 * Never written: credentials, headers, parameters and everything else of the runtime; the region of
 * `computeStatistics`. URLs are written unsigned, as the sources were opened: the sources of a model opened from a
 * manifest have absolute URLs.
 *
 * **Compact** (`{compact: true}`, since 1.2.0): what opening the manifest finds again is left out, and the model
 * opens the same: the bands a file names (no `bands` given), the scale, offset and resampling a file's metadata
 * gives, the default style (or a ready-made style's id instead of the style), the default terrain options
 * (`terrain: true`), and the period when it is the last. What the application gave is always written. A plain COG
 * becomes `{type, version, sources: [{url}]}`. A compact manifest relies on the files and on this library's defaults
 * as they are when it is opened: use it to save a layer in an application; use the full manifest to share or archive
 * one, or when the files may change (a file whose band descriptions change gives other band names).
 *
 * @param model the model to describe
 * @param details `title`, `description`, `attribution` and named `styles` to add to the manifest, and `compact`.
 *   Default none.
 * @returns the manifest, ready for `JSON.stringify`
 * @throws `RangeError` when a source was not opened from a URL, or the style uses functions (a `custom` render or a
 *   function colour map)
 *
 * @example
 * ```ts
 * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
 *
 * const map = ...;                         // your LuciadRIA WebGLMap
 * const url = ...;                         // URL of a COG, provided by the application
 * const model = await GeoTiffTileSetModel.create({url});
 * map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
 * const json = JSON.stringify(toManifest(model, {title: "My view"}), null, 2);
 * const saved = JSON.stringify(toManifest(model, {compact: true}));   // {"type":…,"version":1,"sources":[{"url":…}]}
 * ```
 *
 * @category Manifests
 */
export function toManifest(model: GeoTiffTileSetModel, details: ManifestDetails = {}): StackManifest {
    const {compact, ...envelope} = details;
    return {type: MANIFEST_TYPE, version: 1, ...envelope, ...describe(model, true, compact === true)} as StackManifest;
}

/**
 * The spec of a model as it is now, for {@link GeoTiffTileSetModel.spec}: as {@link toManifest} writes it, without
 * the envelope, and with what a manifest cannot hold left in (a source's `file`, a style with functions).
 *
 * @internal
 */
export function specOfModel(model: GeoTiffTileSetModel): SourcesSpec {
    return describe(model, false) as unknown as SourcesSpec;
}

/** What a list of sources says more than once, said once: the spec's `defaults` and `bandDescriptions`. */
function saidOnce(sources: ManifestSource[]): { sources: ManifestSource[]; defaults?: StackManifest["defaults"]; bandDescriptions?: Record<string, BandDetails> } {
    if (sources.length < 2) return {sources};
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    // A value every source has, the same: a default.
    const defaults: Record<string, unknown> = {};
    for (const key of ["nodata", "resampling", "scale", "offset", "crsName", "sign", "access"] as const) {
        const first = sources[0][key];
        if (first !== undefined && sources.every((x) => same(x[key], first))) defaults[key] = first;
    }
    // What is said of a band name, the same wherever it occurs (and it occurs more than once, or says something).
    const details = new Map<string, { said: BandDetails; count: number; same: boolean }>();
    for (const x of sources) {
        for (const b of x.bands ?? []) {
            const {name, band: _band, ...said} = typeof b === "string" ? {name: b} as BandDescription : b;
            const known = details.get(name);
            if (!known) details.set(name, {said, count: 1, same: true});
            else { known.count++; if (!same(known.said, said)) known.same = false; }
        }
    }
    const catalog: Record<string, BandDetails> = {};
    for (const [name, d] of details) if (d.same && d.count > 1 && Object.keys(d.said).length) catalog[name] = d.said;
    const out = sources.map((x) => {
        const copy: Record<string, unknown> = {...x};
        for (const key of Object.keys(defaults)) delete copy[key];
        if (x.bands) {
            copy.bands = x.bands.map((b) => {
                if (typeof b === "string" || !catalog[b.name]) return b;
                return b.band !== undefined ? {name: b.name, band: b.band} : b.name;
            });
        }
        return copy as unknown as ManifestSource;
    });
    return {sources: out, ...(Object.keys(defaults).length ? {defaults: defaults as StackManifest["defaults"]} : {}),
        ...(Object.keys(catalog).length ? {bandDescriptions: catalog} : {})};
}

function describe(model: GeoTiffTileSetModel, strict: boolean, compact = false): Omit<StackManifest, "type" | "version"> {
    const opened = modelInputs(model);
    const byInput = new Map<number, { bands: { sample: number; description: BandDescription }[]; scale: number; offset: number; resampling: string }>();
    const declared = (input: number, name: string): BandDescription | undefined =>
        (opened[input]?.input.bands ?? []).map((d) => (typeof d === "string" ? {name: d} : d)).find((d) => d.name === name);
    for (const b of model.getBands()) {
        b.locations.forEach((l, i) => {
            const entry = byInput.get(l.input) ?? {bands: [], scale: i === 0 ? b.scale : 1, offset: i === 0 ? b.offset : 0, resampling: b.resampling};
            entry.bands.push({sample: l.sample, description: {name: b.name, ...(b.role ? {role: b.role} : {}), ...(b.aliases.length ? {aliases: b.aliases} : {}),
                ...(b.title ? {title: b.title} : {}), ...(b.unit ? {unit: b.unit} : {}), ...(b.wavelength !== undefined ? {wavelength: b.wavelength} : {}),
                // The data type, and a scale or offset of the band's own, only when the source declared them:
                // otherwise the file says.
                ...(declared(l.input, b.name)?.dataType ? {dataType: declared(l.input, b.name)!.dataType} : {}),
                ...(declared(l.input, b.name)?.scale !== undefined ? {scale: declared(l.input, b.name)!.scale} : {}),
                ...(declared(l.input, b.name)?.offset !== undefined ? {offset: declared(l.input, b.name)!.offset} : {})}});
            byInput.set(l.input, entry);
        });
    }
    // Names alone where that says it all; `band` only where the list does not follow the file's order.
    let reordered = false;
    const written = (list: { sample: number; description: BandDescription }[]): (string | BandDescription)[] => {
        const sorted = [...list].sort((x, y) => x.sample - y.sample);
        if (sorted.some((x, i) => x !== list[i])) reordered = true;
        const inOrder = sorted.every((x, i) => x.sample === i);
        return sorted.map((x) => {
            const d = {...x.description, ...(inOrder ? {} : {band: x.sample + 1})};
            return Object.keys(d).length === 1 ? d.name : d;
        });
    };
    // What every source says about itself, opened or not.
    const said = (input: EngineSource) => {
        const nodata = input.nodata;
        return {
            ...(input.period !== undefined ? {period: input.period} : {}),
            ...(nodata !== undefined ? {nodata: nodata !== null && Number.isNaN(nodata) ? "nan" as const : nodata} : {}),
            ...(input.crsName ? {crsName: input.crsName} : {}),
            ...(input.lazy ? {lazy: true} : {}),
            ...(input.access === "none" ? {access: "none" as const} : {}),
        };
    };
    const bySource = new Map<EngineSource, ManifestSource>();
    for (const [i, e] of byInput) {
        const {input, url, sign} = opened[i];
        if (!url && strict) throw new RangeError(`Source ${i + 1} was not opened from a URL: it cannot be written to a manifest`);
        const signer = typeof input.sign === "string" ? input.sign
            : (sign as { signer?: { id?: string } } | undefined)?.signer?.id ?? (sign as { id?: string } | undefined)?.id;
        const resampling = input.resampling ?? e.resampling;
        // The source's scale and offset as given; else what the file's own metadata gave its first band, unless the
        // bands state their own (which would then be taken for the other bands' too).
        const own = e.bands.some((b) => b.description.scale !== undefined || b.description.offset !== undefined);
        const bands = written(e.bands);
        // Compact: what the file says is not repeated: bands the file named (none given, each a bare name), and the
        // scale, offset and resampling its metadata gives (given ones are written).
        const fileNamed = compact && input.bands === undefined && bands.every((b) => typeof b === "string");
        const fromFile = !compact;
        bySource.set(input, {...(url ? {url} : {}), ...(!strict && input.file !== undefined ? {file: input.file} : {}), ...(fileNamed ? {} : {bands}),
            ...(input.scale !== undefined ? {scale: input.scale} : fromFile && e.scale !== 1 && !own ? {scale: e.scale} : {}),
            ...(input.offset !== undefined ? {offset: input.offset} : fromFile && e.offset !== 0 && !own ? {offset: e.offset} : {}),
            ...(resampling !== "bilinear" && (fromFile || input.resampling !== undefined) ? {resampling: resampling as "nearest"} : {}),
            ...(signer ? {sign: signer} : {}), ...said(input)} as unknown as ManifestSource);
    }
    // Sources that are not open yet are written as they were given: opening the manifest opens them when needed.
    const {all, pending} = modelSources(model);
    for (const input of pending) {
        if (input.url === undefined) continue;
        bySource.set(input, {url: String(input.url), ...(input.bands ? {bands: input.bands} : {}),
            ...(input.scale !== undefined ? {scale: input.scale} : {}), ...(input.offset !== undefined ? {offset: input.offset} : {}),
            ...(input.resampling && input.resampling !== "bilinear" ? {resampling: input.resampling} : {}),
            ...(typeof input.sign === "string" ? {sign: input.sign} : {}), ...said(input), lazy: true});
    }
    // In the order the model was given them: among the tiles of a mosaic, the first with data wins.
    const sources: ManifestSource[] = all.filter((input) => bySource.has(input)).map((input) => bySource.get(input)!);
    const options: EngineOptions = opened[0]?.options ?? {};
    const reference = options.referenceId ?? options.reference?.identifier;
    const defaults = modelDefaults(model);
    const periods = model.getPeriods();
    // Compact: the period is not written when it is the one opening picks (the last).
    const lastShown = compact && model.period === periods[periods.length - 1];
    const common = {...saidOnce(sources),
        ...(options.combine ? {combine: options.combine} : {}),
        ...(model.period !== null && !lastShown ? {period: model.period} : {}),
        ...(reference ? {reference} : {}),
        ...(options.tileSize !== undefined ? {tileSize: options.tileSize} : {})};
    const elevation = model.getTerrain();
    if (elevation) {
        const terrain: TerrainOptions = {height: elevation.height, tileSize: elevation.tileSize,
            ...(elevation.noDataHeight !== undefined ? {noDataHeight: elevation.noDataHeight} : {})};
        if (!compact) return {...common, terrain};
        // Compact: only the options that are not the defaults; none left: `terrain: true`.
        const differs: TerrainOptions = {
            ...(elevation.height === defaults.heightFor?.(model.period) ? {} : {height: elevation.height}),
            ...(elevation.tileSize === DEFAULT_ELEVATION_TILE_SIZE ? {} : {tileSize: elevation.tileSize}),
            ...(elevation.noDataHeight !== undefined ? {noDataHeight: elevation.noDataHeight} : {})};
        return {...common, terrain: Object.keys(differs).length ? differs : true};
    }
    const style = model.getStyle()!;
    const functions = style.render.type === "custom" || (style.render.type === "pseudocolor" && typeof style.render.colorMap === "function");
    if (functions && strict) throw new RangeError("The style uses functions: it cannot be written to a manifest");
    if (functions) return {...common, style};
    const plain = JSON.parse(JSON.stringify(style)) as BandStyle;
    if (compact) {
        // Compact: no style when it is the default (as opening finds it again); a ready-made style's id.
        // The default follows the order of the bands: only when the manifest lists them in the model's order.
        if (!reordered && defaults.styleFor && sameJson(plain, defaults.styleFor(model.period))) return common;
        const preset = STYLE_PRESETS.find((p) => sameJson(plain, presetStyle(p.id)));
        if (preset) return {...common, style: preset.id};
    }
    return {...common, style: plain};
}

/** The same JSON, whatever the order of object keys. */
function sameJson(a: unknown, b: unknown): boolean {
    const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
        : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])])) : v;
    return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

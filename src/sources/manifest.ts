/**
 * The ria-geotiff manifest: the options of `GeoTiffTileSetModel.create()` as a JSON file, ready for an application
 * to open with `GeoTiffTileSetModel.create({manifest})`. Same keys (`sources`, `bands`, `style`, `dataType`, `tileSize`, ...), plus what
 * only a file needs: `type` and `version`, a title and description, named `styles`, URLs relative to the file, and
 * JSON stand-ins for what JSON cannot hold (`"sign": "planetary-computer"` for a signing function, `"nodata": "nan"`
 * for NaN, `"dataType": "elevation"` for `RasterDataType.ELEVATION`).
 *
 * Instead of `sources`, a manifest may give a `stac` source: item URLs, or a catalog and a selection.
 * Specification: docs/manifest.md. JSON Schema: schema/ria-geotiff-stack-1.schema.json.
 */
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import type {GeoTiffSource, CreateModelOptions, ElevationOptions, GeoTiffTileSetModel, ResolvedSource} from "../GeoTiffTileSetModel.js";
import {modelInputs, modelSources} from "../GeoTiffTileSetModel.js";
import type {HttpAccessOptions} from "../fileutils.js";
import {accessFetch, discoveredInputs, originOf, type AccessHook, type RiaGeoTiffRequest, type RiaGeoTiffRequestListener} from "../http.js";
import {RiaGeoTiffError, type RiaGeoTiffProblem} from "../errors.js";
import {resolveReference} from "../shared.js";
import type {BandStyle} from "../rs/style.js";
import {describedBands, PERIOD, type BandDescription} from "../bands.js";
import type {Bbox, GeoJsonArea} from "../stac/json.js";
import type {Period} from "../stac/select.js";

/** The value of the `type` property of every manifest: `"ria-geotiff/stack"`.
 *
 * @category Manifests */
export const MANIFEST_TYPE = "ria-geotiff/stack";

/** A {@link GeoTiffSource} in JSON: `url` may be relative to the manifest; `sign` and `nodata: "nan"` stand in for non-JSON values.
 *
 * @category Manifests */
export interface ManifestSource extends Omit<GeoTiffSource, "url" | "file" | "sign" | "nodata" | "access"> {
    /** `"none"`: the credentials, headers and parameters given when the manifest is opened are not sent to this URL. */
    access?: "none";
    /** URL of the COG: absolute, or relative to the manifest (or to the `base` option). */
    url: string;
    /** Raw value that marks missing data; `"nan"` stands for NaN, `null` for none. Default: the file's GDAL_NODATA tag. */
    nodata?: number | "nan" | null;
    /** The `id` of the signer that signs the URL (`"planetary-computer"`): one of the `signers` given when the manifest is opened. */
    sign?: string;
}

/**
 * A STAC source in JSON: item URLs (relative to the manifest or absolute), or a catalog URL and a selection. The
 * JSON form of {@link StacModelSource}.
 *
 * @category Manifests
 */
export interface ManifestStacSource {
    /** URLs of STAC items (instead of `catalog`), fetched when the manifest is opened. */
    items?: string[];
    /** The period that groups items: items of one period are a mosaic, several periods a time series. Default `"day"`. */
    per?: Period;
    /** Asset keys to use. Default: the assets the style reads. */
    assets?: string[];
    /** Band names: EO common names (default) or asset keys. */
    naming?: "common-name" | "asset-key";
    /** Band names per asset key, overriding the catalog's (`{"visual": ["red", "green", "blue"]}`). */
    bandNames?: Record<string, string | string[]>;
    /** Resampling per asset key, overriding the metadata-based choice. */
    resampling?: Record<string, "nearest" | "bilinear">;
    /** URL of a STAC API to search (instead of `items`). */
    catalog?: string;
    /** Id of the collection to search (with `catalog`). */
    collection?: string;
    /** Area of interest: a `[west, south, east, north]` bounding box in longitude/latitude, or a GeoJSON (Multi)Polygon. */
    area?: Bbox | GeoJsonArea;
    /** Date or period of the items: a STAC datetime string, or `[start, end]` with null for an open end. */
    datetime?: string | [string | null, string | null];
    /** Filters on item properties, per property a comparison such as `{"lt": 20}` (`eq`, `lt`, `in`, `between`, ...). */
    where?: Record<string, Record<string, unknown>>;
    /** Maximum cloud cover in percent (a shorthand for a `where` on `eo:cloud_cover`). */
    maxCloud?: number;
    /** Band roles the collection must offer (`["red", "nir"]`), checked before the search. */
    bands?: string[];
    /** Stop the search after this many items. Default 300. */
    maxItems?: number;
    /** Which of the items found are used: the `Pick` of `StacClient.select`. */
    pick?: {
        /** Items whose footprint contains the whole area ("full", default with an area), or the best covering ones. */
        coverage?: "full" | "best";
        /** Default least-cloud (then newest). `closestTo` takes a "MM-DD" day of the year (the season) or a date. */
        rank?: "least-cloud" | "newest" | "oldest" | {
            /** A "MM-DD" day of the year (the season) or a date: items closest to it rank first. */
            closestTo: string;
        };
        /** Items per period: a time series with bands named `${band}_${period}`. */
        per?: Period;
        /** Keep only items of these months (1–12), e.g. a dry season. */
        months?: number[];
    };
}

/** Model options that a manifest may set (the JSON ones of {@link CreateModelOptions}). */
// Headers and parameters (secrets) are never part of a manifest: they are passed when opening it.
const MODEL_OPTIONS = ["tileSize", "cacheSize", "byteCacheSize", "statisticsSize", "decodedBlocks", "credentials", "elevation", "period"] as const;

/**
 * A ria-geotiff manifest (`"type": "ria-geotiff/stack"`, version 1): the JSON form of {@link CreateModelOptions}.
 * It also holds the JSON model options `tileSize`, `cacheSize`, `byteCacheSize`, `statisticsSize`, `decodedBlocks`,
 * `credentials` (a mode, not a secret), `period` (the period shown first) and
 * `elevation`, documented on {@link CreateModelOptions}, and `reference` as an identifier. `requestHeaders` and `requestParameters` are never in a manifest: secrets are
 * passed when opening it.
 *
 * Give either `sources` or `stac`, not both.
 *
 * @category Manifests
 */
export interface StackManifest extends Partial<Pick<CreateModelOptions, typeof MODEL_OPTIONS[number]>> {
    /** URL of the JSON Schema, for editors. Not used when opening. */
    $schema?: string;
    /** Always {@link MANIFEST_TYPE}. */
    type: typeof MANIFEST_TYPE;
    /** Version of the manifest format: 1. */
    version: 1;
    /** Title of the data, for display. */
    title?: string;
    /** Description of the data, for display. */
    description?: string;
    /** Attribution or copyright notice of the data, for display. */
    attribution?: string;
    /** `"image"` (default) or `"elevation"`: the {@link CreateModelOptions.dataType}. */
    dataType?: "image" | "elevation";
    /**
     * The {@link CreateModelOptions.reference} as a LuciadRIA reference identifier (`"EPSG:32633"`, `"CRS:1"` for
     * pixel coordinates), resolved with `getReference` when the manifest is opened. Default: the files' own
     * reference.
     */
    reference?: string;
    /** The COGs that provide the bands (instead of `stac`). */
    sources?: ManifestSource[];
    /** STAC items, or a STAC search, that give the sources when the manifest is opened (instead of `sources`). */
    stac?: ManifestStacSource;
    /** The style the model opens with (imagery). Default: {@link autoStyle}. */
    style?: BandStyle;
    /** Further named styles, for a style picker. */
    styles?: Record<string, BandStyle>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const KNOWN = new Set(["$schema", "type", "version", "title", "description", "attribution", "dataType", "reference", "sources", "stac", "style",
    "styles", "bands", ...MODEL_OPTIONS]);
const INPUT_KEYS = new Set(["url", "bands", "period", "scale", "offset", "nodata", "resampling", "sign", "crsName", "lazy", "extent", "resolution", "access"]);
const BAND_KEYS = new Set(["name", "band", "role", "aliases", "title", "unit", "wavelength", "dataType", "scale", "offset", "statistics"]);
const STAC_KEYS = new Set(["items", "per", "assets", "naming", "bandNames", "resampling", "catalog", "collection", "area", "datetime",
    "where", "maxCloud", "bands", "maxItems", "pick"]);

/**
 * Checks a parsed manifest against the manifest format: `type` and `version`, unknown properties, either `sources`
 * or `stac`, input properties, band names and locations, the data type and the positive numbers. Styles are only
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
    for (const k of Object.keys(value)) if (!KNOWN.has(k)) add(k, "unknown property");
    if ((value.sources === undefined) === (value.stac === undefined)) add("", "give either sources or stac");
    if (value.sources !== undefined) {
        if (!Array.isArray(value.sources) || value.sources.length === 0) add("sources", "must be a non-empty array");
        else value.sources.forEach((input: unknown, i: number) => {
            const p = `sources[${i}]`;
            if (!isObject(input)) return add(p, "must be an object");
            for (const k of Object.keys(input)) if (!INPUT_KEYS.has(k)) add(`${p}.${k}`, "unknown property");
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
            if (input.extent !== undefined && !(Array.isArray(input.extent) && input.extent.length === 4 && input.extent.every((v) => typeof v === "number"))) add(`${p}.extent`, "must be [minX, minY, maxX, maxY]");
            if (input.resolution !== undefined && typeof input.resolution !== "number" && !(Array.isArray(input.resolution) && input.resolution.length === 2)) add(`${p}.resolution`, "must be a pixel size or [x, y]");
            if (input.crsName !== undefined && (typeof input.crsName !== "string" || !input.crsName.trim())) add(`${p}.crsName`, 'must be a reference identifier such as "EPSG:2056"');
        });
    }
    if (value.stac !== undefined) {
        const s = value.stac;
        if (!isObject(s)) add("stac", "must be an object");
        else {
            for (const k of Object.keys(s)) if (!STAC_KEYS.has(k)) add(`stac.${k}`, "unknown property");
            if ((s.items === undefined) === (s.catalog === undefined)) add("stac", "give either items or catalog");
            if (s.items !== undefined && (!Array.isArray(s.items) || s.items.length === 0 || s.items.some((u) => typeof u !== "string"))) {
                add("stac.items", "must be a non-empty list of item URLs");
            }
            if (s.catalog !== undefined) {
                if (typeof s.catalog !== "string") add("stac.catalog", "must be the URL of a STAC API");
                if (typeof s.collection !== "string") add("stac.collection", "must be a collection id");
            }
            if (s.bands !== undefined && (!Array.isArray(s.bands) || s.bands.some((b) => typeof b !== "string"))) add("stac.bands", "must be a list of band names");
        }
    }
    if (value.bands !== undefined) add("bands", "a manifest has no bands of its own: each source lists its bands (sources[n].bands)");
    if (value.dataType !== undefined && value.dataType !== "image" && value.dataType !== "elevation") add("dataType", 'must be "image" or "elevation"');
    if (value.elevation !== undefined && !isObject(value.elevation)) add("elevation", "must be an object");
    if (value.dataType === "elevation" && value.style !== undefined) add("style", "an elevation manifest has no style");
    if (value.style !== undefined && !isObject(value.style)) add("style", "must be a style object");
    if (value.styles !== undefined && !isObject(value.styles)) add("styles", "must map names to styles");
    if (value.reference !== undefined && (typeof value.reference !== "string" || !value.reference.trim())) add("reference", 'must be a reference identifier such as "EPSG:32633"');
    for (const k of ["tileSize", "cacheSize", "byteCacheSize", "statisticsSize", "decodedBlocks"] as const) {
        if (value[k] !== undefined && (typeof value[k] !== "number" || !((value[k] as number) > 0))) add(k, "must be a positive number");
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
    constructor(
        problems: RiaGeoTiffProblem[]) {
        super(`Invalid manifest: ${problems.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message)).join("; ")}`, problems, {code: "manifest.invalid"});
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
    /** Decides the options of the request instead, see {@link CreateModelOptions.access}. */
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
        const response = await accessFetch(base, options.access ? options.access(new URL(base), "manifest") : options, {}, fetch,
            {onRequest: options.onRequest, kind: "manifest"});
        if (!response.ok) throw new Error(`Cannot fetch manifest ${String(source)}: HTTP ${response.status}`);
        value = await response.json();
    } else if (typeof source === "string") {
        value = JSON.parse(source);
    } else if (typeof Blob !== "undefined" && source instanceof Blob) {
        value = JSON.parse(await source.text());
    } else {
        value = source;
    }
    const problems = validateManifest(value);
    if (problems.length) throw new ManifestError(problems);
    return {manifest: value as StackManifest, base};
}

/**
 * The create options a manifest stands for (its source and JSON options).
 *
 * @internal
 *
 * @category Manifests
 */
export async function manifestToOptions(manifest: StackManifest, base: string | undefined,
    resolve: ((url: string) => ResolvedSource | Promise<ResolvedSource>) | undefined): Promise<Partial<CreateModelOptions>> {
    const out: Record<string, unknown> = {};
    for (const k of MODEL_OPTIONS) if (manifest[k] !== undefined) out[k] = manifest[k];
    if (manifest.dataType === "elevation") out.dataType = RasterDataType.ELEVATION;
    if (manifest.reference !== undefined) out.reference = resolveReference(manifest.reference);
    if (manifest.style !== undefined) out.style = manifest.style;
    if (manifest.sources) {
        const sources: GeoTiffSource[] = [];
        // Listed files get the model's credentials, headers and parameters only on the manifest's own origin.
        const origin = base ? originOf(base) : null;
        for (const entry of manifest.sources) {
            const {url, sign, nodata, ...rest} = entry;
            const target = resolve ? await resolve(url) : resolveUrl(url, base);
            const isUrl = typeof target === "string" || target instanceof URL;
            const input: GeoTiffSource = {
                ...rest,
                ...(isUrl ? {url: String(target)} : {url, file: target}),
                ...(nodata === undefined ? {} : {nodata: nodata === "nan" ? Number.NaN : nodata}),
                // A signer is named by its id: the `signers` given when the manifest is opened hold it.
                ...(sign ? {sign} : {}),
            };
            if (!resolve) discoveredInputs.set(input, {kind: "file", origin});
            sources.push(input);
        }
        out.sources = sources;
    }
    if (manifest.stac) {
        const s = manifest.stac;
        out.stac = s.items ? {...s, items: s.items.map((u) => resolveUrl(u, base))} : s;
    }
    return out as Partial<CreateModelOptions>;
}

function resolveUrl(url: string, base: string | undefined): string {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
    if (!base) throw new Error(`Relative URL "${url}" needs a base: open the manifest from a URL or pass options.base`);
    return new URL(url, base).toString();
}

/**
 * The manifest of a model whose sources were opened from URLs: each input with its band names in file order, and
 * the current style (imagery) or the data type and elevation options (terrain). Throws when an input has no URL
 * (opened from a File or ArrayBuffer only) or the style uses functions.
 *
 * Each input gets its `url` (as given when the model was created), its band names (a string for a single band;
 * mosaic bands appear in each of their sources), and `scale`, `offset` and `resampling` when they differ from 1, 0
 * and bilinear, `nodata` when it was given for the input (NaN as `"nan"`), and `sign: "planetary-computer"` when
 * the input is signed by the Planetary Computer signer, and `crsName` when the input has one (a STAC asset's
 * `proj:code`, so that a file without an EPSG reference reopens). Inputs without any band in the model are left out. The
 * model's `tileSize` is written when it was set, and `reference` (its identifier) when the model was opened with
 * `options.reference`, so that the manifest reopens in that reference.
 *
 * Not written: `requestHeaders`, `requestParameters` and `credentials`; `cacheSize`, `byteCacheSize`,
 * `statisticsSize` and `decodedBlocks`; function options (`signers`, `sign` functions (a signer named by its id is written), `rewriteUrl`,
 * `resolve`, `access`, `onReadError`, `pool`); the region of `computeStatistics`. A STAC source is written as its
 * asset sources (unsigned URLs), not as items or a selection. URLs are written as the sources were opened: the
 * sources of a model opened from a manifest have absolute URLs.
 *
 * @param model the model to describe
 * @param details `title`, `description`, `attribution` and named `styles` to add to the manifest. Default none.
 * @returns the manifest, ready for `JSON.stringify`
 * @throws `Error` when an input was not opened from a URL, or the style uses functions (a `custom` render or a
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
 * ```
 *
 * @category Manifests
 */
export function toManifest(model: GeoTiffTileSetModel, details: Pick<StackManifest, "title" | "description" | "attribution" | "styles"> = {}): StackManifest {
    const opened = modelInputs(model);
    const byInput = new Map<number, { bands: { sample: number; description: BandDescription }[]; scale: number; offset: number; resampling: string }>();
    const declared = (input: number, name: string): BandDescription | undefined =>
        (opened[input]?.input.bands ?? []).map((d) => (typeof d === "string" ? {name: d} : d)).find((d) => d.name === name);
    for (const b of model.getBands()) {
        b.locations.forEach((l, i) => {
            const entry = byInput.get(l.input) ?? {bands: [], scale: i === 0 ? b.scale : 1, offset: i === 0 ? b.offset : 0, resampling: b.resampling};
            entry.bands.push({sample: l.sample, description: {name: b.name, ...(b.role ? {role: b.role} : {}), ...(b.aliases.length ? {aliases: b.aliases} : {}),
                ...(b.title ? {title: b.title} : {}), ...(b.unit ? {unit: b.unit} : {}), ...(b.wavelength !== undefined ? {wavelength: b.wavelength} : {}),
                // The data type only when the source declared it: otherwise the file says.
                ...(declared(l.input, b.name)?.dataType ? {dataType: declared(l.input, b.name)!.dataType} : {})}});
            byInput.set(l.input, entry);
        });
    }
    // Names alone where that says it all; `band` only where the list does not follow the file's order.
    const written = (list: { sample: number; description: BandDescription }[]): (string | BandDescription)[] => {
        const sorted = [...list].sort((x, y) => x.sample - y.sample);
        const inOrder = sorted.every((x, i) => x.sample === i);
        return sorted.map((x) => {
            const d = {...x.description, ...(inOrder ? {} : {band: x.sample + 1})};
            return Object.keys(d).length === 1 ? d.name : d;
        });
    };
    // What every source says about itself, opened or not.
    const said = (input: GeoTiffSource) => {
        const nodata = input.nodata;
        return {
            ...(input.period !== undefined ? {period: input.period} : {}),
            ...(nodata !== undefined ? {nodata: nodata !== null && Number.isNaN(nodata) ? "nan" as const : nodata} : {}),
            ...(input.crsName ? {crsName: input.crsName} : {}),
            ...(input.lazy ? {lazy: true} : {}), ...(input.extent ? {extent: input.extent} : {}), ...(input.resolution !== undefined ? {resolution: input.resolution} : {}),
            ...(input.access === "none" ? {access: "none" as const} : {}),
        };
    };
    const bySource = new Map<GeoTiffSource, ManifestSource>();
    for (const [i, e] of byInput) {
        const {input, url, sign} = opened[i];
        if (!url) throw new Error(`Source ${i + 1} was not opened from a URL: it cannot be written to a manifest`);
        const signer = typeof input.sign === "string" ? input.sign
            : (sign as { signer?: { id?: string } } | undefined)?.signer?.id ?? (sign as { id?: string } | undefined)?.id;
        const resampling = input.resampling ?? e.resampling;
        bySource.set(input, {url, bands: written(e.bands),
            ...(input.scale !== undefined ? {scale: input.scale} : e.scale !== 1 ? {scale: e.scale} : {}),
            ...(input.offset !== undefined ? {offset: input.offset} : e.offset !== 0 ? {offset: e.offset} : {}),
            ...(resampling !== "bilinear" ? {resampling: resampling as "nearest"} : {}),
            ...(signer ? {sign: signer} : {}), ...said(input)});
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
    const options = opened[0]?.options ?? {};
    const common = {type: MANIFEST_TYPE as typeof MANIFEST_TYPE, version: 1 as const, ...details, sources,
        ...(model.period !== null ? {period: model.period} : {}),
        ...(options.reference?.identifier ? {reference: options.reference.identifier} : {}),
        ...(options.tileSize !== undefined ? {tileSize: options.tileSize} : {})};
    const elevation = model.getElevation();
    if (elevation) {
        const e: ElevationOptions = {height: elevation.height, tileSize: elevation.tileSize,
            ...(elevation.noDataHeight !== undefined ? {noDataHeight: elevation.noDataHeight} : {})};
        return {...common, dataType: "elevation", elevation: e};
    }
    const style = model.getStyle()!;
    if (style.render.type === "custom" || (style.render.type === "pseudocolor" && typeof style.render.colorMap === "function")) {
        throw new Error("The style uses functions: it cannot be written to a manifest");
    }
    return {...common, style: JSON.parse(JSON.stringify(style)) as BandStyle};
}

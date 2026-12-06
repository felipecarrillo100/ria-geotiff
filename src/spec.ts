/**
 * The input of {@link GeoTiffTileSetModel.create}: a **spec** that says what the data is (plain JSON, the same thing
 * a manifest holds) and a **runtime** that says how to run it (functions, listeners, secrets, tuning).
 */
import type {GeoTIFF, Pool} from "geotiff";
import type {BandDescription} from "./bands.js";
import type {GeoTiffReadErrorListener} from "./errors.js";
import type {HttpAccessOptions} from "./fileutils.js";
import type {GeoTiffTileSetModel, Resampling} from "./GeoTiffTileSetModel.js";
import type {AccessHook, RiaGeoTiffRequestListener} from "./http.js";
import type {BandStyle} from "./rs/style.js";
import type {UrlSigner} from "./signers.js";
import type {StackManifest} from "./sources/manifest.js";

/**
 * One GeoTIFF of a model: a single-band file (one Sentinel-2 band), a multiband file whose bands get names, or one
 * tile of a mosaic. Give `url` or `file`. Everything else is optional, and what is true for every source of a list
 * is said once in {@link SourcesSpec.defaults}.
 *
 * `credentials`, `requestHeaders` and `requestParameters` override the runtime's for this source; they are sent
 * only to the origin of its `url`, and are never written to a manifest or to {@link GeoTiffTileSetModel.spec}.
 *
 * @category Input
 */
export interface GeoTiffSource extends HttpAccessOptions {
    /**
     * URL of a Cloud Optimized GeoTIFF, streamed with range requests. With `file` as well, the URL only says where
     * the file came from (for read error reports, manifests and the `.prj` lookup) and is not opened.
     */
    url?: string | URL;
    /**
     * The GeoTIFF from memory: a `File` or `Blob` (an `<input type="file">`), an `ArrayBuffer` with the whole
     * file, or a `GeoTIFF` already opened with geotiff.js. Used instead of `url`. No `.prj` file is looked up for a
     * file without a `url`: give `reference` in the spec when the file declares no EPSG reference.
     */
    file?: Blob | ArrayBuffer | GeoTIFF;
    /**
     * The bands of the file: a name for each, in file order (`["red", "green", "blue", "nir"]`), or descriptions
     * for those that have more to say (`[{name: "B08", role: "nir", band: 4}]`, see {@link BandDescription}). A band
     * of the file that is not listed does not exist in the model and is never read. What a name means (role, scale,
     * unit) can be said once for all sources in {@link SourcesSpec.bandDescriptions}.
     *
     * The same name in several sources makes a **mosaic** of that band (the first source with data at a pixel
     * wins); with different `period`s, the band over time. Say which you mean with {@link SourcesSpec.combine}.
     *
     * Default: `red`, `green`, `blue` (and `alpha`) for an 8-bit colour image, else the file's GDAL band
     * descriptions when they are all valid, unique identifiers (such as `Jan`..`Dec`), else `b1`..`bN`. For terrain
     * from single-band sources without `bands`, the band is called `elevation`.
     */
    bands?: (string | BandDescription)[];
    /**
     * The period the file belongs to, for a time series: any label of letters, digits, `-` and `_`
     * (`"2024"`, `"2024-07"`, `"2024-Q3"`, `"2024-07-15"`). Sources of the same band names and different periods
     * are those bands over time: a style that says `red` shows the model's current period
     * ({@link GeoTiffTileSetModel.setPeriod}), and `red@2024_07` names one period. Sources without a period belong
     * to every period.
     */
    period?: string;
    /**
     * Scale of `value = raw * scale + offset`, applied to every band of the file before styling, statistics and
     * heights. Default: the file's GDAL scale tag of each band, else 1.
     */
    scale?: number;
    /** Offset of `value = raw * scale + offset`. Default: the file's GDAL offset tag of each band, else 0. */
    offset?: number;
    /**
     * Raw value (before scale and offset) that marks missing data. `null` means the file has no nodata value, even
     * when it declares one. Leave it out to use the file's GDAL_NODATA tag. NaN is always missing data, and so are
     * pixels hidden by the file's internal mask. `"nan"` stands for NaN where the spec is JSON, which cannot hold
     * it: {@link GeoTiffTileSetModel.spec} and manifests write it so.
     */
    nodata?: number | "nan" | null;
    /**
     * Resampling of imagery where the file is coarser than the tiles or not aligned with them, see
     * {@link Resampling}. Default: `"nearest"` for classes (a file with a colour table, a band drawn with a class
     * table or tested by a mask rule), where a value between two classes would be a class that is not in the data;
     * `"bilinear"` otherwise. Ignored by terrain.
     */
    resampling?: Resampling;
    /**
     * The `id` of the signer ({@link GeoTiffRuntime.signers}) that signs the URL, for storage whose URLs need a token
     * that expires. The signer must sign for the URL's host, see {@link UrlSigner}. Default: the first signer that
     * matches the URL, if any. Not used with `file`.
     */
    sign?: string;
    /**
     * Opens the file later, when a style (or a height, or `getValuesAt`) first reads one of its bands, instead of
     * when the model is created. For the files of bands the first style does not show. Needs `bands` (their names
     * cannot come from a file that is not open). At least one source must not be lazy. The tiles of a mosaic are not
     * for `lazy`: the model needs every one of them to know what it covers.
     */
    lazy?: boolean;
    /**
     * `"none"`: nothing of the runtime's `credentials`, `requestHeaders` and `requestParameters` goes to this URL,
     * nor this source's own. For a URL that was discovered (a file a catalog lists), which must not receive the
     * catalog's token. To decide per request, use {@link GeoTiffRuntime.access}.
     */
    access?: "none";
    /**
     * Identifier of the file's coordinate reference (`"EPSG:2056"`), used when the file itself declares no EPSG
     * reference. The file's own EPSG reference always wins; this comes before the `.prj` lookup. A catalog usually
     * states it (STAC's `proj:code`). It is not a reprojection: the georeferencing must be in it.
     */
    crsName?: string;
}

/**
 * What is true for every source of a list unless the source says otherwise: {@link SourcesSpec.defaults}. Each
 * field means what it means on a {@link GeoTiffSource}.
 *
 * @category Input
 */
export type SourceDefaults = Pick<GeoTiffSource, "nodata" | "resampling" | "scale" | "offset" | "crsName" | "sign" | "access" | "lazy">;

/**
 * What a band name means, said once for every source that has a band of that name:
 * {@link SourcesSpec.bandDescriptions}. A {@link BandDescription} without its `name` (the key says it) and its
 * `band` (the place in a file is the source's to say).
 *
 * @category Input
 */
export type BandDetails = Omit<BandDescription, "name" | "band">;

/**
 * How terrain is made of the data: {@link SpecOptions.terrain}.
 *
 * @category Input
 */
export interface TerrainOptions {
    /**
     * Which values are the heights: a band name (`"dem_2024"`), or an expression over the bands
     * (`"where(isnan(lidar), national, lidar)"`). Required when the model has several bands; with one band, that
     * band is the height.
     *
     * LuciadRIA expects metres. The values are used as stored, after the source's `scale` and `offset`: nothing is
     * converted, so a DEM in feet needs `scale: 0.3048` on its source. Where the result is NaN there is no data.
     */
    height?: string;
    /**
     * Number of samples along each side of a terrain tile, an integer of at least 2. Default 64, as in
     * LuciadFusion. The spec's `tileSize` does not apply to terrain.
     */
    tileSize?: number;
    /**
     * Height, in metres, given to LuciadRIA where there is no data. By default missing samples are delivered as no
     * data, and LuciadRIA treats them as missing. Set a finite number to deliver that height instead.
     */
    noDataHeight?: number;
}

/**
 * What every spec may say, whatever its source.
 *
 * @category Input
 */
export interface SpecOptions {
    /** The period shown first, for a time series (see {@link GeoTiffSource.period}). Default: the last period. */
    period?: string;
    /**
     * Imagery: the style; the id of a ready-made one (`"true-color"`, `"ndvi"`, see `ria-geotiff/presets`); or a
     * function that receives the band names and returns the style. Default: a single-band palette file gets its
     * colour table, every other model {@link autoStyle} of the bands that are opened at once. A style that reads
     * bands of `lazy` sources opens them. Not with `terrain`.
     */
    style?: BandStyle | string | ((bandNames: string[]) => BandStyle);
    /**
     * Makes the model terrain (heights in metres) instead of imagery: `true`, or how the heights are made (see
     * {@link TerrainOptions}). LuciadRIA fixes the kind of a model when it is created: use
     * {@link GeoTiffTileSetModel.toTerrain} and {@link GeoTiffTileSetModel.toImagery} for a twin of the other kind.
     */
    terrain?: boolean | TerrainOptions;
    /**
     * Identifier of the coordinate reference of every source (`"EPSG:32633"`), overriding what the files declare
     * (they are then not checked for a common reference, and no `.prj` file is requested). The sources'
     * georeferencing is still used for their position, so it must be in this reference: no reprojection happens.
     * `"CRS:1"` is for a file without georeferencing, in pixel coordinates. Default: the files' EPSG reference, else
     * for a URL the reference of a `.prj` file next to it.
     */
    reference?: string;
    /**
     * Imagery: tile width and height in pixels, an integer from 16 to 4096. Default 256; normally 256 or 512.
     * Terrain uses {@link TerrainOptions.tileSize} instead.
     */
    tileSize?: number;
}

/**
 * A spec of one GeoTIFF by URL: `{url}`.
 *
 * @category Input
 */
export interface UrlSpec extends SpecOptions {
    /** The URL of a Cloud Optimized GeoTIFF, streamed with range requests. */
    url: string | URL;
    /** The bands of the file: names in file order, or descriptions, exactly as {@link GeoTiffSource.bands}. */
    bands?: (string | BandDescription)[];
    /** Not with `url`. */
    file?: never;
    /** Not with `url`. */
    sources?: never;
    /** Not with `url`. */
    manifest?: never;
}

/**
 * A spec of one GeoTIFF from memory: `{file}`.
 *
 * @category Input
 */
export interface FileSpec extends SpecOptions {
    /** A `File`, `Blob`, `ArrayBuffer` or opened `GeoTIFF`. */
    file: Blob | ArrayBuffer | GeoTIFF;
    /** The bands of the file: names in file order, or descriptions, exactly as {@link GeoTiffSource.bands}. */
    bands?: (string | BandDescription)[];
    /** Not with `file`. */
    url?: never;
    /** Not with `file`. */
    sources?: never;
    /** Not with `file`. */
    manifest?: never;
}

/**
 * A spec of several GeoTIFFs: bands in separate files, a mosaic of tiles, a time series, or a mix. This is also
 * what a manifest holds (see {@link StackManifest}), so a parsed manifest can be given as it is.
 *
 * @category Input
 */
export interface SourcesSpec extends SpecOptions {
    /**
     * The files. Their order is the priority in a mosaic: the first source with data at a pixel wins.
     */
    sources: GeoTiffSource[];
    /**
     * What is true for every source that does not say otherwise: `nodata`, `resampling`, `scale`, `offset`,
     * `crsName`, `sign`, `access`, `lazy`. `defaults: {access: "none"}` is how a list of discovered URLs is kept
     * away from the application's credentials in one line.
     */
    defaults?: SourceDefaults;
    /**
     * What each band name means, said once: role, aliases, title, unit, wavelength, data type, scale, offset,
     * statistics. Applied to every band of that name, in every source; what a source says about its own band wins.
     *
     * @example
     * ```ts
     * const spec: SourcesSpec = {
     *     sources: [{url: redUrl, bands: ["B04"]}, {url: nirUrl, bands: ["B08"]}],
     *     bandDescriptions: {B04: {role: "red", scale: 0.0001}, B08: {role: "nir", scale: 0.0001}},
     * };
     * ```
     */
    bandDescriptions?: Record<string, BandDetails>;
    /**
     * What the sources are to each other, stated: `"bands"` (each band name in one source, no periods),
     * `"mosaic"` (bands that are in several sources, side by side, no periods), `"time"` (every source has its
     * period, and there are at least two). Optional: without
     * it the sources are combined by their names and periods as {@link GeoTiffSource.bands} describes. With it, a
     * list that is something else is refused, with a message that says what was found: two dates without `period`
     * are then not silently one mosaic.
     */
    combine?: "bands" | "mosaic" | "time";
    /** In a manifest: `"ria-geotiff/stack"`. Not used when the spec is opened. */
    type?: string;
    /** In a manifest: the version of the format, 1. Not used when the spec is opened. */
    version?: number;
    /** In a manifest: the URL of its JSON Schema, for editors. */
    $schema?: string;
    /** A title of the data, for display. Not used when the spec is opened. */
    title?: string;
    /** A description of the data, for display. Not used when the spec is opened. */
    description?: string;
    /** An attribution or copyright notice of the data, for display. Not used when the spec is opened. */
    attribution?: string;
    /** Further named styles, for a style picker. Not used when the spec is opened. */
    styles?: Record<string, BandStyle>;
    /** Not with `sources`: each source has its own. */
    bands?: never;
    /** Not with `sources`. */
    url?: never;
    /** Not with `sources`. */
    file?: never;
    /** Not with `sources`. */
    manifest?: never;
}

/**
 * A spec that names a manifest to read: `{manifest: url}`.
 *
 * @category Input
 */
export interface ManifestSpec extends SpecOptions {
    /**
     * The manifest: its URL, a `File` or `Blob`, JSON text, or a parsed manifest. What the spec says next to it
     * (`style`, `period`, `terrain`, `tileSize`, `reference`) overrides the manifest's. Given this way, the URLs of
     * its sources may be relative (to the manifest's own URL, or to `base`) and pass through the runtime's
     * `resolve`. A parsed manifest whose URLs are absolute is also a {@link SourcesSpec}, and can be the spec itself.
     */
    manifest: string | URL | Blob | StackManifest;
    /** Base URL for relative source URLs. Default: the manifest's own URL when opened from one. */
    base?: string;
    /** Not with `manifest`. */
    bands?: never;
    /** Not with `manifest`. */
    url?: never;
    /** Not with `manifest`. */
    file?: never;
    /** Not with `manifest`. */
    sources?: never;
}

/**
 * What {@link GeoTiffTileSetModel.create} opens: exactly one of `url`, `file`, `sources` and `manifest`, and what
 * every spec may say ({@link SpecOptions}). Plain JSON, except a `file` and a style with functions.
 *
 * @category Input
 */
export type GeoTiffSpec = UrlSpec | FileSpec | SourcesSpec | ManifestSpec;

/**
 * A value of {@link GeoTiffRuntime.resolve}: a URL, or the file itself.
 *
 * @category Input
 */
export type ResolvedSource = string | URL | Blob | ArrayBuffer | GeoTIFF;

/**
 * Memory limits of a model: {@link GeoTiffRuntime.cache}.
 *
 * @category Input
 */
export interface CacheLimits {
    /**
     * The decoded tile cache, in MiB. Default 256. It holds the band values of rendered tiles (256 KiB per band per
     * 256 px tile), so restyling needs no reads. Shared with twins; the least recently used tiles go first.
     */
    tiles?: number;
    /**
     * The fetched-bytes cache of each source, in MiB: the raw bytes of range requests, kept in 64 KiB blocks so
     * that reading a block again costs a decode, not a request. Default 16. Each source has its own, so a model
     * can hold up to this many MiB times its sources: lower it for large mosaics.
     */
    bytes?: number;
    /**
     * The number of decoded file blocks kept, shared by all sources of the model and its twins. Default 96.
     * Neighbouring tiles reuse a decoded block instead of decoding it again.
     */
    blocks?: number;
    /**
     * The largest amount of decoded file blocks kept, in MiB. Default 128. The blocks of a COG are small, so
     * `blocks` decides; the strips of a file that is not a COG can be tens of MiB each, so this does.
     *
     * @since 1.1.0
     */
    blockBytes?: number;
}

/**
 * Limits on the work of a model: {@link GeoTiffRuntime.limits}.
 *
 * @category Input
 */
export interface WorkLimits {
    /**
     * How many reads of the files run at the same time; the others wait their turn. Default 24. A tile of a large
     * mosaic touches every file under it, and thousands of requests at once are refused by browsers.
     */
    concurrentReads?: number;
    /**
     * How many files are opened at the same time when the model is created (one small request each). Default 8.
     * Raise it for storage that answers many requests in parallel.
     */
    concurrentOpens?: number;
    /**
     * The largest amount of data one read may decode, in MiB. Default 256. A file without overviews is read at full
     * resolution even zoomed out; a read over the limit is not made: its area is shown as no data and reported as a
     * {@link GeoTiffReadError}, and it appears when zoomed in. `Infinity` turns the guard off.
     *
     * What a read decodes counts the blocks it touches, whole (a strip spans the full image width), and the array
     * it returns; since 1.1.0 (before, only the window's pixels were counted).
     */
    readSize?: number;
    /**
     * The most the reads running at the same time may decode together, in MiB. Default 512. A read waits its turn
     * while the others hold the rest; one read alone always runs (up to `readSize`). A read of a COG decodes a few
     * MiB, so it never waits; reads of a file without overviews, zoomed out, run one or two at a time instead of
     * `concurrentReads` at once. Shared by a model and its twins.
     *
     * @since 1.1.0
     */
    memory?: number;
    /**
     * The number of sample points along the longer side of the area used for statistics. Default 512. Larger values
     * give more precise stretches and cost more reads.
     */
    statisticsSize?: number;
}

/**
 * How a model is run: who gets credentials, how URLs are signed and rewritten, who listens, how much memory and
 * how many requests. Everything here is optional, and nothing of it is ever written to a manifest. The HTTP options
 * of {@link HttpAccessOptions} (`credentials`, `requestHeaders`, `requestParameters`) have LuciadRIA's names and
 * meaning, and can be changed later through the model's properties of the same names.
 *
 * @category Input
 */
export interface GeoTiffRuntime extends HttpAccessOptions {
    /**
     * Decides per request which credentials, headers and parameters to send, replacing the default rule: the
     * options go only to the origin of a URL the application gave for them, never to discovered URLs (files of a
     * manifest on another origin, sources that say `access: "none"`, signer token endpoints). Return `null` for
     * none. Called before every request (so it can return a renewed token) with the URL and its kind.
     */
    access?: AccessHook;
    /**
     * Signers for URLs that need tokens (see {@link UrlSigner}). A source names one by its `id` (`sign: "..."`);
     * a source without `sign` is signed by the first whose `matches(url)` is true. Default: none.
     */
    signers?: readonly UrlSigner[];
    /**
     * Rewrites every source URL before it is opened, after signing, for example through a CORS proxy. It applies
     * to GeoTIFF URLs and to the `.prj` files next to them, not to the manifest URL.
     */
    rewriteUrl?: (url: string) => string;
    /**
     * Gives the definition of a coordinate reference LuciadRIA does not know: called with the identifier the files
     * declare (`"EPSG:2056"`), returns its WKT, or `null` when unknown. The result is registered with LuciadRIA
     * under that identifier, so later models use it directly.
     */
    resolveReference?: (identifier: string) => Promise<string | null>;
    /**
     * For a manifest: resolves a source URL yourself (local files dropped with the manifest, a proxy): receives the
     * `url` of each source exactly as written and returns a URL or the file itself. When given, `base` is not used.
     */
    resolve?: (url: string) => ResolvedSource | Promise<ResolvedSource>;
    /**
     * Called after every request the model makes, from `create` on: the manifest, the headers and data of the
     * files, `.prj` files. For logs, request counters and progress. URLs are reported unsigned and before
     * `rewriteUrl`. Twins share it.
     */
    onRequest?: RiaGeoTiffRequestListener;
    /**
     * Called while `create` opens the files, after each one: how many are open, of how many. For a progress bar
     * when a model has hundreds of sources. Lazy sources are not counted.
     */
    onProgress?: (progress: { opened: number; total: number }) => void;
    /**
     * Called with a {@link GeoTiffReadError} when data of a file cannot be read while serving tiles or statistics;
     * its `recovery` says what the model does about it. Same as `model.addReadErrorListener` right after creation.
     * Without listeners the errors are logged with `console.warn`.
     */
    onReadError?: GeoTiffReadErrorListener;
    /**
     * geotiff.js decoder pool (web workers). Default: one pool shared by all models, created on first use in
     * browsers, and none outside browsers. `null` decodes on the main thread.
     */
    pool?: Pool | null;
    /** Memory limits, see {@link CacheLimits}. */
    cache?: CacheLimits;
    /** Limits on reads and opens, see {@link WorkLimits}. */
    limits?: WorkLimits;
    /**
     * Gives up creating the model: when it aborts, `create` rejects with the signal's reason and opens no more
     * files.
     */
    signal?: AbortSignal;
}

/**
 * A model of imagery, as {@link GeoTiffTileSetModel.create} returns it for a spec without `terrain`: the model
 * class, with the members that only terrain has made unusable at compile time.
 *
 * @category Model
 */
export type GeoTiffImageryModel = GeoTiffTileSetModel & {
    /** Terrain only. */
    toImagery: never;
    /** Terrain only. */
    getTerrain: never;
};

/**
 * A model of terrain, as {@link GeoTiffTileSetModel.create} returns it for a spec with `terrain`: the model class,
 * with the members that only imagery has (styles, legend, statistics of a style) made unusable at compile time.
 *
 * @category Model
 */
export type GeoTiffTerrainModel = GeoTiffTileSetModel & {
    /** Imagery only. */
    setStyle: never;
    /** Imagery only. */
    withStyle: never;
    /** Imagery only. */
    getLegend: never;
    /** Imagery only. */
    getResolvedStretches: never;
    /** Imagery only. */
    addStyleChangeListener: never;
};

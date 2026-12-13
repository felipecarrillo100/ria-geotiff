import {RasterTileSetModel} from "@luciad/ria/model/tileset/RasterTileSetModel.js";
import type {TileCoordinate} from "@luciad/ria/model/tileset/TileCoordinate.js";
import type {TileData} from "@luciad/ria/model/tileset/TileData.js";
import {PixelFormat} from "@luciad/ria/model/tileset/PixelFormat.js";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {RasterSamplingMode} from "@luciad/ria/model/tileset/RasterSamplingMode.js";
import type {CoordinateReference} from "@luciad/ria/reference/CoordinateReference.js";
import {addReference, isValidReferenceIdentifier, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import type {Bounds} from "@luciad/ria/shape/Bounds.js";
import {createBounds} from "@luciad/ria/shape/ShapeFactory.js";
import type {ModelDescriptor} from "@luciad/ria/model/ModelDescriptor.js";
import {fromArrayBuffer, fromBlob, type GeoTIFF, type GeoTIFFImage, type Pool} from "geotiff";

import {DecodedBlockCache} from "./blockCache.js";
import {isTransientReadError, markTransient, ReadQueue} from "./readQueue.js";
import {readCost} from "./readCost.js";
import {
    chooseImage, DEFAULT_ELEVATION_TILE_SIZE, elevationTileStructure, interpolate, samplePositions, sampleWindow,
} from "./elevation.js";
import {GeoTiffModelError, GeoTiffReadError, type GeoTiffReadErrorListener, type GeoTiffReadRecovery} from "./errors.js";
import {getReferenceFromPrjFile, identifierOfPrj, readPrjText, type HttpAccessOptions} from "./fileutils.js";
import {fileFacts, type FileBand, type FileProjection, type FileView} from "./fileInfo.js";
import {discoveredInputs, hostOf, originOf, withoutQuery, type AccessHook, type AccessResult, type Observe, type RiaGeoTiffRequestListener} from "./http.js";
import type {HttpRequestHeaders, HttpRequestParameters} from "@luciad/ria/util/HttpRequestOptions.js";
import {areaExtent, columnOf, gridOfMainImage, gridOfOverview, rowOf, type RasterGrid} from "./geometry.js";
import {PixelMeaningEnum} from "./interfaces.js";
import {encodeLuciadElevationPng} from "./luciadElevationPng.js";
import {defaultPool, mapLimited, openURL, readImages, requestsNotThrough, resolveReference, transferOf} from "./shared.js";
import {colorMapOf, colourSampleNames, gdalBandDescription, gdalScaleOffset, geoKeysOf, isMaskImage, loadColorMap, photometricOf} from "./tiff.js";
import {
    analyzePixelFormat, bitsPerSampleOf, canRepresentElevation, detectSamplingMode, isConvertedToRGB,
    referenceIdentifierFromGeoKeys, sampleFormatOf, sampleTypeName, type NumericArray,
} from "./utils.js";
import {formatColor, isColorTable} from "./rs/colormaps.js";
import {compileExpression, expressionBands, toExpressionNode, type BandArrays} from "./rs/expression.js";
import {bandKey, checkBandEntries, describedBands, findBand, mapExpressionBands, mapStyleBands, PERIOD, usableNames,
    type BandDescription, type BandEntry, type BandOverview, type ResolvedBand} from "./bands.js";
import {renderSources} from "./rs/style.js";
import {compileStyleForModel, legendOf, type CompiledStyle, type Legend, type ModelStyle, type PositionMask} from "./rs/render.js";
import {hideByArea} from "./geometry/flags.js";
import {ringsOfArea, sameRings, type AreaRings} from "./geometry/geojson.js";
import {prepareArea, type PreparedArea} from "./geometry/prepare.js";
import {computeStatistics, statisticsFromSummary, type BandStatistics, type ResolvedStretch} from "./rs/stats.js";
import {StyleError, type BandStyle} from "./rs/style.js";
import {autoStyle} from "./sources/autoStyle.js";
import {analyzeCog, NO_OVERVIEWS, type CogProbe} from "./sources/cog.js";
import {specOfModel, type StackManifest} from "./sources/manifest.js";
import {presetStyle} from "./rs/presets.js";
import type {UrlSigner} from "./signers.js";
import type {BandDetails, GeoTiffImageryModel, GeoTiffRuntime, GeoTiffSpec, GeoTiffTerrainModel, ResolvedSource, SourcesSpec, TerrainOptions, WorkLimits} from "./spec.js";

// ----------------------------------------------------------------------------------------------------- options

/**
 * How values are taken from a file whose pixels do not line up with the tiles: `"nearest"` takes the value of the
 * pixel that contains the sample, `"bilinear"` blends the 4 nearest pixel centres (next to missing data it takes
 * the nearest valid one instead).
 *
 * For each imagery tile the model reads one image of each file: the coarsest overview whose pixels are still at
 * least as fine as the tile's pixels (the full-resolution image when none is). It resamples that image onto the
 * tile. Elevation models ignore this setting: heights are always interpolated bilinearly, nodata aware.
 *
 * @category Model
 */
export type Resampling = "nearest" | "bilinear";

/**
 * A source as the engine opens it: a {@link GeoTiffSource} with the spec's defaults applied (see `resolveSpec`).
 * Each field means what it means there. Not part of the public API.
 *
 * @internal
 */
export interface EngineSource extends HttpAccessOptions {
    url?: string | URL;
    file?: Blob | ArrayBuffer | GeoTIFF;
    bands?: (string | BandDescription)[];
    period?: string;
    scale?: number;
    offset?: number;
    nodata?: number | null;
    resampling?: Resampling;
    sign?: string | ((url: string) => Promise<string>);
    lazy?: boolean;
    access?: "none" | AccessHook;
    crsName?: string;
}

/** The terrain options, under their engine name. @internal */
export type ElevationOptions = TerrainOptions;

/**
 * What the engine is created with: a {@link GeoTiffSpec} and a {@link GeoTiffRuntime} brought to one flat list of
 * options by `resolveSpec` (src/sources/resolve.ts), under the names the engine has always used. The documentation
 * of each is on the spec and the runtime. Not part of the public API.
 *
 * @internal
 */
export interface EngineOptions extends HttpAccessOptions {
    bandDescriptions?: Record<string, BandDetails>;
    combine?: "bands" | "mosaic" | "time";
    maxConcurrentOpens?: number;
    signal?: AbortSignal;
    referenceId?: string;
    url?: string | URL;
    file?: Blob | ArrayBuffer | GeoTIFF;
    sources?: EngineSource[];
    manifest?: string | URL | Blob | StackManifest;
    bands?: (string | BandDescription)[];
    period?: string;
    style?: BandStyle | ((bandNames: string[]) => BandStyle);
    dataType?: RasterDataType;
    elevation?: ElevationOptions;
    reference?: CoordinateReference;
    resolveReference?: (identifier: string) => Promise<string | null>;
    onRequest?: RiaGeoTiffRequestListener;
    tileSize?: number;
    pool?: Pool | null;
    onReadError?: GeoTiffReadErrorListener;
    cacheSize?: number;
    byteCacheSize?: number;
    onProgress?: (progress: { opened: number; total: number }) => void;
    maxConcurrentReads?: number;
    maxReadSize?: number;
    maxMemory?: number;
    decodedBlocks?: number;
    decodedBlockBytes?: number;
    statisticsSize?: number;
    signers?: readonly UrlSigner[];
    rewriteUrl?: (url: string) => string;
    base?: string;
    resolve?: (url: string) => ResolvedSource | Promise<ResolvedSource>;
    access?: AccessHook;
}

/**
 * Options for {@link GeoTiffTileSetModel.infoFromURL}: the HTTP options of {@link HttpAccessOptions}.
 *
 * @category Model
 */
export interface GetInfoGeotiffFromUrlOptions extends HttpAccessOptions {
    /**
     * The limit the verdict (`view`) is judged with: `limits.readSize` of the model that would open the file, in MiB.
     * Default 256, as in `create`.
     *
     * @since 1.1.0
     */
    limits?: Pick<WorkLimits, "readSize">;
    /** The tile size of the model that would open the file, for the verdict. Default 256, as in `create`. @since 1.1.0 */
    tileSize?: number;
}

/**
 * Options for {@link GeoTiffTileSetModel.infoFromFile}.
 *
 * @category Model
 * @since 1.1.0
 */
export interface InfoFromFileOptions {
    /**
     * The `.prj` of the file, when the application has it (the user picked it, or it came with the file): its text,
     * or the file. Reported as it is in `projection.wkt` when the GeoTIFF declares no EPSG code. A browser cannot
     * read a file next to another by itself, so none is looked for.
     */
    prj?: string | Blob;
    /** As for {@link GetInfoGeotiffFromUrlOptions.limits}. */
    limits?: Pick<WorkLimits, "readSize">;
    /** As for {@link GetInfoGeotiffFromUrlOptions.tileSize}. */
    tileSize?: number;
}

/** Information read from a GeoTIFF, see {@link GeoTiffTileSetModel.infoFromURL} and {@link GeoTiffTileSetModel.getModelInfo}.
 *
 * @category Model */
export interface GeoTiffTileSetModelInfo {
    /** Width of each tile (block) of the full-resolution image, in pixels. */
    tileWidth: number;
    /** Height of each tile (block) of the full-resolution image, in pixels. */
    tileHeight: number;
    /** Width of the full-resolution image, in pixels. */
    width: number;
    /** Height of the full-resolution image, in pixels. */
    height: number;
    /** Bytes per pixel. */
    bytesPerPixel: number;
    /** Bits per sample, for one band or per band. */
    bitsPerSample: number | number[];
    /** Number of bands. */
    bands: number;
    /** Whether the image is stored in tiles (rather than strips). */
    isTiled: boolean;
    /** What the pixel values mean. */
    pixelMeaning: PixelMeaningEnum;
    /** LuciadRIA pixel format matching the data natively (detected). */
    pixelFormat: PixelFormat | null;
    /** Whether the file is a Cloud Optimized GeoTIFF, by the checks of {@link probeCog} (its `isCog`); for every input of a model see {@link BandLocation.isCog}. */
    isCog: boolean;
    /** Coordinate reference identifier, such as `"EPSG:3857"`, or null when unknown. */
    crsName: string | null;
    /** Sampling mode declared by the file. */
    samplingMode: RasterSamplingMode;
    /** Whether the bands hold plain numbers usable as elevation. */
    canBeElevation: boolean;
    /**
     * Bytes one read decodes to show the whole file zoomed out: its coarsest image (the full-resolution one when it
     * has no overviews), every band. Over `limits.readSize` (256 MiB by default), zoomed-out tiles are shown as no
     * data until the view is zoomed in: convert the file to a COG to see all of it at any scale.
     */
    zoomedOutBytes: number;
    /**
     * The projection the file states, as it states it (an EPSG code, a `.prj` text, or the GeoKeys of a projection
     * without a code), for the application to resolve. `crsName` is LuciadRIA's identifier, as in 1.0.
     *
     * @since 1.1.0
     */
    projection: FileProjection;
    /**
     * Whether the file can be shown, and from which zoom: judged from its header with `limits.readSize`. A COG is
     * `"ok"` at any size; a large file without overviews is `"zoomed-in-only"`; one with huge strips `"too-large"`.
     *
     * @since 1.1.0
     */
    view: FileView;
    /** The full COG analysis of {@link probeCog} (its checks and reasons); null when it could not be made. @since 1.1.0 */
    cog: CogProbe | null;
    /** The file's size in bytes, when the server or the `Blob` says it; null otherwise. @since 1.1.0 */
    fileSize: number | null;
    /**
     * Whether the file is read in pieces: true for a `Blob` and for a server that answers range requests (206);
     * false when the server sent the whole file, which a large file cannot afford; null when not known.
     *
     * @since 1.1.0
     */
    rangeRequests: boolean | null;
    /** `[minX, minY, maxX, maxY]` in the file's own coordinates; null without georeferencing. @since 1.1.0 */
    extent: [number, number, number, number] | null;
    /** The compression of the full-resolution image: `"deflate"`, `"lzw"`, `"jpeg"`, `"zstd"`, `"none"`, … @since 1.1.0 */
    compression: string;
    /** What the samples are: `"gray"`, `"rgb"`, `"palette"`, `"ycbcr"`, … (TIFF photometric interpretation). @since 1.1.0 */
    colour: string;
    /** Each band of the file as its header describes it: name, data type, no-data, scale, offset, unit, statistics. @since 1.1.0 */
    fileBands: FileBand[];
    /**
     * Images of the file (full resolution first, mask images left out).
     */
    tileMatrix?: {
        /** Pixel size of the image, in the file's units (pixels without georeferencing). @since 1.1.0 */
        resolution?: number;
        /** Index of the image: 0 = full resolution, higher = coarser overviews. */
        zoom: number;
        /** Number of tile columns of the image. */
        tileColumnCount: number;
        /** Number of tile rows of the image. */
        tileRowCount: number;
        /** Width of each tile (block) of the image, in pixels. */
        tileWidth: number;
        /** Height of each tile (block) of the image, in pixels. */
        tileHeight: number;
    }[];
}

/** Where a band is stored: one input and one band of its file.
 *
 * @category Model */
export interface BandLocation {
    /** Zero-based index of the source in `sources`. */
    input: number;
    /** URL of the input, when it was opened from a URL (unsigned, as given). */
    url?: string;
    /** Zero-based band of the file: 0 is GDAL's band 1 (`band: 1` in a {@link BandDescription}). */
    sample: number;
    /**
     * Whether the input is a Cloud Optimized GeoTIFF (the analysis of `probeCog`, from the header already read);
     * undefined when its header could not be analysed.
     */
    isCog?: boolean;
}

/** A band of the model, as returned by {@link GeoTiffTileSetModel.getBands}.
 *
 * @category Model */
export interface BandInfo {
    /** Name of the band, as used in styles and expressions. */
    name: string;
    /** The period of the band, for a band of a time series (see {@link GeoTiffSource.period}). */
    period?: string;
    /** What the band means (`"red"`, `"nir"`), when its description says: a style may use it in place of the name. */
    role?: string;
    /** Other names that find the band; empty when it has none. */
    aliases: string[];
    /** Its title for people, when its description has one. */
    title?: string;
    /** The unit of its values, when its description says. */
    unit?: string;
    /** Its centre wavelength in micrometres, when its description says. */
    wavelength?: number;
    /** The type of its raw values (`"uint16"`, `"float32"`, ...): what its description declares, else what the file holds. */
    dataType: string;
    /** The statistics its description declares (of the raw values), when it declares any: see {@link BandDescription.statistics}. */
    statistics?: BandDescription["statistics"];
    /** Zero-based index of the (first) source of the band in `sources`. */
    input: number;
    /** URL of the (first) input, when it was opened from a URL (unsigned, as given). */
    url?: string;
    /** Zero-based band of the (first) file: 0 is GDAL's band 1 (`band: 1` in a {@link BandDescription}). */
    sample: number;
    /** Scale applied to the raw values of the (first) input (`value = raw * scale + offset`). */
    scale: number;
    /** Offset applied to the raw values of the (first) input (`value = raw * scale + offset`). */
    offset: number;
    /** Pixel size (x) of the finest full-resolution image of the band, in units of the model reference (metres, degrees, ...). */
    resolution: number;
    /** How values of the (first) input are resampled onto the tiles. */
    resampling: Resampling;
    /** Every input of the band, in priority order: one for a plain band, several for a mosaic. */
    locations: BandLocation[];
}

/** Timing counters, for performance displays; see {@link GeoTiffTileSetModel.getPerformance}.
 *
 * @category Model */
export interface ModelPerformance {
    /** Number of tiles rendered. */
    tiles: number;
    /** Number of tiles rendered from cached band values only, without reads. */
    cacheHits: number;
    /** Average time to read and decode the bands of a tile (ms), over the reads made for tiles. */
    readMs: number;
    /** Average time to evaluate the style and render a tile (ms). */
    renderMs: number;
    /** Bytes held in the decoded tile cache. */
    cacheBytes: number;
}

/** What a model was opened from, as returned by {@link GeoTiffTileSetModel.getSource}.
 *
 * @category Model */
export interface ModelSource {
    /** `"sources"` for `url`, `file` and `sources`; `"manifest"` for a manifest. */
    kind: "sources" | "manifest";
    /** The manifest (manifest sources). */
    manifest?: StackManifest;
}

// ----------------------------------------------------------------------------------------------------- internals

/** The live credentials, headers and parameters of a model and its twins (setters change them). */
interface HttpState { credentials?: boolean | RequestCredentials; requestHeaders?: HttpRequestHeaders | null; requestParameters?: HttpRequestParameters | null }

interface OpenFile {
    index: number;
    /** The options of the next request to this file. */
    access: () => AccessResult;
    blocks: DecodedBlockCache;
    input: EngineSource;
    url?: string;
    tiff: GeoTIFF;
    images: GeoTIFFImage[];
    grids: RasterGrid[];
    /** Internal mask image matching each image (same size), or null. */
    masks: (GeoTIFFImage | null)[];
    nodata: number | null;
    resampling: Resampling;
    /** Bands of the file as read (3 for colour models converted to RGB). */
    bandCount: number;
    /** YCbCr, CIELab or CMYK data: read as RGB with readRGB. */
    colourModel: boolean;
    /** The signer in use. */
    sign?: (url: string) => Promise<string>;
    reopening?: Promise<void>;
    /** What was reported about requests that did not get through, forgotten when the file reads again. */
    outages?: Set<string>;
}

interface BandPart {
    file: OpenFile; sample: number; scale: number; offset: number;
    /** The band holds classes (a style drew it with a class table, or tested it in a mask): read without blending. */
    classes?: boolean;
}

interface BandSource { key: string; info: BandInfo; parts: BandPart[] }

/** A band a source declares: where it is in the file, and its description. */
interface DeclaredBand { sample: number; description: BandDescription }

interface ElevationMode {
    kind: "elevation";
    /** The height: a band name or an expression. */
    height: string;
    requiredBands: string[];
    evaluate: (bands: BandArrays, n: number) => Float32Array;
    tileSize: number;
    noDataHeight: number;
    options: ElevationOptions;
}

interface ImageMode { kind: "image"; style: ModelStyle }

/** State shared by a model and its twins: decoded tiles, reads in flight, read error listeners. */
interface Shared {
    entries: Map<string, Float32Array>;
    bytes: number;
    inflight: Map<string, Promise<Float32Array>>;
    listeners: Set<GeoTiffReadErrorListener>;
    reported: Set<string>;
    /** The reads of the files, a fixed number at a time. */
    reads: ReadQueue;
    http: HttpState;
    /** Models (a model and its twins) not disposed yet. */
    models: number;
    /** The areas of polygon mask rules prepared for these models, by content (the last few). */
    areas: Map<string, PreparedEntry>;
}

/** A polygon mask rule's area, validated and prepared for the model. */
interface PreparedEntry { rings: AreaRings; prepared: PreparedArea }

/** Prepared areas kept, by content. */
const AREAS_KEPT = 8;

/** A source that is not open yet: the keys and descriptions of its bands. */
interface PendingSource { input: EngineSource; names: string[]; bands: BandDescription[] }

/**
 * Lazy sources: opened when a style first reads their bands. Shared by a model and its twins:
 * an input opened by one is opened for all.
 */
interface DeferredInputs {
    /** Sources not opened yet, in source order, with the keys and descriptions of the bands each gives. */
    pending: PendingSource[];
    /** The opening in flight of each pending input (cleared on failure, so it is retried). */
    opening: Map<EngineSource, Promise<void>>;
    blocks: DecodedBlockCache;
    http: HttpState;
    /** The reference identifier of the opened sources (undefined when the spec gives a reference). */
    referenceId?: string | null;
    /** Every band name, opened or not, in input order (the order of `getBandNames`). */
    names: string[];
}

interface ModelInit {
    reference: CoordinateReference;
    /** Opened files; shared with twins, and grows when deferred sources open. */
    files: OpenFile[];
    /** Opened bands; shared with twins, and grows when deferred sources open. */
    bands: BandSource[];
    deferred: DeferredInputs | null;
    extent: [number, number, number, number];
    mode: ImageMode | ElevationMode;
    options: EngineOptions;
    shared: Shared;
    source: ModelSource;
    /** Every source the model was given, in the order given (opened or not). */
    all: EngineSource[];
    /** The finest pixel size of the model, x and y: of the files opened at creation and of what lazy sources declare. */
    finest: [number, number];
    /** The period shown (a twin may show another); null for a model without periods. */
    period: string | null;
    /** The style as given (with the names its author used); null for terrain. */
    spec: BandStyle | null;
    /**
     * What opening the model's sources would give by default, for compact manifests: the default style (imagery,
     * also when a style was given) and the default height (terrain), per period, from the files and bands opened at
     * creation (lazy sources opened later do not count, as when the sources are opened again). Shared by twins.
     */
    defaults: ModelDefaults;
}

/** See {@link ModelInit.defaults}. @internal */
export interface ModelDefaults {
    /** The default style of a period, as opening the model on that period finds it (imagery). */
    styleFor?: (period: string | null) => BandStyle;
    /** The default height of a period: its one band (terrain). */
    heightFor?: (period: string | null) => string | undefined;
}

/** A lattice of sample positions: x west to east, y north to south. */
interface Lattice { xs: Float64Array; ys: Float64Array; spacingX: number; spacingY: number }

const STATS_KEY_SEPARATOR = "\u0000";
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const noop = () => undefined;

/**
 * A LuciadRIA raster model that streams Cloud Optimized GeoTIFFs: one file, several files as bands, mosaics of
 * tiles and manifests, shown as imagery styled with band math, or as terrain.
 *
 * - **Imagery** (default): bands from one or more files, at any resolution, are resampled onto a quadtree of
 *   `tileSize` tiles, and rendered with a {@link BandStyle}: composites, indices, colour maps, class tables,
 *   masks. The quadtree starts at the north-west corner of the data; its deepest level has the pixel size of the
 *   finest input, and level 0 has as few tiles as cover the data. Decoded band values are cached, so
 *   {@link setStyle} re-renders without requests when the bands it needs are cached. Statistics-based stretches use
 *   statistics of a coarse grid over the whole data extent (see {@link computeStatistics}), so colours do not
 *   change when the user pans or zooms.
 * - **Terrain** (`terrain: true` in the spec): heights from one band or an expression, used as metres,
 *   served as LuciadFusion serves elevation (64 x 64 point samples per tile, as LuciadElev0 PNG tiles).
 * - **Mosaics**: sources whose bands have the same name form one band; the first input with data at a pixel wins.
 *
 * - **Bands** have a name, and may have a role (`red`, `nir`), aliases and a description; a style names a band by
 *   any of them ({@link BandDescription}). **Time series**: sources with a `period` are their bands over time, and
 *   the model shows one period at a time ({@link GeoTiffTileSetModel.setPeriod}).
 *
 * Create models with {@link GeoTiffTileSetModel.create} and show them with a `RasterTileSetLayer`. Bands of a file
 * are counted from 1 as in GDAL ({@link BandDescription.band}); {@link BandInfo.sample} is 0-based.
 *
 * @example
 * ```ts
 * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
 *
 * const map = ...;                         // your LuciadRIA WebGLMap
 * const redUrl = ...;                      // URL of a single-band COG with red reflectance
 * const nirUrl = ...;                      // URL of a single-band COG with near infrared reflectance
 * const model = await GeoTiffTileSetModel.create({
 *   sources: [{url: redUrl, bands: ["red"]}, {url: nirUrl, bands: ["nir"]}],
 *   style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9],
 *            colorMap: {stops: [{position: 0, color: "#a50026"}, {position: 1, color: "#006837"}]}}},
 * });
 * map.layerTree.addChild(new RasterTileSetLayer(model, {label: "NDVI"}));
 * ```
 *
 * @category Model
 */
export class GeoTiffTileSetModel extends RasterTileSetModel {
    /**
     * How long to wait before trying a read again whose request did not get through, in milliseconds: one entry
     * per further try (about a minute in all). The tile waits meanwhile; after the last try its area is no data.
     * For tests.
     *
     * @internal
     */
    static readRetryDelays: number[] = [500, 2000, 5000, 10000, 20000, 30000];

    private readonly _init: ModelInit;
    private readonly _files: OpenFile[];
    private readonly _bands = new Map<string, BandSource>();
    private readonly _tileSize: number;
    private readonly _pool: Pool | null | undefined;
    private readonly _statisticsSize: number;
    private readonly _cacheLimit: number;
    /** {@link GeoTiffSpec}, in bytes. */
    private readonly _maxReadBytes: number;
    private readonly _shared: Shared;
    private readonly _extent: [number, number, number, number];
    private _elevation: ElevationMode | null;
    private _period: string | null;
    private _spec: BandStyle | null;
    private readonly _httpOptions: EngineOptions;
    private readonly _perf = {tiles: 0, cacheHits: 0, reads: 0, readMs: 0, renderMs: 0};
    private readonly _styleListeners = new Set<() => void>();
    private _style: ModelStyle | null;
    private _styleToken = 0;
    private _statistics = new Map<string, BandStatistics | null>();
    private _statisticsSample: { lattice: Lattice; bands: BandArrays; bounds: [number, number, number, number] } | null = null;
    private _statisticsPending: Promise<void> | null = null;
    private _disposed = false;

    private constructor(init: ModelInit) {
        super(structureOf(init));
        const elevation = init.mode.kind === "elevation" ? init.mode : null;
        this._init = init;
        this._elevation = elevation;
        this._tileSize = elevation ? elevation.tileSize : (init.options.tileSize ?? 256);
        this._shared = init.shared;
        this._shared.models++;
        this._files = init.files;
        for (const b of init.bands) this._bands.set(b.key, b);
        this._style = init.mode.kind === "image" ? init.mode.style : null;
        this._period = init.period;
        this._spec = init.spec;
        this._extent = init.extent;
        this._pool = init.options.pool;
        this._statisticsSize = init.options.statisticsSize ?? 512;
        this._cacheLimit = (init.options.cacheSize ?? 256) * 1024 * 1024;
        this._maxReadBytes = (init.options.maxReadSize ?? DEFAULT_MAX_READ_MIB) * 1024 * 1024;
        this._httpOptions = init.options;
        this.modelDescriptor = {
            name: "GeoTiffTileSetModel",
            description: elevation ? "Terrain from Cloud Optimized GeoTIFFs" : "Bands of Cloud Optimized GeoTIFFs, styled with band math",
            source: "Cloud Optimized GeoTIFF",
        } as ModelDescriptor;
    }

    // ------------------------------------------------------------------------------------------------- factory

    /**
     * Creates a model: `spec` says what the data is, `runtime` how it is run. The spec names exactly one source
     * (`url`, `file`, `sources` or `manifest`, see {@link GeoTiffSpec}); the runtime is optional (see
     * {@link GeoTiffRuntime}). The promise resolves when the model is ready to be put in a layer, with the
     * statistics its style needs, so the first tiles already use the final stretch.
     *
     * Requests made before the promise resolves, in this order:
     *
     * 1. **Manifest**: a manifest URL is fetched once.
     * 2. **Headers**: each source that is not `lazy` is signed (when a signer matches) and opened, 8 at a time
     *    (`limits.concurrentOpens`). Opening reads the file's header in whole 64 KiB range requests: usually one,
     *    more when the header is large (many overviews or tiles). A server without range support sends the whole
     *    file.
     * 3. **References**: for each URL source without an EPSG reference or `crsName` (and no `reference` in the
     *    spec), one request for a `.prj` file next to it, made as the file's own requests are.
     * 4. **Statistics** (imagery whose style has a `percentile`, `stddev` or `minmax` stretch, as the default style
     *    has): a grid of at most `limits.statisticsSize` points per side over the whole data extent, read from the
     *    overview whose pixels match the grid spacing. Fixed stretches and terrain read no data here.
     *
     * - **Bands**: each source's `bands` (names, or descriptions; `bands` in the spec for the one file of `url` or
     *   `file`), else `red`, `green`, `blue` for a colour image, else the file's GDAL band descriptions, else
     *   `b1`…`bN`. What a name means can be said once, in `bandDescriptions`.
     * - **Time series**: sources with a `period` are their bands over time; the model starts on the spec's
     *   `period`, else on the last one.
     * - **Mosaics**: the same band name in several sources is one band; the first source with data at a pixel
     *   wins. The extent is the union of the sources, which must all use the same reference.
     * - **Terrain** (`terrain: true`): one band is the height; with several, `terrain.height` names one or combines
     *   them with an expression.
     * - **Lazy sources** (`lazy: true`) give their bands without being opened: they are opened when a style first
     *   reads them.
     *
     * The function never throws synchronously: every problem rejects the promise, and nothing is cached after a
     * rejection, so calling it again retries from the start. Files do not have to be COGs: a GeoTIFF in strips or
     * without overviews opens too, but reads more data per tile.
     *
     * @param spec what to open: exactly one source and what is said about it, see {@link GeoTiffSpec}
     * @param runtime how to run it: credentials, signers, listeners, limits, see {@link GeoTiffRuntime}. Default none.
     * @returns a promise for the model: typed as terrain for a spec with `terrain`, as imagery otherwise (the full
     *   class for a manifest, whose kind is not known when the code is compiled). Without a style in the spec the
     *   model starts with a default style (a single-band palette file's colours, else `autoStyle(bandNames)`).
     * @throws {@link GeoTiffModelError} (rejection) with code `"file.load-failed"` when a file cannot be fetched or
     *   read (`cause` holds the network or geotiff.js error), `"file.bounds-missing"` when a file has no
     *   georeferencing or no EPSG reference (and the spec gives none), `"reference.unknown"` when LuciadRIA does
     *   not know the reference (`params.identifier`), `"reference.mismatch"` when the sources declare different
     *   references (`params.references`), `"elevation.invalid-band"` when terrain is asked of data that cannot hold
     *   heights (`params.pixelFormat`)
     * @throws {@link StyleError} (rejection) when the style (or `terrain.height`) is invalid for the bands, or a
     *   polygon mask rule's GeoJSON is (codes `geojson.*`, since 1.3.0); `path` names the property
     * @throws {@link ManifestError} (rejection) when a manifest cannot be fetched (`"manifest.fetch-failed"`), is not
     *   JSON (`"manifest.not-json"`) or is invalid (`"manifest.invalid"`, with its `problems`)
     * @throws `RangeError` (rejection) for a spec or a runtime that cannot be right: not exactly one source, an
     *   unknown property (the message names it and lists the known ones), an option of an earlier version (the
     *   message says where it went), sources that are not what `combine` says, a number out of range
     *
     * @example
     * ```ts
     * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
     *
     * const map = ...;   // your LuciadRIA WebGLMap
     *
     * // One COG, with the automatic style.
     * const cogUrl = ...;   // URL of a COG
     * const model = await GeoTiffTileSetModel.create({url: cogUrl});
     * map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
     *
     * // One DEM as terrain.
     * const demUrl = ...;   // URL of a single-band DEM
     * const terrain = await GeoTiffTileSetModel.create({url: demUrl, terrain: true});
     * map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
     *
     * // Name the bands of the file, in its order, then style by name; with a token for its server.
     * const token = ...;    // the application's
     * const named = await GeoTiffTileSetModel.create(
     *     {url: cogUrl, bands: ["blue", "green", "red", "nir"], style: "ndvi"},
     *     {requestHeaders: {Authorization: `Bearer ${token}`}});
     * map.layerTree.addChild(new RasterTileSetLayer(named, {label: "NDVI"}));
     * ```
     */
    static create(spec: GeoTiffSpec & { terrain: true | TerrainOptions }, runtime?: GeoTiffRuntime): Promise<GeoTiffTerrainModel>;
    static create(spec: GeoTiffSpec & { manifest: string | URL | Blob | StackManifest }, runtime?: GeoTiffRuntime): Promise<GeoTiffTileSetModel>;
    static create(spec: GeoTiffSpec & { terrain?: false }, runtime?: GeoTiffRuntime): Promise<GeoTiffImageryModel>;
    static create(spec: GeoTiffSpec, runtime?: GeoTiffRuntime): Promise<GeoTiffTileSetModel>;
    static async create(spec: GeoTiffSpec, runtime: GeoTiffRuntime = {}): Promise<GeoTiffTileSetModel> {
        const {resolveSpec} = await import("./sources/resolve.js");
        const resolved = await resolveSpec(spec, runtime);
        return GeoTiffTileSetModel.build(resolved.sources, resolved.options, resolved.source);
    }

    /**
     * Opens resolved sources and creates the model.
     *
     * @internal
     */
    static async build(all: EngineSource[], options: EngineOptions, source: ModelSource): Promise<GeoTiffTileSetModel> {
        if (!all?.length) throw new RangeError("GeoTiffTileSetModel needs at least one source");
        all.forEach((source, i) => checkSource(source, i));
        // The sources opened later: those that say so.
        const deferredInputs = new Set(all.filter((i) => i.lazy));
        const sources = all.filter((i) => !deferredInputs.has(i));
        if (!sources.length) {
            throw new RangeError("Every source is lazy: at least one must be opened when the model is created (it gives the model its coordinate reference)");
        }
        const elevationRequested = options.dataType === RasterDataType.ELEVATION;
        if (elevationRequested && options.style !== undefined) {
            throw new RangeError("A style cannot be used with dataType ELEVATION: create the terrain model, then an imagery twin with withStyle()");
        }
        checkElevationNumbers(options.elevation);
        if (!elevationRequested) checkTileSize(options.tileSize);
        if (options.byteCacheSize !== undefined && !(Number.isFinite(options.byteCacheSize) && options.byteCacheSize > 0)) {
            throw new RangeError(`byteCacheSize must be a positive number of MiB, got ${options.byteCacheSize}`);
        }
        if (options.maxReadSize !== undefined && !(options.maxReadSize > 0)) {
            throw new RangeError(`maxReadSize must be a positive number of MiB, got ${options.maxReadSize}`);
        }
        if (options.maxMemory !== undefined && !(options.maxMemory > 0)) {
            throw new RangeError(`limits.memory must be a positive number of MiB, got ${options.maxMemory}`);
        }
        if (options.decodedBlockBytes !== undefined && !(options.decodedBlockBytes > 0)) {
            throw new RangeError(`cache.blockBytes must be a positive number of MiB, got ${options.decodedBlockBytes}`);
        }
        if (options.maxConcurrentReads !== undefined && !(Number.isInteger(options.maxConcurrentReads) && options.maxConcurrentReads >= 1)) {
            throw new RangeError(`maxConcurrentReads must be a whole number of at least 1, got ${options.maxConcurrentReads}`);
        }
        if (options.maxConcurrentOpens !== undefined && !(Number.isInteger(options.maxConcurrentOpens) && options.maxConcurrentOpens >= 1)) {
            throw new RangeError(`limits.concurrentOpens must be a whole number of at least 1, got ${options.maxConcurrentOpens}`);
        }
        const signal = options.signal;
        const stopped = () => { if (signal?.aborted) throw signal.reason ?? new DOMException("The creation of the model was aborted", "AbortError"); };
        stopped();
        // The spec's reference, by its identifier: resolved before any file is opened (also one LuciadRIA does not know).
        if (options.referenceId !== undefined && !options.reference) {
            options = {...options, reference: await referenceFor(options.referenceId, options.resolveReference)};
        }
        const blocks = new DecodedBlockCache(options.decodedBlocks ?? 96, (options.decodedBlockBytes ?? DEFAULT_BLOCK_CACHE_MIB) * 1048576);
        const http: HttpState = {credentials: options.credentials, requestHeaders: options.requestHeaders, requestParameters: options.requestParameters};
        // Each file is one small request (its header), eight at a time: a mosaic of hundreds of tiles takes a while.
        let filesOpen = 0;
        const files = await mapLimited(sources, options.maxConcurrentOpens ?? 8, async (input) => {
            stopped();
            const file = await openInput(input, options, blocks, http);
            filesOpen++;
            try {
                options.onProgress?.({opened: filesOpen, total: sources.length});
            } catch (e) {
                console.error("ria-geotiff: onProgress listener failed", e);
            }
            return file;
        });
        await Promise.all(files.map((f) => probeOpened(f.tiff)));   // for getModelInfo().isCog and BandLocation.isCog
        // getModelInfo's facts of the first file, from its header (judged with this model's limits).
        factsOfFile.set(files[0].tiff, await infoFacts(files[0].tiff, files[0].images,
            {limits: {readSize: options.maxReadSize}, tileSize: elevationRequested ? undefined : options.tileSize}));
        files.forEach((f, i) => { f.index = i; });

        let reference = options.reference;
        let referenceId: string | null | undefined;
        if (!reference) {
            const references = await referencesOf(files, options);
            const other = references.findIndex((r) => r !== references[0]);
            if (other > 0) {
                // Which sources are in which reference (numbers as in the message: the first source is 1), the
                // largest group first: enough for an application to open one group, or to say which to leave out.
                const groups = new Map<string, number[]>();
                references.forEach((r, i) => groups.set(String(r), [...(groups.get(String(r)) ?? []), i + 1]));
                const byReference = [...groups].map(([identifier, inputs]) => ({identifier, inputs})).sort((a, b) => b.inputs.length - a.inputs.length);
                throw new GeoTiffModelError(`All sources must use the same reference: ${references[0]} (input 1) and ${references[other]} (input ${other + 1})`,
                    "REFERENCE_MISMATCH", {params: {references: byReference}});
            }
            referenceId = references[0];
            reference = await referenceFor(references[0], options.resolveReference);
        }

        for (const [i, input] of all.entries()) {
            if (input.period !== undefined && (typeof input.period !== "string" || !PERIOD.test(input.period))) {
                throw new RangeError(`sources[${i}].period must be a label of letters, digits, - and _, such as "2024-07"; got ${JSON.stringify(input.period)}`);
            }
        }
        const bands: BandSource[] = [];
        // Terrain from single-band files without names is a tiled DEM: one band, a mosaic in source order.
        const tiledDem = options.dataType === RasterDataType.ELEVATION && files.length > 1 && files.every((f) => f.bandCount === 1 && f.input.bands === undefined);
        for (const file of files) {
            const declared = tiledDem ? [{sample: 0, description: {name: "elevation", ...options.bandDescriptions?.elevation}}]
                : await declaredBands(file, all.indexOf(file.input), options.bandDescriptions);
            for (const d of declared) await addBandTo(bands, file, d.sample, d.description);
        }
        if (bands.length === 0) throw new RangeError("The sources name no band: the model would have no bands");

        // The model covers the files opened now, as finely as the finest of them.
        const lazy = all.filter((i) => deferredInputs.has(i));
        const areas = files.map((f) => areaExtent(f.grids[0]));
        const extent: [number, number, number, number] = [
            Math.min(...areas.map((a) => a[0])), Math.min(...areas.map((a) => a[1])),
            Math.max(...areas.map((a) => a[2])), Math.max(...areas.map((a) => a[3])),
        ];
        const finest: [number, number] = [Math.min(...files.map((f) => f.grids[0].resX)), Math.min(...files.map((f) => f.grids[0].resY))];
        const deferred: DeferredInputs | null = deferredInputs.size ? {
            pending: lazy.map((input) => ({input, names: declaredKeys(input), bands: describedBands(input.bands, "bands") ?? []})),
            opening: new Map(), blocks, http, referenceId,
            names: [...new Set(all.flatMap((i) => (deferredInputs.has(i) ? declaredKeys(i) : files[sources.indexOf(i)] ? bandsOfFile(bands, files[sources.indexOf(i)]) : [])))],
        } : null;
        const entries = entriesOf(bands, deferred);
        checkBandEntries(entries);
        stopped();
        if (options.combine) {
            checkCombine(options.combine, all.map((input) => ({period: input.period,
                names: deferredInputs.has(input) ? (describedBands(input.bands, "bands") ?? []).map((d) => d.name)
                    : bands.filter((b) => b.parts.some((p) => p.file.input === input)).map((b) => b.info.name)})));
        }
        const periods = periodsOf(entries);
        if (options.period !== undefined && !periods.includes(options.period)) {
            throw new RangeError(`period "${options.period}" is not a period of the sources${periods.length ? ` (${periods.join(", ")})` : ": they have none"}`);
        }
        const period = options.period ?? periods[periods.length - 1] ?? null;
        const shared: Shared = {entries: new Map(), bytes: 0, inflight: new Map(), listeners: new Set(), reported: new Set(),
            reads: new ReadQueue(options.maxConcurrentReads ?? DEFAULT_CONCURRENT_READS, (options.maxMemory ?? DEFAULT_MEMORY_MIB) * 1048576), http, models: 0,
            areas: new Map()};
        if (options.onReadError) shared.listeners.add(options.onReadError);
        const base = {reference, files, bands, deferred, extent, finest, all, options, shared, source, period};
        if (elevationRequested) {
            // The height when none is given: the one band of the period (as elevationMode finds it).
            const heightFor = (p: string | null) => {
                const shown = [...new Set(entries.filter((e) => e.period === undefined || e.period === p).map((e) => e.name))];
                return shown.length === 1 ? shown[0] : undefined;
            };
            return new GeoTiffTileSetModel({...base, spec: null, mode: elevationMode(bands, options.elevation ?? {}, entries, period), defaults: {heightFor}});
        }
        const names = [...new Set(entries.map((e) => e.name))];
        // The default style shows what is open: lazy sources stay closed until a style asks for their bands.
        // As at creation: the arrays grow when lazy sources open.
        const openedFiles = [...files], openedBands = [...bands];
        const styleFor = (p: string | null) => {
            const opened = usableNames(entriesOf(openedBands, null), p);
            return defaultStyle(openedFiles, openedBands, opened.length ? opened : usableNames(entries, p));
        };
        const spec = options.style === undefined ? styleFor(period)
            : typeof options.style === "function" ? options.style(names) : options.style;
        const style = await compileModelStyle(base, spec, entries, period, keysOf(bands, deferred));
        const model = new GeoTiffTileSetModel({...base, defaults: {styleFor}, spec, mode: {kind: "image", style}});
        // A style given to create may read bands of lazy sources: they are opened now.
        await model.openBands(model._style!.requiredBands);
        model.noteClasses(model._style!);
        await model.ensureStatistics(model._style!);
        return model;
    }

    /** Adds the bands opened by a twin (or by this model) since the last call. */
    private syncBands(): void {
        if (this._bands.size === this._init.bands.length) return;
        for (const b of this._init.bands) if (!this._bands.has(b.key)) this._bands.set(b.key, b);
    }

    /** Opens the deferred sources that hold any of `names` (once each, shared with twins). */
    private async openBands(names: Iterable<string>): Promise<void> {
        const wanted = new Set(names);
        await this.openPending((p) => p.names.some((n) => wanted.has(n)));
    }

    /** Opens the first lazy source of each of `names`: for statistics of bands that have no open file yet. */
    private async openOneOf(names: string[]): Promise<void> {
        if (!names.length) return;
        const pending = this._init.deferred?.pending ?? [];
        const first = new Set(names.map((name) => pending.find((p) => p.names.includes(name))).filter((p) => p !== undefined));
        if (first.size) await this.openPending((p) => first.has(p));
    }

    private async openPending(needs: (p: PendingSource) => boolean): Promise<void> {
        const deferred = this._init.deferred;
        if (deferred) {
            const needed = deferred.pending.filter(needs);
            const fresh = needed.filter((p) => !deferred.opening.has(p.input));
            if (fresh.length) {
                const job = this.openDeferred(fresh);
                for (const p of fresh) deferred.opening.set(p.input, job);
                job.catch(() => { for (const p of fresh) if (deferred.opening.get(p.input) === job) deferred.opening.delete(p.input); });
            }
            await Promise.all([...new Set(needed.map((p) => deferred.opening.get(p.input)!))]);
        }
        this.syncBands();
    }

    private async openDeferred(entries: PendingSource[]): Promise<void> {
        const deferred = this._init.deferred!;
        const options = this._init.options;
        const files = await mapLimited(entries.map((e) => e.input), 8, (input) => openInput(input, options, deferred.blocks, deferred.http));
        await Promise.all(files.map((f) => probeOpened(f.tiff)));
        if (deferred.referenceId !== undefined) {
            const references = await referencesOf(files, options);
            const other = references.findIndex((r) => r !== deferred.referenceId);
            if (other >= 0) {
                throw new GeoTiffModelError(`All sources must use the same reference: ${deferred.referenceId} (the model) and ${references[other]} (${files[other].url ?? "an input"})`,
                    "REFERENCE_MISMATCH");
            }
        }
        for (const file of files) {
            file.index = this._init.files.length;
            this._init.files.push(file);
            for (const d of await declaredBands(file, -1, options.bandDescriptions)) await addBandTo(this._init.bands, file, d.sample, d.description);
        }
        deferred.pending = deferred.pending.filter((p) => !entries.includes(p));
    }

    // ------------------------------------------------------------------------------------------------- public API

    /**
     * The spec of the model as it is now: its sources (what is true of all of them said once, in `defaults` and
     * `bandDescriptions`), the style, period, terrain options, reference and tile size in use. Give it to
     * {@link GeoTiffTileSetModel.create} to open the same model again; `toManifest(model)` is this spec with a
     * manifest's envelope. For a model opened from a manifest it also holds the manifest's title, description,
     * attribution and named styles.
     *
     * Plain JSON, except a source's `file` (a model opened from memory) and a style with functions. Never in it:
     * credentials, headers, parameters and the rest of the runtime. Makes no requests.
     *
     * @example
     * ```ts
     * const saved = JSON.stringify(model.spec);                              // a model opened from URLs
     * const again = await GeoTiffTileSetModel.create(JSON.parse(saved));
     * ```
     */
    get spec(): SourcesSpec {
        const m = this._init.source.manifest;
        const envelope = m ? Object.fromEntries((["title", "description", "attribution", "styles"] as const).filter((k) => m[k] !== undefined).map((k) => [k, m[k]])) : {};
        return {...envelope, ...specOfModel(this)};
    }

    /**
     * Names of the available bands, in input order: every band a style can read, including
     * those of `lazy` sources that are not opened yet; {@link getBands} lists the opened ones.
     *
     * @returns the band names (in the order of the spec's `bands` when it was given)
     */
    getBandNames(): string[] {
        this.syncBands();
        // In source order, whether a source is open yet or not.
        const names = new Map(this.entries().map((e) => [e.key, e.name]));
        return [...new Set(this.keys().map((k) => names.get(k)!))];
    }

    /** Every band of the model as far as finding it goes: opened bands and the bands of sources not opened yet. */
    private entries(): BandEntry[] {
        return entriesOf(this._init.bands, this._init.deferred);
    }

    /** The key of every band, opened or not: what a compiled style may read. */
    private keys(): string[] {
        return keysOf(this._init.bands, this._init.deferred);
    }

    /**
     * Compiles a style written with names, aliases and roles for a period: every mask rule, polygon rules prepared
     * for this model; then opens the bands it reads. The one step before a style is used (`setStyle`, `withStyle`,
     * `setPeriod`; `create` compiles the same way). `stillWanted` stops a preparation that a newer call made
     * useless (it then throws {@link SUPERSEDED}).
     */
    private async compile(style: BandStyle, period: string | null, stillWanted?: () => boolean): Promise<ModelStyle> {
        const compiled = await compileModelStyle(this._init, style, this.entries(), period, this.keys(), stillWanted);
        await this.openBands(compiled.requiredBands);
        this.noteClasses(compiled);
        return compiled;
    }

    /**
     * Notes the bands a style treats as classes (drawn with a class table, or tested by values or bits in a mask):
     * they are read with nearest neighbour from then on, by this model and its twins, unless their source says how
     * to resample. Between two classes there is no class: blending would draw one that is not in the data. What was
     * read of such a band before is read again.
     */
    private noteClasses(compiled: ModelStyle): void {
        const {render, mask} = compiled.style;
        const keys = new Set<string>();
        if (render.type === "pseudocolor" && render.band && typeof render.colorMap === "object" && isColorTable(render.colorMap)) keys.add(render.band);
        for (const rule of mask ?? []) if (rule.band && rule.expression === undefined && (rule.values || rule.bits)) keys.add(rule.band);
        let changed = false;
        for (const key of keys) {
            const band = this._bands.get(key) ?? this._init.bands.find((b) => b.key === key);
            for (const part of band?.parts ?? []) {
                if (part.classes || part.file.input.resampling !== undefined || part.file.resampling === "nearest") continue;
                part.classes = true;
                changed = true;
            }
            if (band && band.parts.every((p) => p.classes || p.file.resampling === "nearest")) band.info.resampling = "nearest";
        }
        if (changed) this.clearCache();
    }

    /**
     * The periods of the model, in order (see {@link GeoTiffSource.period}); empty for a model that is not a time
     * series. For a time slider.
     *
     * @returns the period labels, sorted
     *
     * @example
     * ```ts
     * // model: a time series
     * for (const period of model.getPeriods()) console.log(period);   // "2024-01", "2024-02", ...
     * ```
     */
    getPeriods(): string[] {
        return periodsOf(this.entries());
    }

    /**
     * The period the model shows: the one its style's band names mean. Null for a model without periods. Change it
     * with {@link setPeriod}.
     */
    get period(): string | null {
        return this._period;
    }

    /**
     * Shows another period: the style stays as it is, and its band names now mean the bands of that period. It
     * costs what {@link setStyle} costs: no request, unless a source of that period is not open yet (its header is
     * then read) or statistics of its bands are needed. Terrain models change their heights the same way.
     *
     * @param period a period of {@link getPeriods}
     * @returns a promise that resolves when the model shows the period
     * @throws `RangeError` (rejection) for a period the model does not have
     *
     * @example
     * ```ts
     * // model: a time series; slider: your time slider
     * slider.onchange = () => void model.setPeriod(model.getPeriods()[slider.value]);
     * ```
     */
    async setPeriod(period: string): Promise<"applied" | "superseded"> {
        const periods = this.getPeriods();
        if (!periods.includes(period)) throw new RangeError(`"${period}" is not a period of the model${periods.length ? ` (${periods.join(", ")})` : ": it has none"}`);
        if (period === this._period) return "applied";
        if (this._elevation) {
            const options = this._elevation.options;
            // The last call wins, as for imagery: an earlier one that finishes opening later changes nothing.
            const token = ++this._styleToken;
            await this.openBands(heightKeys(options.height, this.entries(), period));
            if (token !== this._styleToken) return "superseded";
            this._elevation = elevationMode([...this._init.bands], options, this.entries(), period);
            this._period = period;
            this.invalidate();
            return "applied";
        }
        const token = ++this._styleToken;
        const compiled = await superseded(this.compile(this._spec!, period, () => token === this._styleToken));
        if (compiled === SUPERSEDED) return "superseded";
        await this.ensureStatistics(compiled);
        if (token !== this._styleToken) return "superseded";
        this._period = period;
        this._style = compiled;
        this._styleListeners.forEach((l) => l());
        this.invalidate();
        return "applied";
    }

    /**
     * A twin of the model that shows another period, with the same style (or heights): for comparing two dates side
     * by side or with a swipe. Twins share files, downloads and decoded data.
     *
     * @param period a period of {@link getPeriods}
     * @returns a promise of the twin
     * @throws `RangeError` (rejection) for a period the model does not have
     *
     * @example
     * ```ts
     * // model: a time series, shown in a layer; the twin goes in a second layer for a swipe
     * const before = await model.withPeriod(model.getPeriods()[0]);
     * map.layerTree.addChild(new RasterTileSetLayer(before, {label: before.period!}));
     * ```
     */
    async withPeriod(period: string): Promise<GeoTiffTileSetModel> {
        const twin = new GeoTiffTileSetModel({...this._init, mode: this._elevation ?? {kind: "image", style: this._style!}, period: this._period, spec: this._spec});
        twin._statistics = new Map(this._statistics);
        await twin.setPeriod(period);
        return twin;
    }

    /**
     * What a name in a style means in this model: a band's name, one of its aliases or its role, of the current
     * period; or `name@period` for another period.
     *
     * @param name a name as a style or an expression would use it
     * @returns the band found and how (`via`), or null when the name finds none
     *
     * @example
     * ```ts
     * // model: Sentinel-2 from a catalog whose bands are named B02, B03, B04, B08 with roles
     * model.resolveBand("nir");   // {name: "B08", via: "role"}
     * model.resolveBand("B08");   // {name: "B08", via: "name"}
     * ```
     */
    resolveBand(name: string): ResolvedBand | null {
        const found = findBand(name, this.entries(), this._period);
        if (!found) return null;
        const {key: _key, ...band} = found;
        return band;
    }

    /**
     * Every band of the model, described once per name: what a band table shows. Unlike {@link getBands}, it lists
     * the bands of sources that are not open yet and gives one entry for a band that exists in several periods.
     *
     * @returns the bands in source order: name, role, aliases, title, unit, wavelength, data type, the periods the
     *   band has (empty when it has none) and whether a source of it is open
     *
     * @example
     * ```ts
     * // model: any model
     * for (const b of model.describeBands()) console.log(b.name, b.role ?? "", b.title ?? "", b.periods.join(" "));
     * ```
     */
    describeBands(): BandOverview[] {
        this.syncBands();
        const out = new Map<string, BandOverview>();
        const add = (d: BandDescription, period: string | undefined, opened: boolean) => {
            const entry = out.get(d.name) ?? {name: d.name, periods: [], opened: false};
            // The first source that says something about the band is believed.
            entry.role ??= d.role;
            entry.title ??= d.title;
            entry.unit ??= d.unit;
            entry.wavelength ??= d.wavelength;
            entry.dataType ??= d.dataType;
            if (d.aliases?.length) entry.aliases = [...new Set([...(entry.aliases ?? []), ...d.aliases])];
            if (period !== undefined && !entry.periods.includes(period)) entry.periods.push(period);
            entry.opened ||= opened;
            out.set(d.name, entry);
        };
        const order = this.keys();
        const opened = [...this._bands.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
        for (const b of opened) add(b.info, b.info.period, true);
        for (const p of this._init.deferred?.pending ?? []) for (const d of p.bands) add(d, p.input.period, false);
        for (const entry of out.values()) entry.periods.sort();
        const names = this.getBandNames();
        return [...out.values()].sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
    }

    /**
     * The roles the bands of the current period have (`"red"`, `"nir"`, ...): what a style may use in place of
     * names. For choosing ready-made styles: `presetsFor([...model.getBandNames(), ...model.getRoles()])`.
     *
     * @returns the roles, in band order
     */
    getRoles(): string[] {
        return [...new Set(this.entries().filter((e) => e.role && (e.period === undefined || e.period === this._period)).map((e) => e.role!))];
    }

    /**
     * Details of every opened band, including all sources of mosaic bands. Bands of `lazy` sources that are
     * not opened yet (no style has read them) are not listed: their details are known once the files are opened.
     *
     * @returns a copy of the {@link BandInfo} of each opened band, in the order they were opened
     */
    getBands(): BandInfo[] {
        this.syncBands();
        return [...this._bands.values()].map((b) => ({...b.info, aliases: [...b.info.aliases], locations: b.info.locations.map((l) => ({...l}))}));
    }

    /**
     * Whether this is a terrain model (`terrain` in the spec, or made with {@link toTerrain}): it
     * has no style, and goes on the map as LuciadRIA's elevation. Same as `dataType === RasterDataType.ELEVATION` (LuciadRIA's property),
     * without importing LuciadRIA's enum.
     */
    get isTerrain(): boolean {
        return this._elevation !== null;
    }

    /**
     * The style in use (imagery models).
     *
     * @returns the style last applied (by `GeoTiffTileSetModel.create`, or by a {@link setStyle} whose statistics are ready); null for
     *   elevation models
     */
    getStyle(): BandStyle | null {
        return this._spec;
    }

    /**
     * The height of an elevation model.
     *
     * @returns the band name or expression that gives the heights, with the tile size and the nodata height (when
     *   set); null for imagery models
     */
    getTerrain(): {
        /** Band name or expression that gives the heights. */
        height: string;
        /** Number of samples along each side of a tile. */
        tileSize: number;
        /** Height delivered where there is no data, when set. */
        noDataHeight?: number;
    } | null {
        const e = this._elevation;
        if (!e) return null;
        return {height: e.height, tileSize: e.tileSize, ...(Number.isNaN(e.noDataHeight) ? {} : {noDataHeight: e.noDataHeight})};
    }

    /**
     * Applies a new style (imagery models). Asynchronous: the method never throws, every problem rejects the
     * returned promise. The style is validated first, before anything is read. The promise resolves once the
     * statistics the style needs are available, the style is applied and the layer has been invalidated.
     *
     * Requests: none when the bands the style reads are already in the decoded tile cache and its statistics are
     * known. A style that reads other bands costs reads for its statistics (only the new bands of the statistics
     * grid) and for the visible tiles. Bands of `lazy` sources that are not opened yet are opened first: the
     * header of each of their files is read once, for this model and its twins.
     *
     * The style is applied once its statistics exist: until then the layer keeps drawing the previous style. When
     * calls overlap, the last one wins; earlier ones resolve without applying their style. Style change listeners
     * are called when the style is applied. Tiles that are loading when the style changes are not lost: LuciadRIA
     * re-requests them after the invalidation, and their reads in flight continue and fill the cache.
     *
     * @param style the new style
     * @returns a promise that resolves when the style is applied (or superseded by a later call)
     * @throws {@link StyleError} (rejection) when the style is invalid for the bands, or a polygon mask rule's
     *   GeoJSON is (codes `geojson.*`, since 1.3.0); `path` names the property, and the current style stays in use
     * @throws {@link GeoTiffModelError} (rejection) when an asset the style needs cannot be opened (code `"file.load-failed"`)
     *   or uses another reference (`"reference.mismatch"`); the current style stays in use, and a later call retries
     * @throws `RangeError` (rejection) for an elevation model (make an imagery twin with {@link withStyle})
     *
     * @example
     * ```ts
     * // model: a GeoTiffTileSetModel with bands "red" and "nir"
     * await model.setStyle({
     *   render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9]},
     * });
     * ```
     */
    async setStyle(style: BandStyle | string): Promise<"applied" | "superseded"> {
        if (this._elevation) throw new RangeError("A terrain model has no style: make an imagery twin with toImagery(style)");
        if (typeof style === "string") style = presetStyle(style, undefined, this);
        const token = ++this._styleToken;
        const compiled = await superseded(this.compile(style, this._period, () => token === this._styleToken));
        if (compiled === SUPERSEDED) return "superseded";
        await this.ensureStatistics(compiled);
        if (token !== this._styleToken) return "superseded";
        this._style = compiled;
        this._spec = style;
        this._styleListeners.forEach((l) => l());
        this.invalidate();
        return "applied";
    }

    /**
     * An imagery twin over the same files with another style, for example a true-colour twin to compare against
     * with a swipe, or a coloured view of an elevation model. It shares the open files, downloads, decoded blocks
     * and the decoded tile cache: data read by one is not read again by the other.
     *
     * The twin has its own statistics and style change listeners; read error listeners, the source, the band names
     * and the HTTP options are shared. It starts with this model's statistics region (the last
     * {@link computeStatistics} region, else the whole data extent) and with copies of its statistics, so that a
     * swipe between the two compares the same stretch for the same source. Statistics its style needs beyond
     * those are computed over that region before the promise resolves, reusing the band values of the statistics
     * grid this model has already read. Later {@link computeStatistics} calls on either model change only that
     * model's region.
     *
     * @param style the style of the new model
     * @returns a promise for the imagery twin
     * @throws {@link StyleError} (rejection) when the style is invalid for the bands, or a polygon mask rule's
     *   GeoJSON is (codes `geojson.*`)
     *
     * @example
     * ```ts
     * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
     *
     * const map = ...;                         // your LuciadRIA WebGLMap
     * // model: a GeoTiffTileSetModel with bands "red", "green" and "blue", already on the map
     * const trueColour = await model.withStyle({render: {type: "rgb", red: "red", green: "green", blue: "blue"}});
     * map.layerTree.addChild(new RasterTileSetLayer(trueColour, {label: "True colour"}));
     * ```
     */
    async withStyle(style: BandStyle | string): Promise<GeoTiffImageryModel> {
        if (typeof style === "string") style = presetStyle(style, undefined, this);
        const compiled = await this.compile(style, this._period);
        const twin = new GeoTiffTileSetModel({...this._init, mode: {kind: "image", style: compiled}, period: this._period, spec: style,
            options: {...this._init.options, dataType: RasterDataType.IMAGE}});
        // Same statistics region (and the statistics already known for it), so twins draw the same stretches.
        twin._statistics = new Map(this._statistics);
        const sample = this._statisticsSample;
        if (sample) twin._statisticsSample = {...sample, bands: {...sample.bands}};
        await twin.ensureStatistics(compiled);
        return twin as GeoTiffImageryModel;
    }

    /**
     * An imagery twin of a terrain model: the heights (or any band of the files) drawn with a style, for example a
     * colour ramp over the terrain it is draped on. The same as {@link withStyle}, under the name that says what a
     * terrain model becomes. It shares the open files, downloads and decoded data with this model.
     *
     * @param style the style of the twin, or the id of a ready-made one
     * @returns a promise for the imagery twin
     * @throws {@link StyleError} (rejection) when the style is invalid for the bands
     *
     * @example
     * ```ts
     * const terrain = await GeoTiffTileSetModel.create({url: demUrl, terrain: true});
     * const coloured = await terrain.toImagery({render: {type: "pseudocolor", band: "b1", colorMap: "terrain"}});
     * ```
     */
    toImagery(style: BandStyle | string): Promise<GeoTiffImageryModel> {
        return this.withStyle(style);
    }

    /**
     * An elevation twin over the same files: the bands served as terrain. It shares the open files, downloads,
     * decoded blocks and decoded tiles with this model, so showing one DEM as terrain and as a coloured layer reads
     * nothing twice. Creating the twin makes no requests.
     *
     * @param elevation which values are the heights, tile size and nodata height, see {@link TerrainOptions}.
     *   Default: the elevation options of this model when it is an elevation model, else none (one band).
     * @returns a promise for the elevation twin
     * @throws `RangeError` (rejection) when the model has several bands and `height` is missing (the
     *   message lists the bands), or `noDataHeight` is not finite
     * @throws {@link StyleError} (rejection) when `height` is not a band or a valid expression over the
     *   bands; `path` is `terrain.height`
     * @throws {@link GeoTiffModelError} (rejection) with code `"elevation.invalid-band"` when a band of the height cannot
     *   hold heights
     *
     * @example
     * ```ts
     * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
     *
     * const map = ...;                         // your LuciadRIA WebGLMap
     * // model: a GeoTiffTileSetModel of a DEM, shown as imagery
     * const terrain = await model.toTerrain();
     * map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
     * ```
     */
    async toTerrain(elevation?: TerrainOptions): Promise<GeoTiffTerrainModel> {
        const options = elevation ?? this._elevation?.options ?? {};
        checkElevationNumbers(options);
        await this.openBands(heightKeys(options.height, this.entries(), this._period));
        const mode = elevationMode([...this._init.bands], options, this.entries(), this._period);
        return new GeoTiffTileSetModel({...this._init, mode, period: this._period, spec: null,
            options: {...this._init.options, dataType: RasterDataType.ELEVATION, elevation: options}}) as GeoTiffTerrainModel;
    }

    /**
     * Registers a listener that is called after each {@link setStyle}, once the new style is applied.
     *
     * @param listener called without arguments; read the new style with {@link getStyle}
     * @returns a handle whose `remove()` unregisters the listener
     */
    addStyleChangeListener(listener: () => void): {
        /** Unregisters the listener. */
        remove(): void;
    } {
        this._styleListeners.add(listener);
        return {remove: () => { this._styleListeners.delete(listener); }};
    }

    /**
     * Statistics of the style's sources, computed when missing (also for styles that do not need them, such as
     * fixed stretches: for histograms in a user interface). Same region as the last {@link computeStatistics}.
     *
     * @returns a promise for the statistics, one entry per source of the style (see {@link getStatistics}); empty
     *   for elevation models
     */
    async requestStatistics(): Promise<(BandStatistics | null)[]> {
        if (!this._style) return [];
        await this.ensureStatistics(this._style, true);
        return this.getStatistics();
    }

    /**
     * Statistics of the style's sources (null where not computed or no valid data).
     *
     * A source (a "value source") is a band or expression of the style: the red, green and blue channels of an RGB
     * render, the band or expression of a pseudocolor render, the `sources` of a custom render. It is not the same
     * as the model's source ({@link spec}). Statistics leave out missing data and pixels hidden by the style's
     * mask. They are kept per source and mask, so a later style with the same source and mask reuses them.
     *
     * @returns one entry per source of the style, in order; null where not computed or without valid data; empty
     *   for elevation models
     */
    getStatistics(): (BandStatistics | null)[] {
        const style = this._style;
        if (!style) return [];
        return style.sources.map((s) => this._statistics.get(this.statisticsKey(style, s.key)) ?? null);
    }

    /**
     * The stretch ranges in effect for the style's sources.
     *
     * @returns one resolved stretch per source of the style, in order, computed from the current statistics; empty
     *   for elevation models
     */
    getResolvedStretches(): ResolvedStretch[] {
        return this._style ? this._style.resolveStretches(this.getStatistics()) : [];
    }

    /**
     * A legend for the current style, using the resolved stretch ranges.
     *
     * @returns a ramp (with a CSS gradient and stops in data units), a class table, the three RGB channels with
     *   their ranges, or for function colour maps and custom renders only the range, see {@link Legend}; null for
     *   elevation models
     *
     * @example
     * ```ts
     * // model: a GeoTiffTileSetModel with a pseudocolor style
     * const legend = model.getLegend();
     * if (legend?.kind === "ramp") {
     *   legendElement.style.background = legend.gradient;  // legendElement: an HTMLElement of the application
     *   legendElement.title = `${legend.min} – ${legend.max}`;
     * }
     * ```
     */
    getLegend(): Legend | null {
        if (!this._style) return null;
        const legend = legendOf(this._style, this.getStatistics());
        // Titled as the style's author wrote its bands: `red`, not the band of the period shown that it means.
        const written = renderSources(this._spec!.render);
        if (legend.kind === "rgb") legend.channels.forEach((c, i) => { c.source = written[i]?.key ?? c.source; });
        else if (written[0]) legend.title = written[0].key;
        return legend;
    }

    /**
     * Recomputes the statistics of the style's sources from a sample of `bounds` (in the model reference), or of
     * the whole data extent. Use it for a stretch adapted to the current view. Invalidates the layer.
     *
     * Statistics are never updated by themselves: without this call they describe the whole data extent, and
     * colours stay the same while the user pans and zooms. After this call they describe the region until the
     * next call.
     *
     * The region is clipped to the data extent and sampled on a grid with `statisticsSize` points along its longer
     * side. Each input is read from the overview whose pixels match the grid spacing, so a small region is read at
     * a finer resolution than the whole extent. The new statistics replace the old ones as a whole once computed;
     * until then tiles keep using the old ones. Later style changes compute their statistics over the same region,
     * and twins made afterwards with {@link withStyle} start with it; twins that already exist keep their own.
     * When the region does not overlap the data, nothing is computed and the current statistics are returned.
     * Elevation models have no statistics.
     *
     * @param bounds the region, as LuciadRIA `Bounds` or `[minX, minY, maxX, maxY]`, in the model reference.
     *   Default: the whole data extent.
     * @returns a promise for the new statistics, one entry per source of the style (see {@link getStatistics})
     *
     * @example
     * ```ts
     * import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
     *
     * const map = ...;                         // your LuciadRIA WebGLMap
     * // model: a GeoTiffTileSetModel on the map
     * const visible = createTransformation(map.reference, model.reference).transformBounds(map.mapBounds);
     * await model.computeStatistics(visible);  // stretch for the current view
     * await model.computeStatistics();         // back to statistics of the whole data extent
     * ```
     */
    async computeStatistics(bounds?: Bounds | [number, number, number, number]): Promise<(BandStatistics | null)[]> {
        const style = this._style;
        if (!style) return [];
        const area = bounds
            ? (Array.isArray(bounds) ? bounds : [bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height]) as [number, number, number, number]
            : this._extent;
        const [e0, e1, e2, e3] = this._extent;
        const clipped: [number, number, number, number] = [Math.max(area[0], e0), Math.max(area[1], e1), Math.min(area[2], e2), Math.min(area[3], e3)];
        if (!(clipped[2] > clipped[0] && clipped[3] > clipped[1])) return this.getStatistics();
        const next = new Map<string, BandStatistics | null>();
        const sample = await this.computeStatisticsFor(style, clipped, next, null);
        this._statistics = next;
        this._statisticsSample = sample;
        if (this._style !== style) await this.ensureStatistics(this._style!);
        this.invalidate();
        return this.getStatistics();
    }

    /**
     * Band values at a point, and the values of the style's sources (for elevation models: `height`).
     * `options.bands` limits the bands read (default: all); the bands the style or the height needs are always
     * included. Returns null outside the data extent.
     *
     * The point is in the model reference (`model.reference`), not in map or view coordinates: transform a mouse
     * position first, as in the example. Imagery values are read from the full-resolution image of each input
     * (not from the tile cache), with the input's resampling; elevation heights are interpolated from the finest
     * image. Each call makes range requests unless the blocks are among the fetched bytes kept in memory. Values
     * have scale and offset applied; missing data is NaN. Mosaic bands give the first input with data. Unknown
     * names in `options.bands` are ignored.
     *
     * @param x x coordinate in the model reference
     * @param y y coordinate in the model reference
     * @param options `bands`: names of the bands to read. Default: all bands.
     * @returns a promise for the values, or for null when the point lies outside the data extent. `sources` is
     *   keyed by the source's text: the band name, the expression as written (trimmed), or the JSON text of a
     *   JSON-array expression.
     *
     * @example
     * ```ts
     * import {createPoint} from "@luciad/ria/shape/ShapeFactory.js";
     * import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
     * import {LocationMode} from "@luciad/ria/transformation/LocationMode.js";
     *
     * const map = ...;                         // your LuciadRIA WebGLMap
     * // model: a GeoTiffTileSetModel with bands "red" and "nir" and an NDVI style, on the map
     * const mapToModel = createTransformation(map.reference, model.reference);
     * map.domNode.addEventListener("click", async (event: MouseEvent) => {
     *   const rect = map.domNode.getBoundingClientRect();
     *   const viewPoint = createPoint(null, [event.clientX - rect.left, event.clientY - rect.top]);
     *   try {
     *     const mapPoint = map.getViewToMapTransformation(LocationMode.CLOSEST_SURFACE).transform(viewPoint);
     *     const p = mapToModel.transform(mapPoint);
     *     const values = await model.getValuesAt(p.x, p.y, {bands: ["red", "nir"]});
     *     if (values) console.log(values.bands.red, values.bands.nir, values.sources["(nir - red) / (nir + red)"]);
     *   } catch {
     *     // the click is not on the earth, or outside the model reference's domain
     *   }
     * });
     * ```
     */
    async getValuesAt(x: number, y: number, options: {
        /** Names of the bands to read. Default: all bands. */
        bands?: string[];
    } = {}): Promise<{
        /** Value of each band read, by band name. */
        bands: Record<string, number>;
        /** Value of each source of the style (band name or expression text, as in the legend), or `height`. */
        sources: Record<string, number>;
    } | null> {
        const [minX, minY, maxX, maxY] = this._extent;
        if (x < minX || x > maxX || y < minY || y > maxY) return null;
        const finest = Math.min(...this._files.map((f) => f.grids[0].resX));
        const lattice: Lattice = {xs: Float64Array.of(x), ys: Float64Array.of(y), spacingX: finest, spacingY: finest};
        const required = this._style ? this._style.requiredBands : this._elevation!.requiredBands;
        const entries = this.entries();
        const asked = options.bands?.map((b) => findBand(b, entries, this._period)?.key).filter((k): k is string => k !== undefined);
        if (asked) await this.openBands(asked);
        const names = asked
            ? [...new Set([...asked, ...required])]   // a band asked for that has no file here reads as NaN
            : [...this._bands.keys()];
        const arrays = this._elevation
            ? await this.sampleHeights(names, lattice.xs, lattice.ys, finest, finest, null)
            : await this.sampleBands(names, lattice, null, true);
        // A band of the current period (or without one) goes by its name; a band of another period by name@period.
        const bands: Record<string, number> = {};
        for (const key of names) {
            const info = this._bands.get(key)?.info ?? entries.find((e) => e.key === key)!;
            bands[info.period === undefined || info.period === this._period ? info.name : key] = arrays[key][0];
        }
        const sources: Record<string, number> = {};
        if (this._style) {
            const values = this._style.evaluate(arrays, 1);
            // Keyed as the style's author wrote its channels.
            const written = renderSources(this._spec!.render);
            this._style.sources.forEach((s, i) => { sources[written[i]?.key ?? s.key] = values[i][0]; });
        } else {
            sources.height = this._elevation!.evaluate(arrays, 1)[0];
        }
        return {bands, sources};
    }

    /**
     * Registers a listener for read errors, see {@link GeoTiffReadError}: data of a file that cannot be read while
     * serving tiles or statistics. The affected values are then read from a finer image (elevation) or missing (no
     * data). Each combination of file and image is reported once; an outage (requests that
     * do not get through) once each time it happens. Listeners are shared with twins
     * ({@link withStyle}, {@link toTerrain}), which read the same files. While at least one listener is registered
     * the model does not log these errors itself.
     *
     * @param listener called with each {@link GeoTiffReadError}
     * @returns a handle whose `remove()` unregisters the listener
     */
    addReadErrorListener(listener: GeoTiffReadErrorListener): {
        /** Unregisters the listener. */
        remove(): void;
    } {
        this._shared.listeners.add(listener);
        return {remove: () => { this._shared.listeners.delete(listener); }};
    }

    /**
     * Timing counters since creation.
     *
     * @returns tile counts, average read and render times, and the bytes in the decoded tile cache (shared with
     *   twins)
     */
    getPerformance(): ModelPerformance {
        const p = this._perf;
        return {tiles: p.tiles, cacheHits: p.cacheHits, readMs: p.reads ? p.readMs / p.reads : 0,
            renderMs: p.tiles ? p.renderMs / p.tiles : 0, cacheBytes: this._shared.bytes};
    }

    /**
     * Extent of the data `[minX, minY, maxX, maxY]` in the model reference.
     *
     * @returns a copy of the union of the outer pixel edges of all sources (the tile set bounds can be different)
     */
    getDataExtent(): [number, number, number, number] {
        return [...this._extent];
    }

    /**
     * Releases the decoded tile cache (shared with twins). Tiles drawn afterwards read their band values again.
     * Reads in flight still complete into the cache.
     */
    clearCache(): void {
        this._shared.entries.clear();
        this._shared.bytes = 0;
    }

    /**
     * Releases the model, for example when its layer is removed from the map: its statistics, style listeners and
     * read error listeners are dropped and it delivers no more tiles (LuciadRIA gets an error for each). The data
     * shared with twins (decoded tiles, decoded blocks, fetched bytes, open files) is released with the last of
     * them to be disposed. Remove the layer from the map first. Calling it again does nothing.
     *
     * @example
     * ```ts
     * const map = ...;     // your LuciadRIA WebGLMap
     * const layer = ...;   // a RasterTileSetLayer of a GeoTiffTileSetModel, on the map
     * map.layerTree.removeChild(layer);
     * (layer.model as GeoTiffTileSetModel).dispose();
     * ```
     */
    dispose(): void {
        if (this._disposed) return;
        this._disposed = true;
        this._statistics.clear();
        this._statisticsSample = null;
        this._styleListeners.clear();
        const shared = this._shared;
        if (--shared.models > 0) return;
        shared.entries.clear();
        shared.bytes = 0;
        shared.inflight.clear();
        shared.listeners.clear();
        for (const file of this._init.files) {
            file.blocks.clear();
            // Drops geotiff.js' cache of fetched bytes (and closes a file reader).
            void Promise.resolve((file.tiff as unknown as { close?: () => unknown }).close?.()).catch(() => undefined);
        }
    }

    /**
     * Information about the first GeoTIFF of the model: size, tiling, bands, pixel layout and reference. Step 1
     * (capabilities) for a single file; see also {@link GeoTiffTileSetModel.infoFromURL}.
     *
     * @returns the information of the first file (since 1.1.0 with its `tileMatrix`, judged with this model's limits)
     */
    getModelInfo(): GeoTiffTileSetModelInfo {
        const file = this._files[0];
        const {resolutions, ...facts} = factsOfFile.get(file.tiff)!;
        const tileMatrix = tileMatrixOf(file.images).map((t) => ({...t, resolution: resolutions[t.zoom]}));
        return {...describeImage(file.images, file.tiff), ...facts, tileMatrix};
    }

    /**
     * Cookies and HTTP authentication of the next requests (LuciadRIA's option): `true` = `"include"`, `false` or
     * unset = `"same-origin"`, or a fetch mode. Shared with twins; nothing already read is read again.
     *
     * @returns the current value
     */
    get credentials(): boolean | RequestCredentials | undefined {
        return this._shared.http.credentials;
    }

    /**
     * Sets the credentials mode of the next requests.
     *
     * @param value the new value
     */
    set credentials(value: boolean | RequestCredentials | undefined) {
        this._shared.http.credentials = value;
    }

    /**
     * Headers of the next requests to the intended servers. Set it to renew an expiring token: new requests use the
     * new value at once, without rebuilding the model; nothing already read is read again. Shared with twins.
     *
     * It applies to the sources that get the model's options (see {@link GeoTiffRuntime.access}) and have no
     * `requestHeaders` of their own. A source with `access: "none"` never gets it; a source with an `access` hook
     * renews its tokens there: the hook is called for every request.
     *
     * @returns the current headers, or null/undefined for none
     *
     * @example
     * ```ts
     * // model: a GeoTiffTileSetModel created with requestHeaders; token: a renewed token of the application
     * model.requestHeaders = {Authorization: `Bearer ${token}`};
     * ```
     */
    get requestHeaders(): HttpRequestHeaders | null | undefined {
        return this._shared.http.requestHeaders;
    }

    /**
     * Sets the headers of the next requests.
     *
     * @param value the new headers, or null for none
     */
    set requestHeaders(value: HttpRequestHeaders | null | undefined) {
        this._shared.http.requestHeaders = value;
    }

    /**
     * Query parameters of the next requests to the intended servers (`{token: "…"}`), as {@link requestHeaders}.
     *
     * @returns the current parameters, or null/undefined for none
     */
    get requestParameters(): HttpRequestParameters | null | undefined {
        return this._shared.http.requestParameters;
    }

    /**
     * Sets the query parameters of the next requests.
     *
     * @param value the new parameters, or null for none
     */
    set requestParameters(value: HttpRequestParameters | null | undefined) {
        this._shared.http.requestParameters = value;
    }

    /**
     * Reads the header of a GeoTIFF and returns what is known about it, without creating a model: step 1
     * (capabilities) for a single file.
     *
     * Use it to decide how to show a file (imagery or elevation, bands) before creating the model. The file does not
     * need to be a COG. When the file declares no EPSG reference, `crsName` is read from a `.prj` file next to it,
     * if there is one. It reads the header as {@link create} does (whole 64 KiB range requests, usually one), plus
     * at most one `.prj` request, and no pixel data. `url` is used as given: no signers, no `rewriteUrl`. `crsName`
     * is not checked against LuciadRIA's known references. `bands` counts the file's samples, so band names are
     * `b1`…`bN` unless the file has GDAL band descriptions (see {@link GeoTiffSource.bands}).
     *
     * Since 1.1.0 it also reports, for the application to decide on: `projection` (the EPSG code the file declares,
     * the `.prj` text as it is, or the GeoKeys of a projection without a code; nothing is resolved), `view` (whether
     * it can be shown and from which zoom, judged with `options.limits`), `cog`, `fileSize`, `rangeRequests`,
     * `extent`, `compression`, `colour` and `fileBands`. A `blob:` URL is read with range requests too; for a `File`
     * see {@link infoFromFile}.
     *
     * @param url URL of the GeoTIFF
     * @param options HTTP options for the requests (default none), and the `limits` and `tileSize` the verdict is
     *   judged with (default those of `create`)
     * @returns a promise for the information, including `tileMatrix`: one entry per image, full resolution first
     * @throws {@link GeoTiffModelError} with code `"file.load-failed"` when the file cannot be read
     *
     * @example
     * ```ts
     * const url = ...;                         // URL of a GeoTIFF, provided by the application
     * const info = await GeoTiffTileSetModel.infoFromURL(url);
     * console.log(`${info.width} x ${info.height}, ${info.bands} band(s), ${info.crsName}, COG: ${info.isCog}`);
     * if (info.view.status === "too-large") throw new Error(info.view.problems[0].message);
     * const model = await GeoTiffTileSetModel.create({url, ...(info.canBeElevation && info.bands === 1 ? {terrain: true} : {})});
     * ```
     */
    static async infoFromURL(url: string, options: GetInfoGeotiffFromUrlOptions = {}): Promise<GeoTiffTileSetModelInfo> {
        const tiff = await openURL(url, () => options);
        const images = await readImages(tiff);
        await probeOpened(tiff);
        const info = describeImage(images.filter((image) => !isMaskImage(image)), tiff);
        info.tileMatrix = tileMatrixOf(images);
        const prj = info.crsName ? null : await readPrjText(url, options);
        if (!info.crsName) info.crsName = identifierOfPrj(prj);
        const {resolutions, ...facts} = await infoFacts(tiff, images, {...options, wkt: prj});
        info.tileMatrix = info.tileMatrix.map((t) => ({...t, resolution: resolutions[t.zoom]}));
        return {...info, ...facts};
    }

    /**
     * Reads the header of a local GeoTIFF (a `File` the user picked or dropped, or any `Blob`) and returns what is
     * known about it, without creating a model: the same information as {@link infoFromURL}, read with
     * `Blob.slice`. No `.prj` is looked for (a browser cannot read a file next to another); give it as `options.prj`
     * when the application has it.
     *
     * @param file the GeoTIFF
     * @param options the `.prj`, and the limits of the verdict
     * @returns a promise for the information
     * @throws {@link GeoTiffModelError} with code `"file.load-failed"` when the file cannot be read
     *
     * @example
     * ```ts
     * const file = ...;                        // a File the user dropped on the map
     * const info = await GeoTiffTileSetModel.infoFromFile(file);
     * if (info.view.status === "too-large") console.warn(info.view.problems[0].message);
     * const projection = info.projection.epsg ?? info.projection.wkt;   // for the application to resolve, or ask for
     * ```
     *
     * @since 1.1.0
     */
    static async infoFromFile(file: Blob, options: InfoFromFileOptions = {}): Promise<GeoTiffTileSetModelInfo> {
        let tiff: GeoTIFF;
        try {
            // fromBlob reads slices with FileReader (browsers); elsewhere the Blob is read whole.
            tiff = typeof FileReader !== "undefined" ? await fromBlob(file) : await fromArrayBuffer(await file.arrayBuffer());
        } catch (error) {
            throw new GeoTiffModelError("Error loading GeoTIFF file from a Blob", "ERROR_LOADING_FILE", {error});
        }
        const images = await readImages(tiff);
        await probeOpened(tiff);
        const info = describeImage(images.filter((image) => !isMaskImage(image)), tiff);
        info.tileMatrix = tileMatrixOf(images);
        const prj = options.prj === undefined ? null : typeof options.prj === "string" ? options.prj.trim() || null : (await options.prj.text()).trim() || null;
        if (!info.crsName) info.crsName = identifierOfPrj(prj);
        const {resolutions, ...facts} = await infoFacts(tiff, images, {...options, wkt: prj});
        info.tileMatrix = info.tileMatrix.map((t) => ({...t, resolution: resolutions[t.zoom]}));
        return {...info, ...facts, fileSize: file.size, rangeRequests: true};
    }

    // ------------------------------------------------------------------------------------------------- tiles

    /**
     * Not used: this model delivers its tiles through {@link getTileData}. Always calls `onError` with an `Error`.
     *
     * @param tile the requested tile
     * @param _s not called
     * @param onError called with the tile and an `Error`
     */
    override getImage(tile: TileCoordinate, _s: unknown, onError: (tile: TileCoordinate, error?: unknown) => void): void {
        onError(tile, new Error("GeoTiffTileSetModel delivers tiles through getTileData"));
    }

    /**
     * Delivers one tile; called by LuciadRIA.
     *
     * Imagery: the band values the style needs are taken from the decoded tile cache, or read (from the most
     * suitable image of each file) and cached, then the style renders an RGBA tile of `tileSize` pixels. Elevation:
     * heights are interpolated at the tile's sample positions (falling back to a finer image when an overview
     * cannot be read) and delivered as a LuciadFusion LuciadElev0 PNG. Reads in flight are shared and never
     * cancelled: a tile requested again after an abort joins the read.
     *
     * @param tile the requested tile
     * @param onSuccess called with the tile and its data, unless the request was aborted
     * @param onError called with the tile and the error when the tile cannot be produced; not called for aborted
     *   requests
     * @param signal LuciadRIA's abort signal for the request
     */
    override getTileData(
        tile: TileCoordinate,
        onSuccess: (tile: TileCoordinate, data: TileData) => void,
        onError: (tile: TileCoordinate, error: unknown) => void,
        signal: AbortSignal | null,
    ): void {
        if (this._disposed) {
            onError(tile, new Error("The GeoTiffTileSetModel was disposed"));
            return;
        }
        const run = this._elevation ? this.elevationTile(tile, this._elevation, signal) : this.renderTile(tile, signal);
        // What the host's callbacks throw is the host's: it is said on the console, with the tile, and does not
        // become an unhandled rejection (nor an error of a tile that was read well).
        const hand = (what: () => void) => {
            if (signal?.aborted) return;
            try {
                what();
            } catch (e) {
                console.error(`ria-geotiff: the callback of tile ${tile.level}/${tile.x}/${tile.y} threw`, e);
            }
        };
        run.then((data) => hand(() => onSuccess(tile, data)), (error) => hand(() => onError(tile, error)));
    }

    /** Band values of a tile from the cache, else read once (shared by concurrent requests and twins). */
    private async tileBands(names: string[], key: string, read: (names: string[]) => Promise<BandArrays>, signal: AbortSignal | null): Promise<BandArrays> {
        const bands: BandArrays = {};
        const missing: string[] = [];
        for (const name of names) {
            const cached = this.cacheGet(`${name}@${key}`);
            if (cached) bands[name] = cached;
            else missing.push(name);
        }
        this._perf.tiles++;
        if (missing.length === 0) {
            this._perf.cacheHits++;
            return bands;
        }
        // Reads are shared and never cancelled: LuciadRIA aborts the pending tiles of a layer when it is invalidated
        // (every restyle), and the re-requested tiles need exactly the same band data.
        const inflight = this._shared.inflight;
        const toRead = missing.filter((name) => !inflight.has(`${name}@${key}`));
        if (toRead.length) {
            const start = now();
            const reading = read(toRead).then((values) => {
                for (const name of toRead) this.cachePut(`${name}@${key}`, values[name]);
                this._perf.reads++;
                this._perf.readMs += now() - start;
                return values;
            }).finally(() => {
                for (const name of toRead) inflight.delete(`${name}@${key}`);
            });
            for (const name of toRead) inflight.set(`${name}@${key}`, reading.then((values) => values[name]));
        }
        const values = await Promise.all(missing.map((name) => inflight.get(`${name}@${key}`)
            ?? Promise.resolve(this.cacheGet(`${name}@${key}`)!)));
        missing.forEach((name, i) => { bands[name] = values[i]; });
        if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
        return bands;
    }

    private async renderTile(tile: TileCoordinate, signal: AbortSignal | null): Promise<TileData> {
        const n = this._tileSize;
        const style = this._style!;
        // Never draw with a fallback stretch: a region change (computeStatistics) can race a restyle.
        if (!this.statisticsReady(style)) await this.ensureStatistics(style);
        // Polygon mask rules first (they need positions only): a tile they hide entirely is not read.
        let hidden: Uint8Array | null = null;
        if (style.hideAt) {
            const b = this.getTileBounds(tile);
            const lattice = latticeOf(b.x, b.y, b.x + b.width, b.y + b.height, n, n);
            hidden = new Uint8Array(n * n);
            style.hideAt(lattice.xs, lattice.ys, hidden);
            let all = true;
            for (let i = 0; i < hidden.length && all; i++) all = hidden[i] === 1;
            if (all) {
                return {data: new ArrayBuffer(n * n * 4), pixelFormat: PixelFormat.RGBA_8888, width: n, height: n};
            }
        }
        const fast = await this.fastRgbTile(tile, style).catch(() => null);
        if (fast) return hidden ? withHidden(fast, hidden) : fast;
        const key = `i${n}:${tile.level}/${tile.x}/${tile.y}`;
        const bands = await this.tileBands(style.requiredBands, key, (names) => {
            const b = this.getTileBounds(tile);
            return this.sampleBands(names, latticeOf(b.x, b.y, b.x + b.width, b.y + b.height, n, n), null, false);
        }, signal);
        const start = now();
        const rgba = style.render(bands, n * n, this.getStatistics());
        if (hidden) for (let i = 0; i < hidden.length; i++) if (hidden[i]) rgba.fill(0, 4 * i, 4 * i + 4);
        this._perf.renderMs += now() - start;
        return {data: rgba.buffer as ArrayBuffer, pixelFormat: PixelFormat.RGBA_8888, width: n, height: n};
    }

    /**
     * Fast path for RGB composites of three 8-bit bands of one file, on tiles whose pixels coincide with the
     * pixels of an image of the file: the bytes go through a 256-entry table per channel, without resampling or
     * the decoded tile cache. Returns null when the tile does not qualify.
     */
    private async fastRgbTile(tile: TileCoordinate, style: CompiledStyle): Promise<TileData | null> {
        const render = style.style.render;
        // Polygon mask rules do not stop it: they are applied to its output.
        if (render.type !== "rgb" || style.style.mask?.some((rule) => rule.geometry === undefined) || (render.saturation ?? 1) !== 1) return null;
        if (style.sources.some((s) => !s.band)) return null;
        const sources = style.sources.map((s) => this._bands.get(s.band!)!);
        if (sources.some((s) => s.parts.length !== 1)) return null;
        const file = sources[0].parts[0].file;
        if (sources.some((s) => s.parts[0].file !== file || s.parts[0].scale !== 1 || s.parts[0].offset !== 0)) return null;
        const main = file.images[0];
        if (file.colourModel || file.nodata !== null || file.masks.some(Boolean) || bitsPerSampleOf(main) !== 8 || sampleFormatOf(main) !== 1) return null;
        const n = this._tileSize;
        const b = this.getTileBounds(tile);
        const spacingX = b.width / n, spacingY = b.height / n;
        const k = chooseImage(file.grids, spacingX, spacingY);
        const grid = file.grids[k];
        const aligned = (v: number) => Math.abs(v - Math.round(v)) < 1e-6;
        const c0 = columnOf(grid, b.x + spacingX / 2), r0 = rowOf(grid, b.y + b.height - spacingY / 2);
        if (Math.abs(spacingX / grid.resX - 1) > 1e-9 || Math.abs(spacingY / grid.resY - 1) > 1e-9 || !aligned(c0) || !aligned(r0)) return null;
        const left = Math.round(c0), top = Math.round(r0);
        const x0 = Math.max(0, left), y0 = Math.max(0, top);
        const x1 = Math.min(grid.width, left + n), y1 = Math.min(grid.height, top + n);
        const start = now();
        const out = new Uint8ClampedArray(n * n * 4);
        if (x1 > x0 && y1 > y0) {
            const samples = sources.map((s) => s.parts[0].sample);
            // Over the limit (big strips): the general path refuses the read and reports it.
            const cost = readCost(file.images[k], [x0, y0, x1, y1], samples.length).total;
            if (cost > this._maxReadBytes) return null;
            const raster = await this._shared.reads.run(() => file.images[k].readRasters({window: [x0, y0, x1, y1], samples, interleave: true,
                pool: this.pool() ?? undefined}), cost) as unknown as Uint8Array;
            // Channel tables from the style itself: 0..255 through stretch and gamma.
            const ramp = new Float32Array(256);
            for (let v = 0; v < 256; v++) ramp[v] = v;
            const table = style.render(Object.fromEntries(style.sources.map((s) => [s.band!, ramp])), 256, this.getStatistics());
            const w = x1 - x0;
            for (let y = y0; y < y1; y++) {
                let src = (y - y0) * w * 3;
                let dst = ((y - top) * n + (x0 - left)) * 4;
                for (let x = x0; x < x1; x++, src += 3, dst += 4) {
                    out[dst] = table[raster[src] * 4];
                    out[dst + 1] = table[raster[src + 1] * 4 + 1];
                    out[dst + 2] = table[raster[src + 2] * 4 + 2];
                    out[dst + 3] = 255;
                }
            }
        }
        this._perf.tiles++;
        this._perf.renderMs += now() - start;
        return {data: out.buffer as ArrayBuffer, pixelFormat: PixelFormat.RGBA_8888, width: n, height: n};
    }

    private async elevationTile(tile: TileCoordinate, mode: ElevationMode, signal: AbortSignal | null): Promise<TileData> {
        const n = mode.tileSize;
        const tileBounds = this.getTileBounds(tile);
        const key = `e${n}:${tile.level}/${tile.x}/${tile.y}`;
        const bands = await this.tileBands(mode.requiredBands, key, (names) => {
            const {xs, ys} = samplePositions(tileBounds, n);
            return this.sampleHeights(names, xs, ys, tileBounds.width / (n - 1), tileBounds.height / (n - 1), signal);
        }, signal);
        const heights = mode.evaluate(bands, n * n);
        if (!Number.isNaN(mode.noDataHeight)) {
            for (let i = 0; i < heights.length; i++) if (Number.isNaN(heights[i])) heights[i] = mode.noDataHeight;
        }
        // LuciadRIA's terrain decodes compressed elevation images (LuciadFusion's LuciadElev0 PNG).
        return {data: encodeLuciadElevationPng(heights, n, n), mimeType: "image/png"};
    }

    // ------------------------------------------------------------------------------------------------- sampling

    /** Values of the given bands at the lattice points (NaN where missing), with scale/offset applied; mosaics merged. */
    private async sampleBands(names: string[], lattice: Lattice, signal: AbortSignal | null, fullResolution: boolean, open = true): Promise<BandArrays> {
        // Statistics of a band none of whose files is open yet: one file is opened, to have something to describe.
        if (!open) await this.openOneOf(names.filter((name) => !this._bands.has(name)));
        // One read per file and way of resampling: the bands of a file that hold classes are read without blending.
        const byFile = new Map<OpenFile, { bilinear: BandPart[]; nearest: BandPart[] }>();
        const sources = names.map((name) => {
            const source = this._bands.get(name);
            if (!source) throw new Error(`Unknown band ${name}`);
            for (const part of source.parts) {
                const groups = byFile.get(part.file) ?? {bilinear: [], nearest: []};
                const list = part.file.resampling === "nearest" || part.classes ? groups.nearest : groups.bilinear;
                if (!list.includes(part)) list.push(part);
                byFile.set(part.file, groups);
            }
            return source;
        });
        // Only the files under the samples are read: in a mosaic that is a few of many, and a file elsewhere would
        // cost arrays of "no data" as large as the tile, for every tile.
        const {xs, ys} = lattice;
        const west = Math.min(xs[0], xs[xs.length - 1]), east = Math.max(xs[0], xs[xs.length - 1]);
        const south = Math.min(ys[0], ys[ys.length - 1]), north = Math.max(ys[0], ys[ys.length - 1]);
        const values = new Map<BandPart, Float32Array>();
        const reads = [...byFile.entries()].flatMap(([file, groups]) => [
            ...(groups.bilinear.length ? [{file, parts: groups.bilinear, bilinear: true}] : []),
            ...(groups.nearest.length ? [{file, parts: groups.nearest, bilinear: false}] : []),
        ]);
        await Promise.all(reads.map(async ({file, parts, bilinear}) => {
            const [minX, minY, maxX, maxY] = areaExtent(file.grids[0]);
            if (east < minX || west > maxX || north < minY || south > maxY) return;
            const read = await this.sampleFile(file, parts.map((p) => p.sample), lattice, signal, fullResolution, bilinear);
            parts.forEach((p, i) => {
                const v = read[i];
                if (p.scale !== 1 || p.offset !== 0) for (let k = 0; k < v.length; k++) v[k] = v[k] * p.scale + p.offset;
                values.set(p, v);
            });
        }));
        const result: BandArrays = {};
        sources.forEach((source) => {
            // The parts that were read, in the order of the sources: the first with data at a sample shows.
            const read = source.parts.map((part) => values.get(part)).filter((v): v is Float32Array => v !== undefined);
            if (read.length === 0) {
                result[source.key] = new Float32Array(xs.length * ys.length).fill(Number.NaN);
                return;
            }
            // A part's values may be shared (the same sample of a file under two names): merged into a copy.
            const merged = read.length === 1 ? read[0] : Float32Array.from(read[0]);
            for (const v of read.slice(1)) {
                for (let k = 0; k < merged.length; k++) if (merged[k] !== merged[k]) merged[k] = v[k];
            }
            result[source.key] = merged;
        });
        return result;
    }

    private async sampleFile(file: OpenFile, samples: number[], lattice: Lattice, signal: AbortSignal | null, fullResolution: boolean,
        bilinear: boolean): Promise<Float32Array[]> {
        const {xs, ys} = lattice;
        const count = xs.length * ys.length;
        const empty = () => samples.map(() => new Float32Array(count).fill(Number.NaN));
        const k = fullResolution ? 0 : chooseImage(file.grids, lattice.spacingX, lattice.spacingY);
        const grid = file.grids[k];

        // Source pixels (and weights) of each lattice column and row: absolute indices, -1 outside the image.
        const ix0 = new Int32Array(xs.length), ix1 = new Int32Array(xs.length), wx = new Float32Array(xs.length);
        const iy0 = new Int32Array(ys.length), iy1 = new Int32Array(ys.length), wy = new Float32Array(ys.length);
        const prepare = (coords: Float64Array, size: number, i0: Int32Array, i1: Int32Array, w: Float32Array) => {
            let lo = Infinity, hi = -Infinity;
            for (let i = 0; i < coords.length; i++) {
                const c = coords[i];
                // 0 = centre of the first pixel; a pixel covers [c - 0.5, c + 0.5).
                if (!(c >= -0.5 && c < size - 0.5)) { i0[i] = -1; continue; }
                if (bilinear && size > 1) {
                    const f = Math.min(Math.max(c, 0), size - 1);
                    const a = Math.min(Math.floor(f), size - 2);
                    i0[i] = a;
                    i1[i] = a + 1;
                    w[i] = f - a;
                } else {
                    i0[i] = i1[i] = Math.min(Math.max(Math.round(c), 0), size - 1);
                    w[i] = 0;
                }
                lo = Math.min(lo, i0[i]);
                hi = Math.max(hi, i1[i]);
            }
            return [lo, hi + 1];
        };
        const [left, right] = prepare(xs.map((x) => columnOf(grid, x)), grid.width, ix0, ix1, wx);
        const [top, bottom] = prepare(ys.map((y) => rowOf(grid, y)), grid.height, iy0, iy1, wy);
        if (left === Infinity || top === Infinity) return empty();
        const ww = right - left;
        for (const arr of [ix0, ix1]) for (let i = 0; i < arr.length; i++) if (ix0[i] >= 0) arr[i] -= left;
        for (const arr of [iy0, iy1]) for (let i = 0; i < arr.length; i++) if (iy0[i] >= 0) arr[i] -= top;

        let rasters: NumericArray[];
        let mask: NumericArray | null = null;
        try {
            const window = [left, top, right, bottom];
            this.checkReadSize(file, k, window, samples.length);
            const maskImage = file.masks[k];
            [rasters, mask] = await Promise.all([
                this.readWithRetry(file, k, window, samples, signal),
                maskImage ? this._shared.reads.run(() => maskImage.readRasters({window, pool: this.pool() ?? undefined}), readCost(maskImage, window, 1).total)
                    .then((m) => (Array.isArray(m) ? m[0] : m) as unknown as NumericArray) : Promise.resolve(null),
            ]);
        } catch (error) {
            if (signal?.aborted || (error as Error)?.name === "AbortError") throw error;
            this.reportReadFailure(file, k, error, "nodata", isTransientReadError(error));
            return empty();
        }

        const nodata = file.nodata;
        // Float32 data holds the nodata value rounded to float32 (GDAL writes it in full double precision).
        const nodata32 = nodata === null ? null : Math.fround(nodata);
        const out = empty();
        samples.forEach((_, s) => {
            const src = rasters[s];
            const dst = out[s];
            const valid = (o: number) => {
                const v = src[o];
                return v === v && v !== nodata && v !== nodata32 && (mask === null || mask[o] !== 0);
            };
            for (let j = 0; j < ys.length; j++) {
                if (iy0[j] < 0) continue;
                const rowA = iy0[j] * ww, rowB = iy1[j] * ww, fy = wy[j];
                for (let i = 0; i < xs.length; i++) {
                    if (ix0[i] < 0) continue;
                    const oa = rowA + ix0[i];
                    if (!bilinear) {
                        if (valid(oa)) dst[j * xs.length + i] = src[oa];
                        continue;
                    }
                    const ob = rowA + ix1[i], oc = rowB + ix0[i], od = rowB + ix1[i];
                    if (valid(oa) && valid(ob) && valid(oc) && valid(od)) {
                        const fx = wx[i];
                        dst[j * xs.length + i] = (src[oa] * (1 - fx) + src[ob] * fx) * (1 - fy) + (src[oc] * (1 - fx) + src[od] * fx) * fy;
                    } else {
                        // Next to missing data: nearest valid neighbour instead of mixing in nodata.
                        const nearest = fy < 0.5 ? (wx[i] < 0.5 ? oa : ob) : (wx[i] < 0.5 ? oc : od);
                        if (valid(nearest)) dst[j * xs.length + i] = src[nearest];
                    }
                }
            }
        });
        return out;
    }

    /**
     * Heights of the given bands at point samples (xs west to east, ys north to south), interpolated from the most
     * suitable image of each input, as LuciadFusion does; mosaics merged in input order. A failed overview read
     * falls back to a finer image of the same file, then to nodata.
     */
    private async sampleHeights(names: string[], xs: Float64Array, ys: Float64Array, spacingX: number, spacingY: number,
        signal: AbortSignal | null): Promise<BandArrays> {
        const nx = xs.length, ny = ys.length;
        const result: BandArrays = {};
        await Promise.all(names.map(async (name) => {
            const source = this._bands.get(name);
            if (!source) throw new Error(`Unknown band ${name}`);
            const blocks = await Promise.all(source.parts.map(async (part) => {
                const [minX, minY, maxX, maxY] = areaExtent(part.file.grids[0]);
                let i0 = 0, i1 = nx - 1, j0 = 0, j1 = ny - 1;
                while (i0 < nx && xs[i0] < minX) i0++;
                while (i1 >= 0 && xs[i1] > maxX) i1--;
                while (j0 < ny && ys[j0] > maxY) j0++;   // ys run north to south
                while (j1 >= 0 && ys[j1] < minY) j1--;
                if (i0 > i1 || j0 > j1) return null;     // the file does not cover these samples
                const fx = xs.subarray(i0, i1 + 1), fy = ys.subarray(j0, j1 + 1);
                const block = await this.readFileHeights(part, chooseImage(part.file.grids, spacingX, spacingY), fx, fy, signal);
                return block ? {block, i0, j0, w: fx.length, h: fy.length} : null;
            }));
            const heights = new Float32Array(nx * ny).fill(Number.NaN);
            blocks.forEach((b, p) => {
                if (!b) return;
                const {scale, offset} = source.parts[p];
                for (let j = 0; j < b.h; j++) {
                    for (let i = 0; i < b.w; i++) {
                        const o = (b.j0 + j) * nx + b.i0 + i;
                        const h = b.block[j * b.w + i];
                        if (Number.isNaN(heights[o]) && !Number.isNaN(h)) heights[o] = h * scale + offset;
                    }
                }
            });
            result[name] = heights;
        }));
        return result;
    }

    private async readFileHeights(part: BandPart, k: number, fx: Float64Array, fy: Float64Array, signal: AbortSignal | null): Promise<Float32Array | null> {
        const file = part.file;
        for (let level = k; level >= 0; level--) {
            const grid = file.grids[level];
            const window = sampleWindow(grid, fx, fy);
            try {
                const [values] = await this.readWithRetry(file, level, window, [part.sample], signal);
                const nodata = file.nodata;
                const nodata32 = nodata === null ? null : Math.fround(nodata);
                const isNoData = nodata === null ? () => false : (v: number) => v === nodata || v === nodata32;
                return interpolate(grid, window, values, fx, fy, isNoData, Number.NaN);
            } catch (error) {
                if (signal?.aborted || (error as Error)?.name === "AbortError") throw error;
                // The requests never got through, in all the tries of readWithRetry: a finer image would not either.
                if (isTransientReadError(error)) {
                    this.reportReadFailure(file, level, error, "nodata", true);
                    return null;
                }
                // Too large: a finer image is larger still.
                const tooLarge = (error as GeoTiffModelError)?.code === "read.too-large";
                this.reportReadFailure(file, level, error, level > 0 && !tooLarge ? "finerImage" : "nodata");
                if (tooLarge) return null;
            }
        }
        return null;
    }

    /**
     * Throws a `"read.too-large"` error when reading `window` of image `k` would hold more than `limits.readSize`:
     * the blocks geotiff.js decodes for it (whole tiles or strips) and the array it returns ({@link readCost}).
     *
     * @returns the cost of the read, in bytes
     */
    private checkReadSize(file: OpenFile, k: number, window: number[], bands: number): number {
        const image = file.images[k];
        const cost = readCost(image, window, file.colourModel ? 3 : bands, !!file.masks[k]);
        if (cost.total <= this._maxReadBytes) return cost.total;
        const mib = (n: number) => `${Math.round(n / 1048576).toLocaleString("en-US")} MiB`;
        // Big blocks (strips) or a coarse view of a file without overviews: the advice is the same.
        const why = cost.blocks > 4 * cost.output ? `its blocks are large (${image.getTileWidth()} × ${image.getTileHeight()} pixels)`
            : "the file has no overview this coarse";
        throw new GeoTiffModelError(
            `reading ${window[2] - window[0]} × ${window[3] - window[1]} pixels of image ${k} would decode ${mib(cost.total)}, over maxReadSize`
            + ` (${mib(this._maxReadBytes)}): ${why}. Zoom in, convert it to a COG`
            + " (gdal_translate -of COG), or raise maxReadSize",
            "READ_TOO_LARGE");
    }

    private async readWithRetry(file: OpenFile, k: number, window: number[], samples: number[], signal: AbortSignal | null): Promise<NumericArray[]> {
        const cost = this.checkReadSize(file, k, window, samples.length);
        const read = async () => {
            const image = file.images[k];
            const options = {window, pool: this.pool() ?? undefined, signal: signal ?? undefined};
            if (file.colourModel) {
                // YCbCr, CIELab, CMYK: converted to RGB by geotiff.js.
                const rgb = await image.readRGB({...options, interleave: false}) as unknown as NumericArray[];
                return samples.map((s) => rgb[s]);
            }
            const raster = await image.readRasters({...options, samples});
            return (Array.isArray(raster) ? raster : [raster]) as unknown as NumericArray[];
        };
        // One of a fixed number of reads at a time. A read that fails while a request of its file did not get
        // through failed for that reason (see markTransient): it is worth trying again. Any other failure is not.
        const attempt = async () => {
            const tiff = file.tiff, before = requestsNotThrough(tiff);
            try {
                const values = await this._shared.reads.run(read, cost);
                // The file reads again: an outage that was reported is over, and the next one is reported anew.
                if (file.outages?.size) {
                    file.outages.forEach((key) => this._shared.reported.delete(key));
                    file.outages.clear();
                }
                return values;
            } catch (e) {
                if (before !== null && requestsNotThrough(tiff)! > before && !signal?.aborted) markTransient(e);
                throw e;
            }
        };
        let error: unknown;
        try {
            return await attempt();
        } catch (e) {
            error = e;
        }
        if (signal?.aborted || (error as Error)?.name === "AbortError") throw error;
        if (file.sign && file.url) {
            // An expired token is the usual cause with signed URLs: sign again, reopen and retry once.
            file.reopening ??= reopen(file, this._httpOptions).finally(() => { file.reopening = undefined; });
            await file.reopening;
            try {
                return await attempt();
            } catch (e) {
                error = e;
            }
        }
        // A request that did not get through is tried again, a little later each time, for about a minute: the tile
        // waits and comes whole. It is never delivered with "no data" in place of data that could not be fetched yet.
        for (const delay of GeoTiffTileSetModel.readRetryDelays) {
            if (!isTransientReadError(error) || signal?.aborted || this._disposed) break;
            this.reportReadFailure(file, k, error, "retry", true);
            await sleep(delay);
            try {
                return await attempt();
            } catch (e) {
                error = e;
            }
        }
        throw error;
    }

    /**
     * Reports a failed read once per file, image and what was done about it. `outage`: the requests did not get
     * through; that is reported once per outage, and again when the file has read in between.
     */
    private reportReadFailure(file: OpenFile, image: number, error: unknown, recovery: GeoTiffReadRecovery, outage = false): void {
        const key = `${file.index}/${image}${outage ? `/outage/${recovery}` : ""}`;
        const shared = this._shared;
        if (shared.reported.has(key)) return;
        shared.reported.add(key);
        if (outage) (file.outages ??= new Set()).add(key);
        const readError = new GeoTiffReadError({url: file.url ?? `file ${file.index}`, fileIndex: file.index, image, recovery, error});
        if (shared.listeners.size === 0) {
            console.warn(`ria-geotiff: ${readError.message}`);
            return;
        }
        shared.listeners.forEach((l) => {
            try { l(readError); } catch (e) { console.error("ria-geotiff: read error listener failed", e); }
        });
    }

    private pool(): Pool | null {
        return this._pool === undefined ? defaultPool() : this._pool;
    }

    // ------------------------------------------------------------------------------------------------- statistics

    private statisticsKey(style: ModelStyle, sourceKey: string): string {
        return sourceKey + STATS_KEY_SEPARATOR + style.maskKey;
    }

    private statisticsReady(style: ModelStyle, always = false): boolean {
        if (!always && !style.needsStatistics) return true;
        return style.sources.every((s) => this._statistics.has(this.statisticsKey(style, s.key)));
    }

    /** Computes the statistics `style` lacks (one computation at a time), in the region of the last computation. */
    private ensureStatistics(style: ModelStyle, always = false): Promise<void> {
        // A band whose description declares statistics needs no sample of the data (unless they were asked for).
        if (!always) {
            for (const s of style.sources) {
                const key = this.statisticsKey(style, s.key);
                const band = s.band ? this._bands.get(s.band) : undefined;
                if (this._statistics.has(key) || !band?.info.statistics) continue;
                const declared = statisticsFromSummary(band.info.statistics, band.info.scale, band.info.offset);
                if (declared) this._statistics.set(key, declared);
            }
        }
        if (this.statisticsReady(style, always)) return Promise.resolve();
        const run = (this._statisticsPending ?? Promise.resolve()).then(async () => {
            if (this.statisticsReady(style, always)) return;
            const target = this._statistics;
            const sample = await this.computeStatisticsFor(style, this._statisticsSample?.bounds ?? this._extent, target, this._statisticsSample);
            if (this._statistics === target) this._statisticsSample = sample;
        });
        this._statisticsPending = run.catch(noop).finally(() => { if (this._statisticsPending === pending) this._statisticsPending = null; });
        const pending = this._statisticsPending;
        return run;
    }

    private async computeStatisticsFor(
        style: ModelStyle, area: [number, number, number, number], into: Map<string, BandStatistics | null>,
        reuse: { lattice: Lattice; bands: BandArrays; bounds: [number, number, number, number] } | null,
    ) {
        const [minX, minY, maxX, maxY] = area;
        const size = this._statisticsSize;
        const spacing = Math.max(maxX - minX, maxY - minY) / size;
        const nx = Math.max(1, Math.round((maxX - minX) / spacing)), ny = Math.max(1, Math.round((maxY - minY) / spacing));
        const sample = reuse && reuse.bounds.join() === area.join()
            ? reuse
            : {lattice: latticeOf(minX, minY, maxX, maxY, nx, ny), bands: {} as BandArrays, bounds: area};
        const n = sample.lattice.xs.length * sample.lattice.ys.length;
        const missing = style.requiredBands.filter((b) => !sample.bands[b]);
        if (missing.length) Object.assign(sample.bands, await this.sampleBands(missing, sample.lattice, null, false, false));
        const values = style.evaluate(sample.bands, n);
        let hidden = style.mask(sample.bands, n);
        if (style.hideAt) {
            hidden ??= new Uint8Array(n);
            style.hideAt(sample.lattice.xs, sample.lattice.ys, hidden);
        }
        style.sources.forEach((s, i) => {
            const v = values[i];
            if (hidden) for (let k = 0; k < n; k++) if (hidden[k]) v[k] = Number.NaN;
            into.set(this.statisticsKey(style, s.key), computeStatistics(v));
        });
        return sample;
    }

    // ------------------------------------------------------------------------------------------------- cache

    private cacheGet(key: string): Float32Array | undefined {
        const {entries} = this._shared;
        const value = entries.get(key);
        if (value) {
            entries.delete(key);
            entries.set(key, value);
        }
        return value;
    }

    private cachePut(key: string, value: Float32Array): void {
        const cache = this._shared;
        if (cache.entries.has(key)) return;
        cache.entries.set(key, value);
        cache.bytes += value.byteLength;
        for (const [k, v] of cache.entries) {
            if (cache.bytes <= this._cacheLimit) break;
            cache.entries.delete(k);
            cache.bytes -= v.byteLength;
        }
    }
}

// ----------------------------------------------------------------------------------------------------- helpers

function now(): number {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** Checks the fields of a source that say how and when it is opened; `index` is its place in `sources`. */
function checkSource(source: EngineSource, index: number): void {
    const at = `sources[${index}]`;
    if (!source || typeof source !== "object") throw new RangeError(`${at} must be a source: {url} or {file}, with what it holds; got ${JSON.stringify(source)}`);
    if (source.lazy !== undefined && typeof source.lazy !== "boolean") throw new RangeError(`${at}.lazy must be true or false; got ${JSON.stringify(source.lazy)}`);
    if (source.lazy && !source.bands) {
        throw new RangeError(`${at} is lazy and has no bands: name its bands (bands: ["red"]), since their names cannot come from a file that is not open`);
    }
    if (source.lazy && source.file !== undefined) throw new RangeError(`${at} is lazy and has a file: only a url can be opened later`);
    for (const gone of ["extent", "resolution"] as const) {
        if ((source as unknown as Record<string, unknown>)[gone] !== undefined) {
            throw new RangeError(`${at}.${gone} is no longer an option: files are no longer opened by area. Remove it; and remove lazy from the tiles of a mosaic, `
                + "which are opened when the model is created (lazy is for the files of bands that the first style does not show)");
        }
    }
    if (source.access !== undefined && source.access !== "none" && typeof source.access !== "function") {
        throw new RangeError(`${at}.access must be "none" or a function (url, kind) => options; got ${JSON.stringify(source.access)}`);
    }
    if (source.sign !== undefined && typeof source.sign !== "string" && typeof source.sign !== "function") {
        throw new RangeError(`${at}.sign must be the id of a signer or a function (url) => Promise<url>; got ${JSON.stringify(source.sign)}`);
    }
}

/** A tile with the pixels `hidden` marks made transparent. */
function withHidden(tile: TileData, hidden: Uint8Array): TileData {
    const bytes = new Uint8Array(tile.data as ArrayBuffer);
    for (let i = 0; i < hidden.length; i++) if (hidden[i]) bytes.fill(0, 4 * i, 4 * i + 4);
    return tile;
}

/** Pixel centres of an nx x ny raster over the extent. */
function latticeOf(minX: number, minY: number, maxX: number, maxY: number, nx: number, ny: number): Lattice {
    const sx = (maxX - minX) / nx, sy = (maxY - minY) / ny;
    const xs = new Float64Array(nx), ys = new Float64Array(ny);
    for (let i = 0; i < nx; i++) xs[i] = minX + (i + 0.5) * sx;
    for (let j = 0; j < ny; j++) ys[j] = maxY - (j + 0.5) * sy;
    return {xs, ys, spacingX: sx, spacingY: sy};
}

/** The reference of an identifier: LuciadRIA's, else the definition `resolve` gives (registered for later use). */
async function referenceFor(identifier: string | null, resolve: EngineOptions["resolveReference"]): Promise<CoordinateReference> {
    if (!identifier || !resolve || isValidReferenceIdentifier(identifier)) return resolveReference(identifier);
    let wkt: string | null;
    try {
        wkt = await resolve(identifier);
    } catch (error) {
        throw new GeoTiffModelError(`Unknown coordinate reference ${identifier}: resolveReference failed`, "UnknownIdentifier", {identifier, error});
    }
    if (!wkt) return resolveReference(identifier);
    try {
        const [authority, code] = identifier.split(":");
        addReference(parseWellKnownText(wkt, authority, code), identifier);
    } catch (error) {
        throw new GeoTiffModelError(`Unknown coordinate reference ${identifier}: its WKT cannot be parsed`, "UnknownIdentifier", {identifier, error});
    }
    return resolveReference(identifier);
}

/** Adds band `name` (sample `sample` of `file`) to `bands`: a new band, or one more part of a mosaic band. */
async function addBandTo(bands: BandSource[], file: OpenFile, sample: number, description: BandDescription): Promise<void> {
    const {name} = description;
    if (!IDENTIFIER.test(name)) throw new RangeError(`Band name "${name}" is not a valid identifier`);
    const key = bandKey(name, file.input.period);
    const gdal = file.colourModel ? {scale: 1, offset: 0} : await gdalScaleOffset(file.images[0], sample);
    const part: BandPart = {file, sample, scale: description.scale ?? file.input.scale ?? gdal.scale, offset: description.offset ?? file.input.offset ?? gdal.offset};
    const cog = cogOfTiff.get(file.tiff)?.isCog;
    const location: BandLocation = {input: file.index, url: file.url, sample, ...(cog !== undefined ? {isCog: cog} : {})};
    const existing = bands.find((b) => b.key === key);
    if (existing) {
        if (existing.parts.some((p) => p.file === file)) throw new RangeError(`Duplicate band name "${name}" in source ${file.index + 1}`);
        existing.parts.push(part);
        existing.info.locations.push(location);
        existing.info.resolution = Math.min(existing.info.resolution, file.grids[0].resX);
        // A later tile of a mosaic may say what the first left out.
        existing.info.role ??= description.role;
        // Statistics of a mosaic: the range of all its tiles when each declares one, else unknown (they are read).
        const a = existing.info.statistics, b = description.statistics;
        if (a && b) existing.info.statistics = {minimum: Math.min(a.minimum, b.minimum), maximum: Math.max(a.maximum, b.maximum)};
        else delete existing.info.statistics;
        for (const a of description.aliases ?? []) if (!existing.info.aliases.includes(a)) existing.info.aliases.push(a);
        return;
    }
    const d = description;
    bands.push({key, parts: [part], info: {
        name, ...(file.input.period !== undefined ? {period: file.input.period} : {}), ...(d.role ? {role: d.role} : {}), aliases: [...(d.aliases ?? [])],
        ...(d.title ? {title: d.title} : {}), ...(d.unit ? {unit: d.unit} : {}), ...(d.wavelength !== undefined ? {wavelength: d.wavelength} : {}),
        // What the description declares, else what the file is.
        dataType: d.dataType ?? (file.colourModel ? "uint8" : sampleTypeName(file.images[0])),
        ...(d.statistics ? {statistics: d.statistics} : {}),
        input: file.index, url: file.url, sample, scale: part.scale, offset: part.offset,
        resolution: file.grids[0].resX, resampling: file.resampling, locations: [location],
    }});
}

/** The bands of a model as far as finding them goes: the opened ones, then those of sources not opened yet. */
function entriesOf(bands: BandSource[], deferred: DeferredInputs | null): BandEntry[] {
    const opened: BandEntry[] = bands.map((b) => ({key: b.key, name: b.info.name, ...(b.info.period !== undefined ? {period: b.info.period} : {}),
        ...(b.info.role ? {role: b.info.role} : {}), aliases: b.info.aliases}));
    const keys = new Set(opened.map((e) => e.key));
    const pending = (deferred?.pending ?? []).flatMap((p) => p.bands.map((d): BandEntry => ({key: bandKey(d.name, p.input.period), name: d.name,
        ...(p.input.period !== undefined ? {period: p.input.period} : {}), ...(d.role ? {role: d.role} : {}), aliases: d.aliases ?? []})))
        .filter((e) => !keys.has(e.key) && (keys.add(e.key), true));
    return [...opened, ...pending];
}

/** The key of every band, opened or not, in source order. */
function keysOf(bands: BandSource[], deferred: DeferredInputs | null): string[] {
    const all = deferred?.names ?? [];
    return [...all, ...bands.map((b) => b.key).filter((k) => !all.includes(k))];
}

/** The periods of the bands, sorted. */
function periodsOf(entries: BandEntry[]): string[] {
    return [...new Set(entries.flatMap((e) => (e.period !== undefined ? [e.period] : [])))].sort();
}

/** What compiling a style for a model needs: where the model is, and the polygons prepared for it. */
type StyleContext = Pick<ModelInit, "reference" | "extent" | "finest" | "options" | "shared">;

/** Thrown by a style preparation that a newer call made useless. @internal */
const SUPERSEDED: unique symbol = Symbol("superseded");

/** The result of a style compilation, or {@link SUPERSEDED} when a newer call made it useless. */
async function superseded<T>(work: Promise<T>): Promise<T | typeof SUPERSEDED> {
    try {
        return await work;
    } catch (e) {
        if (e === SUPERSEDED) return SUPERSEDED;
        throw e;
    }
}

/**
 * Compiles a style written with names, aliases and roles: each is replaced by the key of the band it means in
 * `period`, and every mask rule is compiled, polygon rules included (their polygons prepared for the model). The
 * rules are checked first, so a wrong band is said before a polygon is prepared.
 */
async function compileModelStyle(context: StyleContext, style: BandStyle, entries: BandEntry[], period: string | null, keys: string[],
    stillWanted?: () => boolean): Promise<ModelStyle> {
    if (!style || typeof style !== "object") throw new StyleError("a style is required", "");
    const resolved = mapStyleBands(style, (name, path) => {
        const found = findBand(name, entries, period);
        if (!found) throw new StyleError(`unknown band "${name}". Available: ${usableNames(entries, period).join(", ")}`, path);
        return found.key;
    });
    const areas = new Map<number, PositionMask>();
    const compiled = compileStyleForModel(resolved, keys, areas);
    const rules = style.mask ?? [];
    for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        if (rule.geometry === undefined) continue;
        const entry = await preparedArea(context, rule.geometry, `mask[${i}].geometry`, stillWanted);
        const invert = !!rule.invert;
        areas.set(i, {hideAt: (xs, ys, hidden) => hideByArea(entry.prepared, xs, ys, hidden, invert), key: {geometry: entry.rings.hash, invert}});
    }
    return compiled;
}

/**
 * A polygon mask rule's area, prepared for the model: validated and hashed (in slices), then found among those
 * prepared before by its content (an edited polygon is a new one; an equal copy is found), else clipped to the
 * image, transformed and indexed.
 */
async function preparedArea(context: StyleContext, geometry: unknown, path: string, stillWanted?: () => boolean): Promise<PreparedEntry> {
    const cache = context.shared.areas;
    const check = stillWanted ? () => { if (!stillWanted()) throw SUPERSEDED; } : undefined;
    const keep = (entry: PreparedEntry) => {
        cache.delete(entry.rings.hash);
        cache.set(entry.rings.hash, entry);
        while (cache.size > AREAS_KEPT) cache.delete(cache.keys().next().value!);
        return entry;
    };
    const rings = await ringsOfArea(geometry, path, check);
    const equal = cache.get(rings.hash);
    if (equal && sameRings(equal.rings, rings)) return keep(equal);
    let from: CoordinateReference;
    try {
        from = await referenceFor(rings.referenceId, context.options.resolveReference);
    } catch (e) {
        throw new StyleError(`unknown coordinate reference ${rings.referenceId}${context.options.resolveReference ? "" : ": give resolveReference in the runtime, or register it"}`,
            `${path}${rings.referencePath}`, e, {code: "geojson.crs-unknown", params: {identifier: rings.referenceId}});
    }
    const [fx, fy] = context.finest;
    const prepared = await prepareArea(rings, from, context.reference, context.extent, Math.min(fx, fy) / 4, path, undefined, check);
    if (!prepared.touches) {
        console.warn(`ria-geotiff: the polygon at ${path} is outside the image: it hides everything${prepared.polygonCount ? "" : " (it is empty)"}; `
            + "check the order of longitude and latitude, and its reference");
    }
    return keep({rings, prepared});
}

/** The reference identifier of each file: its GeoKeys, else a `.prj` file next to it. */
async function referencesOf(files: OpenFile[], options: EngineOptions): Promise<(string | null)[]> {
    // The file's EPSG reference, else the input's crsName (what a catalog states), else a .prj file next to it.
    const references = files.map((f) => referenceIdentifierFromGeoKeys(geoKeysOf(f.images[0])) ?? f.input.crsName ?? null);
    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        // The .prj file goes through the pipeline of its GeoTIFF: signer, rewriteUrl, HTTP options.
        if (!references[i] && file.url) {
            references[i] = await getReferenceFromPrjFile(file.url, await file.access(), (prj) => signedUrl(prj, file.sign, options.rewriteUrl), options.onRequest);
        }
    }
    return references;
}

/** The names of the bands an opened file provides, in sample order. */
function bandsOfFile(bands: BandSource[], file: OpenFile): string[] {
    return bands.filter((b) => b.parts.some((p) => p.file === file))
        .sort((a, b) => a.parts.find((p) => p.file === file)!.sample - b.parts.find((p) => p.file === file)!.sample).map((b) => b.key);
}

/** The band names an input declares (`bands`), without opening it. */
/** The keys of the bands a source declares (without opening it). */
function declaredKeys(input: EngineSource): string[] {
    return (describedBands(input.bands, "bands") ?? []).map((d) => bandKey(d.name, input.period));
}

/** The keys of the bands a height (a band name or an expression) reads, for the bands that exist. */
function heightKeys(height: string | undefined, entries: BandEntry[], period: string | null): string[] {
    return heightBands(height).map((n) => findBand(n, entries, period)?.key).filter((k): k is string => k !== undefined);
}

function heightBands(height: string | undefined): string[] {
    const h = height?.trim();
    if (!h) return [];
    if (IDENTIFIER.test(h)) return [h];
    try {
        return [...expressionBands(toExpressionNode(h))];
    } catch {
        return [];
    }
}

/** The tile structure of a model: an elevation quadtree of point samples, or an imagery quadtree of `tileSize` tiles. */
function structureOf(init: ModelInit): ConstructorParameters<typeof RasterTileSetModel>[0] {
    const elevation = init.mode.kind === "elevation" ? init.mode : null;
    const [minX, minY, maxX, maxY] = init.extent;
    if (elevation) {
        // The union of all files as one grid with the finest pixel size: the deepest level matches the finest data.
        const [resX, resY] = init.finest;
        const union: RasterGrid = {
            west: minX, north: maxY, resX, resY,
            width: Math.max(2, Math.round((maxX - minX) / resX)),
            height: Math.max(2, Math.round((maxY - minY) / resY)),
        };
        const s = elevationTileStructure(union, elevation.tileSize);
        const [x, width, y, height] = s.bounds;
        return {
            structure: {
                reference: init.reference, bounds: createBounds(init.reference, [x, width, y, height]),
                level0Columns: s.level0Columns, level0Rows: s.level0Rows, levelCount: s.levelCount,
                tileWidth: elevation.tileSize, tileHeight: elevation.tileSize,
            },
            dataType: RasterDataType.ELEVATION,
            samplingMode: RasterSamplingMode.POINT,
        };
    }
    const tileSize = init.options.tileSize ?? 256;
    const width = maxX - minX, height = maxY - minY;
    const finest = Math.min(...init.finest);
    // Quadtree aligned with the north-west corner of the data; its deepest level has the finest file's pixels.
    const pixels = Math.max(width, height) / finest;
    const levelCount = Math.max(1, Math.ceil(Math.log2(pixels / tileSize) - 1e-9) + 1);
    const level0Size = tileSize * finest * Math.pow(2, levelCount - 1);
    const level0Columns = Math.max(1, Math.ceil(width / level0Size - 1e-9));
    const level0Rows = Math.max(1, Math.ceil(height / level0Size - 1e-9));
    const bw = level0Columns * level0Size, bh = level0Rows * level0Size;
    return {
        structure: {
            reference: init.reference, bounds: createBounds(init.reference, [minX, bw, maxY - bh, bh]),
            level0Columns, level0Rows, levelCount, tileWidth: tileSize, tileHeight: tileSize,
        },
        dataType: RasterDataType.IMAGE,
        samplingMode: RasterSamplingMode.AREA,
    };
}

function checkElevationNumbers(elevation: ElevationOptions | undefined): void {
    if (elevation?.noDataHeight !== undefined && !Number.isFinite(elevation.noDataHeight)) {
        throw new RangeError(`terrain.noDataHeight must be a finite number, got ${elevation.noDataHeight}`);
    }
    if (elevation?.tileSize !== undefined && !(Number.isInteger(elevation.tileSize) && elevation.tileSize >= 2)) {
        throw new RangeError(`terrain.tileSize must be an integer >= 2, got ${elevation.tileSize}`);
    }
}

/** Smallest and largest imagery tile size: smaller tiles cost a request round per few pixels, larger ones exceed GPU texture limits. */
const MIN_TILE_SIZE = 16, MAX_TILE_SIZE = 4096;

function checkTileSize(tileSize: number | undefined): void {
    if (tileSize !== undefined && !(Number.isInteger(tileSize) && tileSize >= MIN_TILE_SIZE && tileSize <= MAX_TILE_SIZE)) {
        throw new RangeError(`tileSize must be an integer from ${MIN_TILE_SIZE} to ${MAX_TILE_SIZE}, got ${tileSize}`);
    }
}

/** How heights are computed from the bands: one band, a named band, or an expression. */
function elevationMode(bands: BandSource[], options: ElevationOptions, entries: BandEntry[], period: string | null): ElevationMode {
    // The bands of the period shown (and those without one), by name.
    const names = [...new Set(entries.filter((e) => e.period === undefined || e.period === period).map((e) => e.name))];
    const keys = bands.map((b) => b.key);
    let height = options.height?.trim();
    if (!height) {
        if (names.length !== 1) {
            throw new RangeError(`terrain.height is required with several bands: name one or combine them with an expression (bands: ${names.join(", ")})`);
        }
        height = names[0];
    }
    const keyOf = (name: string): string => {
        const found = findBand(name, entries, period);
        if (!found || !keys.includes(found.key)) throw new StyleError(`unknown band "${name}". Available: ${usableNames(entries, period).join(", ")}`, "terrain.height");
        return found.key;
    };
    let evaluate: ElevationMode["evaluate"];
    let required: string[];
    if (IDENTIFIER.test(height)) {
        const key = keyOf(height);
        required = [key];
        evaluate = (b, n) => Float32Array.from(b[key].subarray(0, n));
    } else {
        let compiled: ReturnType<typeof compileExpression>;
        try {
            const resolved = mapExpressionBands(height, keyOf);
            compiled = compileExpression(resolved, keys);
            required = [...expressionBands(toExpressionNode(resolved))];
        } catch (e) {
            if (e instanceof StyleError) throw e;
            throw new StyleError((e as Error).message, "terrain.height");
        }
        evaluate = (b, n) => { const out = new Float32Array(n); compiled(b, n, out); return out; };
    }
    for (const name of required) {
        for (const part of bands.find((b) => b.key === name)!.parts) {
            const main = part.file.images[0];
            if (part.file.colourModel || !canRepresentElevation(main)) {
                const pixel = analyzePixelFormat(main);
                throw new GeoTiffModelError(`Band "${name}" cannot be used as elevation (${pixel.meaning})`, "INVALIDELEVATION",
                    {pixelFormat: pixel.format ?? pixel.meaning});
            }
        }
    }
    const tileSize = options.tileSize ?? DEFAULT_ELEVATION_TILE_SIZE;
    return {kind: "elevation", height, requiredBands: required, evaluate, tileSize, noDataHeight: options.noDataHeight ?? Number.NaN, options};
}

/** The default style: a palette file's colour table, else {@link autoStyle}. */
function defaultStyle(files: OpenFile[], bands: BandSource[], names: string[]): BandStyle {
    const palette = files.length === 1 && bands.length === 1 ? paletteTable(files[0].images[0]) : null;
    if (palette) return {render: {type: "pseudocolor", band: bands[0].info.name, colorMap: palette}};
    return autoStyle(names);
}

function paletteTable(image: GeoTIFFImage) {
    const colorMap = colorMapOf(image);
    if (!colorMap) return null;
    const entries = colorMap.length / 3;
    return {type: "table" as const, entries: Array.from({length: entries}, (_, i) => ({value: i,
        color: formatColor({r: colorMap[i] >> 8, g: colorMap[entries + i] >> 8, b: colorMap[2 * entries + i] >> 8, a: 1})}))};
}

/** The COG analysis of each opened file (see probeCog), read from the bytes geotiff.js already fetched. */
const cogOfTiff = new WeakMap<GeoTIFF, CogProbe>();

/**
 * Runs the COG analysis on an opened GeoTIFF through its own source (cached header blocks: usually no request).
 * geotiff.js has read every directory by then: overviews the analysis did not reach (directories spread through
 * the file) are counted from them, so that `cog`, `isCog` and `tileMatrix` agree.
 */
async function probeOpened(tiff: GeoTIFF): Promise<CogProbe | undefined> {
    if (cogOfTiff.has(tiff)) return cogOfTiff.get(tiff);
    try {
        let probe = await analyzeCog(async (offset, length) => {
            const [buffer] = await tiff.source.fetch([{offset, length}]);
            return new Uint8Array(buffer as ArrayBuffer);
        });
        if (!probe.checks.overviews && probe.checks.tiff) {
            const images = (await readImages(tiff)).filter((image) => !isMaskImage(image));
            if (images.length > 1) {
                const checks = {...probe.checks, overviews: true};
                const reasons = probe.reasons.filter((r) => r !== NO_OVERVIEWS && !r.startsWith("overviews not found"));
                probe = {...probe, checks, reasons, overviewCount: images.length - 1,
                    isCog: checks.tiff && checks.tiled && checks.headerFirst && checks.overviews};
            }
        }
        cogOfTiff.set(tiff, probe);
        return probe;
    } catch {
        return undefined;
    }
}

/** The images of a file without masks, the largest first. */
function imagesBySize(images: GeoTIFFImage[]): GeoTIFFImage[] {
    return images.filter((image) => !isMaskImage(image)).sort((a, b) => b.getWidth() * b.getHeight() - a.getWidth() * a.getHeight());
}

function tileMatrixOf(images: GeoTIFFImage[]): NonNullable<GeoTiffTileSetModelInfo["tileMatrix"]> {
    return imagesBySize(images).map((image, zoom) => ({
        zoom,
        tileColumnCount: Math.ceil(image.getWidth() / image.getTileWidth()),
        tileRowCount: Math.ceil(image.getHeight() / image.getTileHeight()),
        tileWidth: image.getTileWidth(),
        tileHeight: image.getTileHeight(),
    }));
}

/** The 1.1 facts of a file, for the info: projection, verdict, bands, layout, and what its first answer said. */
type InfoFacts = Pick<GeoTiffTileSetModelInfo, "projection" | "view" | "cog" | "fileSize" | "rangeRequests" | "extent" | "compression" | "colour" | "fileBands">;

/** The facts of `getModelInfo`, computed once when a model is created (for its first file). */
const factsOfFile = new WeakMap<GeoTIFF, InfoFacts & { resolutions: number[] }>();

async function infoFacts(tiff: GeoTIFF, images: GeoTIFFImage[], options: { limits?: Pick<WorkLimits, "readSize">; tileSize?: number; wkt?: string | null })
    : Promise<InfoFacts & { resolutions: number[] }> {
    const sorted = imagesBySize(images);
    const facts = await fileFacts(tiff, sorted, {readSize: options.limits?.readSize, tileSize: options.tileSize, wkt: options.wkt});
    const transfer = transferOf(tiff);
    return {
        projection: facts.projection, view: facts.view, cog: cogOfTiff.get(tiff) ?? null,
        fileSize: transfer?.size ?? null, rangeRequests: transfer ? transfer.ranged : null,
        extent: facts.extent, compression: facts.compression, colour: facts.colour, fileBands: facts.fileBands, resolutions: facts.resolutions,
    };
}

/** The information of a file from its images (full resolution and overviews, no masks; the largest is the main one). */
function describeImage(images: GeoTIFFImage[], tiff: GeoTIFF): Omit<GeoTiffTileSetModelInfo, keyof InfoFacts> {
    const size = (image: GeoTIFFImage) => image.getWidth() * image.getHeight();
    const main = images.reduce((a, b) => (size(b) > size(a) ? b : a));
    const coarsest = images.reduce((a, b) => (size(b) < size(a) ? b : a));
    const pixel = analyzePixelFormat(main);
    return {
        tileWidth: main.getTileWidth(),
        tileHeight: main.getTileHeight(),
        width: main.getWidth(),
        height: main.getHeight(),
        bytesPerPixel: main.getBytesPerPixel(),
        bitsPerSample: main.getBitsPerSample() as number | number[],
        bands: main.getSamplesPerPixel(),
        isTiled: main.isTiled,
        pixelMeaning: pixel.meaning,
        pixelFormat: pixel.format,
        isCog: cogOfTiff.get(tiff)?.isCog ?? false,
        crsName: referenceIdentifierFromGeoKeys(geoKeysOf(main)),
        samplingMode: detectSamplingMode(main),
        canBeElevation: canRepresentElevation(main),
        zoomedOutBytes: size(coarsest) * coarsest.getBytesPerPixel(),
    };
}

/** Default of {@link GeoTiffSpec}, in MiB. */
const DEFAULT_MAX_READ_MIB = 256;
const DEFAULT_CONCURRENT_READS = 24;
/** Defaults of `limits.memory` and `cache.blockBytes`, in MiB. */
const DEFAULT_MEMORY_MIB = 512;
const DEFAULT_BLOCK_CACHE_MIB = 128;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Default memory of the fetched bytes kept per file, in MiB: 256 x 64 KiB blocks. */
const DEFAULT_BYTE_CACHE_MIB = 16;

/** Number of 64 KiB blocks of fetched bytes kept per file, from {@link GeoTiffSpec}. */
function byteCacheBlocks(options: EngineOptions): number {
    return Math.max(1, Math.round((options.byteCacheSize ?? DEFAULT_BYTE_CACHE_MIB) * 16));
}

/**
 * The options of each request to an input: the input's own over the model's live ones, sent to a URL the
 * application gave; for discovered sources only on their allowed origin or through their hook; or the `access` hook.
 */
function accessOf(input: EngineSource, url: string | undefined, options: EngineOptions, http: HttpState): () => AccessResult {
    const rule = discoveredInputs.get(input);
    const own = (): HttpAccessOptions => ({
        credentials: input.credentials ?? http.credentials,
        requestHeaders: input.requestHeaders !== undefined ? input.requestHeaders : http.requestHeaders,
        requestParameters: input.requestParameters !== undefined ? input.requestParameters : http.requestParameters,
    });
    if (!url) return () => null;
    const target = () => new URL(url, typeof location !== "undefined" ? location.href : undefined);
    // What the source says about its own URL comes first.
    if (input.access === "none") return () => null;
    if (typeof input.access === "function") { const hook = input.access; return () => hook(target(), "file"); }
    if (rule?.hook) return () => rule.hook!(target(), rule.kind);
    if (options.access) return () => options.access!(target(), rule?.kind ?? "file");
    if (rule) return () => (rule.origin !== null && originOf(url) === rule.origin ? own() : null);
    return own;
}

/** How the requests of an input are reported: kind `"file"`. */
function observeOf(input: EngineSource, options: EngineOptions): Observe | undefined {
    return options.onRequest ? {onRequest: options.onRequest, kind: "file"} : undefined;
}

async function openInput(input: EngineSource, options: EngineOptions, blocks: DecodedBlockCache, http: HttpState): Promise<OpenFile> {
    const url = input.url !== undefined ? String(input.url) : undefined;
    const access = accessOf(input, url, options, http);
    let tiff: GeoTIFF;
    let sign = typeof input.sign === "function" ? input.sign : undefined;
    if (input.file !== undefined && input.file !== null) {
        const f = input.file;
        try {
            // fromBlob reads slices with FileReader (browsers); elsewhere the Blob is read whole.
            tiff = typeof Blob !== "undefined" && f instanceof Blob
                ? (typeof FileReader !== "undefined" ? await fromBlob(f) : await fromArrayBuffer(await f.arrayBuffer()))
                : f instanceof ArrayBuffer ? await fromArrayBuffer(f) : f as GeoTIFF;
        } catch (error) {
            throw new GeoTiffModelError("Error reading the GeoTIFF file", "ERROR_LOADING_FILE", {error});
        }
    } else {
        if (!url) throw new RangeError("A band input needs a url or a file");
        if (!sign) {
            // The signer the source names, else the first that says the URL is its own.
            const named = typeof input.sign === "string" ? input.sign : undefined;
            const signer = (options.signers ?? []).find((s) => (named !== undefined ? s.id === named : s.matches(url)));
            if (named !== undefined && !signer) {
                const known = (options.signers ?? []).map((s) => s.id).filter(Boolean);
                throw new RangeError(`The source ${url} is to be signed by "${named}", but signers has ${known.length ? `only ${known.join(", ")}` : "none with an id"}: pass that signer in the signers option`);
            }
            // A name alone is not enough: a list of sources (a manifest) may come from elsewhere, and must not be able
            // to send the application's signer, and its token, to a host the signer does not know.
            if (named !== undefined && signer && !(signer.signs ? signer.signs(url) : signer.matches(url))) {
                throw new RangeError(`The source ${withoutQuery(url)} is to be signed by "${named}", but that signer does not sign URLs of ${hostOf(url)}: `
                    + `its ${signer.signs ? "signs" : "matches"}(url) says no. Remove sign from the source, or pass a signer for that host`);
            }
            if (signer) sign = Object.assign((u: string) => signer.sign(u), {signer});
        }
        tiff = await openURL(await signedUrl(url, sign, options.rewriteUrl), access, byteCacheBlocks(options), url, observeOf(input, options));
    }
    const {images, grids, masks} = await imagesOf(tiff, options.reference);
    images.forEach((image) => blocks.attach(image));
    const main = images[0];
    const colourModel = isConvertedToRGB(photometricOf(main)) && bitsPerSampleOf(main) === 8;
    // The palette, loaded once: the resampling default and the default style read it.
    await loadColorMap(main);
    return {
        index: 0, access, input, url, tiff, images, grids, masks, blocks, sign: input.file !== undefined ? undefined : sign,
        nodata: input.nodata !== undefined ? input.nodata : main.getGDALNoData() ?? null,
        // A file with a colour table holds classes: between two of them there is no class to blend to.
        resampling: input.resampling ?? (colorMapOf(main) ? "nearest" : "bilinear"),
        bandCount: colourModel ? 3 : main.getSamplesPerPixel(),
        colourModel,
    };
}

async function signedUrl(url: string, sign: ((url: string) => Promise<string>) | undefined, rewrite?: (url: string) => string): Promise<string> {
    const signed = sign ? await sign(url) : url;
    return rewrite ? rewrite(signed) : signed;
}

async function imagesOf(tiff: GeoTIFF, reference?: CoordinateReference): Promise<{ images: GeoTIFFImage[]; grids: RasterGrid[]; masks: (GeoTIFFImage | null)[] }> {
    const all = await readImages(tiff);
    const images = all.filter((image) => !isMaskImage(image))
        .sort((a, b) => b.getWidth() - a.getWidth() || b.getHeight() - a.getHeight());
    const maskImages = all.filter(isMaskImage);
    const main = images[0];
    if (!main) throw new GeoTiffModelError("The GeoTIFF contains no image", "ERROR_LOADING_FILE");
    const mainGrid = reference?.identifier === "CRS:1"
        ? {width: main.getWidth(), height: main.getHeight(), resX: 1, resY: 1, west: 0, north: main.getHeight()}
        : gridOfMainImage(main);
    if (!mainGrid) throw new GeoTiffModelError("The GeoTIFF has no georeferencing; pass options.reference", "BoundsMissing");
    return {
        images,
        grids: images.map((image, i) => (i === 0 ? mainGrid : gridOfOverview(mainGrid, image))),
        masks: images.map((image) => maskImages.find((m) => m.getWidth() === image.getWidth() && m.getHeight() === image.getHeight()) ?? null),
    };
}

async function reopen(file: OpenFile, options: EngineOptions): Promise<void> {
    const tiff = await openURL(await signedUrl(file.url!, file.sign, options.rewriteUrl), file.access, byteCacheBlocks(options), file.url,
        observeOf(file.input, options));
    const {images, grids, masks} = await imagesOf(tiff, options.reference);
    images.forEach((image) => file.blocks.attach(image));
    file.tiff = tiff;
    file.images = images;
    file.grids = grids;
    file.masks = masks;
}

/**
 * The bands a source gives the model: those its `bands` list, else the file's GDAL band descriptions when they are
 * valid, unique identifiers, else `b1`..`bN`. `index` is the source's place in `sources`, for messages.
 */
async function declaredBands(file: OpenFile, index: number, catalog?: Record<string, BandDetails>): Promise<DeclaredBand[]> {
    const {input, bandCount: count} = file;
    const where = index >= 0 ? `sources[${index}].bands` : "bands";
    const described = describedBands(input.bands, where);
    if (described) {
        return described.map((description, i) => {
            const band = description.band ?? i + 1;
            if (band > count) {
                throw new RangeError(`${where}[${i}]: the file has ${count} band${count === 1 ? "" : "s"}, there is no band ${band}${file.url ? ` in ${file.url}` : ""}`);
            }
            return {sample: band - 1, description};
        });
    }
    const fallback = Array.from({length: count}, (_, i) => `b${i + 1}`);
    // A colour image says what its samples are: red, green, blue (and alpha). Also one converted to RGB when read.
    let names = file.colourModel ? ["red", "green", "blue"] : colourSampleNames(file.images[0], count) ?? fallback;
    if (!file.colourModel) {
        // Sequentially: concurrent first reads of the deferred GDAL_METADATA tag can fail in geotiff.js.
        const descriptions: (string | null)[] = [];
        for (let i = 0; i < count; i++) descriptions.push(await gdalBandDescription(file.images[0], i));
        if (descriptions.every((d) => d && IDENTIFIER.test(d)) && new Set(descriptions).size === count) names = descriptions as string[];
    }
    // What the spec says such a name means (bandDescriptions), for bands that the source did not list.
    return names.map((name, sample) => ({sample, description: {...catalog?.[name], name}}));
}

/**
 * Holds the sources to what the spec says they are to each other (`combine`): a list that is something else is
 * refused, with what was found.
 */
function checkCombine(combine: "bands" | "mosaic" | "time", sources: { period?: string; names: string[] }[]): void {
    const periods = new Set(sources.map((s) => s.period).filter((p): p is string => p !== undefined));
    const without = sources.filter((s) => s.period === undefined).length;
    const says = `combine is "${combine}"`;
    if (combine === "time") {
        if (without) throw new RangeError(`${says}, but ${without} of the ${sources.length} sources have no period: give each source the period it belongs to (period: "2024-06")`);
        if (periods.size < 2) throw new RangeError(`${says}, but the sources have one period (${[...periods][0]}): a time series needs at least two`);
        return;
    }
    if (periods.size) {
        throw new RangeError(`${says}, but ${sources.length - without} of the ${sources.length} sources have a period (${[...periods].slice(0, 3).join(", ")}${periods.size > 3 ? ", ..." : ""}): `
            + 'that is a time series (combine: "time"); remove the periods to combine them otherwise');
    }
    if (combine === "bands") {
        const seen = new Map<string, number>();
        sources.forEach((s, i) => s.names.forEach((name) => {
            if (seen.has(name)) {
                throw new RangeError(`${says}, but the band "${name}" is in sources[${seen.get(name)}] and in sources[${i}]: the same band in several files is a mosaic `
                    + '(combine: "mosaic"), or the band over time (give each source its period, combine: "time")');
            }
            seen.set(name, i);
        }));
        return;
    }
    // A mosaic: the same bands in several files, side by side. Each scene may be several files (one per band).
}

/**
 * Every source a model was given, in the order given, and those among them that are not open yet; for manifests.
 *
 * @internal
 *
 * @category Model
 */
export function modelSources(model: GeoTiffTileSetModel): { all: EngineSource[]; pending: EngineSource[] } {
    const m = model as unknown as { _init: ModelInit };
    return {all: m._init.all, pending: (m._init.deferred?.pending ?? []).map((p) => p.input)};
}

/**
 * What a model would have had by default at creation (see {@link ModelInit.defaults}), for compact manifests.
 *
 * @internal
 *
 * @category Model
 */
export function modelDefaults(model: GeoTiffTileSetModel): ModelDefaults {
    return (model as unknown as { _init: ModelInit })._init.defaults;
}

/**
 * The options and signer of each opened input of a model, for manifests.
 *
 * @internal
 *
 * @category Model
 */
export function modelInputs(model: GeoTiffTileSetModel): { input: EngineSource; url?: string; sign?: (url: string) => Promise<string>; options: EngineOptions }[] {
    const m = model as unknown as { _files: OpenFile[]; _init: ModelInit };
    return m._files.map((f) => ({input: f.input, url: f.url, sign: f.sign, options: m._init.options}));
}

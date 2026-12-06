/**
 * What a GeoTIFF's header says, for an application that decides whether and how to open it: the projection the
 * file (or its `.prj`) holds, whether it can be shown and from which zoom, its bands, its layout. Facts only: no
 * pixel is decoded, nothing is resolved or registered, and the application decides what to do with them.
 */
import type {GeoTIFF, GeoTIFFImage} from "geotiff";
import type {RiaGeoTiffProblem} from "./errors.js";
import {chooseImage} from "./elevation.js";
import {gridOfMainImage, gridOfOverview, type RasterGrid} from "./geometry.js";
import {readCost} from "./readCost.js";
import {geoKeysOf, photometricOf, tag} from "./tiff.js";
import {referenceIdentifierFromGeoKeys, sampleTypeName} from "./utils.js";

/**
 * The projection a file states, as it states it: for the application to resolve (load a definition LuciadRIA does
 * not have, parse a WKT, or ask the user). Nothing here is checked against LuciadRIA.
 *
 * @category Model
 * @since 1.1.0
 */
export interface FileProjection {
    /** The EPSG code the file's GeoKeys declare (`"EPSG:32633"`), or null when they declare none. */
    epsg: string | null;
    /**
     * The text of a `.prj` (WKT), as it is: the one next to the file for {@link GeoTiffTileSetModel.infoFromURL}
     * when the file declares no EPSG code, or the one given to {@link GeoTiffTileSetModel.infoFromFile}. A GeoTIFF
     * itself holds no WKT. Null when there is none.
     */
    wkt: string | null;
    /**
     * The file's GeoKeys, when they declare no EPSG code but describe a projection by its parameters (a projection
     * GDAL wrote as "user-defined"): what the file holds, for an application that builds the definition itself.
     */
    geoKeys?: Record<string, unknown>;
}

/**
 * Whether a file can be shown, judged from its header with the limits of the model that would open it: what one
 * read of a tile decodes at each zoom level (the blocks it touches, whole, and the array returned), against
 * `limits.readSize`. A COG reads small blocks from an overview that matches the zoom: it is `"ok"` at any size.
 *
 * @category Model
 * @since 1.1.0
 */
export interface FileView {
    /**
     * `"ok"`: every zoom level can be shown. `"zoomed-in-only"`: zoomed out further than `coarsestResolution`, its
     * tiles are no data (the file has no overview that coarse); closer in it shows. `"too-large"`: even at full
     * resolution one tile's read is over the limit (very large strips): nothing of it can be shown.
     */
    status: "ok" | "zoomed-in-only" | "too-large";
    /** The largest read of a tile over the zoom levels judged (from full resolution up to the first one over the limit), in bytes. */
    worstReadBytes: number;
    /** The limit it was judged with (`limits.readSize`), in bytes. */
    limitBytes: number;
    /** For `"zoomed-in-only"`: the pixel size, in the file's units, of the coarsest view that can be shown. */
    coarsestResolution?: number;
    /** Why, with codes: `view.zoomed-in-only` (`{resolution}`), `view.too-large` (`{bytes, limit}`). Empty when `"ok"`. */
    problems: RiaGeoTiffProblem[];
}

/**
 * One band (sample) of a file, as its header describes it.
 *
 * @category Model
 * @since 1.1.0
 */
export interface FileBand {
    /** The GDAL band description, else `b1`, `b2`, … */
    name: string;
    /** The type of its raw values: `"uint8"`, `"int16"`, `"float32"`, … */
    dataType: string;
    /** The no-data value GDAL declares (NaN included), or null. */
    nodata: number | null;
    /** GDAL's scale (`value = raw * scale + offset`), 1 when absent. */
    scale: number;
    /** GDAL's offset, 0 when absent. */
    offset: number;
    /** GDAL's unit of the values (`"m"`), when given. */
    unit?: string;
    /** GDAL's statistics, when the file holds them (computed by GDAL, not read here). */
    statistics?: {
        /** Smallest value. */
        min?: number;
        /** Largest value. */
        max?: number;
        /** Mean of the values. */
        mean?: number;
        /** Standard deviation of the values. */
        stdDev?: number;
    };
}

/** The facts of a file that the info adds to its layout. @internal */
export interface FileFacts {
    projection: FileProjection;
    view: FileView;
    extent: [number, number, number, number] | null;
    compression: string;
    colour: string;
    fileBands: FileBand[];
    resolutions: number[];
}

const COMPRESSION: Record<number, string> = {
    1: "none", 2: "ccitt-rle", 3: "ccitt-fax3", 4: "ccitt-fax4", 5: "lzw", 6: "jpeg-old", 7: "jpeg", 8: "deflate",
    32773: "packbits", 32946: "deflate", 34712: "jpeg2000", 34887: "lerc", 34925: "lzma", 50000: "zstd", 50001: "webp",
};
const COLOUR: Record<number, string> = {0: "white-is-zero", 1: "gray", 2: "rgb", 3: "palette", 4: "mask", 5: "cmyk", 6: "ycbcr", 8: "cielab"};
const DEFAULT_READ_MIB = 256;

/** A pixel grid for an image without georeferencing: pixel units, so that the verdict still holds. */
function pixelGrid(image: GeoTIFFImage, main: GeoTIFFImage): RasterGrid {
    const f = main.getWidth() / image.getWidth();
    return {west: 0, north: 0, resX: f, resY: main.getHeight() / image.getHeight(), width: image.getWidth(), height: image.getHeight()};
}

/**
 * The verdict for images ordered full resolution first, read in `tileSize` tiles, against `maxReadBytes`. The zoom
 * levels and the image of each are chosen as the model chooses them (a quadtree whose deepest level has the
 * finest pixels; {@link chooseImage}); of the tiles of a level, the one whose window touches the most blocks.
 *
 * @internal
 */
export function viewOf(images: GeoTIFFImage[], grids: RasterGrid[], tileSize: number, maxReadBytes: number): FileView {
    const main = grids[0];
    const finest = Math.min(main.resX, main.resY);
    const pixels = Math.max(main.width * main.resX, main.height * main.resY) / finest;
    const levelCount = Math.max(1, Math.ceil(Math.log2(pixels / tileSize) - 1e-9) + 1);
    const bands = images[0].getSamplesPerPixel();
    let worst = 0, coarsestOk: number | undefined, finestCost = 0;
    for (let level = levelCount - 1; level >= 0; level--) {
        const spacing = finest * 2 ** (levelCount - 1 - level);
        const k = chooseImage(grids, spacing, spacing);
        const grid = grids[k], image = images[k];
        const w = Math.min(grid.width, Math.ceil(tileSize * spacing / grid.resX));
        const h = Math.min(grid.height, Math.ceil(tileSize * spacing / grid.resY));
        // The model's tiles are aligned with the file's north-west corner: the window of the tile that touches the
        // most blocks, along each axis.
        const x0 = worstStart(grid.width, w, image.getTileWidth());
        const y0 = worstStart(grid.height, h, image.getTileHeight());
        const cost = readCost(image, [x0, y0, Math.min(grid.width, x0 + w), Math.min(grid.height, y0 + h)], bands).total;
        worst = Math.max(worst, cost);
        if (level === levelCount - 1) finestCost = cost;
        if (cost <= maxReadBytes) coarsestOk = spacing;
        else break;   // coarser levels read more of the same image, or of the same coarsest overview
    }
    const mib = (n: number) => `${Math.ceil(n / 1048576).toLocaleString("en-US")} MiB`;
    if (finestCost > maxReadBytes) {
        return {status: "too-large", worstReadBytes: worst, limitBytes: maxReadBytes, problems: [{code: "view.too-large", path: "", severity: "error",
            params: {bytes: finestCost, limit: maxReadBytes},
            message: `one tile at full resolution would decode ${mib(finestCost)}, over the limit of ${mib(maxReadBytes)} (limits.readSize): its blocks are too large. Convert it to a COG (gdal_translate -of COG)`}]};
    }
    // Coarser than the coarsest level the loop reached: the last level read the whole coarsest image, or broke.
    const coarsestSpacing = finest * 2 ** (levelCount - 1);
    if (coarsestOk !== undefined && coarsestOk < coarsestSpacing) {
        return {status: "zoomed-in-only", worstReadBytes: worst, limitBytes: maxReadBytes, coarsestResolution: coarsestOk,
            problems: [{code: "view.zoomed-in-only", path: "", severity: "warning", params: {resolution: coarsestOk},
                message: `zoomed out further than ${coarsestOk} units per pixel, its tiles are no data: the file has no overview that coarse. Convert it to a COG (gdal_translate -of COG) to see all of it at any scale`}]};
    }
    return {status: "ok", worstReadBytes: worst, limitBytes: maxReadBytes, problems: []};
}

/** Of the windows `[k * w, (k + 1) * w)` along an axis of `length` pixels, the start of one touching the most blocks. */
function worstStart(length: number, w: number, block: number): number {
    let best = 0, most = 0;
    for (let start = 0; start < length; start += w) {
        const touched = Math.floor((Math.min(length, start + w) - 1) / block) - Math.floor(start / block) + 1;
        if (touched > most) { most = touched; best = start; }
    }
    return best;
}

async function gdalMetadata(image: GeoTIFFImage, band?: number): Promise<Record<string, unknown>> {
    try {
        return ((await image.getGDALMetadata(band)) ?? {}) as Record<string, unknown>;
    } catch {
        return {};
    }
}

/**
 * The facts of a file: `images` without masks, full resolution first.
 *
 * @internal
 */
export async function fileFacts(_tiff: GeoTIFF, images: GeoTIFFImage[], options: { tileSize?: number; readSize?: number; wkt?: string | null } = {}): Promise<FileFacts> {
    const main = images[0];
    const mainGrid = gridOfMainImage(main);
    const grids = images.map((image, i) => (mainGrid ? (i === 0 ? mainGrid : gridOfOverview(mainGrid, image)) : pixelGrid(image, main)));
    const keys = geoKeysOf(main);
    const epsg = referenceIdentifierFromGeoKeys(keys);
    const described = !epsg && keys && (keys.ProjectedCSTypeGeoKey === 32767 || keys.ProjCoordTransGeoKey !== undefined || keys.GeographicTypeGeoKey === 32767);
    const projection: FileProjection = {epsg, wkt: epsg ? null : (options.wkt ?? null), ...(described ? {geoKeys: {...keys}} : {})};
    const fileBands: FileBand[] = [];
    const nodata = main.getGDALNoData();
    for (let b = 0; b < main.getSamplesPerPixel(); b++) {
        const m = await gdalMetadata(main, b);
        const number = (v: unknown) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
        const statistics = {min: number(m.STATISTICS_MINIMUM), max: number(m.STATISTICS_MAXIMUM), mean: number(m.STATISTICS_MEAN), stdDev: number(m.STATISTICS_STDDEV)};
        const description = typeof m.DESCRIPTION === "string" && m.DESCRIPTION.trim() ? m.DESCRIPTION.trim() : undefined;
        fileBands.push({
            name: description ?? `b${b + 1}`, dataType: sampleTypeName(main), nodata: nodata ?? null,
            scale: number(m.SCALE) || 1, offset: number(m.OFFSET) ?? 0,
            ...(typeof m.UNITTYPE === "string" && m.UNITTYPE ? {unit: m.UNITTYPE} : {}),
            ...(Object.values(statistics).some((v) => v !== undefined)
                ? {statistics: Object.fromEntries(Object.entries(statistics).filter(([, v]) => v !== undefined))} : {}),
        });
    }
    const g = grids[0];
    return {
        projection,
        view: viewOf(images, grids, options.tileSize ?? 256, (options.readSize ?? DEFAULT_READ_MIB) * 1048576),
        extent: mainGrid ? [g.west, g.north - g.height * g.resY, g.west + g.width * g.resX, g.north] : null,
        compression: COMPRESSION[tag<number>(main, "Compression") ?? 1] ?? `code ${tag<number>(main, "Compression")}`,
        colour: COLOUR[photometricOf(main) ?? 1] ?? `code ${photometricOf(main)}`,
        fileBands,
        resolutions: grids.map((grid) => grid.resX),
    };
}

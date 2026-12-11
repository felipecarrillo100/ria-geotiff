/**
 * The kinds of {@link GeoTiffModelError}, by the name the library uses for them inside (the second argument of its
 * constructor, which only the library calls). Applications test {@link RiaGeoTiffError.code}
 * (`"file.load-failed"`, `"reference.unknown"`, ...). Not exported by the package.
 *
 * @category Errors
 */
export type GeoTiffModelErrorCause =
    /**
     * The file could not be fetched or is not a TIFF: a network or CORS error, an HTTP error status, a redirect to
     * another origin that was refused, or bytes geotiff.js cannot parse. `cause` holds the lower-level
     * error.
     */
    | "ERROR_LOADING_FILE"
    /**
     * The coordinate reference of the GeoTIFF is not known to LuciadRIA.
     * `error.identifier` holds the identifier (for example `"EPSG:25832"`): load its definition with
     * `addReference` / `parseWellKnownText` and try again, give the runtime a `resolveReference`, or name a reference in the spec.
     */
    | "UnknownIdentifier"
    /**
     * The GeoTIFF has no georeferencing, or declares no EPSG reference, and the spec names no `reference`.
     */
    | "BoundsMissing"
    /** Elevation was requested for data that cannot represent elevation (for example RGB imagery). */
    | "INVALIDELEVATION"
    /**
     * Data of an already opened file could not be read or decoded while serving tiles (a failed request, a damaged
     * block). Reported as a {@link GeoTiffReadError} to read error listeners; the model recovers where it can.
     */
    | "READ_FAILED"
    /**
     * One read would decode more than `limits.readSize` (see {@link GeoTiffRuntime}): the file has no overview coarse
     * enough for the view, as in a large GeoTIFF without overviews seen zoomed out. Found as the `cause` of
     * a {@link GeoTiffReadError}; its area is shown as no data, and appears when zoomed in. Convert the file to a COG
     * (`gdal_translate -of COG`), or raise `limits.readSize`.
     */
    | "READ_TOO_LARGE"
    /**
     * The sources of a {@link GeoTiffTileSetModel} declare different coordinate references (and no
     * the spec names no `reference`).
     */
    | "REFERENCE_MISMATCH";

/**
 * One problem found in what the application passed: a manifest, a style.
 *
 * Every error of this library carries a list of these in {@link RiaGeoTiffError.problems}, so a user interface shows
 * them all the same way.
 *
 * @category Errors
 */
export interface RiaGeoTiffProblem {
    /**
     * What kind of problem it is, as a stable identifier: `"style.invalid"`, `"expression.invalid"`,
     * `"colormap.invalid"`, `"manifest.invalid"`, and in the info of a file `"view.zoomed-in-only"` and
     * `"view.too-large"` (since 1.1.0), for a polygon mask rule `"geojson.invalid"`, `"geojson.antimeridian"`,
     * `"geojson.position-not-transformable"`, `"geojson.crs-unknown"` and `"geojson.crs-conflict"` (as MapEvolution
     * names them), and `"style.unsupported"` for a polygon rule given to `compileStyle` (since 1.3.0). For applications that show their own, translated texts; `message`
     * is the English text for developers and logs. A code keeps its meaning within a major version.
     */
    code: string;
    /** The values the message is made of, by name; absent when the code needs none. */
    params?: Record<string, unknown>;
    /**
     * Where the problem is, as a JSON path into what was passed: `"sources[0].url"` (manifest),
     * `"render.red"` (style); `""` for the whole value.
     */
    path: string;
    /** `"error"`: it cannot work as given; `"warning"`: it works, but perhaps not as expected. */
    severity: "error" | "warning";
    /** What is wrong, in English: for developers and logs, and for display where no translation of `code` exists. */
    message: string;
}

/** The code of each {@link GeoTiffModelErrorCause}. */
const CAUSE_CODES: Record<GeoTiffModelErrorCause, string> = {
    ERROR_LOADING_FILE: "file.load-failed", UnknownIdentifier: "reference.unknown", BoundsMissing: "file.bounds-missing",
    INVALIDELEVATION: "elevation.invalid-band", READ_FAILED: "read.failed", READ_TOO_LARGE: "read.too-large", REFERENCE_MISMATCH: "reference.mismatch",
};

/**
 * The base class of every error this library throws or rejects with: {@link GeoTiffModelError} (and
 * {@link GeoTiffReadError}), `ManifestError`, `StyleError`,
 * `ColorMapError` and `ExpressionError`. Built-in errors (`RangeError` for invalid options, the
 * signal's reason when a request is aborted) are not of this class.
 *
 * One shape for display and logging: `message`, `name` (the class), {@link RiaGeoTiffError.problems} (possibly
 * empty) and {@link RiaGeoTiffError.details} (the fields of the subclass, such as `status`, `url`, `cause` or
 * `path`). `JSON.stringify(error)` gives all of it, see {@link RiaGeoTiffError.toJSON}.
 *
 * @example
 * ```ts
 * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
 *
 * const map = ...;          // your LuciadRIA WebGLMap
 * const url = ...;          // what the user typed
 * const errorBox = ...;     // an element of your page
 * try {
 *     const model = await GeoTiffTileSetModel.create({url});
 *     map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
 * } catch (e) {
 *     if (!(e instanceof RiaGeoTiffError)) throw e;
 *     errorBox.textContent = [e.message, ...e.problems.map((p) => `${p.severity} ${p.path}: ${p.message}`)].join("\n");
 *     console.table(e.details());
 * }
 * ```
 *
 * @category Errors
 */
export class RiaGeoTiffError extends Error {
    /** The problems one by one (path, severity, message); empty when the error is not about a value passed. */
    readonly problems: RiaGeoTiffProblem[];
    /**
     * What kind of error it is, as a stable identifier, for applications that show their own, translated texts:
     * `"file.load-failed"`, `"reference.unknown"` (params `identifier`), `"reference.mismatch"`,
     * `"file.bounds-missing"`, `"elevation.invalid-band"` (params `pixelFormat`), `"read.failed"` (params `url`,
     * `image`, `recovery`), `"read.too-large"`, `"style.invalid"` (params `path`), `"expression.invalid"` (params
     * `position`), `"colormap.invalid"` (params `path`), `"manifest.invalid"`, else `"geotiff.error"`. `message` is
     * the English text for developers and logs. A code keeps its meaning and its params within a major version.
     * Options that cannot be right are refused with a built-in `RangeError`, which has no code: they are mistakes
     * in the program, not something to tell its user.
     */
    readonly code: string;
    /** The values the message is made of, by name: `{identifier: "EPSG:25832"}` for `"reference.unknown"`. */
    readonly params: Record<string, unknown>;

    /**
     * Creates an error. Applications normally only catch these errors; the library creates them.
     *
     * @param message human readable description, available as `error.message`
     * @param problems the problems one by one; default none
     * @param info the error's `code` (default `"geotiff.error"`) and `params` (default none)
     */
    constructor(message: string, problems: RiaGeoTiffProblem[] = [], info: { code?: string; params?: Record<string, unknown>; cause?: unknown } = {}) {
        super(message);
        this.name = "RiaGeoTiffError";
        this.problems = problems;
        this.code = info.code ?? "geotiff.error";
        this.params = info.params ?? {};
        // The standard place of the error underneath (network, geotiff.js, LuciadRIA): `error.cause`.
        if (info.cause !== undefined) this.cause = info.cause;
    }

    /**
     * The error underneath, when there is one: what the network, geotiff.js or LuciadRIA said. The standard
     * `Error.cause`, so loggers and developer tools show it.
     */
    override cause?: unknown;

    /**
     * The fields of the subclass that are set, for display: for example
     * `{identifier: "EPSG:25832"}` for a {@link GeoTiffModelError}, `{path: "render.red"}` for a `StyleError`.
     * The error underneath (`cause`) is given as its message.
     * `name`, `message`, `stack`, `problems`, `code` and `params` are not included.
     *
     * @returns a new object with every field that is not undefined
     */
    details(): Record<string, unknown> {
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(this)) {
            if (value === undefined || key === "name" || key === "message" || key === "stack" || key === "problems" || key === "code" || key === "params") continue;
            out[key] = value instanceof Error ? value.message : value;
        }
        return out;
    }

    /**
     * The error as JSON, for logs: `JSON.stringify(error)` calls it.
     *
     * @returns `{name, message, problems, ...details()}`
     */
    toJSON(): Record<string, unknown> {
        return {name: this.name, code: this.code, params: this.params, message: this.message, problems: this.problems, ...this.details()};
    }
}

/**
 * Error with which {@link GeoTiffTileSetModel.create} and {@link GeoTiffTileSetModel.infoFromURL} reject when a
 * file cannot be used.
 *
 * Test {@link RiaGeoTiffError.code} to react to a specific problem.
 *
 * @example
 * ```ts
 * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
 *
 * const map = ...;                         // your LuciadRIA WebGLMap
 * const url = ...;                         // URL of a COG, provided by the application
 * try {
 *   const model = await GeoTiffTileSetModel.create({url});
 *   map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
 * } catch (error) {
 *   if (error instanceof GeoTiffModelError && error.code === "reference.unknown") {
 *     console.log(`Load the definition of ${error.identifier} first`);
 *   }
 * }
 * ```
 *
 * @category Errors
 */
export class GeoTiffModelError extends RiaGeoTiffError {
    /** For `"reference.unknown"`: the reference identifier LuciadRIA does not know (also in `params`). */
    readonly identifier?: string;
    /** For `"elevation.invalid-band"`: a description of the pixel layout that was found (also in `params`). */
    readonly pixelFormat?: string;

    /**
     * Creates an error. Applications normally only catch these errors; the library creates them.
     *
     * @param message human readable description, available as `error.message`
     * @param cause which kind of error, by its internal name; it gives the error its `code`
     * @param details optional extra information: `identifier`, `pixelFormat`, further `params`, and `error`, the
     *   error underneath, which becomes {@link RiaGeoTiffError.cause}
     */
    constructor(message: string, cause: GeoTiffModelErrorCause, details: { identifier?: string; pixelFormat?: string; error?: unknown; params?: Record<string, unknown> } = {}) {
        super(message, [], {code: CAUSE_CODES[cause] ?? "geotiff.error", params: {
            ...(details.identifier !== undefined ? {identifier: details.identifier} : {}),
            ...(details.pixelFormat !== undefined ? {pixelFormat: details.pixelFormat} : {}), ...details.params},
            ...(details.error !== undefined ? {cause: details.error} : {})});
        this.name = "GeoTiffModelError";
        this.identifier = details.identifier;
        this.pixelFormat = details.pixelFormat;
    }
}

/**
 * What the model did after a {@link GeoTiffReadError}:
 * - `"finerImage"`: the data was read from a more detailed image (overview) of the same file instead;
 * - `"retry"`: the request did not get through (the network, a busy browser, a server that says try later). The
 *   read is tried again, a little later each time, for about a minute; the tile waits and is delivered whole.
 * - `"nodata"`: no image of the file could be read for that area, which is shown as no data: the file is damaged,
 *   or its requests kept failing for all that time.
 *
 * @category Errors
 */
export type GeoTiffReadRecovery = "finerImage" | "retry" | "nodata";

/**
 * A problem reading data from a file while serving tiles. The tile is still delivered (see `recovery`), so this is
 * reported to read error listeners (`model.addReadErrorListener` / the runtime's `onReadError`) rather than thrown.
 * Each combination of file and image is reported once per model; a request that does not get through (`"retry"`,
 * and `"nodata"` after every try) is reported once per outage, so again when the file has read in between.
 *
 * @category Errors
 */
export class GeoTiffReadError extends GeoTiffModelError {
    /** URL of the file, or `"file <index>"` when the file was not opened from a URL. */
    readonly url: string;
    /** Index of the file in the model (0 for single-file models; the order of the sources for `GeoTiffTileSetModel.create`). */
    readonly fileIndex: number;
    /** The image that failed: 0 = full resolution, higher = coarser overviews. */
    readonly image: number;
    /** What the model did instead, see {@link GeoTiffReadRecovery}. */
    readonly recovery: GeoTiffReadRecovery;

    /**
     * Creates a read error (code `"read.failed"`) with a message naming the file, the image and the recovery.
     * Applications normally only receive these errors in read error listeners; the library creates them.
     *
     * @param details what failed: `url` (or `"file <index>"`), `fileIndex`, `image` (0 = full resolution),
     *   `recovery` (see {@link GeoTiffReadRecovery}) and `error`, the error underneath, which becomes
     *   {@link RiaGeoTiffError.cause}
     */
    constructor(details: { url: string; fileIndex: number; image: number; recovery: GeoTiffReadRecovery; error: unknown }) {
        const reason = (details.error as Error)?.message ?? String(details.error);
        super(
            `Cannot read image ${details.image} of ${details.url} (${reason}); `
            + (details.recovery === "finerImage" ? "using a more detailed image instead"
                : details.recovery === "retry" ? "trying again" : "its area is shown as no data"),
            "READ_FAILED",
            {error: details.error, params: {url: details.url, image: details.image, recovery: details.recovery}},
        );
        this.name = "GeoTiffReadError";
        this.url = details.url;
        this.fileIndex = details.fileIndex;
        this.image = details.image;
        this.recovery = details.recovery;
    }
}

/**
 * Receives {@link GeoTiffReadError}s, see `addReadErrorListener` of {@link GeoTiffTileSetModel} and its
 * `onReadError` option. Errors thrown by a listener are caught and logged with `console.error`.
 *
 * @category Errors
 */
export type GeoTiffReadErrorListener = (error: GeoTiffReadError) => void;

/**
 * What a URL or a file is: a GeoTIFF, a ria-geotiff manifest, or another JSON document (handed to the
 * application), found with one range request, so that an application can offer a single box for any source.
 */
import type {HttpAccessOptions} from "../fileutils.js";
import {accessFetch, RedirectWithheldError, type AccessHook, type RiaGeoTiffRequest, type RiaGeoTiffRequestListener} from "../http.js";
import type {UrlSigner} from "../signers.js";
import type {RiaGeoTiffProblem} from "../errors.js";
import {analyzeCog, IDENTIFY_PROBE_BYTES, urlReader, type CogProbe} from "./cog.js";
import {MANIFEST_TYPE, validateManifest, type StackManifest} from "./manifest.js";

export {IDENTIFY_PROBE_BYTES};

/** Largest JSON document {@link identifySource} reads, in bytes (32 MiB); a larger one is reported as unknown.
 *
 * @category Sources */
export const IDENTIFY_MAX_JSON_BYTES = 32 * 1024 * 1024;

/**
 * Options of {@link identifySource}: the HTTP options of `GeoTiffTileSetModel.create`, applied with the same rules
 * (credentials, headers and parameters only to the origin of the URL given, redirects to another origin refused),
 * and an abort signal.
 *
 * @category Sources
 */
export interface IdentifySourceOptions extends HttpAccessOptions {
    /** Decides the options of the requests instead (kind `"source"`), see {@link AccessHook}. */
    access?: AccessHook;
    /** Rewrites the URL before it is requested (a CORS proxy), as for GeoTIFF sources. The result shows the URL as given. */
    rewriteUrl?: (url: string) => string;
    /** Signers tried on the URL, as for GeoTIFF sources (see {@link UrlSigner}). Default: none. */
    signers?: readonly UrlSigner[];
    /** Aborts the requests: the promise then rejects with the signal's reason. */
    signal?: AbortSignal;
    /** Called after every request (kind `"source"`), for logs and request counters; see {@link RiaGeoTiffRequest}. */
    onRequest?: RiaGeoTiffRequestListener;
}

/** The kinds {@link identifySource} recognises, the `kind` of an {@link IdentifiedSource}.
 *
 * @category Sources */
export type SourceKind = IdentifiedSource["kind"];

/** Fields of every {@link IdentifiedSource}.
 *
 * @category Sources */
export interface IdentifiedBase {
    /**
     * The absolute URL that was identified, as given (relative URLs resolved against the page), without signing,
     * rewriting or added request parameters. Undefined for a `Blob` or `File`.
     */
    url?: string;
    /** The `Blob` or `File` that was identified; undefined for a URL. */
    file?: Blob;
}

/**
 * A TIFF (classic or BigTIFF): open it with `GeoTiffTileSetModel.create({url})` or `({file})`, whether it is a COG
 * or not (`cog` says how efficiently it will stream).
 *
 * @category Sources */
export interface IdentifiedGeoTiff extends IdentifiedBase {
    /** A TIFF file. */
    kind: "geotiff";
    /** True for BigTIFF (`II+` / `MM+`). */
    bigTiff: boolean;
    /**
     * Whether it is a Cloud Optimized GeoTIFF, and why not: the same analysis as {@link probeCog}, made from the
     * bytes already read (plus one more read when the directories continue beyond them).
     */
    cog: CogProbe;
}

/** A ria-geotiff manifest: open it with `GeoTiffTileSetModel.create({manifest, base: url})`.
 *
 * @category Sources */
export interface IdentifiedManifest extends IdentifiedBase {
    /** A manifest (`type: "ria-geotiff/stack"`). */
    kind: "manifest";
    /** The manifest as read (not changed). */
    manifest: StackManifest;
    /** The problems of {@link validateManifest}; empty when it is valid. `GeoTiffTileSetModel.create` rejects an invalid one. */
    problems: RiaGeoTiffProblem[];
    /** The document read (the same object as `manifest`). */
    document: unknown;
}

/**
 * A JSON document that is not a ria-geotiff manifest: for the application, or another library, to say what it is.
 * A STAC catalog, collection or item arrives here: a STAC library reads it from `document` (for example
 * `identifyStacDocument(document, url)` of `stac-finder`), and gives the model a list of sources.
 *
 * @category Sources
 */
export interface IdentifiedJson extends IdentifiedBase {
    /** A JSON object or array that this library does not open itself. */
    kind: "json";
    /** The parsed document, as it was read. */
    document: unknown;
}

/** Not a source this library opens, with the reason.
 *
 * @category Sources */
export interface IdentifiedUnknown extends IdentifiedBase {
    /** Not recognised. */
    kind: "unknown";
    /**
     * Why, in English, for display: the HTTP status (401 and 403 mention credentials), an HTML page, CORS or network
     * failure, text that is neither a TIFF nor JSON, an empty body, ...
     */
    reason: string;
    /** The HTTP status, when the server answered with an error. */
    status?: number;
    /** The parsed JSON, when the body was JSON. */
    document?: unknown;
}

/** The result of {@link identifySource}: one variant per {@link SourceKind}.
 *
 * @category Sources */
export type IdentifiedSource = IdentifiedGeoTiff | IdentifiedManifest | IdentifiedJson | IdentifiedUnknown;

const CORS = "the server does not allow this page to read it (CORS), or it is unreachable";

/**
 * Finds out what a URL or a file is, so that one input box can open anything: a GeoTIFF, a ria-geotiff manifest,
 * or a JSON document of another kind, which is handed to the application.
 *
 * One request: a range request for the first {@link IDENTIFY_PROBE_BYTES} bytes (`Range: bytes=0-65535`, a
 * CORS-safelisted header, so no preflight). A server that ignores Range and answers 200 works too: only what is
 * needed is read and the rest of the body is cancelled. A JSON document longer than the probe costs a second plain
 * GET (or, after a 200, the rest of the same body), up to {@link IDENTIFY_MAX_JSON_BYTES}. A `Blob` or `File` is read
 * the same way, without requests. The probe is never answered from the browser cache (`cache: "no-store"`), and JSON
 * from a partial answer that does not parse is read once more with a plain GET: a server that compresses partial
 * answers, with a cache in between, can cut them short where the page cannot see it.
 *
 * - TIFF magic (`II*\0`, `MM\0*`, BigTIFF `II+\0`, `MM\0+`): `"geotiff"`, with `cog`, the analysis of
 *   {@link probeCog} made from the same bytes. When the directories continue beyond the first bytes (large files
 *   with many tiles), that costs one more range request. The georeferencing is not checked here:
 *   `GeoTiffTileSetModel.infoFromURL` or `create` does that.
 * - JSON with `type: "ria-geotiff/stack"`: `"manifest"`, validated (problems are reported, not thrown).
 * - Any other JSON: `"json"`, with the parsed `document`. What it is, is for the application to say: a STAC
 *   catalog, collection or item goes to the STAC library of your choice (or to your own code), which gives back a
 *   list of files for `GeoTiffTileSetModel.create({sources})`.
 * - Anything else: `"unknown"`, with a reason.
 *
 * The options are the HTTP options of `GeoTiffTileSetModel.create`, with the same rules: credentials,
 * headers and parameters go to the URL's origin only (or as the `access` hook decides, kind `"source"`), a matching
 * signer signs the URL and `rewriteUrl` rewrites it; the result shows the URL without any of that.
 *
 * @param source What the user gave: a URL (absolute, or relative to the page), or a `Blob` / `File`.
 * @param options HTTP options and an abort signal, see {@link IdentifySourceOptions}.
 * @returns A promise of what the source is, with the document read (so it need not be fetched again).
 * @throws `RangeError` (rejection) when `source` is not a non-empty string, a `URL` or a `Blob`, or is a relative URL
 *   outside a browser page.
 * @throws The abort reason (rejection) when `options.signal` aborts. HTTP errors, CORS failures and unrecognised
 *   content are not thrown: they give `kind: "unknown"` with a reason.
 * @example
 * ```ts
 * import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
 *
 * const map = ...;   // your LuciadRIA WebGLMap
 * const url = ...;   // what the user typed
 * const found = await identifySource(url);
 * let model: GeoTiffTileSetModel | null = null;
 * switch (found.kind) {
 *     case "geotiff":
 *         if (!found.cog.isCog) console.warn(`Not a COG, opens slowly: ${found.cog.reasons.join("; ")}`);
 *         model = await GeoTiffTileSetModel.create({url});
 *         break;
 *     case "manifest": model = await GeoTiffTileSetModel.create({manifest: found.manifest, base: found.url}); break;
 *     case "json": {
 *         // Not this library's: for example a STAC document. Hand it to the code that knows it.
 *         const sources = await myCatalogCode(found.document, found.url);   // returns a list of {url, bands, ...}
 *         model = await GeoTiffTileSetModel.create({sources});
 *         break;
 *     }
 *     case "unknown": console.log(found.reason); break;
 * }
 * if (model) map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Opened"}));
 * ```
 *
 * @category Sources
 */
export async function identifySource(source: string | URL | Blob, options: IdentifySourceOptions = {}): Promise<IdentifiedSource> {
    if (typeof Blob !== "undefined" && source instanceof Blob) return identifyBlob(source, options.signal);
    if (!(source instanceof URL) && (typeof source !== "string" || !source.trim())) {
        throw new RangeError("identifySource needs a URL (string or URL) or a Blob");
    }
    let url: string;
    try {
        url = new URL(String(source).trim(), typeof location !== "undefined" ? location.href : undefined).toString();
    } catch {
        throw new RangeError(`Not a URL: ${String(source)}`);
    }
    const signal = options.signal;
    const access: HttpAccessOptions | null = options.access ? await options.access(new URL(url), "source") : options;
    const signer = (options.signers ?? []).find((s) => s.matches(url));
    const target = async () => {
        const signed = signer ? await signer.sign(url) : url;
        return options.rewriteUrl ? options.rewriteUrl(signed) : signed;
    };
    // What the application's own signer or rewriteUrl throws is said as such: it is not the network's doing.
    try {
        await target();
    } catch (e) {
        if (signal?.aborted) throw signal.reason;
        return {kind: "unknown", url, reason: `rewriteUrl or the signer failed: ${(e as Error)?.message ?? String(e)}`};
    }
    let response: Response;
    try {
        response = await accessFetch(await target(), access, {headers: {Range: `bytes=0-${IDENTIFY_PROBE_BYTES - 1}`}, cache: "no-store", signal}, fetch,
            {onRequest: options.onRequest, kind: "source", url});
    } catch (e) {
        if (signal?.aborted) throw signal.reason;
        return {kind: "unknown", url, reason: requestFailure(e)};
    }
    if (!response.ok) return statusFailure(url, response);
    const partial = response.status === 206;
    const reader = response.body?.getReader();
    const first = await readUpTo(response, reader, IDENTIFY_PROBE_BYTES, signal);
    const tiff = tiffMagic(first.bytes);
    if (tiff !== null) {
        if (!first.done) await reader?.cancel().catch(() => undefined);
        // The COG analysis from the bytes read; directories beyond them cost one more range request.
        const more = urlReader(url, options);
        const head = first.bytes.subarray(0, IDENTIFY_PROBE_BYTES);
        // Shorter than asked before the end of the file the answer gives: cut on the way; read again (said if cut again).
        const size = Number(/\/(\d+)\s*$/.exec(response.headers.get("Content-Range") ?? "")?.[1]);
        const cut = partial && Number.isFinite(size) && head.length < Math.min(IDENTIFY_PROBE_BYTES, size);
        let cog: CogProbe;
        try {
            cog = await analyzeCog(async (offset, length) => (offset === 0 && !cut ? head.subarray(0, length) : more.reader(offset, length)));
        } catch (e) {
            if (!more.failed(e)) throw e;
            cog = e as CogProbe;
        }
        return {kind: "geotiff", url, bigTiff: tiff, cog};
    }
    // The whole document with a plain GET, up to the limit; or why it could not be read.
    const whole = async (): Promise<Uint8Array | IdentifiedUnknown> => {
        try {
            const full = await accessFetch(await target(), access, {cache: "no-store", signal}, fetch, {onRequest: options.onRequest, kind: "source", url});
            if (!full.ok) return statusFailure(url, full);
            const fullReader = full.body?.getReader();
            const rest = await readUpTo(full, fullReader, IDENTIFY_MAX_JSON_BYTES + 1, signal);
            // Larger than the limit: the rest is not wanted.
            if (!rest.done) await fullReader?.cancel().catch(() => undefined);
            return rest.bytes;
        } catch (e) {
            if (signal?.aborted) throw signal.reason;
            return {kind: "unknown", url, reason: requestFailure(e)};
        }
    };
    const tooLarge = (): IdentifiedUnknown => ({kind: "unknown", url, reason: `a JSON document larger than ${IDENTIFY_MAX_JSON_BYTES / 1048576} MiB`});
    let bytes = first.bytes;
    let total = NaN;
    if (looksLikeJson(bytes)) {
        total = Number(/\/(\d+)\s*$/.exec(response.headers.get("Content-Range") ?? "")?.[1]);
        const complete = partial ? (Number.isFinite(total) ? bytes.length >= total : bytes.length < IDENTIFY_PROBE_BYTES) : first.done;
        if (!complete) {
            if (partial) {
                // A larger document than the probe: read it with a plain GET.
                const read = await whole();
                if (!(read instanceof Uint8Array)) return read;
                bytes = read;
            } else {
                const rest = await readUpTo(response, reader, IDENTIFY_MAX_JSON_BYTES + 1 - bytes.length, signal);
                if (!rest.done) await reader?.cancel().catch(() => undefined);
                bytes = concat([bytes, rest.bytes]);
            }
            if (bytes.length > IDENTIFY_MAX_JSON_BYTES) return tooLarge();
        }
    } else if (!first.done) {
        await reader?.cancel().catch(() => undefined);
    }
    const {found, unparsable} = classifyChecked(bytes, {url}, response.headers.get("Content-Type"));
    // A partial answer that seemed complete (its total not readable: another origin that does not expose
    // Content-Range) may have been cut short: a server that compresses 206 answers, with a cache between, gives
    // fewer bytes than the document has. Read once more, whole.
    if (unparsable && partial && !Number.isFinite(total) && bytes === first.bytes) {
        const read = await whole();
        if (!(read instanceof Uint8Array)) return read;
        if (read.length > IDENTIFY_MAX_JSON_BYTES) return tooLarge();
        const again = classifyChecked(read, {url}, response.headers.get("Content-Type"));
        if (again.unparsable && again.found.kind === "unknown") {
            return {...again.found, reason: `${again.found.reason}; a server that compresses partial answers (206) can cut them short`};
        }
        return again.found;
    }
    return found;
}

async function identifyBlob(file: Blob, signal: AbortSignal | undefined): Promise<IdentifiedSource> {
    const head = new Uint8Array(await file.slice(0, IDENTIFY_PROBE_BYTES).arrayBuffer());
    if (signal?.aborted) throw signal.reason;
    const tiff = tiffMagic(head);
    if (tiff !== null) {
        const cog = await analyzeCog(async (offset, length) => {
            if (offset === 0) return head.subarray(0, length);
            if (signal?.aborted) throw signal.reason;
            return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
        });
        return {kind: "geotiff", file, bigTiff: tiff, cog};
    }
    if (looksLikeJson(head) && file.size > head.length) {
        if (file.size > IDENTIFY_MAX_JSON_BYTES) return {kind: "unknown", file, reason: `a JSON document larger than ${IDENTIFY_MAX_JSON_BYTES / 1048576} MiB`};
        return classify(new Uint8Array(await file.arrayBuffer()), {file}, file.type);
    }
    return classify(head, {file}, file.type);
}

/** Reads a body until `max` bytes or its end. */
async function readUpTo(response: Response, reader: ReadableStreamDefaultReader<Uint8Array> | undefined, max: number,
    signal: AbortSignal | undefined): Promise<{ bytes: Uint8Array; done: boolean }> {
    if (!reader) return {bytes: new Uint8Array(await response.arrayBuffer()), done: true};
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < max) {
        if (signal?.aborted) {
            await reader.cancel().catch(() => undefined);
            throw signal.reason;
        }
        const {done, value} = await reader.read();
        if (done) return {bytes: concat(chunks), done: true};
        chunks.push(value);
        total += value.length;
    }
    return {bytes: concat(chunks), done: false};
}

function concat(chunks: Uint8Array[]): Uint8Array {
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
}

/** False for classic TIFF, true for BigTIFF, null when not a TIFF. */
function tiffMagic(b: Uint8Array): boolean | null {
    if (b.length < 4) return null;
    if (b[0] === 0x49 && b[1] === 0x49 && b[3] === 0) return b[2] === 42 ? false : b[2] === 43 ? true : null;
    if (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0) return b[3] === 42 ? false : b[3] === 43 ? true : null;
    return null;
}

function firstChar(b: Uint8Array): string {
    let i = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
    while (i < b.length && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d)) i++;
    return i < b.length ? String.fromCharCode(b[i]) : "";
}

const looksLikeJson = (b: Uint8Array) => firstChar(b) === "{" || firstChar(b) === "[";

function requestFailure(e: unknown): string {
    if (e instanceof RedirectWithheldError) return e.message;
    if (e instanceof TypeError) return CORS;
    // Without the query of any URL in it: a signed URL holds its token there.
    return `the request failed: ${String((e as Error)?.message ?? e).replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1")}`;
}

async function statusFailure(url: string, response: Response): Promise<IdentifiedUnknown> {
    await response.body?.cancel().catch(() => undefined);
    const s = response.status;
    const reason = s === 401 || s === 403
        ? `HTTP ${s}: the server refused access; the URL may need credentials (credentials, requestHeaders or requestParameters) or a signed URL`
        : s === 404 ? "HTTP 404: nothing at this URL"
            : s === 416 ? "HTTP 416: the file is empty"
                : `HTTP ${s}${response.statusText ? ` ${response.statusText}` : ""} from the server`;
    return {kind: "unknown", url, reason, status: s};
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function classify(bytes: Uint8Array, where: { url?: string; file?: Blob }, contentType: string | null): IdentifiedSource {
    return classifyChecked(bytes, where, contentType).found;
}

/** {@link classify}, and whether the bytes looked like JSON but did not parse. */
function classifyChecked(bytes: Uint8Array, where: { url?: string; file?: Blob }, contentType: string | null): { found: IdentifiedSource; unparsable: boolean } {
    const found = classifyBytes(bytes, where, contentType);
    return {found, unparsable: found.kind === "unknown" && looksLikeJson(bytes) && found.reason.startsWith("JSON that cannot be parsed")};
}

function classifyBytes(bytes: Uint8Array, where: { url?: string; file?: Blob }, contentType: string | null): IdentifiedSource {
    const unknown = (reason: string, document?: unknown): IdentifiedUnknown => ({kind: "unknown", ...where, reason, ...(document !== undefined ? {document} : {})});
    if (bytes.length === 0 || !firstChar(bytes)) return unknown("the response is empty");
    const text = new TextDecoder().decode(bytes);
    if (!looksLikeJson(bytes)) {
        const head = text.slice(0, 1024).toLowerCase();
        if (/<!doctype html|<html[\s>]/.test(head) || /text\/html/i.test(contentType ?? "")) {
            return unknown("an HTML page, not data: the URL may point at a web page about the data rather than at the file or the API");
        }
        if (head.trimStart().startsWith("<")) return unknown("an XML document: neither a GeoTIFF nor JSON");
        return unknown(`neither a TIFF nor JSON (starts with "${text.slice(0, 16).replace(/[^\x20-\x7e]/g, "·")}")`);
    }
    let doc: unknown;
    try {
        doc = JSON.parse(text);
    } catch (e) {
        return unknown(`JSON that cannot be parsed: ${(e as Error).message}`);
    }
    if (isObject(doc) && doc.type === MANIFEST_TYPE) {
        return {kind: "manifest", ...where, manifest: doc as unknown as StackManifest, problems: validateManifest(doc), document: doc};
    }
    // Any other JSON: not this library's to open. The application, or a catalog library, says what it is.
    return {kind: "json", ...where, document: doc};
}

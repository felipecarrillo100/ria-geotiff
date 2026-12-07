/**
 * The GeoJSON areas a polygon mask rule takes ({@link MaskRule.geometry}): their types, their validation and the
 * reference they are in. Read as LuciadRIA's GeoJsonCodec reads GeoJSON: CRS84 (longitude, latitude) unless a legacy
 * `crs` member names another reference.
 */
import {StyleError} from "../rs/style.js";

/**
 * A GeoJSON position: `[x, y]` (longitude, latitude in CRS84), or `[x, y, z]` (the height is ignored).
 *
 * @category Styles
 * @since 1.3.0
 */
export type GeoJsonPosition = number[];

/**
 * The legacy GeoJSON `crs` member (RFC 7946 dropped it; LuciadRIA's GeoJsonCodec still reads it): a named reference,
 * `"EPSG:32633"`, `"urn:ogc:def:crs:EPSG::32633"` or `"urn:ogc:def:crs:OGC:1.3:CRS84"`.
 *
 * @category Styles
 * @since 1.3.0
 */
export interface GeoJsonCrs {
    /** Always `"name"`. */
    type: "name";
    /** The reference's name. */
    properties: {
        /** The identifier of the reference. */
        name: string;
    };
}

/**
 * A GeoJSON Polygon: an exterior ring, then holes. A ring's last position may repeat its first (as GeoJSON
 * writes it) or not.
 *
 * @category Styles
 * @since 1.3.0
 */
export interface GeoJsonPolygon {
    /** Always `"Polygon"`. */
    type: "Polygon";
    /** The rings: the exterior first, then the holes. */
    coordinates: GeoJsonPosition[][];
    /** The reference of the coordinates, when not CRS84 (legacy member), on the outer object only (inside, it may only repeat it). */
    crs?: GeoJsonCrs;
    /** Ignored. */
    bbox?: number[];
}

/**
 * A GeoJSON MultiPolygon: polygons (islands, enclaves), each an exterior ring and holes.
 *
 * @category Styles
 * @since 1.3.0
 */
export interface GeoJsonMultiPolygon {
    /** Always `"MultiPolygon"`. */
    type: "MultiPolygon";
    /** The polygons, each its rings. */
    coordinates: GeoJsonPosition[][][];
    /** The reference of the coordinates, when not CRS84 (legacy member), on the outer object only (inside, it may only repeat it). */
    crs?: GeoJsonCrs;
    /** Ignored. */
    bbox?: number[];
}

/**
 * A GeoJSON Feature whose geometry is an area (or null: no area).
 *
 * @category Styles
 * @since 1.3.0
 */
export interface GeoJsonAreaFeature {
    /** Always `"Feature"`. */
    type: "Feature";
    /** The area. */
    geometry: GeoJsonPolygon | GeoJsonMultiPolygon | null;
    /** Ignored. */
    properties?: Record<string, unknown> | null;
    /** Ignored. */
    id?: string | number;
    /** The reference of the coordinates, when not CRS84 (legacy member), on the outer object only (inside, it may only repeat it). */
    crs?: GeoJsonCrs;
    /** Ignored. */
    bbox?: number[];
}

/**
 * A GeoJSON FeatureCollection of areas: their union.
 *
 * @category Styles
 * @since 1.3.0
 */
export interface GeoJsonAreaCollection {
    /** Always `"FeatureCollection"`. */
    type: "FeatureCollection";
    /** The features. */
    features: GeoJsonAreaFeature[];
    /** The reference of the coordinates, when not CRS84 (legacy member), on the outer object only (inside, it may only repeat it). */
    crs?: GeoJsonCrs;
    /** Ignored. */
    bbox?: number[];
}

/**
 * The GeoJSON a polygon mask rule takes: a Polygon, a MultiPolygon, or a Feature or FeatureCollection of those.
 *
 * @category Styles
 * @since 1.3.0
 */
export type GeoJsonArea = GeoJsonPolygon | GeoJsonMultiPolygon | GeoJsonAreaFeature | GeoJsonAreaCollection;

/** The rings of an area, per polygon: interleaved x, y, without the closing position. @internal */
export interface AreaRings {
    polygons: Float64Array[][];
    /** The path of each polygon's `coordinates`, for messages. */
    paths: string[];
    vertices: number;
    /** A hash of the coordinates and the reference, to find an equal copy prepared before. */
    hash: string;
    referenceId: string;
    /** Where the reference is named, after the area's own path: `".crs"`, or `""` for CRS84 by default. */
    referencePath: string;
}

/** The reference identifier a GeoJSON area names in a `crs` member, else `"CRS:84"`. @internal */
export function referenceIdOfArea(area: unknown): string {
    const name = (area as { crs?: { properties?: { name?: unknown } } } | null)?.crs?.properties?.name;
    if (typeof name !== "string") return "CRS:84";
    const epsg = /^urn:ogc:def:crs:EPSG:[^:]*:(\d+)$/i.exec(name);
    if (epsg) return `EPSG:${epsg[1]}`;
    if (/^urn:ogc:def:crs:OGC:[^:]*:CRS84$/i.test(name) || /^CRS:?84$/i.test(name)) return "CRS:84";
    return name;
}

const geographic = (id: string) => id === "CRS:84" || id === "EPSG:4326";

/**
 * Whether an edge from longitude `a` to `b` jumps more than 180°: it crosses the antimeridian unsplit. An edge with
 * both ends on ±180° runs along the antimeridian (a world or polar polygon) and does not.
 */
const jumps = (a: number, b: number) => Math.abs(b - a) > 180 && !(Math.abs(a) === 180 && Math.abs(b) === 180);

function fail(code: "geojson.invalid" | "geojson.antimeridian" | "geojson.crs-conflict", message: string, path: string): never {
    throw new StyleError(message, path, undefined, {code});
}

/** FNV-1a over 32-bit words, two hashes (64 bits of state). */
class Hasher {
    private a = 0x811c9dc5 | 0;
    private b = 0x01000193 | 0;
    private readonly f = new Float64Array(1);
    private readonly u = new Uint32Array(this.f.buffer);
    number(v: number): void {
        this.f[0] = v;
        this.a = Math.imul(this.a ^ this.u[0], 0x01000193);
        this.b = Math.imul(this.b ^ this.u[1], 0x01000193) ^ (this.a >>> 7);
    }
    text(s: string): void { for (let i = 0; i < s.length; i++) this.number(s.charCodeAt(i)); }
    get value(): string { return `${(this.a >>> 0).toString(16)}${(this.b >>> 0).toString(16)}`; }
}

/** Yields to the event loop (`scheduler.yield` when there is one, else a macrotask). @internal */
export function yieldToEventLoop(): Promise<void> {
    const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
    if (s?.yield) return s.yield();
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Vertices handled between two yields to the event loop. @internal */
export const SLICE_VERTICES = 16_000;

/**
 * The rings of a GeoJSON area, validated: `path` is where it is in the style (`mask[0].geometry`). Throws a
 * {@link StyleError} with code `geojson.invalid` (or `geojson.antimeridian`, `geojson.crs-conflict`) at the offending
 * path. `check` is called between slices (it may throw to stop).
 *
 * @internal
 */
export async function ringsOfArea(area: unknown, path: string, check?: () => void): Promise<AreaRings> {
    if (!area || typeof area !== "object") fail("geojson.invalid", "a GeoJSON Polygon, MultiPolygon, Feature or FeatureCollection is required", path);
    const referenceId = referenceIdOfArea(area);
    const lonLat = geographic(referenceId);
    const polygons: Float64Array[][] = [], paths: string[] = [];
    const hash = new Hasher();
    hash.text(referenceId);
    let vertices = 0, sinceYield = 0;

    const ring = async (r: unknown, at: string): Promise<Float64Array> => {
        if (!Array.isArray(r)) fail("geojson.invalid", "a ring is an array of positions", at);
        let n = r.length;
        const same = (p: unknown, q: unknown) => Array.isArray(p) && Array.isArray(q) && p[0] === q[0] && p[1] === q[1];
        if (n > 1 && same(r[0], r[n - 1])) n--;   // the closing position
        const out = new Float64Array(2 * n);
        let distinct = 0;
        const firsts = new Float64Array(6);
        for (let i = 0; i < n; i++) {
            const p = r[i];
            if (!Array.isArray(p) || p.length < 2 || typeof p[0] !== "number" || typeof p[1] !== "number" || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
                fail("geojson.invalid", "a position is an array of at least two finite numbers", `${at}[${i}]`);
            }
            const x = p[0], y = p[1];
            if (lonLat) {
                if (x < -180 || x > 180) fail("geojson.antimeridian", `longitude ${x} is beyond ±180°: split the ring at the antimeridian (RFC 7946)`, `${at}[${i}]`);
                if (y < -90 || y > 90) fail("geojson.invalid", `latitude ${y} is beyond ±90°: GeoJSON gives the longitude first`, `${at}[${i}]`);
                if (i > 0 && jumps(out[2 * i - 2], x)) fail("geojson.antimeridian", "an edge jumps more than 180° of longitude: split the ring at the antimeridian (RFC 7946)", `${at}[${i}]`);
            }
            // Distinct positions: up to three are enough to know
            if (distinct < 3) {
                let seen = false;
                for (let k = 0; k < distinct; k++) if (firsts[2 * k] === x && firsts[2 * k + 1] === y) seen = true;
                if (!seen) { firsts[2 * distinct] = x; firsts[2 * distinct + 1] = y; distinct++; }
            }
            out[2 * i] = x; out[2 * i + 1] = y;
            hash.number(x); hash.number(y);
            if (++sinceYield >= SLICE_VERTICES) { sinceYield = 0; await yieldToEventLoop(); check?.(); }
        }
        if (lonLat && n > 1 && jumps(out[2 * n - 2], out[0])) {
            fail("geojson.antimeridian", "the closing edge jumps more than 180° of longitude: split the ring at the antimeridian (RFC 7946)", at);
        }
        if (distinct < 3) fail("geojson.invalid", "a ring needs at least 3 distinct positions", at);
        vertices += n;
        hash.number(-1);   // ring separator
        return out;
    };
    const polygon = async (coords: unknown, at: string) => {
        if (!Array.isArray(coords) || coords.length === 0) fail("geojson.invalid", "a polygon is a non-empty array of rings", at);
        const rings: Float64Array[] = [];
        for (let k = 0; k < coords.length; k++) rings.push(await ring(coords[k], `${at}[${k}]`));
        polygons.push(rings); paths.push(at);
        hash.number(-2);   // polygon separator
    };
    // One reference per rule, named on the outer object: an inner crs may only repeat it.
    const inner = (o: unknown, at: string) => {
        if (o === area || (o as { crs?: unknown }).crs === undefined) return;
        if (referenceIdOfArea(o) !== referenceId) {
            fail("geojson.crs-conflict", `a crs inside the area names another reference than ${(area as { crs?: unknown }).crs === undefined ? "the area (CRS84)" : `the area's (${referenceId})`}: name one, on the outer object`, `${at}.crs`);
        }
    };
    const geometry = async (g: unknown, at: string) => {
        inner(g, at);
        const type = (g as { type?: unknown } | null)?.type;
        const coords = (g as { coordinates?: unknown }).coordinates;
        if (type === "Polygon") await polygon(coords, `${at}.coordinates`);
        else if (type === "MultiPolygon") {
            if (!Array.isArray(coords)) fail("geojson.invalid", "a MultiPolygon's coordinates are an array of polygons", `${at}.coordinates`);
            for (let p = 0; p < coords.length; p++) await polygon(coords[p], `${at}.coordinates[${p}]`);
        } else fail("geojson.invalid", `a Polygon or MultiPolygon is required, not ${JSON.stringify(type)}`, `${at}.type`);
    };
    const feature = async (f: unknown, at: string) => {
        if (!f || typeof f !== "object" || (f as { type?: unknown }).type !== "Feature") fail("geojson.invalid", "a Feature is required", at);
        inner(f, at);
        const g = (f as { geometry?: unknown }).geometry;
        if (g === null) return;   // a feature without geometry covers nothing
        if (!g || typeof g !== "object") fail("geojson.invalid", "a Feature's geometry is a Polygon, a MultiPolygon or null", `${at}.geometry`);
        await geometry(g, `${at}.geometry`);
    };

    const type = (area as { type?: unknown }).type;
    if (type === "FeatureCollection") {
        const features = (area as { features?: unknown }).features;
        if (!Array.isArray(features)) fail("geojson.invalid", "a FeatureCollection's features are an array", `${path}.features`);
        for (let i = 0; i < features.length; i++) await feature(features[i], `${path}.features[${i}]`);
    } else if (type === "Feature") await feature(area, path);
    else await geometry(area, path);
    return {polygons, paths, vertices, hash: `${hash.value}:${vertices}`, referenceId,
        referencePath: (area as { crs?: unknown }).crs === undefined ? "" : ".crs"};
}

/** Whether two validated areas hold the same coordinates, in the same reference. @internal */
export function sameRings(a: AreaRings, b: AreaRings): boolean {
    if (a.referenceId !== b.referenceId || a.vertices !== b.vertices || a.polygons.length !== b.polygons.length) return false;
    for (let p = 0; p < a.polygons.length; p++) {
        const ra = a.polygons[p], rb = b.polygons[p];
        if (ra.length !== rb.length) return false;
        for (let r = 0; r < ra.length; r++) {
            const x = ra[r], y = rb[r];
            if (x.length !== y.length) return false;
            for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
        }
    }
    return true;
}

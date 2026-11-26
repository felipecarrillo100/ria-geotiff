/**
 * What the studio's Add a layer and STAC tabs share: the hooks into the studio, the scenes of what they open, the
 * logged GeoTiffTileSetModel.create, and how sources and errors are described.
 */
import type SlSelect from "@shoelace-style/shoelace/dist/components/select/select.js";
import type {WebGLMap} from "@luciad/ria/view/WebGLMap.js";
import {autoStyle, GeoTiffTileSetModel, RiaGeoTiffError, type IdentifiedSource} from "ria-geotiff";
import type {Bbox, StacItemJson} from "ria-geotiff/stac";
import {referenceFromStacWkt, referenceWkt} from "../references.js";
import {code, logRequest, trace} from "./trace.js";
import type {Scene} from "./scenes.js";

export const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

/** CORS relay of the dev server for INPE's data files (its API answers browsers, its files do not). */
export const relay = (url: string) => url.replace(/^https:\/\/data\.inpe\.br\//, "/inpe/");

export interface AddLayerHooks {
    /** Adds a scene's layer to the map and makes it current (rejects when it cannot be opened). */
    load(scene: Scene): Promise<void>;
    /** Adds a scene to the Gallery's list. */
    register(scene: Scene): void;
    /** The current view in longitude/latitude, when it shows ground. */
    viewBbox(): Bbox | null;
    /** Moves the map to a longitude/latitude box (animated). */
    flyTo(bbox: Bbox): void;
    /** The model of the current layer. */
    model(): GeoTiffTileSetModel | null;
    /** Title of the current layer. */
    title(): string;
    map: WebGLMap;
}

let counter = 0;

/** A scene for something opened here, listed in the Gallery as "Opened: …". */
export function opened(title: string, subtitle: string, story: string, create: (scene: Scene) => Promise<GeoTiffTileSetModel>, extra: Partial<Scene> = {}): Scene {
    const scene: Scene = {
        id: `opened-${++counter}`, group: "Opened", title, subtitle, story, credit: "Opened by you.", view: {},
        start: {render: {type: "rgb", red: "b1", green: "b2", blue: "b3"}},
        async create() {
            const model = await create(scene);
            // The style the source chose; a terrain has none, so its imagery twin starts from autoStyle.
            scene.start = model.getStyle() ?? autoStyle(model.getBandNames());
            return model;
        },
        ...extra,
    };
    const option = Object.assign(document.createElement("sl-option"), {value: scene.id, textContent: `Opened: ${title}`});
    $<SlSelect>("scene").append(option);
    return scene;
}

/** An error as text: every error of the library has the same shape (message, problems, details). */
export function describeError(e: unknown): string {
    if (!(e instanceof RiaGeoTiffError)) return e instanceof Error ? e.message : String(e);
    const problems = e.problems.map((p) => `${p.severity === "error" ? "✗" : "⚠"} ${p.path || "(whole value)"}: ${p.message}`);
    const details = Object.entries(e.details()).filter(([k]) => k !== "body").map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
    return [e.message, ...problems, ...details].join("\n");
}

export const nameOf = (source: string | File) => (typeof source === "string" ? source.split("?")[0].split("/").filter(Boolean).pop() ?? source : source.name);
export const dateOf = (i: StacItemJson) => String(i.properties.datetime ?? i.properties.start_datetime ?? "").slice(0, 10);
export const cloudOf = (i: StacItemJson) => (typeof i.properties["eo:cloud_cover"] === "number" ? i.properties["eo:cloud_cover"] as number : undefined);

/** The one-line description of an identification. */
export function identityLine(found: IdentifiedSource, cog?: string): { text: string; ok: boolean } {
    switch (found.kind) {
        case "geotiff": return {text: `✓ GeoTIFF${found.bigTiff ? " (BigTIFF)" : ""}${cog ? ` · ${cog}` : ""}`, ok: true};
        case "manifest": return found.problems.length
            ? {text: `✗ ria-geotiff manifest with problems: ${found.problems.map((p) => `${p.path || "manifest"}: ${p.message}`).join("; ")}`, ok: false}
            : {text: `✓ ria-geotiff manifest${found.manifest.title ? ` · ${found.manifest.title}` : ""}`, ok: true};
        case "stac-api": return {text: `✓ STAC API · ${found.title ?? found.url}`, ok: true};
        case "stac-catalog": return {text: `✓ STAC catalog without item search · ${found.title ?? found.url ?? ""}`, ok: true};
        case "stac-collection": return {text: `✓ STAC collection · ${found.collection.title ?? found.collection.id}${found.apiUrl ? ` · served by ${found.apiUrl}` : " · static"}`, ok: true};
        case "stac-item": return {text: `✓ STAC item · ${found.item.id} · ${dateOf(found.item)}`, ok: true};
        case "stac-item-collection": return {text: `✓ STAC item collection · ${found.items.length} items${found.next ? " (first page)" : ""}`, ok: true};
        case "unknown": return {text: `✗ ${found.reason}`, ok: false};
    }
}

/** GeoTiffTileSetModel.create, logged (step 3). */
export function create(given: Parameters<typeof GeoTiffTileSetModel.create>[0]): Promise<GeoTiffTileSetModel> {
    // resolveReference: definitions of references LuciadRIA does not ship (UTM zones of satellite data, LV95).
    // reference: STAC items that give their projection only as WKT (proj:wkt2, no EPSG code), parsed by LuciadRIA.
    // Only items given as JSON (not as URLs to fetch) can be read here.
    const items = given.stac && "items" in given.stac ? given.stac.items : undefined;
    const json = items?.every((i): i is StacItemJson => typeof i === "object") ? items : undefined;
    const found = json && !given.reference ? referenceFromStacWkt(json) : undefined;
    const fromWkt = found && "reference" in found ? found : undefined;
    // WKT the items give but that cannot be used: said in the error, which otherwise only says "no EPSG code".
    const problem = found && "problem" in found ? found.problem : undefined;
    if (problem) console.warn(`[studio] ${problem}`);
    const options = {...given, ...(fromWkt ? {reference: fromWkt.reference} : {}), resolveReference: referenceWkt, onRequest: logRequest};
    const shown = code({...options, reference: undefined}).replace(/}$/, fromWkt
        ? `, reference: getReference(${JSON.stringify(fromWkt.identifier)}) /* parsed from proj:wkt2 and registered */}` : given.reference ? ", reference: /* CoordinateReference */}" : "}");
    return trace("3 Create", `const model = await GeoTiffTileSetModel.create(${shown})`, async () => {
        try {
            return await GeoTiffTileSetModel.create(options);
        } catch (e) {
            if (!problem) throw e;
            throw new Error(`${problem}\n\n${describeError(e)}`, {cause: e});
        }
    }, (m) => ({bands: m.getBandNames(), source: m.getSource().kind, periods: m.getSource().periods, reference: m.reference.identifier,
        dataType: m.dataType, style: m.getStyle()}));
}

/** Adds a scene to the Gallery's list and to the map, as the current layer. */
export async function openScene(hooks: AddLayerHooks, scene: Scene): Promise<void> {
    hooks.register(scene);
    await hooks.load(scene);
}

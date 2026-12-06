// What both demos keep: the models that are on the map, which of them is being styled, and the requests made.
// A plain class with subscribe/getSnapshot, read in React with useSyncExternalStore: the library needs no framework,
// and neither does this.
import type {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {useSyncExternalStore} from "react";
import {GeoTiffTileSetModel, RiaGeoTiffError, type GeoTiffRuntime, type GeoTiffSpec, type RiaGeoTiffRequest} from "ria-geotiff";
import type {MapView} from "./MapView.js";
import {referenceWkt} from "./references.js";

/** A model on the map. */
export interface Entry {
    id: string;
    label: string;
    model: GeoTiffTileSetModel;
    layer: RasterTileSetLayer;
    /** Where it comes from, for people. */
    note?: string;
    attribution?: string;
    /** A twin made by this demo for a comparison (swipe): removed with its comparison. */
    twinOf?: string;
}

/** A problem shown to the user: the message, and what the library says about it. */
export interface Problem { message: string; details: string[] }

/** An error as a message and its details: the one shape of every library error (code, problems, fields). */
export function problemOf(e: unknown): Problem {
    if (e instanceof RiaGeoTiffError) {
        return {message: e.message, details: [`code: ${e.code}`, ...e.problems.map((p) => `${p.path || "(manifest)"}: ${p.message} [${p.code}]`),
            ...Object.entries(e.details()).map(([k, v]) => `${k}: ${String(v)}`)]};
    }
    // Errors of other libraries that have the same shape (a code, and problems with a path): stac-finder's.
    const other = e as { code?: unknown; problems?: { path?: string; message: string; code?: string }[] };
    if (e instanceof Error && typeof other.code === "string") {
        return {message: e.message, details: [`code: ${other.code}`, ...(other.problems ?? []).map((p) => `${p.path ? `${p.path}: ` : ""}${p.message}${p.code ? ` [${p.code}]` : ""}`)]};
    }
    return {message: e instanceof Error ? e.message : String(e), details: []};
}

export class Workspace {
    entries: Entry[] = [];
    currentId: string | null = null;
    busy: string | null = null;
    problem: Problem | null = null;
    requests: RiaGeoTiffRequest[] = [];
    requestCount = 0;
    bytesAsked = 0;
    private version = 0;
    private readonly listeners = new Set<() => void>();
    private next = 1;
    /** Also told of every request (an application's own log). */
    onLog: ((r: RiaGeoTiffRequest) => void) | null = null;

    constructor(readonly view: MapView) {}

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };
    getSnapshot = (): number => this.version;
    /** Tells React that something changed (a model was restyled, moved to another period, opened a file). */
    changed = (): void => {
        this.version++;
        for (const l of this.listeners) l();
    };

    get current(): Entry | null {
        return this.entries.find((e) => e.id === this.currentId) ?? null;
    }

    /** Every request of every model, for the request log: URLs are reported unsigned and without secrets. */
    readonly onRequest = (r: RiaGeoTiffRequest): void => {
        this.requestCount++;
        this.onLog?.(r);
        const m = /bytes=(\d+)-(\d+)/.exec(r.range ?? "");
        if (m) this.bytesAsked += Number(m[2]) - Number(m[1]) + 1;
        this.requests.push(r);
        if (this.requests.length > 200) this.requests.splice(0, this.requests.length - 200);
        this.changed();
    };

    /**
     * Creates a model and puts it on the map. `options` is what an application passes to
     * `GeoTiffTileSetModel.create`; the demo adds the request log and the definitions of the references its sample
     * data uses. Problems are kept for display, never thrown.
     */
    async open(label: string, spec: GeoTiffSpec, about: { note?: string; attribution?: string; view?: [number, number, number, number] } = {},
        runtime: GeoTiffRuntime = {}): Promise<Entry | null> {
        this.busy = `Opening ${label}…`;
        this.problem = null;
        this.changed();
        try {
            // A mosaic of many files opens them one by one: say how far it is.
            const onProgress = ({opened, total}: { opened: number; total: number }) => {
                if (total < 20 || (opened % 10 !== 0 && opened !== total)) return;
                this.busy = `Opening ${label}… ${opened.toLocaleString()} of ${total.toLocaleString()} files`;
                this.changed();
            };
            // The spec says what the data is; the runtime, how this demo runs it.
            const model = await GeoTiffTileSetModel.create(spec, {resolveReference: referenceWkt, onRequest: this.onRequest, onProgress, ...runtime});
            const entry = this.add(model, label, about);
            void this.view.fit(about.view ?? model);
            return entry;
        } catch (e) {
            this.problem = problemOf(e);
            return null;
        } finally {
            this.busy = null;
            this.changed();
        }
    }

    /** Puts an existing model (a twin, a model another part of the demo created) on the map. */
    add(model: GeoTiffTileSetModel, label: string, about: Partial<Pick<Entry, "note" | "attribution" | "twinOf">> = {}): Entry {
        const entry: Entry = {id: `m${this.next++}`, label, model, layer: this.view.addModel(model, label), ...about};
        // A terrain model replaces the world's terrain: LuciadRIA shows one elevation layer.
        if (model.isTerrain) this.view.worldTerrainVisible = false;
        else model.addStyleChangeListener(this.changed);
        this.entries = [...this.entries, entry];
        if (!entry.twinOf) this.currentId = entry.id;
        this.changed();
        return entry;
    }

    remove(id: string): void {
        const gone = this.entries.filter((e) => e.id === id || e.twinOf === id);
        for (const e of gone) {
            this.view.removeLayer(e.layer);
            e.model.dispose();   // frees its caches; data shared with twins goes with the last twin
        }
        this.entries = this.entries.filter((e) => !gone.includes(e));
        if (!this.current) this.currentId = this.entries.filter((e) => !e.twinOf).at(-1)?.id ?? null;
        this.changed();
    }

    select(id: string): void {
        this.currentId = id;
        this.changed();
    }

    /** Runs something that takes a while on a model, showing that it is busy and any problem it ends with. */
    async run<T>(what: string, job: () => Promise<T>): Promise<T | undefined> {
        this.busy = what;
        this.problem = null;
        this.changed();
        try {
            return await job();
        } catch (e) {
            this.problem = problemOf(e);
            return undefined;
        } finally {
            this.busy = null;
            this.changed();
        }
    }
}

/** The workspace, re-read whenever it says it changed. */
export function useWorkspace(workspace: Workspace): Workspace {
    useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
    return workspace;
}

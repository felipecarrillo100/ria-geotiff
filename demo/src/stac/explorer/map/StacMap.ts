/**
 * What the explorer draws on the demo's map (shared/MapView.ts): collection extents, item footprints and the search
 * area. STAC only: nothing here reads data files; footprints and extents come from the STAC documents. The layers
 * of the models opened from the items go under them.
 */
import type {WebGLMap} from "@luciad/ria/view/WebGLMap.js";
import {DrapeTarget} from "@luciad/ria/view/style/DrapeTarget.js";
import {getReference} from "@luciad/ria/reference/ReferenceProvider.js";
import {createBounds, createPoint, createPolygon} from "@luciad/ria/shape/ShapeFactory.js";
import {Feature} from "@luciad/ria/model/feature/Feature.js";
import {FeatureModel} from "@luciad/ria/model/feature/FeatureModel.js";
import {MemoryStore} from "@luciad/ria/model/store/MemoryStore.js";
import {GeoJsonCodec} from "@luciad/ria/model/codec/GeoJsonCodec.js";
import {FeatureLayer} from "@luciad/ria/view/feature/FeatureLayer.js";
import {FeaturePainter} from "@luciad/ria/view/feature/FeaturePainter.js";
import type {Handle} from "@luciad/ria/util/Evented.js";
import {BasicCreateController} from "@luciad/ria/view/controller/BasicCreateController.js";
import {ShapeType} from "@luciad/ria/shape/ShapeType.js";
import {SelectionType} from "@luciad/ria/view/SelectionType.js";
import type {RIAMap} from "@luciad/ria/view/RIAMap.js";
import {itemFootprints, itemKey, type Bbox, type StacItemJson} from "stac-finder";
import type {MapView} from "../../../shared/MapView.js";

const crs84 = getReference("CRS:84");

export interface Palette { accent: string; hover: string; extent: string; area: string }

/**
 * A collection extent to draw: its overall box and the areas within it that it declares (`subBboxes`, drawn thinner);
 * `faint` for collections listed as unsure (they might not have what was asked).
 */
export interface Extent { id: string; title: string; bbox: Bbox; subBboxes?: Bbox[]; faint?: boolean }

/** A vector layer of keyed features with hover and selection, drawn by a style function. */
class KeyedLayer {
    readonly layer: FeatureLayer;
    private readonly store = new MemoryStore({reference: crs84});
    private readonly features = new Map<string, Feature>();
    private readonly painter = new FeaturePainter();
    hot: string | null = null;
    focus: string | null = null;

    constructor(map: WebGLMap, label: string, style: (key: string, state: { hot: boolean; chosen: boolean; focus: boolean }) => { stroke: string; fill: string; width: number },
        selectable = true) {
        this.painter.paintBody = (canvas, feature, shape, _l, _m, state) => {
            const key = String(feature.id);
            // Selected (chosen) is LuciadRIA's own selection state; hover from the map or from the list.
            const s = style(key, {hot: this.hot === key || state.hovered, chosen: state.selected, focus: this.focus === key});
            // Draped: the map is a globe, and a model opened as terrain lifts the ground.
            canvas.drawShape(shape, {stroke: {color: s.stroke, width: s.width}, fill: {color: s.fill}, drapeTarget: DrapeTarget.TERRAIN});
        };
        this.layer = new FeatureLayer(new FeatureModel(this.store, {reference: crs84}), {label, painter: this.painter, selectable, hoverable: true});
        map.layerTree.addChild(this.layer, "top");
    }

    set(entries: { key: string; shape: Feature["shape"]; properties?: Record<string, unknown> }[]) {
        this.store.clear();
        this.features.clear();
        for (const e of entries) {
            if (!e.shape) continue;
            const f = new Feature(e.shape, e.properties ?? {}, e.key);
            this.features.set(e.key, f);
            this.store.add(f);
        }
    }

    feature(key: string) { return this.features.get(key); }
    keys() { return [...this.features.keys()]; }
    invalidate() { this.painter.invalidateAll(); }
}

/** The collection id of an extent's key ("{id}" or "{id}#{n}" for a sub-area). */
function collectionOfKey(key: string): string {
    const at = key.lastIndexOf("#");
    return at > 0 && /^\d+$/.test(key.slice(at + 1)) ? key.slice(0, at) : key;
}

/** The explorer's map. */
export class StacMap {
    readonly map: WebGLMap;
    private readonly extents: KeyedLayer;
    /** Extents drawn faint (unsure collections). */
    private faint = new Set<string>();
    private readonly footprints: KeyedLayer;
    private readonly area: KeyedLayer;
    private readonly handles: Handle[] = [];
    private readonly codec = new GeoJsonCodec();
    /**
     * Called whenever LuciadRIA's selection of footprints changes, whoever changed it (a click, Shift-click, a click
     * where there is no data, or `select` below): the keys selected now. The map's selection is the only one: lists
     * show it and change it through `select`, and keep none of their own.
     */
    onSelectionChange: (keys: string[]) => void = () => undefined;
    /** Called when a collection extent is selected on the map. */
    onCollectionClick: (id: string) => void = () => undefined;
    /** Called when the pointer enters or leaves a footprint. */
    onHover: (key: string | null) => void = () => undefined;
    /** Called when the view stops moving. */
    onViewChange: () => void = () => undefined;

    constructor(private readonly view: MapView, palette: Palette) {
        this.map = view.map;
        this.area = new KeyedLayer(this.map, "Search area", () => ({stroke: palette.area, fill: "rgba(0,0,0,0)", width: 2}));
        // Keys are the collection id, or "{id}#{n}" for its n-th declared sub-area (thinner).
        this.extents = new KeyedLayer(this.map, "Collection extents", (k, s) => {
            const id = collectionOfKey(k), sub = k !== id;
            const hot = s.hot || this.extents.hot === id;
            return {
                stroke: hot ? palette.hover : this.faint.has(id) ? "rgba(148,163,184,0.45)" : palette.extent,
                width: hot ? (sub ? 1.5 : 2.5) : sub ? 0.75 : 1,
                fill: hot ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0)",
            };
        });
        // Items: chosen in the accent colour, the focused one (its details shown) thicker, hover in amber.
        this.footprints = new KeyedLayer(this.map, "Item footprints", (_k, s) => ({
            stroke: s.hot ? palette.hover : s.chosen || s.focus ? palette.accent : "rgba(255,255,255,0.6)",
            width: s.hot ? 3 : s.chosen ? 3 : s.focus ? 2.5 : 1,
            fill: s.hot ? "rgba(253,230,138,0.22)" : s.chosen ? "rgba(56,189,248,0.16)" : s.focus ? "rgba(56,189,248,0.08)" : "rgba(0,0,0,0)",
        }));
        // Models are added under these three layers, so footprints stay on top of the data.
        view.overlayFloor = this.area.layer;
        // LuciadRIA's default selection: click selects, Shift-click adds or removes, a click on empty ground clears.
        this.handles.push(this.map.on("SelectionChanged", () => {
            const coll = this.map.selectedObjects.find((p) => p.layer === this.extents.layer)?.selected[0];
            if (coll) this.onCollectionClick(collectionOfKey(String(coll.id)));
            this.onSelectionChange(this.selectedKeys());
        }));
        // The view settles: tell the explorer once, after a short pause (panning fires many changes).
        let timer = 0;
        this.handles.push(this.map.on("MapChange", () => {
            clearTimeout(timer);
            timer = window.setTimeout(() => this.onViewChange(), 350);
        }));
    }

    /** The part of the world the view shows, in longitude/latitude; null when it shows no ground. */
    viewBbox(): Bbox | null {
        const b = this.view.viewBoundsLonLat();
        return b ? [Math.max(-180, b[0]), Math.max(-90, b[1]), Math.min(180, b[2]), Math.min(90, b[3])] : null;
    }

    /** Shows or hides everything the explorer draws (hidden while a layer is being styled). */
    setVisible(visible: boolean) {
        for (const l of [this.area, this.extents, this.footprints]) l.layer.visible = visible;
    }

    /** Moves the view to a longitude/latitude box, with a margin. */
    fit(bbox: Bbox) {
        const [w, s, e, n] = bbox;
        const dx = Math.max(e - w, 0.02) * 0.15, dy = Math.max(n - s, 0.02) * 0.15;
        const box = [Math.max(-180, w - dx), Math.max(-85, s - dy), Math.min(180, e + dx), Math.min(85, n + dy)];
        void this.map.mapNavigator.fit({bounds: createBounds(crs84, [box[0], box[2] - box[0], box[1], box[3] - box[1]]), animate: {duration: 900}})
            .then(() => this.onViewChange(), () => undefined);
    }

    private boxShape(b: Bbox) {
        const [w, s, e, n] = b;
        return createPolygon(crs84, [createPoint(crs84, [w, s]), createPoint(crs84, [e, s]), createPoint(crs84, [e, n]), createPoint(crs84, [w, n])]);
    }

    /** Draws collection extents (the overall bbox of each). */
    setExtents(extents: Extent[]) {
        this.faint = new Set(extents.filter((e) => e.faint).map((e) => e.id));
        // Global boxes are not drawn (the list marks those collections Global); declared sub-areas are, even of a
        // global collection, since they say where its data is.
        const regional = (b: Bbox) => b[2] - b[0] < 359;
        this.extents.set(extents.flatMap((e) => [
            ...(regional(e.bbox) ? [{key: e.id, shape: this.boxShape(e.bbox), properties: {title: e.title}}] : []),
            ...(e.subBboxes ?? []).filter(regional).map((b, i) => ({key: `${e.id}#${i + 1}`, shape: this.boxShape(b), properties: {title: e.title}})),
        ]));
    }

    /** Draws item footprints, keyed by itemKey. Footprints that stay keep their selection. */
    setItems(items: StacItemJson[]) {
        const before = this.selectedKeys();
        const fc = itemFootprints(items);
        this.footprints.set(fc.features.map((f) => ({key: f.id, shape: this.codec.decodeGeometryObject(f.geometry as never, crs84) as Feature["shape"]})));
        // The features are new objects: what was selected and is still drawn is selected again, the rest is gone.
        if (before.length) {
            this.map.clearSelection();
            this.select(before, "add");
            this.onSelectionChange(this.selectedKeys());
        }
    }

    /** The keys of the footprints selected on the map. */
    selectedKeys(): string[] {
        return this.map.selectedObjects.filter((p) => p.layer === this.footprints.layer).flatMap((p) => p.selected.map((f) => String(f.id)));
    }

    /**
     * Changes the map's selection of footprints (the ones drawn), as a click on the map would: `replace` makes it
     * exactly these, `add`, `remove` and `toggle` change these only. The change comes back through onSelectionChange.
     */
    select(keys: Iterable<string>, mode: "replace" | "add" | "remove" | "toggle") {
        const objects = [...keys].map((k) => this.footprints.feature(k)).filter((f): f is Feature => !!f);
        if (mode === "replace") {
            const current = this.selectedKeys().map((k) => this.footprints.feature(k)).filter((f): f is Feature => !!f);
            if (current.length) this.map.selectObjects([{layer: this.footprints.layer, objects: current}], {editSelection: SelectionType.REMOVE});
            if (objects.length) this.map.selectObjects([{layer: this.footprints.layer, objects}], {editSelection: SelectionType.ADD});
            return;
        }
        if (!objects.length) return;
        const editSelection = mode === "add" ? SelectionType.ADD : mode === "remove" ? SelectionType.REMOVE : SelectionType.TOGGLE;
        this.map.selectObjects([{layer: this.footprints.layer, objects}], {editSelection});
    }

    /** Highlights one footprint (from the list) without selecting it. */
    hoverItem(key: string | null) {
        this.footprints.hot = key;
        this.footprints.invalidate();
    }

    hoverCollection(id: string | null) {
        this.extents.hot = id;
        this.extents.invalidate();
    }

    /** Marks the focused item (whose details are shown). */
    focusItem(key: string | null) {
        this.footprints.focus = key;
        this.footprints.invalidate();
    }

    /** Whether a footprint is drawn (its item is on the display page shown). */
    hasItem(item: StacItemJson) { return !!this.footprints.feature(itemKey(item)); }

    /** Draws the search area (or none). */
    setArea(bbox: Bbox | null) {
        this.area.set(bbox ? [{key: "area", shape: this.boxShape(bbox)}] : []);
    }

    /** Lets the user drag a box on the map; `done` gets it in longitude/latitude (null: cancelled). */
    drawBox(done: (bbox: Bbox | null) => void) {
        const layer = this.area.layer;
        const map = this.map;
        class BoxController extends BasicCreateController {
            override onChooseLayer() { return layer; }
            override onObjectCreated(_map: RIAMap, _layer: FeatureLayer, feature: Feature) {
                const b = feature.shape!.bounds!;
                done([b.x, b.y, b.x + b.width, b.y + b.height]);
                queueMicrotask(() => { map.controller = null; });
            }
        }
        map.controller = new BoxController(ShapeType.BOUNDS);
    }

    cancelDraw() { this.map.controller = null; }

    destroy() {
        this.handles.forEach((h) => h.remove());
        this.view.overlayFloor = null;
        for (const l of [this.area, this.extents, this.footprints]) this.map.layerTree.removeChild(l.layer);
    }
}

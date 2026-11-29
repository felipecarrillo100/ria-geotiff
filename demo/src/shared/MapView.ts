// The LuciadRIA map of the demos: a base map, the world's terrain, and what an application does with a
// GeoTiffTileSetModel on a map: add its layer, fly to it, ask what is under a point, compare two layers with a swipe.
import {FusionTileSetModel} from "@luciad/ria/model/tileset/FusionTileSetModel.js";
import {UrlTileSetModel} from "@luciad/ria/model/tileset/UrlTileSetModel.js";
import {getReference} from "@luciad/ria/reference/ReferenceProvider.js";
import {createBounds, createPoint} from "@luciad/ria/shape/ShapeFactory.js";
import {LocationMode} from "@luciad/ria/transformation/LocationMode.js";
import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
import {CompositeController} from "@luciad/ria/view/controller/CompositeController.js";
import {NavigateController} from "@luciad/ria/view/controller/NavigateController.js";
import {SwipeController, SwipeLineOrientation} from "@luciad/ria/view/controller/SwipeController.js";
import type {Layer} from "@luciad/ria/view/Layer.js";
import {LayerType} from "@luciad/ria/view/LayerType.js";
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {WebGLMap} from "@luciad/ria/view/WebGLMap.js";
import type {GeoTiffTileSetModel} from "ria-geotiff";

const ESRI_IMAGERY = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{-y}/{x}";
const WORLD_ELEVATION = ["https://sampleservices.luciad.com/lts", "world_elevation_6714a770-860b-4878-90c9-ab386a4bae0f"] as const;

export class MapView {
    readonly map: WebGLMap;
    private readonly base: RasterTileSetLayer;
    private worldTerrain: RasterTileSetLayer | null = null;
    private readonly toLonLat;
    /** A layer that models stay under (an application's own overlays, such as footprints); null: models go on top. */
    overlayFloor: Layer | null = null;

    constructor(node: HTMLElement) {
        this.map = new WebGLMap(node, {reference: getReference("EPSG:4978")});
        this.toLonLat = createTransformation(this.map.reference, getReference("CRS:84"));
        const webMercator = getReference("EPSG:3857");
        const r = 20037508.342789244;
        this.base = new RasterTileSetLayer(new UrlTileSetModel({
            baseURL: ESRI_IMAGERY,
            structure: {reference: webMercator, bounds: createBounds(webMercator, [-r, 2 * r, -r, 2 * r]),
                level0Columns: 1, level0Rows: 1, tileWidth: 256, tileHeight: 256, levelCount: 20},
        }), {label: "Esri World Imagery", layerType: LayerType.BASE});
        this.map.layerTree.addChild(this.base, "bottom");
        FusionTileSetModel.createFromURL(WORLD_ELEVATION[0], WORLD_ELEVATION[1]).then((model) => {
            this.worldTerrain = new RasterTileSetLayer(model, {label: "World terrain", visible: false});
            this.map.layerTree.addChild(this.worldTerrain, "above", this.base);
        }).catch((e) => console.warn("The world terrain is unavailable", e));
    }

    /** The world's terrain under the layers: off while a model of the demo is the terrain (LuciadRIA shows one). */
    set worldTerrainVisible(visible: boolean) { if (this.worldTerrain) this.worldTerrain.visible = visible; }
    get worldTerrainVisible(): boolean { return this.worldTerrain?.visible ?? false; }

    /** A layer for a model, on top. */
    addModel(model: GeoTiffTileSetModel, label: string): RasterTileSetLayer {
        const layer = new RasterTileSetLayer(model, {label});
        if (this.overlayFloor?.parent) this.map.layerTree.addChild(layer, "below", this.overlayFloor);
        else this.map.layerTree.addChild(layer, "top");
        return layer;
    }

    removeLayer(layer: Layer): void {
        if (layer.parent) this.map.layerTree.removeChild(layer);
    }

    /** Flies to the data of a model, or to a box in longitude and latitude. */
    async fit(target: GeoTiffTileSetModel | [number, number, number, number]): Promise<void> {
        let bounds;
        if (Array.isArray(target)) {
            const [w, s, e, n] = target;
            bounds = createBounds(getReference("CRS:84"), [w, e - w, s, n - s]);
        } else {
            const [x0, y0, x1, y1] = target.getDataExtent();
            bounds = createBounds(target.reference, [x0, x1 - x0, y0, y1 - y0]);
        }
        try {
            await this.map.mapNavigator.fit({bounds, animate: {duration: 1200}});
        } catch (e) {
            console.warn("Cannot fly to the data", e);
        }
    }

    /** A point of the view in the reference of a model, with its longitude and latitude; null for the sky. */
    pointIn(model: GeoTiffTileSetModel, viewX: number, viewY: number): { x: number; y: number; lon: number; lat: number } | null {
        try {
            const world = this.map.getViewToMapTransformation(LocationMode.TERRAIN).transform(createPoint(null, [viewX, viewY]));
            const p = createTransformation(this.map.reference, model.reference).transform(world);
            const geo = this.toLonLat.transform(world);
            return {x: p.x, y: p.y, lon: geo.x, lat: geo.y};
        } catch {
            return null;   // the sky, or outside the model's projection
        }
    }

    /** What the view shows, as bounds in the reference of a model (sampled on a grid of view points). */
    viewBoundsIn(model: GeoTiffTileSetModel): [number, number, number, number] | null {
        const [w, h] = this.map.viewSize;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let i = 0; i <= 6; i++) {
            for (let j = 0; j <= 6; j++) {
                const p = this.pointIn(model, (i / 6) * w, (j / 6) * h);
                if (!p) continue;
                minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
            }
        }
        return minX < maxX && minY < maxY ? [minX, minY, maxX, maxY] : null;
    }

    /** What the view shows, as [west, south, east, north] in degrees; null when it shows no ground. */
    viewBoundsLonLat(): [number, number, number, number] | null {
        const [w, h] = this.map.viewSize;
        const viewToMap = this.map.getViewToMapTransformation(LocationMode.TERRAIN);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let i = 0; i <= 6; i++) {
            for (let j = 0; j <= 6; j++) {
                try {
                    const p = this.toLonLat.transform(viewToMap.transform(createPoint(null, [(i / 6) * w, (j / 6) * h])));
                    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
                } catch {
                    // the sky
                }
            }
        }
        return minX < maxX && minY < maxY ? [minX, minY, maxX, maxY] : null;
    }

    /** Calls back with view coordinates when the map is clicked (not dragged). */
    onClick(listener: (viewX: number, viewY: number) => void): () => void {
        const node = this.map.domNode;
        let down: { x: number; y: number } | null = null;
        const press = (e: PointerEvent) => { down = {x: e.clientX, y: e.clientY}; };
        const release = (e: PointerEvent) => {
            if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
            const rect = node.getBoundingClientRect();
            listener(e.clientX - rect.left, e.clientY - rect.top);
        };
        node.addEventListener("pointerdown", press);
        node.addEventListener("pointerup", release);
        return () => { node.removeEventListener("pointerdown", press); node.removeEventListener("pointerup", release); };
    }

    /**
     * Compares two layers with a vertical swipe line: `left` is drawn left of it, `right` right of it. Null ends
     * the comparison. `onLine` follows the line's x position in the view.
     */
    swipe(pair: { left: Layer; right: Layer } | null, onLine?: (x: number | null) => void): void {
        if (!pair) {
            this.map.controller = null;
            onLine?.(null);
            return;
        }
        pair.left.visible = true;
        pair.right.visible = true;
        const swipe = new SwipeController();
        swipe.automaticOrientation = false;
        swipe.swipeLineOrientation = SwipeLineOrientation.VERTICAL;
        swipe.layers = [[pair.left], [pair.right]];
        const composite = new CompositeController();
        composite.appendController(swipe);
        composite.appendController(new NavigateController());
        this.map.controller = composite;
        const x = this.map.viewSize[0] / 2;
        swipe.swipeLineLocation = createPoint(null, [x, this.map.viewSize[1] / 2]);
        onLine?.(x);
        swipe.on("SwipeLineLocationChange", (p) => onLine?.(p.x));
    }

    destroy(): void {
        this.map.destroy();
    }
}

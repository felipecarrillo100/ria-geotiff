// Polygon-mask spikes, on the implementation (1.3.0): one flight over the demo's Zermatt COG on a LuciadRIA map,
// with or without a polygon mask rule. window.__run(config) creates the model and layer, flies (zoom in towards the
// polygon's boundary, pan along it, change the polygon with setStyle), and returns what was measured. LuciadRIA
// asks for the tiles itself.
//   variant "none": no mask; "rule": {geometry}; "rule+general" and "none+general": the same with a rule that hides
//   nothing, which turns the RGB fast path off (to measure what the fast path is worth).
import {getReference} from "@luciad/ria/reference/ReferenceProvider.js";
import {createBounds, createPoint} from "@luciad/ria/shape/ShapeFactory.js";
import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {WebGLMap} from "@luciad/ria/view/WebGLMap.js";
import {GeoTiffTileSetModel, type BandStyle, type MaskRule} from "../../../src/index.js";
import {ensureReference} from "../../../demo/src/shared/references.js";

const map = new WebGLMap("map", {reference: getReference("EPSG:3857")});
const longTasks: { start: number; duration: number }[] = [];
new PerformanceObserver((list) => { for (const e of list.getEntries()) longTasks.push({start: e.startTime, duration: e.duration}); }).observe({type: "longtask", buffered: true});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const crs84 = getReference("CRS:84");
let runs = 0;
let countries: any = null;

interface Config { variant: "none" | "rule" | "rule+general" | "none+general"; polygon: "field" | "switzerland" | "hairy"; image: "imagery" | "dem" }

async function polygonFor(kind: Config["polygon"], model: GeoTiffTileSetModel, shift = 0): Promise<any> {
    const ref = model.reference, b = model.bounds!, toLL = createTransformation(ref, crs84);
    const ll = (x: number, y: number) => { const p = toLL.transform(createPoint(ref, [x, y])); return [p.x, p.y]; };
    const cx = b.x + b.width / 2 + shift * b.width / 10, cy = b.y + b.height / 2, w = b.width / 10;
    if (kind === "field") {
        const ring = [[cx - w / 2, cy - w / 3], [cx + w / 2, cy - w / 2.5], [cx + w / 2.2, cy + w / 2], [cx - w / 2, cy + w / 2.4]].map(([x, y]) => ll(x, y));
        return {type: "Polygon", coordinates: [[...ring, ring[0]]]};
    }
    if (kind === "switzerland") {
        const fc = countries ??= await (await fetch("/ne/ne_10m_admin_0_countries.geojson")).json();
        return fc.features.find((f: any) => f.properties.ADMIN === (shift ? "Italy" : "Switzerland")).geometry;
    }
    const [lon, lat] = ll(cx, cy), [lon2] = ll(cx + b.width * 0.4, cy), R = lon2 - lon, ring: number[][] = [];
    for (let i = 0; i < 1_000_000; i++) {
        const a = (i / 1e6) * 2 * Math.PI, r = R * (1 + 0.15 * Math.sin(a * 37) + 0.02 * Math.sin(a * 50021));
        ring.push([lon + r * Math.cos(a), lat + r * Math.sin(a) * 0.68]);
    }
    return {type: "Polygon", coordinates: [[...ring, ring[0]]]};
}

function boundaryTarget(geojson: any, model: GeoTiffTileSetModel): [number, number] {
    const toModel = createTransformation(crs84, model.reference), b = model.bounds!;
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    let best: [number, number] = [cx, cy], d = Infinity;
    const polys = geojson.type === "Polygon" ? [geojson.coordinates] : geojson.coordinates;
    for (const p of polys) for (const ring of p) for (let i = 0; i < ring.length; i += Math.max(1, Math.floor(ring.length / 5000))) {
        try {
            const q = toModel.transform(createPoint(crs84, ring[i]));
            if (q.x < b.x || q.x > b.x + b.width || q.y < b.y || q.y > b.y + b.height) continue;
            const dd = Math.hypot(q.x - cx, q.y - cy);
            if (dd < d) { d = dd; best = [q.x, q.y]; }
        } catch { /* outside the projection */ }
    }
    return best;
}

(window as any).__run = async (config: Config) => {
    ensureReference("EPSG:2056");
    const file = config.image === "dem" ? "zermatt-elevation.tif" : "zermatt-imagery.tif";
    const model = await GeoTiffTileSetModel.create({url: `/data/${file}?run=${++runs}`,
        ...(config.image === "dem" ? {style: {render: {type: "pseudocolor", band: "b1", stretch: [1000, 4500], colorMap: "viridis"}}} : {})});
    const base = model.getStyle() as BandStyle;
    const first = base.render.type === "rgb" ? base.render.red : "b1";
    const nothing: MaskRule = {band: typeof first === "string" ? first : "b1", range: [-1e30, 1e30]};   // hides nothing: off goes the fast path
    const general = config.variant.endsWith("+general");
    const withRule = config.variant.startsWith("rule");
    let geojson: any = null, styleMs = 0;
    if (withRule || general) {
        geojson = withRule ? await polygonFor(config.polygon, model) : null;
        const mask: MaskRule[] = [...(withRule ? [{geometry: geojson}] : []), ...(general ? [nothing] : [])];
        const t0 = performance.now();
        await model.setStyle({...base, mask});
        styleMs = performance.now() - t0;
    }
    const tiles: { t0: number; ms?: number; result?: string }[] = [];
    const original = model.getTileData.bind(model);
    model.getTileData = (tile, ok, fail, signal) => {
        const e: { t0: number; ms?: number; result?: string } = {t0: performance.now()};
        tiles.push(e);
        const done = (r: string) => { if (!e.result) { e.result = r; e.ms = performance.now() - e.t0; } };
        signal?.addEventListener("abort", () => done("aborted"));
        original(tile, (t, d) => { done("ok"); ok(t, d); }, (t, err) => { done("error"); fail(t, err); }, signal);
    };
    const layer = new RasterTileSetLayer(model, {label: "zermatt"});
    map.layerTree.addChild(layer);
    const idle = async () => {
        const start = performance.now();
        let quiet = 0;
        while (performance.now() - start < 60000) {
            await wait(50);
            quiet = tiles.some((e) => !e.result) ? 0 : quiet + 1;
            if (quiet >= 4) break;
        }
    };
    const ref = model.reference, b = model.bounds!;
    const [tx, ty] = geojson ? boundaryTarget(geojson, model) : [b.x + b.width / 2 - b.width / 20, b.y + b.height / 2];
    const view = (cx: number, cy: number, w: number) => createBounds(ref, [cx - w / 2, w, cy - w * 0.28, w * 0.5625]);
    const K = Math.max(1, model.levelCount - 2);
    const steps: { name: string; bounds: any }[] = [{name: "whole image", bounds: createBounds(ref, [b.x, b.width, b.y, b.height])}];
    for (let k = 1; k <= K; k++) steps.push({name: `zoom ${k}`, bounds: view(tx, ty, b.width / 2 ** k)});
    const wK = b.width / 2 ** K;
    for (let k = 1; k <= 10; k++) steps.push({name: `pan ${k}`, bounds: view(tx + k * wK * 0.6, ty + k * wK * 0.2, wK)});
    const heap = () => ((performance as any).memory?.usedJSHeapSize ?? 0) / 1048576;
    const results: any[] = [];
    let peakHeap = heap();
    const run = async (name: string, action: () => Promise<void> | void) => {
        const lt0 = longTasks.length, t0 = performance.now(), n0 = tiles.length;
        await action();
        const actionMs = performance.now() - t0;
        await idle();
        const mine = tiles.slice(n0), lts = longTasks.slice(lt0);
        const ms = Math.max(actionMs, ...mine.filter((e) => e.ms !== undefined).map((e) => e.t0 + e.ms! - t0));
        peakHeap = Math.max(peakHeap, heap());
        const okMs = mine.filter((e) => e.result === "ok").map((e) => e.ms!).sort((x, y) => x - y);
        results.push({name, ms, actionMs, tiles: mine.length, tileMedian: okMs.length ? okMs[okMs.length >> 1] : 0,
            longTasks: lts.length, longMax: Math.max(0, ...lts.map((l) => l.duration)), heap: heap()});
    };
    for (const s of steps) await run(s.name, () => { map.mapNavigator.fit({bounds: s.bounds, animate: false}); });
    if (withRule) {
        const next = await polygonFor(config.polygon, model, 1);
        await run("polygon changed", async () => { await model.setStyle({...base, mask: [{geometry: next}, ...(general ? [nothing] : [])]}); });
    }
    const resources = performance.getEntriesByType("resource").filter((r: any) => r.name.includes("zermatt")) as PerformanceResourceTiming[];
    const perf = model.getPerformance();
    const out = {config, styleMs, steps: results, peakHeap, perf, requests: resources.length, kib: resources.reduce((t, r) => t + (r.encodedBodySize || 0), 0) / 1024};
    map.layerTree.removeChild(layer);
    performance.clearResourceTimings();
    return out;
};
(window as any).__ready = true;

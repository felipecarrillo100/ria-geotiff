// SPIKE: a flight over the complete 15×15 grid of swissALTI3D tiles, as a drone would see it: the camera moves
// continuously, looking forward and down, with at least four 1 km tiles across the screen. The flight is recorded
// as video; on every frame the centre and four inner points of every tile on screen are checked: is terrain shown
// where the tile's data says it is?
//   npx vite --config demo/vite.config.ts --port 5301     (in the repository root)
//   node spikes/terrain-grid-15x15/fly.mjs
import {createRequire} from "node:module";
import {writeFileSync, renameSync, readdirSync} from "node:fs";
// playwright-core is not a dependency of this repository: say where one is installed, and which Chromium to run.
const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
// The library as the demo's dev server serves it: from its sources.
const LIBRARY = `/@fs${new URL("../../src/index.ts", import.meta.url).pathname}`;
const {chromium} = require("playwright-core");
const CHROME = process.env.CHROME;
const out = new URL("./flight/", import.meta.url).pathname;
const X0 = 2655, Y0 = 1180, SIZE = 15;

const STAC = "https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d/items";
const newest = new Map();
let next = `${STAC}?bbox=8.13,46.74,8.40,46.93&limit=100`;
while (next) {
    const page = await (await fetch(next)).json();
    for (const item of page.features ?? []) {
        const m = /_(\d{4})_(\d{4})-(\d{4})$/.exec(item.id);
        if (!m) continue;
        const [year, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (x < X0 || x >= X0 + SIZE || y < Y0 || y >= Y0 + SIZE) continue;
        const asset = Object.entries(item.assets).find(([k]) => /_2_2056_5728\.tif$/.test(k))?.[1];
        if (asset && (!newest.has(`${x}-${y}`) || newest.get(`${x}-${y}`).year < year)) newest.set(`${x}-${y}`, {year, x, y, url: asset.href});
    }
    next = page.links?.find((l) => l.rel === "next")?.href ?? null;
}
const tiles = [...newest.values()];
console.log(`STAC: ${tiles.length} of ${SIZE * SIZE} squares have a 2 m tile`);
if (tiles.length !== SIZE * SIZE) process.exit(1);

const browser = await chromium.launch({executablePath: CHROME, headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]});
const context = await browser.newContext({viewport: {width: 1280, height: 720}, recordVideo: {dir: out, size: {width: 1280, height: 720}}});
const page = await context.newPage();
const problems = {};
page.on("pageerror", (e) => { problems["pageerror: " + e.message.slice(0, 160)] = 1; });
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") { const t = `${m.type()}: ${m.text().replace(/https?:\S+/g, "<url>").slice(0, 140)}`; problems[t] = (problems[t] ?? 0) + 1; } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f, what, ms = 240000) { const t = Date.now(); for (;;) { if (await page.evaluate(f)) return; if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await wait(250); } }
const log = [];
try {
    await page.goto("http://localhost:5301/stac.html");
    await page.evaluate((library) => { window.__LIBRARY = library; }, LIBRARY);
    await until(() => !!window.workspace && !!window.stacMap, "app start");
    await wait(2000);
    await page.addStyleTag({content: "nav, header { display: none !important; } .__mark { position: absolute; pointer-events: none; z-index: 8; } #__hud { position: absolute; left: 10px; top: 8px; z-index: 9; font: 600 15px system-ui; color: #fff; background: #000a; padding: 4px 10px; border-radius: 6px; }"});
    await page.evaluate(() => window.workspace.view.map.resize?.());
    await wait(500);
    await page.evaluate(async (tiles) => {
        const lib = await import(window.__LIBRARY);
        const {referenceWkt} = await import("/src/shared/references.ts");
        const resources = performance.getEntriesByType("resource").map((r) => r.name);
        const shapes = await import(resources.find((n) => /ShapeFactory/.test(n)));
        const tf = await import(resources.find((n) => /TransformationFactory/.test(n)));
        const M = lib.GeoTiffTileSetModel;
        const asked = [];
        const original = M.prototype.getTileData;
        M.prototype.getTileData = function (tile, ok, fail, signal) {
            const e = {level: tile.level};
            asked.push(e);
            const done = (w) => { e.result ??= w; };
            signal?.addEventListener("abort", () => done("aborted"));
            return original.call(this, tile, (t, d) => { done("ok"); ok(t, d); }, (t, err) => { done("error"); fail(t, err); }, signal);
        };
        const model = await M.create({sources: tiles.map((t) => ({url: t.url})), dataType: "tileset/elevation", resolveReference: referenceWkt});
        const view = window.workspace.view, map = view.map;
        view.addModel(model, "swissALTI3D 15×15");
        view.worldTerrainVisible = false;
        const name = model.getBandNames()[0];
        const crs84 = view.toLonLat.transform(map.camera.eyePoint).reference;
        const lvToGeo = tf.createTransformation(model.reference, crs84);
        const geoToWorld = tf.createTransformation(crs84, map.reference);
        const heightAt = async (x, y) => { const v = await model.getValuesAt(x, y).catch(() => null); return v ? v.bands[name] : NaN; };
        const world = (x, y, h) => { const g = lvToGeo.transform(shapes.createPoint(model.reference, [x, y, 0])); return geoToWorld.transform(shapes.createPoint(crs84, [g.x, g.y, h])); };
        // Five places in every tile (the centre and four inner points), where the data says the ground is.
        const samples = [];
        for (const t of tiles) for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) samples.push({tile: `${t.x}-${t.y}`, x: (t.x + fx) * 1000, y: (t.y + fy) * 1000});
        for (let i = 0; i < samples.length; i += 40) await Promise.all(samples.slice(i, i + 40).map(async (s) => { s.h = await heightAt(s.x, s.y); s.w = Number.isNaN(s.h) ? null : world(s.x, s.y, s.h); }));
        const hud = document.createElement("div"); hud.id = "__hud"; map.domNode.appendChild(hud);
        window.__ground = (x, y) => heightAt(x, y);
        // The camera looks at a place on the ground from `distance` metres, `pitch` degrees down, facing `yaw`.
        window.__look = async (x, y, ground, yaw, pitch, distance) => {
            const r = (yaw * Math.PI) / 180, p = (pitch * Math.PI) / 180;
            await map.mapNavigator.lookFrom(world(x - Math.sin(r) * distance * Math.cos(p), y - Math.cos(r) * distance * Math.cos(p), ground + distance * Math.sin(p)), yaw, -pitch, 0, {animate: false});
        };
        // One frame: every sample on screen. Shown: terrain is where the data says. Hidden: something nearer is in
        // front (a mountain). Dropped: the line of sight goes on more than 400 m past the place, or into the sky.
        window.__check = (label) => {
            const toView = map.mapToViewTransformation, pick = map.getViewToMapTransformation("TERRAIN");
            const [w, h] = map.viewSize, eye = map.camera.eyePoint;
            const dist = (p) => Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z);
            const r = {onScreen: 0, shown: 0, hidden: 0, displaced: 0, dropped: 0, droppedTiles: new Set(), marks: [], tilesOnScreen: new Set()};
            for (const s of samples) {
                if (!s.w) continue;
                let v; try { v = toView.transform(s.w); } catch { continue; }
                if (!(v.x > 4 && v.x < w - 4 && v.y > 4 && v.y < h - 4)) continue;
                r.onScreen++; r.tilesOnScreen.add(s.tile);
                const expected = dist(s.w);
                let extra;
                try { extra = dist(pick.transform(shapes.createPoint(null, [v.x, v.y]))) - expected; } catch { extra = Infinity; }
                if (extra < -120) r.hidden++;
                else if (extra <= 120) r.shown++;
                else if (extra <= 400) r.displaced++;
                else { r.dropped++; r.droppedTiles.add(s.tile); r.marks.push([Math.round(v.x), Math.round(v.y)]); }
            }
            const pending = asked.filter((e) => !e.result).length;
            hud.textContent = `${label} · tiles on screen ${r.tilesOnScreen.size} · points ${r.onScreen} · dropped ${r.dropped} · LuciadRIA waiting for ${pending} tiles`;
            document.querySelectorAll(".__mark").forEach((e) => e.remove());
            for (const [x, y] of r.marks) { const m = document.createElement("div"); m.className = "__mark"; m.style.cssText = `left:${x - 10}px;top:${y - 10}px;width:20px;height:20px;border:3px solid #ff2d55;border-radius:50%`; map.domNode.appendChild(m); }
            return {onScreen: r.onScreen, tilesOnScreen: r.tilesOnScreen.size, shown: r.shown, hidden: r.hidden, displaced: r.displaced, dropped: r.dropped, droppedTiles: [...r.droppedTiles], pending, asked: asked.length, levels: [...new Set(asked.map((e) => e.level))].sort()};
        };
    }, tiles);

    const E = (km) => (X0 + km) * 1000, N = (km) => (Y0 + km) * 1000;
    const DIST = 4500, PITCH = 35;
    // The ground height under the camera's target changes along the way: read ahead once per flight.
    const fly = async (name, caption, steps, at) => {
        const path = [];
        for (let k = 0; k <= steps; k++) path.push(at(k / steps));
        const grounds = [];
        for (let k = 0; k < path.length; k += 10) grounds[k] = await page.evaluate(([x, y]) => window.__ground(x, y), [path[k].x, path[k].y]);
        const ground = (k) => { const a = Math.floor(k / 10) * 10, b = Math.min(a + 10, Math.floor((path.length - 1) / 10) * 10); const ga = grounds[a] ?? 1500, gb = grounds[b] ?? ga; return ga + ((gb - ga) * (k - a)) / 10; };
        let shots = 0;
        for (let k = 0; k < path.length; k++) {
            const p = path[k];
            await page.evaluate((a) => window.__look(...a), [p.x, p.y, ground(k), p.yaw, p.pitch ?? PITCH, p.distance ?? DIST]);
            await wait(45);
            const f = await page.evaluate((l) => window.__check(l), `${caption} ${Math.round((k / steps) * 100)} %`);
            log.push({flight: name, k, ...f});
            if (k % 12 === 0 || (f.dropped && shots < 12)) { await page.screenshot({path: `${out}${name}-${String(k).padStart(3, "0")}${f.dropped ? "-DROPPED" : ""}.png`}); if (f.dropped) shots++; }
        }
        const mine = log.filter((f) => f.flight === name);
        console.log(`${caption}: ${mine.length} frames | tiles on screen ${Math.min(...mine.map((f) => f.tilesOnScreen))}–${Math.max(...mine.map((f) => f.tilesOnScreen))} | points checked ${mine.reduce((n, f) => n + f.onScreen, 0)} | frames with a dropped point ${mine.filter((f) => f.dropped).length} | dropped points ${mine.reduce((n, f) => n + f.dropped, 0)} | displaced ${mine.reduce((n, f) => n + f.displaced, 0)} | most tiles LuciadRIA was waiting for ${Math.max(...mine.map((f) => f.pending))}`);
    };
    await page.evaluate((a) => window.__look(...a), [E(2.5), N(7.5), 1200, 90, PITCH, DIST]);
    await wait(1500);   // the flight starts cold: almost nothing is loaded
    await fly("1-row", "Along a row, west to east", 200, (t) => ({x: E(2.5 + 10 * t), y: N(7.5), yaw: 90}));
    await fly("2-column", "Along a column, south to north", 200, (t) => ({x: E(7.5), y: N(2.5 + 10 * t), yaw: 0}));
    await fly("3-diagonal", "Along the diagonal, south-west to north-east", 240, (t) => ({x: E(2.5 + 10 * t), y: N(2.5 + 10 * t), yaw: 45}));
    await fly("4-turn", "Turning on the spot in the middle", 180, (t) => ({x: E(7.5), y: N(7.5), yaw: 360 * t}));
    await fly("5-descend-climb", "Descending and climbing over one place", 160, (t) => ({x: E(6), y: N(9), yaw: 30, distance: 9000 - 7500 * (1 - Math.abs(1 - 2 * t))}));
    await fly("6-back", "Back along the row, east to west, low", 200, (t) => ({x: E(12.5 - 10 * t), y: N(7.5), yaw: 270, distance: 3200, pitch: 25}));
} catch (e) { console.log("FAILED", String(e).slice(0, 500)); }
writeFileSync(`${out}frames.json`, JSON.stringify({problems, frames: log}));
await context.close();
await browser.close();
const video = readdirSync(out).find((f) => f.endsWith(".webm") && f !== "flight.webm");
if (video) renameSync(out + video, out + "flight.webm");
const total = (k) => log.reduce((n, f) => n + f[k], 0);
console.log(JSON.stringify({problems, frames: log.length, pointsChecked: total("onScreen"), shown: total("shown"), hiddenBehindTerrain: total("hidden"), displaced: total("displaced"), dropped: total("dropped"), framesWithDrop: log.filter((f) => f.dropped).length, levelsAsked: log.at(-1)?.levels, tilesAsked: log.at(-1)?.asked}));

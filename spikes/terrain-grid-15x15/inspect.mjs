// SPIKE: visual inspection of a complete 15×15 grid of swissALTI3D tiles (1 km each) as LuciadRIA terrain.
// The tiles come from the STAC API; the camera starts above the whole grid, closes in until a few tiles fill the
// screen, tilts 45° and moves along a row, a column and a diagonal. Every view is saved as an image.
//   npx vite --config demo/vite.config.ts --port 5301     (in the repository root)
//   node spikes/terrain-grid-15x15/inspect.mjs
// Needs playwright-core and a Chromium; the paths below are this machine's.
import {createRequire} from "node:module";
import {writeFileSync} from "node:fs";
// playwright-core is not a dependency of this repository: say where one is installed, and which Chromium to run.
const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
// The library as the demo's dev server serves it: from its sources.
const LIBRARY = `/@fs${new URL("../../src/index.ts", import.meta.url).pathname}`;
const {chromium} = require("playwright-core");
const CHROME = process.env.CHROME;
const out = new URL("./images/", import.meta.url).pathname;
const X0 = 2655, Y0 = 1180, SIZE = 15;                       // LV95 kilometres: the grid's south-west corner

// 1. The tiles, asked of the catalog: every item in the area, the newest of each 1 km square.
const STAC = "https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d/items";
const newest = new Map();
let next = `${STAC}?bbox=8.13,46.74,8.40,46.93&limit=100`, pages = 0, read = 0;
while (next) {
    const page = await (await fetch(next)).json();
    pages++;
    for (const item of page.features ?? []) {
        read++;
        const m = /_(\d{4})_(\d{4})-(\d{4})$/.exec(item.id);
        if (!m) continue;
        const [year, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (x < X0 || x >= X0 + SIZE || y < Y0 || y >= Y0 + SIZE) continue;
        const asset = Object.entries(item.assets).find(([k]) => /_2_2056_5728\.tif$/.test(k))?.[1];
        const key = `${x}-${y}`;
        if (asset && (!newest.has(key) || newest.get(key).year < year)) newest.set(key, {year, url: asset.href});
    }
    next = page.links?.find((l) => l.rel === "next")?.href ?? null;
}
const urls = [...newest.values()].map((t) => t.url);
console.log(`STAC: ${read} items read in ${pages} pages; ${newest.size} of ${SIZE * SIZE} squares have a 2 m tile`);
if (newest.size !== SIZE * SIZE) process.exit(1);

const browser = await chromium.launch({executablePath: CHROME, headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]});
const page = await browser.newPage({viewport: {width: 1500, height: 900}});
const problems = {};
page.on("pageerror", (e) => { problems["pageerror: " + e.message.slice(0, 160)] = 1; });
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") { const t = `${m.type()}: ${m.text().replace(/https?:\S+/g, "<url>").slice(0, 140)}`; problems[t] = (problems[t] ?? 0) + 1; } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f, what, ms = 240000) { const t = Date.now(); for (;;) { if (await page.evaluate(f)) return; if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await wait(250); } }
const shots = [];
try {
    await page.goto("http://localhost:5301/stac.html");
    await page.evaluate((library) => { window.__LIBRARY = library; }, LIBRARY);
    await until(() => !!window.workspace && !!window.stacMap, "app start");
    await wait(2000);
    // Only the map: the panels are not what is inspected.
    await page.addStyleTag({content: "nav, header { display: none !important; } .__grid { position: absolute; inset: 0; pointer-events: none; z-index: 8; }"});
    await page.evaluate(() => window.workspace.view.map.resize?.());
    await wait(500);
    const info = await page.evaluate(async ([urls, G]) => {
        const lib = await import(window.__LIBRARY);
        const {referenceWkt} = await import("/src/shared/references.ts");
        const resources = performance.getEntriesByType("resource").map((r) => r.name);
        const shapes = await import(resources.find((n) => /ShapeFactory/.test(n)));
        const tf = await import(resources.find((n) => /TransformationFactory/.test(n)));
        const M = lib.GeoTiffTileSetModel;
        // The tiles LuciadRIA asks for, to know when it has nothing pending.
        const asked = window.__asked = [];
        const original = M.prototype.getTileData;
        M.prototype.getTileData = function (tile, ok, fail, signal) {
            const e = {level: tile.level, t0: performance.now()};
            asked.push(e);
            const done = (w) => { e.result ??= w; };
            signal?.addEventListener("abort", () => done("aborted"));
            return original.call(this, tile, (t, d) => { done("ok"); ok(t, d); }, (t, err) => { done("error"); fail(t, err); }, signal);
        };
        window.__pending = () => asked.filter((e) => !e.result).length;
        window.__tiles = () => { const by = {}; for (const e of asked) { const k = `L${e.level} ${e.result ?? "pending"}`; by[k] = (by[k] ?? 0) + 1; } return {asked: asked.length, by}; };
        const model = window.__model = await M.create({sources: urls.map((u) => ({url: u})), dataType: "tileset/elevation", resolveReference: referenceWkt});
        const view = window.workspace.view, map = view.map;
        view.addModel(model, "swissALTI3D 15×15");
        view.worldTerrainVisible = false;
        const name = model.getBandNames()[0];
        const crs84 = view.toLonLat.transform(map.camera.eyePoint).reference;
        const lvToGeo = tf.createTransformation(model.reference, crs84);
        const geoToWorld = tf.createTransformation(crs84, map.reference);
        const heights = new Map();
        const heightAt = async (x, y) => { const k = `${Math.round(x)}:${Math.round(y)}`; if (!heights.has(k)) { const v = await model.getValuesAt(x, y).catch(() => null); heights.set(k, v ? v.bands[name] : NaN); } return heights.get(k); };
        const world = async (x, y, h) => { const g = lvToGeo.transform(shapes.createPoint(model.reference, [x, y, 0])); return geoToWorld.transform(shapes.createPoint(crs84, [g.x, g.y, h ?? await heightAt(x, y)])); };
        // The camera: `distance` metres from a place on the ground, `pitch` degrees down, facing `yaw` (0 north).
        window.__look = async (x, y, yaw, pitch, distance) => {
            const ground = await heightAt(x, y);
            const r = (yaw * Math.PI) / 180, p = (pitch * Math.PI) / 180;
            const back = distance * Math.cos(p), up = distance * Math.sin(p);
            await map.mapNavigator.lookFrom(await world(x - Math.sin(r) * back, y - Math.cos(r) * back, (Number.isNaN(ground) ? 1500 : ground) + up), yaw, -pitch, 0, {animate: false});
        };
        // The 1 km grid of the tiles, drawn over the picture at the height of the data (so it lies on the terrain
        // where the terrain is shown, and floats where it is not).
        window.__grid = async (on) => {
            document.querySelector(".__grid")?.remove();
            if (!on) return;
            const toView = map.mapToViewTransformation;
            const [w, h] = map.viewSize;
            const project = async (x, y) => { try { const v = toView.transform(await world(x, y)); return v.x > -w && v.x < 2 * w && v.y > -h && v.y < 2 * h ? [v.x, v.y] : null; } catch { return null; } };
            const lines = [];
            const sub = 4;
            for (let k = 0; k <= 15; k++) for (let s = 0; s < 15 * sub; s++) {
                const a = s / sub, b = (s + 1) / sub;
                for (const [p, q] of [[[G[0] + k * 1000, G[1] + a * 1000], [G[0] + k * 1000, G[1] + b * 1000]], [[G[0] + a * 1000, G[1] + k * 1000], [G[0] + b * 1000, G[1] + k * 1000]]]) {
                    const [u, v] = await Promise.all([project(...p), project(...q)]);
                    if (u && v && Math.hypot(u[0] - v[0], u[1] - v[1]) < 600) lines.push(`<line x1="${u[0].toFixed(1)}" y1="${u[1].toFixed(1)}" x2="${v[0].toFixed(1)}" y2="${v[1].toFixed(1)}" stroke="${k === 0 || k === 15 ? "#ff2d55" : "#ffe14a"}" stroke-width="${k === 0 || k === 15 ? 2.5 : 1.2}" opacity="0.9"/>`);
                }
            }
            const el = document.createElement("div");
            el.className = "__grid";
            el.innerHTML = `<svg width="${w}" height="${h}">${lines.join("")}</svg>`;
            map.domNode.appendChild(el);
        };
        return {levels: model.levelCount, extent: model.getDataExtent().map(Math.round)};
    }, [urls, [X0 * 1000, Y0 * 1000, (X0 + SIZE) * 1000, (Y0 + SIZE) * 1000]]);
    console.log("model", JSON.stringify(info));

    const settle = async (max = 12000) => { const t0 = Date.now(); let quiet = 0; while (Date.now() - t0 < max && quiet < 800) { await wait(100); quiet = (await page.evaluate(() => window.__pending())) === 0 ? quiet + 100 : 0; } await wait(1500); return Date.now() - t0; };
    const shot = async (name, caption, {grid = false, immediate = false} = {}) => {
        const waited = immediate ? (await wait(250), 250) : await settle();
        if (grid) await page.evaluate(() => window.__grid(true));
        await page.screenshot({path: `${out}${name}.png`});
        if (grid) await page.evaluate(() => window.__grid(false));
        shots.push({name, caption, waitedMs: waited, tiles: await page.evaluate(() => window.__tiles())});
        console.log(name, "|", caption, "|", waited, "ms");
    };
    const look = (x, y, yaw, pitch, distance) => page.evaluate((a) => window.__look(...a), [x, y, yaw, pitch, distance]);
    const E = (km) => (X0 + km) * 1000, N = (km) => (Y0 + km) * 1000;

    // A. The whole grid from above.
    await look(E(7.5), N(7.5), 0, 89, 22000);
    await wait(20000);
    await shot("A1-whole-grid-from-above", "The whole 15×15 grid from above, 22 km up");
    await shot("A2-whole-grid-with-tiles", "The same, with the 225 tiles drawn (red: the edge of the grid)", {grid: true});
    // B. Closer, still from above: a few tiles fill the screen.
    await look(E(7.5), N(7.5), 0, 89, 3500);
    await shot("B1-close-from-above", "Closer, from above: about 5×3 tiles on screen");
    await shot("B2-close-from-above-tiles", "The same, with the tiles drawn", {grid: true});
    // C. Tilted 45° at the same place, in four directions.
    for (const [yaw, word] of [[0, "north"], [90, "east"], [180, "south"], [270, "west"]]) {
        await look(E(7.5), N(7.5), yaw, 45, 3500);
        await shot(`C-tilt45-looking-${word}`, `Centre of the grid, tilted 45°, looking ${word}`);
    }
    await look(E(7.5), N(7.5), 0, 45, 3500);
    await shot("C-tilt45-looking-north-tiles", "Looking north again, with the tiles drawn", {grid: true});
    // D. Along a row, west to east, looking east: just after each move, and once LuciadRIA has what it asked for.
    for (let k = 0; k < 6; k++) {
        await look(E(2.5 + k * 2), N(7.5), 90, 45, 3500);
        await shot(`D-row-${k + 1}a-just-moved`, `Row, stop ${k + 1} of 6, 0.25 s after the move`, {immediate: true});
        await shot(`D-row-${k + 1}b-settled`, `Row, stop ${k + 1} of 6, settled`);
    }
    // E. Along a column, south to north, looking north.
    for (let k = 0; k < 6; k++) {
        await look(E(7.5), N(2.5 + k * 2), 0, 45, 3500);
        await shot(`E-column-${k + 1}a-just-moved`, `Column, stop ${k + 1} of 6, 0.25 s after the move`, {immediate: true});
        await shot(`E-column-${k + 1}b-settled`, `Column, stop ${k + 1} of 6, settled`);
    }
    // F. Along the diagonal, south-west to north-east, looking north-east.
    for (let k = 0; k < 6; k++) {
        await look(E(2.5 + k * 2), N(2.5 + k * 2), 45, 45, 3500);
        await shot(`F-diagonal-${k + 1}a-just-moved`, `Diagonal, stop ${k + 1} of 6, 0.25 s after the move`, {immediate: true});
        await shot(`F-diagonal-${k + 1}b-settled`, `Diagonal, stop ${k + 1} of 6, settled`);
    }
    // G. One place, a full turn in eight steps.
    for (let k = 0; k < 8; k++) { await look(E(5), N(9), k * 45, 45, 3000); await shot(`G-turn-${String(k * 45).padStart(3, "0")}`, `One place, facing ${k * 45}°`); }
    // H. One place, closing in and backing off, and a flatter look toward the horizon.
    for (const d of [8000, 4000, 2000, 1000, 2000, 8000]) { await look(E(9), N(6), 30, 45, d); await shot(`H-zoom-${d}m-${shots.length}`, `One place from ${d} m`); }
    for (const pitch of [30, 15, 8]) { await look(E(7.5), N(5), 0, pitch, 4000); await shot(`I-horizon-pitch${pitch}`, `Looking north, ${pitch}° below the horizon`); }
    await look(E(7.5), N(5), 0, 15, 4000);
    await shot("I-horizon-pitch15-tiles", "15° below the horizon, with the tiles drawn", {grid: true});
} catch (e) { console.log("FAILED", String(e).slice(0, 500)); await page.screenshot({path: `${out}failed.png`}); }
writeFileSync(new URL("./shots.json", import.meta.url).pathname, JSON.stringify({problems, shots}, null, 1));
console.log(JSON.stringify({problems, images: shots.length, tiles: shots.at(-1)?.tiles}));
await browser.close();

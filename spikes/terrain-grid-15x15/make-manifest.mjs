// Writes a complete grid of swissALTI3D tiles as a ria-geotiff manifest, to open in the demo by hand (drop it on
// /cog.html). The grid starts at the same south-west corner; its size is given in tiles:
//   node make-manifest.mjs            15 wide, 15 tall
//   node make-manifest.mjs 16 24      16 wide (east-west), 24 tall (south-north)
//   node make-manifest.mjs 24 32 8 8  the same, with the corner moved 8 tiles west and 8 tiles south
import {writeFileSync} from "node:fs";
// Optional: how many tiles to move the south-west corner west and south of square 2655-1180.
const WEST = Number(process.argv[4] ?? 0), SOUTH = Number(process.argv[5] ?? 0);
const X0 = 2655 - WEST, Y0 = 1180 - SOUTH, W = Number(process.argv[2] ?? 15), H = Number(process.argv[3] ?? 15);
const STAC = "https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d/items";
const newest = new Map();
// The area in longitude and latitude, with a margin (1 km is about 0.013° east-west and 0.009° north-south here).
let next = `${STAC}?bbox=${(8.10 - WEST * 0.0135).toFixed(3)},${(46.71 - SOUTH * 0.0091).toFixed(3)},${(8.17 + (W - WEST) * 0.0135 + 0.08).toFixed(3)},${(46.77 + (H - SOUTH) * 0.0091 + 0.06).toFixed(3)}&limit=100`;
while (next) {
    const page = await (await fetch(next)).json();
    for (const item of page.features ?? []) {
        const m = /_(\d{4})_(\d{4})-(\d{4})$/.exec(item.id);
        if (!m) continue;
        const [year, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (x < X0 || x >= X0 + W || y < Y0 || y >= Y0 + H) continue;
        const asset = Object.entries(item.assets).find(([k]) => /_2_2056_5728\.tif$/.test(k))?.[1];
        if (asset && (!newest.has(`${x}-${y}`) || newest.get(`${x}-${y}`).year < year)) newest.set(`${x}-${y}`, {year, x, y, url: asset.href});
    }
    next = page.links?.find((l) => l.rel === "next")?.href ?? null;
}
const tiles = [...newest.values()].sort((a, b) => a.y - b.y || a.x - b.x);
if (tiles.length !== W * H) {
    const missing = [];
    for (let y = Y0; y < Y0 + H; y++) for (let x = X0; x < X0 + W; x++) if (!newest.has(`${x}-${y}`)) missing.push(`${x}-${y}`);
    throw new Error(`${tiles.length} of ${W * H} squares have a tile; missing: ${missing.slice(0, 20).join(", ")}`);
}
const name = `grid-${W}x${H}${WEST || SOUTH ? `-from-${X0}-${Y0}` : ""}.manifest.json`;
writeFileSync(new URL(`./${name}`, import.meta.url).pathname, JSON.stringify({
    type: "ria-geotiff/stack", version: 1,
    title: `swissALTI3D, a complete ${W} × ${H} km grid as terrain`,
    description: `${tiles.length} tiles of 1 km × 1 km (2 m pixels), LV95 squares ${X0}–${X0 + W - 1} by ${Y0}–${Y0 + H - 1}, near Sarnen. The newest tile of each square.`,
    attribution: "© swisstopo, swissALTI3D.",
    dataType: "elevation",
    sources: tiles.map((t) => ({url: t.url, bands: [{name: "elevation", unit: "m"}], crsName: "EPSG:2056"})),
}, null, 1));
console.log(`${name}: ${tiles.length} tiles`);

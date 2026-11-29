# Spike: mosaics of swissALTI3D tiles as LuciadRIA terrain

27 to 29 November 2026. The question: why does terrain made of many tiles show walls, lose tiles when the camera
moves, or vanish? What was tried, what was measured, and what the library and the demo now do about it.

Data: collection `ch.swisstopo.swissalti3d` of `https://data.geo.admin.ch/api/stac/v1`; each tile is 1 km × 1 km,
500 × 500 pixels of 2 m with one overview (4 m).

## What was found

| # | Finding | What was done |
|---|---|---|
| 1 | A complete grid of tiles is coherent: flown over continuously (rows, columns, diagonals, a full turn, descent and climb), tilted and toward the horizon, no tile disappears | Nothing to fix; this is the case that must keep working |
| 2 | An incomplete selection has walls exactly at the borders of the missing tiles; a tile without neighbours stands alone as a block | The demo's "select all" took the first 500 items of a larger answer. It now offers "Select all N found" and warns when the selection is smaller |
| 3 | Opening tiles by area (`lazy` with `extent`) saves nothing: LuciadRIA's first request is the coarsest tile, which covers the whole mosaic, so every file is opened at once | Removed from ria-geotiff and from `cogSources` |
| 4 | With opening by area, one file that fails to open makes both coarsest tiles fail, and LuciadRIA then asks for nothing more: the terrain is gone | Same removal: without it, the same failure is refused when the model is created, with a clear error |
| 5 | A coarse tile started a read on every file at once. At 4,096 files the browser refused 30,690 requests, and 1,764 areas were delivered as "no data" inside tiles reported as successful | Reads run 24 at a time; a request that does not get through is tried again for about a minute and the tile waits |
| 6 | `model.invalidate()` does not make LuciadRIA request elevation tiles again | So the retries are inside the read, not a request to LuciadRIA to ask again |
| 7 | The old library (before lazy by area existed) behaves the same as the new one on a complete grid | The regression was in the demo's selection, not in tile loading |

## Pictures

A complete 15 × 15 grid, from above and tilted 45°; yellow lines are the tiles, drawn at the height of the data:

![](pictures/complete-grid-from-above.jpg)
![](pictures/complete-grid-tilted.jpg)

The first 500 items the server returns for an area (150 of 650 squares have no tile): terrain stands where a tile
exists and is flat where none does.

![](pictures/incomplete-from-above.jpg)
![](pictures/incomplete-tilted.jpg)

## Measurements

Opening and first view from above, against swisstopo's servers; times vary by about a factor of three from run to
run with the network.

| Grid | Files | Opening | First view | Downloaded | Refused requests |
|---|---|---|---|---|---|
| 15 × 15 | 225 | 3 to 10 s | 8 to 29 s | 55 MB | 0 |
| 24 × 32 | 768 | 8 to 20 s | 29 to 36 s | 178 MB | 0 |
| 32 × 40 | 1,280 | 31 s | 47 s | 270 MB | 0 |
| 64 × 64, before the read limit | 4,096 | 153 s | 108 s | 3,651 MB asked | 30,690 |
| 64 × 64, with the read limit | 4,096 | 80 s | 149 s | 741 MB | 0 |

- Opening is one request of about 62 KB per file, eight at a time. It grows with the number of files without limit.
- The first view reads a piece of every file (100 to 180 KB), because these tiles have a single overview.
- The number of reads at a time (8, 24 or 48) makes no difference to the time: the network sets the pace.
- Memory at 4,096 files: 600 to 930 MB.
- One file unreachable for 36 s after the layer was created: its terrain arrived whole once it was back, reported
  once as "trying again", never drawn as no data.

Not done: making large mosaics load faster.

## The files here

| File | What it does |
|---|---|
| `make-manifest.mjs` | Asks the STAC API for a complete grid and writes it as a manifest (`node make-manifest.mjs 24 32 8 8`) |
| `grid-*.manifest.json` | Complete grids of 225 to 4,096 tiles: drop one on `/cog.html` of the demo to try it by hand |
| `inspect.mjs`, `inspect-ragged.mjs` | Stills of a complete grid and of an incomplete selection, with the tiles outlined |
| `fly.mjs` | The continuous flight over the 15 × 15 grid, recorded as video |
| `measure.mjs` | Times opening and the first view of a manifest (`LIMIT=8 node measure.mjs grid-24x32.manifest.json`) |
| `outage.mjs` | Makes one file unreachable for a while and watches its terrain (`OUTAGE=36000 node outage.mjs`) |

The scripts drive the demo's dev server (`npx vite --config demo/vite.config.ts --port 5301`) in a headless
Chromium. playwright-core is not a dependency of this repository: set `PLAYWRIGHT_FROM` to the `package.json` of a
project that has it, and `CHROME` to the browser to run. Their images and the video (474 MB) are not in the
repository.

# Polygon mask, Round 1: what each concept taught

**For:** the ria-geotiff team, to choose the Round 2 shortlist. **Status:** research; nothing in `src/` on `main`
changed. **Date:** 2026-12-07.

The idea under study: hide what is outside (or, inverted, inside) a GeoJSON polygon, by making the polygon a
**band** (1 inside, 0 outside, or a zone's number), computed at each tile's pixel centres, that the existing mask
rules, expressions, statistics and terrain heights use like any band. The plan is
`~/.claude/plans/binary-waddling-kitten.md`; this file reports Round 1.

## How it was measured

- **The rule every method must reproduce**: a pixel is inside when its centre is, by ray casting to +x with the
  half-open test, rings combined by even-odd within a polygon, polygons by union (`geom.ts`). The truth is computed
  row by row from every edge (`truth()`), independent of the methods.
- **Shapes** (`datasets.ts`): synthetic ragged rings of 8, 1k, 10k, 100k and 1M vertices (the 1M one deliberately
  "hairy": tens of thousands of spikes); a field parcel; a square with a hole; Natural Earth 1:10m South Africa (the
  Lesotho hole), Fiji, Norway (120 parts), Russia (214 parts, both sides of 180°); adversarial: a sliver thinner
  than a pixel, a bow tie touching itself, a polygon smaller than a pixel, duplicate and collinear vertices, edges
  exactly through pixel centres (axis-aligned and tilted), two overlapping parts.
- **Tiles**: per zoom level from one tile holding the shape down to pixels 16 times finer than the file's, tiles
  on the boundary (around a random vertex) and tiles at random places; 256 and 512 pixels.
- **Runs**: Node 24 (`round1.spike.ts`), headless Chromium 1255 on the main thread and in a worker
  (`browser/run.mjs`), LuciadRIA's transformations (`reproject.spike.ts`), and a prototype inside the model on the
  throwaway branch `spike/polygon-mask` (`integration.spike.ts` there).
- Raw tables: `results/round1-node.md`, `results/round1-node-s3c.md` (S3a against S3c, added after the first run;
  `ONLY=… METHODS=S3a-auto,S3c-auto`), `results/round1-chromium.md`, `results/reproject.md`, `results/integration.md`.

## The methods, one line each

| # | Concept | Exact? | Boundary tile, 256², real borders (Norway, Russia) | Hairy 1M vertices | Prepare (1M) | Verdict |
|---|---|---|---|---|---|---|
| S1 | Point in polygon per pixel | yes | 240 ms (1.4k edges) | – | none | **reference only** |
| S1w | Winding number instead of even-odd | **no**: fills holes whose ring winds like the exterior | as S1 | – | none | **drop**: even-odd needs no ring orientation |
| S2 | Scanline, every edge every row | yes | 10–22 ms | 620 ms | none | **drop**: grows with the vertex count |
| S3a | Prepared scanline (edges in y-buckets) | yes | 0.15–0.18 ms | 6.4 ms | 200 ms, 265 MB (K = E/4) | keep as a part |
| **S3c** | **S3a, only the crossings inside the tile sorted** | **yes** | **0.10–0.11 ms** | **5.0 ms** | as S3a | **keep: the best single method** |
| S3b | Active edge table per tile | yes | 0.42–0.50 ms (p95 2.5–5.9) | 36 ms | as S3a | drop: slower than S3c everywhere |
| S4 | Clip rings to the tile (Sutherland–Hodgman), then fill | yes | 0.5–1.2 ms (p95 12–25) | 53 ms | none | drop: cost follows the vertices of every ring that touches the tile |
| S5 | Quadtree in the tile over a grid | **no** on degenerate shapes | 14–40 ms | 26 ms | 290 ms, 304 MB | **drop** |
| S6 | Whole tile inside / outside / edge (grid + exact segment test) | yes (0 wrong in 171 sampled levels) | 0.001–0.003 ms for a uniform tile | – | as S9 | **keep as a part** (read skipping) |
| S7 | Browser canvas: `fill("evenodd")` + `getImageData` | **no**: 99–6,005 pixels per shape differ (anti-aliasing cannot be turned off) | 0.25–0.32 ms (Chromium, CPU canvas) | 8.4 ms | 3–19 ms (path) | **drop**: inexact, slower, absent in Node |
| S8 | Pre-rasterized mask image, nearest | **no**: 34k–555k pixels per shape differ, worse with every zoom | 0.11 ms | 0.11 ms | 275 ms, 16 MB | **drop**: fails exactness by design |
| S9 | Grid point location per pixel | **no** on degenerate shapes (bow tie: 817k pixels; field: 44) | 14–35 ms | 27 ms | 318 ms, 304 MB | **drop** |
| C1 | S6, then S3a only on boundary tiles | yes | as S3a on boundary tiles, ~0 on the others | as S3a | as S3a + grid | keep: the composite to build on (with S3c) |

What the table does not show:

- **Exactness is cheap**: the exact scanline methods (S3a/S3c) are as fast as the inexact image mask (S8), so
  nothing is gained by giving up exactness.
- **Degenerate shapes are where clever methods break.** S9 and S5 locate a pixel by walking from a cell centre;
  when cell centres fall on edges (the bow tie's diagonals, an axis-aligned field), the walk disagrees with the
  ray rule. Making them robust needs exact geometric predicates: not worth it when S3c is faster.
- **Overlapping parts** (`overlap`): even-odd cuts a hole where two parts of a MultiPolygon overlap; the union
  does not. Valid GeoJSON parts do not overlap, real data sometimes does: Round 2 decides between a per-polygon
  union (a small cost) and documenting it.
- **The hairy 1M ring is the one slow case** (5 ms per boundary tile with S3c): every row crosses thousands of
  spikes, most of them outside the tile. Real borders of 15k–36k vertices stay at 0.1–0.3 ms. The preparation's
  memory grows badly for it (265 MB with one bucket per four edges; 20 MB with 4,096 buckets, at 7 ms per tile):
  the bucket count must be bounded by memory, and the clip to the image (R5) removes most vertices first.
- **Uniform tiles are the common case when zoomed in**: at the file's resolution and finer, 77–99% of the tiles of
  a real border are entirely inside or outside (`S6` table in `results/round1-node.md`).

## Chromium (S7 and the worker)

Chromium 159, boundary tiles of 256², median (p95), main thread (`results/round1-chromium.md`):

| shape | S3c | S3a | C1 | S4 (clip) | S7 canvas, CPU | S7 canvas, GPU | S7 pixels ≠ truth |
|---|---|---|---|---|---|---|---|
| field (9 edges) | 0.017 (0.023) | 0.023 | 0.023 | 0.026 | 0.17 | 0.61 | 99 |
| South Africa (2.2k) | 0.041 (0.059) | 0.091 | 0.083 | 0.17 (0.96) | 0.19 | 0.64 | 487 / 1,679 |
| Norway (15.6k) | 0.059 (0.15) | 0.114 | 0.117 | 0.44 (8.7) | 0.25 | 0.83 | 3,110 / 6,005 |
| Russia (36.4k) | 0.037 (0.080) | 0.127 | 0.119 | 0.98 (19.5) | 0.32 | 1.03 | 2,131 / 4,100 |
| hairy ring (1M) | 2.0 (4.4) | 3.0 | 3.1 | 46 (213) | 8.4 (47) | 16 | 21,748 / 34,795 |

- **S3c is faster in Chromium than in Node** (0.04–0.06 ms on real borders), and **the worker gives the same
  numbers as the main thread** for every method.
- **S7, the canvas, is never exact**: anti-aliasing decides edge pixels by coverage, not by the centre, and cannot
  be turned off. Thresholding the alpha at 128 still leaves 99–6,005 pixels per shape wrong. It is also 3–10×
  slower than S3c (a CPU canvas, `willReadFrequently: true`; the GPU canvas pays the read-back, 0.6–1 ms). Building
  the path once and placing it by `setTransform` costs less than rebuilding it per tile; the canvas's float32
  coordinates caused no visible loss on UTM metres (both variants differ from the truth by the same pixels). It is
  also absent in Node, where the tests run. **Drop.**
- Chromium rounds `performance.now()` to 0.1 ms: the browser timings are batches of calls of at least 5 ms.

## Reprojection (R1–R5, with LuciadRIA)

`createTransformation` transforms points and bounds, not shapes: MapEvolution transforms GeoJSON position by
position (`featureWrite.ts`), reporting each failure with a code and a path (`geojson.position-not-transformable`).
The spikes do the same.

| # | Concept | Result | Verdict |
|---|---|---|---|
| R1 | Vertices transformed once, long edges densified | 0.24–0.3 µs per vertex once warmed up (1M vertices: 278 ms with reused points, 284 ms with a new point per vertex as MapEvolution does: no real difference; on small shapes the order of the runs dominates). A hand-drawn 3° × 2° rectangle needs 68–156 added vertices; without them up to 910 pixels per tile are wrong at 10 m, with them 6–59 (those within ¼ pixel of the edge). Natural Earth's short edges need few. | **keep** |
| R2 | Every pixel centre to CRS84 | 17–70 ms per tile | drop |
| R3 | A 17 × 17 grid per tile, interpolated | 2–45 ms per tile (the per-pixel test, not the transforms), 0–28 pixels wrong | drop |
| R4 | What breaks | Russia → UTM 33N: 17,814 of 36,756 vertices cannot be transformed. A ring written 179°E → 181°E (not split at the antimeridian) becomes a band around the world in Mercator, with or without `normalizeWrapAround`. A ring around the pole is degenerate in lon/lat already; a vertex at 90° fails in Mercator. Antarctica → Mercator: 771 failures; → polar stereographic: none. | the failure cases to handle |
| R5 | **Clip the polygon to the image's footprint in the polygon's own reference first, then transform** | No failure left in any case tried; Norway shrinks from 15,817 vertices to 292 for a 110 km tile, Russia to 0 (it is not on the image). Clip: 1–18 ms. | **keep**: it removes most of R4 and most of the vertices |

Remaining from R4, to decide in Round 2: a ring crossing ±180° without being split (refuse it with a code, or split
it), and a polygon that still has vertices the transformation refuses after the clip (refuse the geometry with
the path of the first such position, as MapEvolution does).

## Integration in the model (prototype branch `spike/polygon-mask`)

The polygon band was added inside the model in about 200 lines (`src/polygonBand.ts` and hooks in
`GeoTiffTileSetModel.ts` on the branch): a name that is a polygon is computed at the sample positions instead of
read, for imagery tiles, terrain tiles and the statistics sample.

| # | Question | Result |
|---|---|---|
| I1 | Cost of the band route (Chromium) | `{band: aoi, values: [0]}` adds 0.4 ms per 256² tile to NDVI (0.36 → 0.79 ms) and 0.2 ms to RGB; `where(aoi == 1, …, 0 / 0)` adds nothing measurable. A dedicated flag pass would cost 0.03 ms. |
| I2 | Read skipping (the demo's 8 MiB RGB COG, a field a tenth of its width) | Level 5, 1,024 tiles: **90 requests / 6,080 KiB without skipping, 4 requests / 320 KiB with it**, the same visible pixels. Polygon band: 68 ms for all 1,024 tiles. |
| I3 | Terrain `where(aoi == 1, b1, 0 / 0)` | Every kept height equals the unclipped terrain within one quantisation step (at most 0.97 steps: each terrain tile is quantised over its own range); outside, no data. Nothing invented. |
| I4 | Statistics inside the polygon | The automatic stretch follows the polygon: the whole file 0–0.127, inside 0–0.031 (the expected columns), inverted 0.032–0.127. |
| I5 | Zones (one feature per zone) with a class table | Works; where two features overlap, the later one wins. |
| I6 | Not used | The existing 269 tests pass on the branch; only the frozen-API check fails, as it must (the spike's added methods). |

Learned on the way:

- **The expression language has no `nan` constant** (`0 / 0` works): clipping terrain reads badly. A `nan`
  constant, or a polygon band that is NaN outside for expressions, is a design question.
- **A polygon must exist before a style or height names it**: a terrain height naming `aoi` at create is refused
  ("unknown band"). Where the polygon is declared decides this (the spec, or the style).
- **Terrain heights are fixed at create in 1.x**: changing a polygon used by a terrain height needs either a new
  model (a twin) or a way to replace the height.

## Inputs (not part of the spikes, agreed direction)

GeoJSON only, read as LuciadRIA's `GeoJsonCodec` reads it: CRS84 unless the legacy `crs` member names another
reference (`"EPSG:32633"`, `"urn:ogc:def:crs:EPSG::32633"`), so the application can hand over the same document it
gives LuciadRIA. No WKT in the library: the application converts it.

## Proposed shortlist for Round 2

1. **Candidate A, "S3c alone"**: the prepared scanline with only the in-tile crossings sorted, on every tile.
2. **Candidate B, "C1 with S3c"**: classify the tile first (S6; uniform tiles filled at once and, under a hiding
   rule, not read), S3c only on boundary tiles. The read skipping of I2 needs this classification in any case; the
   question is whether a grid is worth its preparation and memory, or whether the S3c band of the tile (computed
   anyway, 0.07 ms) is enough to decide the skip.
3. **Candidate C, "B with a per-level simplification"**: for coarse levels, the polygon simplified to a fraction of
   that level's pixel (pixels within that fraction of the edge may flip, as with densification), to bound the
   hairy case. Only if Round 2 shows the 5 ms case matters with real data after the clip.

For all three: **reprojection R1 + R5** (clip in the polygon's reference to the image's footprint, transform each
vertex once with reused points, densify to ¼ of the finest pixel), and the **band route** of I1–I5.

Round 2 (per the plan): property tests on thousands of random polygons, the real pipeline in Chromium on a
LuciadRIA map with a scripted flight, memory, Norway 1:10m and the 1M ring, a polygon changed mid-flight, 30
repetitions. Plus the open questions: the bucket count bounded by memory, overlapping parts (union or not), a
`nan` constant, where the polygon is declared, and the antimeridian and untransformable cases.

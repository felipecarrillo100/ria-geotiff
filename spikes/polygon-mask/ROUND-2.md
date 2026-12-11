# Polygon mask, Round 2: the shortlist, rigorously, and on slower hardware

**For:** the ria-geotiff team, to decide whether and how to build the polygon mask. **Status:** research; nothing
in `src/` on `main` changed. **Date:** 2026-12-07. Round 1: `ROUND-1.md`.

## The candidates

| | What it does |
|---|---|
| **A** | The prepared scanline S3c on every tile: edges in horizontal buckets, only the crossings inside the tile sorted, a box test first (a tile outside the polygon's box is outside). The bucket index is bounded by memory. |
| **A∪** | A with a union of polygons: one parity per polygon, so parts of a MultiPolygon that overlap (invalid GeoJSON, found in real data) do not cut holes in each other. |
| **B** | The tile classified first (a grid of the edges, an exact segment test): a tile the boundary does not cross is filled at once; S3c only on boundary tiles. |
| C | B with the polygon simplified for coarse levels. Not built: kept for the case Round 2 would show matters (see "very large polygons"). |

All with the reprojection of Round 1 (R1 + R5): the polygon clipped to the image's footprint in its own reference,
then each vertex transformed once by LuciadRIA, long edges densified to ¼ of the finest pixel. All as a **band**
inside the model (the prototype on the branch `spike/polygon-mask`).

## 1. Correctness: 5,000 random polygons, 21,000 tiles

Every candidate against the truth (pixel centres, union of polygons, even-odd within each), `round2/node.spike.ts`:

| generator (1,000 polygons each) | A | A∪ | B |
|---|---|---|---|
| polygon with 0–3 holes (holes wound either way) | 0 pixels wrong | 0 | 0 |
| multipolygon, 2–12 parts, some with holes (islands) | 0 | 0 | 0 |
| one ring crossing itself | 0 | 0 | 0 |
| **parts that overlap** | 13.6 M pixels wrong (2,148 tiles) | **0** | 13.6 M (2,148) |
| every vertex on a pixel centre, axis-aligned edges, duplicates, holes | 0 | 0 | 0 |

Plus the real countries of Round 1 and Round 2 (South Africa with the Lesotho hole; islands: Norway 120 parts,
Indonesia 264, Chile 163, Fiji 44, Russia 214 on both sides of 180°): 0 pixels wrong.

**Only A∪ is right on overlapping parts.** It costs 15–45% more on multi-part shapes (below), and nothing on a
single polygon (it takes A's path).

## 2. Cost, 30 repetitions (Node 24, Apple M1 Max)

Per 256² tile: the median of 30 repetition medians, and their range (`results/round2-node.md`):

| shape | | prepare ms | index MB | boundary tile ms | random tile ms |
|---|---|---|---|---|---|
| field (9 edges) | A / A∪ / B | 0.0 / 0.0 / 0.0 | 0 | 0.066 / 0.065 / 0.066 | 0.065 / 0.064 / 0.064 |
| South Africa (2.2k, a hole) | A / A∪ / B | 0.1 / 0.1 / 0.3 | 0 / 0 / 0.1 | 0.103 / 0.117 / 0.105 | 0.060 / 0.070 / **0.002** |
| Norway (15.6k, 120 parts) | A / A∪ / B | 0.5 / 0.6 / 1.8 | 0.1 / 0.1 / 0.7 | 0.168 / 0.214 / 0.174 | 0.058 / 0.090 / **0.002** |
| Russia (36.4k, 214 parts) | A / A∪ / B | 3.7 / 3.8 / 7.1 | 0.6 / 0.6 / 1.9 | 0.159 / 0.221 / 0.157 | 0.098 / 0.161 / **0.003** |
| Indonesia (19.6k, 264 parts) | A / A∪ / B | 2.2 / 2.2 / 3.7 | 0.4 / 0.4 / 1.1 | 0.173 / 0.250 / 0.174 | 0.160 / 0.234 / **0.008** |
| Chile (17.2k, 163 parts) | A / A∪ / B | 1.1 / 1.1 / 2.5 | 0.2 / 0.2 / 0.8 | 0.160 / 0.218 / 0.162 | 0.109 / 0.154 / **0.002** |
| hairy ring (1M) | A / A∪ / B | 93 / 95 / **833** | 20 / 20 / 46 | 6.5 / 6.5 / 7.9 | 4.8 / 4.9 / 4.8 |

The repetitions agree to within ±10% (worst ranges: 0.149–0.173 ms for Russia, A). Today's style step on the same
tile costs 0.4–1.1 ms (Round 1): with A∪ the polygon adds 6–60% to it on a boundary tile, 5–40% on the others (less with the box test, for tiles outside the polygon's box).

**B against A**: the same on boundary tiles; on tiles the boundary does not cross it saves 0.06–0.15 ms per tile,
for 2–9× the preparation and memory (833 ms and 46 MB on the hairy ring). Whether that saving shows in a real
flight is in section 3.

**The memory bound** (A, hairy ring): 4 MiB → 32 buckets, 46 ms a tile (too few); 16 MiB → 12 MB, 7.4 ms; 64 MiB →
36 MB, 5.8 ms; 256 MiB → 134 MB, 5.1 ms. A bound of 16–32 MiB loses little; real borders need under 1 MB.

## 3. On a LuciadRIA map, and on slower hardware

A page with a LuciadRIA `WebGLMap` (Web Mercator, headless Chromium 159 with the GPU through Metal) and the model
of the prototype branch: **LuciadRIA asks for the tiles itself** (`flight/` on the branch). Each flight: the whole
image, zooms towards the polygon's boundary down to the file's finest level, ten pans along the boundary there;
with a polygon, then the polygon changed (Switzerland → Italy, the field moved). Two images of the demo: the 8 MiB
Zermatt RGB COG (the RGB fast path without a polygon) and the 53 MiB Zermatt DEM drawn in pseudocolour (the
general path). Three polygons: a field a tenth of the image wide, **Switzerland** (Natural Earth 1:10m, 749
vertices; the clip keeps 22), and the hairy 1M ring over the image (the clip keeps all of it). 90 flights; medians
of 2–3 repetitions (`results/round2-flight.md`).

At full speed (×1), A∪'s predecessor A (the prototype has no union yet; the polygons here have one part each, so
A∪ takes A's path):

| image | polygon | flight s | requests / KiB | polygon ms, whole flight | tiles not read | polygon changed: to idle ms | peak heap MB |
|---|---|---|---|---|---|---|---|
| RGB 8 MiB | none | 0.6 | 15 / 1,176 | – | – | – | 181 |
| RGB 8 MiB | field | **0.3** | 7 / 600 | 10 | 84 | 20 | 129 |
| RGB 8 MiB | Switzerland | **0.3** | 3 / 192 | 28 | 26 | 24 | 219 * |
| RGB 8 MiB | hairy 1M | 1.0 | 3 / 192 | 786 | 1 | 1,046 | 516 * |
| DEM 53 MiB | none | 0.4 | 43 / 5,251 | – | – | – | 131 |
| DEM 53 MiB | field | **0.3** | 17 / 2,112 | 12 | 84 | 26 | 104 |
| DEM 53 MiB | Switzerland | **0.3** | 7 / 960 | 37 | 26 | 27 | 179 * |
| DEM 53 MiB | hairy 1M | 0.9 | 7 / 960 | 788 | 1 | 1,034 | 476 * |

\* The heap includes the GeoJSON as the page holds it: the 13 MB Natural Earth file parsed, or the 1M-vertex
ring's arrays. That is the application's document, not the index (0.0 MB for Switzerland, 51 MB for the ring).

- **With a real polygon the flight is faster than without one**: the tiles the polygon hides are not read (7
  requests instead of 15, 17 instead of 43), and that saves more than the polygon costs (10–37 ms over a whole
  flight).
- **Changing the polygon mid-flight** costs 20–27 ms to idle at full speed: no visible stall.
- **B against A in the flight**: B spends less in the polygon band on Switzerland (20 against 28 ms; 69 against
  124 at ×4; 184 against 282 at ×10) but the flights take the same time: the band is not what the flight waits for.
- **The hairy 1M ring is the one bad case**: about 1 s preparing it on the main thread (one long task: the page is
  frozen), then 5–7 ms of band per boundary tile, the tiles queueing behind each other (a median tile 30 ms instead
  of 3–8). The one long task of about 60 ms with Switzerland at ×1 comes in the first step, with or without B, and
  not with the field: most likely the garbage collection of the parsed 13 MB file (the page's, not the method's).

## 4. The open questions of Round 1

| Question | Finding | Proposal |
|---|---|---|
| Overlapping parts: union or even-odd? | Even-odd cuts holes (13.6 M wrong pixels in the property test); the union costs 15–45% on multi-part shapes, nothing on one polygon | **Union** (A∪) |
| The bucket count | One per four edges, halved until the index fits a memory budget | Budget **16–32 MiB** |
| A ring not split at ±180° | Rule: a longitude beyond ±180°, or an edge jumping more than 180°. On all 4,293 rings of Natural Earth's 258 countries (Russia and Fiji included): 0 flagged. It catches both malformed forms (179° → 181°, and 179° → −179° meant across 180°) | **Refuse** with a code and the ring's path (the application splits it, as RFC 7946 asks); splitting it ourselves is possible later |
| Vertices the transformation refuses | After the clip to the image (R5) none were left in any case tried | **Refuse** the geometry with the path of the first such position, as MapEvolution does (`geojson.position-not-transformable`) |
| A `nan` constant | `0 / 0` works but reads badly in a terrain height | A design decision for the implementation plan |
| Where the polygon is declared | It must exist before a style or a terrain height names it | A design decision for the implementation plan |

## 5. Hardware availability

What the method needs: plain JavaScript (typed arrays, `sort`). No WebGL, WebGPU, OffscreenCanvas,
SharedArrayBuffer, WebAssembly or worker is required. It runs wherever LuciadRIA runs, and in Node (the tests). It
runs in a worker as fast as on the main thread (Round 1), should the library move tile work to workers later.

**What was available**: one machine (Apple M1 Max, 10 cores, 32 GB, macOS 26.5) and one browser (Chromium 159;
no Firefox or WebKit is installed for Playwright). Slower devices are **emulated** with Chromium's CPU throttling:
×4 is what Lighthouse uses to emulate a mid-range phone on a desktop, ×10 roughly a low-end phone. The emulation
slows JavaScript only: not the GPU, the memory bandwidth, the network, or thermal throttling. The numbers are an
indication, to be confirmed on real devices.

| CPU | image | polygon | flight s | long tasks (> 50 ms) | longest task ms | polygon ms, whole flight | prepare ms | polygon changed: to idle ms (longest task) |
|---|---|---|---|---|---|---|---|---|
| ×1 | RGB | none | 0.6 | 0 | 0 | – | – | – |
| ×1 | RGB | field | 0.3 | 0 | 0 | 10 | 1.7 | 20 (0) |
| ×1 | RGB | Switzerland | 0.3 | 1 | 63 | 28 | 2.7 | 24 (0) |
| ×1 | RGB | hairy 1M | 1.0 | 10 | 1,100 | 786 | 974 | 1,046 (1,022) |
| ×4 | RGB | none | 2.0 | 4 | 129 | – | – | – |
| ×4 | RGB | field | 1.0 | 3 | 157 | 39 | 6.8 | 47 (0) |
| ×4 | RGB | Switzerland | 1.0 | 7 | 116 | 124 | 12 | 65 (0) |
| ×4 | RGB | hairy 1M | 3.9 | 22 | 4,418 | 3,212 | 3,937 | 4,343 (4,168) |
| ×4 | DEM | none | 1.1 | 1 | 130 | – | – | – |
| ×4 | DEM | field | 0.9 | 2 | 164 | 35 | 6.5 | 43 (0) |
| ×4 | DEM | Switzerland | 0.8 | 1 | 139 | 110 | 10 | 59 (0) |
| ×10 | RGB | none | 5.4 | 45 | 349 | – | – | – |
| ×10 | RGB | field | 2.8 | 20 | 422 | 105 | 22 | 139 (73) |
| ×10 | RGB | Switzerland | 2.4 | 19 | 274 | 282 | 29 | 145 (87) |
| ×10 | DEM | none | 3.0 | 5 | 351 | – | – | – |
| ×10 | DEM | field | 2.7 | 11 | 414 | 101 | 18 | 108 (56) |
| ×10 | DEM | Switzerland | 2.1 | 17 | 341 | 286 | 28 | 156 (80) |

(The hairy ring was not flown at ×10: at ×4 it already takes 4 s to prepare.)

- **Ordinary polygons are feasible on every emulated device.** At ×4 and ×10 the flights with a field or
  Switzerland are as fast as or faster than without a polygon (×10, RGB: 2.4–2.8 s against 5.4 s), because the reads
  saved outweigh the band. The polygon costs 35–286 ms over a whole flight. The long tasks exist without a polygon
  too (decoding, LuciadRIA's drawing); with one, the longest grows by at most 0.1 s at ×10 (422 against 349 ms, RGB),
  within the noise of two repetitions.
- **Changing the polygon** stays under 0.16 s to idle even at ×10, its longest task under 0.1 s.
- **Very large polygons are not feasible on the main thread of a slow device**: the 1M-vertex ring freezes the page
  for 1 s at full speed, 4 s at ×4 (10 s expected at ×10). This is the limit to settle in the implementation:
  prepare in a worker or in slices, and/or a documented size above which the application simplifies first.
- **Availability**: nothing in the method depends on the device's GPU or on browser features beyond plain
  JavaScript, so it runs on every browser and device LuciadRIA supports. Its cost scales with the CPU, as the rest
  of the library's tile work does.

## 6. The proposal "the polygon as a band", evaluated

The proposal (from the review of Round 1): turn the polygon into a band, 1 inside and 0 outside, and let the mask
rules that exist apply it. Round 1 adopted it to integrate the prototype; it was a proposal to evaluate, and the
verdict is **against it, for a mask**:

| | Band route (a float band, an existing `values`/`range` rule) | Dedicated mask step (flags, alpha set to 0) |
|---|---|---|
| The polygon test (A∪) | 0.07–0.25 ms a 256² tile | the same |
| Applying its result (I1, Chromium) | +0.2 ms (RGB) to +0.4 ms (NDVI) | +0.03 ms |
| The polygon's cost, in total | about 0.3–0.65 ms a tile | about 0.1–0.28 ms: 2–3× lower |
| Memory per tile | a 256 KB float array | 64 KB of flags |
| The 8-bit RGB fast path | lost (any mask rule turns it off) | kept |
| Inside the library | hidden band names in the band lookup, the compile keys, the cache | a few lines in rendering and statistics |

The saving per tile is modest against reading and decoding a tile (several ms); the stronger reasons are the
fast path and the simpler inside. A band would also give terrain, expressions and zones, which are not part of the
feature. 1.3.0 implements the mask rule `{geometry}` with the dedicated step: no band exists, nothing of it is
visible. The fast path's gain is measured on the implementation (`results/round2-fastpath.md`).

## 7. The winner

**A∪ wins**: the prepared scanline S3c, with a union of polygons and a box test, on every tile; no grid (B), no
simplification (C). The flights confirmed it: B's lower band time on uniform tiles does not shorten any flight.

Why:

- **Exact everywhere**, the only candidate that is: holes, islands, self-crossing rings, vertices on pixel
  centres, and overlapping parts (5,000 random polygons, 21,000 tiles, 0 pixels wrong; the real countries too).
- **Cheap**: 0.07–0.25 ms per boundary tile on real borders, 0.06–0.23 ms on the others (Node; faster in
  Chromium), against 0.4–1.1 ms for today's style step. Stable over 30 repetitions (±10%).
- **Simple**: one index (y-buckets), bounded by memory; no second structure. B saves 0.06–0.15 ms on uniform tiles
  for 2–9× the preparation and memory; C gives up exactness for little on real data.
- **Read skipping does not need B**: A computes the tile's band anyway (0.07 ms), and "all hidden" on it decides the
  skip: 90 → 4 requests on the demo's COG (Round 1, I2).
- **Free when unused**: no polygon, no band, no code run.

With it, as the implementation would have it:

1. **GeoJSON only** (Polygon, MultiPolygon, Feature, FeatureCollection), CRS84 unless the legacy `crs` member says
   otherwise, as LuciadRIA's `GeoJsonCodec`.
2. **Clip, then transform** (R5 + R1): the polygon clipped to the image's footprint in its own reference, each
   vertex transformed once by LuciadRIA, long edges densified to ¼ of the finest pixel.
3. **Refused with a code and a path**: a ring not split at ±180°, and a vertex the transformation refuses after
   the clip.
4. **The index bounded at 16–32 MiB.**
5. **A dedicated mask step** (section 6): the mask rule `{geometry}` in a style, its flags combined with the
   other rules; no band.

Limits to state (and to settle in the implementation plan):

- **Very large polygons**: a 1M-vertex polygon that the clip does not reduce costs about 1 s to prepare on the main
  thread (a frozen page) and 5–7 ms per boundary tile. Real borders after the clip are far smaller (Switzerland on
  the Zermatt image: 22 of 749 vertices). Options: prepare off the main thread or in slices, a documented size
  above which the application simplifies first, or both.
- **Settled for 1.3.0**: the polygon is a mask rule in the style (`{geometry}`, with `invert`), added and removed
  with `setStyle`; a polygon prepared once is reused (the same object, or an equal copy). Not in 1.3.0: terrain
  clipping (a terrain model has no style), zones, a `nan` constant.

## 8. On the implementation (branch `polygon-mask`, 1.3.0)

The Round 2 flight re-run on the implementation, with the rule `{geometry}` in the style
(`flight/run.mjs`, `results/round2-fastpath.md`; medians of 2–3 flights):

| CPU | image | variant | flight s | tile median ms | requests / KiB | setStyle with the rule ms | longest task ms |
|---|---|---|---|---|---|---|---|
| ×1 | RGB 8 MiB | no polygon | 0.56 | 4.1 | 15 / 1,176 | – | 0 |
| ×1 | RGB 8 MiB | field | 0.29 | 1.1 | 7 / 600 | 6 | 0 |
| ×1 | RGB 8 MiB | Switzerland | 0.19 | 1.1 | 3 / 192 | 13 | 62 * |
| ×1 | RGB 8 MiB | hairy 1M | 0.23 | 1.0 | 3 / 192 | 425 | 98 |
| ×1 | DEM 53 MiB | field | 0.26 | 1.1 | 17 / 2,112 | 3 | 0 |
| ×4 | RGB 8 MiB | no polygon | 2.08 | 16.3 | 15 / 1,176 | – | 138 |
| ×4 | RGB 8 MiB | field | 1.00 | 3.9 | 7 / 600 | 25 | 162 |
| ×4 | RGB 8 MiB | Switzerland | 0.56 | 4.0 | 3 / 192 | 53 | 103 |
| ×4 | DEM 53 MiB | Switzerland | 0.51 | 3.6 | 7 / 960 | 16 | 118 |

\* in the first step, as in Round 2, with and without a polygon of that file (most likely the page's garbage
collection of the parsed 13 MB Natural Earth file).

- **Against the prototype**: the same requests; flights as fast or faster (Switzerland at ×4: 0.56 s against 1.0 s).
- **The slices work**: the 1M-vertex polygon is prepared in 425 ms at ×1 with no task longer than 98 ms; the
  prototype froze the page for about 1 s in one task.
- **What the RGB fast path is worth** (the measurement section 6 lacked): forcing it off with a rule that hides
  nothing makes the median tile 6.0 ms instead of 4.1 at ×1 (19.5 against 16.3 at ×4) without a polygon, and the
  flight with a field 35% longer at ×4 (1.35 s against 1.00 s). The band route would have lost it.
- **Changing the polygon** with `setStyle`: 16–30 ms to idle at ×1, 35–62 ms at ×4.

**After an API review** (before release): the polygon rule is compiled with the other mask rules, in one step,
as a mask that tests positions (no separate preparation step); an edited polygon is seen (reuse by content only:
an unchanged 1M-vertex polygon costs 89 ms per `setStyle` to validate and hash, in slices); world and polar
polygons are taken; a latitude beyond ±90° and an inner `crs` naming another reference are refused; an unknown `crs`
is a `StyleError` at its path; the codes follow MapEvolution's `geojson.*`; a superseded `setStyle` stops preparing.

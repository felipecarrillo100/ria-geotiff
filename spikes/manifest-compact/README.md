# Compact manifests: analysis and spike

**For:** the ria-geotiff team, to decide the rules of `toManifest(model, {compact: true})` (1.2.0).
**Status:** spike, then implemented on the branch `manifest-compact` (1.2.0; see "On the implementation").
**Date:** 2026-12-08.

## The question

MapEvolution's user finds the exported manifest too verbose when nothing needs saying. Which values of
`toManifest`'s output can a compact manifest leave out, for every kind of model, with the model still recovered
exactly from it?

## How it was tested (`compact.spike.ts`, raw table in `RESULTS.md`)

22 cases: RGB, gray, a palette file, GDAL band names, a scaled band, terrain (default, defaults given, other
options, a mosaic), an RGB mosaic, a two-file stack (default style, an expression, the ndvi preset, roles),
a subset of bands out of order, a time series (last and first period shown), values given equal to the file's,
a lazy source, a style changed and put back, a style edited, a twin. Files from `test/fixtures` and
`make-data.sh` (GDAL), served over HTTP.

For each case, every candidate value was removed **alone** from the full manifest, the manifest reopened, and
the model compared with the full manifest's model: the full manifest it writes, `getBands()`, the periods, the
style or terrain, and the pixels of up to 36 tiles of the first and last levels (terrain: the heights). Then all the
removals that held, **together**, the same comparison, and the reopened compact model's full manifest compared
with the original's.

## Results

**Every case is recovered from its compact manifest**: the same model and pixels, and the reopened model writes the
identical full manifest (21 of 22 cases; the palette case could not be opened at all, see the bug below).

| Case | Full → compact bytes | Compact manifest |
|---|---|---|
| Plain RGB, gray, GDAL band names, a scaled band | 225–315 → 100–110 | `{sources: [{url}]}` |
| Terrain, default | 167 → 127 | `{sources: [{url}], terrain: true}` |
| Terrain, other options | 184 → 155 | `terrain: {tileSize: 32, noDataHeight: 0}` (height left out) |
| Terrain mosaic, RGB mosaic | 292–373 → 173–216 | `{sources: [{url}, {url}], combine: "mosaic"}` (+ `terrain: true`) |
| Stack, default style | 327 → 180 | the sources with their names, no style |
| Stack with the ndvi preset | **1,372 → 195** | `style: "ndvi"` |
| Stack with an expression | 326 → 284 | the style kept (it is not a default) |
| Time series, last period shown | 405 → 239 | no `period` |
| Time series, first period shown | 405 → 258 | `period` kept |
| Style edited, twin | 213–271 → 182–240 | the style kept, the bands left out |
| Subset of bands, out of order | 273 → 273 | nothing to leave out |

What held, and what did not:

| Value | Holds when | Did not hold |
|---|---|---|
| A source's `bands` | its names came from the file (no `bands` given): colour samples, GDAL descriptions, `b1..bN` | names given (a stack: every file is `b1`), a subset, an order; one source of a mosaic alone (all together hold) |
| A source's `scale`, `offset`, and `defaults` made of them | copied by the full manifest from the file's own metadata | — |
| `style` | it equals the default style of the period shown (also after a restyle put back) | an expression, an edited style, a twin's style |
| `style` → a preset id | it equals a ready-made style (`presetStyle(id)`) | — |
| `terrain` → `true` | height, tile size and nodata height are the defaults | other options: then only `height` is left out (one band) |
| `period` | it is the last (the default) | another period shown |
| Fields inside a style | **never**: `autoStyle` writes only fields that matter (removing any changes the style or is refused) | every one |
| A given `nodata`, `reference`, `tileSize`, `combine` equal to what would be found | the **model** is the same, but these were the application's own words | — |

## Fragility: what a compact manifest depends on

| The file changes | Full manifest | Compact manifest |
|---|---|---|
| GDAL band descriptions removed | opens, bands still `Jan, Feb, Mar…` (named by position) | opens, bands now `b1, b2, b3…`, default style follows |
| nodata changed (−9999 → −1) | follows the file | follows the file (neither writes a file's nodata) |

The full manifest names bands by position, so it survives a file whose descriptions change; a compact one takes
the file's names as they are then. A compact manifest also takes this library's defaults (the default style,
the presets, the terrain tile size) as they are in the version that opens it.

## Proposal: the rules of `compact: true`

1. **Bands**: a source opened without `bands` has none written.
2. **Scale and offset**: written only when given (not copied from the file's metadata); `defaults` follow.
3. **Style**: none when it equals the default style of the period shown; a preset's id when it equals a preset;
   otherwise in full.
4. **Terrain**: `true` when every option is the default; otherwise only what differs (`height` left out with one band).
5. **Period**: none when it is the last.
6. **Kept**: what the application gave (`nodata`, `reference`, `tileSize`, `combine`, band names, `lazy`) even
   when equal to what would be found: the same model either way, and it is the application's statement (a given
   `nodata` or `reference` still holds if the file changes; `combine` is also checked).
7. **No rule inside a style**: nothing there to leave out.

Documented: compact for saving a layer in an application; full for sharing or archiving, or when the files may
change.

## On the implementation

The rules were accepted (rule 2 also covers the resampling a palette file gives) and implemented in
`toManifest(model, {compact: true})`. The spike re-run against it (`RESULTS.md`, last column): the library's
compact manifest equals the spike's in every case but one, by design: the spike removes a given scale and offset
equal to the file's, the library keeps what the application gave (rule 6). With the palette fix, the palette file
opens: 8,317 bytes in full (its colour table), 103 compact.

Two things the implementation needed that the spike did not show, both found by `test/compact.test.ts`:

- **The default style follows the band order.** Bands given out of file order (`Mar`, `Jan`) get a default style
  on the first (`Mar`), but a manifest lists them in file order (`Jan`, `Mar`), and opened without a style picks
  `Jan`. So the style is left out only when the manifest lists the bands in the model's order.
- **The default style is the one of the period shown**, computed from the files and bands opened at creation (as
  opening the manifest on that period finds it), not the one of the creation period: otherwise a model shown on
  another period wrote its style, and the model restored from it (created on that period) did not: the same
  model, but not the same compact manifest twice.

The demonstration (`test/compact.test.ts`, 41 tests): 35 kinds of model and ways to reach one (every case here,
plus terrain expressions, scaled Int16 point data, `bandDescriptions` on a file's own names, `defaults`, a period
there and back, `withPeriod` and `withStyle` twins, a lazy source opened by a style, a style given in another key
order, a model opened from a manifest and from a compact one). For each: the compact manifest is valid; opened,
it gives the same model as the full manifest (the full manifest it writes, `getBands()`, periods, style or terrain,
and the pixels or heights of up to 36 tiles of two levels); and the restored model writes the same compact
manifest. The full manifests are byte-identical to 1.1.2's in the 21 cases 1.1.2 can open.

## Found on the way: palette files fail to open by URL (a bug in 1.1.x)

`create({url})` of a palette GeoTIFF throws `Field 'ColorMap' (320) is deferred. Use loadValue() to load it
asynchronously.` geotiff.js 3 (3.0.5) defers the `ColorMap` tag (it is not one of its eager tags; here even for a 3 KB file), and
`colorMapOf` (`src/tiff.ts:68`) reads it synchronously. No test had a palette file. It failed by URL and from a
`Blob`, COG or not. Fixed in 1.2.0 (the tag loaded when the file opens; `test/palette.test.ts`), and this spike's
palette case re-run.

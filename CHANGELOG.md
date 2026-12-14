# Changelog

## 1.4.1 (2026-12-14)

Tests and a fixture only: nothing under `src/` changed, and the API is the same as in 1.4.0.

- **The band vocabulary is pinned.** `test/fixtures/band-vocabulary.json` is written by the tests of stac-finder (the band
  roles it can emit: the EO common names, and the roles it infers from a centre wavelength) and only read here. A new test
  checks that `BAND_ROLES` lists every role in it; stac-finder's own test checks the other direction, that it emits no
  role missing from the file. A role added on either side now fails a build, not a user's map (once stac-finder wrote
  `SCL` where a style said `scl`). The file is refreshed by copying it from stac-finder.

## 1.4.0 (2026-12-13)

Additions, and one preset that is now offered where it was not: code written for 1.3 works unchanged. From the reports of
MapEvolution (requests 5, NDRE role names, and the stac-finder request 14).

- **NDRE is offered on the catalogs that have a red-edge band.** The preset asked for a band called `rededge1`, a name
  no catalog gives as a role, so it was offered only where the asset key happened to be `rededge1` (Earth Search). It
  now asks for the role `rededge071` (Sentinel-2 B05) and `presetsFor` also accepts `rededge1` and a catalog's single
  `rededge` band for it (and `rededge2`, `rededge3` for `rededge075`, `rededge078`). A name of the model always comes
  first. NIR stays `nir` (B08).
- **`presetsFor` says what it replaced.** A preset whose names the model has under other names comes back as a copy
  whose `style` already names the model's bands, with `substituted: [{wanted, used, kind}]` (`kind` is `"equivalent"` or
  `"case"`). A single `rededge` band may be centred elsewhere than B05, and the catalog may not say where: an
  application can tell its user. Presets that needed no substitution are the same shared objects as before.
  New exported type `PresetSubstitution`.
- **`presetStyle(id, mask?, bands?)`** takes the model (or its names) as an optional third argument, and `setStyle`
  and `withStyle` pass the model when given a preset id, so `setStyle("ndre")` finds Earth Search's `rededge1`.
- **Letter case is the last resort when a style names a band.** When no band answers to a name exactly (name, alias or
  role), the one band that differs only in case does: a style's `scl` finds Planetary Computer's `SCL`, and
  `presetsFor` offers the `scl` preset for it. Nothing is guessed when several bands differ only in case.
- The presets' module comment no longer calls `rededge1..3` common names (they are Earth Search asset keys).

## 1.3.0 (2026-12-11)

Additions only: code written for 1.2 works unchanged.

- **Polygon masks: `{geometry}` in a style's `mask`.** A GeoJSON Polygon, MultiPolygon, or a Feature or
  FeatureCollection of those: the pixels outside it are hidden; with `invert`, those inside it. It combines with the
  other mask rules, is plain JSON (saved with the style, manifests included), and is added, changed or removed with
  `setStyle` like any mask rule (an edited polygon is seen; a call overtaken by a newer one stops preparing). CRS84
  unless a legacy `crs` member on the outer object names another reference, as LuciadRIA's `GeoJsonCodec` reads it;
  the image may be in any reference. A pixel is in or out by its centre; holes cut out, islands and overlapping
  parts add up; world and polar polygons are taken. Hidden pixels are left out of the statistics, so an automatic
  stretch follows the polygon; tiles a polygon hides entirely are not read; the RGB fast path is kept. Large
  polygons are prepared in slices, without freezing the page; a polygon outside the image is said on the console.
  New types `GeoJsonArea` (and its parts); new error codes, named as MapEvolution names them: `geojson.invalid`,
  `geojson.antimeridian`, `geojson.position-not-transformable`, `geojson.crs-unknown` and `geojson.crs-conflict`
  (on a `StyleError`, whose constructor takes an optional code), and `style.unsupported` when the toolkit's
  `compileStyle` is given a polygon rule. Studied in `spikes/polygon-mask/`.

## 1.2.0 (2026-12-08)

Additions only: code written for 1.1 works unchanged.

- **Compact manifests: `toManifest(model, {compact: true})`** (`ManifestDetails`) leaves out what opening the
  manifest finds again: the bands a file names, a file's scale, offset and resampling, the default style (or a
  ready-made style's id), the default terrain options (`terrain: true`), the last period. What the application
  gave is always written, and the model opens the same, pixels included. A plain COG is `{type, version,
  sources: [{url}]}`; a palette file's manifest goes from 8 KB to 103 bytes. The full manifest stays the default,
  unchanged. Asked for by MapEvolution.

### Fixed

- **Palette files open.** A GeoTIFF with a colour table (a class per pixel, the `ColorMap` tag) could not be
  opened since 1.0.0 (`Field 'ColorMap' (320) is deferred`): geotiff.js 3 loads that tag on demand, and it was read
  synchronously. It is now loaded when the file opens; the default style is the file's table, as documented.

## 1.1.2 (2026-12-07)

- **`identifySource` no longer misreads a manifest the second time behind a server that compresses partial
  answers.** Such a server (the npm `serve`) counts the range in uncompressed bytes, against HTTP; once the browser
  had the file in its cache, it answered the probe cut at the compressed size, and on another origin the page cannot
  see that (`Content-Range` is not exposed). The probes of `identifySource` and `probeCog` are no longer answered
  from the browser cache (`cache: "no-store"`), JSON from a partial answer that does not parse is read once more
  with a plain GET (which also covers a proxy or CDN in between), and a GeoTIFF header shorter than the answer
  says is reported as cut instead of misread. Found by MapEvolution.

## 1.1.1 (2026-12-06)

- **Overviews the COG probe did not reach are no longer reported as missing.** When a file's directories are spread
  through it (each after its image data), `probeCog` and `identifySource` stop after their second read; they
  reported "no overviews" even when the file had them further on. The reason now says "overviews not found in the
  first N KiB read". The info (`infoFromURL`, `infoFromFile`, `getModelInfo`) and `BandLocation.isCog`, which read
  every directory, report the overviews the file has (`cog.checks.overviews`, `cog.overviewCount`), in agreement
  with `tileMatrix`. `isCog` stays false for such a file (its header is not first). Found by MapEvolution.

## 1.1.0 (2026-12-06)

Additions only: code written for 1.0 works unchanged. COGs are read as before.

### Know a file before opening it

- **`GeoTiffTileSetModel.infoFromFile(file, {prj, limits, tileSize})`**: the info of a local GeoTIFF (a `File` or
  any `Blob`), read in slices, as `infoFromURL` reads a URL.
- **The info reports facts for the application to decide on** (in `infoFromURL`, `infoFromFile` and
  `getModelInfo`): `projection` (`epsg` as the file declares it; `wkt`, the text of a `.prj` as it is; `geoKeys`
  of a projection without a code; nothing resolved or checked against LuciadRIA), `view` (`"ok"`,
  `"zoomed-in-only"` with `coarsestResolution`, or `"too-large"`, with problem codes `view.zoomed-in-only` and
  `view.too-large`), `cog`, `fileSize`, `rangeRequests`, `extent`, `compression`, `colour`, `fileBands` (name, data
  type, no-data, scale, offset, unit, statistics), and `tileMatrix` with each image's `resolution` (now also in
  `getModelInfo`). `infoFromURL` takes `limits` and `tileSize` for the verdict.

### Large files that are not COGs cannot exhaust the browser

- **A read costs what it decodes.** `limits.readSize` now counts the blocks a read touches, whole, and the array
  it returns. Before, only the window's pixels were counted: a small window over a strip of thousands of rows
  decoded the whole strip, over the limit. For a file without overviews the zoomed-out read now counts its blocks
  too, so it is refused at about half the image size it was before (about 6,500 × 6,500 pixels of RGB with the
  default 256 MiB). COGs read small blocks: their reads are unchanged.
- **`limits.memory`** (MiB, default 512): the reads in flight together decode at most this much; a read waits its
  turn while the others hold the rest, and one read alone always runs. A COG's reads never wait.
- **`cache.blockBytes`** (MiB, default 128): decoded blocks are also evicted by bytes.
- **The 8-bit fast path** (RGB without styling) had no size check and ran outside the read queue: it has both.

## 1.0.0 (2026-12-06)

The versions before 1.0.0 were for fine-tuning: the API changed from one 0.x version to the next, and each change
is listed here. The published 0.0.x versions are the earlier, different API.

### With stac-finder 1.0.0 (2026-12-06)

- **`runtime.signers` is a read-only list** (`readonly UrlSigner[]`): stac-finder's `DEFAULT_SIGNERS` is frozen
  now, and goes in as it is. A list of your own is accepted as before.
- **The hand-off is pinned on both sides.** `test/fixtures/cog-specs.json` holds specs written by
  `cogSources` of stac-finder 1.0.0 (the same file is in stac-finder's tests, which write it). This library's
  tests check that each is a spec the model and the manifest schema accept, and open one of them. The library
  still imports nothing of stac-finder.
- **The STAC demo runs on stac-finder 1.0.0** (from npm, `^1.0.0`): its calls use the new names; its
  screens are the same.

### The 1.0 API (2026-12-06)

The API is frozen from 1.0.0: no breaking change before 2.0.0. Every old name and its new place is in
[`docs/migration-0.x.md`](docs/migration-0.x.md). Old option names are not aliased: each is refused with a
`RangeError` that names the new one.

- **`GeoTiffTileSetModel.create(options)` is `create(spec, runtime?)`.** The spec says what the data is, in plain
  JSON: exactly one of `url`, `file`, `sources`, `manifest` (enforced by the types), plus `bands` for one file,
  `defaults`, `bandDescriptions`, `combine`, `period`, `style`, `terrain`, `reference`, `tileSize`. The runtime
  says how to run it: `credentials`, `requestHeaders`, `requestParameters`, `access`, `signers`, `rewriteUrl`,
  `resolveReference`, `resolve`, `onRequest`, `onProgress`, `onReadError`, `pool`, `cache`, `limits`, `signal`.
- **Terrain is `terrain: true`**, or `terrain: {height, tileSize, noDataHeight}`.
  `dataType: RasterDataType.ELEVATION` and `elevation` are gone; no LuciadRIA enum import is needed.
- **Tuning is grouped.** `cacheSize` → `cache.tiles`, `byteCacheSize` → `cache.bytes`, `decodedBlocks` →
  `cache.blocks`, `maxConcurrentReads` → `limits.concurrentReads`, `maxReadSize` → `limits.readSize`,
  `statisticsSize` → `limits.statisticsSize`. New: `limits.concurrentOpens` (was a fixed 8) and `signal`, an
  `AbortSignal` that gives up creating a model.
- **`reference` in the spec is an identifier** (`"EPSG:32633"`), no longer a LuciadRIA object.
- **A list of sources is always plain JSON.** On a source, `sign` is a signer id only (a signing function goes
  in `runtime.signers`, as `{id, matches, sign, signs?}`) and `access` is `"none"` only (a function that decides
  per request goes in `runtime.access`). A source may still carry its own `credentials`, `requestHeaders` and
  `requestParameters`.
- **Said once.** New `defaults` (`nodata`, `resampling`, `scale`, `offset`, `crsName`, `sign`, `access`, `lazy`
  for every source that does not say otherwise) and `bandDescriptions` (what a band name means: role, aliases,
  title, unit, wavelength, dataType, scale, offset, statistics).
- **`combine: "bands" | "mosaic" | "time"`**, optional, states what the sources are to each other. A list that is
  something else is refused, with what was found.
- **Unknown fields are refused by name**, in the spec, its sources and the runtime, before any request.
- **The model.** `asElevation()` → `toTerrain(options?)`; the imagery twin of a terrain model is
  `toImagery(style)` (`withStyle` stays for imagery); `isElevation` → `isTerrain`; `getElevation()` →
  `getTerrain()`; `getSource()` → `model.spec`, the spec of the model as it is now (`toManifest(model, details)`
  is that spec plus the manifest envelope). `setStyle` and `setPeriod` resolve to `"applied"` or `"superseded"`.
  `create` returns the type `GeoTiffTerrainModel` for a spec with `terrain` and `GeoTiffImageryModel` otherwise:
  both are the one class, and the types make the members that do not apply uncallable at compile time.
  `infoFromURL` is unchanged.
- **Short forms of a style.** `setStyle`, `withStyle`, `toImagery` and the spec's `style` accept a preset id
  (`"ndvi"`, `"true-color"`); a pseudocolor `colorMap` accepts a ramp name (`colorMap: "rdylgn"`).
- **Classes are not blended.** A file with a colour table, a band a style draws with a class table, and a band a
  mask tests by `values` or `bits` are read with nearest neighbour without being told. `resampling` on the source
  overrides.
- **A colour image names its own bands** `red`, `green`, `blue` (and `alpha` when the file declares it). GDAL
  band descriptions still win; otherwise `b1`..`bN`.
- **Errors have one shape.** Every error is a `RiaGeoTiffError` with `code`, `params`, `problems` and the
  standard `cause` (the error underneath). `GeoTiffModelError.cause` as a text is gone, and so is
  `originalError`: test `error.code` (`"file.load-failed"`, `"reference.unknown"`, `"file.bounds-missing"`,
  `"elevation.invalid-band"`, `"read.failed"`, `"read.too-large"`, `"reference.mismatch"`). A manifest that
  cannot be fetched or parsed is a `ManifestError` with code `"manifest.fetch-failed"` (params `status`),
  `"manifest.not-json"`, `"manifest.too-large"` or `"manifest.invalid"`. Wrong arguments stay `RangeError`.
- **Entry points.** `ria-geotiff` (frozen); `ria-geotiff/presets` and `ria-geotiff/ramps` (frozen, may grow);
  new `ria-geotiff/toolkit` (documented, may change in a minor release), which now holds the expression parser
  and compiler, the colour-map builders, the statistics helpers, `compileStyle`, `legendOf` and
  `DEFAULT_ELEVATION_TILE_SIZE`. Deep imports `ria-geotiff/lib/*` are no longer exported.
- **Manifests** (`ria-geotiff/stack`, version 1) are a spec in JSON with an envelope. New fields: `defaults`,
  `bandDescriptions`, `combine`, `terrain`, and a preset id as `style`. No longer part of the format, each
  refused with a message that says what to write instead: `dataType`, `elevation`, `cacheSize`, `byteCacheSize`,
  `decodedBlocks`, `statisticsSize`, `credentials`.
- **LuciadRIA.** The peer range stays `>=2024.1`: tested with LuciadRIA 2026.1; type-checked against 2024.1.0,
  2025.0.0 and 2026.0.0. `HttpAccessOptions` is the library's own type with LuciadRIA's three names.
- **stac-finder (optional).** `cogSources(items, options)` returns `{spec, from, bands, periods, reference,
  elevation, notes, skipped}`; `spec` goes straight into `create`. Its option `access` is `"none"` (default) or
  `"application"`.
- **Stability policy** in the README: what is frozen, how additions arrive, that `code` and `params` of errors
  are the contract, and that a deprecated member keeps working for the rest of the major version and warns once
  on the console.
- **Documents.** The README, the developer guide (with "Choose your recipe" and "Coming from
  `WMTSTileSetModel`") and the manifest specification describe the new API; `docs/migration-0.x.md` is new.

Added before publication, from the review of stac-finder (the contract between the two libraries):

- **`nodata: "nan"`** on a source and in `defaults`: NaN as JSON can hold it. `model.spec` and manifests write
  it, so a saved spec keeps a no-data value of NaN (as JSON it used to become `null`, which means "no no-data
  value").
- **An `access` hook may return a promise**: a token that has to be renewed is awaited before the request.
- **A manifest lists files by http or https URLs**: a source URL of another scheme (`javascript:`, `data:`,
  `file:`) written in a manifest is refused before any request. URLs given in code, and what the runtime's
  `resolve` returns, are not restricted.
- Not changed: a source without `access: "none"` still receives the runtime's credentials on its own origin.
  A list of discovered URLs says `defaults: {access: "none"}`, as stac-finder's `cogSources` does.

### After the API review: what comes from outside is not trusted (2026-12-06)

From the external review of the library (`docs/api-review.md`). No name, option or manifest field changes.

- **A source that names a signer (`sign: "id"`) is signed only when that signer says the URL is its own**
  (`matches(url)`); otherwise the model is refused. Before, the name alone was enough, so a manifest could send the
  application's signer, and its token, to any host. A signer that takes no URL unprompted and is used by name
  says which URLs it signs for in the new, optional **`UrlSigner.signs(url)`** (default: `matches`).
- **An expression tree given ready-made to `compileExpression` is checked against the grammar** like text and
  arrays are: unknown operators, functions and kinds are refused before anything is generated. Names that every
  object has (`constructor`, `toString`) are no longer taken for functions or operators.
- **A value too large to store is no data.** `exp(100)` was painted with the top colour; it is now transparent,
  as the documentation said.
- **Messages about redirects no longer show the query of the URL**, where a signed URL holds its token.
- **Manifests:** numbers must be finite, within bounds, and whole where that is meant; a manifest read from a URL
  or a file may be 32 MiB at most and a larger answer is cancelled; a `.prj` 256 KiB.
- A colour longer than 80 characters is not a colour (a very long one could stall the page).

### After the API review: reads (2026-12-06)

- **An imagery mosaic reads, for a tile, only the files under it.** Every file of the model was asked, and each one
  outside the tile answered with arrays of "no data" as large as the tile. A mosaic of 768 tiles opened as
  imagery: memory after the first view 2,416 MB before, 641 MB after (one run each; opening 48.7 s and 11.5 s,
  first view 7.4 s and 3.9 s, on a network that varies).
- **Whether a failed read is tried again is decided by what happened to its requests**, not by the text of the
  error: no answer, or 408, 425, 429 or 5xx. An error of a damaged file whose message holds "503" or "timeout" is
  no longer waited on for a minute. 403 and 404 are not tried again.
- **A second outage of the same file is reported again**: what was reported about requests that did not get
  through is forgotten when the file reads.
- `setPeriod` on terrain: the last call wins, as for imagery.
- An exception thrown by the host's tile callback is written to the console with the tile, and no longer becomes
  an unhandled rejection.
- `REFERENCE_MISMATCH` carries `params.references`: the numbers of the sources in each reference.

### After the API review: typings, examples, documents (2026-12-06)

- **The examples in the comments of the sources are type-checked** with the README and the guide
  (`test/docs.test.ts`). Two were stale and are corrected: the `create` example (`bands` as a map) and the class
  example (`bands: "red"`).
- `@internal` members (`build`, `readRetryDelays`) are no longer in the published typings (`stripInternal`).
- The library type-checks against LuciadRIA 2025.0.20 as well as 2026.1.2; the peer range stays `>=2024.1`
  (2024 releases were not available to check).
- What the documents say about expressions is what happens: parsed by a fixed grammar, then compiled.
- The notes in `docs/history/` are marked as historical.

### After the API review: the claims that had not been re-checked (2026-12-06)

Each was first shown by a test that failed (`test/claims.test.ts`).

- **`==` and `!=` in expressions, and `values` in a mask rule, compare as the band stores its values** (32 bits):
  `b == 0.1` was never true, and a mask on 0.1 hid nothing.
- **A stretch that says nothing usable is refused** with a `StyleError`: an unknown type (`"percentil"`), `low`
  above `high`, an empty or backwards range. Before, the layer was drawn in one colour without a word.
- **A channel with both `band` and `expression` is refused**; the expression used to be dropped silently.
- **A `StyleError` for an expression keeps the character position** (`position`, `params.position`).
- **The legend of a ramp with a gamma** gives the value drawn at each stop; the gamma no longer reduces the ramp
  to 256 steps.
- **`toManifest` keeps a scale and offset that a band states for itself**, and no longer writes the first band's
  for the whole source.
- Request headers given as a `Headers` object are kept (the `Range` was lost).
- `identifySource`: an error thrown by the application's `rewriteUrl` or signer is reported as that, not as CORS.
- The interpreter used under a strict Content Security Policy no longer allocates per pixel (not benchmarked).
- Documentation: the mask rule's two paragraphs about no-data pixels agree (they are hidden); what `sign` must
  tolerate (called at the same time for many sources, and again for the same URL); HTTP 416 is no longer called
  "the file is empty" outright.
- Not changed: a same-origin redirect of a request with headers is refused in browsers (COR-7): browsers hide
  the target of such a redirect, and the guide says so. A server that ignores `Range` makes a COG probe read up
  to the bytes it needs (COR-13); band names with spaces or dashes (COR-15) cannot exist, names are identifiers.

### Mosaics that hold together (2026-11-29)

Found by flying over complete grids of 225 to 4,096 terrain tiles (`spikes/terrain-grid-15x15/`).

- **Opening files by area is removed.** `extent` and `resolution` on a source, and with them a `lazy` tile opened
  "when the map needs its area", are gone from the API, the manifest format and the schema; a source or a manifest
  that still has them is refused with a message that says what to do. LuciadRIA's first request is the coarsest
  tile, which covers the whole mosaic: every file was opened anyway, and one file that failed to open made that
  tile fail, after which LuciadRIA asked for nothing more. `lazy` stays what it was first: for the files of bands
  that no style reads yet.
- **A request that does not get through is no longer shown as "no data".** The read is tried again after 0.5, 2, 5,
  10, 20 and 30 s; the tile waits and is delivered whole. It is reported once as a `GeoTiffReadError` with the new
  `recovery: "retry"`. Only when the requests fail through every try is the area no data (`"nodata"`). A damaged
  file is handled as before (a finer image, else no data) and is not tried again.
- **The reads of a tile run 24 at a time** (`maxConcurrentReads`). A coarse tile of a mosaic of 4,096 files started
  thousands of requests at once; the browser refused 30,690 of them, and their areas were delivered as no data.
  With the limit: no refused request, and a fifth of the traffic.
- **`onProgress`** on `GeoTiffTileSetModel.create`: files opened, of how many.

### Demo 2 is a STAC explorer that shows what you select (2026-11-29)

- **`demo/stac.html` rebuilt around discovery:** the URL of any STAC server, the collections that match an area,
  a period, formats and a text, the items of a collection by search criteria, each with its footprint on the map.
  Items are selected in the list or on the map (click, Shift-click, a box); there is one selection, LuciadRIA's
  own, shown by both. **Show on map** turns the selected items into one layer, a mosaic or a time series.
- **Select all N found** loads every page of the search first: a mosaic made of the first 500 items of a larger
  answer had holes, which showed as walls in terrain. The dialog warns when the selection is smaller than what the
  search found.
- The six ready scenes are an **Examples** menu in the top bar; each runs the normal steps and stops at the dialog.
- Opening a mosaic of many files shows its progress. Text is 14 px, 12.5 px for secondary lines, in both demos.
- New dev dependencies of the demo: `@mui/x-date-pickers`, `dayjs`.

### Demo 2: from a STAC catalog to a model (2026-11-27)

- **`demo/stac.html`:** connect to a catalog, choose a collection, pick items in the map view (the best scene, a
  mosaic, one per month or year) with stac-finder, then `cogSources(items)` and
  `GeoTiffTileSetModel.create({sources, signers})`. The list of sources is shown as JSON. Six ready scenes:
  Sentinel-2 on Earth Search (one scene, and a monthly series) and on the Planetary Computer (signed), Landsat,
  NAIP, swissALTI3D as terrain. Everything after the hand-off is the code of Demo 1.

### A new demo: the library alone, in React and MUI (2026-11-27)

- **Demo 1, `demo/cog.html`:** a COG viewer that knows no catalog. One box for any URL or file (`identifySource`),
  several URLs as a mosaic or as bands, terrain, a gallery of manifests (`demo/public/scenes`), a style editor
  (presets found by role, bands, expressions, ramps, stretches, JSON), legend and histograms, a band table, the
  values at a click, a time slider (`setPeriod`), a swipe against a twin (`withStyle`, `withPeriod`), the model as
  a manifest, and a request log. `demo/README.md` says which file shows what.
- The Shoelace studio and Chart.js are gone; React, MUI and MUI X Charts are dev dependencies of the demo only.
  The demo is type-checked again by `npm run typecheck`.
- `getLegend()` titles a legend as the style writes its bands (`red`), not with the band of the period shown that
  the name means.

### Documentation for the new API (2026-11-27)

- **Developer guide** rewritten around what a developer does: a quick start that grows one option at a time (one
  file, named bands and a style, several files, terrain, time, a manifest), then sources (every field, lazy
  sources), bands (name, role, alias, description), time series, manifests, recipes (protected storage, signed
  URLs, a slider), errors with their codes, performance and troubleshooting. The STAC client chapters are gone.
- **A closing, optional chapter, "Working with STAC catalogs"**: building the list of sources by hand from a STAC
  item, with any STAC library, or with `stac-finder` (`cogSources`), which ria-geotiff does not depend on.
- **README** and **manifest specification** (`docs/manifest.md`) follow: band descriptions, `period`, `lazy`,
  `extent`, `access`, `sign` by id; no STAC block.
- **`test/docs.test.ts`**: every TypeScript snippet of the README, the guide and the manifest specification is
  type-checked against the sources, and every manifest example is validated, so the code a developer copies works.

### The model opens files; finding them is the application's choice (2026-11-27)

Breaking, before the first release of this API. The library no longer contains a STAC client: a model opens a list
of files and never knows where the list came from. Use any catalog library, or your own code, to build the list.

- **Removed:** the entry point `ria-geotiff/stac` (client, selection, CQL2, asset helpers), `create({stac})`, a
  manifest's `stac` block, `ModelSource.items`, `plan`, `found` and `periods` (see `getPeriods()`), the access kinds
  `"stac-api"` and `"stac-asset"`, and the dependency on `ogc-cql2`. `create({stac})` is refused with a message
  that says to pass `sources`; a manifest with a `stac` block is refused with the problem code
  `manifest.stac-unsupported`.
- **`identifySource`** reports JSON that is not a manifest as `{kind: "json", document}`, untouched, for the
  application to hand to the code that knows it. The `stac-*` kinds are gone.
- **One optional way to build the list:** `cogSources(items)` of [`stac-finder`](https://github.com/felipecarrillo100/stac-finder)
  (`stac-finder/cog`) turns STAC items into `sources`. It is not a dependency, and only the STAC demo uses it:
  `npm run check:no-stac` fails the build if the library or its tests ever import a catalog library.
  `test/handoff.test.ts` runs items → sources → model with a source list written by hand.
- **`create` with lazy sources:** the default style is made of the bands opened at once; a style given to `create`
  that reads bands of lazy sources opens them.
- **Fixed:** a band whose files are all lazy by area (`lazy` with `extent`) had no statistics ("Unknown band") and
  failed tiles outside its files. Now one of its files is opened for the statistics, and a place none of its files
  covers has no data. `getValuesAt(x, y, {bands})` gives `NaN` for such a band there.
- The manifest schema requires `sources`; its `$defs/input` is `$defs/source`.
- `docs/api-design.md`, `api-friction.md` and `review-findings.md` are history: moved to `docs/history/`.
- The demo is being rebuilt (React and MUI, without the STAC studio): until it lands it is not part of
  `npm run typecheck`.

### Sources that open when needed, access, signing, declared statistics, error codes (2026-11-27)

- **Lazy sources.** `lazy: true` on a source (it needs `bands`) keeps the file closed until it is needed: when a
  style, a twin or `getValuesAt` first reads one of its bands. Its bands are known from the start
  (`getBandNames`, `describeBands` with `opened: false`). At least one source must open at once.
- **Lazy by area.** A lazy source that also says its `extent` (`[minX, minY, maxX, maxY]` in the model's
  reference, with `resolution` when known) is a tile of a mosaic that is opened when the map first needs data in
  that area: a mosaic of hundreds of files starts with one request per file it shows, not per file it has.
- **`access` on a source.** `"none"`: the model's `credentials`, `requestHeaders` and `requestParameters` are
  never sent to it (a URL found in a catalog); or a hook for that file alone.
- **`sign` by id.** `sign: "planetary-computer"` names one of the `signers` by its `id`, so a source stays plain
  JSON; a function is still accepted. `signers` has **no default** any more: pass the ones the data needs. The
  type is `UrlSigner` (`{id?, matches(url), sign(url)}`). A source that names a signer the model was not given is
  refused.
- **Declared statistics.** A band description's `statistics` (`minimum`, `maximum`, optional `mean`, `stddev`,
  `histogram`, of the raw values) gives the first stretch without reading pixels; `getStatistics()` marks them
  `declared: true` until `computeStatistics()` reads the data. `statisticsFromSummary(summary, scale, offset)`.
- **Error codes.** Every `RiaGeoTiffError` has a stable `code` and `params` beside its English message, and so
  has every problem: `style.invalid` (`path`), `expression.invalid` (`position`), `colormap.invalid` (`path`),
  `manifest.invalid`, `file.load-failed`, `file.bounds-missing`, `reference.unknown` (`identifier`),
  `reference.mismatch`, `elevation.invalid-band` (`pixelFormat`), `read.failed` (`url`, `image`, `recovery`),
  `read.too-large`. `toJSON()` includes them.
- Manifests and the JSON schema carry `lazy`, `extent`, `resolution`, `access: "none"`, `sign` (any signer id) and
  band `statistics`; `toManifest` also writes the lazy sources that were never opened.

### Sources and bands, described once (2026-11-27)

Breaking, before the first release of this API. The option `inputs` is now `sources` (and the types `BandInput`,
`ManifestInput`, `ResolvedInput` are `GeoTiffSource`, `ManifestSource`, `ResolvedSource`): a source is a file.

- **Band descriptions.** A source's `bands` is a list: a name for each band in file order
  (`["red", "green", "blue", "nir"]`), or descriptions (`BandDescription`): `name`, `band` (which band of the file,
  from 1), `role`, `aliases`, `title`, `unit`, `wavelength`, `dataType`, `scale`, `offset`. `bands` on `create`
  describes the one file of `url` or `file`.
- **Name, role, alias.** A style names a band by its name, one of its aliases or its role (`red`, `nir`, ...), so a
  style written by meaning works whatever the bands are called. `model.resolveBand(name)` says what a name finds
  and how; `model.getRoles()`; `presetsFor(model)`. Two bands of one period cannot claim one role or alias.
- **Time is a dimension.** A source's `period` (`"2024-07"`) makes its bands those of that period. The model shows
  one period: `getPeriods()`, `period`, `setPeriod(p)` (the style stays, its names now mean that period's bands)
  and `withPeriod(p)` (a twin, for a swipe of two dates). An expression names a period itself with
  `name@period` (`nir@2024_07 - nir@2018_07`, see `periodId`). `getValuesAt` gives the current period by name and
  the others as `name@period`.
- `model.describeBands()`: every band once, with its description, its periods and whether it is open: a band table.
  `BandInfo` gains `period`, `role`, `aliases`, `title`, `unit`, `wavelength` and `dataType` (what the description
  declares, else what the file holds).
- **Simpler defaults.** Without `bands`, a file's bands are its GDAL band descriptions, else `b1`…`bN`, whatever
  the other sources are. Sources without `bands` that hold the same bands are therefore one mosaic.
- **Removed:** the per-model `bands: {red: "f1_b3"}` map and its location codes (say `band` in a description);
  `bands` as a bare string (write `["red"]`); `null` entries (a band not listed does not exist); the names
  `f1_b1`, `f2_b1` for unnamed files. A wrong band list is refused with the place of the problem and what is
  accepted.
- Manifests and the JSON schema carry the same descriptions, `period` on a source and on the manifest; a manifest
  with a `bands` map is refused.

A new model engine and API: streamed Cloud Optimized GeoTIFFs as imagery styled with band math, or as terrain, from
one file, several files, mosaics, STAC items or a manifest. Compared with 0.0.3, the last release on npm.

### Migrating from 0.0.x

| 0.0.x | 0.1.0 |
|---|---|
| `createFromURL(url, {credentials, requestHeaders, requestParameters, reference, dataType})` | `GeoTiffTileSetModel.create({url, credentials, requestHeaders, requestParameters, reference, dataType})` |
| `nodata: -9999` | `GeoTiffTileSetModel.create({sources: [{url, nodata: -9999}]})` |
| `gradient: {colorMap, range}` | `style: {render: {type: "pseudocolor", band: "b1", stretch: [range.min, range.max], colorMap: {stops: colorMap.map((s) => ({position: s.level, color: s.color}))}}}` |
| `bandMapping: {rgb: true, red: 3, green: 2, blue: 1}` | `style: {render: {type: "rgb", red: "b4", green: "b3", blue: "b2", stretch: [0, 255]}}` (bands are 1-based) |
| `setGradient`, `setBandMapping` / `getGradient`, `getBandMapping` | `model.setStyle(style)` / `model.getStyle()` |
| `setNodata` / `getNodata` | `nodata` per input when the model is created |
| `infoFromURL`, `getModelInfo` | Unchanged |

See the developer guide, "Migrating from 0.0.x", for the full table.

### Added
- Band naming (evidence: the band naming spike of ria-stac (`spikes/BAND-NAMING.md`), nine real collections): names stay roles first (EO
  common name when unique, else the asset key), which keeps styles portable across catalogs. New:
  - Keys lose the item's id before naming (`stableAssetKey`): swisstopo's per-tile keys
    (`swissalti3d_2019_2598-1198_0.5_2056_5728.tif`) gave every tile its own band; now the tiles of a mosaic share
    one band per resolution (SWISSIMAGE: 6 tiles, 2 bands instead of 12).
  - Aliases (`nameBands`, `resolveBandName`): each band also answers to its asset key, band name and common name, so a
    style naming `B04` or `OLI_B4` finds `red`; resolving through an alias is reported. A common name several bands
    share (`rededge`) is no alias.
  - Each name says where it comes from (`BandNameSource`).
  - A multiband band whose name a single-band asset already has gets the asset key as a prefix (Planetary
    Computer's `visual` gives `visual_red`, not a second `red`).
  - The rule is in `naming.ts`, identical in ria-stac and ria-geotiff, tested by both on the shared fixtures of real
    items `test/fixtures/band-naming.json`.
- STAC 1.1 band inheritance in `assetBands(asset, item?)` (fields on the asset itself, then the item), as in
  ria-stac.
- `maxReadSize` (MiB, default 256): no read decodes more than this. A GeoTIFF without overviews is read at full
  resolution even zoomed out, so a large one could decode all of it at once and crash the browser tab; such a read
  is now skipped, its area shown as no data and reported as a `GeoTiffReadError` whose `originalError` has the new
  cause `READ_TOO_LARGE`, and the data appears once zoomed in. `GeoTiffTileSetModelInfo.zoomedOutBytes` says
  beforehand what the zoomed-out view would decode; the studio warns when it is over the limit.
- **Static catalog searches skip what lies outside the area**: a child whose declared extent misses the area is not
  followed, and the new `StacClientOptions.crawl.linkBbox` lets an application give the extent of a link without
  reading it, so a catalog that names its parts after their tiles (GEM-15: `p30_m120`, `wm112s36`) is searched by
  reading only the tiles of the area. `StacProgress.pruned` counts what was left unread. Before, every item was
  read in catalog order up to `maxScanned`, so an area far down the catalog was found late or not at all.
- **`SELECT_MAX_ITEMS`**: the default `StacSelection.maxItems`, now 400 items (was 300, written out in three
  places). `maxItems` must be a whole number from 1 to 1000 (new `SELECT_MAX_ITEMS_LIMIT`): `check` reports
  another value as an error, and `select` rejects. The studio's step 2 gains **Maximum items** beside Find items (any whole number from 1 to 1000, − and + step
  by 200, 400 at first), which also sets how many
  items "All items found" lists (was 50).
- **Collection filter in two steps**: `findCollections` and `collections` send the bbox and the period to a server
  that declares STAC Collection Search (`/collections?bbox=…&datetime=…&limit=1000`, new `COLLECTION_PAGE_SIZE`,
  asked again without `limit` on a 400), then apply every test in the browser to what it returns, so a server that
  ignores a parameter gives the same list; without Collection Search, or when the request fails, the full list is
  filtered in the browser. Such a server also lists all its collections in pages of 1000. `q` stays in the browser (servers search words: "sent" finds nothing there). New
  `CollectionFilter` with `regional` (drop whole-world extents, new `isGlobalBbox`), `server` (default true) and
  `onServer` (new `ServerCollectionSearch`: what was sent, how many came back, or why it failed). A date-only end
  of the period means the end of that day. `CollectionSummary.description` is new. The studio's step 1 gains
  **Hide global collections** and **Data from** / **Data to** (empty: any period), and its search box looks in
  keywords and descriptions too.
- **CQL2 on the server, split by what it declares**: a search sends the server the parts of its filter (`where`,
  `maxCloud`, `filter`, split at the top-level `AND`) that `ogc-cql2`'s `validate` accepts against the server's CQL2
  classes (new `capabilities.filter.conformance`, older class names read as CQL2 1.0) and the collection's
  queryables (new `client.queryablesSchema(id)`), and tests the rest in the browser. New `SearchPlan.serverFilter`
  and `clientFilter`, degradations `filter-split` and `filter-refused` (a 400 on the filter falls back to the next
  encoding), `splitFilter` and `StacSelection.filter`. Before, a filter went to the server whole or not at all.
- **Live tests** (`npm run test:live`, not part of `verify`): Planetary Computer, Copernicus Data Space, USGS
  LandsatLook, Digital Earth Africa and the eoAPI demo filter on the server and must return the items the browser
  finds with the same filter.
- **CQL2 with [`ogc-cql2`](https://www.npmjs.com/package/ogc-cql2)** (a new dependency): client-side filtering and
  CQL2-text writing follow OGC 21-065r2 in full (arrays, temporal functions, `casei`, arithmetic…), instead of a
  small in-house subset. New `cql2Predicate(filter)` compiles a filter once for many items; `evaluateCql2` and
  `toCql2Text` keep their signatures and throw `Cql2Error` for an invalid filter (`BETWEEN` on dates, for example,
  which CQL2 does not allow: use `T_INTERSECTS` with timestamps).
- **Item filtering by asset format**: `StacSelection.formats` (`["COG"]`, `["GeoTIFF"]` or both, the default),
  tested with the CQL2 filter `formatsFilter(formats)`, `A_OVERLAPS(asset_formats, (...))`, on the derived property
  `asset_formats`; `itemFormats(item)` lists an item's asset formats. The studio's Formats filter now selects items,
  not only collections.
- **`identifySource(urlOrBlob, options)`**: what a URL or file is (GeoTIFF, manifest, STAC item, item collection,
  collection, static catalog, STAC API, or unknown with a reason), with one range request; the document read is
  returned, and a GeoTIFF comes with `cog`, its COG analysis from the same bytes. **`probeCog(urlOrBlob, options)`**:
  whether a GeoTIFF is a COG, from its header only; `infoFromURL` and `getModelInfo` report the same `isCog`.
- **One error shape**: every library error extends `RiaGeoTiffError`, with `problems` (`RiaGeoTiffProblem`:
  `{path, severity, message}`, also returned by `validateManifest` and `StacClient.check`), `details()` and `toJSON()`.
- **`assetFormat(asset)`**: an asset's display format (`"COG"`, `"GeoTIFF"`, `"GeoTIFF (zipped)"`, `"INTERLIS
  (zipped)"`, `"GeoPackage"`, `"CSV"`, ...) and whether a model can open it, for lists that show every asset and grey
  out the rest. **`StacClient.sampleItem(collection)`**: one item through the items endpoint (not a search, much
  faster on some servers), to see what a collection holds when it declares no `item_assets`.
  **`elevationHint(collection)`**: whether a collection looks like elevation (keywords, title, description, asset
  keys; not vegetation height or relief shading), with the evidence, since STAC has no field for it.
- **`GeoTiffSource.crsName`** (`"EPSG:2056"`): the reference of a file that declares no EPSG code; STAC sources set it
  from `proj:code` / `proj:epsg`, and manifests keep it.
- **`StacClient.connect(collectionUrl)`**: the client of the collection's API (its `root` link, when it has item
  search; otherwise the collection is crawled as a static catalog), with `collectionId` set.
- **`select(selection, {signal, onProgress})`** and `search(request, {signal, onProgress})`: aborting stops the
  requests (the promise rejects with the signal's reason); `StacProgress` per page. `select` lists every item found in
  `candidates` (`StacCandidate`: picked or why not, coverage of the area, period); when nothing is left, its
  `problems` say which rule excluded how many items.
- **Choosing items in a user interface**: `itemKey(item)` (`collection/id`, the key for rows and features),
  `itemFootprints(items)` (GeoJSON with those keys), `selectionToRequest(selection)` (the search `select` sends),
  `collections({area, include})`, and `bboxesIntersect` exported.
- **Static catalogs survive broken links**: unreadable documents are skipped and listed in `client.crawlProblems`
  (`crawl.onError: "throw"` rejects instead).
- **OGC API - Features servers without item search** are searched through each collection's `items` endpoint;
  `capabilities.search` (`"item-search"`, `"collection-items"`, `"crawl"`, `"none"`) says how, and
  `identifySource` reports the same value on `stac-catalog`.
- **`onRequest`** on `create`, `identifySource`, `probeCog`, `readManifest` and `StacClient`: every request as a
  `RiaGeoTiffRequest` (URL without secrets, kind, method, range, status, time).
- Empty searches name the requirement tested in the browser that excluded the items (`StacSearch.rejected`);
  `CollectionSummary.bandNaming` replaces `describesRoles`; `BandLocation.isCog` per input.
- **Model lifecycle**: `model.isElevation`, `model.dispose()` (caches shared with twins go with the last one), and
  `CreateModelOptions.resolveReference(identifier)` giving the WKT of references LuciadRIA does not know.
- **STAC models have every band of their items**: `create` opens only the assets its style reads, and `setStyle`,
  `withStyle` and `asElevation` open the assets of the bands they read first (once, shared with twins).
- **Static STAC catalogs** in `StacClient`: `capabilities.staticCatalog`, collections and items found by crawling
  links (`crawl` limits), searches filtered in the browser; relative asset hrefs resolve against the item's URL.
- **`GeoTiffTileSetModel.create(options)`**, the one factory, with exactly one source: `url`, `file` (`Blob`,
  `ArrayBuffer` or `GeoTIFF`), `sources`, `stac` or `manifest`. It never throws synchronously. Files do not need to
  be COGs.
- **Named bands from one or more files** at different resolutions, resampled (bilinear or nearest) onto one tile
  quadtree, with a decoded tile cache shared by concurrent reads. Band names default to GDAL band descriptions, else
  `b1`…`bN`; `bands: {red: "f1_b3", nir: "f2_b1"}` names them by location.
- **Styles** (`BandStyle`, `setStyle`, `getStyle`, `withStyle`): `rgb` and `pseudocolor` renders over bands or
  expressions, a `custom` render, `mask` rules, stretches (fixed, percentile, standard deviations, min/max) from
  statistics of the whole extent, gamma and saturation, legends (`getLegend`), validation with `StyleError` paths.
  A new style re-renders from the cache without requests when its bands are cached.
- **Expressions**: TiTiler-style strings (`(nir - red) / (nir + red)`, `where()`, `clamp()`, ...) or JSON arrays,
  parsed by a whitelisted grammar (no `eval`), compiled, with a CSP-safe interpreter fallback.
- **Colour maps as data**: ramps (stops over the stretch, smooth or stepped), class tables, colour functions, and
  helpers (`resolveRamp`, `sampleRamp`, `reverseRamp`, `rampFromColors`, `rampFromValues`, `cssGradient`,
  `parseColor`, `formatColor`, `GREY_RAMP`).
- **Elevation**: `dataType: RasterDataType.ELEVATION` serves one band, or `elevation.height` naming a band or an
  expression over several, as LuciadRIA terrain in LuciadFusion's LTS layout: a quadtree of 64 x 64 point samples
  spanning each tile edge to edge, encoded as LuciadElev0 PNG (16-bit + `biNy` chunk, 0.4 m steps), interpolated
  (bilinear, nodata aware) from the most suitable image. GDAL scale/offset is applied; missing data uses
  LuciadFusion's nodata marker (or `elevation.noDataHeight`). Options: `elevation.tileSize`, `elevation.noDataHeight`.
- **Mosaics**: the same band name in several sources is one band; the first input with data at a pixel wins, the
  extent is the union. One elevation model over many COGs, seamless across file borders (LuciadRIA shows only one
  elevation layer at a time). All sources must share the reference (`REFERENCE_MISMATCH` otherwise).
- **Twins**: `withStyle(style)` (imagery) and `asElevation(elevation?)` (terrain) share files, downloads, decoded
  blocks and decoded tiles.
- Inspection and diagnostics: `getValuesAt`, `computeStatistics(bounds?)`, `requestStatistics`, `getBands`,
  `getBandNames`, `getSource`, `getElevation`, `getPerformance`; `getModelInfo().canBeElevation`.
- **Read error reporting**: problems reading data while serving tiles are reported as `GeoTiffReadError` (cause
  `READ_FAILED`, with `url`, `fileIndex`, `image`, `recovery`, `originalError`) to `addReadErrorListener` /
  `options.onReadError`, once per file and image, else logged with `console.warn`. A failing overview falls back to
  a more detailed image; a file that cannot be read is shown as no data while the other files still show.
- **Manifests**: the create options as a versioned JSON file (`"type": "ria-geotiff/stack"`, `"version": 1`) with a
  JSON Schema: `readManifest`, `validateManifest`, `toManifest`.
- **`ria-geotiff/stac`**: a STAC API client for browsers (`StacClient`: capabilities, collections, checks,
  selection, search plans per server with verification and fallback, paging), asset resolution and signing
  (`AssetSigner`, Planetary Computer), and STAC sources for `GeoTiffTileSetModel.create({stac: ...})` (items of one
  period are a mosaic, several periods a time series). STAC 1.0 and 1.1 band metadata.
- Optional entry points `ria-geotiff/ramps` and `ria-geotiff/presets` (composites, indices, class styles, cloud
  masks), built with the public API.
- **Protected data**: `credentials`, `requestHeaders`, `requestParameters` (LuciadRIA's `HttpRequestOptions`) in
  `GeoTiffTileSetModel.create`, per input, in `StacClient.connect`, and as model properties (token renewal without
  re-reading). They go only to the origin of a URL the application gave for them; redirects to another origin are
  refused; an `access` hook (and STAC `assetAccess`) overrides the rule. They are never written to manifests or shown
  in messages.
- `GeoTiffModelError` class (with `cause`, `identifier`, `pixelFormat`, `originalError`) and causes
  `INVALIDELEVATION` and `REFERENCE_MISMATCH`.
- Package entry point `ria-geotiff` (deep imports under `ria-geotiff/lib/` keep working).
- Developer guide (`docs/developer-guide.md`), manifest specification (`docs/manifest.md`),
  `scripts/elevation-to-cog.sh`, unit tests (Vitest) with generated COG fixtures, and a `demo/` LuciadRIA app with a
  remote-sensing studio (`demo/studio.html`).

### Changed
- Tiles are always RGBA; single-band, multiband, 16-bit, float, YCbCr/CIELab/CMYK and masked images are rendered
  correctly (0.0.3 garbled single-band and multiband images without nodata, showed JPEG/YCbCr in grey, truncated
  strip images to 8 bits and ignored `gradient.range` for float data). RGB nodata needs all bands to match, as in
  GDAL.
- Tile errors are reported through `onError` instead of being thrown or left pending.
- `@luciad/ria` is a peer dependency (`>=2024.1`) and is never bundled.
- geotiff.js 3 (`~3.0.5`), always read with `blockSize: 65536`: since 3.0.4, `fromUrl()` no longer wraps remote
  files in its blocked source unless `blockSize` is passed (geotiff.js #516), and every read becomes its own small
  range request, which in browsers ends in refused streams and corrupt reads. A unit test guards it. Move to
  geotiff.js 3.1.0 once it is published on npm (see README, "geotiff.js version").
- ES module package (`"type": "module"`), strict TypeScript, declarations with source maps. The decoder worker pool
  is created on first use, in browsers only.
- The license field is MIT, matching the LICENSE file.
- Studio: STAC has its own tab, with a STAC endpoint URL box and a Try menu of endpoints; the stepper (collection,
  requirements, items, show on map) moved there from Add a layer, which keeps files, URLs and manifests. Each tab
  hands the other what it does not handle. The code is split into `demo/src/studio/stac.ts` and `shared.ts`.

### Fixed
- Studio: Show on map as terrain failed on items with several height assets of one resolution, such as GEM-15's
  DSM and DTM (both 15 m): the choice took the first asset, the 5-band DSM, and the model asked which band holds
  the heights. The Heights from choice now lists each such asset, single-band ones first (GEM-15: the DTM), and a
  multi-band asset gives its first band, as its label says.
- `StacClient.select` asks for pages of `SELECT_PAGE_SIZE` (1000) items instead of 100, and when a page after the
  first fails (Planetary Computer's `alos-dem` answers 504 after 15 s on every page past the first) it picks among
  the items already read, with `interrupted` and a `"search"` warning, instead of failing.
- `coverArea` no longer skips small items that each cover less than `minGain` of the area (1° tiles over a wide
  view were all skipped, so a best-covering pick returned nothing); only slivers, mostly covered already, are.
- `credentials: true` sends credentials cross-origin (`include`); `requestParameters` are applied.
- `infoFromURL` stores the CRS found in a `.prj` file.
- Files without an EPSG code reported the reference `EPSG:undefined`; they now fail with `BoundsMissing` (pass
  `options.reference`).
- GeoTIFF tie points with a raster offset and `PixelIsPoint` files are georeferenced correctly.
- COGs with a user-defined projection (GeoKey 32767, the name only in a citation) opened from STAC failed with
  `BoundsMissing`, although the asset declares `proj:epsg` (swisstopo's `ch.agroscope.*` collections). New
  `GeoTiffSource.crsName` (`"EPSG:2056"`) is used when the file declares no EPSG reference, before the `.prj` lookup;
  STAC sources set it from `proj:code` / `proj:epsg` of the asset, else the item, and manifests keep it. The
  `BoundsMissing` message now names `crsName`.
- `StacClient.select` counted items without any GeoTIFF data asset towards `maxItems` (300): on swisstopo's
  swissALTIRegio, zipped XYZ tiles filled the result and hid the one COG. They are now skipped (new
  `StacSelectionResult.skipped`; the empty-result error names them) and the search reads on, up to
  `selection.maxScanned` items (`SELECT_SCAN_LIMIT`, 10000): the COG comes after about 2,150 zipped tiles over
  Switzerland. `scanned` and `truncated` say how far the search read, and an empty result caused by the limit says
  so, with advice to narrow the area or the period rather than widen it.
- A STAC response that is not JSON (an HTML error page answering 200, a bot check answering 202) is an error that
  says so, instead of being read as an empty landing page or collection list.
- A STAC source whose items have no GeoTIFF asset now says what the items hold (`routes.xtf.zip
  (application/x.interlis+zip)`): zipped and vector downloads are not COGs.

### Removed
- `GeoTiffTileSetModel.createFromURL` and `CreateGeotiffFromUrlOptions`: use `GeoTiffTileSetModel.create`.
- `setGradient`, `getGradient`, `setBandMapping`, `getBandMapping`, `setNodata`, `getNodata`: use styles and
  `nodata` per input.
- `BandMapping`, `CogGradient`, `CogGradientColorMap`, `GradientColorMapStep`, `GrayscaleGradient`,
  `TransformToGradientColorMap`, `GrayScaleTransformation`, and the internal modules `bandstorgb`, `bitstorgb`,
  `gradients`, `RetiledGeoTIFFImage` and `createArrow`.
- The `NOTCOG` error cause: `GeoTiffTileSetModel.create` opens any GeoTIFF; `infoFromURL(url).isCog` tells whether
  a file is a COG.

## 0.0.3 - 2025-06-05

`GeoTiffTileSetModel.createFromURL` and `infoFromURL` for Cloud Optimized GeoTIFFs.

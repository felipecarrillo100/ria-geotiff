# Migrating to ria-geotiff 1.0.0

For code written against 0.1.0. The engine is the same; the input of `create`, a few member names and the shape
of errors changed. Old option names are not aliased: each is refused with a `RangeError` whose message names the
new place, so most fixes are one edit. Code written against 0.0.x: see [the last section](#from-00x).

The one idea behind most rows: `create(options)` became `create(spec, runtime?)`. The **spec** says what the data
is (plain JSON, the same thing a manifest holds). The **runtime** says how to run it (credentials, signers,
listeners, cache sizes, limits).

```ts
// 0.1.0
const terrain = await GeoTiffTileSetModel.create({
  url, dataType: RasterDataType.ELEVATION, elevation: {noDataHeight: 0},
  requestHeaders, cacheSize: 128, maxConcurrentReads: 8,
});

// 1.0.0
const terrain = await GeoTiffTileSetModel.create(
  {url, terrain: {noDataHeight: 0}},
  {requestHeaders, cache: {tiles: 128}, limits: {concurrentReads: 8}},
);
```

## 0.1.0 → 1.0.0

### Creating a model

| 0.1.0 | 1.0.0 |
|---|---|
| `GeoTiffTileSetModel.create(options)` | `GeoTiffTileSetModel.create(spec, runtime?)` |
| Type `CreateModelOptions` | `GeoTiffSpec` (`UrlSpec`, `FileSpec`, `SourcesSpec`, `ManifestSpec`) and `GeoTiffRuntime` |
| `url`, `file`, `sources`, `manifest`, `bands`, `period`, `style`, `tileSize`, `base` | The same, in the spec. Exactly one of `url`, `file`, `sources`, `manifest`: the types now enforce it |
| `dataType: RasterDataType.ELEVATION` | `terrain: true` in the spec. No LuciadRIA enum import is needed |
| `elevation: {height, tileSize, noDataHeight}` | `terrain: {height, tileSize, noDataHeight}` in the spec |
| Type `ElevationOptions` | `TerrainOptions` |
| `reference: getReference("EPSG:32633")` (a LuciadRIA object) | `reference: "EPSG:32633"` in the spec (an identifier). For a reference LuciadRIA does not know, `resolveReference` in the runtime |
| `credentials`, `requestHeaders`, `requestParameters` | The same names, in the runtime. A source may still carry its own |
| `access` (a function for the model) | `access` in the runtime |
| `signers`, `rewriteUrl`, `resolveReference`, `resolve` | The same names, in the runtime |
| `onRequest`, `onProgress`, `onReadError`, `pool` | The same names, in the runtime |
| `cacheSize` | `cache: {tiles}` in the runtime |
| `byteCacheSize` | `cache: {bytes}` in the runtime |
| `decodedBlocks` | `cache: {blocks}` in the runtime |
| `maxConcurrentReads` | `limits: {concurrentReads}` in the runtime |
| `maxReadSize` | `limits: {readSize}` in the runtime |
| `statisticsSize` | `limits: {statisticsSize}` in the runtime |
| (a fixed 8 files opened at a time) | New: `limits: {concurrentOpens}` in the runtime, default 8 |
| (none) | New: `signal` in the runtime, an `AbortSignal` that gives up creating |
| (none) | Unknown fields of the spec, a source and the runtime are refused by name, before any request |

### Sources

| 0.1.0 | 1.0.0 |
|---|---|
| `sign: "id"` or `sign: (url) => ...` on a source | `sign: "id"` only. A signing function goes in the runtime's `signers`, as `{id, matches, sign, signs?}`, and the source names it |
| `access: "none"` or `access: (url, kind) => ...` on a source | `access: "none"` only. A function that decides per request goes in the runtime, as `access` |
| The same `nodata`, `crsName`, `access`, ... on every source | Still allowed. New: say it once in the spec's `defaults` (`nodata`, `resampling`, `scale`, `offset`, `crsName`, `sign`, `access`, `lazy`) |
| The same band description in every source | Still allowed. New: say it once in the spec's `bandDescriptions` (band name → role, aliases, title, unit, wavelength, dataType, scale, offset, statistics) |
| Bands, mosaic or time series inferred from names and periods | Still so. New, optional: `combine: "bands" \| "mosaic" \| "time"` states it, and a list that is something else is refused |
| `resampling: "nearest"` needed for class rasters | No longer needed: a file with a colour table, a band a style draws with a class table, and a band a mask tests by `values` or `bits` are read with nearest neighbour. `resampling` on the source overrides |
| A colour image without `bands` had bands `b1`, `b2`, `b3` | It has `red`, `green`, `blue` (and `alpha` when the file declares it). GDAL band descriptions still win; other files keep `b1`..`bN`. A style that says `b1` on such a file must say `red`, or the source must name its bands |

### The model

| 0.1.0 | 1.0.0 |
|---|---|
| `model.asElevation(options?)` | `model.toTerrain(options?)` |
| `terrain.withStyle(style)` on a terrain model | `terrain.toImagery(style)`. `withStyle` stays for imagery |
| `model.isElevation` | `model.isTerrain` |
| `model.getElevation()` | `model.getTerrain()` |
| `model.getSource()`, type `ModelSource` | `model.spec`, a `SourcesSpec`: the spec of the model as it is now. `toManifest(model, details)` is that spec plus the manifest's envelope |
| `setStyle(style)`, `setPeriod(period)` resolve to nothing | They resolve to `"applied"`, or to `"superseded"` when a later call overtook them |
| `setStyle(presetStyle("ndvi"))` | Still works. Also `setStyle("ndvi")`: a preset id is accepted by `setStyle`, `withStyle`, `toImagery` and the spec's `style` |
| `colorMap: ramp("rdylgn")` | Still works. Also `colorMap: "rdylgn"`: a ramp name |
| `create` returns `GeoTiffTileSetModel` | `GeoTiffTerrainModel` for a spec with `terrain`, `GeoTiffImageryModel` otherwise. Both are the one class; the types make the members that do not apply uncallable at compile time (`setStyle` on terrain, `toImagery` on imagery). Declare a variable as `GeoTiffTileSetModel` to hold either |
| `GeoTiffTileSetModel.infoFromURL(url)` | Unchanged |

### Imports

| 0.1.0 | 1.0.0 |
|---|---|
| From `ria-geotiff`: `compileStyle`, `legendOf`, `computeStatistics`, `percentile`, `resolveStretch`, `statisticsFromSummary`, `buildRampLut`, `cssGradient`, `formatColor`, `GREY_RAMP`, `isColorTable`, `LUT_SIZE`, `parseColor`, `rampFromColors`, `rampFromValues`, `resolveColorTable`, `resolveRamp`, `reverseRamp`, `sampleRamp`, `compileExpression`, `expressionBands`, `formatExpression`, `parseExpression`, `toExpressionNode`, `DEFAULT_ELEVATION_TILE_SIZE` | From `ria-geotiff/toolkit`. This entry is documented and may change in a minor release |
| `ria-geotiff/presets`, `ria-geotiff/ramps` | Unchanged, and frozen |
| Deep imports `ria-geotiff/lib/*` | No longer exported |
| `HttpAccessOptions` extended LuciadRIA's `HttpRequestOptions` | `HttpAccessOptions` is the library's own type with LuciadRIA's three names (`credentials`, `requestHeaders`, `requestParameters`), so it type-checks against every LuciadRIA release from 2024.1 |

### Errors

Every error of the library is a `RiaGeoTiffError` with `code`, `params`, `problems` and the standard `cause`,
which holds the error underneath. `GeoTiffModelError.cause` as a text is gone, and so is `originalError`.

| 0.1.0 | 1.0.0 |
|---|---|
| `error.cause === "ERROR_LOADING_FILE"` | `error.code === "file.load-failed"` |
| `error.cause === "UnknownIdentifier"` | `error.code === "reference.unknown"` (`error.identifier`, `error.params.identifier`) |
| `error.cause === "BoundsMissing"` | `error.code === "file.bounds-missing"` |
| `error.cause === "INVALIDELEVATION"` | `error.code === "elevation.invalid-band"` (`error.pixelFormat`) |
| `error.cause === "READ_FAILED"` (a `GeoTiffReadError`) | `error.code === "read.failed"` |
| `error.cause === "READ_TOO_LARGE"` (the `originalError` of a read error) | `error.code === "read.too-large"` (the `cause` of a read error) |
| `error.cause === "REFERENCE_MISMATCH"` | `error.code === "reference.mismatch"` (`error.params.references`) |
| `error.originalError` | `error.cause`, the standard property |
| A manifest URL with an HTTP error: a bare `Error` | `ManifestError` with code `"manifest.fetch-failed"`, `params.status` |
| Manifest text that is not JSON: a `SyntaxError` | `ManifestError` with code `"manifest.not-json"`; the `SyntaxError` is its `cause` |
| A manifest larger than 32 MiB | `ManifestError` with code `"manifest.too-large"` |
| An invalid manifest: `ManifestError` with `problems` | The same, with code `"manifest.invalid"` |
| Wrong arguments: `RangeError` | Unchanged |

`code` and `params` are the contract. Message texts may be reworded, so do not test them.

### Manifests (`ria-geotiff/stack`, version 1)

A manifest is now a spec in JSON with an envelope. These fields are refused, each with a message that says what
to write instead:

| In a 0.1.0 manifest | In a 1.0.0 manifest |
|---|---|
| `"dataType": "elevation"` | `"terrain": true` |
| `"dataType": "image"` | Nothing |
| `"elevation": {...}` | `"terrain": {"height": ..., "tileSize": ..., "noDataHeight": ...}` |
| `"cacheSize"`, `"byteCacheSize"`, `"decodedBlocks"` | Not in a manifest: the runtime's `cache`, when it is opened |
| `"statisticsSize"` | Not in a manifest: the runtime's `limits`, when it is opened |
| `"credentials"` | Not in a manifest: the runtime, when it is opened |

New, optional: `defaults`, `bandDescriptions`, `combine`, and a preset id as `style`. See the
[manifest specification](manifest.md). `toManifest` writes the new form.

### stac-finder (optional)

Only for applications that build their list with `cogSources` of stac-finder. stac-finder's own changes from 0.1.0 to
1.0.0 (its client, searches and errors) are in its `docs/migration-0.x.md`; these are the ones that touch `create`.

| Before | Now |
|---|---|
| `const {sources} = cogSources(items)`, then `create({sources, signers: DEFAULT_SIGNERS})` | `create(cogSources(items).spec, {signers: DEFAULT_SIGNERS})` |
| Terrain: `create({sources, dataType: RasterDataType.ELEVATION})` | `create({...spec, terrain: true}, runtime)` |
| Result `{sources, bands, skipped, ...}` | `{spec, from, bands, periods, reference, elevation, notes, skipped}` |
| Option `access` | `"none"` (the default) or `"application"` |

## From 0.0.x

0.0.x had one factory for a URL, and setters for its gradient, band mapping and nodata value. They are replaced
by `GeoTiffTileSetModel.create` and a `style`. Bands are named `b1`…`bN` (1-based, as in GDAL), where 0.0.x band
indices were 0-based.

| 0.0.x | 1.0.0 |
|---|---|
| `createFromURL(url, options)` | `GeoTiffTileSetModel.create({url, ...}, runtime?)` |
| `credentials`, `requestHeaders`, `requestParameters` | The same names, in the runtime |
| `reference` | The spec's `reference`, an identifier (`"EPSG:32633"`) |
| `dataType: RasterDataType.ELEVATION` (band 0 as heights) | `terrain: true`; a single band is used as heights, else `terrain: {height: "b1"}` |
| `nodata: -9999` | `sources: [{url, nodata: -9999}]` |
| `gradient: {colorMap, range}` | `style: {render: {type: "pseudocolor", band: "b1", stretch: [range.min, range.max], colorMap: {stops: colorMap.map((s) => ({position: s.level, color: s.color}))}}}` |
| `bandMapping: {gray: 2}` with a gradient | `style: {render: {type: "pseudocolor", band: "b3", ...}}` |
| `bandMapping: {rgb: true, red: 3, green: 2, blue: 1}` | `style: {render: {type: "rgb", red: "b4", green: "b3", blue: "b2", stretch: [0, 255]}}` |
| `setGradient`, `setBandMapping` / `getGradient`, `getBandMapping` | `model.setStyle(style)` / `model.getStyle()` |
| `setNodata` / `getNodata` | `nodata` per source when the model is created |
| `NOTCOG` error for files that are not COGs | `GeoTiffTileSetModel.create` opens any GeoTIFF; check `(await GeoTiffTileSetModel.infoFromURL(url)).isCog` if needed |
| `GrayscaleGradient` | `colorMap: "greys"`, or `colorMap: {stops: [{position: 0, color: "#000"}, {position: 1, color: "#fff"}]}` |
| `infoFromURL(url, options)`, `getModelInfo()` | Unchanged |

Without a `style`, `GeoTiffTileSetModel.create` picks one (see `autoStyle`): a percentile stretch instead of the
fixed full range of 0.0.x. Give a fixed `stretch` to keep the 0.0.x colours.

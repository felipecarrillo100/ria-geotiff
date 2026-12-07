# ria-geotiff

Cloud Optimized GeoTIFF (COG) support for [LuciadRIA](https://www.luciad.com/): one `RasterTileSetModel`,
`GeoTiffTileSetModel`, that streams COGs straight from where they are published with HTTP range requests, and shows
them as **imagery** styled with band math in the browser, or uses them as **terrain**.

- **One call**, `GeoTiffTileSetModel.create(spec, runtime?)`. The **spec** says what the data is, in plain JSON: one
  file (`url`, `file`), a list of files (`sources`: bands in separate files, the tiles of a mosaic, the same bands
  over time) or a manifest (`manifest`). The optional **runtime** says how to run it: credentials, signers,
  listeners, cache sizes and limits.
- **Bands described once**: a name, and optionally a role (`red`, `nir`), aliases, a title, unit, scale and offset,
  statistics. A style written by meaning, `(nir - red) / (nir + red)`, works whatever the bands are called.
- **Styles** as JSON: composites, indices from expressions, colour ramps, class tables, masks (by value or by GeoJSON polygon), statistics-based
  stretches. A ready-made style is one word (`style: "ndvi"`), and so is a ready-made ramp (`colorMap: "rdylgn"`).
  Restyling costs no requests.
- **Terrain** (`terrain: true`) in the tile layout LuciadFusion uses for its elevation.
- **Time series**: a `period` on each source, `setPeriod` for a slider, `withPeriod` for a swipe of two dates.
- **Only what is needed is opened**: `lazy` sources wait for a style to read their bands, so a scene of many bands
  starts with the files of the bands shown.
- **One box for any URL**: `identifySource(url)` tells a COG, a manifest or other JSON apart with one range
  request; `probeCog` says whether a GeoTIFF is cloud optimized.
- **Know a file before opening it**: `infoFromURL(url)` and `infoFromFile(file)` read the header only and report
  the projection the file states, whether it can be shown (`"ok"`, `"zoomed-in-only"`, `"too-large"`, judged with
  the model's limits), its bands and layout. A memory budget keeps large files that are not COGs from exhausting
  the browser, and leaves COGs of any size untouched.

A model opens a list of files and does not care where the list came from: write it by hand, save it as a manifest,
or build it from a catalog with the library of your choice ([From a catalog](#from-a-catalog)).

LuciadRIA is **not** included: it is a peer dependency, the application provides it.

**Documentation:** the [developer guide](docs/developer-guide.md) (quick start, concepts, recipes, errors,
troubleshooting), the API reference site (`npm run docs`, then open `build/docs/index.html`), the
[manifest specification](docs/manifest.md) and, for code written against 0.1.0, the
[migration table](docs/migration-0.x.md).

## Requirements

- LuciadRIA 2024.1 or later (peer dependency, `>=2024.1`): tested with LuciadRIA 2026.1; type-checked against
  2024.1.0, 2025.0.0 and 2026.0.0.
- An ES module bundler (Vite, webpack, ...) or TypeScript.
- One dependency installed with it: [`geotiff`](https://www.npmjs.com/package/geotiff).

## Install

```bash
npm install ria-geotiff
```

## Entry points

| Import | Contains | Stability |
|---|---|---|
| `ria-geotiff` | The model, `create`, the spec and runtime types, styles, errors, manifests, `identifySource`, `probeCog` | Frozen at 1.0 |
| `ria-geotiff/presets` | Ready-made styles and cloud masks | Frozen, may grow |
| `ria-geotiff/ramps` | Ready-made colour ramps and class tables | Frozen, may grow |
| `ria-geotiff/toolkit` | The lower-level parts: the expression parser and compiler, colour-map builders, statistics helpers, `compileStyle`, `legendOf` | May change in a minor release |

See [Stability](#stability).

## Usage

```ts
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {GeoTiffTileSetModel} from "ria-geotiff";

const map = ...;   // your LuciadRIA WebGLMap
const url = ...;   // URL of a COG
const model = await GeoTiffTileSetModel.create({url});   // an automatic style: true colour, or grey
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
```

The file should be a COG (tiled, with its header at the start of the file) served with HTTP range support; for
cross-origin URLs the server must allow CORS (`Access-Control-Allow-Origin`, and `Range` in
`Access-Control-Allow-Headers`). A dropped file: `GeoTiffTileSetModel.create({file})` with the `File`, an `ArrayBuffer` or a geotiff.js
`GeoTIFF`.

The first argument is the spec. A second argument, the runtime, is only needed for what is not data: for example
`GeoTiffTileSetModel.create({url}, {requestHeaders, cache: {tiles: 128}, signal})`.

### Bands and styles

```ts
const redUrl = ..., nirUrl = ...;        // single-band COGs
const model = await GeoTiffTileSetModel.create({
  sources: [{url: redUrl, bands: ["red"]}, {url: nirUrl, bands: ["nir"]}],
  style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9], colorMap: "rdylgn"}},
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "NDVI"}));
await model.setStyle({render: {type: "rgb", red: "nir", green: "red", blue: "red"}});   // no new requests
await model.setStyle("ndvi");                                                           // a ready-made style, by its id
```

- Bands are named once, per file, in file order: `bands: ["red", "green", "blue", "nir"]`. Without names: the
  file's GDAL band descriptions; else `red`, `green`, `blue` (and `alpha`) for a colour image; else `b1`…`bN`.
- A band can say more: `{name: "B04", role: "red", title: "Band 4 - Red", scale: 0.0001, offset: -0.1}`. A style
  finds a band by its name, an alias or its role; `model.describeBands()` lists them for a band table.
- What is true of every source is said once: `defaults: {nodata: 0, access: "none"}` for the sources,
  `bandDescriptions: {B04: {role: "red", scale: 0.0001}}` for what a band name means.
- `combine: "bands" | "mosaic" | "time"` states what the sources are to each other. It is optional; with it, a
  list that is something else is refused.
- A style is a style object, or the id of a ready-made one (`"true-color"`, `"ndvi"`; `ria-geotiff/presets` lists
  them). A `colorMap` is a ramp, a class table, or the name of a ready-made ramp (`"viridis"`, `"rdylgn"`).
- Classes are read with nearest neighbour without being told: a file with a colour table, a band drawn with a
  class table, a band a mask tests by `values` or `bits`. `resampling` on the source overrides.
- Renders: `rgb`, `pseudocolor` (`band` or `expression` through a ramp or class table), `custom` (your own paint).
- Stretches: `[min, max]`, `{type: "percentile", low, high}` (default 2–98), `{type: "stddev", n}`, `{type: "minmax"}`.
- Masks: `{band, values}`, `{band, bits}`, `{band, range}`, `{expression}`, and `{geometry}` (a GeoJSON polygon:
  only the area shown, or with `invert` cut out), each with `invert`.
- Expressions are parsed by a fixed grammar: only its operators, functions and band names exist, so user-typed
  expressions are safe. The parsed tree is compiled to a loop (or interpreted, under a strict Content Security
  Policy); a tree built by hand is held to the same grammar before it is used.
- `withStyle(style)` makes a twin with another style sharing files and caches (swipe comparisons).
- `setStyle` and `setPeriod` resolve to `"applied"`, or to `"superseded"` when a later call overtook them.

### Time series

```ts
const january = ..., february = ...;     // the same band, a month apart
const series = await GeoTiffTileSetModel.create({sources: [
  {url: january, bands: ["temperature"], period: "2024-01"},
  {url: february, bands: ["temperature"], period: "2024-02"},
]});
map.layerTree.addChild(new RasterTileSetLayer(series, {label: "Temperature"}));
series.getPeriods();                     // ["2024-01", "2024-02"]: the steps of a slider
await series.setPeriod("2024-01");       // the style stays; "temperature" now means January
```

`withPeriod(p)` gives a twin on another period for a swipe; an expression may compare periods itself
(`nir@2024 - nir@2018`).

### Terrain and mosaics

One DEM file as terrain:

```ts
const demUrl = ...;                      // URL of a single-band DEM
const terrain = await GeoTiffTileSetModel.create({url: demUrl, terrain: true});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
```

A DEM published as tiles is one **mosaic**: where tiles overlap, the first one wins.

```ts
const tileUrls: string[] = ...;          // the tiles of one DEM
const terrain = await GeoTiffTileSetModel.create({
  sources: tileUrls.map((url) => ({url})), terrain: true});
```

For imagery, a mosaic is the same band name in several sources (`sources: urls.map((url) => ({url, bands: ["red", "green", "blue"]}))`).
Units, several bands, combining DEMs: see the guide, section 4.4.

Elevation tiles are delivered as LuciadFusion delivers its elevation (LTS) tiles: a quadtree of **64 x 64 point
samples** per tile spanning the tile edge to edge (no seams), encoded as LuciadFusion's **LuciadElev0 PNG**. Heights
are interpolated (bilinear, nodata aware) from the most suitable image; GDAL scale/offset is applied. With several
bands, `terrain: {height}` names one or combines them (`"where(isnan(lidar), national, lidar)"`);
`terrain: {noDataHeight}` replaces missing data. LuciadRIA shows **one elevation layer** at a time: make a tiled DEM one
mosaic model. A model is imagery or terrain for life: `model.toTerrain()` and `terrain.toImagery(style)` make twins
of the other kind that read nothing twice.

To turn any elevation file into a suitable COG, use [`scripts/elevation-to-cog.sh`](scripts/elevation-to-cog.sh)
(GDAL): a single Float32 band with nodata, optional reprojection, 256 x 256 tiles, DEFLATE and averaged overviews.

### Many files: open only what is needed

```ts
const model = await GeoTiffTileSetModel.create({sources: [
  {url: redUrl, bands: ["red"]},
  {url: nirUrl, bands: ["nir"], lazy: true},   // opened when a style first reads nir
]});
```

A `lazy` source gives the model its bands without being opened, until a style first reads them. It is for bands:
the tiles of a mosaic are all opened when the model is created.

### Saved as JSON

```ts
import {toManifest} from "ria-geotiff";

const json = JSON.stringify(toManifest(model, {title: "My analysis"}));   // sources, bands, style: no secrets
const again = await GeoTiffTileSetModel.create({manifest: JSON.parse(json)});
```

`model.spec` is the spec of the model as it is now (sources, bands, the style and period in use), without the
manifest's `type`, `version` and title. A manifest is that spec in an envelope, see the
[manifest specification](docs/manifest.md).

### From a catalog

ria-geotiff has no catalog client, on purpose: it opens a list of files, and where the list comes from is your
choice. A STAC item is JSON, so a few lines are often enough:

```ts
const itemUrl = ...;                     // URL of a STAC item
const item = await (await fetch(itemUrl)).json();
const scene = await GeoTiffTileSetModel.create({
  sources: [{url: item.assets.B04.href, bands: ["B04"]}, {url: item.assets.B08.href, bands: ["B08"]}],
  defaults: {access: "none"},            // URLs found in a catalog never get the application's credentials
  bandDescriptions: {B04: {role: "red"}, B08: {role: "nir"}},
  style: "ndvi",
});
```

Any STAC library can do the searching. One option, by the same author and entirely separate (ria-geotiff does not
depend on it), is [`stac-finder`](https://github.com/felipecarrillo100/stac-finder): its `cogSources(items).spec`
is a spec with band roles, lazy sources, periods and signing filled in from the catalog, ready for `create`. See
the guide,
[Working with STAC catalogs](docs/developer-guide.md#13-working-with-stac-catalogs-optional).

### Coordinate references and errors

The model uses the EPSG code in the GeoTIFF, else the source's `crsName` (for files with a user-defined projection),
else a `.prj` file next to it; the spec's `reference` (an identifier such as `"EPSG:32633"`) overrides them all.
When LuciadRIA does not know the code, `GeoTiffTileSetModel.create` rejects with a `GeoTiffModelError` whose `code`
is `"reference.unknown"` and whose `identifier` is the code: give `resolveReference` in the runtime, or register
its definition with `addReference(parseWellKnownText(wkt), identifier)` and try again. Other codes:
`"file.load-failed"`, `"file.bounds-missing"`, `"elevation.invalid-band"`, `"reference.mismatch"`.
`GeoTiffTileSetModel.create` never throws synchronously. Problems while browsing are reported once each as a
`GeoTiffReadError` to `onReadError` / `addReadErrorListener` (shared with twins), else logged with `console.warn`.
A request that does not get through is tried again for about a minute, and the tile waits: data that exists is
not replaced by a gap because of a passing failure.
Every error of the library is a `RiaGeoTiffError` with a stable `code`, its `params`, a list of `problems`, and
the standard `cause` (the network or geotiff.js error underneath). Test `error.code`; the English message is for
developers and logs. A manifest that cannot be fetched or parsed is a `ManifestError` (`"manifest.fetch-failed"`,
`"manifest.not-json"`, `"manifest.too-large"`, `"manifest.invalid"`). Wrong arguments are a `RangeError`. The
guide has the [table of codes](docs/developer-guide.md#7-errors).

### Protected data

`credentials`, `requestHeaders` and `requestParameters` have LuciadRIA's names and meaning (`HttpAccessOptions`
is the library's own type with those three names). They go in the runtime, `create(spec, {requestHeaders})`, and a
source may carry its own. They are sent only to the origin of a URL the application gave for them, never to
discovered URLs (manifest files on another server, sources that say `access: "none"`); a redirect to another
origin is refused. `model.requestHeaders = {...}` renews a token for the next requests. The runtime's `access`
function decides per request (a storage token), and URLs that need signing go through the runtime's `signers`; a
source names its signer by id (`sign: "my-storage"`). Secrets are never written to manifests, to `model.spec`, or
shown in messages.

### Inspecting a file, and migrating

`GeoTiffTileSetModel.infoFromURL(url)`, `GeoTiffTileSetModel.infoFromFile(file)` (size, bands, data type, the
projection as the file states it, tiling, COG layout, and whether it can be shown with the model's limits) and
`model.getModelInfo()` are the first step for a single file. Coming from 0.1.0: every old name and its new place is in
[docs/migration-0.x.md](docs/migration-0.x.md). Coming from 0.0.x: the URL factory and the gradient, band mapping
and nodata setters are replaced by `GeoTiffTileSetModel.create` with a `style`, see the
[0.0.x table](docs/migration-0.x.md#from-00x).

## Stability

The API is frozen from 1.0.0: no breaking change before 2.0.0.

- **Frozen**: the main entry `ria-geotiff`, `ria-geotiff/presets` and `ria-geotiff/ramps` (new presets and ramps
  may be added), and the manifest format `ria-geotiff/stack` version 1.
- **How it grows**: additions arrive as new optional fields, new values of text choices (`combine`, `resampling`,
  a render `type`, a `recovery`), new methods or new entry points.
- **Unknown fields are refused by name**, in specs, runtimes and manifests. A typo is reported, and a field of a
  later version is never silently ignored by an earlier one.
- **Errors**: `code` and `params` are the contract. Message texts may be reworded.
- **`ria-geotiff/toolkit`** is documented and tested, and may change in a minor release. Such a change is listed
  in the changelog.
- **Deprecation**: a deprecated member keeps working for the rest of the major version and warns once on the
  console.
- Deep imports (`ria-geotiff/lib/*`) are not exported and not public.

## geotiff.js version

ria-geotiff depends on geotiff.js `~3.0.5` (3.0.x patch releases, not 3.1 automatically).

geotiff.js 3.0.4 and 3.0.5 contain a regression: `fromUrl()` no longer batches reads into cached blocks unless a
`blockSize` is given (geotiff.js [#516](https://github.com/geotiffjs/geotiff.js/pull/516)). Each read becomes a
separate small range request, and in browsers that ends in refused requests and corrupt data
("Offset is outside the bounds of the DataView"), for example when a terrain tile reads from many COGs at once.
ria-geotiff always passes `blockSize: 65536`, which avoids it; a unit test checks that all range requests are whole,
64 KiB-aligned blocks.

**Recommendation: move to geotiff.js `^3.1.0` as soon as it is published on npm.** 3.1.0 fixes the regression
upstream ([#530](https://github.com/geotiffjs/geotiff.js/pull/530)) and includes an LZW decoder fix
([#546](https://github.com/geotiffjs/geotiff.js/pull/546)); it is tagged on GitHub but its npm release failed
([#540](https://github.com/geotiffjs/geotiff.js/issues/540)). When upgrading, keep the explicit `blockSize`, run
`npm run verify`, and check a large mosaic in the demo (for example a 10 x 12 km swisstopo area) for read errors.

## Development

```bash
npm install
npm test            # unit tests (Vitest), offline, with small COG fixtures in test/fixtures
npm run typecheck   # library and tests
npm run build       # lib/ with tsc (no bundler: LuciadRIA and geotiff.js stay external imports)
npm run verify      # all of the above + the checks below + publint
npm run demo        # the demo app, see demo/README.md
```

The fixtures are generated with `test/fixtures/make-fixtures.py` (GDAL Python bindings).

**LuciadRIA must never be bundled into this library.** It is a `peerDependency` (`>=2024.1`) and a pinned
`devDependency` for building and testing only; `npm run check:no-ria` (part of `verify` and `prepublishOnly`) fails
if any of its code ends up in `lib/`.

**The library depends on no catalog library.** `npm run check:no-stac` (part of `verify`) fails if `src/`, `lib/`
or `test/` imports one. `stac-finder` is a `devDependency` for one thing only: the STAC demo (`demo/stac.html`). It
comes from npm (`stac-finder` ^1.0.0). The code in this README, the
developer guide and the manifest specification is type-checked by `test/docs.test.ts`.

## License

MIT. See [CHANGELOG.md](CHANGELOG.md) for changes.

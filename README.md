# ria-geotiff

Cloud Optimized GeoTIFF (COG) support for [LuciadRIA](https://www.luciad.com/): one `RasterTileSetModel`,
`GeoTiffTileSetModel`, that streams COGs straight from where they are published with HTTP range requests, and shows
them as **imagery** styled with band math in the browser, or uses them as **terrain**.

- **One factory**, `GeoTiffTileSetModel.create(options)`, for one file (`url`, `file`), a list of files (`sources`:
  bands in separate files, the tiles of a mosaic, the same bands over time) and manifests (`manifest`).
- **Bands described once**: a name, and optionally a role (`red`, `nir`), aliases, a title, unit, scale and offset,
  statistics. A style written by meaning, `(nir - red) / (nir + red)`, works whatever the bands are called.
- **Styles** as JSON: composites, indices from expressions, colour ramps, class tables, masks, statistics-based
  stretches. Restyling costs no requests.
- **Terrain** (`dataType: RasterDataType.ELEVATION`) in the tile layout LuciadFusion uses for its elevation.
- **Time series**: a `period` on each source, `setPeriod` for a slider, `withPeriod` for a swipe of two dates.
- **Only what is needed is opened**: `lazy` sources wait for a style to read their bands, or for the map to reach
  their area, so a model of hundreds of files starts with a few requests.
- **One box for any URL**: `identifySource(url)` tells a COG, a manifest or other JSON apart with one range
  request; `probeCog` says whether a GeoTIFF is cloud optimized.

A model opens a list of files and does not care where the list came from: write it by hand, save it as a manifest,
or build it from a catalog with the library of your choice ([From a catalog](#from-a-catalog)).

LuciadRIA is **not** included: it is a peer dependency, the application provides it.

**Documentation:** the [developer guide](docs/developer-guide.md) (quick start, concepts, recipes, errors,
troubleshooting), the API reference site (`npm run docs`, then open `build/docs/index.html`) and the
[manifest specification](docs/manifest.md).

## Requirements

- LuciadRIA 2024.1 or later (peer dependency; built and tested with 2026.1.2).
- An ES module bundler (Vite, webpack, ...) or TypeScript.
- One dependency installed with it: [`geotiff`](https://www.npmjs.com/package/geotiff).

## Install

```bash
npm install ria-geotiff
```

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

### Bands and styles

```ts
import {ramp} from "ria-geotiff/ramps";   // optional ready-made colour ramps

const redUrl = ..., nirUrl = ...;        // single-band COGs
const model = await GeoTiffTileSetModel.create({
  sources: [{url: redUrl, bands: ["red"]}, {url: nirUrl, bands: ["nir"]}],
  style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9], colorMap: ramp("rdylgn")}},
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "NDVI"}));
await model.setStyle({render: {type: "rgb", red: "nir", green: "red", blue: "red"}});   // no new requests
```

- Bands are named once, per file, in file order: `bands: ["red", "green", "blue", "nir"]`. Without names: the
  file's GDAL band descriptions, else `b1`…`bN`.
- A band can say more: `{name: "B04", role: "red", title: "Band 4 - Red", scale: 0.0001, offset: -0.1}`. A style
  finds a band by its name, an alias or its role; `model.describeBands()` lists them for a band table.
- Renders: `rgb`, `pseudocolor` (`band` or `expression` through a ramp or class table), `custom` (your own paint).
- Stretches: `[min, max]`, `{type: "percentile", low, high}` (default 2–98), `{type: "stddev", n}`, `{type: "minmax"}`.
- Masks: `{band, values}`, `{band, bits}`, `{band, range}`, `{expression}`, with `invert`.
- Expressions are parsed by a fixed grammar: only its operators, functions and band names exist, so user-typed
  expressions are safe. The parsed tree is compiled to a loop (or interpreted, under a strict Content Security
  Policy); a tree built by hand is held to the same grammar before it is used.
- `withStyle(style)` makes a twin with another style sharing files and caches (swipe comparisons).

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
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";

const demUrl = ...;                      // URL of a single-band DEM
const terrain = await GeoTiffTileSetModel.create({url: demUrl, dataType: RasterDataType.ELEVATION});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
```

A DEM published as tiles is one **mosaic**: where tiles overlap, the first one wins.

```ts
const tileUrls: string[] = ...;          // the tiles of one DEM
const terrain = await GeoTiffTileSetModel.create({
  sources: tileUrls.map((url) => ({url})),
  dataType: RasterDataType.ELEVATION,
});
```

For imagery, a mosaic is the same band name in several sources (`sources: urls.map((url) => ({url, bands: ["red", "green", "blue"]}))`).
Units, several bands, combining DEMs: see the guide, section 4.4.

Elevation tiles are delivered as LuciadFusion delivers its elevation (LTS) tiles: a quadtree of **64 x 64 point
samples** per tile spanning the tile edge to edge (no seams), encoded as LuciadFusion's **LuciadElev0 PNG**. Heights
are interpolated (bilinear, nodata aware) from the most suitable image; GDAL scale/offset is applied. With several
bands, `elevation.height` names one or combines them (`"where(isnan(lidar), national, lidar)"`);
`elevation.noDataHeight` replaces missing data. LuciadRIA shows **one elevation layer** at a time: make a tiled DEM one
mosaic model. `model.asElevation()` and `terrain.withStyle(style)` make twins that read nothing twice.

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

### From a catalog

ria-geotiff has no catalog client, on purpose: it opens a list of files, and where the list comes from is your
choice. A STAC item is JSON, so a few lines are often enough:

```ts
const itemUrl = ...;                     // URL of a STAC item
const item = await (await fetch(itemUrl)).json();
const scene = await GeoTiffTileSetModel.create({sources: [
  {url: item.assets.B04.href, bands: [{name: "B04", role: "red"}], access: "none"},
  {url: item.assets.B08.href, bands: [{name: "B08", role: "nir"}], access: "none"},
]});
```

Any STAC library can do the searching. One option, by the same author and entirely separate (ria-geotiff does not
depend on it), is [`stac-finder`](https://github.com/felipecarrillo100/stac-finder): its `cogSources(items)` builds
the list with band roles, lazy sources, periods and signing filled in from the catalog. See the guide,
[Working with STAC catalogs](docs/developer-guide.md#13-working-with-stac-catalogs-optional).

### Coordinate references and errors

The model uses the EPSG code in the GeoTIFF, else the source's `crsName` (for files with a user-defined projection),
else a `.prj` file next to it; `options.reference` overrides them all. When LuciadRIA does not know the code,
`GeoTiffTileSetModel.create` rejects with a `GeoTiffModelError` whose `cause` is `"UnknownIdentifier"` and whose
`identifier` is the code: register its definition with `addReference(parseWellKnownText(wkt), identifier)` and try
again. Other causes: `ERROR_LOADING_FILE`, `BoundsMissing`, `INVALIDELEVATION`, `REFERENCE_MISMATCH`.
`GeoTiffTileSetModel.create` never throws synchronously. Problems while browsing are reported once each as a
`GeoTiffReadError` to `onReadError` / `addReadErrorListener` (shared with twins), else logged with `console.warn`.
A request that does not get through is tried again for about a minute, and the tile waits: data that exists is
not replaced by a gap because of a passing failure.
Every library error has a stable `code` and `params` beside its English message, for applications that translate.

### Protected data

`credentials`, `requestHeaders` and `requestParameters` are LuciadRIA's `HttpRequestOptions`, accepted by
`GeoTiffTileSetModel.create` and per source. They are sent only to the origin of a URL the application gave for
them, never to discovered URLs (manifest files on another server, sources that say `access: "none"`); a redirect to
another origin is refused. `model.requestHeaders = {...}` renews a token for the next requests. A source may have an
`access` hook of its own (a storage token), and URLs that need signing go through `signers`. Secrets are never
written to manifests or shown in messages.

### Inspecting a file, and migrating from 0.0.x

`GeoTiffTileSetModel.infoFromURL(url)` (size, bands, data type, CRS, tiling, COG layout) and `model.getModelInfo()`
are the first step for a single file. Coming from 0.0.x: the URL factory and the gradient, band mapping and nodata
setters are replaced by `GeoTiffTileSetModel.create` with a `style`, see the
[migration table](docs/developer-guide.md#migrating-from-00x).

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
is installed from `vendor/` until it is on npm. The code in this README, the
developer guide and the manifest specification is type-checked by `test/docs.test.ts`.

## License

MIT. See [CHANGELOG.md](CHANGELOG.md) for changes.

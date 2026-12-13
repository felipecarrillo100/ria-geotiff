# ria-geotiff developer guide

ria-geotiff brings Cloud Optimized GeoTIFFs (COGs) into [LuciadRIA](https://www.luciad.com/). It streams the files
straight from where they are published, reading only the parts in view with HTTP range requests, and turns them into
LuciadRIA raster models: imagery styled with band math in the browser, or terrain.

A model opens **a list of files**: one file, several files as bands, the tiles of a mosaic, the same bands over
time. Where the list comes from is yours to decide: typed by hand, saved as a small JSON manifest, or built from a
catalog by any library or by your own code ([section 13](#13-working-with-stac-catalogs-optional) shows one way).

**Contents**

- [Choose your recipe](#choose-your-recipe): six short, complete starts
1. [Overview](#1-overview)
2. [Installation and setup](#2-installation-and-setup)
3. [Quick start](#3-quick-start), including [Coming from `WMTSTileSetModel`](#coming-from-wmtstilesetmodel)
4. [Concepts](#4-concepts)
5. [Recipes](#5-recipes)
6. [API reference](#6-api-reference)
7. [Errors](#7-errors)
8. [Performance and limits](#8-performance-and-limits)
9. [Security and protected data](#9-security-and-protected-data)
10. [Compatibility and versioning](#10-compatibility-and-versioning)
11. [Troubleshooting](#11-troubleshooting), including [Frequently asked questions](#frequently-asked-questions)
12. [Glossary](#12-glossary)
13. [Working with STAC catalogs (optional)](#13-working-with-stac-catalogs-optional)

---

## Choose your recipe

Find your data below, copy the lines, and follow the link for the details. In every recipe `map` is your
LuciadRIA `WebGLMap`, the URLs are yours, and these two imports are assumed:

```ts
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {GeoTiffTileSetModel} from "ria-geotiff";
```

**One file.** An orthophoto, a single-band raster. The style is chosen for you.
Details: [Quick start](#3-quick-start), [4.5 Styles](#45-styles).

```ts
const model = await GeoTiffTileSetModel.create({url});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
```

**Bands in several files.** One band per file (Sentinel-2, Landsat): name each file's band, then style by name.
Details: [4.2 Sources](#42-sources), [4.3 Bands](#43-bands).

```ts
const model = await GeoTiffTileSetModel.create({
  sources: [{url: redUrl, bands: ["red"]}, {url: nirUrl, bands: ["nir"]}],
  combine: "bands",                        // optional: refuses a list that is something else
  style: "ndvi",                           // a ready-made style, by its id
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "NDVI"}));
```

**A mosaic.** The tiles of one dataset: the same bands in every file. Where files overlap, the first one wins.
Details: [4.3 Bands](#43-bands), [Performance and limits](#8-performance-and-limits).

```ts
const tileUrls: string[] = ...;            // the tiles, all in one coordinate reference
const model = await GeoTiffTileSetModel.create({sources: tileUrls.map((url) => ({url})), combine: "mosaic"});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Mosaic"}));
```

**A time series.** The same bands at several dates: a `period` on each source.
Details: [4.8 Time series](#48-time-series), [A time series with a slider](#a-time-series-with-a-slider).

```ts
const model = await GeoTiffTileSetModel.create({
  sources: [
    {url: red2018, bands: ["red"], period: "2018"}, {url: nir2018, bands: ["nir"], period: "2018"},
    {url: red2024, bands: ["red"], period: "2024"}, {url: nir2024, bands: ["nir"], period: "2024"},
  ],
  combine: "time",
  style: "ndvi",
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "NDVI over time"}));
await model.setPeriod("2018");             // the model starts on the last period
```

**Terrain.** A DEM as the map's elevation: `terrain: true`. For a DEM published as tiles, give `sources` as in
the mosaic above. Details: [4.4 Elevation](#44-elevation).

```ts
const terrain = await GeoTiffTileSetModel.create({url: demUrl, terrain: true});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
```

**From a STAC catalog.** A STAC item is JSON: take the URLs of its assets and say what their bands mean. Any
STAC library can do the searching, and a helper can build the whole spec for you; none is required.
Details: [13. Working with STAC catalogs](#13-working-with-stac-catalogs-optional).

```ts
const item = await (await fetch(itemUrl)).json();    // a STAC item (itemUrl: its URL)
const model = await GeoTiffTileSetModel.create({
  sources: [{url: item.assets.B04.href, bands: ["B04"]}, {url: item.assets.B08.href, bands: ["B08"]}],
  defaults: {access: "none"},              // discovered URLs never get the application's credentials
  bandDescriptions: {B04: {role: "red"}, B08: {role: "nir"}},
  style: "ndvi",
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: item.id}));
```

---

## 1. Overview

### What it does

| You have | You call | You get |
|---|---|---|
| One COG: an orthophoto, a DEM, a single-band raster | `GeoTiffTileSetModel.create({url})` | Imagery with an automatic style, or terrain (`terrain: true`) |
| Several COGs: bands in separate files (Sentinel-2, Landsat), tiles of one dataset | `GeoTiffTileSetModel.create({sources})` | Composites and indices from named bands; files with the same band name form a mosaic |
| The same bands at several dates | `sources` with a `period` each | A time series: one period shown at a time, `setPeriod` for a slider |
| A dataset description to share | `GeoTiffTileSetModel.create({manifest})` | The spec as a JSON file, opened in one call |

### How it works

```
  a list of sources: URLs (or files in memory), and what each holds
        │
        ▼
  COG files (HTTP range requests, only the blocks in view)
        │
        ▼
  geotiff.js decoding (web workers) ──► decoded blocks and decoded band tiles (caches)
        │
        ▼
  GeoTiffTileSetModel
    imagery:  bands → expression → mask → stretch → colour map → RGBA tiles
    terrain:  height (a band or an expression) → LuciadFusion elevation tiles
        │
        └──────────────► LuciadRIA RasterTileSetLayer (2D or 3D, draped on terrain)
```

Everything runs in the browser: no tile server, no preprocessing. Restyling re-renders from the cache without new
requests.

### Entry points

| Import | Contains | Stability |
|---|---|---|
| `ria-geotiff` | `GeoTiffTileSetModel`, the spec and runtime types, sources and band descriptions, style types, manifests, `identifySource`, `probeCog`, errors | Frozen at 1.0 |
| `ria-geotiff/ramps` | Ready-made colour ramps and class tables (plain data) | Frozen, may grow |
| `ria-geotiff/presets` | Ready-made styles: composites, indices, class styles, cloud masks | Frozen, may grow |
| `ria-geotiff/toolkit` | The lower-level parts: the expression parser and compiler, colour-map builders, statistics helpers, `compileStyle`, `legendOf` ([section 6](#the-toolkit-entry)) | May change in a minor release |

Deep imports (`ria-geotiff/lib/*`) are not exported.

---

## 2. Installation and setup

```bash
npm install ria-geotiff @luciad/ria
```

- **LuciadRIA is a peer dependency.** ria-geotiff never bundles it; your application provides one copy. Supported:
  LuciadRIA 2024.1 or later (`>=2024.1`): tested with LuciadRIA 2026.1; type-checked against 2024.1.0, 2025.0.0
  and 2026.0.0. With Vite, add `resolve: {dedupe: ["@luciad/ria"]}`.
- **geotiff.js** (`~3.0.5`) is the only regular dependency.
- **The LuciadRIA license** must be set before RIA modules that need it are evaluated, so load your app dynamically
  after `setLicenseText(...)`:

  ```ts
  import {setLicenseText} from "@luciad/ria/util/License.js";
  setLicenseText(await (await fetch("./license.txt")).text());
  await import("./app.js");
  ```

- **Serving COGs:** the server must answer HTTP range requests, and for cross-origin URLs send CORS headers
  (`Access-Control-Allow-Origin`, `Range` allowed in `Access-Control-Allow-Headers`).
- **Coordinate references:** LuciadRIA knows common references (EPSG:4326, 3857, …). For others (UTM zones, national
  grids) register a WKT definition, see [Unknown coordinate references](#unknown-coordinate-references).

---

## 3. Quick start

One call, `GeoTiffTileSetModel.create(spec, runtime?)`, and the model goes into a LuciadRIA `RasterTileSetLayer`.
The **spec** says what the data is, in plain JSON. The optional **runtime** says how to run it (credentials,
signers, listeners, cache sizes, limits); nothing below needs it. Each step adds one field to the spec of the one
before; stop where your data stops.

### One file

```ts
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {GeoTiffTileSetModel} from "ria-geotiff";

const map = ...;          // your LuciadRIA WebGLMap
const url = ...;          // URL of a COG

const model = await GeoTiffTileSetModel.create({url});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
```

The model starts with an automatic style: true colour when it can tell, else the first band in grey, stretched to
the data. Band names come from the file: its GDAL band descriptions; else `red`, `green`, `blue` (and `alpha`
when the file declares it) for a colour image; else `b1`…`bN`.

### Name the bands, style them

```ts
const naipUrl = ...;      // a 4-band aerial image
const model = await GeoTiffTileSetModel.create({
  url: naipUrl,
  bands: ["red", "green", "blue", "nir"],                       // in file order
  style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9], colorMap: "rdylgn"}},
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "NDVI"}));

// Restyling costs no request while the bands are in the cache.
await model.setStyle({render: {type: "rgb", red: "nir", green: "red", blue: "green"}});
await model.setStyle("true-color");       // a ready-made style, by its id
```

`colorMap: "rdylgn"` names a ready-made ramp, and `"true-color"` a ready-made style: see [4.5](#45-styles).

### Several files: bands, or a mosaic

```ts
// One band per file (Sentinel-2, Landsat): different names.
const redUrl = ..., nirUrl = ...;
const ndvi = await GeoTiffTileSetModel.create({
  sources: [{url: redUrl, bands: ["red"]}, {url: nirUrl, bands: ["nir"]}],
  style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9]}},
});
map.layerTree.addChild(new RasterTileSetLayer(ndvi, {label: "NDVI"}));

// The tiles of one dataset: the same names (here the default ones) make a mosaic.
const tileUrls: string[] = ...;
const mosaic = await GeoTiffTileSetModel.create({sources: tileUrls.map((url) => ({url}))});
map.layerTree.addChild(new RasterTileSetLayer(mosaic, {label: "Orthophoto"}));
```

### Terrain

```ts
const demUrl = ...;       // a single-band DEM
const terrain = await GeoTiffTileSetModel.create({url: demUrl, terrain: true});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
```

No LuciadRIA enum is needed. When you do not know the file, ask first: `infoFromURL` reads the header only and
says its size, bands, data type, unit and reference. A GeoTIFF does not say "these are heights", so whether to open
it as terrain is the application's judgement: see [Imagery or terrain? A file you do not know](#imagery-or-terrain-a-file-you-do-not-know).

### Over time

```ts
const january = ..., february = ...;      // the same band, a month apart
const series = await GeoTiffTileSetModel.create({sources: [
  {url: january, bands: ["temperature"], period: "2024-01"},
  {url: february, bands: ["temperature"], period: "2024-02"},
]});
map.layerTree.addChild(new RasterTileSetLayer(series, {label: "Temperature"}));
series.getPeriods();                      // ["2024-01", "2024-02"]: the steps of a slider
await series.setPeriod("2024-01");        // the style stays; "temperature" now means January
```

### Saved as JSON

```ts
import {toManifest} from "ria-geotiff";

const json = JSON.stringify(toManifest(ndvi, {title: "NDVI"}));          // sources, bands, style: no secrets
const again = await GeoTiffTileSetModel.create({manifest: JSON.parse(json)});
map.layerTree.addChild(new RasterTileSetLayer(again, {label: "NDVI, reopened"}));
```

A manifest can also be a file next to the data: `GeoTiffTileSetModel.create({manifest: manifestUrl})`.

### Coming from `WMTSTileSetModel`

If you know LuciadRIA's `WMTSTileSetModel`, most of what you know still holds.

**The same**

- The base class: `GeoTiffTileSetModel` is a `RasterTileSetModel`.
- The layer: `new RasterTileSetLayer(model, {label})`, in 2D and 3D.
- The three HTTP options, with LuciadRIA's names and meaning: `credentials`, `requestHeaders`,
  `requestParameters`. They are given when the model is created, and the model has properties of the same names to
  change them later (`model.requestHeaders = {...}`).

**Different**

| `WMTSTileSetModel` | `GeoTiffTileSetModel` |
|---|---|
| `createFromURL(url, wmtsLayer, options)` | `create(spec, runtime?)`: the spec says what the data is, the runtime how to run it. The HTTP options go in the runtime |
| The server draws the tiles; a style is the server's | The style lives on the model: the spec's `style`, `model.getStyle()`, `model.setStyle(style)` |
| A model shows one layer of the server, in one of the server's styles | `setStyle` is asynchronous: it resolves when the style's statistics exist and the style is applied. No new model, and no requests while the bands are cached |
| One kind of model | A model is imagery or terrain for life (`terrain: true` in the spec). For the other kind make a twin over the same files: `model.toTerrain()`, `terrain.toImagery(style)` |

```ts
const token = ...;        // the application's token
const model = await GeoTiffTileSetModel.create({url}, {requestHeaders: {Authorization: `Bearer ${token}`}});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
```

---

## 4. Concepts

### 4.1 One model, two data types

`GeoTiffTileSetModel` is the only model class. LuciadRIA fixes the kind of a model when it is constructed, so a
model is **imagery** (the default) or **terrain** (`terrain: true` in the spec) for its whole life;
`model.isTerrain` says which. To show the same data both ways, make a **twin**: a second model over the same open
files and caches. `model.toTerrain(options?)` gives a terrain twin of an imagery model, `terrain.toImagery(style)`
an imagery twin of a terrain model, and `model.withStyle(style)` another imagery twin of an imagery model. Twins
share files, downloads, decoded blocks and decoded tiles, so showing one DEM as terrain and as a coloured layer
reads nothing twice.

`create` returns the type `GeoTiffTerrainModel` for a spec with `terrain`, and `GeoTiffImageryModel` otherwise.
Both are the one class `GeoTiffTileSetModel`: a layer, a list of models and `toManifest` take either. The types
only make the members that do not apply uncallable at compile time: `setStyle`, `withStyle`, `getLegend`,
`getResolvedStretches` and `addStyleChangeListener` on terrain; `toImagery` and `getTerrain` on imagery. A spec
whose kind the compiler cannot know (a manifest, a `terrain` that is a variable) gives the full type
`GeoTiffTileSetModel`.

- **Imagery** tiles form a quadtree of `tileSize` × `tileSize` pixel tiles (default 256; an integer from 16 to 4096,
  else `GeoTiffTileSetModel.create` rejects with a `RangeError`), in the model's reference.
  The quadtree starts at the north-west corner of the data extent and can reach past its east and south edges. Its
  deepest level has the pixel size of the finest source; each level above halves the resolution, up to level 0,
  which has as few tiles as cover the data. For each tile, every source is read from one image: the coarsest
  overview whose pixels are still at least as fine as the tile's pixels. That image is resampled onto the tile:
  bilinear by default, nearest neighbour for classes (found without being told, see
  [4.5](#45-styles)) or when the source sets `resampling: "nearest"`.
- **Terrain** tiles are delivered as LuciadFusion delivers elevation: 64 × 64 point samples per tile spanning the
  tile edge to edge (neighbouring tiles share their edge samples, so there are no seams), encoded as LuciadElev0
  PNG (see the [glossary](#12-glossary)). The values are used as metres (see [4.4](#44-elevation)).


### 4.2 Sources

`GeoTiffTileSetModel.create(spec, runtime?)` takes two things:

- The **spec** (`GeoTiffSpec`) says what the data is. It is plain JSON (except a `file` from memory and a style
  with functions), the same thing a manifest holds, and `model.spec` gives it back.
- The **runtime** (`GeoTiffRuntime`) says how to run it: credentials, signers, listeners, cache sizes, limits.
  It is optional, and nothing of it is ever written to a manifest. See [The runtime](#the-runtime) below.

The spec names exactly one of the following. The types enforce it: a spec with two of them does not compile, and
at run time it is refused with a `RangeError`.

| Field | Meaning |
|---|---|
| `url` | One GeoTIFF by URL; `bands` beside it describes that file |
| `file` | One GeoTIFF from memory: a `File`/`Blob`, an `ArrayBuffer` or an opened geotiff.js `GeoTIFF`; `bands` beside it describes it |
| `sources` | Several GeoTIFFs: as bands (different names), as a mosaic (the same name), over time (a `period` each) |
| `manifest` | A manifest: a spec saved as JSON ([4.9](#49-manifests)). Its URL, a `File`/`Blob`, JSON text or the parsed object |

Beside it, every spec may say:

| Field | Meaning |
|---|---|
| `style` | Imagery: a style, the id of a ready-made one (`"ndvi"`), or a function of the band names that returns a style ([4.5](#45-styles)). Not with `terrain` |
| `terrain` | `true`, or `{height, tileSize, noDataHeight}`: the model is terrain ([4.4](#44-elevation)) |
| `period` | The period shown first, for a time series ([4.8](#48-time-series)). Default: the last one |
| `reference` | The identifier of the coordinate reference of every source (`"EPSG:32633"`; `"CRS:1"` for a file without georeferencing, in pixel coordinates). It overrides what the files declare; it does not reproject |
| `tileSize` | Imagery: tile width and height in pixels, an integer from 16 to 4096. Default 256 |

With `sources`, a spec may also say `defaults`, `bandDescriptions` and `combine` (below), and carry what a
manifest carries (`title`, `description`, `attribution`, `styles`, `type`, `version`, `$schema`), which is not
used when the spec is opened.

**Unknown fields are refused, by name**, in the spec, its sources and the runtime: `The spec has no property
"stile". It may have: ...`. A typo is a `RangeError`, before any request.

A **source** (`GeoTiffSource`) is one file and what you know about it. Only `url` (or `file`) is required; every
other field is there for when you have it:

| Field | Meaning |
|---|---|
| `url` / `file` | Where the file is |
| `bands` | Its bands: names in file order, or descriptions ([4.3](#43-bands)) |
| `period` | The period it belongs to, for a time series ([4.8](#48-time-series)) |
| `scale`, `offset` | `value = raw * scale + offset`, for all its bands (a band description can say its own) |
| `nodata` | The raw value that means "no data". Default: the file's `GDAL_NODATA` tag |
| `resampling` | `"bilinear"` or `"nearest"`. Default: nearest for classes ([4.5](#45-styles)), bilinear otherwise. Ignored by terrain |
| `crsName` | Its coordinate reference (`"EPSG:2056"`), used when the file declares none |
| `lazy` | Open it only when it is needed (below). Needs `bands` |
| `sign` | Who signs the URL: the `id` of one of the runtime's `signers` ([recipe](#signed-urls)). A signing function goes in the runtime |
| `access` | `"none"`: never send the application's credentials, headers and parameters to this URL. A function that decides per request goes in the runtime ([section 9](#9-security-and-protected-data)) |
| `credentials`, `requestHeaders`, `requestParameters` | For this file only, instead of the runtime's. Never written to a manifest or to `model.spec` |

Everything except `file` and the three HTTP options is plain JSON: a list of sources can be saved, logged, sent,
and produced by anything.

**Defaults: what is true of every source, said once.** `defaults` may hold `nodata`, `resampling`, `scale`,
`offset`, `crsName`, `sign`, `access` and `lazy`. Each applies to every source that does not say otherwise.

**Band descriptions: what a band name means, said once.** `bandDescriptions` maps a band name to its `role`,
`aliases`, `title`, `unit`, `wavelength`, `dataType`, `scale`, `offset` and `statistics` ([4.3](#43-bands)). It
applies to every band of that name in every source, also to names that come from the file. A source then lists
names only; what a source says about its own band wins.

```ts
import type {SourcesSpec} from "ria-geotiff";

const spec: SourcesSpec = {
  sources: [{url: redUrl, bands: ["B04"]}, {url: nirUrl, bands: ["B08"], lazy: true}],
  defaults: {nodata: 0, crsName: "EPSG:32633", access: "none"},
  bandDescriptions: {
    B04: {role: "red", scale: 0.0001, offset: -0.1},
    B08: {role: "nir", scale: 0.0001, offset: -0.1},
  },
};
const model = await GeoTiffTileSetModel.create(spec);
```

**Combine: what the sources are to each other, stated.** Without `combine`, the names and periods decide: the
same band name in several sources is a mosaic, different periods are a time series. `combine` is optional and
states the intention; a list that is something else is refused with a `RangeError` that says what was found.

| `combine` | The list must be | Refused when |
|---|---|---|
| `"bands"` | Each band name in one source, no periods | A band name is in two sources; a source has a period |
| `"mosaic"` | Bands that are in several sources, side by side, no periods | A source has a period |
| `"time"` | Every source has its period, and there are at least two periods | A source has no period; there is one period |

Use it when the list is built by code: two dates without `period` are then refused instead of becoming one
mosaic in which the first date hides the second.

**Lazy sources.** A scene of thirteen bands should not open thirteen files to show true colour. A source with
`lazy: true` gives the model its bands without being opened: it is opened when a style, a twin or `getValuesAt`
first reads one of its bands.

```ts
const model = await GeoTiffTileSetModel.create({sources: [
  {url: redUrl, bands: ["red"]}, {url: greenUrl, bands: ["green"]}, {url: blueUrl, bands: ["blue"]},
  {url: nirUrl, bands: ["nir"], lazy: true},                               // opened by the first style that reads nir
]});
```

`lazy` is for bands, not for the tiles of a mosaic. The tiles of the bands shown are opened when the model is
created: the model needs every one of them to know what it covers, and LuciadRIA's first request is for the whole
of it. A mosaic of several hundred tiles therefore takes a while to open (one small request per file); see
[Performance and limits](#8-performance-and-limits).

At least one source must open at once. `getBandNames()` and `describeBands()` list the bands of lazy sources from
the start; `getBands()` lists what is open. Without a `style`, `create` shows the bands that are open.

**`model.spec`** is the spec of the model as it is now: the sources with their bands (what they share said once
in `defaults` and `bandDescriptions`), the style, period, terrain options, reference and tile size in use. Give
it to `create` to open the same model again. It is plain JSON, except a source's `file` (a model opened from
memory) and a style with functions, and it never holds credentials, headers, parameters or anything else of the
runtime. Reading it makes no requests. `toManifest(model, details)` is this spec in a manifest's envelope
([4.9](#49-manifests)).

```ts
const saved = JSON.stringify(model.spec);                    // a model opened from URLs
const again = await GeoTiffTileSetModel.create(JSON.parse(saved));
```

#### The runtime

The second argument of `create`. Everything in it is optional.

| Field | Meaning |
|---|---|
| `credentials`, `requestHeaders`, `requestParameters` | LuciadRIA's three HTTP options. Sent only to the origin of a URL the application gave for them ([section 9](#9-security-and-protected-data)). The model has properties of the same names to change them later |
| `access` | `(url, kind) => options or null`: decides per request what to send, replacing the default rule |
| `signers` | Signers for URLs that need a token: `{id, matches, sign, signs?}` ([recipe](#signed-urls)) |
| `rewriteUrl` | Rewrites every source URL before it is opened, after signing: a CORS proxy |
| `resolveReference` | Gives the WKT of a reference LuciadRIA does not know ([recipe](#unknown-coordinate-references)) |
| `resolve` | For a manifest: resolves each source URL yourself, to a URL or to the file itself |
| `onRequest`, `onProgress`, `onReadError` | Listeners: every request; files opened so far while `create` runs; read errors while browsing |
| `pool` | The geotiff.js decoder pool. Default: one pool shared by all models in browsers. `null` decodes on the main thread |
| `cache` | Memory: `tiles` (decoded tiles, MiB, default 256), `bytes` (fetched bytes per source, MiB, default 16), `blocks` (decoded file blocks, a count, default 96), `blockBytes` (decoded file blocks, MiB, default 128; since 1.1.0) |
| `limits` | Work: `concurrentReads` (default 24), `concurrentOpens` (files opened at the same time during `create`, default 8), `readSize` (the largest read, MiB, default 256: the blocks it decodes and the array it returns), `memory` (what the reads in flight decode together, MiB, default 512; since 1.1.0), `statisticsSize` (default 512) |
| `signal` | An `AbortSignal` that gives up creating the model |

```ts
const controller = new AbortController();    // controller.abort() from a Cancel button
const tileUrls: string[] = ...;              // the tiles of a large mosaic
const model = await GeoTiffTileSetModel.create({sources: tileUrls.map((url) => ({url}))}, {
  cache: {bytes: 2},                         // MiB per source: less memory for many files
  limits: {concurrentOpens: 16},             // storage that answers many requests in parallel
  onProgress: ({opened, total}) => console.log(`${opened} of ${total}`),
  signal: controller.signal,
});
```

When the signal aborts, `create` rejects with the signal's reason (an `AbortError`) and opens no more files. A
signal that is already aborted makes no request at all. A field that belongs in the runtime and is written in the
spec is refused with a message that says so; cache sizes and limits are checked before any request.

What `GeoTiffTileSetModel.create` requests for each source, before it resolves, is listed in the FAQ:
[What does GeoTiffTileSetModel.create() request?](#what-does-geotifftilesetmodelcreate-request-before-it-resolves).

In this guide, a **source** is one file of a model. The bands and expressions a style reads are called **value
sources** ([4.5](#45-styles)); `getStatistics()` returns one entry per value source.

### 4.3 Bands

Styles and expressions use band names, so say once, when the model is created, what the bands are. A band has
a **name**, and optionally a **role**, **aliases** and a description:

```ts
// Names, in file order: enough for most models.
{url: naipUrl, bands: ["red", "green", "blue", "nir"]}

// Descriptions, for those who have more to say (a catalog, a manifest):
{url: b04Url, bands: [{
  name: "B04",              // identity: what the data calls it. Used in styles, expressions and getValuesAt
  role: "red",              // meaning: a style may say "red" and find this band
  aliases: ["red_10m"],     // other names that find it
  band: 1,                  // which band of the file, from 1; default: its place in the list
  title: "Band 4 - Red", unit: "reflectance", wavelength: 0.665, dataType: "uint16",
  scale: 0.0001, offset: -0.1,
  statistics: {minimum: 0, maximum: 10000, mean: 1200, stddev: 600},   // of the raw values: a first stretch without reading pixels
}]}
```

- **Names are identifiers**: letters, digits and `_`, not starting with a digit; case sensitive. Without `bands`, a
  file's bands are its GDAL band descriptions (when every band has one, all unique and valid); else, for a colour
  image, `red`, `green`, `blue`, and `alpha` when the file declares its fourth band as alpha, so `"true-color"`
  and the other presets apply without naming the bands by hand; else `b1`…`bN`.
- **Said once**: what a name means can be written once for all sources in the spec's `bandDescriptions`
  ([4.2](#42-sources)), instead of in every source.
- **A band you do not list does not exist** in the model: it cannot be styled and is never read. With descriptions,
  `band` says which band of the file each one is, so `[{name: "nir", band: 4}]` takes only the fourth.
- **A style finds a band by its name, then by an alias, then by its role.** So `(nir - red) / (nir + red)` works on
  a model whose bands are called `B08` and `B04`, provided they have the roles. `model.resolveBand("red")` says what
  a name finds and how: `{name: "B04", via: "role"}`; it is never silent. `BAND_ROLES` lists the usual roles (the
  common names of Earth observation: `red`, `green`, `blue`, `nir`, `swir16`, …); any identifier may be a role.
- **One meaning each**: in one period, a role or an alias belongs to one band, and is not another band's name.
  `create` refuses a list that breaks this, naming the two bands.
- **For a user interface**: `model.describeBands()` gives every band once with its description, its periods and
  whether it is open (a band table); `model.getRoles()` the roles; `presetsFor(model)` the ready-made styles that
  fit; `model.getBands()` the details of the open bands, read from the files.

**The same band name in several sources is a mosaic**: where sources overlap, the first source with data at a pixel
wins (list order is priority), and the extent is the union. "Data" means a value that is not nodata, not NaN and
not hidden by the file's internal mask. This is how adjacent tiles of one dataset, or several scenes of one date,
become one picture. Sources without `bands` that hold the same bands are therefore a mosaic too.

**Different resolutions** are allowed: each source is resampled onto the tiles from its best-matching overview
([4.1](#41-one-model-two-data-types)). **Different references** are not: all sources must declare the same one,
else `GeoTiffTileSetModel.create` rejects with the code `"reference.mismatch"`. There is no reprojection: make one model
per reference.

### 4.4 Elevation

`terrain: true` in the spec turns the model into terrain: heights in metres, shown by LuciadRIA as the map's
elevation. `terrain: {height, tileSize, noDataHeight}` says how the heights are made. No LuciadRIA enum is needed.
Every example below adds only what the one before it lacks. All of them need:

```ts
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {GeoTiffTileSetModel} from "ria-geotiff";

const map = ...;   // your LuciadRIA WebGLMap
```

**1. One DEM file.** One band: that band is the height. Nothing else to set.

```ts
const demUrl = ...;   // URL of a DEM COG
const terrain = await GeoTiffTileSetModel.create({url: demUrl, terrain: true});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
```

**2. A DEM the user opened from disk.** `file` instead of `url`.

```ts
const demFile = ...;   // a File from <input type="file"> or a drop
const terrain = await GeoTiffTileSetModel.create({file: demFile, terrain: true});
```

**3. A DEM published as tiles.** Several single-band files form one mosaic. Where tiles overlap, the first URL wins.

```ts
const tileUrls: string[] = ...;   // the tiles of one DEM, in the same reference
const terrain = await GeoTiffTileSetModel.create({
  sources: tileUrls.map((url) => ({url})), terrain: true});
```

**4. Heights in feet.** Heights are used as stored; `scale` converts them to metres.

```ts
const terrain = await GeoTiffTileSetModel.create({
  sources: [{url: demUrl, scale: 0.3048}], terrain: true});
```

**5. A file with several bands.** Say which band is the height, by its name (`b2`, or the file's GDAL band
description). Without it, `GeoTiffTileSetModel.create` rejects with a `RangeError` that lists the band names.

```ts
const terrain = await GeoTiffTileSetModel.create({
  url: multiBandUrl, terrain: {height: "b2"}});
```

**6. Two DEMs combined.** Name the sources, then give the height as an expression: here a detailed lidar DEM,
with its holes filled from a national DEM.

```ts
const terrain = await GeoTiffTileSetModel.create({
  sources: [{url: lidarUrl, bands: ["lidar"]}, {url: nationalUrl, bands: ["national"]}], terrain: {height: "where(isnan(lidar), national, lidar)"}});
```

**7. A height where there is no data.** By default missing samples are delivered as nodata, and LuciadRIA shows
its default terrain there. `noDataHeight` (metres) replaces them instead.

```ts
const terrain = await GeoTiffTileSetModel.create({
  url: demUrl, terrain: {noDataHeight: 0}});
```

**8. The same DEM as terrain and as a coloured image.** A twin shares the files and decoded data, so nothing is
read twice. See [Terrain and a coloured view of the same DEM](#terrain-and-a-coloured-view-of-the-same-dem).

Details:

- **Band names**: as in 4.3. Several single-band files with no `bands` on any of them are one band named
  `elevation` (example 3). As soon as one source names its bands, the usual rules apply.
- **Units**: LuciadRIA expects metres. Values are used as stored, after the source's `scale` and `offset` (or the
  file's GDAL scale and offset tags); nothing else is converted.
- **No data**: nodata values, NaN, pixels outside every source and expressions that give NaN are missing. They are
  delivered as nodata in the LuciadElev0 encoding, or as `terrain.noDataHeight` when it is set.
- **Sampling**: heights are interpolated bilinearly, nodata aware, from the image of each source whose pixels best
  match the tile's sample spacing. A failed overview read falls back to a finer image, then to nodata.
- **Tiles**: 64 x 64 point samples per tile, as LuciadFusion serves elevation; `terrain.tileSize` changes it (an
  integer of at least 2, else a `RangeError`).
- **What applies**: `terrain`, `reference`, the runtime's `cache`, its HTTP and signing options. **Ignored**: the
  spec's `tileSize`, `limits.statisticsSize`, a source's `resampling`. A `style` is rejected (`RangeError`):
  terrain has no style, statistics or legend, so `getStyle()` returns null. `model.getTerrain()` gives the
  `height`, `tileSize` and `noDataHeight` in use.
- **Data that cannot be terrain**: colour images (RGB, YCbCr, ...) reject with a `GeoTiffModelError` whose code
  is `"elevation.invalid-band"`.
- **One elevation layer**: LuciadRIA shows one elevation layer at a time, so combine DEMs in one model
  (examples 3 and 6), not in several layers.

### 4.5 Styles

A style is a JSON object: what to compute per pixel, and how to colour it.

```ts
{
  render: {type: "rgb", red: "swir22", green: "nir", blue: "red", stretch: {type: "percentile", low: 2, high: 98}, gamma: 1.2},
  mask: [{band: "scl", values: [3, 8, 9, 10]}]
}
```

The pipeline per pixel: **value sources** (the bands or expressions the render reads: three for `rgb`, one for
`pseudocolor`, the `sources` of `custom`) → **mask** → **stretch** to 0..1 → **gamma** → **colour**.

| Render | For | Fields |
|---|---|---|
| `rgb` | Band combinations | `red`, `green`, `blue` (a band, an expression, or `{band \| expression, stretch, gamma}`), `stretch`, `gamma`, `saturation` |
| `pseudocolor` | One value per pixel: a band, an index, classes | `band` or `expression`, `stretch`, `colorMap`, `gamma` |
| `custom` | Full control (not JSON) | `sources`, `stretch`, `paint({values, n, ranges, out})` writes RGBA bytes |

**Stretches** map data values (after scale and offset) to 0..1; values outside are clamped. `[min, max]` or
`{type: "fixed", min, max}` (fixed), `{type: "percentile", low, high}` (the default when `stretch` is not set,
2–98 %), `{type: "stddev", n}` (mean ± n standard deviations, default 2), `{type: "minmax"}`. The last three need
statistics of the whole data extent, see [4.7](#47-statistics-caching-and-restyling). A class table ignores the
stretch.

**Colour maps** are data in the style: the **name of a ready-made ramp** (`colorMap: "rdylgn"`, `"viridis"`,
`"terrain"`; `RAMPS` of `ria-geotiff/ramps` holds them all, and an unknown name is a `StyleError` that lists
them), a **ramp** (`{stops: [{position, color}], blend, spacing}`), a **class
table** (`{type: "table", entries: [{value, color, label}]}`, values matched in float32 precision, so `0.1`
matches a stored float32 0.1) or a function `(t, value) => [r, g, b, a?]` (`t` is the position after `gamma`,
`value` the data value drawn there).

**Masks** hide pixels: `{band, values}`, `{band, bits}`, `{band, range}`, `{expression}`, `{geometry}` (a
polygon, below), optionally `invert`ed. A pixel is hidden when any rule hides it. Missing data (no-data values,
NaN, outside every source) is transparent. A mask rule without data at a pixel (NaN in its band, or in a band its
expression reads) hides it too, inverted or not: NaN is no data, and no data is hidden.

**Polygon masks** (since 1.3.0). `{geometry}` takes a GeoJSON area and hides the pixels outside it; with `invert`,
those inside it: show only a field, a municipality, a project area, or cut a restricted area out.

```ts
import type {GeoJsonArea} from "ria-geotiff";

const field: GeoJsonArea = ...;        // GeoJSON polygons, in CRS84
const restricted: GeoJsonArea = ...;
await model.setStyle({
    render: {type: "rgb", red: "red", green: "green", blue: "blue"},
    mask: [
        {geometry: field},                          // only the field is shown
        {geometry: restricted, invert: true},       // and this area of it is not
        {band: "scl", values: [3, 8, 9, 10]},       // nor its clouds
    ],
});
```

- **What it takes**: a GeoJSON `Polygon`, `MultiPolygon`, or a `Feature` or `FeatureCollection` of those, as plain
  JSON (a style with it is saved and reopened as any style, manifests included). A rule with `geometry` has no
  `band`, `values`, `bits`, `range` or `expression`.
- **Its reference**: CRS84 (longitude, latitude), as GeoJSON says, unless a legacy `crs` member names another one
  (`"EPSG:32633"`, `"urn:ogc:def:crs:EPSG::32633"`), as LuciadRIA's `GeoJsonCodec` reads it. One reference per rule,
  named on the outer object; a `crs` inside it (on a feature or its geometry) may only repeat it
  (`geojson.crs-conflict`). The image may be in any reference: the polygon is brought to it. A reference LuciadRIA
  does not know goes through `resolveReference`, as a file's does; still unknown: `geojson.crs-unknown` at the
  rule's `crs`. In CRS84 a latitude beyond ±90° is refused (`geojson.invalid`): GeoJSON gives the longitude first. WKT, or a LuciadRIA shape the user drew, is converted to GeoJSON by the application (for a shape,
  with LuciadRIA's `GeoJsonCodec`).
- **Which pixels**: a pixel is in or out by its **centre**, with no soft edge: nothing is blended or invented.
  Holes cut out; the parts of a MultiPolygon (islands) and the features of a collection add up, and parts that
  overlap do not cut holes in each other. Hidden pixels are no data: transparent, and left out of the statistics,
  so an automatic stretch follows the polygon.
- **How**: when the style is applied, the polygon is clipped to the image's footprint in its own reference, its
  vertices transformed once to the image's reference, and indexed. Edges are straight in longitude and latitude, as
  GeoJSON says (long edges are given extra vertices so they stay within a quarter of the finest pixel), not
  geodesics. A polygon is prepared once: re-applying a style with an equal polygon (the same coordinates, in the same
  object, an edited one put back, or a copy) reuses it; a polygon edited in place is seen as the new one it is.
  Large polygons are prepared in slices, without freezing the page.
- **Outside the image, or empty**: everything is hidden (with `invert`, nothing), as "outside the polygon" says;
  the console says so once ("the polygon … is outside the image"). Swapped longitude and latitude, or a polygon in
  another reference without its `crs`, are the usual causes.
- **The antimeridian**: a ring that crosses ±180° must be split there, as RFC 7946 asks; one with a longitude beyond
  ±180° or an edge jumping more than 180° is refused (`geojson.antimeridian`). An edge along ±180° (a world or
  polar polygon) does not cross it, and is taken.
- **Not for terrain**: a terrain model has no style, so no mask. `compileStyle` of the toolkit, alone, refuses a
  polygon rule with `style.unsupported` (the style is valid; only the model knows where each pixel is).
- **Saved in full**: a manifest holds the polygon in each style that has it (named `styles` included), so a large
  polygon in several styles makes a large manifest. `getValuesAt` ignores masks, polygon rules as the others.

**Ready-made styles by id.** Wherever a style is taken (the spec's `style`, `setStyle`, `withStyle`,
`toImagery`), the id of a preset is taken too: `"true-color"`, `"ndvi"`, and the others that `STYLE_PRESETS` of
`ria-geotiff/presets` lists. `presetStyle(id, mask)` is the long form, for a preset with a mask or one to edit.
Presets name bands by their roles, so the model needs bands with those names or roles. An unknown id is refused
with a `RangeError` that lists the ids.

```ts
await model.setStyle("ndvi");
await model.setStyle({render: {type: "pseudocolor", band: "nir", colorMap: "viridis"}});
```

**Classes are not blended.** A value between two class codes is a class that is not in the data, so class
rasters are read with nearest neighbour without being told:

- a file with a colour table (a palette file);
- a band that a style draws with a class table (`pseudocolor` with `band` and a table);
- a band that a mask rule tests by `values` or `bits`.

The last two take effect when the style is applied; what was read of such a band before is read again.
`resampling` on the source overrides it both ways, and `getBands()` shows the `resampling` in use.

**Default style.** Without `style`, `GeoTiffTileSetModel.create` chooses one from the names of the bands it opened
(those of `lazy` sources wait for a style that asks for them):

| Model | Default style |
|---|---|
| One file with one band and a colour palette (PhotometricInterpretation "palette") | The palette as a class table |
| Bands named `red`, `green` and `blue` | `autoStyle`: true colour, 2–98 % stretch, gamma 1.2 |
| Three or more other bands | `autoStyle`: the first three bands as red, green, blue (in band order), 2–98 % stretch |
| One or two bands | `autoStyle`: the first band in grey, 2–98 % stretch |

The 2–98 % stretch needs statistics, so `GeoTiffTileSetModel.create` reads the statistics sample before it resolves. Invalid styles
reject with a `StyleError` whose `path` names the property (`render.colorMap.stops[2].color: invalid colour
"blue"`).

### 4.6 Expressions

Band math in a safe grammar: the text is parsed, and only the grammar's operators, functions and band names can
come out of it. What is compiled is that tree, never the text; a tree given ready-made (`compileExpression` of
`ria-geotiff/toolkit`) is checked against the same grammar first.

```
(nir - red) / (nir + red)
2.5 * (nir - red) / (nir + 6 * red - 7.5 * blue + 1)
where(scl == 6, 1, 0)
nir@2026 - nir@2018
```

| | |
|---|---|
| Operands | numbers, `pi`, bands by name, alias or role; `name@period` for a band of a named period ([4.8](#48-time-series)) |
| Operators | `+ - * / ^` (or `**`), `< <= > >= == !=`, `&& \|\| !` |
| Functions | `abs sqrt log log10 exp floor ceil round sin cos tan atan atan2 pow min max clamp where mean isnan` |
| JSON form | `["/", ["-", "nir", "red"], ["+", "nir", "red"]]`; `["band", 4]` is `b4` |

Results that are not finite are no data. Comparisons and `&&`, `||`, `!` give 1 or 0.

**A comparison is never no data.** A comparison with NaN gives 0 (`!=` gives 1), and `where` treats NaN as false.
So a threshold such as `where(ndvi > 0.5, 1, 0)` gives a real 0 where the bands have no data: the area outside the
footprint is painted in the colour of 0, while the plain index leaves it transparent. To keep no data, test it
first and return a value that is NaN there:

```text
where(isnan(nir + red), nir + red, where((nir - red) / (nir + red) > 0.5, 1, 0))
```

`nir + red` is NaN wherever either band has no data, so the result is no data there, and 1 or 0 elsewhere. The same
rule lets an expression fill gaps on purpose, as in `where(isnan(lidar), national, lidar)` for terrain. Band names are case
sensitive. Invalid expressions throw `ExpressionError`, synchronously, from `parseExpression` and
`compileExpression` (both in `ria-geotiff/toolkit`); its `position` is the 0-based index of the offending character (the message says
`at character N`, 1-based). Inside a style the same problem is a `StyleError` with the style path.

### 4.7 Statistics, caching and restyling

- **Statistics** (count, min, max, mean, standard deviation and a 256-bin histogram per value source) are computed
  when a style has a `percentile`, `stddev` or `minmax` stretch. The sample is a grid with
  `limits.statisticsSize` (512) points along the longer side of the **whole data extent**, read from the overview of each source whose pixels match
  the grid spacing. NaN, nodata and pixels hidden by the style's mask are left out.
- **When**: before `GeoTiffTileSetModel.create`, `setStyle` and `withStyle` resolve. `setStyle` applies a new style **once its
  statistics exist**, so the layer never shows a fallback stretch. Statistics are kept per value source and mask,
  and the sampled band values are kept too: a new style over the same bands needs no reads for its statistics.
- **Declared statistics**: a band whose description has `statistics` (minimum and maximum, optionally mean,
  standard deviation and a histogram, of the raw values) is stretched from those without reading a pixel;
  `getStatistics()` marks them `declared: true`. `computeStatistics()` replaces them with statistics of the data.
  A style that computes (an expression) still samples. For a band none of whose files is open yet, one of its
  files is opened for the sample.
- **They do not follow the view**: colours stay the same while the user pans and zooms. For a stretch of the
  visible area call `computeStatistics(bounds)`
  ([recipe](#pixel-values-and-a-stretch-adapted-to-the-view)); later styles use that region until the next call, and
  twins made afterwards with `withStyle` start with that region and its statistics, so a swipe compares the same
  stretch.
- **Caches**, all shared with twins:

  | Cache | Holds | Size |
  |---|---|---|
  | Fetched bytes | 64 KiB blocks of each file, as downloaded | `cache.bytes` (16 MiB) per source |
  | Decoded blocks | File blocks decompressed by geotiff.js | `cache.blocks` (96) blocks and `cache.blockBytes` (128 MiB) for the model, whichever is reached first |
  | Decoded band tiles | Float32 band values of each rendered tile | `cache.tiles` (256 MiB) for the model |

  The sizes are the runtime's `cache`. Least recently used entries are dropped first. Switching between styles over cached bands costs no requests.
- **Reads in flight are shared and never cancelled**: LuciadRIA aborts pending tiles on every restyle, and the new
  requests need the same data.
- **8-bit RGB fast path**: an `rgb` style over three 8-bit bands of one file, without mask, saturation, nodata or
  scale/offset, on tiles whose pixels coincide with the pixels of an image of the file, goes straight from the bytes
  to RGBA through per-channel tables. The colours are the same as on the normal path; it is only faster.


### 4.8 Time series

Time is a dimension of the sources, not part of a band's name. Sources with the same band names and different
`period`s are those bands over time:

```ts
const model = await GeoTiffTileSetModel.create({sources: [
  {url: red2018, bands: ["red"], period: "2018"}, {url: nir2018, bands: ["nir"], period: "2018"},
  {url: red2024, bands: ["red"], period: "2024"}, {url: nir2024, bands: ["nir"], period: "2024"},
]});
```

- A period is a label of letters, digits, `-` and `_`: `"2024"`, `"2024-07"`, `"2024-Q3"`, `"2024-07-15"`.
  `model.getPeriods()` lists them, sorted. A source without a period belongs to every period.
- The model shows **one period**: `model.period`, at first the spec's `period`, else the last one. A
  style says `red`; it means the red band of the period shown.
- `await model.setPeriod("2018")` shows another period under the same style. It costs what a new style over new
  bands costs (statistics and the tiles in view), and nothing once those are cached. It resolves to `"applied"`,
  or to `"superseded"` when a later call overtook it.
- `combine: "time"` in the spec states that the list is a time series: a source without a period is then refused
  ([4.2](#42-sources)).
- `await model.withPeriod("2018")` gives a twin on another period, for a swipe of two dates.
- An expression may name a period itself: `nir@2024 - nir@2018`. Write the period as `periodId` gives it, with
  `_` for every other character (`nir@2024_07`), so that `-` always subtracts.
- `getValuesAt` gives the bands of the period shown by name, and those of other periods as `name@period`.
- Sources of periods that are not shown are natural `lazy` sources: they are opened when their period is.

### 4.9 Manifests

A manifest is a spec with `sources` as a JSON file, in an envelope: `type: "ria-geotiff/stack"`, `version: 1`,
and optionally `title`, `description`, `attribution` and named `styles`. It may hold everything such a spec
holds: `sources`, `defaults`, `bandDescriptions`, `combine`, `style` (a style or a preset id), `terrain`,
`period`, `reference`, `tileSize`. Nothing of the runtime is ever in it. Relative URLs resolve against the
manifest's URL (or `base`). What the spec says next to `manifest` (`style`, `period`, `terrain`, `tileSize`,
`reference`) overrides the manifest's. See the [manifest specification](manifest.md).

`toManifest(model, details)` is `model.spec` plus the envelope and the `details` (`title`, `description`,
`attribution`, `styles`). It writes the sources in their order, opened or not (URLs as given, bands as described,
`period`, `scale`, `offset`, `nodata`, `resampling`, `crsName`, `lazy`, `access: "none"`, and `sign`, a signer's
id), with what they share said once in `defaults` and `bandDescriptions`; `combine` when the spec stated it;
`tileSize`; `period` (the one shown); `reference` (when the model was opened with one); and the current style, or
for terrain `terrain`. It does not write anything of the runtime, a source's own `credentials`, `requestHeaders`
and `requestParameters`, or the `computeStatistics` region. It throws an `Error` for sources opened from a `File`
or `ArrayBuffer`, and for styles with functions; `model.spec` keeps those as they are.

**Compact manifests** (since 1.2.0). `toManifest(model, {compact: true})` leaves out what opening the manifest finds
again, and the model opens the same (pixels included):

- the bands of a source opened without `bands` (the file names them), each a bare name;
- the scale, offset and resampling a file's metadata gives;
- the style when it is the default of the period shown (for a palette file, its colour table), or a ready-made
  style's id (`"ndvi"`) instead of the style;
- the terrain options that are the defaults (`terrain: true` when all are);
- the period when it is the last.

What the application gave is always written (band names and descriptions, `nodata`, `scale`, `offset`,
`resampling`, `reference`, `tileSize`, `combine`, `lazy`). A plain COG becomes:

```json
{"type": "ria-geotiff/stack", "version": 1, "sources": [{"url": "https://example.com/image.tif"}]}
```

| Use | When |
|---|---|
| `toManifest(model, {compact: true})` | To save a layer in your application and reopen it there |
| `toManifest(model)` | To share or archive a model, or when the files may change |

A compact manifest relies on the files and on this library's defaults as they are when it is opened: a file whose
GDAL band descriptions change gives other band names (the full manifest names bands by their position), and a
default style is the one of the version that opens it.

---

## 5. Recipes

In the recipes, `map` is your LuciadRIA `WebGLMap`, `GeoTiffTileSetModel` is imported from `ria-geotiff`, and
`RasterTileSetLayer` from `@luciad/ria/view/tileset/RasterTileSetLayer.js`. `...` stands for a value of your
application. Recipes that only restyle start from a `model` already in a layer.

### One URL box for any source

`identifySource(urlOrFile)` tells what the user pasted (or dropped) with one range request for the first 64 KiB: a
GeoTIFF, a manifest, other JSON, or `unknown` with a reason for display (an HTTP status, an HTML page, CORS). For a
GeoTIFF, `cog` is the `CogProbe` of `probeCog`, from the same bytes. It returns the document it read, so nothing is
fetched twice, and never throws for what it cannot open.

```ts
import {identifySource, type GeoTiffSource} from "ria-geotiff";

const input = ...;   // what the user typed, or a dropped File
const found = await identifySource(input);
let model: GeoTiffTileSetModel | null = null;
switch (found.kind) {
    case "geotiff":
        if (!found.cog.isCog) console.warn(`Not a COG, it opens but zoomed-out views read more: ${found.cog.reasons.join("; ")}`);
        model = await GeoTiffTileSetModel.create(found.url ? {url: found.url} : {file: found.file!});
        break;
    case "manifest":   // found.problems lists what is invalid; create rejects an invalid manifest
        model = await GeoTiffTileSetModel.create({manifest: found.manifest, base: found.url});
        break;
    case "json": {
        // Not ria-geotiff's to open: a catalog document, a list of your own. Hand it to the code that knows it.
        const sourcesOf = (document: unknown, url?: string): Promise<GeoTiffSource[]> => ...;
        model = await GeoTiffTileSetModel.create({sources: await sourcesOf(found.document, found.url)});
        break;
    }
    case "unknown":
        console.log(`Cannot open it: ${found.reason}`);
}
if (model) map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Opened"}));
```

### Before opening a file: what it is, and whether it can be shown

`GeoTiffTileSetModel.infoFromURL(url)` and `GeoTiffTileSetModel.infoFromFile(file)` (a `File` the user picked or
dropped) read the header only, decode no pixel, and report facts; the application decides what to do with them.
`infoFromURL` also works on a `blob:` URL (it is read with range requests, as any other URL).

| Field | What it says |
|---|---|
| `projection` | `epsg` (`"EPSG:32633"`) when the file declares a code; `wkt`, the text of a `.prj` as it is (next to the URL, or given with `infoFromFile(file, {prj})`); `geoKeys`, the parameters of a projection without a code. A GeoTIFF holds no WKT itself |
| `view` | `"ok"`, `"zoomed-in-only"` (with `coarsestResolution`, the coarsest pixel size that can be shown) or `"too-large"`, with `problems` that have a `code` and `params`. Judged with `limits.readSize`, by the rule the model uses for each read: a COG is `"ok"` at any size |
| `cog`, `isCog` | Whether it is a COG, and why not |
| `fileSize`, `rangeRequests` | The size, and whether the server answers range requests (`false`: every read downloads the whole file) |
| `width`, `height`, `extent`, `tileMatrix` | Size in pixels, extent in the file's own coordinates, and each image with its pixel size |
| `fileBands` | Each band: name, data type, no-data, scale, offset, unit, and GDAL's statistics when the file has them |
| `compression`, `colour`, `canBeElevation` | How the file is stored, what its samples are, whether its values can be heights |

The flow of an application that lets users open files: info first; then the projection, which is the application's
part (load the definition of an EPSG code LuciadRIA does not know, parse a `.prj` text, or ask the user); then the
model.

```ts
import {addReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";

const file = ...;                                   // a File dropped on the map
const askUser = async (message: string): Promise<string | null> => ...;   // the application's own dialog
const info = await GeoTiffTileSetModel.infoFromFile(file);
if (info.view.status === "too-large") throw new Error(info.view.problems[0].message);
if (info.view.status === "zoomed-in-only") console.warn(info.view.problems[0].message);   // opens; shows closer in
let reference = info.projection.epsg;               // the application makes sure LuciadRIA knows it
if (!reference && info.projection.wkt) {
    addReference(parseWellKnownText(info.projection.wkt), "user:dropped");
    reference = "user:dropped";
}
reference ??= await askUser("This file states no coordinate reference: which one is it?");
const model = await GeoTiffTileSetModel.create({file, ...(reference ? {reference} : {})});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: file.name}));
```

`limits` and `tileSize` in the options judge `view` with the limits of the model you will create
(`infoFromFile(file, {limits: {readSize: 64}})`); by default, those of `create`.

### Imagery or terrain? A file you do not know

A user drops a file on the map. Whether it is a COG, whether it can be shown, and its projection, the info says
for certain. Whether its values are heights it cannot say: no GeoTIFF tag means "elevation". It gives clues, and the
application judges them. With clear clues it opens the file as terrain without a question; with none it asks once,
or opens it as imagery and offers terrain.

| Clue in the info | Weight | Why |
|---|---|---|
| `canBeElevation` | Rules out only | True for any plain numeric band, also 8-bit grey imagery, NDVI, temperature. False for RGB, palettes and colour models: those are never terrain |
| `bands === 1` | Needed | A DEM has one band. Several bands are imagery (or a stack of indices) |
| `fileBands[0].dataType` | Medium | `float32`, `int16`, `int32` are typical of DEMs; `uint8` almost never is |
| `fileBands[0].unit` | Strong | GDAL writes it when the producer gave one: `m`, `metre`, `meter`, `ft`, `foot`, `US survey foot` |
| `fileBands[0].name` | Strong when present | `elevation`, `height`, `altitude`, `dem`, `dtm`, `dsm` (often absent: `b1`) |
| `fileBands[0].statistics` | Supporting | Values between about -500 and 9,000 fit heights in metres; values within -1..1 (an index) do not |
| The file name | Supporting | `dem`, `dtm`, `dsm`, `elevation`, `alti` (`swissalti3d_…`, `Copernicus_DSM_…`) |

The guidelines, in the order an application meets them:

1. **Ask the info first**, before anything is read: `infoFromFile(file)` for a dropped or picked file,
   `infoFromURL(url)` for a URL (a `blob:` URL works too).
2. **Refuse what cannot be shown**: `view.status === "too-large"`. Say why with `view.problems[0]` (its `code` to
   translate, its `message` for a log), and suggest converting it with `gdal_translate -of COG`.
3. **Resolve the projection before anything else**: `projection.epsg`, else `projection.wkt`, else ask the user.
   This is the application's part, whatever the data turns out to be.
4. **Decide terrain from the clues, never from one alone.** Open as terrain without asking when the file has one
   numeric band and a unit of length or a name that means height. Ask once ("terrain or image?") when it has one
   numeric band and no such clue. Open as imagery otherwise. Remember the user's answer for that file name.
5. **Warn, do not refuse, for `"zoomed-in-only"`**: the file opens and shows closer in than
   `view.coarsestResolution`; say that converting it to a COG shows all of it at any scale.
6. **One terrain at a time.** LuciadRIA shows one elevation layer: when a terrain layer is already on the map, ask
   whether to replace it, or open the new file as imagery (a coloured relief).
7. **Let the user change their mind**: an imagery model becomes terrain with `model.toTerrain()`, and terrain is
   coloured with `terrain.toImagery(style)`, over the same files, without reading their headers again.

```ts
import {GeoTiffTileSetModel, type GeoTiffTileSetModelInfo} from "ria-geotiff";

type Kind = "terrain" | "ask" | "imagery";

/** Terrain when the clues are clear, a question when they are not, imagery otherwise. */
function kindOf(info: GeoTiffTileSetModelInfo, fileName: string): Kind {
    const band = info.fileBands[0];
    if (!info.canBeElevation || info.bands !== 1 || band.dataType === "uint8") return "imagery";
    const length = /^(m|metres?|meters?|ft|foot|feet|us survey foot)$/i.test(band.unit ?? "");
    const named = /elevation|height|altitude|\bdem\b|\bdtm\b|\bdsm\b/i.test(band.name) || /dem|dtm|dsm|elevation|alti/i.test(fileName);
    return length || named ? "terrain" : "ask";
}

const file = ...;                                                     // a File dropped on the map
const askUser = async (question: string): Promise<boolean> => ...;   // the application's own dialog
const info = await GeoTiffTileSetModel.infoFromFile(file);
if (info.view.status === "too-large") throw new Error(info.view.problems[0].message);
const kind = kindOf(info, file.name);
const terrain = kind === "terrain" || (kind === "ask" && await askUser(`Open ${file.name} as terrain?`));
const model = await GeoTiffTileSetModel.create({file, terrain});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: file.name}));
```

What 1.1.0 does not report: the file's vertical reference (`VerticalCSTypeGeoKey`, for example EGM96 heights),
which only heights carry. `projection.geoKeys` holds the keys only when the file declares no EPSG code.

### Offer the styles that fit the bands

```ts
import {presetsFor} from "ria-geotiff/presets";

const model = ...;                                   // a GeoTiffTileSetModel in a layer
const choices = presetsFor(model);                   // the presets whose bands the model has, by name or by role
if (choices.length) await model.setStyle(choices[0].id);   // by its id; opens the lazy sources the preset reads
```

Presets name bands by their roles (`red`, `nir`, `swir16`): give your bands those names or those roles.

A band may also be found under another name: Earth Search's `rededge1` (or a catalog's single `rededge` band) for NDRE's
`rededge071`, and `SCL` for `scl`. `presetsFor` then returns a copy whose `style` names your band, and `substituted` says
what it replaced (`kind: "equivalent"` or `"case"`), so you can tell your user when a band is only an equivalent:

```ts
import {presetsFor} from "ria-geotiff/presets";

const model = ...;                                   // a GeoTiffTileSetModel
const addChoice = (id: string, label: string): void => ...;   // your list of styles
for (const p of presetsFor(model)) {
  const note = p.substituted?.some((s) => s.kind === "equivalent") ? " (approximate: a band of another name)" : "";
  addChoice(p.id, p.name + note);                    // use p.style, or model.setStyle(p.id), which makes the same replacement
}
```

### A time series with a slider

```ts
const years = ["2019", "2020", "2021", "2022"];
const urlOf = (band: string, year: string): string => ...;               // your files
const model = await GeoTiffTileSetModel.create({
  sources: years.flatMap((period) => ["red", "green", "blue"].map((band) => (
    {url: urlOf(band, period), bands: [band], period, lazy: period !== years.at(-1)}))),   // only the year shown is opened
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Time series"}));
const slider = ...;                                  // an <input type="range"> over model.getPeriods()
slider.addEventListener("change", () => void model.setPeriod(model.getPeriods()[Number(slider.value)]));
```

Each period costs requests the first time it is shown (its files' headers, its statistics and the tiles in view),
and none afterwards while its tiles stay in the cache. To compare two dates side by side, swipe the model against
`await model.withPeriod("2019")`; to compute a change, name the periods: `nir@2022 - nir@2019`.

### Terrain and a coloured view of the same DEM

```ts
const demUrl = ...;                                  // URL of a single-band DEM
const terrain = await GeoTiffTileSetModel.create({url: demUrl, terrain: true});
const [height] = terrain.getBandNames();             // "b1", or the file's GDAL band description
const coloured = await terrain.toImagery({render: {type: "pseudocolor", band: height, stretch: {type: "minmax"},
  colorMap: "terrain"}});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
map.layerTree.addChild(new RasterTileSetLayer(coloured, {label: "Heights"}));
```

A terrain model has no style, so `setStyle` and `withStyle` do not compile on it: `toImagery(style)` makes the
imagery twin. The other way round, `await coloured.toTerrain()` makes a terrain twin of an imagery model.

### A class raster with a legend

```ts
import {WORLDCOVER_TABLE} from "ria-geotiff/ramps";

const landCoverUrl = ...;                            // URL of an ESA WorldCover COG
const model = await GeoTiffTileSetModel.create({
  sources: [{url: landCoverUrl, bands: ["landcover"]}],
  style: {render: {type: "pseudocolor", band: "landcover", colorMap: WORLDCOVER_TABLE}},
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Land cover"}));
model.getLegend();   // {kind: "classes", entries: [{value: 10, color: "#006400", label: "Tree cover"}, …]}
```

The class table makes the band a class band: it is read with nearest neighbour, so class codes are never
blended ([4.5](#45-styles)).

### Swipe against true colour

```ts
import {SwipeController} from "@luciad/ria/view/controller/SwipeController.js";

const model = ...;                                   // a GeoTiffTileSetModel with bands red, green, blue and an NDVI style
const analysisLayer = new RasterTileSetLayer(model, {label: "NDVI"});
const twin = await model.withStyle("true-color");                // a preset by its id; shares files and decoded tiles
const trueColorLayer = new RasterTileSetLayer(twin, {label: "True colour"});
map.layerTree.addChild(trueColorLayer);
map.layerTree.addChild(analysisLayer);
const swipe = new SwipeController();
swipe.layers = [[analysisLayer], [trueColorLayer]];
map.controller = swipe;
```

### Pixel values and a stretch adapted to the view

`getValuesAt` and `computeStatistics` take coordinates in the **model's reference** (`model.reference`), not view
pixels or map coordinates. Transform them first:

```ts
import {createPoint} from "@luciad/ria/shape/ShapeFactory.js";
import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
import {LocationMode} from "@luciad/ria/transformation/LocationMode.js";

// Values under the mouse.
const mapToModel = createTransformation(map.reference, model.reference);
map.domNode.addEventListener("mousemove", async (event) => {
  const rect = map.domNode.getBoundingClientRect();
  const viewPoint = createPoint(null, [event.clientX - rect.left, event.clientY - rect.top]);
  try {
    const p = mapToModel.transform(map.getViewToMapTransformation(LocationMode.CLOSEST_SURFACE).transform(viewPoint));
    const values = await model.getValuesAt(p.x, p.y);   // {bands: {red: 0.04, …}, sources: {"(nir - red) / (nir + red)": 0.71}}
    console.log(values ?? "outside the data");
  } catch {
    // not on the earth, or outside the domain of the model's reference
  }
});

// A stretch for the visible area: the statistics are recomputed for it, and the layer is redrawn.
await model.computeStatistics(mapToModel.transformBounds(map.mapBounds));
await model.computeStatistics();   // back to the whole data extent
```

`getValuesAt` reads the full-resolution image of each source, so each call costs range requests unless the blocks
are still among the fetched bytes in memory. Throttle it (for example to one call per 100 ms) on `mousemove`.

### Show an area only, or cut one out

A field the user drew, an administrative boundary, a project area: a polygon mask rule ([4.5](#45-styles)).

```ts
import type {GeoJsonPolygon} from "ria-geotiff";

const field: GeoJsonPolygon = {type: "Polygon", coordinates: [[[15.0, 59.5], [15.006, 59.5005], [15.0051, 59.5028], [15.0007, 59.5025], [15.0, 59.5]]]};
const style = model.getStyle()!;

// Only the field
await model.setStyle({...style, mask: [...(style.mask ?? []), {geometry: field}]});
// Everything but the field
await model.setStyle({...style, mask: [{geometry: field, invert: true}]});
// Back to the whole image: the rule removed
await model.setStyle({...style, mask: (style.mask ?? []).filter((rule) => rule.geometry === undefined)});
```

- **Another polygon**, or the same one edited: `setStyle` with it; the last call wins, as for any style, and a call
  overtaken by a newer one stops preparing its polygon at once (it resolves `"superseded"`). Only a new polygon is
  prepared again (16–60 ms for a field or a country); changing `invert`, another rule or the render reuses it. While
  the user drags a vertex, apply it on release or every 100–200 ms rather than on every move.
- **Statistics inside the polygon**: they follow the mask, so a percentile stretch is computed from the field's
  pixels only; `getStatistics()` gives them.
- **Faster, not slower**: the tiles a polygon hides entirely are not read at all.
- **A polygon from a drawing on the map** (a LuciadRIA shape): encode it with LuciadRIA's `GeoJsonCodec`. **WKT**: the
  application converts it to GeoJSON; the library takes GeoJSON only.
- **Very large polygons** (hundreds of thousands of vertices on the image, after the clip): they work, but each
  tile their boundary crosses costs more, and the library warns on the console. Simplify them to the image's
  resolution first.

### Save and reopen a session

```ts
import {toManifest} from "ria-geotiff";

const json = JSON.stringify(toManifest(model, {title: "My analysis"}));   // sources, bands, style
// Or only what the files and the defaults do not say (see 4.9): {compact: true}
const again = await GeoTiffTileSetModel.create({manifest: JSON.parse(json)});
map.layerTree.addChild(new RasterTileSetLayer(again, {label: "My analysis"}));
```

The manifest holds no secrets and nothing else of the runtime: pass `requestHeaders`, signers and cache sizes
again when you reopen it, as the second argument of `create`. See [4.9](#49-manifests) for what is not saved.
Without the envelope, `model.spec` is the same description as an object ([4.2](#42-sources)).

### Protected data and renewed tokens

```ts
const url = ...;            // a COG on a server that needs a token
const token = ...;          // the application's token
const model = await GeoTiffTileSetModel.create({url}, {requestHeaders: {Authorization: `Bearer ${token}`}});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Protected"}));
const renewed = ...;        // later, a fresh token
model.requestHeaders = {Authorization: `Bearer ${renewed}`};   // the next requests use it; nothing is re-read
```

### A token for the catalog, and another for the storage

A catalog's token is not its storage's. Sources that came from a catalog should say `access: "none"` (once, in
`defaults`), so that the runtime's `requestHeaders` never go to them. To give the storage its own token, give the
runtime an `access` function: it decides for every request of the model what is sent, replacing the default rule,
and returns `null` for none. It runs before every request, so it can return a renewed token; it may also return
a promise, for a token that has to be fetched first. A list of sources stays plain JSON: the function is in the
runtime, not on a source. A source's `nodata` may be `"nan"` for the same reason: JSON has no NaN.

```ts
const storageHost = ...;                             // host name of the storage that holds the COGs
const storageToken = (): string => ...;              // the application's current token for the storage
const urls: string[] = ...;                          // file URLs found in a catalog
const model = await GeoTiffTileSetModel.create({sources: urls.map((url) => ({url}))}, {
  access: (target) => (target.hostname === storageHost ? {requestHeaders: {Authorization: `Bearer ${storageToken()}`}} : null),
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Protected scenes"}));
```

### Signed URLs

For storage that takes a token in the URL (a SAS token, a signed URL), give the runtime a signer (`UrlSigner`:
`{id, matches, sign, signs?}`) and let the sources name it by its id. On a source, `sign` is always an id; the
signing function is in the runtime. The URLs in your list, in manifests and in logs stay unsigned.

```ts
import type {UrlSigner} from "ria-geotiff";

const storageHost = ...;                             // host name of the storage
const signedUrlFor = (url: string): Promise<string> => ...;   // asks your backend for a signed URL
const signer: UrlSigner = {
  id: "my-storage",
  matches: (url) => new URL(url).hostname === storageHost,
  sign: signedUrlFor,
};
const model = await GeoTiffTileSetModel.create(
  {sources: [{url: redUrl, bands: ["red"], sign: "my-storage"}, {url: nirUrl, bands: ["nir"]}]},   // by id, or by matches(url)
  {signers: [signer]});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Signed scenes"}));
```

A source is signed by the signer its `sign` names, else by the first signer whose `matches(url)` is true; a source
that names a signer the model was not given is refused, and so is one that names a signer that does not sign its
URL: a name in a manifest cannot send your signer, and its token, to a host it does not sign for. What a signer
signs when named is its `signs(url)` if it has one, else its `matches(url)`; give `signs` when the signer takes
no URL unprompted but signs for known hosts when asked by name. `sign` is called once when a source is opened, and again
when a read fails: the file is then reopened with the new URL and the read retried once. It is not called for every
request, so a signed URL must stay valid for a while. There is no default signer: a catalog library may provide the
ones for the storage it knows (for the Planetary Computer, see [section 13](#13-working-with-stac-catalogs-optional)).

### Servers without CORS

Route requests through a proxy you control: `rewriteUrl` in the runtime (`(url) => string`), for
the COGs and the `.prj` files next to them (signed first, then rewritten). It does not apply to the manifest URL:
serve that with CORS, or fetch it yourself and pass the JSON.

On a page served over https, browsers block `http://` URLs (mixed content): rewrite those to an https proxy too.

### Unknown coordinate references

LuciadRIA knows the common EPSG codes, not all of them (UTM zones of satellite data, national grids). Give
`resolveReference` in the runtime: it is called with the identifier a file declares when LuciadRIA does not know it, and returns the
WKT, which the library parses and registers under that identifier, so every later model uses it directly.

```ts
const url = ...;   // URL of a COG in a reference LuciadRIA may not know
const wktOf = async (identifier: string): Promise<string | null> => ...;   // e.g. from your own service; null when unknown
const model = await GeoTiffTileSetModel.create({url}, {resolveReference: wktOf});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
```

Without `resolveReference` (or when it returns `null`), `create` rejects with a `GeoTiffModelError` whose `code` is
`"reference.unknown"` and whose `identifier` names the code: register it yourself with LuciadRIA's `addReference` and
`parseWellKnownText`, then call `create` again.

The spec's `reference` is something else: an identifier (`"EPSG:32633"`) that overrides what the files declare.
It is a string, not a LuciadRIA reference object, so the spec stays JSON.

### Log or count requests

```ts
const url = ...;   // URL of a COG
let bytesAsked = 0;
const model = await GeoTiffTileSetModel.create({url}, {onRequest: (r) => {
    console.debug(`${r.method} ${r.kind} ${r.url} ${r.range ?? ""} → ${r.status ?? r.error} (${Math.round(r.ms)} ms)`);
    const m = /bytes=(\d+)-(\d+)/.exec(r.range ?? "");
    if (m) bytesAsked += Number(m[2]) - Number(m[1]) + 1;
}});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
```

`onRequest` receives a `RiaGeoTiffRequest` (`url`, `kind`, `method`, `range?`, `status?`, `ms`, `error?`) after every
request: of `GeoTiffTileSetModel.create` and the model's tiles (kinds `file` and `manifest`), `identifySource` and
`probeCog` (`source`) and `readManifest` (`manifest`). URLs are
reported unsigned, before `rewriteUrl` and without the added `requestParameters`; headers and credentials never.

### Remove a layer and free its memory

```ts
const layer = ...;   // a RasterTileSetLayer of a GeoTiffTileSetModel, on the map
map.layerTree.removeChild(layer);
(layer.model as GeoTiffTileSetModel).dispose();   // optional: frees its caches now, instead of at garbage collection
```

`removeChild` is enough when nothing else refers to the model: the garbage collector then frees the model and its
caches, and no timer or worker keeps it alive (measured in Chrome with a 2.6 GB COG: the same memory after removal,
with or without `dispose()`). Call `dispose()` when:

- **the application keeps a reference to the model** after the layer is gone (an undo stack, a list of opened
  files, a state store): its caches (up to `cache.tiles`, 256 MiB, and `cache.blockBytes`, 128 MiB) stay until that
  reference goes;
- **it wants the memory back at once**, before the next garbage collection (opening another large file next);
- **it has twins** (`toTerrain`, `toImagery`, `withStyle`, `withPeriod`): they share their caches, which are freed
  when the last twin is disposed, or when no twin is referenced any more.

A disposed model delivers no more tiles, so dispose a model only after its layer is removed. `model.isTerrain` tells a terrain model (no style; one elevation layer is
shown at a time) from imagery without importing a LuciadRIA enum.

### Migrating from 0.0.x

The tables of old and new names are on one page, [migration-0.x.md](migration-0.x.md): from 0.1.0 to 1.0.0 (the
options of `create`, the model's members, the errors), and from 0.0.x (the URL factory and the gradient, band
mapping and nodata setters, replaced by `GeoTiffTileSetModel.create` with a `style`).

---

## 6. API reference

The API reference is a browsable site generated from the documentation comments in the source code, so it always
matches the code. Build it with `npm run docs` and open `build/docs/index.html`. It holds this guide, the manifest
specification and every class, method, function, interface and type: each signature with the type of every
parameter and property, defaults, return types, the errors thrown, and examples. Search covers names and comments.

The reference is organised by topic:

| Entry point | Topics |
|---|---|
| `ria-geotiff` | Model, Input (the spec and the runtime), Sources, Bands, Manifests, Styles, Protected data, Errors |
| `ria-geotiff/ramps` | Ramps |
| `ria-geotiff/presets` | Presets |
| `ria-geotiff/toolkit` | Expressions, Colour maps, Statistics, `compileStyle`, `legendOf` |

Where to start:

| To | Read |
|---|---|
| Open data | `GeoTiffTileSetModel.create`, `GeoTiffSpec` (`UrlSpec`, `FileSpec`, `SourcesSpec`, `ManifestSpec`), `GeoTiffRuntime`, `GeoTiffSource`, `BandDescription` |
| Know a file before opening it | `GeoTiffTileSetModel.infoFromURL`, `GeoTiffTileSetModel.infoFromFile`, `identifySource`, `probeCog` |
| Show it | LuciadRIA's `RasterTileSetLayer`, with the model |
| Style it | `GeoTiffTileSetModel.setStyle`, `BandStyle`, `withStyle`, `getLegend`, `presetsFor` |
| Terrain | `TerrainOptions`, `toTerrain`, `toImagery`, `isTerrain`, `getTerrain` |
| List its bands | `describeBands`, `getBandNames`, `getRoles`, `resolveBand`, `getBands` |
| Move through time | `getPeriods`, `setPeriod`, `withPeriod` |
| Save it | `model.spec`, `toManifest`, `StackManifest` |

Conventions: `?` marks an optional parameter or property (defaults are in its description); `Promise<T>` means
the call is asynchronous and errors are rejections; band numbers (`band: 3`, `b3`) are 1-based, as in GDAL.

### The toolkit entry

`ria-geotiff/toolkit` holds the lower-level parts, for applications that build on them: a style editor that
checks an expression as it is typed, a legend drawn by hand, statistics of values of your own. It is documented
and tested, and **not part of the 1.0 freeze**: it may change in a minor release when the internals it exposes
change, and such a change is listed in the changelog. What the main entry exports does not change before 2.0.

| For | Functions |
|---|---|
| Expressions | `parseExpression`, `compileExpression`, `expressionBands`, `formatExpression`, `toExpressionNode` |
| Styles and legends | `compileStyle`, `legendOf` |
| Statistics | `computeStatistics`, `percentile`, `resolveStretch`, `statisticsFromSummary` |
| Colour maps | `resolveRamp`, `resolveColorTable`, `isColorTable`, `rampFromColors`, `rampFromValues`, `reverseRamp`, `sampleRamp`, `buildRampLut`, `LUT_SIZE`, `cssGradient`, `parseColor`, `formatColor`, `GREY_RAMP` |
| Terrain | `DEFAULT_ELEVATION_TILE_SIZE` |

```ts
import {ExpressionError} from "ria-geotiff";
import {expressionBands, parseExpression} from "ria-geotiff/toolkit";

const text = ...;                                    // what the user typed in a style editor
try {
    const bands = expressionBands(parseExpression(text));    // the band names the expression reads
    console.log(bands);
} catch (e) {
    if (e instanceof ExpressionError) console.log(`${e.message} (position ${e.position})`);
}
```

The error classes (`ExpressionError`, `ColorMapError`, `StyleError`) and the style types are in the main entry.

---

## 7. Errors

**One shape.** Every error of the library is a `RiaGeoTiffError`:

| Member | Holds |
|---|---|
| `code` | What kind of error it is, as a stable identifier (the table below). **Test this** |
| `params` | The values the message is made of, by name: `{identifier: "EPSG:25832"}` |
| `problems` | `RiaGeoTiffProblem[]`: `{code, params?, path, severity: "error" \| "warning", message}`, possibly empty |
| `cause` | The standard `Error.cause`: the error underneath (the network, geotiff.js, LuciadRIA), when there is one. Loggers and developer tools show it |
| `message`, `name` | The English text for developers and logs, and the class name |
| `details()`, `toJSON()` | The fields of the subclass that are set; all of it for `JSON.stringify(error)` |

`code` and `params` are the contract: they keep their meaning within a major version. Message texts may be
reworded, so do not test them.

**Sync or async.** Every method that returns a `Promise` reports problems by rejecting it, never by throwing:
`GeoTiffTileSetModel.create`, `setStyle`, `withStyle`, `toImagery`, `toTerrain`, `setPeriod`, `withPeriod`,
`computeStatistics`, `requestStatistics`, `getValuesAt`, `infoFromURL`, `readManifest`. One error box fits all:

```ts
import {RiaGeoTiffError} from "ria-geotiff";

const errorBox = ...;   // an element of your page
function showError(e: unknown) {
    if (!(e instanceof RiaGeoTiffError)) { errorBox.textContent = String(e); return; }
    errorBox.textContent = [e.message, ...e.problems.map((p) => `${p.severity} ${p.path}: ${p.message}`),
        ...Object.entries(e.details()).map(([key, value]) => `${key}: ${String(value)}`)].join("\n");
}
```

`RangeError` (wrong arguments) and the abort reason of a signal (an `AbortError`) are not library errors.

Functions that return a value throw synchronously: `toManifest`, and `compileStyle`, `parseExpression` and
`compileExpression` of `ria-geotiff/toolkit`. `validateManifest` returns problems instead of throwing. Errors while browsing are not thrown
at all: they go to read error listeners.

| Error | Raised by | Useful fields |
|---|---|---|
| `GeoTiffModelError` | `GeoTiffTileSetModel.create`, `toTerrain`, `infoFromURL`, and `setStyle` or `setPeriod` when a file they need cannot be opened | `code` (below), `identifier` (for `"reference.unknown"`), `pixelFormat` (for `"elevation.invalid-band"`), `cause` (the network or geotiff.js error) |
| `GeoTiffReadError` | Tile, statistics and `getValuesAt` reads, reported to `onReadError` / `addReadErrorListener` once per file and image (an outage: once each time it happens), never thrown | `url` (without added parameters), `fileIndex` (0-based), `image` (0 = full resolution), `recovery` (`retry` / `finerImage` / `nodata`), `cause` |
| `StyleError` | `GeoTiffTileSetModel.create`, `setStyle`, `withStyle`, `toImagery`, `toTerrain` (for the height), `compileStyle` | `path` (`render.red`, `mask[0].band`, `render.colorMap.stops[2].color`, `terrain.height`, `mask[1].geometry.coordinates[0][3]`, …); `code` `style.invalid`, or for a polygon mask rule `geometry.invalid`, `geometry.antimeridian`, `geometry.not-transformable` |
| `ExpressionError` | `parseExpression`, `compileExpression` (inside a style it becomes a `StyleError`) | `position`: 0-based index of the offending character, when known |
| `ColorMapError` | The colour map functions of the toolkit (`resolveRamp`, `rampFromValues`, …); inside a style it becomes a `StyleError` | `path` inside the colour map, `reason` |
| `ManifestError` | `GeoTiffTileSetModel.create({manifest})`, `readManifest` | `code` (below); for `"manifest.invalid"`, `problems`: `[{path, severity: "error", message}]`, `path` a JSON path such as `sources[0].url` |
| `RangeError` | `GeoTiffTileSetModel.create`, `setStyle` on a terrain model, `toTerrain`, `setPeriod`, `ramp`, `presetStyle` | `message` names the field, what was given and what is accepted: not exactly one source, an unknown field, a field that moved, a list that is not what `combine` says, a wrong band list, two bands with one role, a lazy source without `bands`, a signer that was not given, a period the model does not have, a missing height with several bands, a style with terrain, an invalid `tileSize`, cache size or limit, a relative manifest URL without a base, an unknown ramp or preset (the message lists the names) |
| `Error` | `toManifest` (a source from memory, a style with functions) | `message` |

**Codes.** For applications that branch on what went wrong, or translate messages:

| Code | Error | When | `params` | What to do |
|---|---|---|---|---|
| `file.load-failed` | `GeoTiffModelError` | A file cannot be fetched (network, CORS, HTTP status, refused redirect) or is not a TIFF | | Check the URL, CORS and credentials; `cause` says more |
| `file.bounds-missing` | `GeoTiffModelError` | A file has no georeferencing, or no EPSG reference (a user-defined projection, GeoKey 32767), no `crsName` and no `.prj` next to it | | Give the source's `crsName` (`"EPSG:2056"`), or the spec's `reference` (`"CRS:1"` for pixel coordinates) |
| `reference.unknown` | `GeoTiffModelError` | LuciadRIA does not know the reference | `identifier` | Give `resolveReference`, or register its WKT and call `create` again ([recipe](#unknown-coordinate-references)) |
| `reference.mismatch` | `GeoTiffModelError` | The sources declare different references | `references`: `{identifier, inputs}[]`, the numbers of the sources (first is 1) in each reference, the largest group first | One model per reference |
| `elevation.invalid-band` | `GeoTiffModelError` | Terrain from data that cannot hold heights (RGB, colour models) | `pixelFormat` | Use imagery, or another band |
| `read.failed` | `GeoTiffReadError` | Data of an open file cannot be read while browsing | `url`, `image`, `recovery` | See `recovery`, below |
| `read.too-large` | `GeoTiffModelError`, as the `cause` of a `GeoTiffReadError` | One read would decode more than `limits.readSize` (the blocks it touches, whole, and the array it returns) | | Convert the file to a COG, or raise `limits.readSize` ([FAQ](#can-i-open-a-geotiff-that-is-not-a-cog)) |
| `view.zoomed-in-only` | A problem (`warning`) in `view.problems` of the info | The file has no overview coarse enough: zoomed out further than `resolution`, its tiles are no data | `resolution` (file units per pixel) | It opens; to see all of it at any scale, convert it to a COG ([recipe](#before-opening-a-file-what-it-is-and-whether-it-can-be-shown)) |
| `view.too-large` | A problem (`error`) in `view.problems` of the info | Even at full resolution one tile's read is over `limits.readSize` (strips of thousands of rows) | `bytes`, `limit` | Convert it to a COG; nothing of it can be shown as it is |
| `style.invalid` | `StyleError` | A style does not fit the bands, or is malformed | `path` | |
| `geojson.invalid` | `StyleError` | The GeoJSON of a polygon mask rule is not an area: another type, a position that is not numbers, a ring of fewer than 3 distinct positions, a latitude beyond ±90° in CRS84 (longitude and latitude swapped) | `path` (`mask[0].geometry.coordinates[0][3]`) | Correct the GeoJSON at `path` |
| `geojson.antimeridian` | `StyleError` | A ring of a polygon in CRS84 crosses ±180° without being split there | `path` | Split the ring at the antimeridian (RFC 7946) |
| `geojson.position-not-transformable` | `StyleError` | A vertex of a polygon cannot be brought to the image's reference (far outside the projection's area) | `path`, `position`, `reference` | Clip the polygon to the area of the image first |
| `geojson.crs-unknown` | `StyleError` | The `crs` of a polygon names a reference LuciadRIA does not know, and `resolveReference` gave none | `path` (`mask[0].geometry.crs`), `identifier` | Give `resolveReference` in the runtime, or register the reference |
| `geojson.crs-conflict` | `StyleError` | A `crs` inside a polygon rule's area (a feature, its geometry) names another reference than the outer one | `path` | One `crs`, on the outer object |
| `style.unsupported` | `StyleError` | `compileStyle` of the toolkit was given a polygon mask rule: the style is valid, but only the model can apply it | `path` | Apply the style to a model |
| `expression.invalid` | `ExpressionError` | An expression is not in the grammar | `position` | |
| `colormap.invalid` | `ColorMapError` | A colour map is malformed | `path` | |
| `manifest.fetch-failed` | `ManifestError` | The manifest URL answers with an HTTP error status, or does not answer at all (then `cause` holds the network error) | `status`, for an answer | |
| `manifest.not-json` | `ManifestError` | The manifest text is not JSON | | `cause` is the `SyntaxError` |
| `manifest.too-large` | `ManifestError` | The manifest is larger than 32 MiB | | |
| `manifest.invalid` | `ManifestError` | The manifest is not valid | | `problems` lists each one with the same code, or `manifest.stac-unsupported` for a manifest of an earlier version that holds a STAC search |

Arguments that cannot be right are refused with a built-in `RangeError`, which has no code: they are mistakes in
the program, not conditions to show a user.

```ts
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {GeoTiffTileSetModel, RiaGeoTiffError} from "ria-geotiff";

const url = ...;   // what the user typed
try {
    const model = await GeoTiffTileSetModel.create({url});
    map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
} catch (e) {
    if (!(e instanceof RiaGeoTiffError)) throw e;                 // a RangeError is a mistake in the program
    if (e.code === "reference.unknown") console.log(`Give the definition of ${String(e.params.identifier)}`);
    else if (e.code === "file.load-failed") console.log("Cannot load the file", e.cause);
    else console.log(e.code, e.message);
}
```

Read error listeners (`onReadError`, `addReadErrorListener`) are shared with twins and receive errors of imagery and
terrain reads. Without any listener, each error is logged once with `console.warn`. Errors thrown by a listener are
caught and logged with `console.error`.

A read error says in `recovery` what the model does about it:

| `recovery` | When | What happens |
|---|---|---|
| `"retry"` | The request did not get through: the network, a busy browser, a server that says try later | The read is tried again after 0.5, 2, 5, 10, 20 and 30 s. The tile waits and is delivered whole. Nothing is drawn as "no data" in the meantime |
| `"finerImage"` | An overview of a file cannot be decoded | The same area is read from a more detailed image of the file |
| `"nodata"` | No image of the file can be decoded there, a read is larger than `limits.readSize`, or the requests failed through every try | The area is shown as no data |

So data that exists is not replaced by a gap because of a passing failure; a gap means the file could not be read
at all, and it is reported.

---

## 8. Performance and limits

**What costs requests.** All reads are HTTP range requests of whole 64 KiB blocks; a block read once stays in the
fetched-bytes cache (`cache.bytes`, 16 MiB per source) until it is pushed out. `cache` and `limits` below are
groups of the runtime, the second argument of `create`.

| Action | Requests |
|---|---|
| `GeoTiffTileSetModel.create`: opening | The header of each source (usually one block), at most `limits.concurrentOpens` sources at a time (default 8); one `.prj` request per source without an EPSG reference or `crsName` (signed and rewritten as the source) |
| `GeoTiffTileSetModel.create`, `setStyle`, `withStyle` with a statistics-based stretch | The statistics grid: a few blocks per source, from the overview that matches the grid |
| Viewing an area for the first time | The blocks of the tiles in view, from the overview that matches the zoom level |
| `setStyle` over bands already cached | None |
| `setStyle` reading new bands | Their statistics grid and the tiles in view |
| `getValuesAt` | One full-resolution read per source of the requested bands |
| `computeStatistics(bounds)` | The statistics grid over `bounds`, at a finer overview when the region is small |
| A polygon mask rule | None for the polygon; the tiles it hides entirely are not read (on the demo's COG, a field a tenth of its width: 4 requests instead of 90 for a level of 1,024 tiles) |

**Mosaics of many files.** Every file is opened when the model is created: one request each (measured on 1 km
terrain tiles: about 60 KB per file, 8 at a time, the default of `limits.concurrentOpens`), reported through
`onProgress`. A `signal` in the runtime gives up a long opening. LuciadRIA then starts with the
coarsest tile, which covers the whole mosaic and reads a piece of every file, 24 files at a time
(`limits.concurrentReads`); zoomed in, a view reads only the files under it. Measured against a public server, first
view from above included: 225 files in about 40 s, 768 in about 45 s, 1,280 in about 80 s, 4,096 in about 4 minutes
(and close to 1 GB of browser memory). A few hundred files is comfortable; several thousand is slow to start. The
times follow the network, not `limits.concurrentReads`.

**Costs in the browser.** Decoding runs in web workers (`pool`); one decoded block serves several tiles
(`cache.blocks`). Rendering a 256 × 256 tile from cached bands takes about 0.5–1 ms. 8-bit RGB files with fixed or
statistics stretches take the fast path (about as fast as a plain copy). `model.getPerformance()` reports tile
counts, cache hits and average read and render times.

**Polygon masks.** Preparing a polygon when the style is applied: a few milliseconds for a field or a country
(Switzerland at 1:10m, 749 vertices); large ones in slices (300,000 vertices, about a second spread over many
short tasks). Per 256 × 256 tile: 0.05–0.25 ms where the boundary crosses the tile (real borders of 2,000–36,000
vertices), less elsewhere; a tile outside the polygon's box costs nothing and is not read. The RGB fast path is
kept when polygons are the only mask rules. Above 200,000 vertices left on the image, each tile the boundary
crosses costs several milliseconds and the library warns on the console: simplify such polygons first. Measured on
an Apple M1 Max in Chromium; emulated slower devices (CPU 4× and 10× slower) keep these proportions
(`spikes/polygon-mask/ROUND-2.md`).

**Tuning.**

| Goal | Change |
|---|---|
| Fewer, larger reads and renders | `tileSize: 512` |
| Less memory | Lower `cache.tiles` (MiB), `cache.blocks` (count; a 1024 × 1024 Float32 block is 4 MiB), `cache.blockBytes` (MiB of decoded blocks, default 128), `limits.memory` (MiB the reads in flight decode together, default 512) and, for mosaics of many files, `cache.bytes` (MiB per source) |
| Smaller devices (phones) | Lower `limits.readSize` and `limits.memory`: files that do not fit are then judged `"zoomed-in-only"` or `"too-large"` by the info before they are opened |
| Instant restyling over a large area | Raise `cache.tiles` |
| Faster opening of models with many bands | `lazy: true` on the sources of the bands that are not shown first ([4.2](#42-sources)) |
| A first picture without a statistics read | `statistics` in the band descriptions ([4.3](#43-bands)) |
| A server that limits parallel requests, or one that welcomes more | `limits.concurrentReads` (default 24) for reads, `limits.concurrentOpens` (default 8) for opening files |
| A progress bar while a large mosaic opens | `onProgress: ({opened, total}) => …` |
| A Cancel button while a model opens | `signal`: an `AbortSignal` |
| Faster `GeoTiffTileSetModel.create` | A style with fixed stretches (`[min, max]`) needs no statistics reads |
| More precise stretches | Raise `limits.statisticsSize`, or `computeStatistics(bounds)` for the area of interest |
| Files that are slow to read | Convert to COG with overviews and 256 or 512 px blocks ([elevation-to-cog.sh](../scripts/elevation-to-cog.sh) for DEMs) |

**Limits**

- **One elevation layer** at a time in LuciadRIA: use one mosaic model for a tiled DEM.
- **One coordinate reference per model**: no reprojection; files in different UTM zones need one model each.
- **Axis-aligned grids only** (no rotated GeoTIFFs); no zip archives.
- **CORS**: servers must allow cross-origin range requests, or you need a proxy.
- **Memory grows with sources**: each source keeps up to `cache.bytes` (default 16) MiB of fetched bytes; for a
  mosaic of hundreds of files lower it (`cache: {bytes: 2}`).
- **What reads decode is bounded.** One read decodes at most `limits.readSize` (256 MiB), counting the blocks it
  touches whole (a strip spans the image width) and the array it returns; the reads in flight together at most
  `limits.memory` (512 MiB): a read waits its turn while the others hold the rest. A COG's reads decode a few MiB
  and never wait; a file without overviews, zoomed out, is read one or two reads at a time. Decoded blocks kept for
  reuse are bounded by `cache.blocks` and `cache.blockBytes`. No browser says how much memory is left: these are the
  application's limits, not the device's.

---

## 9. Security and protected data

**Credentials, headers and parameters** have LuciadRIA's names and meaning: `credentials` (`true` = `"include"`,
`false` or unset = `"same-origin"`, or a fetch mode), `requestHeaders` and `requestParameters`. Their type,
`HttpAccessOptions`, is the library's own, with LuciadRIA's three names. They are accepted in the runtime
(`create(spec, {requestHeaders})`), per source (`GeoTiffSource.requestHeaders`, …), and as model properties
(`model.requestHeaders = {...}` renews a token for the next requests).

They are sent **only to the origin of a URL the application gave for them**:

| Request | Gets the options? |
|---|---|
| `url`, `sources[i].url`, the `manifest` URL | Yes, on that URL's origin |
| Files a manifest lists on the manifest's origin | Yes |
| Files a manifest lists on another origin | No |
| A source that says `access: "none"` (a URL found in a catalog) | No |
| Any request, when the runtime has an `access` function | What the function returns for it; a source that says `access: "none"` still gets nothing |
| Token endpoints of signers | No |

A request carrying headers or parameters is sent with `redirect: "manual"`: a redirect on the same origin is followed
(at most 5); one to another origin is an error naming the host the options were withheld from. Browsers hide the
target of a manual redirect, so in a browser **any** redirect of such a request is refused, and `GeoTiffTileSetModel.create` rejects with
the code `"file.load-failed"`. Give the final URL instead. Requests without headers or parameters follow redirects normally.
The runtime's `access(url, kind)` function replaces the rule when given, except for sources that say
`access: "none"`.

**Renewing tokens.** Each kind of request has its own way:

| Requests | How to renew |
|---|---|
| GeoTIFFs of a model (and its twins) | Set `model.requestHeaders`, `model.requestParameters` or `model.credentials`: the next request uses them |
| Files on storage with its own token | The runtime's `access` function, which runs before every request; or a `UrlSigner`, called when the source is opened and after a failed read |
| The manifest URL | Fetched once, during `GeoTiffTileSetModel.create`, with the options given to it |

**Never stored, never shown**: manifests and `model.spec` never contain `credentials`, `requestHeaders` or
`requestParameters`, nor anything else of the runtime (`toManifest` does not write them, the schema does not allow
them); URLs in errors, `getBands()`, `model.spec`, manifests and `onRequest` reports are shown unsigned and without
the added parameters.

**Expressions are not code**: they are parsed by a fixed grammar and compiled from the validated tree; under a Content
Security Policy without `'unsafe-eval'` an interpreter is used. **Manifests are data**: validate manifests from
untrusted sources (`validateManifest`) and consider a `resolve` function in the runtime that only allows known
hosts. A source that names a signer is signed only when that signer signs for its URL
([Signed URLs](#signed-urls)).

---

## 10. Compatibility and versioning

| Component | Supported |
|---|---|
| LuciadRIA | Peer dependency `>=2024.1`: tested with LuciadRIA 2026.1; type-checked against 2024.1.0, 2025.0.0 and 2026.0.0 (`npm run check:ria-range` in the repository repeats the type check; the tests run on the release in `devDependencies` only) |
| geotiff.js | `~3.0.5`, read through a custom HTTP client with an explicit `blockSize` (geotiff.js #516) |
| Browsers | Current Chrome, Edge, Firefox and Safari (ES2022, web workers, `fetch` with range requests) |
| Manifest | Version 1 (`"type": "ria-geotiff/stack"`, `"version": 1`) |

The package follows semantic versioning, and the API is frozen from 1.0.0: no breaking change before 2.0.0.

- **Frozen**: the main entry `ria-geotiff`, `ria-geotiff/presets` and `ria-geotiff/ramps` (new presets and ramps
  may be added), and the manifest format version 1.
- **Additions** arrive as new optional fields, new values of text choices (`combine`, `resampling`, a render
  `type`, a `recovery`), new methods or new entry points.
- **Unknown fields are refused by name**, so a field of a later version is never silently ignored by an earlier
  one.
- **Errors**: `code` and `params` are the contract; message texts may be reworded.
- **`ria-geotiff/toolkit`** may change in a minor release ([section 6](#the-toolkit-entry)).
- **Deprecation**: a deprecated member keeps working for the rest of the major version and warns once on the
  console.

Code written against 0.1.0 or 0.0.x: see [migration-0.x.md](migration-0.x.md).

---

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Unknown coordinate reference EPSG:…` (code `reference.unknown`) | LuciadRIA does not know the CRS | Give `resolveReference` in the runtime, or register its WKT and retry |
| Code `reference.mismatch` | Sources in different references | One model per reference |
| `terrain.height is required with several bands` | Terrain from several bands | Name the band or give an expression: `terrain: {height: "b2"}` |
| `The spec has no …: it is now … in the runtime` (or `… in the spec`) | Code written against 0.1.0 | The message names the new place; the full table is in [migration-0.x.md](migration-0.x.md) |
| `The spec has no property "…". It may have: …` | A typo, or a field of the runtime written in the spec | Correct the name; runtime fields go in the second argument of `create` |
| `combine is "time", but … sources have no period` (and the like) | The list is not what `combine` says | Give each source its `period`, or correct `combine` ([4.2](#42-sources)) |
| Nothing loads from another domain; `Failed to fetch` | No CORS headers on the server | Use a proxy (`rewriteUrl`), or host the files with CORS |
| `identifySource` says "JSON that cannot be parsed" for a manifest that opens elsewhere, or `probeCog` says "the server answered N of the M bytes asked for" | The server compresses partial answers (206) while counting the range in uncompressed bytes, against HTTP (the npm `serve` does); a cache then cuts them short. Since 1.1.2 the probes avoid the browser cache and read a cut JSON document again | Serve without compressing partial answers (`serve -u`; nginx, Apache and S3 do not compress them) |
| `… redirects to … credentials … withheld` | A protected URL redirects to another host | Give the final URL, or decide with the runtime's `access` function |
| Terrain is flat | Another elevation layer is shown | Only one is shown; switch the other off |
| Washed-out or white image | Stretch from statistics of a much larger area | `computeStatistics(bounds)` for the area of interest |
| `StyleError: render.red: unknown band "nir"` | The model has no band of that name | `describeBands()` lists names, aliases and roles; name the bands at creation, or give them roles |
| A polygon mask hides everything (the console says the polygon is outside the image) | The polygon is not where the image is: coordinates in another reference without a `crs` member, or latitude and longitude swapped | GeoJSON is longitude first, CRS84 unless `crs` says otherwise |
| Code `geojson.antimeridian` | A ring crosses ±180° unsplit | Split it at the antimeridian (RFC 7946) |
| `ria-geotiff: the polygon at mask[0].geometry keeps … vertices` on the console | A very large polygon on this image | Simplify it to the image's resolution first; it works meanwhile |
| The storage returns 403 / 409 for a URL that needs a token | Unsigned or expired URL | Pass the signer in `signers` ([recipe](#signed-urls)); for the Planetary Computer, `DEFAULT_SIGNERS` of stac-finder |
| `… is to be signed by "x", but signers has …` | A source names a signer the model was not given | Pass that signer in `signers` |
| `… is to be signed by "x", but that signer does not sign URLs of …` | The source names a signer whose `signs(url)` (else `matches(url)`) refuses its URL | Remove `sign` from the source, or make the signer cover that host if it is yours |
| `StyleError: … unknown band "b1"` on a file you expected to have `b1` | The file has GDAL band descriptions, which become the band names | `getBandNames()`, or name the bands: `bands: ["red", "green", "blue"]` |
| An expression fails with `unknown band "nir@2024-07"` | In an expression `-` subtracts | Write the period as `periodId("2024-07")` gives it: `nir@2024_07` |
| A zoomed-out view of a large file is slow, or shows no data | The file is not a COG: no overviews inside it | `infoFromURL` / `infoFromFile` say it before opening (`view`, `cog.reasons`); convert it (`gdal_translate -of COG`), see [the FAQ](#can-i-open-a-geotiff-that-is-not-a-cog) |
| A large file that is not a COG makes the browser tab run out of memory | Too many large reads at once, or limits set too high for the device | Ask the info first and refuse `"too-large"`; keep `limits.readSize` and `limits.memory` at their defaults or lower them for small devices ([8. Performance and limits](#8-performance-and-limits)) |
| Colours change after `computeStatistics(bounds)`, or never adapt to the view | Statistics describe one region: the whole extent until you call it | Call it again for the new view, or without bounds for the whole extent |
| Class codes are blended at edges (values like 4.5) | A class raster the library could not tell is one: no colour table in the file, no class table or `values`/`bits` mask in the style (or `resampling: "bilinear"` on the source) | `resampling: "nearest"` on the source |
| Terrain heights look 3.3 times too high | The DEM is in feet | `scale: 0.3048` on the source |
| A whole file is downloaded | The server ignores range requests | Serve the file with HTTP range support |

### Frequently asked questions

#### What does GeoTiffTileSetModel.create() request before it resolves?

In order: the manifest (one request); then the header of each source that is not `lazy` (whole 64 KiB blocks,
usually one per source, at most `limits.concurrentOpens` sources at a time, default 8); one `.prj` request per URL source without an EPSG reference or `crsName`; and,
for imagery with a statistics-based stretch (the default style has one), the statistics grid. Nothing else is read
until LuciadRIA requests tiles. With a fixed stretch, or for terrain, `GeoTiffTileSetModel.create` reads no pixel data.

#### Why do (or don't) my colours change when I pan?

They do not change by themselves. Statistics-based stretches use statistics of the whole data extent, computed once.
`computeStatistics(bounds)` replaces them with statistics of a region; the colours then change once, and stay until
the next call. Call it from a map change listener (debounced) for a stretch that follows the view.

#### What happens when I call setStyle while tiles are loading?

The current style keeps drawing until the new style's statistics exist. Then the style switches and the layer is
invalidated. LuciadRIA aborts and re-requests the pending tiles, but their reads continue and are shared with the new
requests, so nothing is read twice. When several `setStyle` calls overlap, the last one wins: its promise
resolves to `"applied"`, and the earlier ones to `"superseded"`, without applying their style. A `StyleError` rejects the call and leaves the current style in place.

#### Which bands does a model have, and what are they called?

`model.getBandNames()`, or `model.describeBands()` for their descriptions. Names come from each source's `bands`
(for `url` and `file`, the spec's `bands`), else the file's GDAL band descriptions, else `red`, `green`, `blue`
(and `alpha`) for a colour image, else `b1`…`bN`. A style may
also use a band's aliases and its role. In a time series the names are the same in every period. Only the bands
that exist can be styled; bands that are not listed are never read.

#### What happens when sources overlap, differ in resolution, or differ in reference?

Overlap: sources with the same band name form a mosaic, and the first source with data at a pixel wins. Resolution:
each source is resampled onto the tiles from its best-matching overview; the finest source sets the deepest level.
Reference: all sources must declare the same one, else `GeoTiffTileSetModel.create` rejects with the code `"reference.mismatch"`. There is no
reprojection, but the model itself is shown on a map in any reference: LuciadRIA reprojects the tiles.

#### How do I give the values under the mouse to the user?

Transform the view point to the model's reference and call `getValuesAt(x, y)`, see the
[recipe](#pixel-values-and-a-stretch-adapted-to-the-view). The values are after scale and offset; missing data is
NaN; outside the data the result is null.

#### Which of my credentials go where?

The runtime's `credentials`, `requestHeaders` and `requestParameters` go to the URLs you gave (`url`, sources, the
manifest) and, for a manifest, to the files it lists on its own origin. A source that says `access: "none"` gets
nothing. With an `access` function in the runtime, each request gets what the function returns. See [section 9](#9-security-and-protected-data).

#### Does a twin cost requests?

`toTerrain()` makes no requests. `withStyle(style)` (and `toImagery(style)`) computes the statistics of its style over the whole data
extent, which reads the statistics grid of its bands (often from the fetched bytes in memory). Tiles already decoded
for one model are reused by the other.

#### Can I open a GeoTIFF that is not a COG?

Yes, with `GeoTiffTileSetModel.create`: any GeoTIFF that geotiff.js reads, with georeferencing (or `reference`). A file without overviews
is read at full resolution even when zoomed out, and a file in strips reads more per tile, so both are slower.
`GeoTiffTileSetModel.infoFromURL` reports `isCog`. Convert large files to COGs with GDAL.

How large is safe without overviews? Ask the file first: `infoFromURL` / `infoFromFile` give `view`, `"ok"`,
`"zoomed-in-only"` (with the coarsest pixel size it can be shown at) or `"too-large"`, before anything is read.
Zoomed out, one read decodes the whole image: its blocks (width × height × bands × bytes per sample, which
`getModelInfo().zoomedOutBytes` gives) and the array returned, about twice that. No read decodes more than
`limits.readSize` (256 MiB by default): about 6,500 × 6,500 pixels of 8-bit RGB, 8,000 × 8,000 of one 16-bit band,
5,700 × 5,700 of one Float32 band. A larger file still opens, but its zoomed-out tiles are shown as no data,
reported as a `GeoTiffReadError` whose `cause` is an error with the code `"read.too-large"`, and it appears once
zoomed in. A file in strips of thousands of rows can be over the limit even at full resolution (`"too-large"`).
Raising `limits.readSize` trades this for the risk of the browser tab running out of memory; `limits.memory` keeps
the reads in flight together within a budget. Overviews kept in a separate `.ovr` file are not read yet: convert
the file to a COG (below) to see all of it at any scale.

#### Is my file a COG?

`(await probeCog(urlOrFile)).isCog` (or `identifySource(urlOrFile)`'s `cog` for a GeoTIFF) answers by reading the header only: one range request (or `Blob` slice) for the
first 64 KiB, and at most one more read when the directories continue beyond it; `bytesRead` says how much. The
required checks are: a TIFF or BigTIFF (`tiff`), tiles rather than strips (`tiled`), every directory before the image
data so the header is read in one go (`headerFirst`), and overviews when the image is larger than one tile
(`overviews`). `gdalLayout` reports GDAL's layout note but is never required. The file name is not a criterion: URLs
often have no extension, signed URLs end in a query, and names can be wrong. `reasons` has one sentence per failed
check, for display. `infoFromURL(...).isCog` and `getModelInfo().isCog` use the same checks.

The probe reads the header only, and not all of it when the directories are spread through the file (each one
after its image data, as some writers place them): it then stops after its second read. `headerFirst` is false
(right: such a file needs several reads to open). If no overview was among the directories it reached,
`overviews` is false and the reason says "overviews not found in the first N KiB read" (before 1.1.1: "no
overviews", even when the file had them further on). `infoFromURL`, `infoFromFile` and `getModelInfo` read every
directory: their `cog` reports the overviews the file has, as their `tileMatrix` lists them, and `view` is judged
from them. To convert a file:

```bash
gdal_translate -of COG in.tif out.tif
```

---

## 12. Glossary

| Term | Meaning |
|---|---|
| **COG** | Cloud Optimized GeoTIFF: a tiled GeoTIFF with overviews and its header first, readable by range requests |
| **Overview** | A reduced-resolution copy of the image inside the COG, used when zoomed out |
| **Band** | One channel of a raster (red, near-infrared, a month, a class code) |
| **Source** | One file of a model, with what is known about it ([4.2](#42-sources)) |
| **Lazy source** | A source that is opened when a style first reads its bands |
| **Mosaic** | One band from several sources; the first source with data at a pixel wins |
| **Name / role / alias** | A band's identity, its meaning (`red`, `nir`), and other names that find it ([4.3](#43-bands)) |
| **Twin** | A second model over the same files and caches, with another style, another period, or of the other kind (`toTerrain`, `toImagery`) |
| **Spec** | The first argument of `create`: what the data is, in plain JSON ([4.2](#42-sources)) |
| **Runtime** | The second argument of `create`: how the model is run (credentials, signers, listeners, caches, limits). Never in a manifest |
| **Stretch** | The mapping of data values to the 0..1 display range |
| **Ramp** / **class table** | A colour gradient over the stretch / an exact value-to-colour mapping |
| **STAC** | SpatioTemporal Asset Catalog: JSON catalogs of geospatial data; one place a list of sources can come from ([section 13](#13-working-with-stac-catalogs-optional)) |
| **Manifest** | A ria-geotiff JSON file holding the spec of one model, in an envelope (`type`, `version`, a title) |
| **Value source** | A band or expression a style reads; statistics are kept per value source ([4.5](#45-styles)) |
| **Statistics** | Count, min, max, mean, standard deviation and histogram of a value source, from a coarse grid over the data extent |
| **Block** | A tile of the GeoTIFF file itself (for example 512 × 512 pixels); not a LuciadRIA tile |
| **Tile** | A tile of the model's quadtree, as LuciadRIA requests it (`tileSize`, default 256 pixels) |
| **Model reference** | The coordinate reference of the model (`model.reference`), from the files' EPSG code; `getValuesAt` and `computeStatistics` take coordinates in it |
| **Period** | The time a source belongs to, as a label (`2024`, `2024-07`, `2024-Q3`, `2024-07-15`); a model shows one period at a time ([4.8](#48-time-series)) |
| **LuciadElev0 PNG** | LuciadFusion's elevation tile encoding: a 16-bit greyscale PNG with a `biNy` chunk giving the height range; sample value 0 is nodata |
| **LTS** | LuciadFusion's tile service, whose elevation tile layout terrain models follow |

---

## 13. Working with STAC catalogs (optional)

ria-geotiff has no STAC client, on purpose: a model opens a list of sources and never knows where the list came
from. That keeps the choice with you:

- **Write the list yourself.** A STAC item is JSON; for many applications a few lines are enough (below).
- **Use any STAC library** you like for searching, then map its results to sources.
- **Use [`stac-finder`](https://github.com/felipecarrillo100/stac-finder)**, a separate package by the same author.
  It is not a dependency of ria-geotiff and nothing here needs it; it has a helper, `cogSources`, that does the
  mapping with the details real catalogs need.

### By hand

What a source needs is in the item: the asset's `href`, and whatever you want to say about its bands.

```ts
import type {GeoTiffSource} from "ria-geotiff";

const item = await (await fetch(itemUrl)).json();    // a STAC item (itemUrl: its URL)
const wanted: Record<string, string> = {B04: "red", B08: "nir"};        // asset key → the role it plays
const sources: GeoTiffSource[] = Object.entries(wanted).map(([key, role]) => ({
  url: item.assets[key].href,
  bands: [{name: key, role}],
}));
const model = await GeoTiffTileSetModel.create({
  sources,
  defaults: {access: "none"},                        // URLs found in a catalog: never get the application's credentials
  style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9]}},
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: item.id}));
```

Several items of one date: the same names in more sources, which makes a mosaic. Several dates: a `period` on each
source, and `combine: "time"` to have a forgotten period refused. What is true of every file goes in `defaults`
(`nodata`, `crsName`, `access`), and what a band name means in `bandDescriptions`, once each. What a catalog states
and a spec can carry:

| In the STAC item | In the spec |
|---|---|
| `assets[key].href` | `url` |
| The asset key; `eo:bands[].common_name` (or `bands[].eo:common_name`) | A band's `name`; its `role` |
| `raster:bands[].scale`, `offset`, `nodata`, `data_type`, `unit`, `statistics` | The band's `scale`, `offset`, `dataType`, `unit`, `statistics` (in the source's `bands`, or once in `bandDescriptions`); the source's `nodata` (or `defaults.nodata`) |
| `proj:code` (or `proj:epsg`) | `crsName` (on the source, or `defaults.crsName`) |
| `properties.datetime` | `period`, at the granularity you choose |
| Classification assets, masks | Nothing when a style draws them with a class table or tests them in a mask: they are then read with nearest neighbour ([4.5](#45-styles)). Else `resampling: "nearest"` |

### With stac-finder

This is one option, not a requirement: everything above works without it.

```bash
npm install stac-finder ogc-cql2
```

```ts
import {StacClient, DEFAULT_SIGNERS} from "stac-finder";
import {cogSources} from "stac-finder/cog";
import {GeoTiffTileSetModel} from "ria-geotiff";

const area = ...;                                    // [west, south, east, north] of the view
// Find: connect, search, pick. All of this is stac-finder; see its documentation.
const client = await StacClient.connect("https://earth-search.aws.element84.com/v1");
const found = await client.select({collection: "sentinel-2-c1-l2a", area, datetime: "2024-07", maxCloud: 20, pick: {coverage: "best"}});

// Hand over: items become a spec, plain JSON.
const {spec, bands, notes, skipped} = cogSources(found.items);

// Open: ria-geotiff, as with any other spec.
const model = await GeoTiffTileSetModel.create(spec, {signers: DEFAULT_SIGNERS});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Sentinel-2"}));
await model.setStyle("ndvi");
```

`cogSources(items, options)` returns `{spec, from, bands, periods, reference, elevation, notes, skipped}`. `spec`
goes straight into `create`, as it is or with a field added: `create({...spec, style: "ndvi"}, runtime)`, or for
terrain `create({...spec, terrain: true}, runtime)`.

What `cogSources` fills in, so you do not have to:

- **Bands**: named by their asset key, with the role the catalog gives (so the NDVI above works on Earth Search,
  where the assets are `red` and `nir`, and on the Planetary Computer, where they are `B04` and `B08`), aliases,
  title, unit, wavelength, data type, scale, offset and statistics, said once in the spec's `bandDescriptions`.
  `bands` lists them for a band table.
- **Said once**: what all sources share (the coordinate reference, the signer, the no-data value) is in the
  spec's `defaults`, and `combine` states what the files are to each other.
- **Laziness**: true colour (or the bands you ask for with `open`) is opened at once, in every item of a mosaic;
  the files of the other bands are `lazy`. The `setStyle` above opens the `nir` files.
- **Mosaics and time series**: several items are a mosaic; `cogSources(items, {per: "month"})` gives each source its
  period, `periods` lists them, and `model.setPeriod(...)` moves through them. Items of several dates that were not
  grouped with `per` are reported in `notes` (code `cog.dates-as-mosaic`).
- **Classes and masks** get nearest resampling.
- **Access**: the option `access` is `"none"` (the default) or `"application"`. With `"none"` the spec says
  `access: "none"` for every source, in `defaults`, so the catalog's token never reaches the storage. With
  `"application"` that is left out: the runtime's HTTP options, or its `access` function, then apply to the files.
  Sources that need signing name their signer (`sign: "planetary-computer"`), which is why `DEFAULT_SIGNERS` goes
  to the runtime.
- **What it left out**, in `skipped` with a code: files a browser cannot reach, items in another coordinate
  reference (a model has one). `elevation` says when the data looks like terrain, to open it with
  `create({...spec, terrain: true}, runtime)`; `from` says which item and asset each source came from.

The spec is plain JSON: log it, edit it, or save the model with `toManifest` and reopen it later without the
catalog. One URL box for both worlds: `identifySource` reports a STAC document as `{kind: "json", document}`, and
`identifyStacDocument(document, url)` of stac-finder says which kind of STAC document it is.

A token for the catalog goes to `StacClient.connect(url, {requestHeaders})`; ria-geotiff never sees it.

# ria-geotiff developer guide

ria-geotiff brings Cloud Optimized GeoTIFFs (COGs) into [LuciadRIA](https://www.luciad.com/). It streams the files
straight from where they are published, reading only the parts in view with HTTP range requests, and turns them into
LuciadRIA raster models: imagery styled with band math in the browser, or terrain.

A model opens **a list of files**: one file, several files as bands, the tiles of a mosaic, the same bands over
time. Where the list comes from is yours to decide: typed by hand, saved as a small JSON manifest, or built from a
catalog by any library or by your own code ([section 13](#13-working-with-stac-catalogs-optional) shows one way).

**Contents**

1. [Overview](#1-overview)
2. [Installation and setup](#2-installation-and-setup)
3. [Quick start](#3-quick-start)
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

## 1. Overview

### What it does

| You have | You call | You get |
|---|---|---|
| One COG: an orthophoto, a DEM, a single-band raster | `GeoTiffTileSetModel.create({url})` | Imagery with an automatic style, or terrain (`dataType: ELEVATION`) |
| Several COGs: bands in separate files (Sentinel-2, Landsat), tiles of one dataset | `GeoTiffTileSetModel.create({sources})` | Composites and indices from named bands; files with the same band name form a mosaic |
| The same bands at several dates | `sources` with a `period` each | A time series: one period shown at a time, `setPeriod` for a slider |
| A dataset description to share | `GeoTiffTileSetModel.create({manifest})` | The create options as a JSON file, opened in one call |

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

| Import | Contains |
|---|---|
| `ria-geotiff` | `GeoTiffTileSetModel`, sources and band descriptions, styles, expressions, colour-map functions, statistics, manifests, errors |
| `ria-geotiff/ramps` | Optional ready-made colour ramps and class tables (plain data) |
| `ria-geotiff/presets` | Optional ready-made styles: composites, indices, class styles, cloud masks |

---

## 2. Installation and setup

```bash
npm install ria-geotiff @luciad/ria
```

- **LuciadRIA is a peer dependency.** ria-geotiff never bundles it; your application provides one copy. Supported:
  LuciadRIA 2024.1 or later (built and tested with 2026.1.2). With Vite, add `resolve: {dedupe: ["@luciad/ria"]}`.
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

One factory, `GeoTiffTileSetModel.create(options)`, and the model goes into a LuciadRIA `RasterTileSetLayer`. Each
step below adds one option to the one before; stop where your data stops.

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
the data. Band names come from the file: its GDAL band descriptions, else `b1`…`bN`.

### Name the bands, style them

```ts
import {ramp} from "ria-geotiff/ramps";

const naipUrl = ...;      // a 4-band aerial image
const model = await GeoTiffTileSetModel.create({
  url: naipUrl,
  bands: ["red", "green", "blue", "nir"],                       // in file order
  style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9], colorMap: ramp("rdylgn")}},
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "NDVI"}));

// Restyling costs no request while the bands are in the cache.
await model.setStyle({render: {type: "rgb", red: "nir", green: "red", blue: "green"}});
```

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
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";

const demUrl = ...;       // a single-band DEM
// Capabilities first, when you do not know the file: size, bands, data type, reference (reads the header only).
const info = await GeoTiffTileSetModel.infoFromURL(demUrl);
const terrain = await GeoTiffTileSetModel.create({url: demUrl, ...(info.canBeElevation ? {dataType: RasterDataType.ELEVATION} : {})});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
```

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

---

## 4. Concepts

### 4.1 One model, two data types

`GeoTiffTileSetModel` is the only model. LuciadRIA fixes a model's `dataType` when it is constructed, so a model is
**imagery** (`RasterDataType.IMAGE`, the default) or **terrain** (`RasterDataType.ELEVATION`) for its whole life.
To show the same data both ways, make a **twin**: a second model over the same open files and caches.
`model.asElevation()` gives a terrain twin, `model.withStyle(style)` an imagery twin. Twins share files, downloads,
decoded blocks and decoded tiles, so showing one DEM as terrain and as a coloured layer reads nothing twice.

- **Imagery** tiles form a quadtree of `tileSize` × `tileSize` pixel tiles (default 256; an integer from 16 to 4096,
  else `GeoTiffTileSetModel.create` rejects with a `RangeError`), in the model's reference.
  The quadtree starts at the north-west corner of the data extent and can reach past its east and south edges. Its
  deepest level has the pixel size of the finest source; each level above halves the resolution, up to level 0,
  which has as few tiles as cover the data. For each tile, every source is read from one image: the coarsest
  overview whose pixels are still at least as fine as the tile's pixels. That image is resampled onto the tile:
  bilinear by default, nearest when the source sets `resampling: "nearest"` (do so for classes and bit masks).
- **Terrain** tiles are delivered as LuciadFusion delivers elevation: 64 × 64 point samples per tile spanning the
  tile edge to edge (neighbouring tiles share their edge samples, so there are no seams), encoded as LuciadElev0
  PNG (see the [glossary](#12-glossary)). The values are used as metres (see [4.4](#44-elevation)).


### 4.2 Sources

`GeoTiffTileSetModel.create(options)` takes exactly one of:

| Option | Meaning |
|---|---|
| `url` | One GeoTIFF by URL (short for `sources: [{url}]`); `bands` beside it describes that file |
| `file` | One GeoTIFF from memory: a `File`/`Blob`, an `ArrayBuffer` or an opened geotiff.js `GeoTIFF` |
| `sources` | Several GeoTIFFs: as bands (different names), as a mosaic (the same name), over time (a `period` each) |
| `manifest` | A manifest: these same options saved as JSON |

A **source** (`GeoTiffSource`) is one file and what you know about it. Only `url` (or `file`) is required; every
other field is there for when you have it:

| Field | Meaning |
|---|---|
| `url` / `file` | Where the file is |
| `bands` | Its bands: names in file order, or descriptions ([4.3](#43-bands)) |
| `period` | The period it belongs to, for a time series ([4.8](#48-time-series)) |
| `scale`, `offset` | `value = raw * scale + offset`, for all its bands (a band description can say its own) |
| `nodata` | The raw value that means "no data". Default: the file's `GDAL_NODATA` tag |
| `resampling` | `"bilinear"` (default) or `"nearest"`: use nearest for classes and bit masks |
| `crsName` | Its coordinate reference (`"EPSG:2056"`), used when the file declares none |
| `lazy` | Open it only when it is needed (below). Needs `bands` |
| `sign` | Who signs the URL: the `id` of one of the `signers`, or a function ([recipe](#signed-urls)) |
| `access` | `"none"`: never send the model's credentials to this URL; or a hook for this file alone ([section 9](#9-security-and-protected-data)) |
| `credentials`, `requestHeaders`, `requestParameters` | For this file only, instead of the model's |

Everything except `file`, functions and secrets is plain JSON: a list of sources can be saved, logged, sent, and
produced by anything.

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

`model.getSource()` returns what the model was opened from: `{kind: "sources"}`, or `{kind: "manifest", manifest}`.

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
  file's bands are its GDAL band descriptions (when every band has one, all unique and valid), else `b1`…`bN`.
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
else `GeoTiffTileSetModel.create` rejects with cause `REFERENCE_MISMATCH`. There is no reprojection: make one model
per reference.

### 4.4 Elevation

`dataType: RasterDataType.ELEVATION` turns the model into terrain: heights in metres, shown by LuciadRIA as the
map's elevation. Every example below adds only what the one before it lacks. All of them need:

```ts
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {GeoTiffTileSetModel} from "ria-geotiff";

const map = ...;   // your LuciadRIA WebGLMap
```

**1. One DEM file.** One band: that band is the height. Nothing else to set.

```ts
const demUrl = ...;   // URL of a DEM COG
const terrain = await GeoTiffTileSetModel.create({url: demUrl, dataType: RasterDataType.ELEVATION});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
```

**2. A DEM the user opened from disk.** `file` instead of `url`.

```ts
const demFile = ...;   // a File from <input type="file"> or a drop
const terrain = await GeoTiffTileSetModel.create({file: demFile, dataType: RasterDataType.ELEVATION});
```

**3. A DEM published as tiles.** Several single-band files form one mosaic. Where tiles overlap, the first URL wins.

```ts
const tileUrls: string[] = ...;   // the tiles of one DEM, in the same reference
const terrain = await GeoTiffTileSetModel.create({
  sources: tileUrls.map((url) => ({url})),
  dataType: RasterDataType.ELEVATION,
});
```

**4. Heights in feet.** Heights are used as stored; `scale` converts them to metres.

```ts
const terrain = await GeoTiffTileSetModel.create({
  sources: [{url: demUrl, scale: 0.3048}],
  dataType: RasterDataType.ELEVATION,
});
```

**5. A file with several bands.** Say which band is the height, by its name (`b2`, or the file's GDAL band
description). Without it, `GeoTiffTileSetModel.create` rejects with a `RangeError` that lists the band names.

```ts
const terrain = await GeoTiffTileSetModel.create({
  url: multiBandUrl,
  dataType: RasterDataType.ELEVATION,
  elevation: {height: "b2"},
});
```

**6. Two DEMs combined.** Name the sources, then give the height as an expression: here a detailed lidar DEM,
with its holes filled from a national DEM.

```ts
const terrain = await GeoTiffTileSetModel.create({
  sources: [{url: lidarUrl, bands: ["lidar"]}, {url: nationalUrl, bands: ["national"]}],
  dataType: RasterDataType.ELEVATION,
  elevation: {height: "where(isnan(lidar), national, lidar)"},
});
```

**7. A height where there is no data.** By default missing samples are delivered as nodata, and LuciadRIA shows
its default terrain there. `noDataHeight` (metres) replaces them instead.

```ts
const terrain = await GeoTiffTileSetModel.create({
  url: demUrl,
  dataType: RasterDataType.ELEVATION,
  elevation: {noDataHeight: 0},
});
```

**8. The same DEM as terrain and as a coloured image.** A twin shares the files and decoded data, so nothing is
read twice. See [Terrain and a coloured view of the same DEM](#terrain-and-a-coloured-view-of-the-same-dem).

Details:

- **Band names**: as in 4.3. Several single-band files with no `bands` on any of them are one band named
  `elevation` (example 3). As soon as one source names its bands, the usual rules apply.
- **Units**: LuciadRIA expects metres. Values are used as stored, after the source's `scale` and `offset` (or the
  file's GDAL scale and offset tags); nothing else is converted.
- **No data**: nodata values, NaN, pixels outside every source and expressions that give NaN are missing. They are
  delivered as nodata in the LuciadElev0 encoding, or as `elevation.noDataHeight` when it is set.
- **Sampling**: heights are interpolated bilinearly, nodata aware, from the image of each source whose pixels best
  match the tile's sample spacing. A failed overview read falls back to a finer image, then to nodata.
- **Tiles**: 64 x 64 point samples per tile, as LuciadFusion serves elevation; `elevation.tileSize` changes it (an
  integer of at least 2, else a `RangeError`).
- **Options that apply**: `elevation`, `reference`, `cacheSize`, `decodedBlocks`, `byteCacheSize`, the HTTP and
  signing options. **Ignored**: `tileSize`, `statisticsSize`, `resampling`. A `style` is rejected (`RangeError`):
  terrain has no style, statistics or legend, so `getStyle()` and `getLegend()` return null.
- **Data that cannot be terrain**: colour images (RGB, YCbCr, ...) reject with `GeoTiffModelError` cause
  `INVALIDELEVATION`.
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

**Colour maps** are data in the style: a **ramp** (`{stops: [{position, color}], blend, spacing}`), a **class
table** (`{type: "table", entries: [{value, color, label}]}`, values matched in float32 precision, so `0.1`
matches a stored float32 0.1) or a function `(t, value) => [r, g, b, a?]` (`t` is the position after `gamma`,
`value` the data value drawn there).

**Masks** hide pixels: `{band, values}`, `{band, bits}`, `{band, range}`, `{expression}`, optionally `invert`ed.
Missing data (no-data values, NaN, outside every source) is transparent. A mask rule without data at a pixel (NaN in
its band, or in a band its expression reads) hides it too, inverted or not: NaN is no data, and no data is hidden.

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
come out of it. What is compiled is that tree, never the text; a tree given ready-made (`compileExpression`) is
checked against the same grammar first.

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

Results that are not finite are no data. Comparisons and `&&`, `||`, `!` give 1 or 0. Band names are case
sensitive. Invalid expressions throw `ExpressionError`, synchronously, from `parseExpression` and
`compileExpression`; its `position` is the 0-based index of the offending character (the message says
`at character N`, 1-based). Inside a style the same problem is a `StyleError` with the style path.

### 4.7 Statistics, caching and restyling

- **Statistics** (count, min, max, mean, standard deviation and a 256-bin histogram per value source) are computed
  when a style has a `percentile`, `stddev` or `minmax` stretch. The sample is a grid with `statisticsSize` (512)
  points along the longer side of the **whole data extent**, read from the overview of each source whose pixels match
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
  | Fetched bytes | 64 KiB blocks of each file, as downloaded | `byteCacheSize` (16 MiB) per source |
  | Decoded blocks | File blocks decompressed by geotiff.js | `decodedBlocks` (96) blocks for the model |
  | Decoded band tiles | Float32 band values of each rendered tile | `cacheSize` (256 MiB) for the model |

  Least recently used entries are dropped first. Switching between styles over cached bands costs no requests.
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
- The model shows **one period**: `model.period`, at first the `period` option of `create`, else the last one. A
  style says `red`; it means the red band of the period shown.
- `await model.setPeriod("2018")` shows another period under the same style. It costs what a new style over new
  bands costs (statistics and the tiles in view), and nothing once those are cached.
- `await model.withPeriod("2018")` gives a twin on another period, for a swipe of two dates.
- An expression may name a period itself: `nir@2024 - nir@2018`. Write the period as `periodId` gives it, with
  `_` for every other character (`nir@2024_07`), so that `-` always subtracts.
- `getValuesAt` gives the bands of the period shown by name, and those of other periods as `name@period`.
- Sources of periods that are not shown are natural `lazy` sources: they are opened when their period is.

### 4.9 Manifests

A manifest is `GeoTiffTileSetModel.create` options as JSON plus `type: "ria-geotiff/stack"`, `version: 1`, `title`,
`description`, `attribution` and named `styles`. Relative URLs resolve against the manifest's URL (or `base`).
Options passed next to `manifest` override the manifest's. `toManifest(model)` saves a model. See the
[manifest specification](manifest.md).

`toManifest` writes the sources in their order, opened or not (URLs as given, bands as described, `period`,
`scale`, `offset`, `nodata`, `resampling`, `crsName`, `lazy`, `access: "none"`, and `sign`
when it is a signer's id), `tileSize`, `period` (the one shown), `reference` (its identifier, when the model was
opened with `options.reference`) and the current style, or for terrain `dataType` and `elevation`. It does not
write secrets (`requestHeaders`, `requestParameters`), `credentials`, cache sizes, function options (`signers`,
`sign` functions, `rewriteUrl`, `resolve`, `access` hooks) or the `computeStatistics` region. It throws an `Error`
for sources opened from a `File` or `ArrayBuffer`, and for styles with functions.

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

### Offer the styles that fit the bands

```ts
import {presetsFor, presetStyle} from "ria-geotiff/presets";

const model = ...;                                   // a GeoTiffTileSetModel in a layer
const choices = presetsFor(model);                   // the presets whose bands the model has, by name or by role
if (choices.length) await model.setStyle(presetStyle(choices[0].id));   // opens the lazy sources the preset reads
```

Presets name bands by their roles (`red`, `nir`, `swir16`): give your bands those names or those roles.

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
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {ramp} from "ria-geotiff/ramps";

const demUrl = ...;                                  // URL of a single-band DEM
const terrain = await GeoTiffTileSetModel.create({url: demUrl, dataType: RasterDataType.ELEVATION});
const [height] = terrain.getBandNames();             // "b1", or the file's GDAL band description
const coloured = await terrain.withStyle({render: {type: "pseudocolor", band: height, stretch: {type: "minmax"},
  colorMap: ramp("terrain")}});
map.layerTree.addChild(new RasterTileSetLayer(terrain, {label: "Terrain"}));
map.layerTree.addChild(new RasterTileSetLayer(coloured, {label: "Heights"}));
```

### A class raster with a legend

```ts
import {WORLDCOVER_TABLE} from "ria-geotiff/ramps";

const landCoverUrl = ...;                            // URL of an ESA WorldCover COG
const model = await GeoTiffTileSetModel.create({
  sources: [{url: landCoverUrl, bands: ["landcover"], resampling: "nearest"}],   // nearest: never blend class codes
  style: {render: {type: "pseudocolor", band: "landcover", colorMap: WORLDCOVER_TABLE}},
});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Land cover"}));
model.getLegend();   // {kind: "classes", entries: [{value: 10, color: "#006400", label: "Tree cover"}, …]}
```

### Swipe against true colour

```ts
import {SwipeController} from "@luciad/ria/view/controller/SwipeController.js";
import {presetStyle} from "ria-geotiff/presets";

const model = ...;                                   // a GeoTiffTileSetModel with bands red, green, blue and an NDVI style
const analysisLayer = new RasterTileSetLayer(model, {label: "NDVI"});
const twin = await model.withStyle(presetStyle("true-color"));   // shares files and decoded tiles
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

### Save and reopen a session

```ts
import {toManifest} from "ria-geotiff";

const json = JSON.stringify(toManifest(model, {title: "My analysis"}));   // sources, bands, style
const again = await GeoTiffTileSetModel.create({manifest: JSON.parse(json)});
map.layerTree.addChild(new RasterTileSetLayer(again, {label: "My analysis"}));
```

The manifest holds no secrets: pass `requestHeaders` again when you reopen it. See [4.9](#49-manifests) for what is
not saved.

### Protected data and renewed tokens

```ts
const url = ...;            // a COG on a server that needs a token
const token = ...;          // the application's token
const model = await GeoTiffTileSetModel.create({url, requestHeaders: {Authorization: `Bearer ${token}`}});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Protected"}));
const renewed = ...;        // later, a fresh token
model.requestHeaders = {Authorization: `Bearer ${renewed}`};   // the next requests use it; nothing is re-read
```

### A token for the catalog, and another for the storage

A catalog's token is not its storage's. Sources that came from a catalog should say `access: "none"`, so that the
model's own `requestHeaders` never go to them; give the storage its token with an `access` hook on those sources.
The hook runs before every request, so it can return a renewed token.

```ts
const storageHost = ...;                             // host name of the storage that holds the COGs
const storageToken = (): string => ...;              // the application's current token for the storage
const urls: string[] = ...;                          // file URLs found in a catalog
const model = await GeoTiffTileSetModel.create({sources: urls.map((url) => ({
  url,
  access: (target: URL) => (target.hostname === storageHost ? {requestHeaders: {Authorization: `Bearer ${storageToken()}`}} : null),
}))});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Protected scenes"}));
```

### Signed URLs

For storage that takes a token in the URL (a SAS token, a signed URL), give the model a signer (`UrlSigner`) and
let the sources name it. The URLs in your list, in manifests and in logs stay unsigned.

```ts
import type {UrlSigner} from "ria-geotiff";

const storageHost = ...;                             // host name of the storage
const signedUrlFor = (url: string): Promise<string> => ...;   // asks your backend for a signed URL
const signer: UrlSigner = {
  id: "my-storage",
  matches: (url) => new URL(url).hostname === storageHost,
  sign: signedUrlFor,
};
const model = await GeoTiffTileSetModel.create({
  sources: [{url: redUrl, bands: ["red"], sign: "my-storage"}, {url: nirUrl, bands: ["nir"]}],   // by id, or by matches(url)
  signers: [signer],
});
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

Route requests through a proxy you control: `rewriteUrl` in `GeoTiffTileSetModel.create` (`(url) => string`), for
the COGs and the `.prj` files next to them (signed first, then rewritten). It does not apply to the manifest URL:
serve that with CORS, or fetch it yourself and pass the JSON.

On a page served over https, browsers block `http://` URLs (mixed content): rewrite those to an https proxy too.

### Unknown coordinate references

LuciadRIA knows the common EPSG codes, not all of them (UTM zones of satellite data, national grids). Give
`resolveReference`: it is called with the identifier a file declares when LuciadRIA does not know it, and returns the
WKT, which the library parses and registers under that identifier, so every later model uses it directly.

```ts
const url = ...;   // URL of a COG in a reference LuciadRIA may not know
const wktOf = async (identifier: string): Promise<string | null> => ...;   // e.g. from your own service; null when unknown
const model = await GeoTiffTileSetModel.create({url, resolveReference: wktOf});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "COG"}));
```

Without `resolveReference` (or when it returns `null`), `create` rejects with a `GeoTiffModelError` whose `cause` is
`UnknownIdentifier` and whose `identifier` names the code: register it yourself with LuciadRIA's `addReference` and
`parseWellKnownText`, then call `create` again.

### Log or count requests

```ts
const url = ...;   // URL of a COG
let bytesAsked = 0;
const model = await GeoTiffTileSetModel.create({url, onRequest: (r) => {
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
(layer.model as GeoTiffTileSetModel).dispose();   // drops its caches; data shared with twins goes with the last twin
```

A disposed model delivers no more tiles. `model.isElevation` tells a terrain model (no style; one elevation layer is
shown at a time) from imagery without importing LuciadRIA's `RasterDataType`.

### Migrating from 0.0.x

0.0.x had one factory for a URL, and setters for its gradient, band mapping and nodata value.
0.1.0 replaces them with `GeoTiffTileSetModel.create` and a `style`. Bands are named `b1`…`bN` (1-based, as in
GDAL), where 0.0.x band indices were 0-based.

| 0.0.x | 0.1.0 |
|---|---|
| `createFromURL(url, options)` | `GeoTiffTileSetModel.create({url, ...})` |
| `credentials`, `requestHeaders`, `requestParameters`, `reference`, `dataType` | Same options of `GeoTiffTileSetModel.create` |
| `dataType: RasterDataType.ELEVATION` (band 0 as heights) | `dataType: RasterDataType.ELEVATION`; a single band is used as heights, else `elevation: {height: "b1"}` |
| `nodata: -9999` | `sources: [{url, nodata: -9999}]` |
| `gradient: {colorMap, range}` | `style: {render: {type: "pseudocolor", band: "b1", stretch: [range.min, range.max], colorMap: {stops: colorMap.map((s) => ({position: s.level, color: s.color}))}}}` |
| `bandMapping: {gray: 2}` with a gradient | `style: {render: {type: "pseudocolor", band: "b3", ...}}` |
| `bandMapping: {rgb: true, red: 3, green: 2, blue: 1}` | `style: {render: {type: "rgb", red: "b4", green: "b3", blue: "b2", stretch: [0, 255]}}` |
| `setGradient`, `setBandMapping` / `getGradient`, `getBandMapping` | `model.setStyle(style)` / `model.getStyle()` |
| `setNodata` / `getNodata` | `nodata` per source when the model is created |
| `NOTCOG` error for files that are not COGs | `GeoTiffTileSetModel.create` opens any GeoTIFF; check `(await GeoTiffTileSetModel.infoFromURL(url)).isCog` if needed |
| `GrayscaleGradient` | `GREY_RAMP`, or `colorMap: {stops: [{position: 0, color: "#000"}, {position: 1, color: "#fff"}]}` |
| `infoFromURL(url, options)`, `getModelInfo()` | Unchanged |

Without a `style`, `GeoTiffTileSetModel.create` picks one (see `autoStyle`): a percentile stretch instead of the
fixed full range of 0.0.x. Give a fixed `stretch` to keep the 0.0.x colours.

---

## 6. API reference

The API reference is a browsable site generated from the documentation comments in the source code, so it always
matches the code. Build it with `npm run docs` and open `build/docs/index.html`. It holds this guide, the manifest
specification and every class, method, function, interface and type: each signature with the type of every
parameter and property, defaults, return types, the errors thrown, and examples. Search covers names and comments.

The reference is organised by topic:

| Entry point | Topics |
|---|---|
| `ria-geotiff` | Model, Sources, Bands, Manifests, Styles, Expressions, Colour maps, Statistics, Protected data, Errors |
| `ria-geotiff/ramps` | Ramps |
| `ria-geotiff/presets` | Presets |

Where to start:

| To | Read |
|---|---|
| Open data | `GeoTiffTileSetModel.create`, `CreateModelOptions`, `GeoTiffSource`, `BandDescription` |
| Know a file before opening it | `GeoTiffTileSetModel.infoFromURL`, `identifySource`, `probeCog` |
| Show it | LuciadRIA's `RasterTileSetLayer`, with the model |
| Style it | `GeoTiffTileSetModel.setStyle`, `BandStyle`, `withStyle`, `getLegend`, `presetsFor` |
| List its bands | `describeBands`, `getBandNames`, `getRoles`, `resolveBand`, `getBands` |
| Move through time | `getPeriods`, `setPeriod`, `withPeriod` |
| Save it | `toManifest`, `StackManifest` |

Conventions: `?` marks an optional parameter or property (defaults are in its description); `Promise<T>` means
the call is asynchronous and errors are rejections; band numbers (`band: 3`, `b3`) are 1-based, as in GDAL.

---

## 7. Errors

**Sync or async.** Every method that returns a `Promise` reports problems by rejecting it, never by throwing: `GeoTiffTileSetModel.create`,
`setStyle`, `withStyle`, `asElevation`, `computeStatistics`, `requestStatistics`, `getValuesAt`, `infoFromURL`,
`readManifest`.
Every error of the library extends `RiaGeoTiffError`, with one shape for display: `message`, `name` (the class),
`code` and `params` (below), `problems: RiaGeoTiffProblem[]` (`{code, params?, path, severity: "error" | "warning",
message}`, possibly empty), `details()` (the fields of the subclass that are set, below) and `toJSON()`
(`JSON.stringify(error)` gives all of it). One error box fits all:

```ts
import {RiaGeoTiffError} from "ria-geotiff";

const errorBox = ...;   // an element of your page
function showError(e: unknown) {
    if (!(e instanceof RiaGeoTiffError)) { errorBox.textContent = String(e); return; }
    errorBox.textContent = [e.message, ...e.problems.map((p) => `${p.severity} ${p.path}: ${p.message}`),
        ...Object.entries(e.details()).map(([key, value]) => `${key}: ${String(value)}`)].join("\n");
}
```

`RangeError` (invalid options) and the abort reason of a signal (an `AbortError` `DOMException`) are not library
errors.

Functions that return a value throw synchronously: `compileStyle`, `parseExpression`, `compileExpression`,
`toManifest`. `validateManifest` returns problems instead of throwing. Errors while browsing are not thrown
at all: they go to read error listeners.

| Error | Raised by | Useful fields |
|---|---|---|
| `GeoTiffModelError` | `GeoTiffTileSetModel.create`, `asElevation`, `infoFromURL` | `cause` (below), `message`, `identifier` (for `UnknownIdentifier`), `pixelFormat` (for `INVALIDELEVATION`), `originalError` (the network or geotiff.js error) |
| `GeoTiffReadError` | Tile, statistics and `getValuesAt` reads, reported to `onReadError` / `addReadErrorListener` once per file and image (an outage: once each time it happens), never thrown | `url` (without added parameters), `fileIndex` (0-based), `image` (0 = full resolution), `recovery` (`finerImage` / `nodata`), `originalError` |
| `StyleError` | `GeoTiffTileSetModel.create`, `setStyle`, `withStyle`, `compileStyle`, `asElevation` (for `elevation.height`) | `path` (`render.red`, `mask[0].band`, `render.colorMap.stops[2].color`, `elevation.height`, …) |
| `ExpressionError` | `parseExpression`, `compileExpression` (inside a style it becomes a `StyleError`) | `position`: 0-based index of the offending character, when known |
| `ColorMapError` | The colour map functions (`resolveRamp`, `rampFromValues`, …); inside a style it becomes a `StyleError` | `path` inside the colour map, `reason` |
| `ManifestError` | `GeoTiffTileSetModel.create({manifest})`, `readManifest` | `problems`: `[{path, severity: "error", message}]`, `path` a JSON path such as `sources[0].url` |
| `RangeError` | `GeoTiffTileSetModel.create`, `setStyle` on an elevation model, `asElevation`, `setPeriod`, `ramp`, `presetStyle` | `message` names the option, what was given and what is accepted: not exactly one source, a wrong band list, two bands with one role, a lazy source without `bands`, a signer that was not given, a period the model does not have, missing `elevation.height`, a style with elevation, an invalid `tileSize`, `elevation.tileSize` or `byteCacheSize`, an unknown ramp or preset (the message lists the names) |
| `Error` | `GeoTiffTileSetModel.create` (a manifest URL with an HTTP error, a relative manifest URL without a base), `toManifest` | `message` |

**Codes.** For applications that translate messages, or branch on what went wrong: every library error has a
stable `code` and the values its message is made of in `params`; `message` is the English text for developers and
logs. A code keeps its meaning within a major version.

| Code | Error | `params` |
|---|---|---|
| `file.load-failed` | `GeoTiffModelError`, cause `ERROR_LOADING_FILE` | |
| `file.bounds-missing` | `GeoTiffModelError`, cause `BoundsMissing` | |
| `reference.unknown` | `GeoTiffModelError`, cause `UnknownIdentifier` | `identifier` |
| `reference.mismatch` | `GeoTiffModelError`, cause `REFERENCE_MISMATCH` | `references`: `{identifier, inputs}[]`, the numbers of the sources (first is 1) in each reference, the largest group first |
| `elevation.invalid-band` | `GeoTiffModelError`, cause `INVALIDELEVATION` | `pixelFormat` |
| `read.failed` | `GeoTiffReadError` | `url`, `image`, `recovery` |
| `read.too-large` | `GeoTiffModelError`, cause `READ_TOO_LARGE` | |
| `style.invalid` | `StyleError` | `path` |
| `expression.invalid` | `ExpressionError` | `position` |
| `colormap.invalid` | `ColorMapError` | `path` |
| `manifest.invalid` | `ManifestError`; its problems have the same code, or `manifest.stac-unsupported` for a manifest of an earlier version that holds a STAC search | |

Options that cannot be right are refused with a built-in `RangeError`, which has no code: they are mistakes in the
program, not conditions to show a user.

**Causes** of `GeoTiffModelError` (`error.cause`):

| Cause | When | What to do |
|---|---|---|
| `ERROR_LOADING_FILE` | A file cannot be fetched (network, CORS, HTTP status, refused redirect) or is not a TIFF | Check the URL, CORS and credentials; `originalError` says more |
| `BoundsMissing` | A file has no georeferencing, or no EPSG reference (a user-defined projection, GeoKey 32767), no `crsName` and no `.prj` next to it | Give the source's `crsName` (`"EPSG:2056"`), or pass `reference` (`getReference("CRS:1")` for pixel coordinates) |
| `UnknownIdentifier` | LuciadRIA does not know the reference in `identifier` | Pass `resolveReference`, or register its WKT and call `GeoTiffTileSetModel.create` again ([recipe](#unknown-coordinate-references)) |
| `REFERENCE_MISMATCH` | The sources declare different references | One model per reference |
| `INVALIDELEVATION` | Elevation from data that cannot hold heights (RGB, colour models) | Use imagery, or another band |
| `READ_FAILED` | Only on `GeoTiffReadError` | See `recovery` |

Read error listeners (`onReadError`, `addReadErrorListener`) are shared with twins and receive errors of imagery and
terrain reads. Without any listener, each error is logged once with `console.warn`. Errors thrown by a listener are
caught and logged with `console.error`.

A read error says in `recovery` what the model does about it:

| `recovery` | When | What happens |
|---|---|---|
| `"retry"` | The request did not get through: the network, a busy browser, a server that says try later | The read is tried again after 0.5, 2, 5, 10, 20 and 30 s. The tile waits and is delivered whole. Nothing is drawn as "no data" in the meantime |
| `"finerImage"` | An overview of a file cannot be decoded | The same area is read from a more detailed image of the file |
| `"nodata"` | No image of the file can be decoded there, a read is larger than `maxReadSize`, or the requests failed through every try | The area is shown as no data |

So data that exists is not replaced by a gap because of a passing failure; a gap means the file could not be read
at all, and it is reported.

---

## 8. Performance and limits

**What costs requests.** All reads are HTTP range requests of whole 64 KiB blocks; a block read once stays in the
fetched-bytes cache (`byteCacheSize`, 16 MiB per source) until it is pushed out.

| Action | Requests |
|---|---|
| `GeoTiffTileSetModel.create`: opening | The header of each source (usually one block), at most 8 sources at a time; one `.prj` request per source without an EPSG reference or `crsName` (signed and rewritten as the source) |
| `GeoTiffTileSetModel.create`, `setStyle`, `withStyle` with a statistics-based stretch | The statistics grid: a few blocks per source, from the overview that matches the grid |
| Viewing an area for the first time | The blocks of the tiles in view, from the overview that matches the zoom level |
| `setStyle` over bands already cached | None |
| `setStyle` reading new bands | Their statistics grid and the tiles in view |
| `getValuesAt` | One full-resolution read per source of the requested bands |
| `computeStatistics(bounds)` | The statistics grid over `bounds`, at a finer overview when the region is small |

**Mosaics of many files.** Every file is opened when the model is created: one request each (measured on 1 km
terrain tiles: about 60 KB per file, 8 at a time), reported through `onProgress`. LuciadRIA then starts with the
coarsest tile, which covers the whole mosaic and reads a piece of every file, 24 files at a time
(`maxConcurrentReads`); zoomed in, a view reads only the files under it. Measured against a public server, first
view from above included: 225 files in about 40 s, 768 in about 45 s, 1,280 in about 80 s, 4,096 in about 4 minutes
(and close to 1 GB of browser memory). A few hundred files is comfortable; several thousand is slow to start. The
times follow the network, not `maxConcurrentReads`.

**Costs in the browser.** Decoding runs in web workers (`pool`); one decoded block serves several tiles
(`decodedBlocks`). Rendering a 256 × 256 tile from cached bands takes about 0.5–1 ms. 8-bit RGB files with fixed or
statistics stretches take the fast path (about as fast as a plain copy). `model.getPerformance()` reports tile
counts, cache hits and average read and render times.

**Tuning.**

| Goal | Change |
|---|---|
| Fewer, larger reads and renders | `tileSize: 512` |
| Less memory | Lower `cacheSize` (MiB), `decodedBlocks` (count; a 1024 × 1024 Float32 block is 4 MiB) and, for mosaics of many files, `byteCacheSize` (MiB per source) |
| Instant restyling over a large area | Raise `cacheSize` |
| Faster opening of models with many bands | `lazy: true` on the sources of the bands that are not shown first ([4.2](#42-sources)) |
| A first picture without a statistics read | `statistics` in the band descriptions ([4.3](#43-bands)) |
| A server that limits parallel requests, or one that welcomes more | `maxConcurrentReads` (default 24) |
| A progress bar while a large mosaic opens | `onProgress: ({opened, total}) => …` |
| Faster `GeoTiffTileSetModel.create` | A style with fixed stretches (`[min, max]`) needs no statistics reads |
| More precise stretches | Raise `statisticsSize`, or `computeStatistics(bounds)` for the area of interest |
| Files that are slow to read | Convert to COG with overviews and 256 or 512 px blocks ([elevation-to-cog.sh](../scripts/elevation-to-cog.sh) for DEMs) |

**Limits**

- **One elevation layer** at a time in LuciadRIA: use one mosaic model for a tiled DEM.
- **One coordinate reference per model**: no reprojection; files in different UTM zones need one model each.
- **Axis-aligned grids only** (no rotated GeoTIFFs); no zip archives.
- **CORS**: servers must allow cross-origin range requests, or you need a proxy.
- **Memory grows with sources**: each source keeps up to `byteCacheSize` (default 16) MiB of fetched bytes; for a
  mosaic of hundreds of files lower it (`byteCacheSize: 2`).

---

## 9. Security and protected data

**Credentials, headers and parameters** are LuciadRIA's `HttpRequestOptions`: `credentials` (`true` = `"include"`,
`false` or unset = `"same-origin"`, or a fetch mode), `requestHeaders` and `requestParameters`. They are accepted in
`GeoTiffTileSetModel.create()`, per source (`GeoTiffSource.requestHeaders`, …), and as model properties
(`model.requestHeaders = {...}` renews a token for the next requests).

They are sent **only to the origin of a URL the application gave for them**:

| Request | Gets the options? |
|---|---|
| `url`, `sources[i].url`, the `manifest` URL | Yes, on that URL's origin |
| Files a manifest lists on the manifest's origin | Yes |
| Files a manifest lists on another origin | No |
| A source that says `access: "none"` (a URL found in a catalog) | No |
| A source with an `access` hook of its own | What the hook returns, for each request |
| Token endpoints of signers | No |

A request carrying headers or parameters is sent with `redirect: "manual"`: a redirect on the same origin is followed
(at most 5); one to another origin is an error naming the host the options were withheld from. Browsers hide the
target of a manual redirect, so in a browser **any** redirect of such a request is refused, and `GeoTiffTileSetModel.create` rejects with
`ERROR_LOADING_FILE`. Give the final URL instead. Requests without headers or parameters follow redirects normally.
The `access(url, kind)` hook in `GeoTiffTileSetModel.create` replaces the rule when given, except for sources that
say their own `access`.

**Renewing tokens.** Each kind of request has its own way:

| Requests | How to renew |
|---|---|
| GeoTIFFs of a model (and its twins) | Set `model.requestHeaders`, `model.requestParameters` or `model.credentials`: the next request uses them |
| Files on storage with its own token | An `access` hook on those sources, which runs before every request; or a `UrlSigner`, called when the source is opened and after a failed read |
| The manifest URL | Fetched once, during `GeoTiffTileSetModel.create`, with the options given to it |
| `GeoTiffTileSetModel.create`'s `access` hook | Runs before every request it decides on |

**Never stored, never shown**: manifests never contain `requestHeaders` or `requestParameters` (`toManifest` does not
write them, the schema does not allow them); URLs in errors, `getBands()`, `getSource()`, manifests and `onRequest` reports are shown
unsigned and without the added parameters.

**Expressions are not code**: they are parsed by a fixed grammar and compiled from the validated tree; under a Content
Security Policy without `'unsafe-eval'` an interpreter is used. **Manifests are data**: validate manifests from
untrusted sources (`validateManifest`) and consider a `resolve` hook that only allows known hosts.

---

## 10. Compatibility and versioning

| Component | Supported |
|---|---|
| LuciadRIA | 2024.1 or later (tested 2026.1.2), peer dependency |
| geotiff.js | `~3.0.5`, read through a custom HTTP client with an explicit `blockSize` (geotiff.js #516) |
| Browsers | Current Chrome, Edge, Firefox and Safari (ES2022, web workers, `fetch` with range requests) |
| Manifest | Version 1 (`"type": "ria-geotiff/stack"`, `"version": 1`) |

The package follows semantic versioning. Before 1.0.0 the API may change between 0.x versions (the changelog lists
every change); 0.1.0 replaces the 0.0.x API, see [Migrating from 0.0.x](#migrating-from-00x).

---

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Unknown coordinate reference EPSG:…` | LuciadRIA does not know the CRS | Register its WKT and retry |
| `REFERENCE_MISMATCH` | Sources in different references | One model per reference |
| `elevation.height is required with several bands` | Terrain from several bands | Name the band or give an expression |
| Nothing loads from another domain; `Failed to fetch` | No CORS headers on the server | Use a proxy (`rewriteUrl`), or host the files with CORS |
| `… redirects to … credentials … withheld` | A protected URL redirects to another host | Give the final URL, or decide with the `access` hook |
| Terrain is flat | Another elevation layer is shown | Only one is shown; switch the other off |
| Washed-out or white image | Stretch from statistics of a much larger area | `computeStatistics(bounds)` for the area of interest |
| `StyleError: render.red: unknown band "nir"` | The model has no band of that name | `describeBands()` lists names, aliases and roles; name the bands at creation, or give them roles |
| The storage returns 403 / 409 for a URL that needs a token | Unsigned or expired URL | Pass the signer in `signers` ([recipe](#signed-urls)); for the Planetary Computer, `DEFAULT_SIGNERS` of stac-finder |
| `… is to be signed by "x", but signers has …` | A source names a signer the model was not given | Pass that signer in `signers` |
| `… is to be signed by "x", but that signer does not sign URLs of …` | The source names a signer whose `signs(url)` (else `matches(url)`) refuses its URL | Remove `sign` from the source, or make the signer cover that host if it is yours |
| `StyleError: … unknown band "b1"` on a file you expected to have `b1` | The file has GDAL band descriptions, which become the band names | `getBandNames()`, or name the bands: `bands: ["red", "green", "blue"]` |
| An expression fails with `unknown band "nir@2024-07"` | In an expression `-` subtracts | Write the period as `periodId("2024-07")` gives it: `nir@2024_07` |
| A zoomed-out view of a large file is slow, or shows no data | The file is not a COG: no overviews inside it | `probeCog(url)` says why; convert it (`gdal_translate -of COG`), see [the FAQ](#can-i-open-a-geotiff-that-is-not-a-cog) |
| Colours change after `computeStatistics(bounds)`, or never adapt to the view | Statistics describe one region: the whole extent until you call it | Call it again for the new view, or without bounds for the whole extent |
| Class codes are blended at edges (values like 4.5) | Bilinear resampling of a class raster | `resampling: "nearest"` on the source |
| Terrain heights look 3.3 times too high | The DEM is in feet | `scale: 0.3048` on the source |
| A whole file is downloaded | The server ignores range requests | Serve the file with HTTP range support |

### Frequently asked questions

#### What does GeoTiffTileSetModel.create() request before it resolves?

In order: the manifest (one request); then the header of each source that is not `lazy` (whole 64 KiB blocks,
usually one per source, at most 8 sources at a time); one `.prj` request per URL source without an EPSG reference or `crsName`; and,
for imagery with a statistics-based stretch (the default style has one), the statistics grid. Nothing else is read
until LuciadRIA requests tiles. With a fixed stretch, or for terrain, `GeoTiffTileSetModel.create` reads no pixel data.

#### Why do (or don't) my colours change when I pan?

They do not change by themselves. Statistics-based stretches use statistics of the whole data extent, computed once.
`computeStatistics(bounds)` replaces them with statistics of a region; the colours then change once, and stay until
the next call. Call it from a map change listener (debounced) for a stretch that follows the view.

#### What happens when I call setStyle while tiles are loading?

The current style keeps drawing until the new style's statistics exist. Then the style switches and the layer is
invalidated. LuciadRIA aborts and re-requests the pending tiles, but their reads continue and are shared with the new
requests, so nothing is read twice. When several `setStyle` calls overlap, the last one wins; earlier promises
resolve without applying their style. A `StyleError` rejects the call and leaves the current style in place.

#### Which bands does a model have, and what are they called?

`model.getBandNames()`, or `model.describeBands()` for their descriptions. Names come from each source's `bands`
(for `url` and `file`, the `bands` option), else the file's GDAL band descriptions, else `b1`…`bN`. A style may
also use a band's aliases and its role. In a time series the names are the same in every period. Only the bands
that exist can be styled; bands that are not listed are never read.

#### What happens when sources overlap, differ in resolution, or differ in reference?

Overlap: sources with the same band name form a mosaic, and the first source with data at a pixel wins. Resolution:
each source is resampled onto the tiles from its best-matching overview; the finest source sets the deepest level.
Reference: all sources must declare the same one, else `GeoTiffTileSetModel.create` rejects with `REFERENCE_MISMATCH`. There is no
reprojection, but the model itself is shown on a map in any reference: LuciadRIA reprojects the tiles.

#### How do I give the values under the mouse to the user?

Transform the view point to the model's reference and call `getValuesAt(x, y)`, see the
[recipe](#pixel-values-and-a-stretch-adapted-to-the-view). The values are after scale and offset; missing data is
NaN; outside the data the result is null.

#### Which of my credentials go where?

Options given to `GeoTiffTileSetModel.create` go to the URLs you gave (`url`, sources, the manifest) and, for a
manifest, to the files it lists on its own origin. A source that says `access: "none"` gets nothing, and one with
an `access` hook what the hook returns. See [section 9](#9-security-and-protected-data).

#### Does a twin cost requests?

`asElevation()` makes no requests. `withStyle(style)` computes the statistics of its style over the whole data
extent, which reads the statistics grid of its bands (often from the fetched bytes in memory). Tiles already decoded
for one model are reused by the other.

#### Can I open a GeoTIFF that is not a COG?

Yes, with `GeoTiffTileSetModel.create`: any GeoTIFF that geotiff.js reads, with georeferencing (or `reference`). A file without overviews
is read at full resolution even when zoomed out, and a file in strips reads more per tile, so both are slower.
`GeoTiffTileSetModel.infoFromURL` reports `isCog`. Convert large files to COGs with GDAL.

How large is safe without overviews? Zoomed out, one read decodes the whole image: width × height × bands × bytes
per sample, which `getModelInfo().zoomedOutBytes` gives. No read decodes more than `maxReadSize` (256 MiB by
default): about 9,000 × 9,000 pixels of 8-bit RGB, 11,000 × 11,000 of one 16-bit band, 8,000 × 8,000 of one Float32
band. A larger file still opens, but its zoomed-out tiles are shown as no data, reported as a `GeoTiffReadError`
whose `originalError` has cause `READ_TOO_LARGE`, and it appears once zoomed in. Raising `maxReadSize` trades this
for the risk of the browser tab running out of memory (a read needs 2 to 3 times its size at its peak).

#### Is my file a COG?

`(await probeCog(urlOrFile)).isCog` (or `identifySource(urlOrFile)`'s `cog` for a GeoTIFF) answers by reading the header only: one range request (or `Blob` slice) for the
first 64 KiB, and at most one more read when the directories continue beyond it; `bytesRead` says how much. The
required checks are: a TIFF or BigTIFF (`tiff`), tiles rather than strips (`tiled`), every directory before the image
data so the header is read in one go (`headerFirst`), and overviews when the image is larger than one tile
(`overviews`). `gdalLayout` reports GDAL's layout note but is never required. The file name is not a criterion: URLs
often have no extension, signed URLs end in a query, and names can be wrong. `reasons` has one sentence per failed
check, for display. `infoFromURL(...).isCog` and `getModelInfo().isCog` use the same checks. To convert a file:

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
| **Lazy source** | A source that is opened when a style reads its bands or the map reaches its area |
| **Mosaic** | One band from several sources; the first source with data at a pixel wins |
| **Name / role / alias** | A band's identity, its meaning (`red`, `nir`), and other names that find it ([4.3](#43-bands)) |
| **Twin** | A second model over the same files and caches, with another style or as terrain |
| **Stretch** | The mapping of data values to the 0..1 display range |
| **Ramp** / **class table** | A colour gradient over the stretch / an exact value-to-colour mapping |
| **STAC** | SpatioTemporal Asset Catalog: JSON catalogs of geospatial data; one place a list of sources can come from ([section 13](#13-working-with-stac-catalogs-optional)) |
| **Manifest** | A ria-geotiff JSON file holding the options of `GeoTiffTileSetModel.create()` for one model |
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
  access: "none",                                    // a URL found in a catalog: never gets the model's credentials
}));
const model = await GeoTiffTileSetModel.create({sources,
  style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9]}}});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: item.id}));
```

Several items of one date: the same names in more sources, which makes a mosaic. Several dates: a `period` on each
source. What a catalog states and a source can carry:

| In the STAC item | In the source |
|---|---|
| `assets[key].href` | `url` |
| The asset key; `eo:bands[].common_name` (or `bands[].eo:common_name`) | A band's `name`; its `role` |
| `raster:bands[].scale`, `offset`, `nodata`, `data_type`, `unit`, `statistics` | The band's `scale`, `offset`, `dataType`, `unit`, `statistics`; the source's `nodata` |
| `proj:code` (or `proj:epsg`) | `crsName` |
| `properties.datetime` | `period`, at the granularity you choose |
| Classification assets, masks | `resampling: "nearest"` |

### With stac-finder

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

// Hand over: items become a plain list of sources.
const {sources, bands, skipped} = cogSources(found.items);

// Open: ria-geotiff, as with any other list.
const model = await GeoTiffTileSetModel.create({sources, signers: DEFAULT_SIGNERS});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Sentinel-2"}));
await model.setStyle({render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9]}});
```

What `cogSources` fills in, so you do not have to:

- **Bands**: named by their asset key, with the role the catalog gives (so the NDVI above works on Earth Search,
  where the assets are `red` and `nir`, and on the Planetary Computer, where they are `B04` and `B08`), aliases,
  title, unit, wavelength, data type, scale, offset and statistics. `bands` lists them for a band table.
- **Laziness**: true colour (or the bands you ask for with `open`) is opened at once, in every item of a mosaic;
  the files of the other bands are `lazy`. The `setStyle` above opens the `nir` files.
- **Mosaics and time series**: several items are a mosaic; `cogSources(items, {per: "month"})` gives each source its
  period, and `model.setPeriod(...)` moves through them.
- **Classes and masks** get nearest resampling.
- **Access**: every source says `access: "none"`, so the catalog's token never reaches the storage; pass
  `cogSources(items, {access})` when the storage has a token of its own. Sources that need signing name their signer
  (`sign: "planetary-computer"`), which is why `DEFAULT_SIGNERS` goes to `create`.
- **What it left out**, in `skipped` with a code: files a browser cannot reach, items in another coordinate
  reference (a model has one). `elevation` says when the data looks like terrain, to open it with
  `dataType: RasterDataType.ELEVATION`.

The list is plain JSON: log it, edit it, or save the model with `toManifest` and reopen it later without the
catalog. One URL box for both worlds: `identifySource` reports a STAC document as `{kind: "json", document}`, and
`identifyStacDocument(document, url)` of stac-finder says which kind of STAC document it is.

A token for the catalog goes to `StacClient.connect(url, {requestHeaders})`; ria-geotiff never sees it.

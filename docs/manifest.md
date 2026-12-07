# The ria-geotiff manifest (version 1)

A manifest is a spec of `GeoTiffTileSetModel.create(spec, runtime?)` saved as a JSON file, with an envelope
(`type`, `version`, a title). A dataset (its files, their bands, whether it is imagery or terrain, its styles)
can then be shared, versioned and opened by an application in one call:

```ts
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {GeoTiffTileSetModel} from "ria-geotiff";

const map = ...;           // your LuciadRIA WebGLMap
const manifestUrl = ...;   // URL of the manifest file
const model = await GeoTiffTileSetModel.create({manifest: manifestUrl});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Dataset"}));
```

It has the fields of a spec with `sources`, plus what only a file needs. The GeoTIFFs stay where they are and are
streamed by range requests; the manifest only describes them. What the spec says next to `manifest` (`style`,
`period`, `terrain`, `tileSize`, `reference`) overrides the manifest's
(`GeoTiffTileSetModel.create({manifest, tileSize: 512})`).

A manifest says **what the data is**. **How it is run** (credentials, headers, signers, cache sizes, limits,
listeners) is the runtime, the second argument of `create`, and is never in a manifest.

The format is frozen at version 1: additions are new optional fields, and an incompatible change would be
version 2.

JSON Schema: [`schema/ria-geotiff-stack-1.schema.json`](../schema/ria-geotiff-stack-1.schema.json) (in the
package; editors validate and complete the file when `$schema` points to it).

## Recognising the format

Two required fields identify a manifest and its version:

```json
{"type": "ria-geotiff/stack", "version": 1}
```

- `type` names what the manifest opens: `"ria-geotiff/stack"` is a `GeoTiffTileSetModel`, and its fields are those
  of a spec of `GeoTiffTileSetModel.create()`.
- `version` is the version of the format, independent of the library's version. It changes only when fields change
  incompatibly.

A reader rejects any other `type`, and any `version` it does not know, instead of guessing. Unknown properties are
errors too, each reported by name, so typos are reported rather than ignored.

## Fields

| Field | Type | Meaning |
|---|---|---|
| `type` | `"ria-geotiff/stack"` | Required. Identifies the format. |
| `version` | `1` | Required. Format version. |
| `$schema` | string | Optional. URL of the JSON Schema, for editors. |
| `title`, `description`, `attribution` | string | Optional, for user interfaces. |
| `sources` | array of sources | Required. The GeoTIFFs, each with what is known about it. The same band name in several sources is a mosaic; sources with different `period`s are a time series. |
| `defaults` | object | Optional. What is true of every source that does not say otherwise: `nodata`, `resampling`, `scale`, `offset`, `crsName`, `sign`, `access`, `lazy`. Each means what it means on a source. |
| `bandDescriptions` | object | Optional. What each band name means, said once: band name → `role`, `aliases`, `title`, `unit`, `wavelength`, `dataType`, `scale`, `offset`, `statistics`. Applied to every band of that name in every source; what a source says about its own band wins. |
| `combine` | `"bands"`, `"mosaic"` or `"time"` | Optional. What the sources are to each other, stated. A list that is something else is refused when the manifest is opened. Without it, the names and periods decide. |
| `period` | string | Optional. The period shown first, for a time series; default the last one. |
| `terrain` | `true`, or an object | Optional. Opens terrain instead of imagery (then no `style`). The object says how the heights are made: `height` (a band or an expression), `tileSize`, `noDataHeight`. |
| `reference` | string | Optional. The identifier of the coordinate reference of every source (`"EPSG:32633"`, `"CRS:1"` for pixel coordinates), overriding what the files declare; default the files' own. |
| `style` | style, or string | Optional. The style shown first: a style, or the id of a ready-made one (`"true-color"`, `"ndvi"`). Default an automatic one (true colour when red, green and blue exist). Its `mask` may hold polygon rules, `{"geometry": <GeoJSON>}` (since 1.3.0). |
| `styles` | object | Optional. Further named styles, for a style picker. |
| `tileSize` | integer | Optional. Imagery tile size in pixels, from 16 to 4096. Default 256. |

In a style, a `colorMap` may be the name of a ready-made ramp (`"colorMap": "rdylgn"`).

### No longer part of the format

These fields of earlier manifests are refused, each with a message that says what to write instead:

| Field | Write instead |
|---|---|
| `dataType` | `"terrain": true` for terrain, and nothing for imagery |
| `elevation` | `"terrain": {"height": ..., "tileSize": ..., "noDataHeight": ...}` |
| `cacheSize`, `byteCacheSize`, `decodedBlocks` | Nothing in the manifest: memory limits are given when the manifest is opened (the runtime's `cache`) |
| `statisticsSize` | Nothing in the manifest: it is given when the manifest is opened (the runtime's `limits`) |
| `credentials` | Nothing in the manifest: credentials are given when the manifest is opened (the runtime) |
| `stac` | A manifest lists its files in `sources` (problem code `manifest.stac-unsupported`) |
| `extent`, `resolution` on a source | Remove them: files are no longer opened by area |

`credentials`, `requestHeaders` and `requestParameters` are **never** part of a manifest: they are passed when
opening (`GeoTiffTileSetModel.create({manifest}, {requestHeaders})`). They are sent to the manifest's own server
and to the files it lists on that server, never to files on other servers.

### Sources

Each source is a `GeoTiffSource` in JSON: one file, and what is known about it.

| Field | Type | Meaning |
|---|---|---|
| `url` | string | Required. URL of the GeoTIFF, absolute or **relative to the manifest**. |
| `bands` | list of names or band descriptions | The bands of the file, in file order. Default: GDAL band descriptions, else `red`, `green`, `blue` (and `alpha`) for a colour image, else `b1`…`bN`. A band that is not listed does not exist in the model. |
| `period` | string | The period the file belongs to (`"2024"`, `"2024-07"`): letters, digits, `-` and `_`. |
| `scale`, `offset` | number | `value = raw × scale + offset`. Default: the file's GDAL tags. |
| `nodata` | number, `"nan"` or `null` | Raw value meaning no data. Default: the file's GDAL_NODATA. |
| `resampling` | `"nearest"` or `"bilinear"` | Default: nearest for classes (a file with a colour table, a band the style draws with a class table or tests by `values` or `bits` in a mask), bilinear otherwise. |
| `crsName` | string | The file's coordinate reference (`"EPSG:2056"`), used when the file declares none. |
| `lazy` | boolean | Open the file only when a style first reads its bands. Needs `bands`. Not for the tiles of a mosaic, which are opened when the model is created. |
| `access` | `"none"` | The credentials, headers and parameters given when opening are never sent to this URL. |
| `sign` | string | The `id` of the signer that signs the URL: one of the runtime's `signers`, given when the manifest is opened. |

Every source field except `url`, `bands` and `period` can be said once for all sources in `defaults`.

A band description, where a name is not enough. Everything in it except `name` and `band` can instead be said
once per band name in `bandDescriptions`:

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Required. The band's identity, used in styles and expressions: letters, digits and `_`, not starting with a digit. |
| `band` | integer | Which band of the file, from 1. Default: its place in the list. |
| `role` | string | What the band means (`"red"`, `"nir"`): a style may use it in place of the name. One band per role. |
| `aliases` | list of strings | Other names that find the band. |
| `title`, `unit`, `dataType` | string | For user interfaces: a title, the unit of the values, the type of the raw values. |
| `wavelength` | number | The centre wavelength, in micrometres. |
| `scale`, `offset` | number | For this band, instead of the source's. |
| `statistics` | object | `minimum`, `maximum`, and optionally `mean`, `stddev`, `histogram` (`min`, `max`, `counts`) of the raw values: the first stretch is made from them without reading pixels. |

JSON cannot hold functions or NaN. A source names its signer by id (`"sign": "<signer id>"`), and the application
passes the signer itself in the runtime's `signers` when it opens the manifest. `"nodata": "nan"` stands for NaN,
on a source and in `defaults`. Applications that map URLs themselves pass a `resolve` function in the runtime.

A manifest lists files. It does not hold a search: an application that finds its data in a catalog searches there,
and saves the model it opened (`toManifest`). A manifest of an earlier version with a `stac` block is refused with
the problem code `manifest.stac-unsupported`.

## Examples

Bands in separate files, at two dates. What every source shares is in `defaults`, and what a band name means in
`bandDescriptions`, so each source is one line:

```json
{
  "type": "ria-geotiff/stack", "version": 1,
  "title": "Two dates",
  "sources": [
    {"url": "2024-07/B04.tif", "bands": ["B04"], "period": "2024-07", "lazy": true},
    {"url": "2024-07/B08.tif", "bands": ["B08"], "period": "2024-07", "lazy": true},
    {"url": "2024-09/B04.tif", "bands": ["B04"], "period": "2024-09"},
    {"url": "2024-09/B08.tif", "bands": ["B08"], "period": "2024-09"}
  ],
  "defaults": {"nodata": 0, "crsName": "EPSG:32723"},
  "bandDescriptions": {
    "B04": {"role": "red", "scale": 0.0001, "offset": -0.1},
    "B08": {"role": "nir", "scale": 0.0001, "offset": -0.1}
  },
  "combine": "time",
  "style": "ndvi"
}
```

A DEM published as tiles, as terrain:

```json
{
  "type": "ria-geotiff/stack", "version": 1,
  "sources": [{"url": "dem-1.tif", "bands": ["elevation"]}, {"url": "dem-2.tif", "bands": ["elevation"]}],
  "defaults": {"crsName": "EPSG:2056"},
  "combine": "mosaic",
  "terrain": true
}
```

A 4-band file, NDVI with a second style:

```json
{
  "$schema": "https://unpkg.com/ria-geotiff/schema/ria-geotiff-stack-1.schema.json",
  "type": "ria-geotiff/stack", "version": 1,
  "title": "NAIP 60 cm, Santa Cruz 2024",
  "attribution": "USDA Farm Service Agency, NAIP",
  "sources": [{"url": "https://naipeuwest.blob.core.windows.net/naip/v002/ca/2024/ca_060cm_2024/36122/m_3612208_ne_10_060_20240529.tif",
              "bands": ["red", "green", "blue", "nir"]}],
  "style": {"render": {"type": "rgb", "red": "nir", "green": "red", "blue": "green", "stretch": {"type": "percentile", "low": 1, "high": 99}}},
  "styles": {"ndvi": {"render": {"type": "pseudocolor", "expression": "(nir - red) / (nir + red)", "stretch": [-0.2, 0.8]}}}
}
```

Separate files next to the manifest: bands with roles, one of them opened only when a style asks for it:

```json
{
  "type": "ria-geotiff/stack", "version": 1,
  "sources": [
    {"url": "B04.tif", "bands": [{"name": "B04", "role": "red", "scale": 0.0001}]},
    {"url": "B03.tif", "bands": [{"name": "B03", "role": "green", "scale": 0.0001}]},
    {"url": "B02.tif", "bands": [{"name": "B02", "role": "blue", "scale": 0.0001}]},
    {"url": "B08.tif", "bands": [{"name": "B08", "role": "nir", "scale": 0.0001}], "lazy": true}
  ],
  "style": {"render": {"type": "rgb", "red": "red", "green": "green", "blue": "blue", "stretch": [0, 0.3]}}
}
```

A time series, two years of one band, opening on the first:

```json
{
  "type": "ria-geotiff/stack", "version": 1,
  "period": "2018",
  "sources": [
    {"url": "ndvi-2018.tif", "bands": ["ndvi"], "period": "2018"},
    {"url": "ndvi-2024.tif", "bands": ["ndvi"], "period": "2024", "lazy": true}
  ],
  "style": {"render": {"type": "pseudocolor", "band": "ndvi", "stretch": [-0.2, 0.9]}}
}
```

## API

- `GeoTiffTileSetModel.create({manifest, ...}, runtime?)`: a URL, File/Blob, JSON string or object → a model.
  `style`, `period`, `terrain`, `tileSize` and `reference` next to `manifest` override the manifest's. `base` (for
  relative URLs when the manifest is not opened from a URL) is in the spec; `resolve(url)` (map URLs yourself:
  local files, a proxy) is in the runtime. A parsed manifest whose URLs are absolute is also a spec, and can be
  given as the spec itself: `create(manifest, runtime)`.
- `model.spec`: the spec of the model as it is now. For a model opened from a manifest it also holds the
  manifest's `title`, `description`, `attribution` and `styles`.
- `readManifest(source, httpOptions?)`, `validateManifest(json)` (problems with a code and a JSON path).
- `toManifest(model, {title, description, attribution, styles, compact})`: the manifest of a model opened from URLs (to
  save a session). It is `model.spec` plus the envelope: every source in its order, opened or not, with its bands
  as described, `period`, `nodata`, `crsName`, `lazy`, `access: "none"` and `sign` (a signer's id); what the
  sources share said once in `defaults` and `bandDescriptions`; `combine` when it was stated; `tileSize`, the
  period shown, `reference` (when the model was opened with one), the style in use and, for terrain, `terrain`.
  Never written: anything of the runtime (credentials, headers, parameters, signers, `rewriteUrl`, `resolve`,
  `access`, cache sizes, limits, listeners). It throws an `Error` for sources opened from a `File` or
  `ArrayBuffer`, and for styles with functions. With `compact: true` (since 1.2.0) it leaves out what opening
  the manifest finds again (the bands a file names, a file's scale, offset and resampling, the default style or a
  ready-made style's id, the default terrain options as `terrain: true`, the last period): a manifest may say only
  what the files and the defaults do not.
- Errors: a manifest that cannot be fetched or parsed rejects with a `ManifestError` whose `code` is
  `"manifest.fetch-failed"` (`params.status`), `"manifest.not-json"`, `"manifest.too-large"` (over 32 MiB) or
  `"manifest.invalid"` (`problems` lists each one with its JSON path).

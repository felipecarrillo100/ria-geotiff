# The ria-geotiff manifest (version 1)

A manifest is the options of `GeoTiffTileSetModel.create()` saved as a JSON file, so a dataset (its files, their bands,
the data type and styles) can be shared, versioned and opened by an application in one call:

```ts
import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";
import {GeoTiffTileSetModel} from "ria-geotiff";

const map = ...;           // your LuciadRIA WebGLMap
const manifestUrl = ...;   // URL of the manifest file
const model = await GeoTiffTileSetModel.create({manifest: manifestUrl});
map.layerTree.addChild(new RasterTileSetLayer(model, {label: "Dataset"}));
```

It uses the same keys as the options, plus what only a file needs. The GeoTIFFs stay where they are and are
streamed by range requests; the manifest only describes them. Options given next to `manifest` override the
manifest's (`GeoTiffTileSetModel.create({manifest, tileSize: 512})`).

JSON Schema: [`schema/ria-geotiff-stack-1.schema.json`](../schema/ria-geotiff-stack-1.schema.json) (in the
package; editors validate and complete the file when `$schema` points to it).

## Recognising the format

Two required fields identify a manifest and its version:

```json
{"type": "ria-geotiff/stack", "version": 1}
```

- `type` names what the manifest opens: `"ria-geotiff/stack"` is a `GeoTiffTileSetModel`, and its keys are the
  options of `GeoTiffTileSetModel.create()`.
- `version` is the version of the format, independent of the library's version. It changes only when keys change
  incompatibly.

A reader rejects any other `type`, and any `version` it does not know, instead of guessing. Unknown properties are
errors too, so typos are reported rather than ignored.

## Fields

| Field | Type | Meaning |
|---|---|---|
| `type` | `"ria-geotiff/stack"` | Required. Identifies the format. |
| `version` | `1` | Required. Format version. |
| `$schema` | string | Optional. URL of the JSON Schema, for editors. |
| `title`, `description`, `attribution` | string | Optional, for user interfaces. |
| `sources` | array of sources | Required. The GeoTIFFs, each with what is known about it. The same band name in several sources is a mosaic; sources with different `period`s are a time series. |
| `period` | string | Optional. The period shown first, for a time series; default the last one. |
| `dataType` | `"image"` or `"elevation"` | Optional. Default `"image"`; `"elevation"` opens terrain (then no `style`). |
| `reference` | string | Optional. The model reference as a LuciadRIA identifier (`"EPSG:32633"`, `"CRS:1"` for pixel coordinates), as the `reference` option; default the files' own. |
| `elevation` | object | Optional. `height` (a band or an expression), `tileSize`, `noDataHeight`, as the `elevation` option. |
| `style` | style | Optional. The style shown first; default an automatic one (true colour when red, green and blue exist). |
| `styles` | object | Optional. Further named styles, for a style picker. |
| `tileSize`, `cacheSize`, `byteCacheSize`, `statisticsSize`, `decodedBlocks`, `credentials` | | Model options, as in `GeoTiffTileSetModel.create()` (`tileSize`: an integer from 16 to 4096). |

`requestHeaders` and `requestParameters` are **never** part of a manifest: they hold secrets, which are passed when
opening (`GeoTiffTileSetModel.create({manifest, requestHeaders})`). They are sent to the manifest's own server and
to the files it lists on that server, never to files on other servers. `credentials` (a mode, not a secret) may be
in a manifest.

### Sources

Each source is a `GeoTiffSource` in JSON: one file, and what is known about it.

| Field | Type | Meaning |
|---|---|---|
| `url` | string | Required. URL of the GeoTIFF, absolute or **relative to the manifest**. |
| `bands` | list of names or band descriptions | The bands of the file, in file order. Default: GDAL band descriptions, else `b1`…`bN`. A band that is not listed does not exist in the model. |
| `period` | string | The period the file belongs to (`"2024"`, `"2024-07"`): letters, digits, `-` and `_`. |
| `scale`, `offset` | number | `value = raw × scale + offset`. Default: the file's GDAL tags. |
| `nodata` | number, `"nan"` or `null` | Raw value meaning no data. Default: the file's GDAL_NODATA. |
| `resampling` | `"nearest"` or `"bilinear"` | Default bilinear; nearest for classes and bit masks. |
| `crsName` | string | The file's coordinate reference (`"EPSG:2056"`), used when the file declares none. |
| `lazy` | boolean | Open the file only when a style reads its bands (and, with `extent`, when the map shows its area). Needs `bands`. |
| `extent` | `[minX, minY, maxX, maxY]` | Where the file's data is, in the model's reference: for a lazy source. |
| `resolution` | number or `[x, y]` | The size of one pixel, in units of the reference: for a lazy source with an extent. |
| `access` | `"none"` | The credentials, headers and parameters given when opening are never sent to this URL. |
| `sign` | string | The `id` of the signer that signs the URL: one of the `signers` given when the manifest is opened. |

A band description, where a name is not enough:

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

JSON cannot hold functions or NaN, so two values have JSON stand-ins: `"sign": "<signer id>"` for a signing
function (the application passes the signer itself in `signers` when it opens the manifest), and `"nodata": "nan"`
for NaN. Applications that map URLs themselves pass a `resolve` hook to `GeoTiffTileSetModel.create`.

A manifest lists files. It does not hold a search: an application that finds its data in a catalog searches there,
and saves the model it opened (`toManifest`). A manifest of an earlier version with a `stac` block is refused with
the problem code `manifest.stac-unsupported`.

## Examples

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

- `GeoTiffTileSetModel.create({manifest, ...})`: a URL, File/Blob, JSON string or object → a model. Options next to
  it override the manifest's; `base` (for relative URLs when the manifest is not opened from a URL) and `resolve(url)`
  (map URLs yourself: local files, a proxy) apply to manifests only. `model.getSource().manifest` is the manifest.
- `readManifest(source, httpOptions?)`, `validateManifest(json)` (problems with a code and a JSON path).
- `toManifest(model, {title, styles})`: the manifest of a model opened from URLs (to save a session): every source
  in its order, opened or not, with its bands as described, `period`, `nodata`, `crsName`, `lazy`, `extent`,
  `resolution`, `access: "none"` and `sign` (a signer's id); `tileSize`, the period shown, `reference` (when the
  model was opened with one) and, for terrain, `dataType` and `elevation`; never headers or parameters. Also not
  written: `credentials`, `cacheSize`, `byteCacheSize`, `statisticsSize`, `decodedBlocks`, function options
  (`signers`, `sign` functions, `rewriteUrl`, `resolve`, `access` hooks). It throws an `Error` for sources opened
  from a `File` or `ArrayBuffer`, and for styles with functions.

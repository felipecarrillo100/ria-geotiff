# ria-geotiff demos

Two small applications, React and MUI around a LuciadRIA map, that use the library from its sources (`src/`), not
from a build. They are the worked examples of the [developer guide](../docs/developer-guide.md): what they do, an
application does with the same few calls.

```bash
cp /path/to/your/luciadria_development.txt demo/public/license.txt   # once; this file is git-ignored
npm run demo                                                          # http://localhost:5299
```

The LuciadRIA license is **not** part of the repository. The demos use the repository's own (dev) LuciadRIA,
deduped with the library's, so there is exactly one LuciadRIA in the page. React, MUI and MUI X Charts are
demo-only dev dependencies: the library has none of them.

## Demo 1: the library alone (`/cog.html`)

No catalog is involved: data comes from URLs, files and manifests.

- **Open**: paste the URL of a COG or of a manifest, drop a file, or choose one from this computer.
  `identifySource` says what it is with one range request (and whether a GeoTIFF is cloud optimized), then
  `GeoTiffTileSetModel.create({url})`, `{file}` or `{manifest}`. Several URLs, one per line, become
  `create({sources})`: a mosaic, or one band per file when you give a name for each. **As terrain** opens the data
  with `dataType: RasterDataType.ELEVATION`.
- **Gallery**: manifests in [`public/scenes`](public/scenes), each a list of sources with their bands and a style.
  Sentinel-2 with thirteen bands in separate files (three are opened, the rest are `lazy`), a 4-band aerial image,
  a terrain mosaic of two tiles in a reference LuciadRIA does not ship, two dates as a time series, and two
  scenes on the repository's test fixtures (served by the dev server only).
- **Style**: ready-made styles that fit the bands (`presetsFor(model)`, found by role), three bands as colours, one
  band or an expression through a colour ramp, the stretch (also for what the map shows now:
  `computeStatistics(bounds)`), the style as JSON, the legend (`getLegend()`) and histograms (`getStatistics()`).
  Restyling over bands that are already read costs no request: watch the **Requests** tab.
- **Swipe against**: a twin of the model in true colour (`withStyle`) or on another period (`withPeriod`); twins
  share files and caches.
- **Bands**: `describeBands()`: name, role, title, unit, and whether the file is open or lazy.
- **Model**: what was opened, and the model as JSON (`toManifest`), to save and open again.
- **On the map**: click for the values at a place (`getValuesAt`); for a time series, the slider is `setPeriod`.

`window.workspace` is there for the console: `workspace.current.model.setStyle({...})`.

## Demo 2: with a STAC catalog (`/stac.html`)

The same model and the same panels, fed by a catalog. [`stac-finder`](https://github.com/felipecarrillo100/stac-finder)
finds the data and describes it as a list of sources; ria-geotiff opens the list. The library does not depend on
stac-finder (it is a dev dependency of this demo, installed from `vendor/`): any other way of building the list
would do, and the demo shows the list as the plain JSON it is.

- **Ready scenes** fill in the form and run it: the clearest Sentinel-2 scene on Earth Search, one scene per month
  as a time series, the same place on the Planetary Computer (other asset names, signed URLs), Landsat, a NAIP
  mosaic, and swissALTI3D as terrain.
- **By hand**, four steps, each one call: connect (`StacClient.connect`, `collections({area})`), choose a collection
  (`collection(id)`), say what you need in the map view (`select({collection, area, datetime, maxCloud, pick})`),
  and hand over: `cogSources(items)` then `GeoTiffTileSetModel.create({sources, signers: DEFAULT_SIGNERS})`.
- **What to notice**: true colour opens three files and the other bands are lazy (Bands tab); a style by roles,
  `(nir - red) / (nir + red)`, works whether the assets are called `nir` and `red` or `B08` and `B04`; a time
  series gets the slider and the swipe of Demo 1; elevation collections are offered as terrain.

Everything after the hand-off is [`src/shared`](src/shared), unchanged from Demo 1. The catalog side is one file,
[`src/stac/CatalogPanel.tsx`](src/stac/CatalogPanel.tsx).

## How it is built

| File | What it shows |
|---|---|
| [`src/shared/workspace.ts`](src/shared/workspace.ts) | Opening models, keeping them, disposing them; one request log for all |
| [`src/shared/MapView.ts`](src/shared/MapView.ts) | The map: layers, flying to data, a view point in the model's reference, swipe |
| [`src/shared/components/StyleEditor.tsx`](src/shared/components/StyleEditor.tsx) | A style editor on `setStyle`, presets, ramps, stretches |
| [`src/shared/components/BandTable.tsx`](src/shared/components/BandTable.tsx), `LegendView`, `Histogram`, `Inspector`, `PeriodBar`, `InfoPanel` | One library call each |
| [`src/cog/OpenPanel.tsx`](src/cog/OpenPanel.tsx) | One box for any URL or file, several URLs, the gallery |
| [`src/shared/references.ts`](src/shared/references.ts) | Definitions of references LuciadRIA does not ship, for `resolveReference` |

`vite.config.ts` serves `test/fixtures` under `/fixtures` and `public/data` under `/data` with HTTP range support,
and relays `/inpe` to INPE's Brazil Data Cube, which has no CORS headers: an application needs a proxy of its own
for such servers (`rewriteUrl`).

Local data, optional: `./demo/prepare-worldclim.sh` builds a 12-band monthly temperature COG in `public/data`
(GDAL, about 40 MB download); `./demo/fetch-swisstopo.sh` downloads sample tiles.

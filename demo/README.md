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

## Demo 2: find data in a STAC catalog, and show it (`/stac.html`)

The purpose of this demo is discovery: give it the URL of your STAC server, find data there, and put what you
select on the map. [`stac-finder`](https://github.com/felipecarrillo100/stac-finder) finds the data and describes
the selected items as a list of sources; ria-geotiff opens the list. The library does not depend on stac-finder
(it is a dev dependency of this demo, installed from `vendor/`): any other way of building the list would do, and
the demo shows the list as the plain JSON it is.

- **Connect**: the start screen asks for the URL of a STAC API, a static catalog or a collection. A few public
  catalogs are listed to try.
- **Catalog**: the collections that match an area (the map view, the world, or a drawn box), a period, formats and
  a text, with their extents on the map.
- **Search**: the items of the chosen collection by area, period, cloud cover, formats, other properties and CQL2;
  or "pick the best" (least cloud, newest, one per month).
- **Items**: every item found is a row in the list and a footprint on the map; tiled collections show as a grid.
  Select in the list (checkboxes) or on the map (click, Shift-click, or the box tool): there is one selection, the
  map's, and both sides show it. **Select all N found** loads the pages not read yet and selects everything the
  search found, so that a mosaic is the whole answer and not its first page.
- **Show on map**: the selected items become one layer: a mosaic (the newest item shows where items overlap) or a
  time series by day, month or year; optionally as terrain. The dialog says how many files that is, warns when the
  selection is smaller than what the search found, and shows the list of sources. Nothing is filled in: where no
  item was selected there is nothing to show.
- **Layers**: the layers shown, with the style, bands and model panels of Demo 1. A mosaic of many files reports
  how far its opening is.
- **Examples** (top right): six ready cases for a presentation or a first look. Each runs the steps above where
  they can be followed, and stops at the Show on map dialog.

Where things are: the explorer is [`src/stac/explorer`](src/stac/explorer) (stac-finder only); the hand-off, the
one place that uses both libraries, is [`src/stac/OpenAsCog.tsx`](src/stac/OpenAsCog.tsx); everything after it is
[`src/shared`](src/shared), the same as in Demo 1. `window.explorer`, `window.stacMap` and `window.workspace` are
there for the console.

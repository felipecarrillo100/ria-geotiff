# Compact manifests: what can be left out (spike)

Each case's full manifest (`toManifest`), every candidate removed alone, reopened and compared with the full
manifest's model: the full manifest it writes, `getBands()`, the periods, the style or terrain, and the pixels of
up to 36 tiles of the first and last levels (terrain: the heights). Then all the removals that held, together.
`spikes/manifest-compact/compact.spike.ts`.

| case | what | full bytes | compact bytes | left out (held) | same model, only the given value no longer repeated | together | reopened compact writes | `toManifest(m, {compact: true})` |
|---|---|---|---|---|---|---|---|---|
| rgb | plain RGB COG | 273 | 104 | sources[0].bands, style | – | ok | full manifest identical | same |
| gray | one band, UInt16, imagery | 225 | 106 | sources[0].bands, style | – | ok | full manifest identical | same |
| palette | a palette file (256 colours) | 8317 | 103 | sources[0].bands, sources[0].resampling, style | – | ok | full manifest identical | same |
| gdal-names | 12 bands named by GDAL descriptions | 315 | 110 | sources[0].bands, style | – | ok | full manifest identical | same |
| s2-scaled | a band with nodata, scale and offset in the file | 248 | 100 | sources[0].bands, sources[0].scale, sources[0].offset, style | – | ok | full manifest identical | same |
| terrain | elevation, terrain: true | 167 | 127 | sources[0].bands, terrain → true, terrain.height, terrain.tileSize | – | ok | full manifest identical | same |
| terrain-given | elevation, height, tileSize given equal to the defaults | 167 | 127 | sources[0].bands, terrain → true, terrain.height, terrain.tileSize | – | ok | full manifest identical | same |
| terrain-options | elevation, a noDataHeight and another tileSize | 184 | 155 | sources[0].bands, terrain.height | – | ok | full manifest identical | same |
| terrain-mosaic | elevation from two tiles | 292 | 216 | every source's bands, terrain → true, terrain.height, terrain.tileSize | combine (combine) | ok | full manifest identical | same |
| rgb-mosaic | an RGB mosaic of two tiles | 373 | 173 | sources[0].bands, sources[1].bands, every source's bands, every source's bands, and style, style | combine (combine) | ok | full manifest identical | same |
| stack | two files as bands (names needed), default style | 327 | 180 | defaults, style | – | ok | full manifest identical | same |
| stack-ndvi | the same with an NDVI expression | 326 | 284 | defaults | – | ok | full manifest identical | same |
| preset | the same with the ndvi preset | 1372 | 195 | defaults, style → "ndvi" | – | ok | full manifest identical | same |
| roles | bands with roles and titles | 417 | 252 | defaults, style | – | ok | full manifest identical | same |
| subset | two of the twelve bands, out of order | 273 | 273 | – | – | ok | full manifest identical | same |
| time-last | a time series, the last period shown | 405 | 239 | period, defaults, style | combine (combine) | ok | full manifest identical | same |
| time-first | the same, the first period shown | 405 | 258 | defaults, style | combine (combine) | ok | full manifest identical | same |
| given-equal | nodata, scale, offset, reference, tileSize given equal to the file's or the default | 299 | 151 | sources[0].bands, sources[0].scale, sources[0].offset, style | sources[0].nodata (sources.0.nodata), tileSize (tileSize), reference (reference) | ok | full manifest identical | library: {"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif","scale":0.0001,"offset":-0.1,"nodata":0}],"reference":"EPSG:32633","tileSize":256} |
| lazy | a lazy source not opened | 326 | 192 | sources[0].scale, sources[0].offset, style | – | ok | full manifest identical | same |
| style-back | RGB restyled, then the default style put back | 273 | 104 | sources[0].bands, style | – | ok | full manifest identical | same |
| style-edited | RGB with the gamma changed | 271 | 240 | sources[0].bands | – | ok | full manifest identical | same |
| twin | a twin (withStyle) of the RGB model | 213 | 182 | sources[0].bands | – | ok | full manifest identical | same |

## Removals that did not hold

| case | removed | result |
|---|---|---|
| rgb | style.render.red | refused: render.red: a band or an expression is required |
| rgb | style.render.green | refused: render.green: a band or an expression is required |
| rgb | style.render.blue | refused: render.blue: a band or an expression is required |
| rgb | style.render.stretch | differs: full, style |
| rgb | style.render.gamma | differs: full, style, pixels |
| gray | style.render.band | refused: render: a band or an expression is required |
| gray | style.render.stretch | differs: full, style |
| palette | style.render.band | refused: render: a band or an expression is required |
| palette | style.render.colorMap | differs: full, style, pixels |
| gdal-names | style.render.red | refused: render.red: a band or an expression is required |
| gdal-names | style.render.green | refused: render.green: a band or an expression is required |
| gdal-names | style.render.blue | refused: render.blue: a band or an expression is required |
| gdal-names | style.render.stretch | differs: full, style |
| s2-scaled | style.render.band | refused: render: a band or an expression is required |
| s2-scaled | style.render.stretch | differs: full, style |
| terrain-options | terrain → true | differs: full, terrain, levels, pixels |
| terrain-options | terrain.tileSize | differs: full, terrain, levels, pixels |
| terrain-options | terrain.noDataHeight | differs: full, terrain, pixels |
| terrain-mosaic | sources[0].bands | differs: full, bands, pixels |
| terrain-mosaic | sources[1].bands | differs: full, bands, pixels |
| rgb-mosaic | style.render.red | refused: render.red: a band or an expression is required |
| rgb-mosaic | style.render.green | refused: render.green: a band or an expression is required |
| rgb-mosaic | style.render.blue | refused: render.blue: a band or an expression is required |
| rgb-mosaic | style.render.stretch | differs: full, style |
| rgb-mosaic | style.render.gamma | differs: full, style, pixels |
| stack | sources[0].bands | refused: render.band: unknown band "red". Available: b1, nir |
| stack | sources[1].bands | differs: full, bands |
| stack | every source's bands | refused: render.band: unknown band "red". Available: b1 |
| stack | every source's bands, and style | differs: full, bands, style, pixels |
| stack | style.render.band | refused: render: a band or an expression is required |
| stack | style.render.stretch | differs: full, style |
| stack-ndvi | sources[0].bands | refused: render.expression: unknown band "red". Available: b1, nir |
| stack-ndvi | sources[1].bands | refused: render.expression: unknown band "nir". Available: red, b1 |
| stack-ndvi | every source's bands | refused: render.expression: unknown band "nir". Available: b1 |
| stack-ndvi | every source's bands, and style | differs: full, bands, style, pixels |
| stack-ndvi | style | differs: full, style, pixels |
| stack-ndvi | style.render.expression | refused: render: a band or an expression is required |
| stack-ndvi | style.render.stretch | differs: full, style, pixels |
| preset | sources[0].bands | refused: render.expression: unknown band "red". Available: b1, nir |
| preset | sources[1].bands | refused: render.expression: unknown band "nir". Available: red, b1 |
| preset | every source's bands | refused: render.expression: unknown band "nir". Available: b1 |
| preset | every source's bands, and style | differs: full, bands, style, pixels |
| preset | style | differs: full, style, pixels |
| preset | style.render.expression | refused: render: a band or an expression is required |
| preset | style.render.stretch | differs: full, style, pixels |
| preset | style.render.colorMap | differs: full, style, pixels |
| roles | sources[0].bands | refused: render.red: unknown band "B04". Available: b1, B08, nir |
| roles | sources[1].bands | refused: render.green: unknown band "B08". Available: B04, b1, red |
| roles | every source's bands | refused: render.red: unknown band "B04". Available: b1 |
| roles | every source's bands, and style | differs: full, bands, style, pixels |
| roles | style.render.red | refused: render.red: a band or an expression is required |
| roles | style.render.green | refused: render.green: a band or an expression is required |
| roles | style.render.blue | refused: render.blue: a band or an expression is required |
| roles | style.render.stretch | differs: full, style |
| subset | sources[0].bands | differs: full, bands |
| subset | style | differs: full, style |
| subset | style.render.band | refused: render: a band or an expression is required |
| subset | style.render.stretch | differs: full, style |
| time-last | sources[0].bands | differs: full, bands |
| time-last | sources[1].bands | refused: render.band: unknown band "red". Available: b1 |
| time-last | every source's bands | refused: render.band: unknown band "red". Available: b1 |
| time-last | every source's bands, and style | differs: full, bands, style |
| time-last | style.render.band | refused: render: a band or an expression is required |
| time-last | style.render.stretch | differs: full, style |
| time-first | sources[0].bands | refused: render.band: unknown band "red". Available: b1 |
| time-first | sources[1].bands | differs: full, bands |
| time-first | every source's bands | refused: render.band: unknown band "red". Available: b1 |
| time-first | every source's bands, and style | differs: full, bands, style |
| time-first | period | differs: full, period |
| time-first | style.render.band | refused: render: a band or an expression is required |
| time-first | style.render.stretch | differs: full, style |
| given-equal | style.render.band | refused: render: a band or an expression is required |
| given-equal | style.render.stretch | differs: full, style |
| lazy | sources[0].bands | refused: render.band: unknown band "red". Available: b1, nir |
| lazy | sources[1].bands | refused: sources[1] is lazy and has no bands: name its bands (bands: ["red"]), since their names ca |
| lazy | every source's bands | refused: sources[1] is lazy and has no bands: name its bands (bands: ["red"]), since their names ca |
| lazy | every source's bands, and style | refused: sources[1] is lazy and has no bands: name its bands (bands: ["red"]), since their names ca |
| lazy | style.render.band | refused: render: a band or an expression is required |
| lazy | style.render.stretch | differs: full, style |
| style-back | style.render.red | refused: render.red: a band or an expression is required |
| style-back | style.render.green | refused: render.green: a band or an expression is required |
| style-back | style.render.blue | refused: render.blue: a band or an expression is required |
| style-back | style.render.stretch | differs: full, style |
| style-back | style.render.gamma | differs: full, style, pixels |
| style-edited | style | differs: full, style, pixels |
| style-edited | style.render.red | refused: render.red: a band or an expression is required |
| style-edited | style.render.green | refused: render.green: a band or an expression is required |
| style-edited | style.render.blue | refused: render.blue: a band or an expression is required |
| style-edited | style.render.stretch | differs: full, style |
| style-edited | style.render.gamma | differs: full, style, pixels |
| twin | style | differs: full, style, pixels |
| twin | style.render.band | refused: render: a band or an expression is required |
| twin | style.render.colorMap | differs: full, style, pixels |

## Fragility: a compact manifest against a changed file

| change | manifest | result |
|---|---|---|
| GDAL descriptions removed from the file | full | opens; bands Jan, Feb, Mar, …; style {"type":"rgb","red":"Jan","green":"Feb","blue":"Mar","stretch":{"type" |
| GDAL descriptions removed from the file | compact | opens; bands b1, b2, b3, …; style {"type":"rgb","red":"b1","green":"b2","blue":"b3","stretch":{"type":"p |
| nodata changed in the file (−9999 → −1) | full | opens; band b1; 0 nodata heights in tile 0 |
| nodata changed in the file (−9999 → −1) | compact | opens; band b1; 0 nodata heights in tile 0 |

## The compact manifests

**rgb**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/rgb-3857-uint8.tif"}]}
```

**gray**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/gray-3857-uint16.tif"}]}
```

**palette**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/palette-uint8.tif"}]}
```

**gdal-names**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/monthly-4326-float32.tif"}]}
```

**s2-scaled**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif"}]}
```

**terrain**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/elevation-3857-float32.tif"}],"terrain":true}
```

**terrain-given**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/elevation-3857-float32.tif"}],"terrain":true}
```

**terrain-options**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/elevation-3857-float32.tif"}],"terrain":{"tileSize":32,"noDataHeight":0}}
```

**terrain-mosaic**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/elevation-3857-float32-west.tif"},{"url":"…/elevation-3857-float32-east.tif"}],"combine":"mosaic","terrain":true}
```

**rgb-mosaic**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/data/rgb-west.tif"},{"url":"…/data/rgb-east.tif"}],"combine":"mosaic"}
```

**stack**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif","bands":["red"]},{"url":"…/s2-nir-10m.tif","bands":["nir"]}]}
```

**stack-ndvi**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif","bands":["red"]},{"url":"…/s2-nir-10m.tif","bands":["nir"]}],"style":{"render":{"type":"pseudocolor","expression":"(nir - red) / (nir + red)","stretch":[-0.2,0.9]}}}
```

**preset**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif","bands":["red"]},{"url":"…/s2-nir-10m.tif","bands":["nir"]}],"style":"ndvi"}
```

**roles**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif","bands":[{"name":"B04","role":"red","title":"Red"}]},{"url":"…/s2-nir-10m.tif","bands":[{"name":"B08","role":"nir","title":"NIR"}]}]}
```

**subset**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/monthly-4326-float32.tif","bands":[{"name":"Jan","band":1},{"name":"Mar","band":3}]}],"style":{"render":{"type":"pseudocolor","band":"Mar","stretch":{"type":"percentile","low":2,"high":98}}}}
```

**time-last**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif?a","bands":["red"],"period":"2024-01"},{"url":"…/s2-red-10m.tif?b","bands":["red"],"period":"2024-02"}],"combine":"time"}
```

**time-first**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif?a","bands":["red"],"period":"2024-01"},{"url":"…/s2-red-10m.tif?b","bands":["red"],"period":"2024-02"}],"combine":"time","period":"2024-01"}
```

**given-equal**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif","nodata":0}],"reference":"EPSG:32633","tileSize":256}
```

**lazy**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/s2-red-10m.tif","bands":["red"]},{"url":"…/s2-nir-10m.tif","bands":["nir"],"lazy":true}]}
```

**style-back**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/rgb-3857-uint8.tif"}]}
```

**style-edited**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/rgb-3857-uint8.tif"}],"style":{"render":{"type":"rgb","red":"red","green":"green","blue":"blue","stretch":{"type":"percentile","low":2,"high":98},"gamma":2}}}
```

**twin**

```json
{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"…/rgb-3857-uint8.tif"}],"style":{"render":{"type":"pseudocolor","band":"green","colorMap":"viridis"}}}
```


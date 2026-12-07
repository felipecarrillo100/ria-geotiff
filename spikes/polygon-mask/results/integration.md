# Round 1, integration (prototype branch spike/polygon-mask)

## I2: read skipping: all tiles of a level, the demo's 8.0 MiB RGB COG (EPSG:2056), a field a tenth of its width

| level | tiles | no polygon: requests / KiB | polygon, skipping off: requests / KiB | polygon, skipping on: requests / KiB | tiles skipped | polygon ms total | visible pixels (off = on) |
|---|---|---|---|---|---|---|---|
| 0 | 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 | 0.8 | 219 |
| 1 | 4 | 0 / 0 | 0 / 0 | 0 / 0 | 0 | 0.7 | 869 |
| 2 | 16 | 0 / 0 | 0 / 0 | 0 / 0 | 12 | 1.4 | 3447 |
| 3 | 64 | 6 / 448 | 6 / 448 | 2 / 128 | 60 | 4.6 | 13789 |
| 4 | 256 | 22 / 1664 | 22 / 1664 | 1 / 128 | 252 | 15.4 | 55281 |
| 5 | 1024 | 90 / 6080 | 90 / 6080 | 4 / 320 | 1008 | 68.1 | 221119 |

## I3: terrain

- A height naming the polygon at create, before the polygon exists: refused ("terrain.height: unknown band "aoi". Available: b1"). The polygon must be known when the height is compiled.
- All levels: heights kept 47255 (equal to the unclipped terrain within one quantisation step of the tiles: 47255, beyond it: 0; largest difference 0.97 steps); made no data 124777 (of which already no data: 1008).
- Polygon band time over all terrain tiles: 0.5 ms.

## I4: statistics

- Whole file: min 0, max 0.12700000405311584, mean 0.1. Inside the polygon (columns 0-31, DN 1000-1310 expected): min 0, max 0.03137499839067459, mean 0.0.
- Inverted (outside the polygon): min 0.03162499889731407, max 0.12700000405311584, mean 0.1.

## I5: zones

- Level 0 tile colours: {"255,0,0":7936,"0,0,255":8448,"transparent":49152}

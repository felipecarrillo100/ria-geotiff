# Round 1, reprojection (Node v24.15.0)

## R1: the polygon to the model's reference, once

| polygon | to | vertices | ms, new point per vertex (MapEvolution) | ms, reused points | µs per vertex | edges added for ¼ pixel (2.5 m) | for 0.25 m | densify ms (2.5 m) | failures |
|---|---|---|---|---|---|---|---|---|---|
| field | EPSG:32633 | 10 | 0.4 | 0.0 | 4.98 | 0 | 0 | 0.1 | 0 |
| rectangle 3° x 2° | EPSG:32633 | 5 | 0.0 | 0.0 | 2.64 | 68 | 140 | 0.3 | 0 |
| rectangle 3° x 2° | EPSG:3035 | 5 | 0.5 | 0.1 | 15.61 | 73 | 156 | 0.4 | 0 |
| Norway | EPSG:32633 | 15,817 | 11.0 | 13.1 | 0.83 | 648 | 6,802 | 10.9 | 0 |
| Norway | EPSG:3857 | 15,817 | 6.6 | 2.9 | 0.18 | 1,104 | 11,379 | 4.5 | 0 |
| Norway | EPSG:3035 | 15,817 | 9.8 | 4.6 | 0.29 | 601 | 6,555 | 11.3 | 0 |
| ragged 1M | EPSG:32633 | 1,000,000 | 259.8 | 277.0 | 0.28 | 0 | 0 | 399.6 | 0 |

## R1 / R2 / R3 on boundary tiles (256 x 256), pixels differing from R2 (exact for straight lon/lat edges)

| polygon | to | pixel m | R1 ms (fill only) | R1 ≠ R2, undensified | R1 ≠ R2, densified ¼ px | R2 ms (65,536 transforms + test) | R3 17×17 ms | R3 ≠ R2 | R3 33×33 ≠ R2 |
|---|---|---|---|---|---|---|---|---|---|
| field | EPSG:32633 | 640 | 0.06 | 0 | 0 | 19.95 | 2.82 | 0 | 0 |
| field | EPSG:32633 | 80 | 0.06 | 0 | 0 | 17.06 | 1.91 | 0 | 0 |
| field | EPSG:32633 | 10 | 0.04 | 0 | 0 | 15.82 | 1.46 | 0 | 0 |
| rectangle 3° x 2° | EPSG:32633 | 640 | 0.03 | 247 | 16 | 15.97 | 2.26 | 0 | 0 |
| rectangle 3° x 2° | EPSG:32633 | 80 | 0.06 | 702 | 59 | 15.99 | 2.84 | 0 | 0 |
| rectangle 3° x 2° | EPSG:32633 | 10 | 0.06 | 246 | 6 | 15.23 | 2.02 | 0 | 0 |
| rectangle 3° x 2° | EPSG:3035 | 640 | 0.07 | 336 | 49 | 21.80 | 3.06 | 4 | 2 |
| rectangle 3° x 2° | EPSG:3035 | 80 | 0.08 | 442 | 46 | 20.65 | 3.13 | 0 | 0 |
| rectangle 3° x 2° | EPSG:3035 | 10 | 0.08 | 910 | 25 | 19.99 | 2.91 | 0 | 0 |
| Norway | EPSG:32633 | 640 | 0.15 | 3 | 3 | 52.92 | 14.60 | 8 | 3 |
| Norway | EPSG:32633 | 80 | 0.24 | 22 | 22 | 68.92 | 33.63 | 1 | 0 |
| Norway | EPSG:32633 | 10 | 0.21 | 4 | 4 | 63.74 | 28.92 | 0 | 0 |
| Norway | EPSG:3857 | 640 | 0.19 | 0 | 0 | 35.80 | 24.96 | 1 | 0 |
| Norway | EPSG:3857 | 80 | 0.19 | 2 | 2 | 32.82 | 27.46 | 0 | 0 |
| Norway | EPSG:3857 | 10 | 0.18 | 3 | 3 | 34.23 | 29.25 | 0 | 0 |
| Norway | EPSG:3035 | 640 | 0.31 | 9 | 9 | 60.81 | 41.65 | 28 | 5 |
| Norway | EPSG:3035 | 80 | 0.24 | 26 | 26 | 61.36 | 37.15 | 0 | 0 |
| Norway | EPSG:3035 | 10 | 0.18 | 12 | 12 | 48.82 | 29.67 | 0 | 0 |

## R4: failure cases

| polygon | to | vertices | failed vertices | result's box (km) | note |
|---|---|---|---|---|---|
| Russia (crosses 180°, split there by Natural Earth) | EPSG:32633 | 36756 | 17814 | 4549 x 4786 |  |
| Russia | EPSG:3857 | 36756 | 0 | 40075 x 11815 |  |
| Fiji (split at 180°) | EPSG:3857 | 1476 | 0 | 40075 x 1077 |  |
| a ring 179°E → 181°E (not split, as some tools write it) | EPSG:3857 | 5 | 0 | 39852 x 116 |  |
| the same ring, normalizeWrapAround | EPSG:3857 (wrap) | 5 | 0 | 39852 x 116 |  |
| a ring around the North Pole (80°N) | EPSG:3857 | 5 | 0 | 30056 x 0 |  |
| a ring reaching 90°N | EPSG:3857 | 5 | 2 | 1113 x 0 |  |
| Antarctica | EPSG:3031 | 23815 | 0 | 5338 x 4814 |  |
| Antarctica | EPSG:3857 | 23815 | 771 | 40075 x 11523 |  |

## R5: clip the lon/lat polygon to the image's footprint (its bounds in CRS84, 1% margin), then transform

| polygon | image | to | vertices | after the clip | clip ms | transform ms | failed vertices |
|---|---|---|---|---|---|---|---|
| Russia | a Sentinel-2-sized tile in Sweden (15°E 60°N) | EPSG:32633 | 36,756 | 0 | 6.9 | 0.0 | 0 |
| Russia | a Sentinel-2-sized tile over the Oslo fjord | EPSG:32633 | 36,756 | 0 | 1.7 | 0.0 | 0 |
| Russia | Mercator image over Norway | EPSG:3857 | 36,756 | 756 | 4.7 | 0.1 | 0 |
| Norway | a Sentinel-2-sized tile in Sweden (15°E 60°N) | EPSG:32633 | 15,817 | 0 | 2.0 | 0.0 | 0 |
| Norway | a Sentinel-2-sized tile over the Oslo fjord | EPSG:32633 | 15,817 | 292 | 3.2 | 0.0 | 0 |
| Norway | Mercator image over Norway | EPSG:3857 | 15,817 | 12,760 | 0.8 | 1.0 | 0 |

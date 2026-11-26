# Manifest freeze spikes: findings

Run: `npx vitest run --config spikes/vitest.config.ts`. Each spike prints its measurements.

## Spike 1: expression language (`expression.spike.ts`)

What would be hard to change once the style format is frozen.

**Bugs or traps to fix before freezing**

1. **Round-trip bug:** `["band", "pi"]` formats as `pi`, which parses back as the constant π. `formatExpression`
   must write band names that clash with constants or function names in a form that reads back as a band.
2. **Bare constants block the future:** `pi` is the only constant, and any identifier is a band name. Adding a
   constant later (`e`, `nan`) would silently change the meaning of every style with a band of that name. Freeze
   rule: no new bare constants; new constants are functions (`e()`, `nan()`), which are safe because a band name
   followed by `(` is already an error.
3. **Band names the text form cannot write:** `nir-08` reads as `nir - 08`, and `eo.red` fails. STAC asset keys and
   time-series names can contain `-` or `.`. The text form needs a quoted band syntax (for example `"nir-08"` or
   `[nir-08]`) before the freeze; the JSON-array form already has `["band", name]`.
4. **"Compatible with TiTiler" is not true for `^`:** here it is power, while in numexpr (rio-tiler, TiTiler) `^`
   is bitwise xor and `**` is power. A TiTiler expression with `^` changes meaning silently. Either reject `^` and
   keep only `**`, or document the difference and make the converter from STAC `renders` translate.
5. **Float32 data against float64 literals:** `x == 0.1` is false on a band holding 0.1 as Float32. Comparisons
   need a defined rule: compare in float32 (round the literal with `Math.fround`), or document that equality is for
   integers and classes only.

**Gaps (can be added after the freeze as new functions, with "since" versions)**

- No bit operations for QA bands (Landsat `QA_PIXEL`): today they need `floor(qa / 8) - 2 * floor(qa / 16)`.
  Candidates: `bitand(x, m)`, `bit(x, n)`. Masks have `bits`, expressions do not.
- No modulo, no several outputs (rio-tiler's `b1 + 2; b1 * 4`), no numexpr names (`arctan2`, `arcsin`).
- `round` rounds halves up (2.5 → 3, -2.5 → -2); numpy rounds halves to even (2.5 → 2). Write the rule down.

**Fine as they are**

- `formatExpression` gives a stable canonical text: formatting twice gives the same text and the same tree.
- Division by zero and 0/0 give NaN (missing data), and NaN is false in `where` and the logical operators.
- `1 < x < 3` is `(1 < x) < 3`, as in C and JavaScript: legal but surprising; document it.

## Spike 2: stretch determinism (`stretch.spike.ts`, results in `stretch-results.md`)

Measured on real COGs: Earth Search Sentinel-2 red (10980 × 10980, reflectance) and a Copernicus DEM 30 m tile
(3600 × 3600). Each range was computed with `statisticsSize` from 64 to 2048 points, and on a quarter of the
extent, against a reference of 4096 points over the whole file. The drift is the largest change of either end of
the range, as a percentage of the reference range. The Landsat asset of the run had no https href and was left out.

| Stretch | Sentinel-2 red, 512 points | Sentinel-2 red, 2048 points | Sentinel-2 red, other area | DEM, 512 points | DEM, other area |
|---|---|---|---|---|---|
| percentile 2–98 | 17 % | 4 % | **524 %** | 0.3 % | 13 % |
| percentile 0.5–99.5 | 19 % | 5 % | 405 % | 0.3 % | 13 % |
| stddev 2 | 12 % | 3 % | 526 % | 0.1 % | 20 % |
| minmax | 63 % | 41 % | 2 % | 3.5 % | 14 % |

**What it means**

1. **A saved statistics-based stretch is not reproducible from the rule alone.**
   - On imagery the range moves by up to 17 % with the default sample size (512). Smaller samples read coarser
     overviews, whose averaged pixels have another distribution. Across another area it moves by a factor of five.
   - Smooth data (the DEM) is stable to under 1 % for the same area, but still 13–20 % across areas.
2. **The histogram is not the problem.** At 256 bins a bin is 2.4 % of the range on Sentinel-2 (its maximum is a
   bright outlier) and 0.6 % on the DEM: smaller than the drift from sampling.
3. **minmax is unusable as a saved stretch on imagery:** one outlier sets it (41–81 % drift).

**Decision for the style format**

- A style keeps the rule (`{type: "percentile", low: 2, high: 98}`), and the writer also stores the range it
  resolved to and where, as `resolved: {min, max, area, statisticsSize}`.
- On reading, a style with `resolved` draws exactly that range by default: the same look on every machine and in
  every release. The application can ask to recompute (for a view-adapted stretch), as QGIS does with its saved
  min/max and its "accuracy" and "extent" settings.
- A style without `resolved` (written by hand) is computed on open. The spec says the result is an estimate, with
  the sampling rule written down.
- Golden tests of statistics-based stretches compare `resolved` values exactly, and computed ones with a tolerance:
  1 % for smooth data. Imagery is compared only on the same sample size and area.

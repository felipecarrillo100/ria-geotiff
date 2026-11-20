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

## Spike 2: stretch determinism

Not run yet. To measure: how far percentile 2–98 and stddev ranges drift with `statisticsSize`, the overview read
and the area; and the 256-bin histogram error when the range has outliers (Sentinel-2 saturation at 65535 makes a
bin about 256 units wide).

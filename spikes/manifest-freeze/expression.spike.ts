// Spike 1: what of the expression language would be hard to change after the freeze.
import {it} from "vitest";
import {compileExpression, expressionBands, formatExpression, parseExpression, toExpressionNode} from "../../src/rs/expression.js";

function run(src: string, bands: Record<string, number[]>): string {
    try {
        const tree = parseExpression(src);
        const names = [...expressionBands(tree)];
        const n = Math.max(1, ...Object.values(bands).map((v) => v.length));
        const out = new Float32Array(n);
        const fn = compileExpression(tree, names);
        fn(Object.fromEntries(names.map((b) => [b, new Float32Array(bands[b] ?? new Array(n).fill(0))])), n, out);
        return `bands [${names.join(", ")}] → ${Array.from(out).map((v) => Number.isNaN(v) ? "NaN" : +v.toPrecision(6)).join(", ")}`;
    } catch (e) {
        return `✗ ${(e as Error).message}`;
    }
}

it("probes", () => {
    const cases: [string, string, Record<string, number[]>][] = [
        // Names and reserved words
        ["band named like a constant", "pi + 0", {}],
        ["band 'e' (no constant e today)", "e * 2", {e: [3]}],
        ["hyphenated asset key", "nir-08", {nir: [5]}],
        ["dotted name", "eo.red", {}],
        ["case-sensitive bands", "NIR - nir", {NIR: [2], nir: [1]}],
        ["case-insensitive functions", "ABS(x)", {x: [-2]}],
        ["band followed by ( is a call", "red(1)", {}],
        // Operators that differ from TiTiler (numexpr)
        ["^ is power here (xor in numexpr)", "x ^ 2", {x: [3]}],
        ["** power", "x ** 2", {x: [3]}],
        ["modulo", "x % 2", {x: [5]}],
        ["numexpr bitwise and", "x & 1", {x: [5]}],
        ["several outputs (rio-tiler ;)", "b1 + 2; b1 * 4", {b1: [1]}],
        ["numexpr arctan2 name", "arctan2(y, x)", {y: [1], x: [1]}],
        ["ternary", "x > 0 ? 1 : 0", {x: [1]}],
        // Numbers
        ["float32 data vs float64 literal", "x == 0.1", {x: [0.1]}],
        ["division by zero", "x / 0", {x: [1]}],
        ["0/0", "x / x", {x: [0]}],
        ["round halves (numpy rounds to even)", "round(x)", {x: [2.5, -2.5, 0.5]}],
        ["power precedence", "-x ^ 2", {x: [3]}],
        ["comparison chain", "1 < x < 3", {x: [5]}],
        ["NaN in where condition", "where(x > 0, 1, 2)", {x: [NaN]}],
        ["NaN and !=", "x != 1", {x: [NaN]}],
        ["mean with NaN", "mean(a, b)", {a: [1], b: [NaN]}],
        ["bit test for QA bands (no bit functions)", "floor(qa / 8) - 2 * floor(qa / 16)", {qa: [8, 24, 16]}],
    ];
    const lines = cases.map(([what, src, bands]) => `| ${what} | \`${src}\` | ${run(src, bands)} |`);
    // Round trip through formatExpression: the canonical text a writer would store.
    const trips = ["(nir - red) / (nir + red)", "2 ^ 3 ^ 2", "-x ^ 2", "a - (b - c)", "a / (b * c)", "!(a && b) || c",
        "where(scl == 6, 1, 0)", "1e-3 * x", "ABS(x)", "x ** 2"].map((src) => {
        const once = formatExpression(parseExpression(src));
        const twice = formatExpression(parseExpression(once));
        const same = JSON.stringify(parseExpression(once)) === JSON.stringify(parseExpression(src));
        return `| \`${src}\` | \`${once}\` | ${once === twice ? "stable" : "UNSTABLE"} | ${same ? "same tree" : "TREE CHANGED"} |`;
    });
    // JSON-array form, the second syntax.
    const arrays = [["/", ["-", "nir", "red"], ["+", "nir", "red"]], ["where", ["==", "scl", 6], 1, 0], ["band", "pi"], ["%", "x", 2]].map((a) => {
        try { return `| \`${JSON.stringify(a)}\` | \`${formatExpression(toExpressionNode(a as never))}\` |`; } catch (e) { return `| \`${JSON.stringify(a)}\` | ✗ ${(e as Error).message} |`; }
    });
    console.log(["| Case | Expression | Result |", "|---|---|---|", ...lines, "",
        "| Given | formatExpression | Again | Tree |", "|---|---|---|---|", ...trips, "",
        "| JSON array | As text |", "|---|---|", ...arrays].join("\n"));
});

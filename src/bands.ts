/**
 * Bands: how a file says what is in it, and how a name in a style finds a band.
 *
 * A band has a **name** (its identity: what the data calls it), optionally a **role** (its meaning: `red`, `nir`),
 * **aliases** (other names that find it) and a **period** (the time it belongs to, given on its source). A style
 * may name a band by its name, an alias or its role; `name@period` names a band of another period (see
 * {@link periodId} for how a period is written there).
 */
import {formatExpression, toExpressionNode, type ExpressionArray, type ExpressionNode} from "./rs/expression.js";
import {renderSources, type BandStyle, type ChannelSpec, type MaskRule} from "./rs/style.js";

/**
 * One band of a file, described. Only `name` is needed; the rest is for those who have it (a manifest, a catalog).
 *
 * @example
 * ```ts
 * // The bands of a four-band file: names only, then one band described in full.
 * const bands = ["red", "green", "blue", "nir"];
 * const described = [{name: "B08", role: "nir", title: "Band 8 - NIR, 10 m", unit: "reflectance", wavelength: 0.842, scale: 0.0001}];
 * ```
 *
 * @category Bands
 */
export interface BandDescription {
    /**
     * The name of the band: its identity, used in styles, expressions and {@link GeoTiffTileSetModel.getValuesAt}.
     * An identifier (letters, digits, `_`, not starting with a digit). The same name in several sources of one
     * period makes a mosaic of that band; in sources of different periods, the band over time.
     */
    name: string;
    /**
     * Which band of the file, counted from 1 as GDAL does. Default: its place in the list (the first description
     * is band 1). A band of the file that no description names does not exist in the model and is never read.
     */
    band?: number;
    /**
     * What the band means, as one word a style can use in place of its name: `"red"`, `"green"`, `"blue"`,
     * `"nir"`, `"swir16"`, ... (see {@link BAND_ROLES} for the usual ones). A style written with roles works on
     * every model whose bands have them, whatever their names. At most one band of a period may have a role.
     */
    role?: string;
    /** Other names that find the band (`"B04"` for a band named `red`). No two bands of a period may share one. */
    aliases?: string[];
    /** A title for people: `"Band 4 - Red, 10 m"`. */
    title?: string;
    /** The unit of its values, after scale and offset: `"m"`, `"K"`, `"reflectance"`. */
    unit?: string;
    /** Its centre wavelength in micrometres. */
    wavelength?: number;
    /**
     * The type of the raw values, as the catalog declares it: `"uint8"`, `"uint16"`, `"int16"`, `"float32"`, ...
     * For display, and for a band whose file is not open yet; the file decides what is read.
     */
    dataType?: string;
    /** Multiplier of `value = raw * scale + offset` for this band. Default: the source's `scale`, else the file's. */
    scale?: number;
    /** Offset of `value = raw * scale + offset` for this band. Default: the source's `offset`, else the file's. */
    offset?: number;
    /**
     * Statistics of the band's raw values, when they are known beforehand (a catalog's `raster:bands` statistics,
     * the file's GDAL statistics). With them, a style that stretches this band by its statistics is drawn at once:
     * the model does not read a sample of the data first. `minimum` and `maximum` are needed; with `mean` and
     * `stddev`, or a `histogram`, percentile and standard deviation stretches are closer to the data.
     * {@link GeoTiffTileSetModel.computeStatistics} replaces them with statistics read from the data.
     */
    statistics?: {
        /** The smallest value. */
        minimum: number;
        /** The largest value. */
        maximum: number;
        /** The mean. */
        mean?: number;
        /** The standard deviation. */
        stddev?: number;
        /** How the values are spread: counts of equal-width bins from `min` to `max`. */
        histogram?: {
            /** Lower edge of the first bin. */
            min: number;
            /** Upper edge of the last bin. */
            max: number;
            /** The number of values in each bin. */
            counts: number[];
        };
    };
}

/**
 * A band of a model, described once whatever its periods: see {@link GeoTiffTileSetModel.describeBands}.
 *
 * @category Bands
 */
export interface BandOverview extends BandDescription {
    /** The periods the band has, sorted; empty for a band without periods. */
    periods: string[];
    /** Whether a source that holds the band is open (false for a band whose sources are all still closed). */
    opened: boolean;
}

/**
 * The usual roles of bands: the common names of the STAC Electro-Optical extension. A role is any identifier; these
 * are the ones the ready-made styles of `ria-geotiff/presets` ask for.
 *
 * @category Bands
 */
export const BAND_ROLES = ["coastal", "blue", "green", "red", "yellow", "pan", "rededge", "rededge071", "rededge075", "rededge078", "nir", "nir08", "nir09",
    "cirrus", "swir16", "swir22", "lwir", "lwir11", "lwir12"] as const;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A period label: letters, digits, `_` and `-` (`2024`, `2024-07`, `2024-Q3`, `2024-07-15`). */
export const PERIOD = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * A period as it is written after `@` in an expression: its label with every character that is not a letter, a
 * digit or `_` replaced by `_` (`2024-07` is `2024_07`, `2024-Q3` is `2024_Q3`), so that `-` always subtracts.
 *
 * @param period A period label.
 * @returns The label as an expression writes it.
 * @example
 * ```ts
 * const expression = `nir@${periodId("2024-07")} - nir@${periodId("2018-07")}`;   // "nir@2024_07 - nir@2018_07"
 * ```
 *
 * @category Bands
 */
export const periodId = (period: string): string => period.replace(/[^A-Za-z0-9_]/g, "_");

/** The key of a band inside a model: its name, with `@period` when its source has a period. @internal */
export const bandKey = (name: string, period?: string | null): string => (period ? `${name}@${periodId(period)}` : name);

/** A band of a model, as far as finding it goes. @internal */
export interface BandEntry {
    key: string;
    name: string;
    period?: string;
    role?: string;
    aliases: string[];
}

/**
 * What a name in a style resolved to; see {@link GeoTiffTileSetModel.resolveBand}.
 *
 * @category Bands
 */
export interface ResolvedBand {
    /** The band's name. */
    name: string;
    /** Its period, for a band of a time series. */
    period?: string;
    /** How the name was found: it is the band's name, one of its aliases, or its role. */
    via: "name" | "alias" | "role";
}

/**
 * The band descriptions of a source's `bands`, checked: a list of names or descriptions.
 *
 * @internal
 */
export function describedBands(bands: unknown, where: string): BandDescription[] | undefined {
    if (bands === undefined) return undefined;
    if (!Array.isArray(bands) || bands.length === 0) {
        throw new RangeError(`${where} must be a list of band names or descriptions, such as ["red", "green", "blue"] or [{name: "B04", role: "red"}]; got ${JSON.stringify(bands)}`);
    }
    const seen = new Set<string>();
    return bands.map((b, i) => {
        const d: BandDescription = typeof b === "string" ? {name: b} : b as BandDescription;
        const at = `${where}[${i}]`;
        if (!d || typeof d !== "object" || typeof d.name !== "string") {
            throw new RangeError(`${at} must be a band name or a description with a name, such as "red" or {name: "B04", role: "red"}; got ${JSON.stringify(b)}`);
        }
        if (!IDENTIFIER.test(d.name)) throw new RangeError(`${at}: the band name "${d.name}" must be an identifier (letters, digits and _, not starting with a digit)`);
        if (seen.has(d.name)) throw new RangeError(`${at}: the band name "${d.name}" is given twice in this source`);
        seen.add(d.name);
        if (d.band !== undefined && !(Number.isInteger(d.band) && d.band >= 1)) {
            throw new RangeError(`${at}.band must be the number of a band of the file, counted from 1; got ${JSON.stringify(d.band)}`);
        }
        for (const [field, value] of [["role", d.role], ...(d.aliases ?? []).map((a) => ["aliases", a] as const)] as [string, unknown][]) {
            if (value !== undefined && (typeof value !== "string" || !IDENTIFIER.test(value))) {
                throw new RangeError(`${at}.${field}: "${String(value)}" must be an identifier (letters, digits and _, not starting with a digit)`);
            }
        }
        if (d.aliases !== undefined && !Array.isArray(d.aliases)) throw new RangeError(`${at}.aliases must be a list of names; got ${JSON.stringify(d.aliases)}`);
        return d;
    });
}

/**
 * Checks that every name, alias and role finds one band: within a period (and among the bands without one), no
 * two bands may share a role or an alias, and no alias or role may be another band's name.
 *
 * @internal
 */
export function checkBandEntries(entries: BandEntry[]): void {
    const periods = new Set(entries.map((e) => e.period ?? ""));
    for (const period of periods) {
        const here = entries.filter((e) => (e.period ?? "") === period || e.period === undefined);
        const said = period ? ` in period ${period}` : "";
        const names = new Set(here.map((e) => e.name));
        const owner = new Map<string, string>();
        for (const e of here) {
            for (const [what, value] of [...(e.role ? [["role", e.role]] : []), ...e.aliases.map((a) => ["alias", a])] as [string, string][]) {
                if (value === e.name) continue;
                if (names.has(value)) {
                    throw new RangeError(`The ${what} "${value}" of band "${e.name}" is the name of another band${said}: a name in a style must find one band`);
                }
                const other = owner.get(value);
                if (other !== undefined && other !== e.name) {
                    throw new RangeError(`Bands "${other}" and "${e.name}" both have the ${what} "${value}"${said}: give it to one of them`);
                }
                owner.set(value, e.name);
            }
        }
    }
}

/**
 * Finds the band a name in a style means: `name` or `name@period`, where `name` is a band's name, else an alias,
 * else a role, each exactly; when none answers, the one band whose name, alias or role differs from `name` only in
 * letter case (none when several do). Without `@period`, among the bands of the current period and the bands that
 * have none.
 *
 * @internal
 */
export function findBand(reference: string, entries: BandEntry[], current: string | null): (ResolvedBand & { key: string }) | undefined {
    const at = reference.indexOf("@");
    const name = at < 0 ? reference : reference.slice(0, at);
    const period = at < 0 ? undefined : reference.slice(at + 1);
    const pool = period !== undefined ? entries.filter((e) => e.period !== undefined && (e.period === period || periodId(e.period) === period))
        : entries.filter((e) => e.period === undefined || e.period === current);
    // A band of the current period before a band without one (they cannot share a name, but may share nothing else).
    const pick = (test: (e: BandEntry) => boolean) => pool.find((e) => e.period !== undefined && test(e)) ?? pool.find(test);
    const found: [BandEntry | undefined, ResolvedBand["via"]][] = [
        [pick((e) => e.name === name), "name"], [pick((e) => e.aliases.includes(name)), "alias"], [pick((e) => e.role === name), "role"]];
    for (const [entry, via] of found) {
        if (entry) return {key: entry.key, name: entry.name, ...(entry.period !== undefined ? {period: entry.period} : {}), via};
    }
    // Last resort: the same name in another case (a catalog's `SCL` for a style's `scl`), when only one band answers to it.
    const lower = name.toLowerCase();
    const same = (s: string | undefined) => s !== undefined && s.toLowerCase() === lower;
    const matches = pool.filter((e) => same(e.name) || e.aliases.some(same) || same(e.role));
    if (matches.length !== 1) return undefined;
    const [e] = matches;
    return {key: e.key, name: e.name, ...(e.period !== undefined ? {period: e.period} : {}), via: same(e.name) ? "name" : e.aliases.some(same) ? "alias" : "role"};
}

/** Every name a style may use for the bands of the current period: names first, then aliases and roles. @internal */
export function usableNames(entries: BandEntry[], current: string | null): string[] {
    const pool = entries.filter((e) => e.period === undefined || e.period === current);
    return [...new Set([...pool.map((e) => e.name), ...pool.flatMap((e) => e.aliases), ...pool.flatMap((e) => (e.role ? [e.role] : []))])];
}

function mapNode(node: ExpressionNode, rename: (name: string) => string): ExpressionNode {
    switch (node.kind) {
        case "band": return {kind: "band", name: rename(node.name)};
        case "unary": return {...node, arg: mapNode(node.arg, rename)};
        case "binary": return {...node, left: mapNode(node.left, rename), right: mapNode(node.right, rename)};
        case "call": return {...node, args: node.args.map((a) => mapNode(a, rename))};
        default: return node;
    }
}

/** An expression with its band names replaced; text stays text (written in its canonical form). @internal */
export function mapExpressionBands(expression: string | ExpressionArray, rename: (name: string) => string): string {
    return formatExpression(mapNode(toExpressionNode(expression), rename));
}

/**
 * A style with every band it names replaced (`rename` gets the name and where it is in the style). The style
 * given is not changed.
 *
 * @internal
 */
export function mapStyleBands(style: BandStyle, rename: (name: string, path: string) => string): BandStyle {
    // Checks the render (and gives the same errors as compiling it would).
    renderSources(style.render);
    const channel = (spec: ChannelSpec, path: string): ChannelSpec => {
        if (typeof spec === "string") return IDENTIFIER.test(spec) ? rename(spec, path) : mapExpressionBands(spec, (n) => rename(n, path));
        if (spec.band) return {...spec, band: rename(spec.band, `${path}.band`)};
        return spec.expression !== undefined ? {...spec, expression: mapExpressionBands(spec.expression, (n) => rename(n, `${path}.expression`))} : spec;
    };
    const r = style.render;
    const render = r.type === "rgb" ? {...r, red: channel(r.red, "render.red"), green: channel(r.green, "render.green"), blue: channel(r.blue, "render.blue")}
        : r.type === "pseudocolor" ? {...r, ...(r.band ? {band: rename(r.band, "render.band")} : {}),
            ...(!r.band && r.expression !== undefined ? {expression: mapExpressionBands(r.expression, (n) => rename(n, "render.expression"))} : {})}
            : {...r, sources: r.sources.map((s, i) => channel(s, `render.sources[${i}]`))};
    const mask = style.mask?.map((m: MaskRule, i): MaskRule => ({
        ...m, ...(m.band ? {band: rename(m.band, `mask[${i}].band`)} : {}),
        ...(m.expression !== undefined ? {expression: mapExpressionBands(m.expression, (n) => rename(n, `mask[${i}].expression`))} : {}),
    }));
    return {...style, render, ...(mask ? {mask} : {})};
}

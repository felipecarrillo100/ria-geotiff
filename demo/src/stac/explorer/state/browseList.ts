/**
 * Browse's list, as the panel and the map both show it: the collections read, after the text search, the order
 * and the format filter. One computation, so the list and the extents on the map always agree.
 */
import {useMemo} from "react";
import {mediaTypeMatch, type CollectionSummary, type MediaTypeMatch} from "stac-finder";
import {explorer, matchesText, useExplorer, type CollectionSort} from "./explorer.js";
import {formatOf, groupFormats, mediaTypesOf, type FormatOption} from "../formats.js";

/** The list in the order asked: names by title (else id), dates by the declared period (ongoing counts as today). */
function sorted(list: CollectionSummary[], sort: CollectionSort): CollectionSummary[] {
    if (sort === "server") return list;
    const name = (c: CollectionSummary) => (c.title ?? c.id).toLowerCase();
    const end = (c: CollectionSummary) => (c.interval[1] ? Date.parse(c.interval[1]) : Date.now());
    const start = (c: CollectionSummary) => (c.interval[0] ? Date.parse(c.interval[0]) : -Infinity);
    const by: Record<Exclude<CollectionSort, "server">, (a: CollectionSummary, b: CollectionSummary) => number> = {
        "name-asc": (a, b) => name(a).localeCompare(name(b)),
        "name-desc": (a, b) => name(b).localeCompare(name(a)),
        newest: (a, b) => end(b) - end(a) || name(a).localeCompare(name(b)),
        oldest: (a, b) => start(a) - start(b) || name(a).localeCompare(name(b)),
    };
    return [...list].sort(by[sort]);
}

export interface BrowseList {
    /** What is shown, in order: the matches, then (when asked) the unsure ones. */
    shown: CollectionSummary[];
    /** Collections that might have a chosen format: not seen in the item read, or not read yet. */
    unsure: CollectionSummary[];
    /** Whether the unsure ones are shown (after the matches, dimmed). */
    showUnsure: boolean;
    /** Each listed collection's verdict for the chosen formats; null without a format filter. */
    verdicts: Map<string, MediaTypeMatch | null>;
    /**
     * With a format filter, the listed collections by what is known: with one of the formats, read without them (the
     * item read has none), not read yet, or declared without them (item_assets).
     */
    tally: { match: number; readWithout: number; notRead: number; declaredWithout: number };
    /** The formats to choose from, with how many collections have each (of those whose formats are known). */
    options: FormatOption[];
    /** How the formats of the collections read are known: declared (item_assets), from one item, or not yet. */
    known: { declared: number; sampled: number; unknown: number; total: number };
}

export function useBrowseList(): BrowseList {
    const s = useExplorer();
    const f = s.collectionFilters;
    const listed = useMemo(() => sorted(s.collections.filter((c) => matchesText(c, f.text)), f.sort), [s.collections, f.text, f.sort]);
    // What each collection is known to have (item_assets, else the item read).
    const known = useMemo(() => new Map(s.collections.map((c) => [c.id, explorer.knownMediaTypes(c)])), [s.collections, s.sampled]);
    const options = useMemo(() => {
        const perFormat = new Map<string, number>();
        const entries: { mediaType: string; count: number }[] = [];
        for (const k of known.values()) {
            if (!k) continue;
            const types = "mediaTypeSource" in k ? k.mediaTypes : k.mediaTypes.map((t) => t.mediaType);
            for (const t of types) entries.push({mediaType: t, count: 0});
            for (const fmt of new Set(types.map(formatOf))) perFormat.set(fmt, (perFormat.get(fmt) ?? 0) + 1);
        }
        // Counted per collection (a collection with two GeoTIFF spellings counts once).
        return groupFormats(entries).map((o) => ({...o, count: perFormat.get(o.format) ?? 0}));
    }, [known]);
    const wanted = useMemo(() => (f.formats.length ? mediaTypesOf(f.formats, explorer.seenMediaTypes()) : []), [f.formats, known]);
    const verdicts = useMemo(() => new Map(listed.map((c) => [c.id, wanted.length ? mediaTypeMatch(known.get(c.id), wanted) : null])), [listed, known, wanted]);
    const counts = useMemo(() => {
        let declared = 0, sampled = 0;
        for (const c of s.collections) {
            if (c.mediaTypeSource === "item_assets") declared++;
            else if (typeof s.sampled[c.id] === "object") sampled++;
        }
        return {declared, sampled, unknown: s.collections.length - declared - sampled, total: s.collections.length};
    }, [s.collections, s.sampled]);
    return useMemo(() => {
        const tally = {match: 0, readWithout: 0, notRead: 0, declaredWithout: 0};
        for (const v of verdicts.values()) {
            if (v === "match") tally.match++;
            else if (v === "no-match") tally.declaredWithout++;
            else if (v === "not-in-sample") tally.readWithout++;
            else if (v === "unknown") tally.notRead++;
        }
        if (!wanted.length) return {shown: listed, unsure: [], showUnsure: f.showUnsure, verdicts, tally, options, known: counts};
        // Known no-matches are hidden; the unsure ones only when asked, after the matches.
        const matched = listed.filter((c) => verdicts.get(c.id) === "match");
        const unsure = listed.filter((c) => { const v = verdicts.get(c.id); return v === "not-in-sample" || v === "unknown"; });
        return {shown: f.showUnsure ? [...matched, ...unsure] : matched, unsure, showUnsure: f.showUnsure, verdicts, tally, options, known: counts};
    }, [listed, verdicts, wanted, f.showUnsure, options, counts]);
}

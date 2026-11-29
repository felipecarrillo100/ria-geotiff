import {Alert, Button, Stack, Typography} from "@mui/material";
import type {StacFinderProblem} from "stac-finder";
import {explorer, useExplorer} from "../state/explorer.js";

/**
 * The library's problem codes in the explorer's words. stac-finder gives a stable `code` and `params` for each
 * problem; the text is the application's (and could be in any language). An unknown code falls back to the
 * library's English message.
 */
function words(p: StacFinderProblem): string {
    const v = p.params ?? {};
    switch (p.code) {
        case "select.mosaic-picked": return "No single item covers the whole area: these items together do (a mosaic).";
        case "select.other-references-dropped": return `${v.items} item(s) in another coordinate reference (${(v.references as string[]).join(", ")}) were left out: one layer has one reference.`;
        case "select.interrupted": return `The search stopped at page ${v.page}: picked among the ${v.scanned} items read before it.`;
        case "select.excluded-by-coverage": return `${v.excluded} of ${v.found} items found do not cover the whole area (the best covers ${Math.round(Number(v.bestCoverage) * 100)} %).`;
        case "select.excluded-by-months": return `${v.excluded} of ${v.found} items found are in other months.`;
        case "select.excluded-by-filter": return `${v.excluded} of the ${v.read} items read fail ${String(v.requirement).replace("where.", "the filter on ")}.`;
        case "select.nothing-found": return "The search found no item here.";
        case "select.media-types-absent": return "No item here has an asset in the chosen formats.";
        case "selection.area-outside-extent": return "The area is outside the collection's extent.";
        case "selection.datetime-outside-interval": return "The period is outside the collection's period.";
        case "selection.property-not-described": return `The collection does not describe "${v.property}": a filter on it may remove everything.`;
        default: return p.message;
    }
}

/** What to change, per problem code: one click each. */
function Fixes({problems}: { problems: StacFinderProblem[] }) {
    const s = useExplorer();
    const codes = new Set(problems.map((p) => p.code));
    const needs = new Set(problems.map((p) => String(p.params?.requirement ?? p.path)));
    const again = (change: () => void) => { change(); void explorer.runPick(); };
    return (
        <Stack direction="row" spacing={1} sx={{mt: 0.5, flexWrap: "wrap", rowGap: 0.5}}>
            {codes.has("select.excluded-by-coverage") && <Button size="small" color="inherit" variant="outlined" onClick={() => again(() => explorer.setPick({coverage: "best"}))}>Allow a mosaic</Button>}
            {(codes.has("select.nothing-found") || codes.has("selection.area-outside-extent")) && s.form.area !== "world"
                && <Button size="small" color="inherit" variant="outlined" onClick={() => again(() => explorer.setForm({area: "world"}))}>Search the world</Button>}
            {(needs.has("datetime") || codes.has("select.nothing-found") || codes.has("selection.datetime-outside-interval")) && (s.form.from || s.form.to)
                && <Button size="small" color="inherit" variant="outlined" onClick={() => again(() => explorer.setForm({from: "", to: ""}))}>Any period</Button>}
            {(needs.has("where.eo:cloud_cover") || needs.has("maxCloud") || codes.has("select.nothing-found")) && s.form.maxCloud !== null
                && <Button size="small" color="inherit" variant="outlined" onClick={() => again(() => explorer.setForm({maxCloud: null}))}>Any cloud cover</Button>}
        </Stack>
    );
}

/** The outcome of the last pick: what was picked and what was left out, or why nothing was picked, with fixes. */
export function PickOutcomeNote() {
    const s = useExplorer();
    const p = s.picked;
    if (!p) return null;
    if (p.error) {
        return (
            <Alert severity="warning" sx={{mt: 1}}>
                <strong>Nothing could be picked{p.found ? ` among the ${p.found} items found` : ""}.</strong>
                {p.problems.map((x, i) => <Typography key={i} variant="body2" component="div">{words(x)}</Typography>)}
                <Fixes problems={p.problems}/>
            </Alert>
        );
    }
    return (
        <Alert severity="success" sx={{mt: 1}}>
            <strong>Picked {p.picked} of {p.found} found</strong>{p.periods ? `: one per period, ${p.periods.length} period${p.periods.length === 1 ? "" : "s"} (${p.periods[0]} – ${p.periods[p.periods.length - 1]})` : ""}.
            {p.light && <Typography variant="caption" component="div">Light search: the server sent only what picking needs, then the picked items in full.</Typography>}
            {p.problems.map((x, i) => <Typography key={i} variant="body2" component="div">{words(x)}</Typography>)}
        </Alert>
    );
}

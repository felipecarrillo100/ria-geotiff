// Ready examples, for a presentation or a first look: each one does, in order, what a user does by hand in the
// tabs (connect, choose a collection, set the criteria, pick items), and stops at the "Open as COG" dialog with the
// items selected. Nothing here is special: every step stays on screen and can be changed afterwards.
import type {Bbox} from "stac-finder";
import {explorer, type PickForm, type SearchForm} from "./explorer/state/explorer.js";
import {handoff, type HandoffOptions} from "./handoff.js";

export interface Example {
    title: string;
    about: string;
    url: string;
    view: Bbox;
    collection: string;
    form: Partial<SearchForm>;
    pick: PickForm;
    open?: HandoffOptions;
}

const EARTH_SEARCH = "https://earth-search.aws.element84.com/v1", PLANETARY = "https://planetarycomputer.microsoft.com/api/stac/v1", SWISSTOPO = "https://data.geo.admin.ch/api/stac/v1";
const BELO_HORIZONTE: Bbox = [-43.99, -19.99, -43.89, -19.91];
const period = (from: string, to: string) => ({from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z`});

export const EXAMPLES: Example[] = [
    {title: "Sentinel-2, the clearest scene", about: "Earth Search · the least cloudy scene of mid-2024 over Belo Horizonte. Opened in true colour; try NDVI in the Layer tab: the near infrared opens by itself.",
        url: EARTH_SEARCH, view: BELO_HORIZONTE, collection: "sentinel-2-c1-l2a", form: {...period("2024-06-01", "2024-09-30"), maxCloud: 5}, pick: {coverage: "auto", rank: "least-cloud", per: ""}},
    {title: "Sentinel-2, one scene per month", about: "Earth Search · the best scene of each month, combined as a time series: a slider, and a swipe of two months.",
        url: EARTH_SEARCH, view: BELO_HORIZONTE, collection: "sentinel-2-c1-l2a", form: {...period("2024-06-01", "2024-09-30"), maxCloud: 10}, pick: {coverage: "best", rank: "least-cloud", per: "month"}, open: {combine: "month"}},
    {title: "Sentinel-2 on the Planetary Computer", about: "The same place from another catalog: the assets are called B04, B08…, and their URLs are signed. A style by roles does not notice.",
        url: PLANETARY, view: BELO_HORIZONTE, collection: "sentinel-2-l2a", form: {...period("2024-06-01", "2024-09-30"), maxCloud: 5}, pick: {coverage: "auto", rank: "least-cloud", per: ""}},
    {title: "Landsat, Arizona", about: "Planetary Computer · Landsat Collection 2: its nir08 stands in for nir, so the same NDVI works.",
        url: PLANETARY, view: [-111.75, 34.75, -111.45, 34.95], collection: "landsat-c2-l2", form: {...period("2025-04-01", "2025-09-30"), maxCloud: 5}, pick: {coverage: "auto", rank: "least-cloud", per: ""}},
    {title: "NAIP aerial imagery", about: "Planetary Computer · one 4-band file per item, 60 cm: the items that cover the view, combined as a mosaic.",
        url: PLANETARY, view: [-122.06, 36.955, -121.99, 36.995], collection: "naip", form: period("2022-01-01", "2022-12-31"), pick: {coverage: "best", rank: "newest", per: ""}},
    {title: "swissALTI3D as terrain", about: "swisstopo · 1 km tiles of a 2 m elevation model: a mosaic opened as LuciadRIA terrain, in a reference LuciadRIA does not ship.",
        url: SWISSTOPO, view: [7.72, 46.0, 7.78, 46.04], collection: "ch.swisstopo.swissalti3d", form: {}, pick: {coverage: "best", rank: "newest", per: ""}, open: {terrain: true, assetsMatching: "_2_2056_5728\\.tif$"}},
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs an example through the explorer's own actions. `say` tells which step is running. */
export async function runExample(example: Example, say: (step: string | null) => void): Promise<void> {
    try {
        say("Moving the map…");
        explorer.zoomTo(example.view);
        await wait(2200);                                   // the search area is what the map shows
        if (explorer.get().url !== example.url || !explorer.get().client) {
            say("Connecting…");
            await explorer.connect(example.url);
        }
        if (!explorer.get().client) return;                 // the error is shown in Browse
        say("Reading the collection…");
        await explorer.chooseCollection(example.collection);
        if (!explorer.get().collection) return;
        explorer.setForm({area: "view", from: "", to: "", maxCloud: null, formats: [], cql2: "", except: [], ...example.form});
        explorer.setPick(example.pick);
        say("Searching and picking…");
        await explorer.runPick();
        const s = explorer.get();
        if (!s.picked || s.picked.error || !s.items.length) { explorer.setStep("search"); return; }   // Search says why, with fixes
        await wait(600);                                    // the footprints are drawn
        explorer.chooseOnly(s.items);
        handoff.ask(s.items, {...example.open, about: example.about});
    } finally {
        say(null);
    }
}

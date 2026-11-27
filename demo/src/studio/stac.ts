/**
 * The studio's STAC tab: a STAC endpoint URL (an API, a static catalog, a collection, or an item collection) opens a
 * stepper: collection, requirements, items with footprints on the map, show on map. It keeps its connection and
 * results while the map is used, so several layers can be added from one search. A COG, a manifest or a single STAC
 * item given here is handed to the Add a layer tab. Everything goes through the library's public API.
 */
import type SlInput from "@shoelace-style/shoelace/dist/components/input/input.js";
import type SlRange from "@shoelace-style/shoelace/dist/components/range/range.js";
import type SlSelect from "@shoelace-style/shoelace/dist/components/select/select.js";
import type SlTextarea from "@shoelace-style/shoelace/dist/components/textarea/textarea.js";
import type SlCheckbox from "@shoelace-style/shoelace/dist/components/checkbox/checkbox.js";
import type SlButton from "@shoelace-style/shoelace/dist/components/button/button.js";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {fromText} from "ogc-cql2/parse";
import {identifySource, type IdentifiedSource} from "ria-geotiff";
import {
    assetBands, assetFormat, coverageOf, cql2Predicate, splitFilter, type Cql2Json, type SearchPlan, dedupeItems, elevationHint, formatsFilter, isDataAsset, itemKey, SELECT_MAX_ITEMS, SELECT_MAX_ITEMS_LIMIT, SELECT_SCAN_LIMIT, selectionToRequest, StacClient, toBandInputs, toCql2Text, type Bbox, type ServerCollectionSearch, type CollectionDetails, type CollectionSummary, type Pick,
    type Period, type StacCandidate, type StacItemJson, type StacLink, type StacProgress, type StacSelection,
} from "ria-geotiff/stac";
import {Footprints} from "./footprints.js";
import {code, logRequest, trace, traceSync} from "./trace.js";
import {$, type AddLayerHooks, cloudOf, create, dateOf, describeError, identityLine, opened, openScene as addScene, relay} from "./shared.js";
import type {Scene} from "./scenes.js";

/** Assets of one format: `usable` when a model opens them (a GeoTIFF data asset), else shown greyed out. */
interface FormatGroup { format: string; usable: boolean; keys: string[] }

/** The assets of an item (or a collection's item_assets) grouped by format, the usable ones first. */
function formatGroups(assets: Record<string, { type?: string; href?: string; roles?: string[] }> | undefined): FormatGroup[] {
    const groups = new Map<string, FormatGroup>();
    for (const [key, asset] of Object.entries(assets ?? {})) {
        const {format, openable} = assetFormat(asset);
        const usable = openable && isDataAsset(key, asset);
        const group = groups.get(`${format}|${usable}`) ?? {format, usable, keys: []};
        group.keys.push(key);
        groups.set(`${format}|${usable}`, group);
    }
    return [...groups.values()].sort((a, b) => Number(b.usable) - Number(a.usable));
}
const groupText = (g: FormatGroup) => `${g.format}${g.keys.length > 1 ? ` ×${g.keys.length}` : ""}`;

/** One line for a collection: its usable formats, else what it holds instead. */
function formatsLine(groups: FormatGroup[]): string {
    const usable = groups.filter((g) => g.usable);
    if (usable.length) return usable.map(groupText).join(", ");
    return groups.length ? `no GeoTIFF: ${groups.map(groupText).join(", ")}` : "no assets";
}

/** Chips of the asset formats of an item; the title of each lists its asset keys. */
function formatChips(groups: FormatGroup[]): HTMLElement {
    const box = Object.assign(document.createElement("span"), {className: "formats"});
    for (const g of groups) {
        const chip = Object.assign(document.createElement("span"), {className: `format${g.usable ? " usable" : ""}`, textContent: groupText(g)});
        chip.title = `${g.usable ? "Opens" : g.format === "COG" || g.format === "GeoTIFF" ? "Not a data asset (thumbnail, overview)" : "Cannot be opened"}: ${g.keys.join(", ")}`;
        box.append(chip);
    }
    return box;
}

/**
 * Which asset of each item gives the heights of a terrain: by resolution (`gsd`) when every GeoTIFF data asset
 * declares one (swissALTI3D: 0.5 m and 2 m, under keys that name the tile), else by asset key (`dem`).
 */
interface HeightChoice { value: string; label: string; keyOf: (item: StacItemJson) => string | undefined }
function heightChoices(items: StacItemJson[]): HeightChoice[] {
    const assets = items.flatMap((item) => Object.entries(item.assets).filter(([key, a]) => isDataAsset(key, a) && assetFormat(a).openable)
        .map(([key, a]) => ({item, key, bands: assetBands(a).length, gsd: (a as { gsd?: number }).gsd ?? (item.properties.gsd as number | undefined)})));
    /** " (its first band, of N)" for a multi-band asset: the terrain takes the first band. */
    const firstOf = (n: number) => (n > 1 ? ` (its first band, of ${n})` : "");
    if (assets.length && assets.every((a) => typeof a.gsd === "number")) {
        const sizes = [...new Set(assets.map((a) => a.gsd!))].sort((a, b) => b - a);   // coarsest first: the default, quickest
        return sizes.flatMap((gsd, i) => {
            const quickest = i === 0 && sizes.length > 1 ? " (quickest)" : "";
            const atSize = assets.filter((a) => a.gsd === gsd);
            // One asset per item at this size: one choice, whatever the keys (swisstopo names them per tile).
            // Several (GEM-15's dsm and dtm, both 15 m): one choice per key, single-band ones first.
            if (!atSize.some((a) => atSize.some((b) => b !== a && b.item === a.item))) {
                return [{value: `gsd:${gsd}`, label: `${gsd} m resolution${quickest}${firstOf(Math.max(...atSize.map((a) => a.bands)))}`,
                    keyOf: (item: StacItemJson) => atSize.find((a) => a.item === item)?.key}];
            }
            const keys = [...new Set(atSize.map((a) => a.key))];
            const bandsOf = (key: string) => Math.max(...atSize.filter((a) => a.key === key).map((a) => a.bands));
            keys.sort((a, b) => Number(bandsOf(a) > 1) - Number(bandsOf(b) > 1));
            return keys.map((key) => ({value: `gsd:${gsd}:${key}`, label: `${gsd} m resolution · ${key}${quickest}${firstOf(bandsOf(key))}`,
                keyOf: (item: StacItemJson) => (item.assets[key] ? key : undefined)}));
        });
    }
    const keys = [...new Set(assets.map((a) => a.key))];
    const bandsOf = (key: string) => Math.max(...assets.filter((a) => a.key === key).map((a) => a.bands));
    keys.sort((a, b) => Number(bandsOf(a) > 1) - Number(bandsOf(b) > 1));
    return keys.map((key) => ({value: `key:${key}`, label: `Asset ${key}${firstOf(bandsOf(key))}`, keyOf: (item) => (item.assets[key] ? key : undefined)}));
}

/** The newest item of each footprint (tiled products list a tile once per survey). */
function newestPerFootprint(items: StacItemJson[]): StacItemJson[] {
    const kept = new Map<string, StacItemJson>();
    for (const item of items) {
        const key = (item.bbox ?? []).map((v) => v.toFixed(6)).join(",") || item.id;
        const other = kept.get(key);
        if (!other || dateOf(item) > dateOf(other)) kept.set(key, item);
    }
    return [...kept.values()];
}

/**
 * The extent of a GEM-15 link from its name, so an area search reads only the blocks and cells it covers (the
 * catalog declares no extent below its collection): sub-catalog "p30_m120" is the 10-degree block 30..40 N,
 * 120..110 W ("p" plus, "m" minus); item "wm112s36" the 1-degree cell 112..111 W, 36..37 N, and "w9sm1" 9..10 E,
 * 1..0 S (cells write only "m", for minus). Links of other
 * catalogs: undefined (followed).
 */
function gem15LinkBbox(link: StacLink): Bbox | undefined {
    if (!/\/gem-15\//.test(link.href)) return undefined;
    const name = link.title ?? link.href.replace(/\/(catalog|[^/]+)\.json$/, "").split("/").pop() ?? "";
    const sign = (s: string, n: string) => (s === "m" ? -1 : 1) * Number(n);
    let m = /^([pm])(\d+)_([pm])(\d+)$/.exec(name);
    if (m) { const lat = sign(m[1], m[2]), lon = sign(m[3], m[4]); return [lon, lat, lon + 10, lat + 10]; }
    m = /^w([pm]?)(\d+)s([pm]?)(\d+)$/.exec(name);
    if (m) { const lon = sign(m[1], m[2]), lat = sign(m[3], m[4]); return [lon, lat, lon + 1, lat + 1]; }
    return undefined;
}

/** Endpoints of the Try menu: demo conveniences, clearly labelled as examples. */
const ENDPOINTS: { group: string; label: string; url: string }[] = [
    {group: "STAC APIs", label: "Earth Search (Element 84, AWS)", url: "https://earth-search.aws.element84.com/v1"},
    {group: "STAC APIs", label: "Microsoft Planetary Computer", url: "https://planetarycomputer.microsoft.com/api/stac/v1"},
    {group: "STAC APIs", label: "INPE Brazil Data Cube (files through the dev relay)", url: "https://data.inpe.br/bdc/stac/v1"},
    {group: "STAC APIs", label: "swisstopo", url: "https://data.geo.admin.ch/api/stac/v1"},
    // The trailing slash matters: without it the server answers with a redirect that has no CORS header.
    {group: "STAC APIs", label: "Natural Resources Canada (CCMEO datacube)", url: "https://datacube.services.geo.ca/stac/api/"},
    {group: "STAC APIs", label: "Copernicus Data Space Ecosystem (CQL2)", url: "https://stac.dataspace.copernicus.eu/v1"},
    {group: "STAC APIs", label: "eoAPI demo, pgstac (CQL2)", url: "https://stac.eoapi.dev"},
    {group: "STAC APIs", label: "Collection of an API: Earth Search Sentinel-2 L2A", url: "https://earth-search.aws.element84.com/v1/collections/sentinel-2-c1-l2a"},
    // GEM-15 (Google, CC BY 4.0): a 15 m global DSM and DTM as a static catalog of 13,485 one-degree items in 297
    // sub-catalogs. With "Only items in the map view", gem15LinkBbox keeps the crawl to the blocks and cells of the
    // view; a whole-world search crawls item by item (slow, the first ones in catalog order).
    {group: "Static catalogs", label: "GEM-15 global 15 m elevation (Google; 13,485 items: search in the map view)", url: "https://storage.googleapis.com/climate-and-sustainability/gem-15/stac/catalog.json"},
    {group: "Local examples (test fixtures)", label: "Static catalog", url: "/fixtures/static-catalog/catalog.json"},
    {group: "Local examples (test fixtures)", label: "Static collection", url: "/fixtures/static-catalog/s2-sample/collection.json"},
    {group: "Local examples (test fixtures)", label: "STAC item collection", url: "/fixtures/static-catalog/items.json"},
];

/** The STAC tab, opened from elsewhere (Add a layer hands it a STAC endpoint it identified). */
export interface StacTab {
    /** Shows an identified STAC API, catalog, collection or item collection in the tab. */
    show(found: IdentifiedSource, label: string): Promise<void>;
}

/**
 * Wires the STAC tab. `elsewhere` gets what this tab does not handle (a COG, a manifest, one STAC item): the Add a
 * layer tab opens it.
 */
export function initStac(hooks: AddLayerHooks, elsewhere: (source: string) => void): StacTab {
    const status = $("stac-status");
    const errorBox = $("stac-error");
    const setStatus = (text: string, ok: boolean | null) => {
        status.textContent = text;
        status.className = `identity${ok === true ? " ok" : ok === false ? " bad" : ""}`;
    };
    const showError = (e: unknown | null) => {
        errorBox.hidden = e === null;
        errorBox.textContent = e === null ? "" : describeError(e);
    };
    const openScene = (scene: Scene) => addScene(hooks, scene);
    let footprints: Footprints | null = null;
    const clearFootprints = () => { footprints?.remove(); footprints = null; };
    let opening = 0;

    // ------------------------------------------------------------------------------------------- endpoint
    const tryMenu = $<SlSelect>("stac-try");
    let group = "";
    ENDPOINTS.forEach((ex, i) => {
        if (ex.group !== group) {
            group = ex.group;
            tryMenu.append(Object.assign(document.createElement("small"), {textContent: `Examples · ${group}`}));
        }
        tryMenu.append(Object.assign(document.createElement("sl-option"), {value: String(i), textContent: ex.label}));
    });
    tryMenu.addEventListener("sl-change", () => {
        const ex = ENDPOINTS[Number(tryMenu.value)];
        if (!ex) return;
        tryMenu.value = "";
        void connect(ex.url);
    });
    $("stac-connect").addEventListener("click", () => {
        const url = ($<SlInput>("stac-url").value as string).trim();
        if (url) void connect(url);
    });
    $<SlInput>("stac-url").addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Enter") $("stac-connect").click();
    });

    /** Identifies a URL typed here: a STAC endpoint stays, anything else goes to Add a layer. */
    async function connect(url: string) {
        $<SlInput>("stac-url").value = url;
        const token = ++opening;
        showError(null);
        resetStepper();
        setStatus(`Identifying ${url}…`, null);
        let found: IdentifiedSource;
        try {
            found = await trace("1 Capabilities", `const found = await identifySource(${code(url)})`,
                () => identifySource(url, {onRequest: logRequest}), (r) => r);
        } catch (e) {
            setStatus(`✗ ${(e as Error).message}`, false);
            return;
        }
        if (token !== opening) return;
        const line = identityLine(found);
        if (!isEndpoint(found)) {
            if (found.kind === "unknown") { setStatus(line.text, false); return; }
            setStatus(`${line.text}: not a STAC endpoint, opened in Add a layer.`, line.ok);
            elsewhere(url);
            return;
        }
        await showFound(found, line.text, token);
    }

    const isEndpoint = (found: IdentifiedSource) =>
        found.kind === "stac-api" || found.kind === "stac-catalog" || found.kind === "stac-collection" || found.kind === "stac-item-collection";

    async function showFound(found: IdentifiedSource, label: string, token: number) {
        setStatus(label, true);
        try {
            if (found.kind === "stac-item-collection") {
                showItems(undefined, found.items, "From the item collection");
                return;
            }
            if (found.kind !== "stac-api" && found.kind !== "stac-catalog" && found.kind !== "stac-collection") return;
            if (!found.url) throw new Error("A catalog or collection file needs its URL: its relative links cannot be followed from a dropped file.");
            setStatus(`${label} · connecting…`, true);
            // An API, a static catalog or a collection URL: connect gives the client (of the collection's API, with
            // collectionId set, for a collection).
            const target = found.url;
            const client = await trace("1 Capabilities", `const client = await StacClient.connect(${code(target)}${/\/gem-15\//.test(target) ? ", {crawl: {linkBbox: gem15LinkBbox}}" : ""})`,
                () => StacClient.connect(target, {onRequest: logRequest, crawl: {linkBbox: gem15LinkBbox}}), (c) => ({url: c.url, title: c.landing.title, collectionId: c.collectionId, capabilities: c.capabilities}));
            if (token !== opening) return;
            const caps = client.capabilities;
            setStatus(`${label} · ${caps.staticCatalog ? "static: crawled, filtered in the browser"
                : `item search ${caps.itemSearch ? "✓" : "✗"} · CQL2 ${caps.filter ? "✓" : "✗"} · Query ${caps.query ? "✓" : "✗"} · sort ${caps.sort ? "✓" : "✗"}`}`, true);
            await showCatalog(client, client.collectionId);
        } catch (e) {
            if (token === opening) showError(e);
        }
    }

    // ------------------------------------------------------------------------------------------- stepper
    // ------------------------------------------------------------------------------------------- STAC stepper
    let catalog: { client: StacClient; collections: CollectionSummary[] } | null = null;
    let details: CollectionDetails | null = null;
    let found: { items: StacItemJson[]; per?: Period; area?: Bbox } | null = null;
    const chosen = new Set<string>();   // item keys (collection/id)
    const unusable = new Set<string>(); // item keys of found items with no GeoTIFF asset: listed, not choosable
    let heights: HeightChoice[] = [];   // the assets a terrain can take its heights from, for the found items
    $("stac-per").addEventListener("sl-change", () => {
        $("stac-height-wrap").hidden = $<SlSelect>("stac-per").value !== "terrain";
        terrainNote();
    });
    /** For a terrain: how much of the view the chosen tiles cover, with advice when it is only part of it. */
    function terrainNote() {
        const note = $("stac-terrain-note");
        note.textContent = "";
        if ($<SlSelect>("stac-per").value !== "terrain" || !found?.area) return;
        const tiles = newestPerFootprint(found.items.filter((item) => chosen.has(itemKey(item))));
        if (!tiles.length) return;
        const covered = Math.min(1, tiles.reduce((sum, item) => sum + coverageOf(item, found!.area!), 0));
        if (covered >= 0.95) return;
        note.textContent = `⚠ ${tiles.length} tile(s) cover about ${Math.max(1, Math.round(100 * covered))}% of the view: the terrain will only be there.`
            + " Zoom in to the area you need (and pick \"All items found\"), or choose a coarser collection with one large file"
            + " (on swisstopo: swissALTIRegio, 10 m, for the whole country).";
    }
    let search: AbortController | null = null;
    // Formats per collection: from item_assets when declared, else from one item (many catalogs do not declare them).
    let collectionFormats = new Map<string, Promise<FormatGroup[] | null>>();
    let labelling: AbortController | null = null;
    function formatsOf(id: string): Promise<FormatGroup[] | null> {
        let formats = collectionFormats.get(id);
        if (!formats) {
            const client = catalog?.client;
            formats = !client ? Promise.resolve(null) : (async () => {
                // The collection JSON is listed (and cached) by the client already: no request for item_assets.
                const declared = (await client.listCollections()).find((c) => c.id === id)?.item_assets;
                if (declared && Object.keys(declared).length) return formatGroups(declared);
                // One item through the items endpoint (a search is much slower on some servers, as swisstopo's).
                const item = await client.sampleItem(id);
                return formatGroups(item?.assets);
            })().catch(() => null);
            collectionFormats.set(id, formats);
        }
        return formats;
    }

    function resetStepper() {
        search?.abort();
        labelling?.abort();
        clearFootprints();
        catalog = null; details = null; found = null; chosen.clear();
        collectionFormats = new Map();
        knownFormats.clear();
        $("stac-formats-note").textContent = "";
        $("stepper").hidden = true;
        for (const id of ["step-requirements", "step-items", "step-show"]) $(id).hidden = true;
        $("step-collection").hidden = false;
        $("stac-problems").textContent = "";
        $("stac-collection-info").textContent = ""; $("stac-collections-found").textContent = "";
        $<SlSelect>("stac-collection").replaceChildren();
    }

    async function showCatalog(client: StacClient, preselect?: string) {
        $("stepper").hidden = false;
        $("stac-collections-found").textContent = client.capabilities.staticCatalog ? "Crawling the catalog for collections…" : "Listing collections…";
        // 1. Capabilities: the collections (a static catalog is crawled through its child links).
        try {
            catalog = {client, collections: await trace("1 Capabilities", "const collections = await client.collections()", () => client.collections(),
                (r) => ({count: r.length, ids: r.slice(0, 20).map((c) => c.id), crawlProblems: client.crawlProblems}))};
        } catch (e) {
            // A server whose collection list fails (Digital Earth Africa answers some requests with an HTML error page):
            // say so; a collection URL of the same API still opens.
            $("stac-collections-found").textContent = `✗ The collections could not be listed: ${describeError(e)}\n`
                + "Paste the URL of one collection (…/collections/{id}) to open it directly.";
            return;
        }
        await fillCollections(preselect);
    }

    /** Documents a static crawl could not read, for display. */
    const crawlNote = () => {
        const problems = catalog?.client.crawlProblems ?? [];
        return problems.length ? `\n⚠ ${problems.length} document(s) of the catalog could not be read: ${problems.slice(0, 3).map((p) => p.url).join(", ")}${problems.length > 3 ? ", …" : ""}` : "";
    };

    const collectionSelect = $<SlSelect>("stac-collection");
    /** Bumped by every fill: an older fill that finishes later (a slow server) does not overwrite a newer one. */
    let filling = 0;
    async function fillCollections(preselect?: string) {
        if (!catalog) return;
        const view = $<SlCheckbox>("stac-in-view").checked ? hooks.viewBbox() : null;
        const regional = $<SlCheckbox>("stac-regional").checked;
        const from = ($<SlInput>("stac-coll-from").value as string) || null, to = ($<SlInput>("stac-coll-to").value as string) || null;
        // Two steps: the server keeps what overlaps the view and the period (when it can filter collections), then
        // the client applies every test again. Each answer is cached: going back to a filter costs no request.
        // include keeps the preselection.
        const client = catalog.client;
        const filter = {...(view ? {area: view} : {}), ...(from || to ? {datetime: [from, to] as [string | null, string | null]} : {}),
            ...(regional ? {regional} : {}), ...(preselect ? {include: [preselect]} : {})};
        let server: ServerCollectionSearch | undefined;
        const mine = ++filling;
        $("stac-collections-found").textContent = "Filtering the collections…";
        const list = await trace("1 Capabilities", `const shown = await client.collections(${code(filter)})`,
            () => client.collections({...filter, onServer: (step) => { server = step; }}), (r) => ({count: r.length, server}));
        if (mine !== filling) return;
        const options = list.map((c) => {
            const option = Object.assign(document.createElement("sl-option"), {value: c.id, textContent: c.title ? `${c.title} (${c.id})` : c.id});
            // What the search box looks in, as the library's q: id, title, description and keywords.
            option.dataset.search = [c.id, c.title, c.description, ...(c.keywords ?? [])].filter(Boolean).join("\n").toLowerCase();
            return option;
        });
        collectionSelect.replaceChildren(...options);
        void labelFormats(options as HTMLElement[]);
        const tests = [view ? "in the map view" : "", from || to ? `with data ${from ?? ".."} – ${to ?? ".."}` : "", regional ? "regional" : ""].filter(Boolean);
        const step = !server ? "" : server.error ? `\n⚠ The server could not filter them (${server.error}): all were filtered here.`
            : `\nThe server kept ${server.count} (${server.sent.join(" and ")}), then the filters ran here.`;
        $("stac-collections-found").textContent = `${catalog.collections.length} collections, ${tests.length ? `${list.length} ${tests.join(", ")}` : `${list.length} in all`}.${step}${crawlNote()}`;
        const pick = preselect ?? (list.length === 1 ? list[0].id : undefined);
        if (pick && list.some((c) => c.id === pick)) {
            collectionSelect.value = pick;
            void chooseCollection(pick);
        }
    }
    /** Collection id to the formats of its items, once known (null: could not be read). */
    const knownFormats = new Map<string, FormatGroup[] | null>();
    /** The formats to list collections by; COG and GeoTIFF (what a model opens) at first. Empty: every collection. */
    let formatFilter = new Set(["COG", "GeoTIFF"]);
    const formatSelect = $<SlSelect>("stac-formats");
    const formatValue = (format: string) => format.replace(/[^A-Za-z0-9]+/g, "_");
    /** Text of the search box, lower case: collections whose id, title, description or a keyword contain it are listed. */
    let textFilter = "";
    /** How many listed collections have their formats checked (for the note while checking). */
    let formatsDone = 0;
    const matches = (groups: FormatGroup[] | null | undefined) => formatFilter.size === 0
        || (groups ?? []).some((g) => formatFilter.has(g.format) && (g.usable || !(g.format === "COG" || g.format === "GeoTIFF")));

    /** Shows the collections whose formats match the filter (unknown ones wait), and the formats seen so far. */
    function applyFormatFilter(options: HTMLElement[], done: number) {
        formatsDone = done;
        let shown = 0;
        const counts = new Map<string, number>();
        for (const option of options) {
            const id = (option as unknown as { value: string }).value;
            const known = knownFormats.has(id);
            const groups = knownFormats.get(id);
            for (const g of groups ?? []) counts.set(g.format, (counts.get(g.format) ?? 0) + 1);
            const text = option.dataset.search ?? (option.dataset.label ?? option.textContent ?? "").toLowerCase();
            option.hidden = (textFilter !== "" && !text.includes(textFilter)) || (formatFilter.size > 0 && (!known || !matches(groups)));
            if (!option.hidden) shown++;
        }
        // The format choices: every format seen, the openable ones first, with how many collections have it.
        // Option values cannot hold spaces ("GeoTIFF (zipped)"): the value is the format with "_" for spaces.
        const formats = [...counts.keys()].sort((a, b) => Number(["COG", "GeoTIFF"].includes(b)) - Number(["COG", "GeoTIFF"].includes(a)) || a.localeCompare(b));
        const existing = new Map((Array.from(formatSelect.querySelectorAll("sl-option")) as unknown as HTMLElement[]).map((o) => [o.dataset.format!, o]));
        if (formats.some((f) => !existing.has(f))) {
            // A new format: rebuild in order (rare); otherwise only the counts change, so an open list does not jump.
            formatSelect.replaceChildren(...formats.map((f) => {
                const o = Object.assign(document.createElement("sl-option"), {value: formatValue(f), textContent: `${f} (${counts.get(f)})`});
                o.dataset.format = f;
                return o;
            }));
            formatSelect.value = formats.filter((f) => formatFilter.has(f)).map(formatValue);
        } else {
            for (const [f, o] of existing) o.textContent = `${f} (${counts.get(f) ?? 0})`;
        }
        const filter = (formatFilter.size ? ` with ${[...formatFilter].join(" or ")}` : "") + (textFilter ? ` matching "${textFilter}"` : "");
        $("stac-formats-note").textContent = done < options.length
            ? `Checking formats: ${done} of ${options.length} collections (one item each when undeclared)… ${shown} listed${filter} so far.`
            : `${shown} of ${options.length} collections listed${filter}.`;
    }
    formatSelect.addEventListener("sl-change", () => {
        const byValue = new Map((Array.from(formatSelect.querySelectorAll("sl-option")) as unknown as HTMLElement[]).map((o) => [formatValue(o.dataset.format!), o.dataset.format!]));
        formatFilter = new Set((formatSelect.value as string[]).map((v) => byValue.get(v) ?? v));
        applyFormatFilter(Array.from(collectionSelect.querySelectorAll("sl-option")) as unknown as HTMLElement[], formatsDone);
    });
    // In memory, as you type: no request.
    $<SlInput>("stac-collection-search").addEventListener("sl-input", () => {
        textFilter = ($<SlInput>("stac-collection-search").value as string).trim().toLowerCase();
        applyFormatFilter(Array.from(collectionSelect.querySelectorAll("sl-option")) as unknown as HTMLElement[], formatsDone);
    });

    /**
     * Adds its formats to each listed collection, a few at a time (one item each when the collection does not
     * declare item_assets); the format filter hides the ones that do not match.
     */
    async function labelFormats(options: HTMLElement[]) {
        labelling?.abort();
        const mine = labelling = new AbortController();
        let done = 0;
        for (const option of options) option.dataset.label ??= option.textContent ?? "";
        // Every collection stays selectable (its items can be browsed); the label says what it holds.
        const label = (option: HTMLElement, groups: FormatGroup[] | null) => {
            option.textContent = groups ? `${option.dataset.label} · ${formatsLine(groups)}` : `${option.dataset.label} · formats unknown`;
        };
        // Already known (a refill after the view changed): no request.
        for (const option of options) {
            const id = (option as unknown as { value: string }).value;
            if (knownFormats.has(id)) { label(option, knownFormats.get(id)!); done++; }
        }
        applyFormatFilter(options, done);
        const queue = options.filter((o) => !knownFormats.has((o as unknown as { value: string }).value));
        const worker = async () => {
            for (let option = queue.shift(); option; option = queue.shift()) {
                const id = (option as unknown as { value: string }).value;
                const groups = await formatsOf(id);
                if (mine.signal.aborted) return;
                knownFormats.set(id, groups);
                label(option, groups);
                applyFormatFilter(options, ++done);
            }
        };
        await Promise.all(Array.from({length: Math.min(6, queue.length)}, worker));
    }
    for (const id of ["stac-in-view", "stac-regional", "stac-coll-from", "stac-coll-to"]) {
        $(id).addEventListener("sl-change", () => void fillCollections(collectionSelect.value as string || undefined));
    }
    collectionSelect.addEventListener("sl-change", () => void chooseCollection(collectionSelect.value as string));

    async function chooseCollection(id: string) {
        if (!catalog || !id) return;
        const summary = catalog.collections.find((c) => c.id === id);
        details = null;
        $("stac-collection-info").textContent = "Reading the collection…";
        try {
            const client = catalog.client;
            details = await trace("1 Capabilities", `const collection = await client.collection(${code(id)})`, () => client.collection(id),
                (d) => ({interval: d.interval, bands: d.bands, queryables: d.queryables.map((q) => `${q.name} (${q.source})`)}));
        } catch (e) {
            showError(e);
            return;
        }
        if (collectionSelect.value !== id) return;
        const d = details;
        const filterable = d.queryables.filter((q) => q.source === "queryables").map((q) => q.name);
        $("stac-collection-info").textContent = `Period ${d.interval[0]?.slice(0, 10) ?? ".."} – ${d.interval[1]?.slice(0, 10) ?? "today"} · `
            + `bands: ${d.bands.length ? d.bands.join(", ") : "not described"} · filterable: ${filterable.length ? filterable.join(", ")
                : d.queryables.length ? `${d.queryables.map((q) => q.name).join(", ")} (from summaries)` : "unknown"}`
            + (summary?.bandNaming === "asset-keys" ? " · band names are asset keys (the items may name them by role)" : "");
        // Elevation: STAC does not say so, the metadata does (keywords, title, description): offer Terrain first.
        const hint = elevationHint(d.raw);
        const per = $<SlSelect>("stac-per");
        if (hint) {
            $("stac-collection-info").textContent += ` · looks like elevation (${hint}): Show on map defaults to Terrain`;
            per.value = "terrain";
        } else if (per.value === "terrain") {
            per.value = "auto";
        }
        $("stac-height-wrap").hidden = per.value !== "terrain";
        const formats = await formatsOf(id);
        if (collectionSelect.value !== id) return;
        if (formats) {
            $("stac-collection-info").textContent += ` · formats: ${formatsLine(formats)}`;
            // Still browsable: Find items lists the items with their formats, none of them can be ticked.
            if (!formats.some((g) => g.usable)) {
                $("stac-collection-info").textContent += "\n⚠ Its items hold no GeoTIFF: you can browse them, but a model cannot open them.";
            }
        }
        // 2. Requirements, within what the collection offers.
        $("step-requirements").hidden = false;
        for (const input of [$<SlInput>("stac-from"), $<SlInput>("stac-to")]) {
            input.min = d.interval[0]?.slice(0, 10) ?? "";
            input.max = d.interval[1]?.slice(0, 10) ?? "";
        }
        // Default dates: the whole period of a short collection (up to 3 years), else its last year (or the last
        // year until today, for an open end), so a first Find over a small catalog does not come back empty.
        const end = d.interval[1] ? new Date(d.interval[1]) : new Date();
        const first = d.interval[0] ? new Date(d.interval[0]) : null;
        const short = first !== null && end.getTime() - first.getTime() <= 3 * 366 * 864e5;
        const start = short ? first! : new Date(Date.UTC(end.getUTCFullYear() - 1, end.getUTCMonth(), end.getUTCDate()));
        $<SlInput>("stac-to").value = end.toISOString().slice(0, 10);
        $<SlInput>("stac-from").value = (first && first > start ? first : start).toISOString().slice(0, 10);
        $("stac-cloud-wrap").hidden = !d.queryables.some((q) => q.name === "eo:cloud_cover");
        const bands = $<SlSelect>("stac-bands");
        bands.replaceChildren(...d.bands.map((b) => Object.assign(document.createElement("sl-option"), {value: b, textContent: b})));
        bands.value = ["red", "green", "blue", "nir"].filter((b) => d.bands.includes(b));
        $("stac-problems").textContent = "";
        void previewCql2();
    }

    // The CQL2 filter: CQL2-text read with ogc-cql2, and a preview of what this server is sent and what the
    // browser tests (splitFilter: the server's declared CQL2 classes and the collection's queryables).
    const cql2Box = $<SlTextarea>("stac-cql2");
    /** The filter as CQL2-JSON: undefined when the box is empty, null when it does not read. */
    function cql2Filter(): Cql2Json | undefined | null {
        const text = cql2Box.value.trim();
        if (!text) return undefined;
        try { return fromText(text) as Cql2Json; } catch { return null; }
    }
    let previewRun = 0;
    async function previewCql2() {
        const note = $("stac-cql2-note");
        const text = cql2Box.value.trim();
        if (!text || !catalog || !details) { note.textContent = ""; return; }
        let filter: Cql2Json;
        try {
            filter = fromText(text) as Cql2Json;
        } catch (e) {
            note.textContent = `✗ ${(e as Error).message}`;
            return;
        }
        const run = ++previewRun;
        const client = catalog.client, f = client.capabilities.filter;
        if (!f || client.capabilities.search !== "item-search") {
            note.textContent = `✓ ${toCql2Text(filter)} · this server declares no CQL2: all of it is tested in the browser`;
            return;
        }
        const schema = await client.queryablesSchema(details.id);
        if (run !== previewRun) return;
        const split = splitFilter(filter, f.conformance, schema ?? undefined, !f.cql2Json);
        note.textContent = "✓ " + [split.server !== undefined ? `server: ${toCql2Text(split.server)}` : "",
            split.client !== undefined ? `browser: ${toCql2Text(split.client)} (${split.reason})` : ""].filter(Boolean).join(" · ");
    }
    let previewTimer = 0;
    cql2Box.addEventListener("sl-input", () => { clearTimeout(previewTimer); previewTimer = window.setTimeout(() => void previewCql2(), 250); });

    /** Where the filter ran: the server part and the browser part of the plan. */
    const filterLine = (plan: SearchPlan) => (plan.serverFilter !== undefined ? ` · server: ${toCql2Text(plan.serverFilter)}` : "")
        + (plan.clientFilter !== undefined ? ` · browser: ${toCql2Text(plan.clientFilter)}` : "")
        + (plan.serverFilter === undefined && plan.clientFilter === undefined && plan.filterEncoding === "query" ? " · server: Query extension" : "");

    /** The selection of step 2, or null with a message. */
    // Maximum items: any whole number from 1 to 1000 (the library's bound, SELECT_MAX_ITEMS_LIMIT), typed; − and +
    // (and the arrow keys) go to the next multiple of 200 within 200 to 1000. The library's default (400) at first.
    const maxInput = $<SlInput>("stac-max");
    maxInput.value = String(SELECT_MAX_ITEMS);
    const stepMax = (up: boolean) => {
        const n = Number(maxInput.value) || SELECT_MAX_ITEMS;
        const next = up ? Math.floor(n / 200) * 200 + 200 : Math.ceil(n / 200) * 200 - 200;
        maxInput.value = String(Math.min(SELECT_MAX_ITEMS_LIMIT, Math.max(200, next)));
    };
    $("stac-max-less").addEventListener("click", () => stepMax(false));
    $("stac-max-more").addEventListener("click", () => stepMax(true));
    maxInput.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        stepMax(e.key === "ArrowUp");
    });
    /** The typed maximum, or undefined when it is not a whole number from 1 to 1000. */
    const maxItems = () => {
        const n = Number(maxInput.value);
        return Number.isInteger(n) && n >= 1 && n <= SELECT_MAX_ITEMS_LIMIT ? n : undefined;
    };

    function selection(): (StacSelection & { pick?: Pick }) | null {
        if (!catalog || !details) { $("stac-problems").textContent = "Choose a collection first."; return null; }
        // The whole world unless the user limits the search to the map view.
        const inMap = $<SlCheckbox>("stac-in-map").checked;
        const area = inMap ? hooks.viewBbox() : undefined;
        if (inMap && !area) { $("stac-problems").textContent = "The view shows no ground: zoom to an area, or clear \"Only items in the map view\"."; return null; }
        const from = $<SlInput>("stac-from").value || null, to = $<SlInput>("stac-to").value || null;
        const cloud = Number($<SlRange>("stac-cloud").value);
        const pick = $<SlSelect>("stac-pick").value as string;
        const months = ($<SlSelect>("stac-months").value as string[]).map(Number);
        const bands = $<SlSelect>("stac-bands").value as string[];
        // The Formats filter reaches the items too: select keeps items with an asset in these formats (a CQL2 filter
        // on asset_formats, tested in the browser) and reads past the ones it skips.
        const formats = (["COG", "GeoTIFF"] as const).filter((f) => formatFilter.has(f));
        const max = maxItems();
        if (max === undefined) { $("stac-problems").textContent = `Maximum items: a whole number from 1 to ${SELECT_MAX_ITEMS_LIMIT}.`; return null; }
        const cql2 = cql2Filter();
        if (cql2 === null) { $("stac-problems").textContent = "Fix the CQL2 filter first (see below it), or clear it."; return null; }
        return {
            ...(cql2 !== undefined ? {filter: cql2} : {}),
            collection: details.id, ...(area ? {area} : {}), datetime: from || to ? [from, to] : undefined,
            ...(formats.length ? {formats: [...formats]} : {}),
            maxItems: max,
            ...(!$("stac-cloud-wrap").hidden && cloud < 100 ? {maxCloud: cloud} : {}),
            ...(bands.length ? {bands} : {}),
            ...(pick === "all" ? {} : {pick: {
                ...(area ? {coverage: $<SlSelect>("stac-coverage").value as "full" | "best"} : {}),
                rank: $<SlSelect>("stac-rank").value as "least-cloud",
                ...(pick !== "single" ? {per: pick as Period} : {}),
                ...(months.length ? {months} : {}),
            }}),
        };
    }

    $("stac-check").addEventListener("click", () => {
        const s = selection();
        if (!s) return;
        // Before any search: the problems of the selection against the collection, with their paths.
        const client = catalog!.client;
        const problems = traceSync("2 Choose", `const problems = client.check(${code(s)}, collection)`, () => client.check(s, details!));
        $("stac-problems").textContent = problems.length
            ? problems.map((p) => `${p.severity === "error" ? "✗" : "⚠"} ${p.path}: ${p.message}`).join("\n")
            : "✓ The requirements fit the collection.";
    });

    $("stac-in-map").addEventListener("sl-change", () => {
        const inMap = $<SlCheckbox>("stac-in-map").checked;
        $("stac-area-hint").textContent = inMap ? "(area: the map view)" : "(area: the whole world)";
        $("stac-coverage-wrap").hidden = !inMap;
    });

    $("stac-find").addEventListener("click", async () => {
        const s = selection();
        if (!s) return;
        showError(null);
        clearFootprints();
        $("step-items").hidden = true;
        $("step-show").hidden = true;
        const client = catalog!.client;
        $("stac-problems").textContent = client.capabilities.staticCatalog ? "Crawling the catalog's items…" : "Searching…";
        search?.abort();
        const controller = new AbortController();
        search = controller;
        const cancel = $<SlButton>("stac-cancel");
        cancel.hidden = false;
        // Progress of the search: one line, updated per page.
        const formatsText = (s.formats ?? ["COG", "GeoTIFF"]).join(" or ");
        const wanted = s.pick ? undefined : cql2Predicate(formatsFilter(s.formats ?? ["COG", "GeoTIFF"]));
        let found = 0;
        let pruned = 0;   // static catalogs: parts left unread, outside the area
        const onProgress = (p: StacProgress) => {
            pruned = p.pruned ?? pruned;
            $("stac-problems").textContent = p.step === "collection" ? "Reading the collection…"
                : p.step === "pick" ? `Picking among ${p.kept} item(s)…`
                    : `Page ${p.pages}: ${p.scanned} item(s) read${p.matched !== undefined ? ` of ${p.matched} matched` : ""}${wanted ? `, ${found} with ${formatsText}` : ""}${p.pruned ? ` · ${p.pruned} part(s) of the catalog skipped, outside the area` : ""}…`;
        };
        try {
            let items: StacItemJson[], note: string, candidates: StacCandidate[] | undefined;
            let capped = false, listed = 0;   // capped: the search stopped at its maximum, more items match
            if (s.pick) {
                // Search and pick; Cancel aborts the requests.
                const result = await trace("2 Choose", `const found = await client.select(${code(s)}, {signal, onProgress})`,
                    () => client.select(s, {signal: controller.signal, onProgress}),
                    (r) => ({found: r.found, picked: r.items.map((i) => i.id), periods: r.periods, filterEncoding: r.plan.filterEncoding,
                        degradations: r.plan.degradations, problems: r.problems,
                        notPicked: Object.fromEntries(["months", "coverage", "reference", "rank"].map((k) => [k, r.candidates.filter((c) => c.reason === k).length]))}));
                items = result.items;
                candidates = result.candidates;
                note = `${result.found} found, ${items.length} picked`
                    + (result.skipped ? ` · ${result.skipped} without ${formatsText} skipped (of ${result.scanned} read)` : "")
                    + (result.truncated ? ` · stopped after ${result.scanned} items: narrow the area or the period to read further` : "")
                    + filterLine(result.plan)
                    + (result.plan.degradations.length ? ` · ${result.plan.degradations.map((d) => d.kind).join(", ")}` : "")
                    + (result.problems.length ? `\n${result.problems.map((p) => `⚠ ${p.path}: ${p.message}`).join("\n")}` : "");
                capped = result.found >= (s.maxItems ?? SELECT_MAX_ITEMS);
                listed = result.found;
            } else {
                // No pick: the items the selection's search returns in the chosen formats, at most Maximum items. The format test is
                // a CQL2 filter run in the browser (no server filters on asset formats), so the search reads past the
                // items it skips, up to SELECT_SCAN_LIMIT.
                const request = {...selectionToRequest(s), maxItems: SELECT_SCAN_LIMIT, maxScanned: SELECT_SCAN_LIMIT};
                const run = client.search(request, {signal: controller.signal, onProgress});
                const filter = formatsFilter(s.formats ?? ["COG", "GeoTIFF"]);
                let skipped = 0, scanned = 0, failed = "";
                const max = s.maxItems ?? SELECT_MAX_ITEMS;
                items = await trace("2 Choose",
                    `const wanted = cql2Predicate(${code(filter)});   // ${toCql2Text(filter)}\n`
                    + `for await (const item of client.search(${code(request)}, {signal, onProgress}).items()) if (wanted(item) && items.push(item) >= ${max}) break;`,
                    async () => {
                        const kept: StacItemJson[] = [];
                        try {
                            for await (const item of run.items()) {
                                scanned++;
                                if (!wanted!(item)) skipped++;
                                else if ((found = kept.push(item)) >= max) break;
                            }
                        } catch (e) {
                            // A later page failing keeps the items of the pages before it.
                            if (controller.signal.aborted || !kept.length) throw e;
                            failed = (e as Error).message.slice(0, 160);
                        }
                        return kept;
                    },
                    (r) => ({count: r.length, skipped, ids: r.map((i) => i.id), filterEncoding: run.plan.filterEncoding, degradations: run.plan.degradations}));
                note = `${items.length} found (first ${max} at most)`
                    + (skipped ? ` · ${skipped} without ${formatsText} skipped (of ${scanned} read)` : "")
                    + (items.length < max && scanned >= SELECT_SCAN_LIMIT ? ` · stopped after ${scanned} items: narrow the area or the period to read further` : "")
                    + filterLine(run.plan)
                    + (run.plan.degradations.length ? ` · ${run.plan.degradations.map((d) => d.kind).join(", ")}` : "")
                    + (failed ? `\n⚠ search: a later page failed (${failed}): the items of the pages before it` : "");
            }
            $("stac-problems").textContent = "";
            if (s.pick === undefined) { capped = items.length >= (s.maxItems ?? SELECT_MAX_ITEMS); listed = items.length; }
            // A whole-world search that stopped at its maximum holds the first items in the server's order (by id on
            // Planetary Computer: ALOS starts at 84° S), not the best nor the nearest: said, and the map stays put.
            if (pruned) note += ` · ${pruned} part(s) of the catalog skipped, outside the area`;
            const worldCapped = !s.area && capped;
            if (worldCapped) {
                note += `\n⚠ More items match worldwide: these are the first ${listed} in the server's own order, not the best `
                    + "nor the nearest. Turn on \"Only items in the map view\" over your area, or narrow the dates or the filter.";
            }
            showItems(s.pick?.per, items, note + crawlNote(), s.area as Bbox | undefined, candidates);
            if (!s.area && !worldCapped) fitToItems(items);
        } catch (e) {
            if (!controller.signal.aborted) {
                $("stac-problems").textContent = "";
                showError(e);
            }
        } finally {
            if (search === controller) cancel.hidden = true;
        }
    });
    $("stac-cancel").addEventListener("click", () => {
        search?.abort();
        $("stac-problems").textContent = "Cancelled.";
        $("stac-cancel").hidden = true;
    });

    // 3. Items, with their footprints on the map.
    const list = $("stac-items");
    const REASONS: Record<NonNullable<StacCandidate["reason"]>, string> = {
        months: "other month", coverage: "covers part of the view", reference: "other projection", rank: "ranked lower",
    };
    /** The items to list: every candidate of a selection (picked ones ticked), or the items of a search. */
    /** After a whole-world search: the map moves to the footprints, since the user may not know where the data is. */
    function fitToItems(items: StacItemJson[]) {
        const boxes = items.map((i) => i.bbox).filter((b): b is NonNullable<typeof b> => !!b && b.length >= 4);
        if (!boxes.length) return;
        const [w, s, e, n] = boxes.reduce((u, b) => {
            const [bw, bs, be, bn] = b.length === 6 ? [b[0], b[1], b[3], b[4]] : b;
            return [Math.min(u[0], bw), Math.min(u[1], bs), Math.max(u[2], be), Math.max(u[3], bn)];
        }, [Infinity, Infinity, -Infinity, -Infinity]);
        hooks.flyTo([w, s, e, n]);
    }

    function showItems(per: Period | undefined, picked: StacItemJson[], note: string, area?: Bbox, candidates?: StacCandidate[]) {
        // Keys are collection/id: some catalogs return a scene twice, so duplicates are dropped first.
        const items = dedupeItems(candidates ? [...picked, ...candidates.filter((c) => !c.picked).map((c) => c.item)] : picked);
        const info = new Map(candidates?.map((c) => [c.item, c]));
        $("stepper").hidden = false;
        if (!catalog) {
            $("step-collection").hidden = true;
            $("step-requirements").hidden = true;
        }
        found = {items, per, area};
        chosen.clear();
        unusable.clear();
        const groupsOf = new Map(items.map((item) => [itemKey(item), formatGroups(item.assets)]));
        for (const [key, groups] of groupsOf) if (!groups.some((g) => g.usable)) unusable.add(key);
        picked.forEach((item) => { if (!unusable.has(itemKey(item))) chosen.add(itemKey(item)); });
        $("step-items").hidden = false;
        $("step-show").hidden = items.length === 0;
        $("stac-found").textContent = items.length ? note : `${note}\nNo items: widen the dates, the cloud cover or the view.`;
        clearFootprints();
        footprints = new Footprints(hooks.map, items, (key) => {
            list.querySelectorAll(".item-row").forEach((r) => r.classList.toggle("hot", (r as HTMLElement).dataset.key === key));
            if (key !== null) list.querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({block: "nearest"});
        });
        const view = found.area;
        list.replaceChildren(...items.map((item) => {
            const key = itemKey(item);
            const row = document.createElement("label");
            row.className = "item-row";
            row.dataset.key = key;
            const box = Object.assign(document.createElement("input"), {type: "checkbox", checked: chosen.has(key), disabled: unusable.has(key)});
            box.addEventListener("change", () => {
                if (box.checked) chosen.add(key); else chosen.delete(key);
                updateChosen();
            });
            const cloud = cloudOf(item);
            // A selection gives each candidate's coverage and why it was not picked; plain search results do not.
            const c = info.get(item);
            const fraction = c?.coverage ?? (view ? coverageOf(item, view) : undefined);
            const coverage = fraction !== undefined ? `${Math.round(100 * fraction)}%` : "";
            row.title = `${item.id}${item.collection ? ` (${item.collection})` : ""}${c?.reason ? ` · not picked: ${REASONS[c.reason]}` : ""}`;
            if (c?.reason) row.classList.add("not-picked");
            if (unusable.has(key)) {
                row.classList.add("unusable");
                row.title += " · no GeoTIFF asset: it cannot be opened";
            }
            row.append(box,
                Object.assign(document.createElement("span"), {className: "id", textContent: `${dateOf(item)} ${item.id}`}),
                Object.assign(document.createElement("span"), {textContent: cloud !== undefined ? `☁${cloud.toFixed(0)}%` : ""}),
                Object.assign(document.createElement("span"), {textContent: coverage, title: "coverage of the view"}),
                Object.assign(document.createElement("span"), {className: "reason", textContent: c?.reason ? REASONS[c.reason] : c?.period ?? ""}),
                formatChips(groupsOf.get(key) ?? []));
            row.addEventListener("mouseenter", () => footprints?.highlight(key));
            row.addEventListener("mouseleave", () => footprints?.highlight(null));
            return row;
        }));
        updateChosen();
        heights = heightChoices(items.filter((item) => !unusable.has(itemKey(item))));
        $<SlSelect>("stac-height").replaceChildren(...heights.map((h) => Object.assign(document.createElement("sl-option"), {value: h.value.replace(/[^A-Za-z0-9:._-]/g, "_"), textContent: h.label})));
        $<SlSelect>("stac-height").value = heights[0]?.value.replace(/[^A-Za-z0-9:._-]/g, "_") ?? "";
        // The items appear below the requirements: bring them into view.
        $("step-items").scrollIntoView({block: "start"});
    }
    function updateChosen() {
        $("stac-chosen").textContent = `${chosen.size} of ${found?.items.length ?? 0} chosen`;
        // The select-all box: ticked when every selectable item is chosen, a dash when only some are.
        const selectable = (found?.items ?? []).filter((item) => !unusable.has(itemKey(item))).length;
        const all = $<HTMLInputElement>("stac-all");
        all.checked = selectable > 0 && chosen.size >= selectable;
        all.indeterminate = chosen.size > 0 && chosen.size < selectable;
        all.disabled = selectable === 0;
        footprints?.setChosen(chosen);
        $<SlButton>("stac-show").disabled = chosen.size === 0;
        terrainNote();
    }
    const setAll = (on: boolean) => {
        chosen.clear();
        if (on) found?.items.forEach((item) => { if (!unusable.has(itemKey(item))) chosen.add(itemKey(item)); });
        list.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((b) => { b.checked = on && !b.disabled; });
        updateChosen();
    };
    // Some or none chosen: choose all; all chosen: choose none (the browser has already flipped the box).
    $<HTMLInputElement>("stac-all").addEventListener("change", (e) => setAll((e.target as HTMLInputElement).checked));

    /**
     * 4b. The chosen items as one terrain: the height asset of the newest item per tile, each input naming its first
     * band "elevation" (one mosaic; the other bands of a multi-band file, as GEM-15's DSM statistics, are left out of
     * the model), in a model of data type ELEVATION.
     */
    async function showTerrain(chosenItems: StacItemJson[]) {
        const value = $<SlSelect>("stac-height").value as string;
        const height = heights.find((h) => h.value.replace(/[^A-Za-z0-9:._-]/g, "_") === value) ?? heights[0];
        if (!height) { showError(new Error("None of the chosen items has a GeoTIFF asset to take heights from.")); return; }
        const items = newestPerFootprint(chosenItems);
        const sources = items.flatMap((item) => {
            const key = height.keyOf(item);
            return key ? toBandInputs(item, {assets: [key], rewriteUrl: relay}) : [];
        }).map(({bands: _bands, ...input}) => ({...input, bands: ["elevation"]}));
        if (!sources.length) { showError(new Error(`None of the chosen items has ${height.label}.`)); return; }
        const title = details?.title ?? details?.id ?? items[0].collection ?? "Terrain";
        const client = catalog?.client;
        const dropped = chosenItems.length - items.length;
        const scene = opened(title, `${client ? new URL(client.url).host : "item collection"} · terrain · ${sources.length} tile(s) · ${height.label}`,
            `Chosen in the STAC tab as terrain: ${sources.length} tile(s)${dropped ? ` (${dropped} older survey(s) of the same tiles left out)` : ""}.`,
            async (self) => {
                // The shared create: logged, with the definitions of references LuciadRIA does not ship (LV95).
                const model = await create({sources, dataType: RasterDataType.ELEVATION});
                self.details = `${sources.length} tile(s): ${items.map((i) => `${i.id} ${dateOf(i)}`).join(", ")}`;
                return model;
            }, found?.area ? {view: {bbox: found.area}} : {});
        const button = $<SlButton>("stac-show");
        button.loading = true;
        try {
            await openScene(scene);
            clearFootprints();
        } catch (e) {
            showError(e);
        } finally {
            button.loading = false;
        }
    }

    // 4. Show on map: one model from the chosen items (a mosaic per period; several periods are a time series).
    $("stac-show").addEventListener("click", async () => {
        if (!found || chosen.size === 0) return;
        showError(null);
        const items = found.items.filter((item) => chosen.has(itemKey(item)));
        const choice = $<SlSelect>("stac-per").value as string;
        if (choice === "terrain") return showTerrain(items);
        const per: Period | undefined = choice === "auto" ? found.per : choice === "mosaic" ? undefined : choice as Period;
        const title = details?.title ?? details?.id ?? items[0].collection ?? "STAC items";
        const client = catalog?.client;
        const view = found.area;
        const scene = opened(title, `${client ? new URL(client.url).host : "item collection"} · ${items.length} item(s)${per ? ` · per ${per}` : ""}`,
            `Chosen in the STAC tab: ${items.map((i) => `${i.id} ${dateOf(i)}`).join(", ")}`,
            async (self) => {
                // The model has every band of the items; a later style opens the assets it reads.
                const model = await create({stac: {items, ...(per ? {per} : {})}, rewriteUrl: relay});
                const {periods} = model.getSource();
                self.details = `${items.length} item(s): ${items.map((i) => `${i.id} ${dateOf(i)}`).join(", ")}`;
                if (periods) self.timeSeries = {steps: periods, unit: "", initial: periods.length - 1};
                return model;
            }, view ? {view: {bbox: view}} : {});
        const button = $<SlButton>("stac-show");
        button.loading = true;
        try {
            await openScene(scene);
            clearFootprints();
        } catch (e) {
            showError(e);
        } finally {
            button.loading = false;
        }
    });

    return {
        async show(found, label) {
            if (found.url) $<SlInput>("stac-url").value = found.url;
            const token = ++opening;
            showError(null);
            resetStepper();
            await showFound(found, label, token);
        },
    };
}

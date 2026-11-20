/**
 * The studio's "Add a layer" tab: one box for any URL or file. `identifySource` says what it is; a COG, a manifest
 * or a STAC item opens with Add layer; a STAC API, static catalog, collection or item collection is handed to the
 * STAC tab (stac.ts). Saving the current layer as a manifest is a small dialog. Everything goes through the
 * library's public API.
 */
import type SlDialog from "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import type SlInput from "@shoelace-style/shoelace/dist/components/input/input.js";
import type SlSelect from "@shoelace-style/shoelace/dist/components/select/select.js";
import type SlTabGroup from "@shoelace-style/shoelace/dist/components/tab-group/tab-group.js";
import type SlTextarea from "@shoelace-style/shoelace/dist/components/textarea/textarea.js";
import type SlCheckbox from "@shoelace-style/shoelace/dist/components/checkbox/checkbox.js";
import type SlButton from "@shoelace-style/shoelace/dist/components/button/button.js";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {GeoTiffTileSetModel, identifySource, toManifest, type IdentifiedSource} from "ria-geotiff";
import {code, logRequest, setTracing, trace} from "./trace.js";
import {$, type AddLayerHooks, create, dateOf, describeError, identityLine, nameOf, opened, openScene as addScene, relay} from "./shared.js";
import {initStac} from "./stac.js";
import type {Scene} from "./scenes.js";

export {create, describeError, type AddLayerHooks} from "./shared.js";

/** Example URLs of the Try menu: demo conveniences, clearly labelled as examples (STAC endpoints are in the STAC tab). */
const EXAMPLES: { group: string; label: string; url: string }[] = [
    {group: "GEM-15 (Google, static catalog)", label: "STAC item: Grand Canyon, 1° cell (DSM and DTM COGs)", url: "https://storage.googleapis.com/climate-and-sustainability/gem-15/stac/gem-15/p30_m120/wm112s36/wm112s36.json"},
    {group: "Local examples (test fixtures)", label: "STAC item", url: "/fixtures/static-catalog/s2-sample/a/a.json"},
    {group: "Local examples (test fixtures)", label: "COG (RGB, Web Mercator)", url: "/fixtures/rgb-3857-uint8.tif"},
    {group: "Local examples (test fixtures)", label: "ria-geotiff manifest (NDVI of two COGs)", url: "/fixtures/manifest-s2.json"},
    {group: "Local examples (test fixtures)", label: "GeoTIFF in strips (not a COG)", url: "/fixtures/not-cog-strips.tif"},
    {group: "Examples of errors", label: "An HTML page", url: "/studio.html"},
    {group: "Examples of errors", label: "Nothing there (404)", url: "/fixtures/nothing-here.tif"},
];

/**
 * Why a GeoTIFF looks like elevation, or null: one band of plain numbers and a name that says so. One band alone
 * is not enough: a single Landsat or Sentinel band is one band of numbers too.
 */
function elevationFileHint(name: string, model: GeoTiffTileSetModel): string | null {
    const info = model.getModelInfo();
    if (info.bands !== 1 || !info.canBeElevation) return null;
    // Short codes stand alone (dem, not "academic"); distinctive stems match anywhere ("swissALTIregio").
    const word = /(?:^|[^a-z])(dem|dtm|dsm|mnt|mns|dgm)(?![a-z])/i.exec(name)
        ?? /(alti|elev|height|hoehe|terrain|srtm|gebco|topo|bathy|relief)/i.exec(name);
    return word ? `one band of numbers, and its name says "${word[1]}"` : null;
}

export function initOpenData(hooks: AddLayerHooks) {
    // One switch for the console log, shown in both tabs.
    const logBoxes = [$<SlCheckbox>("add-log"), $<SlCheckbox>("stac-log")];
    setTracing(logBoxes[0].checked);
    for (const box of logBoxes) {
        box.addEventListener("sl-change", () => {
            setTracing(box.checked);
            for (const other of logBoxes) other.checked = box.checked;
        });
    }
    const tabs = () => $<SlTabGroup>("panel-tabs");
    // What the STAC tab does not handle (a COG, a manifest, one item) comes back here.
    const stac = initStac(hooks, (url) => {
        $<SlInput>("add-url").value = url;
        void tabs().show("add");
        void open(url);
    });
    const identity = $("add-identity");
    const errorBox = $("add-error");
    const setIdentity = (text: string, ok: boolean | null) => {
        identity.textContent = text;
        identity.className = `identity${ok === true ? " ok" : ok === false ? " bad" : ""}`;
    };
    const showError = (e: unknown | null) => {
        errorBox.hidden = e === null;
        errorBox.textContent = e === null ? "" : describeError(e);
    };

    // ------------------------------------------------------------------------------------------- save as manifest
    $("save-manifest-open").addEventListener("click", () => {
        const dialog = $<SlDialog>("save-dialog");
        try {
            const json = JSON.stringify(toManifest(hooks.model()!, {title: hooks.title()}), null, 2);
            $<SlTextarea>("save-manifest").value = json;
            $("save-copy").setAttribute("value", json);
            $("save-status").className = "hint";
            $("save-status").textContent = "This manifest reopens the current layer: its files, band names and style.";
        } catch (e) {
            $<SlTextarea>("save-manifest").value = "";
            $("save-status").className = "error-text";
            $("save-status").textContent = (e as Error).message;
        }
        void dialog.show();
    });

    // ------------------------------------------------------------------------------------------- Try menu
    const tryMenu = $<SlSelect>("add-try");
    let group = "";
    EXAMPLES.forEach((ex, i) => {
        if (ex.group !== group) {
            group = ex.group;
            tryMenu.append(Object.assign(document.createElement("small"), {textContent: `Examples · ${group}`}));
        }
        tryMenu.append(Object.assign(document.createElement("sl-option"), {value: String(i), textContent: ex.label}));
    });
    tryMenu.addEventListener("sl-change", () => {
        const ex = EXAMPLES[Number(tryMenu.value)];
        if (!ex) return;
        $<SlInput>("add-url").value = ex.url;
        tryMenu.value = "";
        void open(ex.url);
    });

    // ------------------------------------------------------------------------------------------- identify and open
    let opening = 0;
    const openScene = (scene: Scene) => addScene(hooks, scene);

    // A single source waits for Add to map, once its options are set; each press adds one more layer.
    let pending: (() => Promise<string>) | null = null;
    let added = 0;
    /** Shows the options of a single source and Add layer: disabled until `add` is known (detection running). */
    function offer(geotiff: boolean, add: (() => Promise<string>) | null, note = "") {
        pending = add;
        added = 0;
        $("add-as-wrap").hidden = !geotiff;
        $("add-as-note").textContent = note;
        $<SlSelect>("add-as").disabled = !add;
        $<SlButton>("add-add").disabled = !add;
        $("add-added").textContent = "";
        $("add-single").hidden = false;
    }
    $("add-add").addEventListener("click", async () => {
        if (!pending) return;
        const button = $<SlButton>("add-add");
        button.loading = true;
        showError(null);
        try {
            const what = await pending();
            added++;
            $("add-added").textContent = `Added as ${what}${added > 1 ? ` (${added} layers so far)` : ""}. Press again to add another layer.`;
        } catch (e) {
            showError(e);
        } finally {
            button.loading = false;
        }
    });

    async function open(source: string | File) {
        pending = null;
        $("add-single").hidden = true;
        const token = ++opening;
        showError(null);
        setIdentity(`Identifying ${nameOf(source)}…`, null);
        let found: IdentifiedSource;
        try {
            // One range request (or a slice of the file) says what the source is.
            found = await trace("1 Capabilities", `const found = await identifySource(${typeof source === "string" ? code(source) : "file"})`,
                () => identifySource(source, {onRequest: logRequest}), (r) => r);
        } catch (e) {
            setIdentity(`✗ ${(e as Error).message}`, false);
            return;
        }
        if (token !== opening) return;
        let cogNote: string | undefined;
        let cogWarning = "";
        if (found.kind === "geotiff") {
            // identifySource already checked the header (never image data): is it a COG? It opens either way.
            const {cog} = found;
            cogNote = cog.isCog ? "✓ COG" : `⚠ not a COG: ${cog.reasons.join("; ")}`;
            cogWarning = cog.isCog ? "" : ` Not a COG (${cog.reasons.join("; ")}): it opens, but views read more data.`;
        }
        const line = identityLine(found, cogNote);
        setIdentity(line.text, line.ok);
        const name = nameOf(source);
        try {
            switch (found.kind) {
                case "geotiff": {
                    const f = found;
                    const cog = cogNote?.startsWith("✓") ? " · COG" : " · not a COG";
                    const given = f.url ? {url: f.url} : {file: f.file!};
                    // Detection: the headers say how many bands and of what (nothing else is read). It preselects
                    // Add as; the user may switch it before pressing Add layer.
                    offer(true, null, "Detecting what the file holds…");
                    const probe = await create(given);
                    if (token !== opening) return;
                    const hint = elevationFileHint(name, probe);
                    const info = probe.getModelInfo();
                    probe.dispose();
                    $<SlSelect>("add-as").value = hint ? "terrain" : "imagery";
                    // Without overviews coarse enough, the zoomed-out view would decode the whole image: over the
                    // library's maxReadSize (256 MiB by default) it shows only once zoomed in.
                    const zoomedOut = info.zoomedOutBytes / 1048576;
                    const tooLarge = zoomedOut > 256
                        ? ` ⚠ Zoomed out it would decode ${Math.round(zoomedOut).toLocaleString("en-US")} MiB, over the 256 MiB limit of one read: it shows only once you zoom in. Convert it to a COG (gdal_translate -of COG) to see all of it.`
                        : "";
                    offer(true, async () => {
                        const terrain = $<SlSelect>("add-as").value === "terrain";
                        await openScene(opened(name, `GeoTIFF${cog}${terrain ? " · terrain" : ""}`,
                            terrain ? `A single GeoTIFF added as terrain.${cogWarning}` : `A single GeoTIFF; bands named by its descriptions or b1…bN.${cogWarning}`,
                            () => create(terrain ? {...given, dataType: RasterDataType.ELEVATION} : given)));
                        return terrain ? "terrain" : "imagery";
                    }, (hint ? `Detected as terrain: ${hint}.`
                        : info.bands === 1 && info.canBeElevation ? "Detected as imagery: one band of numbers, but nothing says they are heights (switch to Terrain if they are)."
                            : `Detected as imagery: ${info.bands} band(s).`) + tooLarge);
                    break;
                }
                case "manifest": {
                    const f = found;
                    offer(false, async () => {
                        await openScene(opened(f.manifest.title ?? name, "Manifest", f.manifest.description ?? "Opened from a ria-geotiff manifest.",
                            // The manifest was read by identifySource: pass it with its URL as the base of relative files.
                            () => create({manifest: f.manifest, base: f.url, rewriteUrl: relay})));
                        return "manifest";
                    });
                    break;
                }
                case "stac-item": {
                    const item = found.item;
                    offer(false, async () => {
                        await openScene(opened(item.id, `STAC item · ${dateOf(item)}`, `STAC item of ${item.collection ?? "no collection"}.`,
                            () => create({stac: {items: [item]}, rewriteUrl: relay})));
                        return "STAC item";
                    });
                    break;
                }
                case "stac-item-collection":
                case "stac-api":
                case "stac-catalog":
                case "stac-collection":
                    // A STAC endpoint: the STAC tab connects and shows its stepper.
                    setIdentity(`${line.text} · opened in the STAC tab`, true);
                    void tabs().show("stac");
                    await stac.show(found, line.text);
                    break;
                case "unknown":
                    break;
            }
        } catch (e) {
            if (token === opening) {
                showError(e);
                if (!pending) $("add-single").hidden = true;   // detection failed: nothing to add
            }
        }
    }

    $("add-open").addEventListener("click", () => {
        const url = $<SlInput>("add-url").value.trim();
        if (url) void open(url);
    });
    $<SlInput>("add-url").addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Enter") $("add-open").click();
    });
    const picker = $<HTMLInputElement>("add-file-input");
    $("add-file").addEventListener("click", () => picker.click());
    picker.addEventListener("change", () => {
        const file = picker.files?.[0];
        if (file) void open(file);
        picker.value = "";
    });
    // Drop a file on the map: the Add a layer tab shows what it is (an item collection goes on to the STAC tab).
    const mapEl = $("map");
    mapEl.addEventListener("dragover", (e) => { e.preventDefault(); });
    mapEl.addEventListener("drop", (e) => {
        e.preventDefault();
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        void tabs().show("add");
        void open(file);
    });
}

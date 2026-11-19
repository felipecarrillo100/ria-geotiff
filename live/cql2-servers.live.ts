/**
 * CQL2 against live STAC APIs: for each server, a search whose filter the server applies (all of it, or the parts
 * it declares) must return the same items as the same search without a filter, filtered in the browser with
 * ogc-cql2. Run with `npm run test:live`; needs the network. A server that is down or returns no items for its
 * area is reported and skipped, not failed: the test is about agreement, not availability.
 */
import {describe, expect, it} from "vitest";
import {cql2Predicate, requestFilter, StacClient, StacError, type StacItemJson, type StacSearchRequest, type WhereComparison} from "../src/stac/index.js";

interface Server {
    name: string;
    url: string;
    collection: string;
    area: [number, number, number, number];
    datetime: string;
    /** A comparison every CQL2 server takes (Basic CQL2). */
    basic: Record<string, WhereComparison>;
    /** A predicate needing advanced comparison (LIKE): split off to the browser on Basic-only servers. */
    advanced: Record<string, WhereComparison>;
    /** What the server is expected to declare. */
    expect: { encoding: "cql2-json" | "cql2-text"; advanced: boolean };
}

const SERVERS: Server[] = [
    {name: "Microsoft Planetary Computer", url: "https://planetarycomputer.microsoft.com/api/stac/v1", collection: "sentinel-2-l2a",
        area: [7.4, 46.9, 7.5, 47.0], datetime: "2024-07", basic: {"eo:cloud_cover": {lt: 30}}, advanced: {"s2:mgrs_tile": {like: "32TLT"}},
        expect: {encoding: "cql2-json", advanced: false}},
    {name: "Copernicus Data Space Ecosystem", url: "https://stac.dataspace.copernicus.eu/v1", collection: "sentinel-2-l2a",
        area: [7.4, 46.9, 7.5, 47.0], datetime: "2024-07", basic: {"eo:cloud_cover": {lt: 30}}, advanced: {platform: {like: "sentinel-2%"}},
        expect: {encoding: "cql2-json", advanced: false}},
    {name: "USGS LandsatLook", url: "https://landsatlook.usgs.gov/stac-server", collection: "landsat-c2l2-sr",
        area: [7.4, 46.9, 7.5, 47.0], datetime: "2024-07", basic: {"eo:cloud_cover": {lt: 30}}, advanced: {platform: {like: "LANDSAT_%"}},
        expect: {encoding: "cql2-json", advanced: false}},
    {name: "Digital Earth Australia", url: "https://explorer.dea.ga.gov.au/stac", collection: "ga_s2am_ard_3",
        area: [149.0, -35.4, 149.2, -35.2], datetime: "2024-01", basic: {"eo:cloud_cover": {lt: 80}}, advanced: {platform: {like: "sentinel-2%"}},
        expect: {encoding: "cql2-json", advanced: true}},
    {name: "Digital Earth Africa", url: "https://explorer.digitalearth.africa/stac", collection: "s2_l2a",
        area: [36.7, -1.4, 36.9, -1.2], datetime: "2024-01", basic: {"eo:cloud_cover": {lt: 50}}, advanced: {platform: {like: "sentinel-2%"}},
        expect: {encoding: "cql2-json", advanced: true}},
    {name: "eoAPI demo (pgstac)", url: "https://stac.eoapi.dev", collection: "MAXAR_Emilia_Romagna_Italy_flooding_may23",
        area: [11.0, 44.0, 13.0, 45.5], datetime: "2023", basic: {"tile:clouds_percent": {lt: 10}}, advanced: {platform: {like: "GE%"}},
        expect: {encoding: "cql2-json", advanced: false}},
];

const ids = (items: StacItemJson[]) => items.map((i) => i.id).sort();

/** One client per server, so that a test run asks each landing page once (Copernicus rate-limits: HTTP 429). */
const clients = new Map<string, Promise<StacClient>>();
const connect = (server: Server) => {
    if (!clients.has(server.url)) clients.set(server.url, StacClient.connect(server.url));
    return clients.get(server.url)!;
};

/** Runs a test, skipping it (with the reason) when the server is unavailable: down, rate-limited, timed out. */
async function available<T>(context: { skip: (note?: string) => never }, run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (e) {
        const status = (e as StacError).status;
        // Down, rate-limited (429), or a bot check answering 202 with HTML (Digital Earth Australia, to Node's fetch).
        if (e instanceof StacError && (status === undefined || status === 429 || status === 202 || status >= 500) && !/filter/i.test(e.message)) {
            context.skip(`server unavailable: ${e.message.slice(0, 120)}`);
        }
        throw e;
    }
}

/** The search with the filter on the server, and the reference: no filter, then ogc-cql2 in the browser. */
async function compare(server: Server, where: Record<string, WhereComparison>) {
    const client = await connect(server);
    const base: StacSearchRequest = {collections: [server.collection], area: server.area, datetime: server.datetime, limit: 100};
    const reference = await client.search({...base, maxItems: 1000}).collect();
    const filtered = client.search({...base, where, maxItems: 1000});
    const found = await filtered.collect();
    const wanted = cql2Predicate(requestFilter({where})!);
    return {client, plan: filtered.plan, found, reference, expected: reference.filter(wanted)};
}

describe.each(SERVERS)("$name", (server) => {
    it("declares CQL2 as expected", async (context) => {
        const client = await available(context, () => connect(server));
        expect(client.capabilities.filter, "no CQL2 declared").not.toBeNull();
        expect(client.capabilities.filter![server.expect.encoding === "cql2-json" ? "cql2Json" : "cql2Text"]).toBe(true);
        expect(client.capabilities.filter!.advancedComparison).toBe(server.expect.advanced);
    });

    it("applies a Basic CQL2 comparison on the server, with the same items as the browser", async (context) => {
        const {client, plan, found, reference, expected} = await available(context, () => compare(server, server.basic));
        if (!reference.length) context.skip(`no items in ${JSON.stringify(server.area)} ${server.datetime}`);
        expect(plan.filterEncoding).toBe(server.expect.encoding);
        expect(plan.clientFilter).toBeUndefined();
        expect(client.profile.filterApplied).toBe("yes");
        expect(ids(found)).toEqual(ids(expected));
        console.info(`${server.name}: ${found.length} of ${reference.length} items with ${JSON.stringify(server.basic)}`);
    });

    it("splits off what the server does not declare, and still agrees", async (context) => {
        const where = {...server.basic, ...server.advanced};
        const {plan, found, reference, expected} = await available(context, () => compare(server, where));
        if (!reference.length) context.skip("no items");
        expect(plan.serverFilter).toBeDefined();
        if (server.expect.advanced) expect(plan.clientFilter).toBeUndefined();
        else expect(plan.degradations.map((d) => d.kind)).toContain("filter-split");
        expect(ids(found)).toEqual(ids(expected));
        console.info(`${server.name}: ${found.length} of ${reference.length} items; client part: ${plan.degradations.find((d) => d.kind === "filter-split")?.["client" as never] ?? "none"}`);
    });
});

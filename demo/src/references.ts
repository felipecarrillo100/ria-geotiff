import type {CoordinateReference} from "@luciad/ria/reference/CoordinateReference.js";
import {addReference, getReference, isValidReferenceIdentifier, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import type {StacItemJson} from "ria-geotiff/stac";

/**
 * The reference of STAC items that describe their projection only as WKT (`proj:wkt2`), with no `proj:code` or
 * `proj:epsg`: Planetary Computer's Chesapeake land cover, in a user-defined Albers projection with no EPSG code.
 * ria-geotiff reads codes only, so the demo parses the WKT with LuciadRIA and passes the result as `reference`.
 *
 * Undefined, so that ria-geotiff decides as usual, when any item or asset has a code or an item has no WKT.
 * `problem` when the items do give WKT but it cannot be used: their WKTs differ (one model has one reference), or
 * LuciadRIA cannot parse it (it reads WKT1 only, and lacks some projections, such as MODIS's Sinusoidal). ria-geotiff
 * then decides as usual, and the caller can add the problem to its error, which would otherwise only say that the
 * GeoTIFF declares no EPSG code.
 * The WKT is read from the item and from its assets; the field is named WKT2, but some servers put WKT1 in it.
 *
 * The parsed reference is registered with LuciadRIA (`addReference`) under `STAC:<its name>` (not `WKT:`: LuciadRIA reads a `WKT:` identifier as inline WKT text), so it has an
 * identifier like any other (shown in the log and on the layer) and later models reuse it.
 */
export function referenceFromStacWkt(items: readonly StacItemJson[]):
    { reference: CoordinateReference; identifier: string } | { problem: string } | undefined {
    const wkts = new Set<string>();
    for (const item of items) {
        const holders = [item.properties, ...Object.values(item.assets ?? {})] as Record<string, unknown>[];
        if (holders.some((h) => h && (typeof h["proj:code"] === "string" || typeof h["proj:epsg"] === "number"))) return undefined;
        const wkt = holders.map((h) => h?.["proj:wkt2"]).find((w): w is string => typeof w === "string" && w.trim() !== "");
        if (!wkt) return undefined;
        wkts.add(wkt.trim());
    }
    if (wkts.size > 1) return {problem: `The ${items.length} items give ${wkts.size} different proj:wkt2 references; one layer has one reference, so choose items that share one.`};
    const [wkt] = wkts;
    if (!wkt) return undefined;
    try {
        // Parsed once without an identifier to learn the reference's own name, then registered under that name.
        const name = parseWellKnownText(wkt).name || "unnamed";
        const code = name.replace(/[^\w.-]+/g, "_");
        const identifier = `STAC:${code}`;
        if (!isValidReferenceIdentifier(identifier)) addReference(parseWellKnownText(wkt, "STAC", code), identifier);
        return {reference: getReference(identifier), identifier};
    } catch (e) {
        const reason = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim();
        return {problem: `The items give their reference as proj:wkt2, but LuciadRIA cannot parse it: ${reason}`};
    }
}

/**
 * Definitions of coordinate references LuciadRIA does not ship, as WKT (from `gdalsrsinfo -o wkt1 EPSG:<code>`,
 * plus a TOWGS84 datum shift: LuciadRIA needs it for datums it does not know by name).
 * For LV95 the projection is named `Swiss_Oblique_Mercator`, LuciadRIA's dedicated implementation: its generic
 * `Hotine_Oblique_Mercator_Azimuth_Center` (GDAL's name) cannot handle the 90 degree azimuth and throws
 * OutOfBoundsError for every point.
 * Applications usually fetch these from their own service; the demo keeps the ones its sample data needs.
 */
const WKT: Record<string, string> = {
    // CH1903+ / LV95: swisstopo swissALTI3D and SWISSIMAGE. TOWGS84 = EPSG:1676 (CH1903+ to ETRS89, ~1 m).
    "EPSG:2056": 'PROJCS["CH1903+ / LV95",GEOGCS["CH1903+",DATUM["CH1903+",SPHEROID["Bessel 1841",6377397.155,299.1528128,AUTHORITY["EPSG","7004"]],TOWGS84[674.374,15.056,405.346,0,0,0,0],AUTHORITY["EPSG","6150"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4150"]],PROJECTION["Swiss_Oblique_Mercator"],PARAMETER["latitude_of_center",46.9524055555556],PARAMETER["longitude_of_center",7.43958333333333],PARAMETER["azimuth",90],PARAMETER["rectified_grid_angle",90],PARAMETER["scale_factor",1],PARAMETER["false_easting",2600000],PARAMETER["false_northing",1200000],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","2056"]]',
    // NAD83(CSRS): Natural Resources Canada's STAC (datacube.services.geo.ca). TOWGS84 zero, as for NAD83 below:
    // NAD83(CSRS) and WGS 84 differ by about 1–2 m.
    // NAD83(CSRS) / Canada Atlas Lambert: almost every NRCan collection (MRDEM, HRDEM, CDEM, land cover, mosaics).
    "EPSG:3979": 'PROJCS["NAD83(CSRS) / Canada Atlas Lambert",GEOGCS["NAD83(CSRS)",DATUM["NAD83_Canadian_Spatial_Reference_System",SPHEROID["GRS 1980",6378137,298.257222101,AUTHORITY["EPSG","7019"]],TOWGS84[0,0,0,0,0,0,0],AUTHORITY["EPSG","6140"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4617"]],PROJECTION["Lambert_Conformal_Conic_2SP"],PARAMETER["latitude_of_origin",49],PARAMETER["central_meridian",-95],PARAMETER["standard_parallel_1",49],PARAMETER["standard_parallel_2",77],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","3979"]]',
    // NAD83(CSRS) / UTM zone 18N: NRCan's historical air photos of Ottawa (napl-ottawa).
    "EPSG:2959": 'PROJCS["NAD83(CSRS) / UTM zone 18N",GEOGCS["NAD83(CSRS)",DATUM["NAD83_Canadian_Spatial_Reference_System",SPHEROID["GRS 1980",6378137,298.257222101,AUTHORITY["EPSG","7019"]],TOWGS84[0,0,0,0,0,0,0],AUTHORITY["EPSG","6140"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4617"]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-75],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","2959"]]',
};

/**
 * The WKT of a coordinate reference LuciadRIA does not ship, for `GeoTiffTileSetModel.create({resolveReference})`:
 * from the table above, or generated for UTM zones. Null when unknown.
 */
export async function referenceWkt(identifier: string): Promise<string | null> {
    return WKT[identifier] ?? utmWkt(identifier) ?? null;
}

/**
 * Makes sure LuciadRIA knows `identifier`, registering it from the table above when needed.
 * @returns true when the reference was registered now, false when it was already known or is not in the table
 */
export function ensureReference(identifier: string): boolean {
    const wkt = WKT[identifier] ?? utmWkt(identifier);
    if (!wkt || isValidReferenceIdentifier(identifier)) return false;
    const [authority, code] = identifier.split(":");
    addReference(parseWellKnownText(wkt, authority, code), identifier);
    return true;
}

/**
 * WKT of the UTM zones used by satellite imagery: WGS 84 / UTM (EPSG:326zz north, 327zz south; Sentinel-2, Landsat)
 * and NAD83 / UTM (EPSG:269zz; NAIP). Generated, as there are 180 of them.
 */
export function utmWkt(identifier: string): string | undefined {
    const match = /^EPSG:(326|327|269)(\d{2})$/.exec(identifier);
    if (!match) return undefined;
    const [, prefix, z] = match;
    const zone = Number(z);
    if (zone < 1 || zone > 60) return undefined;
    const south = prefix === "327";
    const nad83 = prefix === "269";
    const geogcs = nad83
        ? 'GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101],TOWGS84[0,0,0,0,0,0,0]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]'
        : 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';
    return `PROJCS["${nad83 ? "NAD83" : "WGS 84"} / UTM zone ${zone}${south ? "S" : "N"}",${geogcs},PROJECTION["Transverse_Mercator"],`
        + `PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",${6 * zone - 183}],PARAMETER["scale_factor",0.9996],`
        + `PARAMETER["false_easting",500000],PARAMETER["false_northing",${south ? 10000000 : 0}],UNIT["metre",1],`
        + `AUTHORITY["EPSG","${prefix}${z}"]]`;
}

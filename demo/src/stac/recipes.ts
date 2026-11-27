import type {Period} from "stac-finder";

/** How the picked items are used. */
export type PickRule = "best" | "mosaic" | Period;

/** What the form holds: an application's own state, nothing of the libraries. */
export interface Query {
    endpoint: string;
    collection: string;
    /** `"2024"`, `"2024-06/2024-09"`, or empty for any time. */
    datetime: string;
    /** Highest cloud cover in percent; null for no limit. */
    maxCloud: number | null;
    rule: PickRule;
    /** Asset keys to use, or empty for every GeoTIFF data asset. */
    assets: string;
    terrain: boolean;
}

export interface Endpoint { label: string; url: string; note: string }

export const ENDPOINTS: Endpoint[] = [
    {label: "Earth Search (Element 84, AWS)", url: "https://earth-search.aws.element84.com/v1", note: "Public COGs; assets named by meaning (red, nir)"},
    {label: "Microsoft Planetary Computer", url: "https://planetarycomputer.microsoft.com/api/stac/v1", note: "Assets named by code (B04, B08); URLs need signing"},
    {label: "swisstopo", url: "https://data.geo.admin.ch/api/stac/v1", note: "1 km tiles in LV95: mosaics, terrain"},
    {label: "INPE Brazil Data Cube", url: "https://data.inpe.br/bdc/stac/v1", note: "No CORS on the files: read through the dev server's relay"},
];

/** A ready scene: a place, and the form filled in. Running it does what the buttons do, in order. */
export interface Recipe { title: string; about: string; view: [number, number, number, number]; query: Query }

const EARTH_SEARCH = ENDPOINTS[0].url, PLANETARY = ENDPOINTS[1].url, SWISSTOPO = ENDPOINTS[2].url;
const BELO_HORIZONTE: [number, number, number, number] = [-43.99, -19.99, -43.89, -19.91];

export const RECIPES: Recipe[] = [
    {title: "Sentinel-2, the clearest scene", about: "Earth Search · the least cloudy scene of mid-2024 over Belo Horizonte. True colour opens three files; try NDVI: the near infrared opens by itself.",
        view: BELO_HORIZONTE, query: {endpoint: EARTH_SEARCH, collection: "sentinel-2-c1-l2a", datetime: "2024-06/2024-09", maxCloud: 5, rule: "best", assets: "", terrain: false}},
    {title: "Sentinel-2, one scene per month", about: "Earth Search · the best scene of each month as a time series: a slider, a swipe of two months, or nir@2024_09 - nir@2024_06.",
        view: BELO_HORIZONTE, query: {endpoint: EARTH_SEARCH, collection: "sentinel-2-c1-l2a", datetime: "2024-06/2024-09", maxCloud: 10, rule: "month", assets: "", terrain: false}},
    {title: "Sentinel-2 on the Planetary Computer", about: "The same place from another catalog: assets are B04, B08…, and their URLs are signed. A style by roles does not notice.",
        view: BELO_HORIZONTE, query: {endpoint: PLANETARY, collection: "sentinel-2-l2a", datetime: "2024-06/2024-09", maxCloud: 5, rule: "best", assets: "", terrain: false}},
    {title: "Landsat, Arizona", about: "Planetary Computer · Landsat Collection 2: nir08 stands in for nir, so the same NDVI works.",
        view: [-111.75, 34.75, -111.45, 34.95], query: {endpoint: PLANETARY, collection: "landsat-c2-l2", datetime: "2025-04/2025-09", maxCloud: 5, rule: "best", assets: "", terrain: false}},
    {title: "NAIP aerial imagery", about: "Planetary Computer · one 4-band file per item, 60 cm: a mosaic of the items that cover the view.",
        view: [-122.06, 36.955, -121.99, 36.995], query: {endpoint: PLANETARY, collection: "naip", datetime: "2022", maxCloud: null, rule: "mosaic", assets: "", terrain: false}},
    {title: "swissALTI3D as terrain", about: "swisstopo · 1 km tiles of a 2 m elevation model: a mosaic opened as LuciadRIA terrain, in a reference LuciadRIA does not ship.",
        view: [7.72, 46.0, 7.78, 46.04], query: {endpoint: SWISSTOPO, collection: "ch.swisstopo.swissalti3d", datetime: "", maxCloud: null, rule: "mosaic", assets: "2_2056_5728.tif", terrain: true}},
];

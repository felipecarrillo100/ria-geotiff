/**
 * ria-geotiff/stac: find Cloud Optimized GeoTIFFs through STAC APIs and turn them into stacked models.
 *
 * Steps 1 and 2 of the workflow: connect to an API (StacClient.connect), learn what it offers (collections,
 * collection), check a selection (check) and pick items (select). The items then go to
 * `GeoTiffTileSetModel.create({stac: {items}})`. Power users plan and run searches themselves (search, plan,
 * StacSearch), choose items (coverArea, bestPerPeriod, ...), and resolve and sign assets (resolveAsset,
 * toBandInputs). Everything is plain JSON in and out.
 *
 * @packageDocumentation
 * @module ria-geotiff/stac
 */
export {StacClient, StacSearch, StacError, describe as describeCollectionJson, followNext} from "./client.js";
export {COLLECTION_PAGE_SIZE} from "./client.js";
export type {CollectionDescription, CollectionFilter, ServerCollectionSearch, PageCursor, Queryable, SearchPage, StacClientOptions, StacProgress} from "./client.js";
export {parseCapabilities, emptyProfile} from "./capabilities.js";
export type {ServerProfile, StacCapabilities} from "./capabilities.js";
export {planSearch, normaliseDatetime, itemMatches, requestFilter, splitFilter} from "./plan.js";
export type {FilterSplit, QueryablesSchema} from "./plan.js";
export type {Degradation, FilterEncoding, HttpRequestSpec, SearchPlan, StacSearchRequest} from "./plan.js";
export {ASSET_FORMATS, cql2Predicate, evaluateCql2, formatsFilter, toCql2Text, whereToCql2, whereToQuery} from "./cql2.js";
export type {Cql2Json, WhereComparison} from "./cql2.js";
export {bestPerPeriod, coverArea, dedupeItems, defaultScore, groupItems, itemFootprints, itemKey, itemsCovering, periodOf, solarLongitude, sortItems} from "./select.js";
export type {Period} from "./select.js";
export {DEFAULT_SIGNERS, isPlanetaryComputerItem, isPlanetaryComputerUrl, planetaryComputerSigner, resolveAsset} from "./assets.js";
export type {AssetSigner, ResolvedAsset} from "./assets.js";
export {nameBands, resolveBandName, stableAssetKey} from "./naming.js";
export type {BandNameSource, NamedAsset, NamedBand, ResolvedBandName} from "./naming.js";
export {assetBands, assetFormat, isDataAsset, itemFormats, isGeoTiffAsset, type AssetFormat} from "./bands.js";
export type {BandDescriptor} from "./bands.js";
export {bboxesIntersect, bboxOf, coverageOf, footprintOf, intersectsArea, isGlobalBbox} from "./geometry.js";
export {assetBandMap, isCategoricalAsset, itemBandNames, toBandInputs} from "./bridge.js";
export type {ItemBandsOptions} from "./bridge.js";
export type {Bbox, GeoJsonArea, StacAssetJson, StacCatalogJson, StacCollectionJson, StacItemCollectionJson, StacItemJson, StacLink} from "./json.js";
export {collectionBands, elevationHint, SELECT_MAX_ITEMS, SELECT_MAX_ITEMS_LIMIT, SELECT_PAGE_SIZE, SELECT_SCAN_LIMIT, selectionToRequest} from "./catalog.js";
export type {CollectionDetails, CollectionSummary, Pick, StacCandidate, StacSelection, StacSelectionResult} from "./catalog.js";
export type {StacCatalogSource, StacItemOptions, StacItemsSource, StacModelSource} from "./source.js";

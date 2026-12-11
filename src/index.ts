/**
 * ria-geotiff: Cloud Optimized GeoTIFF support for LuciadRIA.
 *
 * LuciadRIA is a peer dependency: this package only imports it, the application provides it.
 *
 * @packageDocumentation
 * @module ria-geotiff
 */
export {GeoTiffTileSetModel} from "./GeoTiffTileSetModel.js";
export type {
    BandInfo, BandLocation, ModelPerformance, Resampling, GeoTiffTileSetModelInfo, GetInfoGeotiffFromUrlOptions, InfoFromFileOptions,
} from "./GeoTiffTileSetModel.js";
export type {FileBand, FileProjection, FileView} from "./fileInfo.js";
export type {
    BandDetails, CacheLimits, FileSpec, GeoTiffImageryModel, GeoTiffRuntime, GeoTiffSource, GeoTiffSpec, GeoTiffTerrainModel, ManifestSpec,
    ResolvedSource, SourceDefaults, SourcesSpec, SpecOptions, TerrainOptions, UrlSpec, WorkLimits,
} from "./spec.js";
export {BAND_ROLES, periodId} from "./bands.js";
export type {BandDescription, BandOverview, ResolvedBand} from "./bands.js";
export {GeoTiffModelError, GeoTiffReadError, RiaGeoTiffError} from "./errors.js";
export type {GeoTiffReadErrorListener, GeoTiffReadRecovery, RiaGeoTiffProblem} from "./errors.js";
export {PixelMeaningEnum} from "./interfaces.js";
export type {HttpAccessOptions} from "./fileutils.js";
export type {UrlSigner} from "./signers.js";
export type {AccessHook, AccessKind, RiaGeoTiffRequest, RiaGeoTiffRequestListener} from "./http.js";
export type {BandStyle, ChannelSpec, CustomRender, MaskRule, PseudocolorRender, RenderSpec, RgbRender} from "./rs/style.js";
export type {GeoJsonArea, GeoJsonAreaCollection, GeoJsonAreaFeature, GeoJsonCrs, GeoJsonMultiPolygon, GeoJsonPolygon, GeoJsonPosition} from "./geometry/geojson.js";
export {StyleError, DEFAULT_STRETCH} from "./rs/style.js";
export type {ColorFunction, Legend} from "./rs/render.js";
export type {BandStatistics, ResolvedStretch, StretchSpec} from "./rs/stats.js";
export {ColorMapError} from "./rs/colormaps.js";
export type {ColorMapSpec, ColorTableJSON, RampJSON, RampStop, Rgba} from "./rs/colormaps.js";
export type {RampName} from "./rs/ramps.js";
export {ExpressionError} from "./rs/expression.js";
export type {ExpressionArray} from "./rs/expression.js";
export {identifySource, IDENTIFY_MAX_JSON_BYTES, IDENTIFY_PROBE_BYTES} from "./sources/identify.js";
export type {
    IdentifiedBase, IdentifiedGeoTiff, IdentifiedJson, IdentifiedManifest, IdentifiedSource, IdentifiedUnknown, IdentifySourceOptions, SourceKind,
} from "./sources/identify.js";
export {probeCog} from "./sources/cog.js";
export type {CogProbe, ProbeCogOptions} from "./sources/cog.js";
export {autoStyle} from "./sources/autoStyle.js";
export {MANIFEST_TYPE, ManifestError, readManifest, toManifest, validateManifest} from "./sources/manifest.js";
export type {ManifestDetails, StackManifest, ManifestSource} from "./sources/manifest.js";

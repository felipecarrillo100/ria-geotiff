#!/opt/homebrew/bin/python3
"""Regenerates the fixtures of the read-cost and file-info tests (needs GDAL's Python bindings).

Kept apart from make-fixtures.py so that running it does not rewrite the other fixtures. The files are large in
pixels and small on disk (constant blocks compress to almost nothing); the tests use small limits (a few MiB)
so that what they measure is the same as with a file of gigabytes and the default limits.

  big-cog.tif            4096 x 4096 Float32, 256 x 256 tiles, overviews: a COG (64 MiB decoded at full size)
  big-no-overviews.tif   the same pixels, tiled, no overviews
  big-strips.tif         4096 x 4096 UInt8 in two strips of 2048 rows (8 MiB each), no overviews
  custom-crs.tif         small, a projection without an EPSG code
  no-crs.tif             small, no projection at all
"""
import os
import numpy as np
from osgeo import gdal, osr

gdal.UseExceptions()
HERE = os.path.dirname(os.path.abspath(__file__))
UTM33 = osr.SpatialReference(); UTM33.ImportFromEPSG(32633)


def path(name):
    return os.path.join(HERE, name)


def large(name, dtype, value, options):
    """A 4096 x 4096 one-band file whose every block holds `value`."""
    ds = gdal.GetDriverByName("GTiff").Create(path(name), 4096, 4096, 1, dtype, options=options + ["COMPRESS=DEFLATE"])
    ds.SetGeoTransform([500000.0, 10.0, 0, 5000000.0, 0, -10.0])
    ds.SetProjection(UTM33.ExportToWkt())
    band = ds.GetRasterBand(1)
    band.SetNoDataValue(-9999 if dtype == gdal.GDT_Float32 else 0)
    band.Fill(value)
    ds = None
    print(name, os.path.getsize(path(name)), "bytes")


large("big-no-overviews.tif", gdal.GDT_Float32, 123.5, ["TILED=YES", "BLOCKXSIZE=256", "BLOCKYSIZE=256"])
gdal.Translate(path("big-cog.tif"), path("big-no-overviews.tif"), format="COG",
               creationOptions=["BLOCKSIZE=256", "COMPRESS=DEFLATE", "OVERVIEWS=AUTO", "OVERVIEW_RESAMPLING=NEAREST"])
print("big-cog.tif", os.path.getsize(path("big-cog.tif")), "bytes")
large("big-strips.tif", gdal.GDT_Byte, 200, ["TILED=NO", "BLOCKYSIZE=2048"])


def small(name, srs):
    ds = gdal.GetDriverByName("GTiff").Create(path(name), 64, 64, 1, gdal.GDT_Byte, options=["TILED=YES", "BLOCKXSIZE=64", "BLOCKYSIZE=64"])
    ds.SetGeoTransform([1000.0, 1.0, 0, 2000.0, 0, -1.0])
    if srs is not None:
        ds.SetProjection(srs.ExportToWkt())
    ds.GetRasterBand(1).WriteArray(np.full((64, 64), 7, np.uint8))
    ds = None
    print(name, os.path.getsize(path(name)), "bytes")


# A transverse Mercator that no EPSG code describes (central meridian 7.123 degrees).
custom = osr.SpatialReference()
custom.SetProjCS("Custom TM 7.123"); custom.SetWellKnownGeogCS("WGS84")
custom.SetTM(0.0, 7.123, 0.9996, 500000.0, 0.0)
gdal.SetConfigOption("GDAL_PAM_ENABLED", "NO")   # no .aux.xml next to the file: only what the TIFF holds
small("custom-crs.tif", custom)
small("no-crs.tif", None)

#!/bin/sh
# Files for the cases the test fixtures do not cover, made from them with GDAL (gdal_translate on PATH).
# Run from the repository root: sh spikes/manifest-compact/make-data.sh
set -e
F=test/fixtures; D=spikes/manifest-compact/data
mkdir -p $D
# A palette file: the SCL classes with a colour table (VRT with a ColorTable, then a COG).
gdal_translate -q -of VRT $F/s2-scl-20m.tif $D/palette.vrt
python3 - "$D/palette.vrt" <<'PY'
import sys, re
p = sys.argv[1]; s = open(p).read()
entries = "".join(f'<Entry c1="{(i*37)%256}" c2="{(i*91)%256}" c3="{(i*53)%256}" c4="255"/>' for i in range(256))
s = re.sub(r"<ColorInterp>\w+</ColorInterp>", "", s)
s = s.replace("<VRTRasterBand", "<VRTRasterBand", 1)
s = re.sub(r"(<VRTRasterBand[^>]*>)", r"\1<ColorInterp>Palette</ColorInterp><ColorTable>" + entries + "</ColorTable>", s, count=1)
open(p, "w").write(s)
PY
gdal_translate -q -of COG $D/palette.vrt $D/palette.tif
# An imagery mosaic: the RGB fixture in two halves.
gdal_translate -q -of COG -srcwin 0 0 64 96 $F/rgb-3857-uint8.tif $D/rgb-west.tif
gdal_translate -q -of COG -srcwin 64 0 64 96 $F/rgb-3857-uint8.tif $D/rgb-east.tif
# The monthly file without its GDAL band descriptions (fragility: names then b1..b12).
gdal_translate -q -of VRT $F/monthly-4326-float32.tif $D/monthly.vrt
sed -i '' 's#<Description>[^<]*</Description>##g' $D/monthly.vrt
gdal_translate -q -of COG $D/monthly.vrt $D/monthly-no-descriptions.tif
# The elevation fixture with another nodata (fragility).
gdal_translate -q -of COG -a_nodata -1 $F/elevation-3857-float32.tif $D/elevation-other-nodata.tif
rm -f $D/*.vrt $D/*.aux.xml
ls -la $D

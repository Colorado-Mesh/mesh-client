#!/usr/bin/env bash
# Build a Mesh-client boundary pack from an OpenStreetMap extract (ODbL 1.0).
#
# Usage:
#   scripts/build/osm_boundaries.sh region.osm.pbf US CA 8 california-osm.sqlite
#
# Requires osmium-tool and the Python deps in scripts/build/requirements-boundaries.txt.
# Output is a Derivative Database under ODbL: keep it separate from other sources and
# show "© OpenStreetMap contributors" wherever the pack is used.
set -euo pipefail

if [ "$#" -ne 5 ]; then
  echo "usage: $0 <region.osm.pbf> <country> <region> <admin-level> <out.sqlite>" >&2
  exit 2
fi

INPUT=$1
COUNTRY=$2
REGION=$3
ADMIN_LEVEL=$4
OUTPUT=$5
WORK=$(mktemp -d "${TMPDIR:-/tmp}/mesh-osm-boundaries-XXXXXX")
trap 'rm -rf "$WORK"' EXIT

osmium tags-filter "$INPUT" \
  'nwr/boundary=administrative' \
  --overwrite -o "$WORK/boundaries.osm.pbf"
osmium export "$WORK/boundaries.osm.pbf" \
  --overwrite -f geojson -o "$WORK/boundaries.geojson"

python3 "$(dirname "$0")/make_place_boundaries.py" "$WORK/boundaries.geojson" "$OUTPUT" \
  --name-field name \
  --admin1-field 'ISO3166-2' \
  --country "$COUNTRY" \
  --region "$REGION" \
  --admin-level "$ADMIN_LEVEL" \
  --admin-level-field admin_level \
  --kind place \
  --dataset "OpenStreetMap administrative boundaries" \
  --year "$(date +%Y)" \
  --license "ODbL-1.0" \
  --attribution "© OpenStreetMap contributors" \
  --simplify-m 5

echo "Wrote $OUTPUT (ODbL-1.0; © OpenStreetMap contributors)"

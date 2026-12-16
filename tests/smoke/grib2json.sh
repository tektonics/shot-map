#!/usr/bin/env bash
# Runs the GFS sample in tests/fixtures through the image's grib2json, with fetch.py's options (-d -n) and no
# network, then checks the JSON (check-grib2json.py).
#
#   tests/smoke/grib2json.sh [image]     # default: shot-map:dev
set -euo pipefail
cd "$(dirname "$0")/../.."
image=${1:-shot-map:dev}
out=$(mktemp)
trap 'rm -f "$out"' EXIT
docker run --rm --network none --entrypoint /app/grib2json/bin/grib2json -v "$PWD/tests/fixtures:/in:ro" \
  "$image" -d -n /in/gfs-2026121500-f003.grb2 > "$out"
python3 -I tests/smoke/check-grib2json.py "$out"

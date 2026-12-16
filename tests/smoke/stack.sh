#!/usr/bin/env bash
# Smoke test of the running stack: starts web and map-pictures (docker-compose.yml) on the test map in
# tests/fixtures, with the forecast download off, then checks that the page and the map's tiles come back, and that
# one tile looks as it should (tile-diff.py against expected/).
#
#   tests/smoke/stack.sh                                          # image shot-map:dev, port 8740
#   SMOKE_IMAGE=shot-map:smoke WEB_PORT=18740 tests/smoke/stack.sh  # beside a running Shot Map
#
# The image must be built first (docker build -t shot-map:dev .). The tiles it got, and on failure the services'
# logs, go to SMOKE_OUT (default: a new temporary folder, printed at the end).
set -euo pipefail
cd "$(dirname "$0")/../.."

export SMOKE_IMAGE=${SMOKE_IMAGE:-shot-map:dev}
export WEB_PORT=${WEB_PORT:-8740}
SMOKE_USER="$(id -u):$(id -g)"
export SMOKE_USER
SMOKE_DATA=$(mktemp -d)
export SMOKE_DATA
OUT=${SMOKE_OUT:-$(mktemp -d)}
mkdir -p "$OUT"
BASE="http://127.0.0.1:$WEB_PORT"
# Downtown Providence, Rhode Island: the test map's one detailed tile, at the size the globe asks for (map.js).
TILE=12/1235/1523
EXPECTED=tests/smoke/expected/light-12-1235-1523.png
# N.O.M.A.D.'s base style, fonts and icons, as get-maps.py downloads them, pinned to the commit tried here.
ASSETS_URL=https://raw.githubusercontent.com/Crosstalk-Solutions/project-nomad-maps/8ab9d1a778d8c5b2713204e22b1352e00a7baf36/base-assets.tar.gz
ASSETS_SHA256=93181e170120fbb32d00ee1cd00c2f79a9c771e29573023bac54f512f80be370

compose() { docker compose -p shot-map-smoke -f docker-compose.yml -f tests/smoke/compose.yml "$@"; }

finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    compose logs --no-color > "$OUT/compose.log" 2>&1 || true
    echo "--- last lines of the services' logs ($OUT/compose.log) ---"
    tail -n 40 "$OUT/compose.log" || true
  fi
  compose down -v --remove-orphans > /dev/null 2>&1 || true
  rm -rf "$SMOKE_DATA"
  echo "Tiles and logs: $OUT"
  exit "$status"
}
trap finish EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

# get <path> <file>: saves the answer, prints "<status> <content type>".
get() { curl -s -o "$2" -w '%{http_code} %{content_type}' "$BASE$1" || true; }

# until_ok <path> <seconds>: waits for a 200 (the map service takes a while to load its fonts and maps).
until_ok() {
  for _ in $(seq "$2"); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE$1" || true)" = 200 ] && return 0
    sleep 1
  done
  fail "no 200 from $1 within $2 s"
}

echo "== Test data in $SMOKE_DATA"
mkdir -p "$SMOKE_DATA/forecast" "$SMOKE_DATA/maps/pmtiles"
cp tests/fixtures/world.pmtiles tests/fixtures/providence.pmtiles "$SMOKE_DATA/maps/pmtiles/"
curl -sfL --retry 3 -o "$SMOKE_DATA/base-assets.tar.gz" "$ASSETS_URL"
echo "$ASSETS_SHA256  $SMOKE_DATA/base-assets.tar.gz" | sha256sum -c --quiet
tar -xzf "$SMOKE_DATA/base-assets.tar.gz" -C "$SMOKE_DATA/maps" --strip-components=1
rm "$SMOKE_DATA/base-assets.tar.gz"

echo "== Map settings (get-maps, which runs map-pictures.py)"
compose run --rm get-maps

echo "== Starting web ($SMOKE_IMAGE) and map-pictures on port $WEB_PORT"
compose up -d --no-build web map-pictures

echo "== The page"
until_ok / 60
read -r code type <<< "$(get / "$OUT/index.html")"
[ "$code" = 200 ] || fail "/ answered $code"
case "$type" in text/html*) ;; *) fail "/ is $type, not text/html" ;; esac
grep -q '<title>Shot Map</title>' "$OUT/index.html" || fail "/ isn't Shot Map's page"
# The page's Cesium, through its import map.
cesium=$(sed -n 's|.*"cesium": *"\([^"]*\)".*|\1|p' "$OUT/index.html")
[ -n "$cesium" ] || fail "no Cesium in the page's import map"
read -r code type <<< "$(get "$cesium" /dev/null)"
[ "$code" = 200 ] || fail "$cesium (Cesium) answered $code"
echo "OK: / and $cesium"

echo "== Map tiles through /gl/"
until_ok "/gl/styles/light/512/$TILE.png" 120
for style in light dark; do
  read -r code type <<< "$(get "/gl/styles/$style/512/$TILE.png" "$OUT/$style.png")"
  [ "$code" = 200 ] || fail "$style tile answered $code"
  [ "$type" = image/png ] || fail "$style tile is $type, not image/png"
  [ "$(head -c 8 "$OUT/$style.png" | od -An -tx1 | tr -d ' \n')" = 89504e470d0a1a0a ] || fail "$style tile isn't a PNG"
  echo "OK: /gl/styles/$style/512/$TILE.png ($(wc -c < "$OUT/$style.png") bytes)"
done

echo "== The light tile against $EXPECTED"
python3 -I tests/smoke/tile-diff.py "$EXPECTED" "$OUT/light.png" --diff "$OUT/light-diff.png"

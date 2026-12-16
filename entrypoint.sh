#!/bin/sh
# Shot Map: runs the forecast downloader in the background and the web server in front.
# Copyright 2026 Lono Collective. Licensed under Apache-2.0.
set -eu
mkdir -p /data

# Where the globe opens (START_LAT / START_LON, decimal degrees). Unset or invalid: the middle of the most
# detailed map.
# The map (the map-pictures service, tileserver-gl, in docker-compose.yml): this web server passes /gl/
# to it (MAP_PICTURES_URL, its name on the Compose network). Without it the globe still shows the weather,
# on a plain dark ground.
# The forecast download (FORECAST_DOWNLOAD=off turns it off): for a second copy that reads another's /data.
python3 -I - <<'SETTINGS'
import json, os, re
try:
    lat, lon = float(os.environ["START_LAT"]), float(os.environ["START_LON"])
    start = {"lat": round(lat, 4), "lon": round(lon, 4)} if -90 <= lat <= 90 and -180 <= lon <= 180 else None
except (KeyError, ValueError):
    start = None
with open("/srv/web/config.js", "w") as f:
    f.write("window.MAP_START = %s;\n" % json.dumps(start))
print("Opens on: " + ("%(lat)s, %(lon)s" % start if start else "the middle of the most detailed map (START_LAT, START_LON)"))
url = os.environ.get("MAP_PICTURES_URL", "http://map-pictures:8080").strip().rstrip("/")
pictures = url if re.fullmatch(r"http://[A-Za-z0-9._-]+(:[0-9]{1,5})?", url) else None
if not pictures:
    print("MAP_PICTURES_URL must look like http://name or http://name:port, so the map stays off")
# Map pictures and the map's shapes for the buildings. Docker's own name server (127.0.0.11), asked at each
# request, so the web server starts and keeps working while the map service is down or restarting. Cached for
# an hour: they change only with the maps.
with open("/etc/nginx/map.conf", "w") as f:
    if pictures:
        f.write("""location ^~ /gl/ {
    limit_except GET { deny all; }
    resolver 127.0.0.11 valid=30s ipv6=off;
    resolver_timeout 3s;
    set $map_pictures "%s";
    rewrite ^/gl/(.*)$ /$1 break;
    proxy_pass $map_pictures;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_hide_header Cache-Control;
    add_header Cache-Control "max-age=3600" always;
    proxy_connect_timeout 3s;
    proxy_read_timeout 30s;
}
""" % pictures)
    else:
        f.write("location ^~ /gl/ { return 404; }\n")
print("Map pictures: " + ("from " + pictures if pictures else "off"))
SETTINGS
if [ "${FORECAST_DOWNLOAD:-on}" = off ]; then
  echo "Forecast download: off (FORECAST_DOWNLOAD)"
else
  (
    while true; do
      python3 /app/fetch.py || true
      echo "fetcher stopped; restarting in 60 s"
      sleep 60
    done
  ) &
fi
exec nginx -g 'daemon off;'

# Shot Map: a 3D globe (Cesium) with NOAA's GFS weather forecast, OpenStreetMap's maps and 3D buildings.
# Copyright 2026 Lono Collective. Licensed under Apache-2.0.
# Built and started by docker-compose.yml, beside the map-pictures service (tileserver-gl, that draws the
# map; see map-pictures.py).

ARG GRIB2JSON_COMMIT=7fb455d745854e336a4462808aca8d791232ef84
ARG CESIUM_VERSION=1.148.1
# npm's checksum of the cesium package (registry.npmjs.org/cesium/<version>: dist.integrity).
ARG CESIUM_SHA512=Lvx3l9KRI6QiPf8E/lkL869a/JzfjOVNeTEtmaqPsOo2Z2jXKets8LrsASCP5D9NgiFa0MCKKOQYGSgbRzWN3g==

# Sources, pinned.
FROM debian:bookworm-slim AS src
ARG GRIB2JSON_COMMIT
ARG CESIUM_VERSION
ARG CESIUM_SHA512
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
RUN git clone https://github.com/cambecc/grib2json.git /grib2json && git -C /grib2json checkout "$GRIB2JSON_COMMIT"
# Cesium's ready-made build (Apache-2.0), checked against npm's checksum. The pipe in $(...) fails safe:
# if openssl fails, got is empty and never matches the checksum, so the build stops.
# hadolint ignore=DL4006
RUN curl -sfL -o /cesium.tgz "https://registry.npmjs.org/cesium/-/cesium-$CESIUM_VERSION.tgz" \
 && got=$(openssl dgst -sha512 -binary /cesium.tgz | openssl base64 -A) \
 && { [ "$got" = "$CESIUM_SHA512" ] || { echo "cesium-$CESIUM_VERSION.tgz changed: $got" >&2; exit 1; }; } \
 && mkdir /cesium-pkg && tar -xzf /cesium.tgz -C /cesium-pkg \
 && mv /cesium-pkg/package/Build/Cesium /cesium && cp /cesium-pkg/package/LICENSE.md /cesium/LICENSE.md \
 && test -s /cesium/index.js && rm -rf /cesium-pkg /cesium.tgz

# NOAA GRIB2 -> JSON converter that the forecast files are written with.
FROM maven:3.10.0-eclipse-temurin-27 AS grib2json
COPY --from=src /grib2json /src
WORKDIR /src
RUN mvn -q -B package -DskipTests \
 && mkdir /opt/grib2json \
 && tar -xzf target/grib2json-*.tar.gz -C /opt/grib2json --strip-components=1

FROM nginx:1.28-alpine
ARG CESIUM_VERSION
RUN apk add --no-cache python3 openjdk8-jre-base
ENV JAVA_HOME=/usr/lib/jvm/java-1.8-openjdk
COPY --from=grib2json /opt/grib2json /app/grib2json
# Cesium in a folder named after its version, so browsers can keep it for good.
COPY --from=src /cesium /srv/web/cesium/$CESIUM_VERSION
COPY web/ /srv/web/
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY fetch.py entrypoint.sh /app/
RUN chmod +x /app/entrypoint.sh /app/fetch.py \
 && sed -i "s|{{CESIUM}}|/cesium/$CESIUM_VERSION/|g" /srv/web/index.html \
 && ! grep -q '{{CESIUM}}' /srv/web/index.html \
 && mkdir -p /srv/web/data && ln -s /data/weather /srv/web/data/weather \
 && printf 'window.MAP_START = null;\n' > /srv/web/config.js \
 && echo 'location ^~ /gl/ { return 404; }' > /etc/nginx/map.conf \
 && nginx -t \
 && "$JAVA_HOME/bin/java" -version
VOLUME /data
EXPOSE 80
ENTRYPOINT ["/app/entrypoint.sh"]

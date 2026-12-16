#!/usr/bin/env python3
"""
Forecast downloader: keeps the newest complete NOAA GFS forecast run on disk in the
layout cambecc/earth reads, and points the "current" layer at the step for now.
Copyright 2026 Lono Collective. Licensed under Apache-2.0.

Layout under $DATA_DIR (default /data):
  runs/<YYYYMMDDHH>/weather/YYYY/MM/DD/HHMM-<layer>-gfs-1.0.json   one complete run
  runs/<YYYYMMDDHH>/weather/current/current-<layer>-gfs-1.0.json   symlinks to the step for now
  weather -> runs/<YYYYMMDDHH>/weather                              switched only when a run is complete
  staging/<YYYYMMDDHH>/...                                          a run being downloaded (resumable)
  status.json                                                      read by the status line on the map

Works without internet: the "current" pointer keeps moving through the saved forecast.
"""
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

DATA = os.environ.get("DATA_DIR", "/data")
BASE = os.environ.get("GFS_BASE", "https://noaa-gfs-bdp-pds.s3.amazonaws.com").rstrip("/")
LAST_HOUR = int(os.environ.get("GFS_LAST_HOUR", "384"))
STEP_HOURS = 3
CHECK_MINUTES = int(os.environ.get("CHECK_MINUTES", "10"))
MIN_HOURS_BETWEEN_RUNS = int(os.environ.get("MIN_HOURS_BETWEEN_RUNS", "0"))
G2J = os.environ.get("GRIB2JSON", "/app/grib2json/bin/grib2json")
UA = "shot-map/0.1"

# The GRIB files we take fields from: the index keys we download from each, and the Earth layer each GRIB
# parameter (category, number) feeds. A run is installed once its main fields are in; "extra" fields that are
# late or fail are filled in on later checks, so they never hold up the surface weather.
SOURCES = [
    {
        "file": "pgrb2", "extra": False,
        "wanted": {
            "UGRD:10 m above ground", "VGRD:10 m above ground",
            "TMP:2 m above ground", "RH:2 m above ground",
            "PRMSL:mean sea level",
            "PWAT:entire atmosphere (considered as a single layer)",
            "CWAT:entire atmosphere (considered as a single layer)",
        },
        "layers": {
            (2, 2): "wind-surface-level", (2, 3): "wind-surface-level",
            (0, 0): "temp-surface-level", (1, 1): "relative_humidity-surface-level",
            (3, 1): "mean_sea_level_pressure", (1, 3): "total_precipitable_water", (6, 6): "total_cloud_water",
        },
    },
    {   # About 1000 ft up: the layer 30-60 hPa above the ground (roughly 900-1,800 ft), from the second GRIB file.
        "file": "pgrb2b", "extra": True,
        "wanted": {"UGRD:60-30 mb above ground", "VGRD:60-30 mb above ground",
                   "TMP:60-30 mb above ground", "RH:60-30 mb above ground"},
        "layers": {
            (2, 2): "wind-agl-60_30mb", (2, 3): "wind-agl-60_30mb",
            (0, 0): "temp-agl-60_30mb", (1, 1): "relative_humidity-agl-60_30mb",
        },
    },
]
MAIN = SOURCES[0]
for _s in SOURCES:
    _s["names"] = sorted(set(_s["layers"].values()))
LAYER_NAMES = sorted({name for s in SOURCES for name in s["names"]})


def log(msg):
    print(f"{dt.datetime.now(dt.timezone.utc):%Y-%m-%d %H:%M:%SZ} {msg}", flush=True)


def utcnow():
    return dt.datetime.now(dt.timezone.utc)


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ") if t else None


def write_json_atomic(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f, separators=(",", ":"))
    os.replace(tmp, path)


def symlink_atomic(target, link):
    tmp = link + ".tmp"
    if os.path.lexists(tmp):
        os.remove(tmp)
    os.symlink(target, tmp)
    os.replace(tmp, link)


# ---- status -------------------------------------------------------------------------------

STATUS_PATH = os.path.join(DATA, "status.json")


def read_status():
    try:
        with open(STATUS_PATH) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def update_status(**changes):
    status = read_status()
    status.update(changes)
    status["updated_at"] = iso(utcnow())
    write_json_atomic(STATUS_PATH, status)


# ---- NOAA access --------------------------------------------------------------------------

def run_id(t):
    return t.strftime("%Y%m%d%H")


def run_time(rid):
    return dt.datetime.strptime(rid, "%Y%m%d%H").replace(tzinfo=dt.timezone.utc)


def grib_url(rid, fh, source=MAIN):
    t = run_time(rid)
    return f"{BASE}/gfs.{t:%Y%m%d}/{t:%H}/atmos/gfs.t{t:%H}z.{source['file']}.1p00.f{fh:03d}"


def http_get(url, byte_range=None, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    if byte_range:
        req.add_header("Range", f"bytes={byte_range}")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def run_is_complete(rid):
    """A run counts as complete once its last forecast hour's index is published."""
    try:
        http_get(grib_url(rid, LAST_HOUR) + ".idx", timeout=20)
        return True
    except urllib.error.HTTPError as e:
        if e.code in (403, 404):
            return False
        raise


def newest_complete_run():
    now = utcnow()
    cycle = now.replace(hour=now.hour - now.hour % 6, minute=0, second=0, microsecond=0)
    for back in range(8):  # up to two days of runs
        rid = run_id(cycle - dt.timedelta(hours=6 * back))
        if run_is_complete(rid):
            return rid
    return None


def download_step(rid, fh, dest, source=MAIN):
    """Fetch only the GRIB messages we need from one forecast-hour file, using its .idx byte offsets."""
    url = grib_url(rid, fh, source)
    wanted = source["wanted"]
    lines = http_get(url + ".idx").decode().strip().splitlines()
    entries = []  # (offset, key)
    for line in lines:
        parts = line.split(":")
        entries.append((int(parts[1]), f"{parts[3]}:{parts[4]}"))
    ranges = []
    for i, (offset, key) in enumerate(entries):
        if key not in wanted:
            continue
        end = entries[i + 1][0] - 1 if i + 1 < len(entries) else None
        if ranges and ranges[-1][1] is not None and ranges[-1][1] + 1 == offset:
            ranges[-1][1] = end  # merge with the previous range when contiguous
        else:
            ranges.append([offset, end])
    found = sum(1 for _, k in entries if k in wanted)
    if found != len(wanted):
        raise RuntimeError(f"{source['file']} f{fh:03d}: index lists {found} of {len(wanted)} wanted fields")
    with open(dest, "wb") as out:
        for start, end in ranges:
            out.write(http_get(url, f"{start}-{'' if end is None else end}"))


def convert_step(grb, weather_dir, source=MAIN):
    """grib2json -> one Earth file per layer, named by valid time. Returns the valid time."""
    raw = grb + ".json"
    subprocess.run([G2J, "-d", "-n", "-o", raw, grb], check=True, stdout=subprocess.DEVNULL)
    with open(raw) as f:
        records = json.load(f)
    groups = {}
    for r in records:
        h = r["header"]
        layer = source["layers"].get((h["parameterCategory"], h["parameterNumber"]))
        if layer:
            groups.setdefault(layer, []).append(r)
    if sorted(groups) != source["names"] or any(len(recs) != 2 for name, recs in groups.items() if name.startswith("wind-")):
        raise RuntimeError(f"{grb}: unexpected records {sorted(groups)}")
    h = records[0]["header"]
    ref = dt.datetime.strptime(h["refTime"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc)
    valid = ref + dt.timedelta(hours=h["forecastTime"])
    day_dir = os.path.join(weather_dir, f"{valid:%Y/%m/%d}")
    os.makedirs(day_dir, exist_ok=True)
    for layer, recs in groups.items():
        recs.sort(key=lambda r: r["header"]["parameterNumber"])  # U before V
        write_json_atomic(os.path.join(day_dir, f"{valid:%H%M}-{layer}-gfs-1.0.json"), recs)
    os.remove(raw)
    os.remove(grb)
    return valid


# ---- run lifecycle ------------------------------------------------------------------------

def installed_run():
    link = os.path.join(DATA, "weather")
    if not os.path.islink(link):
        return None
    return os.path.basename(os.path.dirname(os.readlink(link)))  # runs/<rid>/weather


def fetch_run(rid):
    hours = list(range(0, LAST_HOUR + 1, STEP_HOURS))
    stage = os.path.join(DATA, "staging", rid)
    weather = os.path.join(stage, "weather")
    done_dir = os.path.join(stage, "done")
    os.makedirs(done_dir, exist_ok=True)
    for name in os.listdir(os.path.join(DATA, "staging")):  # drop older half-finished runs
        if name != rid:
            shutil.rmtree(os.path.join(DATA, "staging", name), ignore_errors=True)
    started = time.time()
    for i, fh in enumerate(hours):
        marker = os.path.join(done_dir, f"f{fh:03d}")
        if os.path.exists(marker):
            continue
        grb = os.path.join(stage, f"f{fh:03d}.grb2")
        download_step(rid, fh, grb)
        convert_step(grb, weather)
        for source in SOURCES:
            if source["extra"]:
                fetch_extra(rid, fh, stage, weather, source)
        open(marker, "w").close()
        if i % 8 == 0 or fh == LAST_HOUR:
            update_status(downloading={"run": iso(run_time(rid)), "steps_done": len(os.listdir(done_dir)),
                                       "steps_total": len(hours)})
    write_json_atomic(os.path.join(stage, "run.json"), {
        "run": iso(run_time(rid)),
        "first_valid": iso(run_time(rid)),
        "last_valid": iso(run_time(rid) + dt.timedelta(hours=LAST_HOUR)),
        "steps": len(hours),
    })
    shutil.rmtree(done_dir)
    os.makedirs(os.path.join(DATA, "runs"), exist_ok=True)
    final = os.path.join(DATA, "runs", rid)
    if os.path.exists(final):
        shutil.rmtree(final)
    os.rename(stage, final)
    symlink_atomic(f"runs/{rid}/weather", os.path.join(DATA, "weather"))
    for name in os.listdir(os.path.join(DATA, "runs")):  # keep only the installed run
        if name != rid:
            shutil.rmtree(os.path.join(DATA, "runs", name), ignore_errors=True)
    log(f"installed run {rid} ({len(hours)} steps) in {time.time() - started:.0f} s")


def fetch_extra(rid, fh, stage, weather, source):
    """One step of an extra source's fields. A failure is logged and left for fill_extras to try again."""
    grb = os.path.join(stage, f"f{fh:03d}.{source['file']}.grb2")
    try:
        download_step(rid, fh, grb, source)
        convert_step(grb, weather, source)
        return True
    except Exception as e:
        log(f"{source['file']} f{fh:03d} of run {rid} not saved yet: {e}")
        for leftover in (grb, grb + ".json"):
            if os.path.exists(leftover):
                os.remove(leftover)
        return False


def fill_extras():
    """Fill in extra fields the installed run lacks: added since it was downloaded, or late at NOAA then."""
    rid = installed_run()
    if not rid:
        return
    run_dir = os.path.join(DATA, "runs", rid)
    weather = os.path.join(run_dir, "weather")
    filled = failed = 0
    for source in SOURCES:
        if not source["extra"]:
            continue
        for fh in range(0, LAST_HOUR + 1, STEP_HOURS):
            valid = run_time(rid) + dt.timedelta(hours=fh)
            day_dir = os.path.join(weather, f"{valid:%Y/%m/%d}")
            if all(os.path.exists(os.path.join(day_dir, f"{valid:%H%M}-{name}-gfs-1.0.json")) for name in source["names"]):
                continue
            if fetch_extra(rid, fh, run_dir, weather, source):
                filled += 1
            else:
                failed += 1
                if failed >= 3:  # NOAA hasn't got them, or no internet: try again at the next check
                    break
    if filled or failed:
        log(f"run {rid}: filled in {filled} steps of extra fields, {failed} failed")


def check_for_new_run():
    now = utcnow()
    try:
        rid = newest_complete_run()
        current = installed_run()
        if rid and rid != current:
            age_ok = (current is None or MIN_HOURS_BETWEEN_RUNS == 0 or
                      run_time(rid) - run_time(current) >= dt.timedelta(hours=MIN_HOURS_BETWEEN_RUNS))
            if age_ok:
                log(f"new run {rid} available (installed: {current}); downloading")
                fetch_run(rid)
                update_status(last_download=iso(utcnow()))
        fill_extras()
        update_status(last_check=iso(now), last_check_ok=True, last_error=None, downloading=None)
    except Exception as e:  # no internet, NOAA hiccup, disk full: keep serving what we have
        log(f"update check failed: {e}")
        update_status(last_check=iso(now), last_check_ok=False, last_error=str(e)[:300], downloading=None)


def point_current_at_now():
    rid = installed_run()
    if not rid:
        return
    weather = os.path.join(DATA, "runs", rid, "weather")
    with open(os.path.join(DATA, "runs", rid, "run.json")) as f:
        run = json.load(f)
    first = dt.datetime.strptime(run["first_valid"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    last = dt.datetime.strptime(run["last_valid"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    now = utcnow()
    step = now.replace(hour=now.hour - now.hour % STEP_HOURS, minute=0, second=0, microsecond=0)
    step = min(max(step, first), last)
    cur = os.path.join(weather, "current")
    os.makedirs(cur, exist_ok=True)
    for layer in LAYER_NAMES:
        target = f"../{step:%Y/%m/%d}/{step:%H%M}-{layer}-gfs-1.0.json"
        link = os.path.join(cur, f"current-{layer}-gfs-1.0.json")
        if layer in MAIN["names"] or os.path.exists(os.path.join(cur, target)):  # extras only once they're in
            symlink_atomic(target, link)
        elif os.path.lexists(link):  # not in at this step: no link, rather than one to an earlier step's
            os.remove(link)
    update_status(run=run["run"], first_valid=run["first_valid"], last_valid=run["last_valid"],
                  current_valid=iso(step), forecast_ran_out=now >= last + dt.timedelta(hours=STEP_HOURS))


def main():
    os.makedirs(os.path.join(DATA, "staging"), exist_ok=True)
    log(f"Forecast downloader starting (source {BASE}, check every {CHECK_MINUTES} min)")
    once = "--once" in sys.argv
    while True:
        check_for_new_run()
        try:
            point_current_at_now()
        except Exception as e:
            log(f"could not update the current layer: {e}")
        if once:
            return
        time.sleep(CHECK_MINUTES * 60)


if __name__ == "__main__":
    main()

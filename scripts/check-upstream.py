#!/usr/bin/env python3
"""Checks that the outside sources Shot Map downloads from still work. Run nightly by
.github/workflows/upstream.yml: pull-request checks never see these break.
Copyright 2026 Lono Collective. Licensed under Apache-2.0.

It takes every URL, key and pin from fetch.py, get-maps.py and the Dockerfile, and calls their own functions
where it can, so it checks exactly what they use:

  gfs          NOAA's GFS mirror has a complete run; the first and last steps of each GRIB file have the fields
               fetch.py wants (fetch.download_step, about 1 MB)
  protomaps    Protomaps' builds.json answers and its newest planet build answers a range request (7 bytes)
  nomad        N.O.M.A.D.'s map list parses and every state file in it answers a HEAD request
  base-assets  N.O.M.A.D.'s base style, fonts and icons answer a range request (2 bytes)
  pmtiles      the pinned pmtiles tool still matches its sha256, for each architecture (get_maps.pmtiles_tool,
               about 17 MB each)
  cesium       Cesium's npm tarball still matches the Dockerfile's sha512 (about 25 MB)
  grib2json    the Dockerfile's grib2json commit is still in the repository (a clone without files)

    python3 -I scripts/check-upstream.py                 # every check
    python3 -I scripts/check-upstream.py gfs cesium      # some of them
    python3 -I scripts/check-upstream.py --tries 1       # no retries

Every check runs, each tried up to 3 times (30 s apart) against brief outages; exits 1 if any failed.
"""
import base64
import contextlib
import datetime as dt
import hashlib
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request
from unittest import mock

sys.dont_write_bytecode = True  # importing fetch.py and get-maps.py leaves no __pycache__ beside them
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RETRY_SECONDS = 30


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, file))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fetch = load("fetch", "fetch.py")
get_maps = load("get_maps", "get-maps.py")
with open(os.path.join(ROOT, "Dockerfile")) as _f:
    DOCKERFILE = _f.read()
DOCKER_ARGS = dict(re.findall(r"^ARG (\w+)=(\S+)$", DOCKERFILE, re.M))


class Failed(Exception):
    pass


def describe(e):
    """A failure in one line, with the URL when there is one."""
    if isinstance(e, Failed):
        return str(e)
    if isinstance(e, urllib.error.HTTPError):
        return f"{e.url}: HTTP {e.code} {e.reason}"
    return "".join(traceback.format_exception_only(e)).strip()


def request(url, method="GET", byte_range=None):
    req = urllib.request.Request(url, method=method, headers={"User-Agent": fetch.UA})
    if byte_range:
        req.add_header("Range", f"bytes={byte_range}")
    try:
        return urllib.request.urlopen(req, timeout=60)
    except urllib.error.HTTPError:
        raise  # carries its URL
    except urllib.error.URLError as e:  # no answer at all: DNS, TLS, refused, timed out
        raise Failed(f"{url}: {e.reason}") from None


def first_bytes(url, n):
    """The first n bytes of url, by a range request. Reads no more than n even if the server ignores the range."""
    with request(url, byte_range=f"0-{n - 1}") as r:
        if r.status != 206:
            raise Failed(f"{url}: HTTP {r.status} to a range request, not 206")
        return r.read(n)


def dockerfile_url(var):
    """The https URL in the Dockerfile that uses $var, with the ARG's value put in."""
    m = re.search(r"(https://[^\s\"']*\$" + var + r"\b[^\s\"']*)", DOCKERFILE)
    if not m:
        raise Failed(f"no https URL with ${var} in the Dockerfile; update this check")
    return m[1].replace(f"${var}", docker_arg(var))


def docker_arg(name):
    if name not in DOCKER_ARGS:
        raise Failed(f"no ARG {name}=... in the Dockerfile; update this check")
    return DOCKER_ARGS[name]


# ---- the checks: each returns what it saw, or raises ------------------------------------------

def check_gfs():
    try:
        rid = fetch.newest_complete_run()
        if not rid:
            raise Failed(f"no complete run at {fetch.BASE} in the last two days (fetch.newest_complete_run)")
        age = (fetch.utcnow() - fetch.run_time(rid)) / dt.timedelta(hours=1)
        hours = list(range(0, fetch.LAST_HOUR + 1, fetch.STEP_HOURS))
        size = 0
        with tempfile.TemporaryDirectory() as tmp:
            for source in fetch.SOURCES:
                for fh in (hours[0], hours[-1]):
                    dest = os.path.join(tmp, f"{source['file']}.f{fh:03d}")
                    try:
                        fetch.download_step(rid, fh, dest, source)  # the .idx, then only the wanted fields
                    except RuntimeError as e:  # a wanted field isn't in the index: name it
                        idx = fetch.http_get(fetch.grib_url(rid, fh, source) + ".idx").decode()
                        keys = {":".join(line.split(":")[3:5]) for line in idx.splitlines()}
                        missing = "; ".join(sorted(source["wanted"] - keys))
                        raise Failed(f"run {rid}, {e}; missing: {missing}") from None
                    with open(dest, "rb") as f:
                        if f.read(4) != b"GRIB":
                            raise Failed(f"run {rid}, {source['file']} f{fh:03d}: the download isn't GRIB")
                    size += os.path.getsize(dest)
    except urllib.error.HTTPError:
        raise  # carries its URL
    except urllib.error.URLError as e:  # no answer at all
        raise Failed(f"{fetch.BASE}: {e.reason}") from None
    files = ", ".join(s["file"] for s in fetch.SOURCES)
    return (f"run {rid} ({age:.0f} h old): every wanted field of {files} at f{hours[0]:03d} and "
            f"f{hours[-1]:03d} ({size / 1e6:.1f} MB)")


def check_protomaps():
    with request(get_maps.PROTOMAPS_BUILDS) as r:
        try:
            key = max(b["key"] for b in json.load(r))  # as get_maps.get_world picks it
        except (ValueError, KeyError, TypeError) as e:
            raise Failed(f"{get_maps.PROTOMAPS_BUILDS} isn't the list of builds get-maps reads: {e!r}") from None
    url = f"{get_maps.PROTOMAPS_BUILD_BASE}/{key}"
    if first_bytes(url, 7) != b"PMTiles":
        raise Failed(f"{url} isn't a map file (PMTiles)")
    return f"newest build {key} answers"


def check_nomad():
    try:
        known = get_maps.states()
    except SystemExit as e:  # states() exits with its own message
        raise Failed(str(e)) from None
    if not known:
        raise Failed(f"{get_maps.LIST_URL} lists no maps")
    broken = []
    for sid, res in sorted(known.items()):
        try:
            with request(res["url"], method="HEAD") as r:  # HEAD: no body, so no bandwidth for N.O.M.A.D.
                if not int(r.headers.get("Content-Length") or 0):
                    broken.append(f"{sid}: {res['url']}: empty")
        except (OSError, Failed) as e:
            broken.append(f"{sid}: {describe(e)}")
    if broken:
        raise Failed(f"{len(broken)} of {len(known)} state files don't answer: " + "; ".join(broken))
    return f"{len(known)} state files answer"


def check_base_assets():
    if first_bytes(get_maps.BASE_ASSETS_URL, 2) != b"\x1f\x8b":
        raise Failed(f"{get_maps.BASE_ASSETS_URL} isn't gzip")
    return "answers"


def check_pmtiles():
    seen = []
    for arch in sorted(get_maps.PMTILES_SHA256):
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(get_maps, "MAPS", tmp), \
                mock.patch.object(get_maps.platform, "machine", return_value=arch), \
                contextlib.redirect_stdout(io.StringIO()):  # the download's progress lines
            try:
                get_maps.pmtiles_tool()  # downloads, checks the sha256, unpacks
            except SystemExit as e:  # download() exits with its own message
                raise Failed(f"{arch}: {e}") from None
            except RuntimeError as e:
                raise Failed(f"{arch}: {e}") from None
        seen.append(arch)
    return f"v{get_maps.PMTILES_VERSION} matches for {', '.join(seen)}"


def check_cesium():
    url = dockerfile_url("CESIUM_VERSION")
    want = docker_arg("CESIUM_SHA512")
    sha, size = hashlib.sha512(), 0
    with request(url) as r:
        while chunk := r.read(1 << 20):
            sha.update(chunk)
            size += len(chunk)
    got = base64.b64encode(sha.digest()).decode()
    if got != want:
        raise Failed(f"{url} changed: sha512 {got}, the Dockerfile pins {want}")
    return f"{url.rsplit('/', 1)[1]} matches ({size / 1e6:.0f} MB)"


def check_grib2json():
    commit = docker_arg("GRIB2JSON_COMMIT")
    m = re.search(r"git clone (https://\S+)", DOCKERFILE)
    if not m:
        raise Failed("no `git clone https://...` in the Dockerfile; update this check")
    url = m[1]
    with tempfile.TemporaryDirectory() as tmp:
        # Every commit on every branch and tag, as the Dockerfile's clone gets them, but no files.
        run = subprocess.run(["git", "clone", "--quiet", "--bare", "--filter=tree:0", url, tmp],
                             capture_output=True, text=True, timeout=300,
                             env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})  # a gone repo asks for a login
        if run.returncode:
            raise Failed(f"git clone {url}: {' '.join(run.stderr.split())}")
        if subprocess.run(["git", "-C", tmp, "cat-file", "-e", f"{commit}^{{commit}}"],
                          capture_output=True).returncode:
            raise Failed(f"commit {commit} is no longer on any branch or tag of {url}")
    return f"commit {commit[:12]} is in {url}"


CHECKS = {
    "gfs": (check_gfs, "fetch.py can't get new forecasts"),
    "protomaps": (check_protomaps, "get-maps can't make the world map"),
    "nomad": (check_nomad, "get-maps can't list or download states"),
    "base-assets": (check_base_assets, "get-maps can't download the base style, fonts and icons"),
    "pmtiles": (check_pmtiles, "get-maps can't install the pmtiles tool, so no world map"),
    "cesium": (check_cesium, "the web image doesn't build"),
    "grib2json": (check_grib2json, "the web image doesn't build"),
}


def main():
    args = sys.argv[1:]
    if args[:1] in (["-h"], ["--help"]):
        print(__doc__)
        return
    tries = 3
    if "--tries" in args:
        i = args.index("--tries")
        tries = int(args[i + 1])
        del args[i:i + 2]
    unknown = [a for a in args if a not in CHECKS]
    if unknown:
        sys.exit(f"Unknown check: {', '.join(unknown)}. Checks: {', '.join(CHECKS)}")
    failed = []
    for name in args or CHECKS:
        check, breaks = CHECKS[name]
        for attempt in range(1, tries + 1):
            started = time.time()
            try:
                print(f"ok    {name}: {check()} ({time.time() - started:.0f} s)", flush=True)
                break
            except Exception as e:
                msg = describe(e)
                if attempt < tries:
                    print(f"retry {name} ({attempt}/{tries}) in {RETRY_SECONDS} s: {msg}", flush=True)
                    time.sleep(RETRY_SECONDS)
                    continue
                print(f"FAIL  {name}: {msg}\n      If it stays broken: {breaks}.", flush=True)
                if os.environ.get("GITHUB_ACTIONS"):  # an annotation on the run's page
                    text = f"{msg} ({breaks})".replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
                    print(f"::error title=Upstream check failed ({name})::{text}", flush=True)
                failed.append(name)
    if failed:
        sys.exit(f"\n{len(failed)} upstream check(s) failed: {', '.join(failed)}")
    print("\nEvery upstream source works.")


if __name__ == "__main__":
    main()

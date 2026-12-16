"""fetch.py: which run it takes, when it switches to it, where the "current" links point, and status.json.

NOAA is faked at fetch.py's one network call (http_get) and grib2json (Java) at subprocess.run; everything in
between (reading the index, downloading byte ranges, writing Earth's files, installing the run) runs for real.
"""
import datetime as dt
import io
import json
import os
import re
import subprocess
import urllib.error
from pathlib import Path

import pytest

UTC = dt.timezone.utc
LAST_HOUR = 9  # four steps (f000, f003, f006, f009) instead of GFS's 129
STEPS = LAST_HOUR // 3 + 1
ISO = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")  # what status.js reads with Date.parse


def at(text):
    return dt.datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=UTC)


class FakeGFS:
    """NOAA's GFS bucket and grib2json, as fetch.py uses them, and the clock.

    available[run id] is the last forecast hour of that run published so far: later hours are 404s, as on the
    real bucket. unreachable holds (run id, hour, file) whose GRIB download drops. on_convert(run id, hour,
    file) is called as grib2json runs."""
    URL = re.compile(r"/gfs\.(\d{8})/(\d\d)/atmos/gfs\.t\d\dz\.(pgrb2b?)\.1p00\.f(\d{3})(\.idx)?$")
    OTHER_FIELDS = ["HGT:surface", "TMP:surface", "SNOD:surface"]  # in the index, not wanted

    def __init__(self, fetch):
        self.fetch = fetch
        self.now = at("2026-12-16 14:20")
        self.available = {}
        self.unreachable = set()
        self.downloaded = []  # (run id, hour, file) of each byte range of a GRIB file downloaded
        self.on_convert = lambda rid, fh, file: None

    def source(self, file):
        return next(s for s in self.fetch.SOURCES if s["file"] == file)

    def http_get(self, url, byte_range=None, timeout=60):
        m = self.URL.search(url)
        assert m, f"not a GFS URL: {url}"
        rid, file, fh, is_index = m[1] + m[2], m[3], int(m[4]), bool(m[5])
        if fh > self.available.get(rid, -1):
            # Closed: fetch.py reads only its code, and an open one would leave a file for the garbage
            # collector, whose ResourceWarning (an error here: pytest.ini) would fail whichever test it lands in.
            error = urllib.error.HTTPError(url, 404, "Not Found", None, io.BytesIO())
            error.close()
            raise error
        wanted = sorted(self.source(file)["wanted"])
        keys = self.OTHER_FIELDS[:1] + wanted[:2] + self.OTHER_FIELDS[1:] + wanted[2:]  # some apart, some together
        if is_index:
            return "".join(f"{n + 1}:{n * 1000}:d={rid}:{key}:anl:\n" for n, key in enumerate(keys)).encode()
        if (rid, fh, file) in self.unreachable:
            raise urllib.error.URLError("Connection reset by peer")
        self.downloaded.append((rid, fh, file))
        start, end = byte_range.split("-")
        return b"G" * ((int(end) if end else int(start) + 999) - int(start) + 1)

    def grib2json(self, args, **kwargs):
        """grib2json -d -n -o <raw> <grb>: one record per field of the file's GRIB parameters."""
        assert args[0] == self.fetch.G2J and args[3] == "-o"
        raw, grb = args[4], args[5]
        assert os.path.getsize(grb) > 0
        rid = os.path.basename(os.path.dirname(grb))  # staging/<run id>/ or runs/<run id>/
        m = re.fullmatch(r"f(\d{3})(?:\.(pgrb2b))?\.grb2", os.path.basename(grb))
        fh, file = int(m[1]), m[2] or "pgrb2"
        self.on_convert(rid, fh, file)
        ref = self.fetch.run_time(rid)
        records = [{"header": {"parameterCategory": cat, "parameterNumber": num, "forecastTime": fh,
                               "refTime": f"{ref:%Y-%m-%dT%H:%M:%S}.000Z"}, "data": [float(fh)]}
                   for cat, num in self.source(file)["layers"]]
        Path(raw).write_text(json.dumps(records))
        return subprocess.CompletedProcess(args, 0)

    def publish(self, rid, last_hour=LAST_HOUR):
        self.available[rid] = last_hour


@pytest.fixture
def gfs(load_script, monkeypatch, tmp_path):
    fetch = load_script("fetch.py", DATA_DIR=tmp_path, GFS_LAST_HOUR=LAST_HOUR, MIN_HOURS_BETWEEN_RUNS=0)
    fake = FakeGFS(fetch)
    monkeypatch.setattr(fetch, "http_get", fake.http_get)
    monkeypatch.setattr(fetch.subprocess, "run", fake.grib2json)
    monkeypatch.setattr(fetch, "utcnow", lambda: fake.now)
    fake.data = tmp_path
    return fake


def install(gfs, rid):
    gfs.publish(rid)
    gfs.fetch.fetch_run(rid)


def status(gfs):
    return json.loads((gfs.data / "status.json").read_text())


# ---- which run ---------------------------------------------------------------------------------------------------

def test_newest_complete_run_is_chosen(gfs):
    gfs.now = at("2026-12-16 14:20")  # the 12Z run is the newest that could exist
    gfs.publish("2026121612", last_hour=3)  # still coming out
    gfs.publish("2026121606")
    gfs.publish("2026121600")
    assert gfs.fetch.newest_complete_run() == "2026121606"
    gfs.publish("2026121612")
    assert gfs.fetch.newest_complete_run() == "2026121612"


def test_no_complete_run_in_two_days_is_none(gfs):
    gfs.publish("2026121412")  # complete, but older than the two days fetch.py looks back
    assert gfs.fetch.newest_complete_run() is None


# ---- switching runs --------------------------------------------------------------------------------------------

def test_switches_only_after_all_steps_are_in(gfs):
    fetch, data = gfs.fetch, gfs.data
    install(gfs, "2026121600")
    assert os.readlink(data / "weather") == "runs/2026121600/weather"

    gfs.publish("2026121606")
    gfs.unreachable.add(("2026121606", 6, "pgrb2"))  # the connection drops at the third step
    with pytest.raises(urllib.error.URLError):
        fetch.fetch_run("2026121606")
    assert fetch.installed_run() == "2026121600"  # still serving the old run, whole
    assert os.readlink(data / "weather") == "runs/2026121600/weather"
    assert sorted(os.listdir(data / "runs")) == ["2026121600"]
    assert sorted(os.listdir(data / "staging" / "2026121606" / "done")) == ["f000", "f003"]

    gfs.unreachable.clear()
    gfs.downloaded.clear()
    fetch.fetch_run("2026121606")
    # Picks up where it stopped, then switches, and keeps only the new run.
    assert sorted({fh for rid, fh, file in gfs.downloaded if file == "pgrb2"}) == [6, 9]
    assert os.readlink(data / "weather") == "runs/2026121606/weather"
    assert sorted(os.listdir(data / "runs")) == ["2026121606"]
    assert os.listdir(data / "staging") == []
    weather = data / "runs" / "2026121606" / "weather" / "2026" / "12" / "16"
    for hhmm in ("0600", "0900", "1200", "1500"):
        for layer in fetch.LAYER_NAMES:
            assert (weather / f"{hhmm}-{layer}-gfs-1.0.json").is_file(), (hhmm, layer)
    assert json.loads((data / "runs" / "2026121606" / "run.json").read_text()) == {
        "run": "2026-12-16T06:00:00Z", "first_valid": "2026-12-16T06:00:00Z",
        "last_valid": "2026-12-16T15:00:00Z", "steps": STEPS}


def test_late_extra_fields_dont_hold_up_the_switch(gfs):
    gfs.unreachable.add(("2026121606", 9, "pgrb2b"))  # 1000 ft fields of the last step not out yet
    install(gfs, "2026121606")
    assert gfs.fetch.installed_run() == "2026121606"
    day = gfs.data / "runs" / "2026121606" / "weather" / "2026" / "12" / "16"
    assert not (day / "1500-wind-agl-60_30mb-gfs-1.0.json").exists()
    gfs.unreachable.clear()
    gfs.fetch.fill_extras()  # filled in at a later check
    assert (day / "1500-wind-agl-60_30mb-gfs-1.0.json").is_file()


# ---- the "current" links -----------------------------------------------------------------------------------------

@pytest.mark.parametrize("now, step", [
    ("2026-12-16 12:00", "1200"),
    ("2026-12-16 14:59", "1200"),   # the step that started last, not the nearest
    ("2026-12-16 15:00", "1500"),
    ("2026-12-16 03:10", "0600"),   # before the run's first step: its first
    ("2026-12-17 09:00", "1500"),   # after its last: its last
])
def test_current_links_point_at_the_step_for_now(gfs, now, step):
    install(gfs, "2026121606")
    gfs.now = at(now)
    gfs.fetch.point_current_at_now()
    current = gfs.data / "weather" / "current"
    for layer in gfs.fetch.LAYER_NAMES:
        link = current / f"current-{layer}-gfs-1.0.json"
        assert os.readlink(link) == f"../2026/12/16/{step}-{layer}-gfs-1.0.json"
        assert link.resolve().is_file()  # through data/weather, to the run's file


def test_current_link_of_an_extra_field_waits_until_it_is_in(gfs):
    gfs.unreachable.add(("2026121606", 6, "pgrb2b"))  # 1000 ft fields of 12Z missing
    install(gfs, "2026121606")
    gfs.now = at("2026-12-16 13:00")
    gfs.fetch.point_current_at_now()
    current = gfs.data / "weather" / "current"
    assert os.readlink(current / "current-wind-surface-level-gfs-1.0.json") == \
        "../2026/12/16/1200-wind-surface-level-gfs-1.0.json"
    assert not os.path.lexists(current / "current-wind-agl-60_30mb-gfs-1.0.json")  # no link to nothing


# ---- status.json -------------------------------------------------------------------------------------------------

def test_status_after_a_good_check(gfs):
    gfs.publish("2026121606")
    seen = []
    gfs.on_convert = lambda rid, fh, file: seen.append(status(gfs).get("downloading")) if fh == 3 else None
    gfs.now = at("2026-12-16 13:00")
    gfs.fetch.check_for_new_run()
    gfs.fetch.point_current_at_now()
    # While downloading, the first step's progress (status.js shows "1 of 4 steps").
    assert seen[0] == {"run": "2026-12-16T06:00:00Z", "steps_done": 1, "steps_total": STEPS}
    s = status(gfs)
    assert s == {
        "run": "2026-12-16T06:00:00Z",
        "first_valid": "2026-12-16T06:00:00Z",
        "last_valid": "2026-12-16T15:00:00Z",
        "current_valid": "2026-12-16T12:00:00Z",
        "forecast_ran_out": False,
        "last_check": "2026-12-16T13:00:00Z",
        "last_check_ok": True,
        "last_error": None,
        "last_download": "2026-12-16T13:00:00Z",
        "downloading": None,
        "updated_at": "2026-12-16T13:00:00Z",
    }


def test_status_when_noaa_cant_be_reached(gfs):
    install(gfs, "2026121606")
    gfs.now = at("2026-12-16 19:00")

    def offline(url, byte_range=None, timeout=60):
        raise urllib.error.URLError("Temporary failure in name resolution")
    gfs.fetch.http_get = offline
    gfs.fetch.check_for_new_run()
    gfs.fetch.point_current_at_now()
    s = status(gfs)
    assert s["last_check_ok"] is False
    assert "Temporary failure in name resolution" in s["last_error"]
    assert s["downloading"] is None
    # Still serving the run it has, at its last step, and saying it has run out.
    assert s["run"] == "2026-12-16T06:00:00Z" and s["current_valid"] == "2026-12-16T15:00:00Z"
    assert s["forecast_ran_out"] is True
    for key in ("run", "first_valid", "last_valid", "current_valid", "last_check", "updated_at"):
        assert ISO.match(s[key]), (key, s[key])


def test_current_link_of_an_extra_field_never_points_at_another_step(gfs):
    fetch = gfs.fetch
    extras = [name for name in fetch.LAYER_NAMES if name not in fetch.MAIN["names"]]
    gfs.unreachable.add(("2026121606", 9, "pgrb2b"))  # 1000 ft fields of 15Z missing; 12Z's are in
    install(gfs, "2026121606")
    current = gfs.data / "weather" / "current"
    gfs.now = at("2026-12-16 14:00")
    fetch.point_current_at_now()
    for name in extras:
        assert os.readlink(current / f"current-{name}-gfs-1.0.json") == f"../2026/12/16/1200-{name}-gfs-1.0.json"

    gfs.now = at("2026-12-16 15:00")  # the clock moves on to the step without them
    fetch.point_current_at_now()
    assert os.readlink(current / "current-wind-surface-level-gfs-1.0.json") == \
        "../2026/12/16/1500-wind-surface-level-gfs-1.0.json"
    for name in extras:  # no link, rather than 12Z's weather as "current"
        assert not os.path.lexists(current / f"current-{name}-gfs-1.0.json"), name

    gfs.unreachable.clear()
    fetch.fill_extras()  # filled in at a later check
    fetch.point_current_at_now()
    for name in extras:
        assert os.readlink(current / f"current-{name}-gfs-1.0.json") == f"../2026/12/16/1500-{name}-gfs-1.0.json"

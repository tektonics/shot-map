"""get-maps.py: replacing a state's older month, the world map, and the PMTiles check. The network is faked: no
test downloads anything."""
import io
import json
import subprocess
import sys
import urllib.error
from pathlib import Path

import pytest

PMTILES = b"PMTiles\x03" + bytes(120)  # a PMTiles v3 file starts with these 7 bytes
NOT_A_MAP = b"<html><body>Rate limit exceeded</body></html>"
BUILDS = [{"key": "20251201.pmtiles"}, {"key": "20251215.pmtiles"}, {"key": "20251130.pmtiles"}]


class FakeResponse(io.BytesIO):
    """What urllib.request.urlopen returns, as get-maps.py uses it."""
    def __init__(self, body):
        super().__init__(body)
        self.headers = {"Content-Length": str(len(body))}


@pytest.fixture
def gm(load_script, tmp_path, monkeypatch):
    """get-maps.py with its data folder in tmp_path, and its downloads served from gm.web: {url: bytes, or an
    exception to raise}. A URL not in it fails the test."""
    module = load_script("get-maps.py", DATA_DIR=tmp_path)
    module.web = {}

    def get(url, timeout=60):
        assert url in module.web, f"unexpected download: {url}"
        answer = module.web[url]
        if isinstance(answer, Exception):
            raise answer
        return FakeResponse(answer)
    monkeypatch.setattr(module, "get", get)
    return module


def pmtiles_dir(gm, *files):
    folder = Path(gm.MAPS) / "pmtiles"
    folder.mkdir(parents=True, exist_ok=True)
    for name in files:
        (folder / name).write_bytes(PMTILES)
    return folder


def state(sid, month):
    return {"id": sid, "title": sid.replace("_", " ").title(),
            "url": f"https://maps.example.test/pmtiles/{sid}_{month}.pmtiles", "size_mb": 1}


def tampered_pmtiles_tool(gm, monkeypatch):
    """The pmtiles tool's download, answered with something that isn't the pinned release."""
    monkeypatch.setattr(gm.platform, "machine", lambda: "x86_64")
    name = f"go-pmtiles_{gm.PMTILES_VERSION}_Linux_x86_64.tar.gz"
    gm.web[f"https://github.com/protomaps/go-pmtiles/releases/download/v{gm.PMTILES_VERSION}/{name}"] = b"tampered"


# ---- state maps --------------------------------------------------------------------------------------------------

def test_newer_month_replaces_only_that_states_older_month(gm):
    folder = pmtiles_dir(gm, "virginia_2025-11.pmtiles", "west_virginia_2025-11.pmtiles", "world.pmtiles")
    new = state("virginia", "2025-12")
    gm.web[new["url"]] = PMTILES
    gm.get_state(new)
    assert sorted(p.name for p in folder.iterdir()) == [
        "virginia_2025-12.pmtiles", "west_virginia_2025-11.pmtiles", "world.pmtiles"]
    assert (folder / "virginia_2025-12.pmtiles").read_bytes() == PMTILES


def test_download_that_isnt_a_map_is_removed_and_the_old_month_kept(gm):
    folder = pmtiles_dir(gm, "virginia_2025-11.pmtiles")
    new = state("virginia", "2025-12")
    gm.web[new["url"]] = NOT_A_MAP
    with pytest.raises(SystemExit, match="isn't a map file"):
        gm.get_state(new)
    assert sorted(p.name for p in folder.iterdir()) == ["virginia_2025-11.pmtiles"]


# ---- the world map ---------------------------------------------------------------------------------------------

@pytest.fixture
def extract(gm, monkeypatch):
    """Fakes Protomaps' pmtiles tool: `pmtiles extract` writes extract.output (bytes, or an exception to raise).
    extract.real_tool is get-maps.py's own pmtiles_tool, for the test of its checksum."""
    real_tool = gm.pmtiles_tool
    monkeypatch.setattr(gm, "pmtiles_tool", lambda: "/opt/pmtiles")
    gm.web[gm.PROTOMAPS_BUILDS] = json.dumps(BUILDS).encode()

    def run(args, **kwargs):
        run.calls.append(args)
        assert args[1] == "extract"
        if isinstance(run.output, Exception):
            raise run.output
        with open(args[3], "wb") as f:
            f.write(run.output)
        return subprocess.CompletedProcess(args, 0)
    run.output, run.calls, run.real_tool = PMTILES, [], real_tool
    monkeypatch.setattr(gm.subprocess, "run", run)
    return run


def test_world_map_is_cut_from_the_newest_planet_build(gm, extract):
    gm.get_world()
    assert (pmtiles_dir(gm) / "world.pmtiles").read_bytes() == PMTILES
    [args] = extract.calls
    assert args[:3] == ["/opt/pmtiles", "extract", "https://build.protomaps.com/20251215.pmtiles"]
    assert "--maxzoom=5" in args
    gm.get_world()  # already here: not made again
    assert len(extract.calls) == 1


# Each way the world map can fail: (how to make it fail, what the warning says about it).
FAILURES = {
    "no internet": (
        lambda gm, extract, mp: gm.web.update({gm.PROTOMAPS_BUILDS: urllib.error.URLError("offline")}),
        "offline"),
    "build list isn't JSON": (
        lambda gm, extract, mp: gm.web.update({gm.PROTOMAPS_BUILDS: b"<html>"}),
        "Expecting value"),
    "pmtiles tool isn't the pinned release": (
        lambda gm, extract, mp: (mp.setattr(gm, "pmtiles_tool", extract.real_tool), tampered_pmtiles_tool(gm, mp)),
        "changed (sha256"),
    "pmtiles extract fails": (
        lambda gm, extract, mp: setattr(extract, "output", subprocess.CalledProcessError(1, ["pmtiles", "extract"])),
        "returned non-zero exit status 1"),
    "result isn't a map": (
        lambda gm, extract, mp: setattr(extract, "output", NOT_A_MAP),
        "isn't a map file"),
}


@pytest.mark.parametrize("failure", FAILURES)
def test_world_map_that_fails_only_warns(gm, extract, monkeypatch, capsys, failure):
    make_it_fail, reason = FAILURES[failure]
    make_it_fail(gm, extract, monkeypatch)
    gm.get_world()  # no exception, no exit
    [warning] = capsys.readouterr().err.splitlines()
    assert warning.startswith("World map: couldn't make it") and reason in warning, warning
    assert list(pmtiles_dir(gm).iterdir()) == []  # no world.pmtiles, no world.pmtiles.part


def test_pmtiles_tool_that_isnt_the_pinned_release_is_removed(gm, monkeypatch):
    tampered_pmtiles_tool(gm, monkeypatch)
    with pytest.raises(RuntimeError, match="changed"):
        gm.pmtiles_tool()
    assert list((Path(gm.MAPS) / f".pmtiles-{gm.PMTILES_VERSION}").iterdir()) == []


def test_states_still_download_when_the_world_map_fails(gm, monkeypatch, capsys, tmp_path):
    """The whole run, as `docker compose run --rm get-maps oklahoma` does it, with Protomaps unreachable."""
    maps = tmp_path / "maps"
    (maps / "basemaps-assets").mkdir(parents=True)  # base assets already here: not downloaded
    (maps / "nomad-base-styles.json").write_text(json.dumps({"version": 8, "layers": [
        {"id": "earth", "type": "fill", "source": "protomaps", "paint": {"fill-color": "#e2dfda"}}]}))
    oklahoma = state("oklahoma", "2025-12")
    gm.web[gm.LIST_URL] = json.dumps({"collections": [{"resources": [oklahoma]}]}).encode()
    gm.web[gm.PROTOMAPS_BUILDS] = urllib.error.URLError("offline")
    gm.web[oklahoma["url"]] = PMTILES
    monkeypatch.setattr(sys, "argv", ["get-maps.py", "oklahoma"])
    gm.main()  # map-pictures.py runs for real, as get-maps.py starts it
    out = capsys.readouterr()
    assert "World map: couldn't make it" in out.err
    assert "Map settings written" in out.out
    config = json.loads((tmp_path / "map-pictures" / "config.json").read_text())
    assert config["data"] == {"oklahoma": {"pmtiles": "oklahoma_2025-12.pmtiles"}}

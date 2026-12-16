"""map-pictures.py: which maps it serves, in which order, and the settings it writes for tileserver-gl."""
import json
import re
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]

# A small stand-in for N.O.M.A.D.'s base style (nomad-base-styles.json, downloaded by get-maps.py): one layer
# with no source, and layers drawn from each map. Its colours are in map-dark-colors.json.
BASE_STYLE = {
    "version": 8,
    "layers": [
        {"id": "background", "type": "background", "paint": {"background-color": "#cccccc"}},
        {"id": "earth", "type": "fill", "source": "protomaps", "source-layer": "earth",
         "paint": {"fill-color": "#e2dfda"}},
        {"id": "landcover", "type": "fill", "source": "protomaps", "source-layer": "landcover",
         "paint": {"fill-color": ["match", ["get", "kind"], "grassland", "rgba(210, 239, 207, 1)",
                                  "rgba(255, 255, 255, 1)"]}},
    ],
}


@pytest.fixture
def mp(load_script):
    return load_script("map-pictures.py")


def add_maps(maps_dir, *names):
    pmtiles = maps_dir / "pmtiles"
    pmtiles.mkdir(parents=True, exist_ok=True)
    for name in names:
        (pmtiles / name).write_bytes(b"PMTiles")
    return maps_dir


def run_main(mp, monkeypatch, capsys, folder, maps_dir):
    (maps_dir / "nomad-base-styles.json").write_text(json.dumps(BASE_STYLE))
    monkeypatch.setattr(sys, "argv", ["map-pictures.py", str(folder), "--maps", str(maps_dir)])
    mp.main()
    return capsys.readouterr().out.strip()


# ---- draw order --------------------------------------------------------------------------------------------

def test_world_map_comes_first_then_states_by_name(mp, tmp_path):
    # alabama sorts before world and wyoming after it: the world goes first anyway.
    maps = add_maps(tmp_path, "wyoming_2025-12.pmtiles", "alabama_2025-12.pmtiles", "world.pmtiles",
                    "texas_2025-12.pmtiles")
    assert list(mp.find_maps(maps)) == ["world", "alabama", "texas", "wyoming"]


def test_world_layers_are_drawn_under_every_state(mp, monkeypatch, capsys, tmp_path):
    """The style's layer order is the draw order: every world layer before any state's, so the states draw over
    it (drawn later, the world's land would cover the states' streets)."""
    maps = add_maps(tmp_path / "maps", "alabama_2025-12.pmtiles", "world.pmtiles", "wyoming_2025-12.pmtiles")
    folder = tmp_path / "map-pictures"
    run_main(mp, monkeypatch, capsys, folder, maps)
    for style in ("light", "dark"):
        layers = json.loads((folder / "styles" / f"{style}.json").read_text())["layers"]
        sources = [layer["source"] for layer in layers if "source" in layer]
        assert set(sources) == {"world", "alabama", "wyoming"}
        last_world = max(i for i, s in enumerate(sources) if s == "world")
        first_state = min(i for i, s in enumerate(sources) if s != "world")
        assert last_world < first_state, f"{style}.json draws a state under the world: {sources}"


# ---- which file of each map ----------------------------------------------------------------------------------

def test_newest_month_of_a_map_wins(mp, tmp_path):
    maps = add_maps(tmp_path, "rhode_island_2025-11.pmtiles", "rhode_island_2026-01.pmtiles",
                    "rhode_island_2025-12.pmtiles", "texas_2026-02.pmtiles.part")  # .part: still downloading
    assert mp.find_maps(maps) == {"rhode_island": "rhode_island_2026-01.pmtiles"}


# ---- dark colours ------------------------------------------------------------------------------------------------

def test_dark_style_swaps_each_layers_colours_for_its_dark_pair(mp):
    light = {
        "version": 8, "sprite": "light",
        "layers": [
            {"id": "background", "paint": {"background-color": "#CCCCCC"}},  # no source: looked up by its id
            {"id": "earth-texas", "source": "texas", "paint": {"fill-color": "#E2DFDA"}},
            {"id": "landcover-texas", "source": "texas",
             "layout": {"visibility": "visible"},
             "paint": {"fill-color": ["match", ["get", "kind"], "grassland", "rgba(210,239,207,1)", "#e2dfda"]}},
        ],
    }
    dark_colours = {
        "background": {"#cccccc": "#34373d"},
        "earth": {"#e2dfda": "#1f1f1f"},
        # Written with spaces, as in map-dark-colors.json: matched whatever the spacing and case.
        "landcover": {"rgba(210, 239, 207, 1)": "rgba(30, 41, 31, 1)"},
    }
    before = json.dumps(light)
    dark = mp.dark_style(light, dark_colours)
    assert dark["sprite"] == "dark"
    assert [layer["id"] for layer in dark["layers"]] == ["background", "earth-texas", "landcover-texas"]
    assert dark["layers"][0]["paint"] == {"background-color": "#34373d"}
    assert dark["layers"][1]["paint"] == {"fill-color": "#1f1f1f"}
    # Colours inside expressions are swapped; the expression's words aren't. landcover has no pair for
    # #e2dfda (earth's colour): each layer uses only its own pairs, so it stays light.
    assert dark["layers"][2]["paint"] == {
        "fill-color": ["match", ["get", "kind"], "grassland", "rgba(30, 41, 31, 1)", "#e2dfda"]}
    assert dark["layers"][2]["layout"] == {"visibility": "visible"}
    assert json.dumps(light) == before, "dark_style changed the light style"


def test_colour_with_no_dark_pair_stays_light_with_one_warning(mp, capsys):
    light = {"version": 8, "sprite": "light", "layers": [
        {"id": f"earth-{name}", "source": name, "paint": {"fill-color": "#123456", "fill-outline-color": "#e2dfda"}}
        for name in ("world", "texas")]}
    dark = mp.dark_style(light, {"earth": {"#e2dfda": "#1f1f1f"}})
    for layer in dark["layers"]:
        assert layer["paint"] == {"fill-color": "#123456", "fill-outline-color": "#1f1f1f"}
    warnings = capsys.readouterr().err.splitlines()
    # One line per Protomaps layer, not one per map.
    assert warnings == ["Dark map: earth keeps its light #123456 (not in map-dark-colors.json)"]


# ---- the settings tileserver-gl reads --------------------------------------------------------------------------

def compose_mounts(service):
    """{path inside the service: path beside docker-compose.yml} for the service's bind mounts."""
    text = (REPO / "docker-compose.yml").read_text()
    block = re.search(rf"^  {re.escape(service)}:\n(.*?)(?=^  \S|\Z)", text, re.M | re.S)
    assert block, f"no {service} service in docker-compose.yml"
    mounts = dict((inside, host) for host, inside in re.findall(r"^\s+- (\./[^:\s]+):(/[^:\s]+)", block[1], re.M))
    assert mounts, f"no bind mounts found for {service} in docker-compose.yml"
    return mounts


def test_config_paths_point_at_the_files_through_the_services_mounts(mp, monkeypatch, capsys, tmp_path):
    """get-maps.py writes data/map-pictures (with --maps data/maps); docker-compose.yml mounts both into the
    map-pictures service. Every path in config.json, followed through those mounts, must reach what was written."""
    folder, maps = tmp_path / "data" / "map-pictures", tmp_path / "data" / "maps"
    add_maps(maps, "world.pmtiles", "alabama_2025-11.pmtiles", "alabama_2025-12.pmtiles")
    assert run_main(mp, monkeypatch, capsys, folder, maps) == "changed"
    config = json.loads((folder / "config.json").read_text())

    mounts = compose_mounts("map-pictures")
    here = {"./data/map-pictures": folder, "./data/maps": maps}
    assert set(mounts.values()) == set(here), f"map-pictures mounts changed: {mounts}"

    def on_host(path):
        for inside, host in mounts.items():
            if path == inside or path.startswith(inside + "/"):
                return here[host].joinpath(path[len(inside):].lstrip("/"))
        raise AssertionError(f"{path} isn't inside any of the map-pictures service's mounts {sorted(mounts)}")

    paths = config["options"]["paths"]
    assert on_host(paths["root"]) == folder
    for name, style in config["styles"].items():
        assert (on_host(paths["styles"]) / style["style"]).is_file(), name
    assert config["data"] == {"world": {"pmtiles": "world.pmtiles"}, "alabama": {"pmtiles": "alabama_2025-12.pmtiles"}}
    for name, data in config["data"].items():
        assert (on_host(paths["pmtiles"]) / data["pmtiles"]).is_file(), name
    # Fonts and icons come from N.O.M.A.D.'s base assets, which get-maps.py unpacks into maps/basemaps-assets.
    for kind in ("fonts", "sprites"):
        assert on_host(paths[kind]).is_relative_to(maps / "basemaps-assets"), kind

    # Written again with nothing new: get-maps.py only asks for a restart when something changed.
    assert run_main(mp, monkeypatch, capsys, folder, maps) == "unchanged"

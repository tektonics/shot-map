"""Shared helpers for the unit tests of the Python scripts.

The scripts have hyphens in their names (get-maps.py), so they can't be imported by name: load_script loads one
from its file, after setting the environment it reads when it's loaded (DATA_DIR, GFS_LAST_HOUR, ...).
"""
import importlib.util
import socket
import uuid
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    """No test reaches the internet: every test fakes what it downloads. A test that tries fails here."""
    def refuse(*args, **kwargs):
        raise AssertionError(f"a test tried to use the network: {args!r}")
    monkeypatch.setattr(socket, "getaddrinfo", refuse)
    monkeypatch.setattr(socket.socket, "connect", refuse)


@pytest.fixture
def load_script(monkeypatch):
    """load_script("fetch.py", DATA_DIR=...): the script as a new module, loaded with these environment variables."""
    def load(filename, **env):
        for key, value in env.items():
            monkeypatch.setenv(key, str(value))
        spec = importlib.util.spec_from_file_location(f"script_{uuid.uuid4().hex}", REPO / filename)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    return load

"""The fake page endpoint (`integrations/fixtures/page-endpoint.mjs`), started once for the session."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

FIXTURE = Path(__file__).resolve().parents[2] / "fixtures" / "page-endpoint.mjs"
SECRET = "fixture-secret"
_ECHO = re.compile(r'<script type="application/json" id="fixture-echo"[^>]*>(.*?)</script>', re.S)


@pytest.fixture(scope="session")
def render_url():
    """The fake's render URL (its page endpoint is the sibling `…/_mariner/page`); its secret is `SECRET`."""
    node = os.environ.get("NODE") or shutil.which("node")
    if not node:
        pytest.skip("node is not installed: the fake page endpoint needs it")
    process = subprocess.Popen(
        [node, str(FIXTURE), "--secret", SECRET], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    line = process.stdout.readline()
    assert line.startswith("ready "), f"the fake page endpoint did not start: {line!r}"
    yield line.split(" ", 1)[1].strip()
    process.stdin.close()
    process.wait(timeout=5)


def echo_of(html: str) -> dict:
    """What the fake read from the call, from the echo script it put in the page's head."""
    match = _ECHO.search(html)
    assert match, "the page has no fixture echo: the fake did not render it"
    return json.loads(match.group(1))


PAGE = (
    "<!doctype html><html><head><title>Shop</title></head><body>"
    '<mariner-island ssr name="cart" props="{&quot;count&quot;:2}">Loading…</mariner-island>'
    "</body></html>"
)

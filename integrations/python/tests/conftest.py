"""The fake page endpoint (`integrations/fixtures/page-endpoint.mjs`), started once for the session."""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path

import pytest

FIXTURE = Path(__file__).resolve().parents[2] / "fixtures" / "page-endpoint.mjs"
SECRET = "fixture-secret"
_ECHO = re.compile(r'<script type="application/json" id="fixture-echo"[^>]*>(.*?)</script>', re.S)
#: The longest Unix domain socket path every system takes (macOS: 104 bytes with the closing NUL)
SOCKET_PATH_MAX = 103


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


def socket_dir() -> str:
    """A new temp dir (the system's, ``TMPDIR``) for socket files, checked short enough for one."""
    directory = tempfile.mkdtemp(prefix="mfe-")
    longest = os.path.join(directory, "xx.sock")
    if len(longest.encode()) > SOCKET_PATH_MAX:
        shutil.rmtree(directory, ignore_errors=True)
        pytest.fail(f"{longest} is too long for a Unix domain socket: set TMPDIR to a shorter dir")
    return directory


@pytest.fixture(scope="session")
def socket_endpoint():
    """The fake on a Unix domain socket (``--socket``): its render URL (``http://localhost/mariner/_mariner/render``,
    the host only the ``Host`` header) and the socket's path; its echo adds ``socket`` (``host``, ``connection``). The
    file is the fake's: gone when it exits."""
    node = os.environ.get("NODE") or shutil.which("node")
    if not node:
        pytest.skip("node is not installed: the fake page endpoint needs it")
    if not hasattr(socket, "AF_UNIX"):
        pytest.skip("Unix domain sockets are not available here")
    directory = socket_dir()
    path = os.path.join(directory, "m.sock")
    process = subprocess.Popen(
        [node, str(FIXTURE), "--secret", SECRET, "--socket", path],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        line = process.stdout.readline()
        assert line.startswith("ready "), f"the fake page endpoint did not start on {path}: {line!r}"
        yield line.split(" ", 1)[1].strip(), path
    finally:
        process.stdin.close()
        process.wait(timeout=5)
        shutil.rmtree(directory, ignore_errors=True)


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

#: The page with an island that redirects to ``/login?next=1`` before its own
REDIRECT_PAGE = PAGE.replace(
    "<body>",
    '<body><mariner-island ssr name="redirect-login" props="{&quot;to&quot;:&quot;/login?next=1&quot;}"></mariner-island>',
)

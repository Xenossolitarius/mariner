"""Against a real page endpoint (`sail dev`, `sail serve --render`): skipped unless MARINER_RENDER_URL is set.

MARINER_TEST_APP names an `ssr` app it serves (default `tides`, the playground's); the timeout is 5 s unless
MARINER_RENDER_TIMEOUT is set (`sail dev`'s first render compiles the app); with MARINER_RENDER_SOCKET (`from_env`)
the calls go to that Unix domain socket (`sail serve --render --socket`). Both forms: the pipe in its three modes,
the JSON form (buffered only); each on the WSGI path (`render`) and the ASGI path (`render_async`: the `asgi` extra's
client when it is installed, else worker threads)."""

import asyncio
import logging
import os

import pytest

from mariner_fe import MarinerConfig, MarinerPages, island_html

pytestmark = pytest.mark.skipif(not os.environ.get("MARINER_RENDER_URL"), reason="MARINER_RENDER_URL is not set")


@pytest.mark.parametrize("path", ["wsgi", "asgi"])
@pytest.mark.parametrize(
    "form, mode", [("pipe", "buffered"), ("pipe", "in-order"), ("pipe", "any-order"), ("json", "buffered")]
)
def test_the_page_endpoint_renders_an_island(form, mode, path, caplog):
    app = os.environ.get("MARINER_TEST_APP", "tides")
    overrides: dict = {"form": form, "stream": mode}
    if not os.environ.get("MARINER_RENDER_TIMEOUT"):
        overrides["timeout"] = 5.0
    page = (
        "<!doctype html><html><head><title>t</title></head><body>"
        + island_html(app, {}, id="it-1", fallback="<p>fallback</p>")
        + "</body></html>"
    )
    headers = [("Content-Type", "text/html; charset=utf-8")]
    pages = MarinerPages(MarinerConfig.from_env(**overrides))
    pages.async_client  # made first, as the ASGI middleware does: without the extra its one warning is not this test's
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        if path == "wsgi":
            body, out = pages.render(page.encode(), headers, url="http://localhost/", request_headers={})
        else:
            body, out = asyncio.run(
                pages.render_async(page.encode(), headers, url="http://localhost/", request_headers={})
            )
    html = body.decode()
    assert [record.getMessage() for record in caplog.records] == []
    assert f'name="{app}"' in html and 'id="it-1"' in html and html.endswith("</body></html>")
    cache_control = dict((name.lower(), value) for name, value in out).get("cache-control")
    if mode == "buffered":
        assert "<mariner-island ssr " in html and "<p>fallback</p>" not in html
    elif mode == "in-order":
        assert "<mariner-swap hidden></mariner-swap>" in html and cache_control == "no-store, private"
    else:
        assert "<mariner-island stream " in html and f'<template data-mariner-result="{app}">' in html
        assert cache_control == "no-store, private"

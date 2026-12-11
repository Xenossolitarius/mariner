"""Against a real page endpoint (`sail dev`, `sail serve --render`): skipped unless MARINER_RENDER_URL is set.

MARINER_TEST_APP names an `ssr` app it serves (default `tides`, the playground's)."""

import os

import pytest

from mariner_fe import MarinerConfig, PageClient, island_html

pytestmark = pytest.mark.skipif(not os.environ.get("MARINER_RENDER_URL"), reason="MARINER_RENDER_URL is not set")


def test_the_page_endpoint_renders_an_island():
    app = os.environ.get("MARINER_TEST_APP", "tides")
    page = "<!doctype html><html><head><title>t</title></head><body>" + island_html(app, {}, id="it-1") + "</body></html>"
    answer = PageClient(MarinerConfig.from_env()).post(
        {"html": page, "request": {"url": "http://localhost/", "headers": {}}}
    )
    assert answer.islands and answer.islands[0]["app"] == app
    assert answer.rendered
    assert "error" not in answer.islands[0], answer.islands[0].get("error")
    assert f'name="{app}"' in answer.html

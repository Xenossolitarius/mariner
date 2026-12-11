"""The ASGI middleware around a FastAPI app with Jinja2 templates."""

import logging

import pytest
from conftest import SECRET, echo_of
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, StreamingResponse
from fastapi.templating import Jinja2Templates
from fastapi.testclient import TestClient
from jinja2 import DictLoader, Environment

from mariner_fe import MarinerASGIMiddleware, MarinerConfig
from mariner_fe.jinja import install

TEMPLATE = """<!doctype html><html><head><title>{{ title }}</title></head><body>
{{ mariner_island('cart', {'title': title}, fallback='<p>Loading…</p>', id='cart-1') }}
{{ mariner_cargo('cart', {'tip': '</script>'}, nonce=nonce) }}
</body></html>"""


def make_app(config: MarinerConfig, page_file=None) -> FastAPI:
    templates = Jinja2Templates(env=install(Environment(loader=DictLoader({"page.html": TEMPLATE}), autoescape=True)))
    app = FastAPI()

    @app.get("/page")
    def page(request: Request):
        return templates.TemplateResponse(request, "page.html", {"title": "Fish & <Chips> é", "nonce": "n0"})

    @app.get("/stream")
    def stream():
        def parts():
            yield b"<html><body>"
            yield b'<mariner-island ssr name="cart"></mariner-island>'
            yield b"</body></html>"

        return StreamingResponse(parts(), media_type="text/html")

    @app.get("/missing")
    def missing():
        return HTMLResponse('<mariner-island ssr name="cart"></mariner-island>', status_code=404)

    @app.get("/file")
    def file():
        return FileResponse(page_file, media_type="text/html")

    @app.get("/data")
    def data():
        return JSONResponse({"html": '<mariner-island ssr name="cart">'})

    app.add_middleware(MarinerASGIMiddleware, config=config)
    return app


@pytest.fixture
def client(render_url, tmp_path):
    page_file = tmp_path / "page.html"
    page_file.write_text('<mariner-island ssr name="cart"></mariner-island>')
    return TestClient(make_app(MarinerConfig(url=render_url, secret=SECRET, base="/shop"), page_file))


def test_a_page_is_rendered(client):
    response = client.get("/page", headers={"cookie": "session=1", "accept-language": "hr"})
    assert response.status_code == 200
    html = response.text
    assert '<fixture-render app="cart">{&quot;title&quot;:&quot;Fish &amp; &lt;Chips&gt; é&quot;}</fixture-render>' in html
    echo = echo_of(html)
    assert echo["islands"] == [{"app": "cart", "id": "cart-1", "props": {"title": "Fish & <Chips> é"}}]
    assert echo["cargo"] == {"cart": {"tip": "</script>"}}
    assert echo["request"]["url"] == "http://testserver/page"
    assert echo["request"]["headers"]["cookie"] == "session=1"
    assert echo["base"] == "/shop"
    assert response.headers["cache-control"] == "no-store, private"
    assert response.headers["vary"] == "Cookie"
    assert response.headers.get_list("set-cookie") == ["mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
    assert int(response.headers["content-length"]) == len(response.content)


def test_what_is_not_a_page_passes(client):
    streamed = client.get("/stream")
    assert '<mariner-island ssr name="cart">' in streamed.text
    missing = client.get("/missing")
    assert missing.status_code == 404 and '<mariner-island ssr name="cart">' in missing.text
    assert client.get("/data").json() == {"html": '<mariner-island ssr name="cart">'}
    assert client.get("/file").text == '<mariner-island ssr name="cart"></mariner-island>'
    head = client.head("/page")
    assert "cache-control" not in head.headers


def test_proxy_mode_adds_the_base_and_calls_nothing(client):
    response = client.get("/page", headers={"mariner-proxy": "1"})
    assert '<mariner-island ssr name="cart"' in response.text
    assert "fixture-echo" not in response.text
    assert response.headers["mariner-base"] == "/shop"


def test_a_failure_leaves_the_islands_to_the_browser(render_url, caplog):
    client = TestClient(make_app(MarinerConfig(url=render_url, secret="wrong")))
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        response = client.get("/page")
    assert response.status_code == 200
    assert '<mariner-island name="cart"' in response.text and " ssr " not in response.text
    assert int(response.headers["content-length"]) == len(response.content)
    assert len(caplog.records) == 1 and "401" in caplog.records[0].getMessage()

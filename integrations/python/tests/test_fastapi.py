"""The ASGI middleware around a FastAPI app with Jinja2 templates."""

import http.client
import logging
import threading
import time
from contextlib import contextmanager

import pytest
import uvicorn
from conftest import PAGE, REDIRECT_PAGE, SECRET, echo_of
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, StreamingResponse
from fastapi.templating import Jinja2Templates
from fastapi.testclient import TestClient
from jinja2 import DictLoader, Environment

from mariner_fe import FORM_JSON, FORM_PIPE, MarinerASGIMiddleware, MarinerConfig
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

    @app.get("/paused")
    def paused():
        return HTMLResponse(PAGE.replace("<body>", "<body><!-- fixture:pause=600 -->"))

    @app.get("/cut")
    def cut():
        return HTMLResponse(PAGE.replace("<body>", "<body><!-- fixture:cut -->"))

    @app.get("/late")
    def late():
        return HTMLResponse(PAGE.replace("<body>", "<body><!-- fixture:delay=1500 -->"))

    @app.get("/redirect")
    def redirect():
        return HTMLResponse(REDIRECT_PAGE, headers={"set-cookie": "session=1; Path=/", "etag": '"page"'})

    app.add_middleware(MarinerASGIMiddleware, config=config)
    return app


#: The tests that hold for both forms run once with each
FORMS = pytest.mark.parametrize("form", [FORM_PIPE, FORM_JSON])


@pytest.fixture
def form():
    return FORM_PIPE


@pytest.fixture
def client(render_url, tmp_path, form):
    page_file = tmp_path / "page.html"
    page_file.write_text('<mariner-island ssr name="cart"></mariner-island>')
    return TestClient(make_app(MarinerConfig(url=render_url, secret=SECRET, base="/shop", form=form), page_file))


@FORMS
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
    assert "mariner-island-redirects" not in response.headers


def test_proxy_mode_passes_the_redirects_on():
    client = TestClient(make_app(MarinerConfig(proxy=True, island_redirects=True)))
    assert client.get("/page").headers["mariner-island-redirects"] == "1"
    assert "mariner-island-redirects" not in client.get("/data").headers


@FORMS
def test_a_failure_leaves_the_islands_to_the_browser(render_url, form, caplog):
    client = TestClient(make_app(MarinerConfig(url=render_url, secret="wrong", form=form)))
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        response = client.get("/page")
    assert response.status_code == 200
    assert '<mariner-island name="cart"' in response.text and " ssr " not in response.text
    assert int(response.headers["content-length"]) == len(response.content)
    assert len(caplog.records) == 1 and "401" in caplog.records[0].getMessage()


def test_the_json_form_with_a_streamed_mode_warns_once_and_buffers(render_url, caplog):
    environ = {
        "MARINER_RENDER_URL": render_url,
        "MARINER_RENDER_SECRET": SECRET,
        "MARINER_STREAM": "any-order",
        "MARINER_PAGE_FORM": "json",
    }
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        client = TestClient(make_app(MarinerConfig.from_env(environ)))
        responses = [client.get("/paused") for _ in range(2)]
    for response in responses:
        assert "<fixture-render" in response.text and response.text.endswith("</body></html>")
        assert int(response.headers["content-length"]) == len(response.content)
        assert "x-accel-buffering" not in response.headers
    assert [record.getMessage() for record in caplog.records] == [
        "Mariner: the JSON form is buffered only; MARINER_STREAM=any-order is ignored"
    ]


@FORMS
def test_an_islands_redirect_is_the_pages(render_url, form, caplog):
    config = MarinerConfig(url=render_url, secret=SECRET, form=form, island_redirects=True)
    with caplog.at_level(logging.WARNING, logger="mariner_fe"), served(make_app(config)) as port:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        connection.request("GET", "/redirect")
        response = connection.getresponse()
        assert response.status == 302 and response.read() == b""
        assert response.getheader("location") == "/login?next=1"
        assert response.getheader("cache-control") == "no-store"
        assert response.headers.get_all("set-cookie") == [
            "session=1; Path=/",
            "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly",
        ]
        assert response.getheader("content-length") == "0"
        assert response.getheader("content-type") is None and response.getheader("etag") is None
        # The visitor's connection goes on
        connection.request("GET", "/page")
        assert b"<fixture-render" in connection.getresponse().read()
        connection.close()
    assert caplog.records == []


@FORMS
def test_an_islands_redirect_not_asked_for_is_the_browsers(client, caplog):
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        response = client.get("/redirect", follow_redirects=False)
    assert response.status_code == 200 and "location" not in response.headers
    assert '<mariner-island name="redirect-login"' in response.text
    assert len(caplog.records) == 1 and "redirect-login" in caplog.records[0].getMessage()


@contextmanager
def served(app):
    """The app under uvicorn on a free port, in a thread."""
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="critical", lifespan="off"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.01)
    try:
        yield server.servers[0].sockets[0].getsockname()[1]
    finally:
        server.should_exit = True
        thread.join(5)


@pytest.mark.parametrize("mode", ["in-order", "any-order"])
def test_a_streamed_answer_goes_out_as_it_arrives(render_url, mode):
    app = make_app(MarinerConfig(url=render_url, secret=SECRET, stream=mode))
    with served(app) as port:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        started = time.monotonic()
        connection.request("GET", "/paused")
        response = connection.getresponse()
        first = response.read1()
        first_at = time.monotonic() - started
        rest = response.read()
        connection.close()
    # The page before its island before the fake's pause ended, the rest after it
    assert first_at < 0.45 and time.monotonic() - started >= 0.6
    assert b"<mariner-island" not in first and b"<fixture-render" in rest
    assert response.getheader("cache-control") == "no-store, private"
    assert response.getheader("x-accel-buffering") == "no"
    assert response.getheader("content-length") is None


@pytest.mark.parametrize("mode", ["buffered", "in-order"])
def test_an_answer_that_breaks_off_aborts_the_response(render_url, mode, caplog):
    app = make_app(MarinerConfig(url=render_url, secret=SECRET, stream=mode))
    with caplog.at_level(logging.WARNING, logger="mariner_fe"), served(app) as port:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        connection.request("GET", "/cut")
        response = connection.getresponse()
        first = response.read1()
        with pytest.raises(http.client.IncompleteRead):
            response.read()
        connection.close()
    assert first.startswith(b"<!doctype html>")
    assert "the page is cut short" in caplog.records[0].getMessage()


@pytest.mark.parametrize("mode", ["buffered", "in-order"])
def test_the_timeout_bounds_the_first_byte_under_uvicorn(render_url, mode, caplog):
    app = make_app(MarinerConfig(url=render_url, secret=SECRET, timeout=0.3, stream=mode))
    with caplog.at_level(logging.WARNING, logger="mariner_fe"), served(app) as port:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        # No first byte within 300 ms: the page as it was, its islands left to the browser
        started = time.monotonic()
        connection.request("GET", "/late")
        late = connection.getresponse().read()
        late_at = time.monotonic() - started
        # The first byte in time, the rest 600 ms later: the whole page
        connection.request("GET", "/paused")
        response = connection.getresponse()
        paused = response.read()
        connection.close()
    assert late_at < 1.2 and b'<mariner-island name="cart"' in late and b"<fixture-render" not in late
    assert b"<fixture-render" in paused and paused.endswith(b"</body></html>")
    assert [record.getMessage() for record in caplog.records] == [
        "Mariner: the page endpoint failed, the page's islands render in the browser: "
        "the page endpoint did not answer within 0.3 s"
    ]

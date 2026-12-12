"""The WSGI middleware around a Flask app."""

import http.client
import logging
import threading
import time
from wsgiref.simple_server import WSGIRequestHandler, make_server

import pytest
from conftest import PAGE, REDIRECT_PAGE, SECRET, echo_of
from flask import Flask, Response, render_template_string, send_file
from werkzeug.test import Client

from mariner_fe import FORM_JSON, FORM_PIPE, MarinerConfig, MarinerWSGIMiddleware
from mariner_fe.jinja import install

TEMPLATE = """<!doctype html><html><head><title>{{ title }}</title></head><body>
{{ mariner_island('cart', {'title': title}, fallback='<p>Loading…</p>') }}
{{ mariner_cargo('cart', {'line': line}) }}
</body></html>"""


def make_app(config: MarinerConfig, tmp_path) -> Flask:
    app = Flask(__name__)
    install(app.jinja_env)
    page_file = tmp_path / "page.html"
    page_file.write_text('<mariner-island ssr name="cart"></mariner-island>')

    @app.get("/page")
    def page():
        return render_template_string(TEMPLATE, title="It's \"ñ\"", line="a b")

    @app.get("/stream")
    def stream():
        def parts():
            yield '<mariner-island ssr name="cart"></mariner-island>'

        return Response(parts(), mimetype="text/html")

    @app.get("/file")
    def file():
        return send_file(page_file, mimetype="text/html")

    @app.get("/redirect")
    def redirect():
        return Response(REDIRECT_PAGE, headers={"Set-Cookie": "session=1; Path=/", "ETag": '"page"'}, mimetype="text/html")

    @app.get("/error")
    def error():
        return '<mariner-island ssr name="cart"></mariner-island>', 500

    app.wsgi_app = MarinerWSGIMiddleware(app.wsgi_app, config)  # type: ignore[method-assign]
    return app


#: The tests that hold for both forms run once with each
FORMS = pytest.mark.parametrize("form", [FORM_PIPE, FORM_JSON])


@pytest.fixture
def form():
    return FORM_PIPE


@pytest.fixture
def client(render_url, tmp_path, form):
    return make_app(MarinerConfig(url=render_url, secret=SECRET, form=form), tmp_path).test_client()


@FORMS
def test_a_page_is_rendered(client):
    client.set_cookie("mariner_seed", "s")
    client.set_cookie("a", "b")
    response = client.get("/page?x=1", headers={"User-Agent": "flask-test"})
    html = response.get_data(as_text=True)
    echo = echo_of(html)
    assert echo["islands"] == [{"app": "cart", "props": {"title": "It's \"ñ\""}}]
    assert echo["cargo"] == {"cart": {"line": "a b"}}
    assert echo["request"] == {
        "url": "http://localhost/page?x=1",
        "headers": {"cookie": "mariner_seed=s; a=b", "user-agent": "flask-test"},
    }
    assert response.headers["Cache-Control"] == "no-cache"
    assert response.headers["Vary"] == "Cookie"
    assert response.headers.getlist("Set-Cookie") == []
    assert int(response.headers["Content-Length"]) == len(response.get_data())


def test_what_is_not_a_page_passes(client):
    assert '<mariner-island ssr name="cart">' in client.get("/stream").get_data(as_text=True)
    assert '<mariner-island ssr name="cart">' in client.get("/file").get_data(as_text=True)
    error = client.get("/error")
    assert error.status_code == 500 and "ssr" in error.get_data(as_text=True)


def test_proxy_mode(render_url, tmp_path):
    app = make_app(MarinerConfig(url=render_url, secret=SECRET, base="/shop", proxy=True), tmp_path)
    response = app.test_client().get("/page")
    assert "fixture-echo" not in response.get_data(as_text=True)
    assert response.headers["Mariner-Base"] == "/shop"
    assert "Mariner-Island-Redirects" not in response.headers
    app = make_app(MarinerConfig(proxy=True, island_redirects=True), tmp_path)
    assert app.test_client().get("/page").headers["Mariner-Island-Redirects"] == "1"


@FORMS
def test_an_islands_redirect_is_the_pages(render_url, tmp_path, form, caplog):
    config = MarinerConfig(url=render_url, secret=SECRET, form=form, island_redirects=True)
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        response = make_app(config, tmp_path).test_client().get("/redirect")
    assert response.status == "302 Found" and response.get_data() == b""
    assert response.headers["Location"] == "/login?next=1"
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers.getlist("Set-Cookie") == [
        "session=1; Path=/",
        "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly",
    ]
    assert response.headers["Content-Length"] == "0"
    assert "Content-Type" not in response.headers and "ETag" not in response.headers
    assert caplog.records == []


@FORMS
def test_an_islands_redirect_not_asked_for_is_the_browsers(client, caplog):
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        response = client.get("/redirect")
    assert response.status_code == 200 and "Location" not in response.headers
    assert '<mariner-island name="redirect-login"' in response.get_data(as_text=True)
    assert len(caplog.records) == 1 and "redirect-login" in caplog.records[0].getMessage()


@FORMS
def test_a_failure_leaves_the_islands_to_the_browser(tmp_path, form, caplog):
    app = make_app(MarinerConfig(url="", form=form), tmp_path)
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        response = Client(app).get("/page")
    html = response.get_data(as_text=True)
    assert '<mariner-island name="cart"' in html and "<mariner-island ssr" not in html
    assert int(response.headers["Content-Length"]) == len(response.get_data())
    assert "MARINER_RENDER_URL is not set" in caplog.records[0].getMessage()


def test_a_generator_app_that_starts_late_passes():
    def app(environ, start_response):
        start_response("200 OK", [("Content-Type", "text/html")])
        yield b'<mariner-island ssr name="cart"></mariner-island>'

    wrapped = MarinerWSGIMiddleware(app, MarinerConfig(url="http://127.0.0.1:1/_mariner/render"))
    response = Client(wrapped).get("/")
    assert response.get_data() == b'<mariner-island ssr name="cart"></mariner-island>'


@FORMS
def test_a_list_body_is_a_page(render_url, form):
    def app(environ, start_response):
        start_response("200 OK", [("Content-Type", "text/html; charset=utf-8")])
        return [b"<html><head></head><body>", b'<mariner-island ssr name="cart"></mariner-island></body></html>']

    wrapped = MarinerWSGIMiddleware(app, MarinerConfig(url=render_url, secret=SECRET, form=form))
    assert b"<fixture-render" in Client(wrapped).get("/").get_data()


class _Quiet(WSGIRequestHandler):
    def log_message(self, *args: object) -> None:
        pass


@pytest.mark.parametrize("mode", ["in-order", "buffered"])
def test_an_answer_goes_out_as_it_arrives(render_url, mode):
    def app(environ, start_response):
        start_response("200 OK", [("Content-Type", "text/html; charset=utf-8")])
        return [PAGE.replace("<body>", "<body><!-- fixture:pause=600 -->").encode()]

    wrapped = MarinerWSGIMiddleware(app, MarinerConfig(url=render_url, secret=SECRET, stream=mode))
    server = make_server("127.0.0.1", 0, wrapped, handler_class=_Quiet)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
        started = time.monotonic()
        connection.request("GET", "/")
        response = connection.getresponse()
        first = response.read1()
        first_at = time.monotonic() - started
        rest = response.read()
        connection.close()
    finally:
        server.shutdown()
        server.server_close()
    # wsgiref writes each part as the middleware gives it: the page before its island before the fake's pause ended
    assert first_at < 0.45 and time.monotonic() - started >= 0.6
    assert b"<mariner-island" not in first and b"<fixture-render" in rest
    if mode == "buffered":
        assert int(response.getheader("content-length")) == len(first) + len(rest)
    else:
        assert response.getheader("cache-control") == "no-store, private"

"""Calls over a Unix domain socket (``socket``, ``MARINER_RENDER_SOCKET``), against the fake listening on one (its
echo's ``socket``: the call's ``Host`` header and the number of the connection the call came on): both forms, a streamed
page, the ``Host`` header, the kept connections, the environment's proxy left out, a socket that is not there; the
socket's buffers (``socket_buffer``, ``MARINER_RENDER_SOCKET_BUFFER``)."""

import asyncio
import importlib.util
import logging
import os
import shutil
import socket
import sys
import time
import urllib.parse

import pytest
from conftest import PAGE, REDIRECT_PAGE, SECRET, echo_of, socket_dir
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient
from flask import Flask

from mariner_fe import (
    DEFAULT_SOCKET_BUFFER,
    FORM_JSON,
    FORM_PIPE,
    MarinerASGIMiddleware,
    MarinerConfig,
    MarinerPages,
    MarinerWSGIMiddleware,
    aio,
    island_html,
)
from mariner_fe import client as client_module

pytestmark = pytest.mark.skipif(not hasattr(socket, "AF_UNIX"), reason="Unix domain sockets are not available here")

URL = "https://shop.example/product/1"
HEADERS = [("Content-Type", "text/html; charset=utf-8")]
SEED = "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"

#: The tests that hold for both forms run once with each
FORMS = pytest.mark.parametrize("form", [FORM_PIPE, FORM_JSON])
#: Each on the WSGI path, the ASGI path's default client (the `asgi` extra's when installed) and its thread path
PATHS = pytest.mark.parametrize("path", ["wsgi", "asgi", "asgi-threads"])
EXTRA = importlib.util.find_spec("aiohttp") is not None


def make(path: str, **settings) -> MarinerPages:
    config = MarinerConfig(**{"secret": SECRET, **settings})
    pages = MarinerPages(config, async_client=aio.ThreadPageClient(config) if path == "asgi-threads" else None)
    pages.async_client  # made now, as the ASGI middleware does (without the extra, its one warning now)
    return pages


def on_socket(socket_endpoint, path: str, **settings) -> MarinerPages:
    """The core calling the fake on its socket."""
    url, sock = socket_endpoint
    return make(path, **{"url": url, "socket": sock, **settings})


def renders(path: str, *cores: MarinerPages, page: bytes = PAGE.encode(), headers=HEADERS) -> list:
    """Each core's page, one after the other (the ASGI path's on one event loop: one pool of kept connections)."""
    if path == "wsgi":
        return [core.render(page, headers, url=URL, request_headers={}) for core in cores]

    async def each():
        return [await core.render_async(page, headers, url=URL, request_headers={}) for core in cores]

    return asyncio.run(each())


def values(headers, name):
    return [value for key, value in headers if key.lower() == name.lower()]


@PATHS
@FORMS
def test_a_page_renders_over_the_socket(socket_endpoint, form, path, caplog):
    core = on_socket(socket_endpoint, path, form=form)
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        [(body, headers)] = renders(path, core)
    html = body.decode()
    assert '<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>' in html
    echo = echo_of(html)
    assert echo["socket"]["host"] == "localhost"
    assert echo["authorization"] == f"Bearer {SECRET}" and echo["request"]["url"] == URL
    assert values(headers, "set-cookie") == [SEED]
    assert values(headers, "content-length") == [str(len(body))]
    assert caplog.records == []


@PATHS
@FORMS
def test_calls_reuse_a_kept_connection_to_the_socket(socket_endpoint, form, path):
    core = on_socket(socket_endpoint, path, form=form)
    answers = renders(path, core, core, core)
    connections = [echo_of(body.decode())["socket"]["connection"] for body, _ in answers]
    assert connections[0] == connections[1] == connections[2]


@PATHS
@FORMS
def test_an_islands_redirect_keeps_the_connection(socket_endpoint, form, path):
    # The answer, longer than one part, is read to its end though the page goes nowhere
    core = on_socket(socket_endpoint, path, form=form, island_redirects=True)
    page = REDIRECT_PAGE.replace("</body>", "<p>x</p>" * 50_000 + "</body>").encode()

    request = {"url": URL, "request_headers": {}}

    def wsgi():
        before = core.render(PAGE.encode(), HEADERS, **request)
        assert core.pipe(page, HEADERS, **request).status == 302
        return before, core.render(PAGE.encode(), HEADERS, **request)

    async def asgi():
        before = await core.render_async(PAGE.encode(), HEADERS, **request)
        assert (await core.pipe_async(page, HEADERS, **request)).status == 302
        return before, await core.render_async(PAGE.encode(), HEADERS, **request)

    answers = wsgi() if path == "wsgi" else asyncio.run(asgi())
    before, after = [echo_of(body.decode())["socket"]["connection"] for body, _ in answers]
    assert before == after


@PATHS
def test_a_socket_and_a_tcp_origin_never_share_a_connection(render_url, socket_endpoint, path):
    # One URL (the fake's on TCP), with and without the socket: each call goes where its settings say, a kept TCP
    # connection never taken for the socket nor the other way round
    _, sock = socket_endpoint
    tcp, unix = make(path, url=render_url), make(path, url=render_url, socket=sock)
    echoes = [echo_of(body.decode()) for body, _ in renders(path, tcp, unix, tcp, unix)]
    assert "socket" not in echoes[0] and "socket" not in echoes[2]
    host = render_url.split("/")[2]
    assert echoes[1]["socket"] == echoes[3]["socket"] == {"host": host, "connection": echoes[1]["socket"]["connection"]}


@pytest.mark.parametrize("mode", ["in-order", "any-order"])
@PATHS
def test_a_streamed_page_comes_part_by_part_over_the_socket(socket_endpoint, mode, path, caplog):
    # The first part at once, the rest after the fake's pause, past the timeout (it bounds the first byte only)
    page = PAGE.replace("<body>", "<body><!-- fixture:pause=500 -->").encode()
    core = on_socket(socket_endpoint, path, stream=mode, timeout=0.3)

    def piped_wsgi():
        started = time.monotonic()
        piped = core.pipe(page, HEADERS, url=URL, request_headers={})
        return piped, [(part, time.monotonic() - started) for part in piped]

    async def piped_asgi():
        started = time.monotonic()
        piped = await core.pipe_async(page, HEADERS, url=URL, request_headers={})
        return piped, [(part, time.monotonic() - started) async for part, _ in piped.parts_async() if part]

    caplog.clear()

    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        piped, arrived = piped_wsgi() if path == "wsgi" else asyncio.run(piped_asgi())
    assert arrived[0][1] < 0.4 and b"<fixture-render" not in arrived[0][0]
    assert arrived[-1][1] >= 0.45
    echo = echo_of(b"".join(part for part, _ in arrived).decode())
    assert echo["stream"] == mode and echo["socket"]["host"] == "localhost"
    assert values(piped.headers, "cache-control") == ["no-store, private"]
    assert values(piped.headers, "content-length") == []
    assert caplog.records == []


@pytest.mark.parametrize(
    "url, host",
    [
        ("http://localhost/mariner/_mariner/render", "localhost"),
        ("http://localhost:3000/mariner/_mariner/render", "localhost:3000"),
        # Plain HTTP over the socket all the same
        ("https://mariner.internal/mariner/_mariner/render", "mariner.internal"),
        ("https://mariner.internal:8443/mariner/_mariner/render", "mariner.internal:8443"),
    ],
    ids=["http", "http-port", "https", "https-port"],
)
@PATHS
def test_the_host_header_is_the_urls(socket_endpoint, url, host, path):
    _, sock = socket_endpoint
    [(body, _)] = renders(path, make(path, url=url, socket=sock))
    assert echo_of(body.decode())["socket"]["host"] == host


def closed_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture
def env_proxy(monkeypatch):
    """Every proxy variable of the environment (lower and upper case) a proxy that refuses, no ``no_proxy``: a call it
    takes fails."""
    proxy = f"http://127.0.0.1:{closed_port()}"
    for name in ("http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.setenv(name, proxy)
        monkeypatch.setenv(name.upper(), proxy)
    for name in ("no_proxy", "NO_PROXY"):
        monkeypatch.delenv(name, raising=False)
    client_module.proxy_for.cache_clear()
    yield
    client_module.proxy_for.cache_clear()


@pytest.mark.parametrize("scheme", ["http", "https"])
@PATHS
@FORMS
def test_an_environment_proxy_never_takes_a_socket_call(
    render_url, socket_endpoint, env_proxy, scheme, form, path, caplog
):
    url, sock = socket_endpoint
    core = make(path, url=url.replace("http:", f"{scheme}:"), socket=sock, form=form)
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        [(body, _)] = renders(path, core)
    assert echo_of(body.decode())["socket"]["host"] == "localhost"
    assert caplog.records == []
    if isinstance(core.async_client, aio.AiohttpPageClient):
        # aiohttp's UnixConnector reaches the socket with a proxy given too (the request target in a proxy's form): none
        assert core.async_client._where().proxy is None
    # The same environment sends a TCP call to that proxy, which refuses it: the proxy is in force
    tcp = make(path, url=render_url, form=form)
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        [(body, _)] = renders(path, tcp)
    assert b"<mariner-island ssr " not in body and len(caplog.records) == 1


@pytest.mark.parametrize("case", ["missing", "refusing"])
@PATHS
@FORMS
def test_a_socket_that_is_not_there_fails_as_a_refused_connection_does(case, form, path, caplog):
    directory = socket_dir()
    sock = os.path.join(directory, "xx.sock")
    listener = None
    if case == "refusing":
        # A socket file nothing listens on: connecting is refused
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        listener.bind(sock)
    page = (
        "<html><head></head><body>" + island_html("cart", {"n": 1}, fallback="<p>fb</p>")
        + island_html("cart", ssr=False) + "</body></html>"
    ).encode()
    headers = [HEADERS[0], ("Content-Length", str(len(page)))]
    core = make(path, url="http://localhost/mariner/_mariner/render", socket=sock, form=form)
    try:
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="mariner_fe"):
            started = time.monotonic()
            [(body, out)] = renders(path, core, page=page, headers=headers)
            elapsed = time.monotonic() - started
    finally:
        if listener is not None:
            listener.close()
        shutil.rmtree(directory, ignore_errors=True)
    assert body == page.replace(b"<mariner-island ssr ", b"<mariner-island ")
    assert out == [HEADERS[0], ("Content-Length", str(len(body)))]
    assert len(caplog.records) == 1 and elapsed < 1.0
    message = caplog.records[0].getMessage()
    assert message.startswith("Mariner: the page endpoint failed, the page's islands render in the browser: ")
    assert "the page endpoint did not answer (" in message
    assert sock in message


@PATHS
@FORMS
def test_the_timeout_holds_over_the_socket(socket_endpoint, form, path, caplog):
    page = (PAGE + "<!-- fixture:delay=1500 -->").encode()
    core = on_socket(socket_endpoint, path, timeout=0.3, form=form)
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        started = time.monotonic()
        [(body, _)] = renders(path, core, page=page)
        elapsed = time.monotonic() - started
    assert b"<mariner-island ssr " not in body and elapsed < 1.2
    assert len(caplog.records) == 1
    assert caplog.records[0].getMessage().startswith("Mariner: the page endpoint failed")


def test_the_environment_names_the_socket():
    assert MarinerConfig.from_env({"MARINER_RENDER_SOCKET": " /run/mariner/m.sock "}).socket == "/run/mariner/m.sock"
    assert MarinerConfig.from_env({"MARINER_RENDER_SOCKET": ""}).socket == ""
    assert MarinerConfig.from_env({}).socket == ""
    assert MarinerConfig.from_env({"MARINER_RENDER_SOCKET": "/a.sock"}, socket="/b.sock").socket == "/b.sock"


def test_the_middlewares_take_the_socket_from_the_environment(socket_endpoint):
    url, sock = socket_endpoint
    environ = {"MARINER_RENDER_URL": url, "MARINER_RENDER_SECRET": SECRET, "MARINER_RENDER_SOCKET": sock}

    asgi_app = FastAPI()
    asgi_app.get("/page")(lambda: HTMLResponse(PAGE))
    asgi_app.add_middleware(MarinerASGIMiddleware, config=MarinerConfig.from_env(environ))
    with TestClient(asgi_app) as client:
        asgi = client.get("/page").text

    wsgi_app = Flask(__name__)
    wsgi_app.get("/page")(lambda: PAGE)
    config = MarinerConfig.from_env(environ)
    wsgi_app.wsgi_app = MarinerWSGIMiddleware(wsgi_app.wsgi_app, config)  # type: ignore[method-assign]
    wsgi = wsgi_app.test_client().get("/page").get_data(as_text=True)

    for html in (asgi, wsgi):
        assert "<fixture-render" in html and echo_of(html)["socket"]["host"] == "localhost"


# The socket's buffers: ``socket_buffer``, ``MARINER_RENDER_SOCKET_BUFFER``


@pytest.mark.parametrize(
    "value, size",
    [
        (None, None),
        ("", None),
        ("  ", None),
        ("0", 0),
        ("off", 0),
        ("OFF", 0),
        ("none", 0),
        ("False", 0),
        ("no", 0),
        ("1024", 1024),
        ("131072", 131072),
        ("128k", 131072),
        ("128K", 131072),
        ("128kb", 131072),
        ("128KiB", 131072),
        ("256 k", 262144),
        ("1m", 1048576),
        ("1MB", 1048576),
        ("1mib", 1048576),
    ],
)
def test_the_environment_sets_the_socket_buffer(value, size, caplog):
    environ = {} if value is None else {"MARINER_RENDER_SOCKET_BUFFER": value}
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        config = MarinerConfig.from_env(environ)
    assert config.socket_buffer == size
    assert config.socket_buffer_size == (DEFAULT_SOCKET_BUFFER if size is None else size)
    assert DEFAULT_SOCKET_BUFFER == 131072 and caplog.records == []


@pytest.mark.parametrize("value", ["1023", "512", "-1", "abc", "1.5m", "12g", "k", "128kk", "0x20000"])
def test_a_socket_buffer_that_is_no_size_is_warned_then_the_default(value, caplog):
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        config = MarinerConfig.from_env({"MARINER_RENDER_SOCKET_BUFFER": value})
    assert config.socket_buffer is None and config.socket_buffer_size == DEFAULT_SOCKET_BUFFER
    assert [record.getMessage() for record in caplog.records] == [
        f"Mariner: MARINER_RENDER_SOCKET_BUFFER={value} is not a buffer size (bytes, at least 1024, or with k or m), 0 "
        "or off; the default, 131072 bytes, is used"
    ]


def test_the_socket_buffer_field_wins_over_the_environment(caplog):
    environ = {"MARINER_RENDER_SOCKET_BUFFER": "off"}
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        assert MarinerConfig.from_env(environ).socket_buffer == 0
        assert MarinerConfig.from_env(environ, socket_buffer=262144).socket_buffer_size == 262144
        assert MarinerConfig.from_env(environ, socket_buffer="64k").socket_buffer == 65536
        # None is not given: the environment's
        assert MarinerConfig.from_env(environ, socket_buffer=None).socket_buffer == 0
        # Given, the environment's is not read: no warning for it
        assert MarinerConfig.from_env({"MARINER_RENDER_SOCKET_BUFFER": "lots"}, socket_buffer=0).socket_buffer == 0
        # Given directly, the same values
        assert MarinerConfig(socket_buffer="OFF").socket_buffer == 0
        assert MarinerConfig(socket_buffer=4096).socket_buffer_size == 4096
        assert MarinerConfig().socket_buffer_size == DEFAULT_SOCKET_BUFFER
    assert caplog.records == []
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        assert MarinerConfig(socket_buffer=100).socket_buffer_size == DEFAULT_SOCKET_BUFFER
    assert [record.getMessage() for record in caplog.records] == [
        "Mariner: socket_buffer=100 is not a buffer size (bytes, at least 1024, or with k or m), 0 or off; the "
        "default, 131072 bytes, is used"
    ]


BUFFERS = (socket.SO_RCVBUF, socket.SO_SNDBUF)


def buffers_of(sock) -> tuple:
    return tuple(sock.getsockopt(socket.SOL_SOCKET, option) for option in BUFFERS)


def system_buffers() -> tuple:
    """A new Unix domain socket's buffers, as the system gives them (macOS: 8 KiB; Linux: about 208 KiB)."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        return buffers_of(sock)


def wsgi_socket_buffers(config: MarinerConfig) -> tuple:
    """The buffers of the connection a call on the WSGI path made (back in the pool when it is done: taken from it)."""
    [(body, _)] = renders("wsgi", MarinerPages(config))
    assert b"<fixture-render" in body
    origin = client_module._origin(urllib.parse.urlsplit(config.page_url), config)
    connection = client_module._CONNECTIONS.take(origin)
    assert connection is not None
    try:
        return buffers_of(connection.sock)
    finally:
        connection.close()


async def aiohttp_socket_buffers(config: MarinerConfig) -> tuple:
    """The buffers of the connection aiohttp's call made, read while its answer pauses after the first part."""
    page = PAGE.replace("<body>", "<body><!-- fixture:pause=300 -->").encode()
    call = client_module.PageCall(page=page, url=URL, stream="in-order")
    answer, first = await aio.AiohttpPageClient(config).pipe(call)
    try:
        assert b"<fixture-render" not in first
        return buffers_of(answer._response.connection.transport.get_extra_info("socket"))
    finally:
        await answer.aclose()


@pytest.mark.parametrize(
    "setting, size", [(None, DEFAULT_SOCKET_BUFFER), ("off", 0), ("256k", 262144)], ids=["default", "off", "256k"]
)
@pytest.mark.parametrize("path", ["wsgi", "aiohttp"])
def test_a_socket_connection_gets_its_buffers(socket_endpoint, setting, size, path):
    if path == "aiohttp" and not EXTRA:
        pytest.skip("the asgi extra is not installed")
    url, sock = socket_endpoint
    config = MarinerConfig(url=url, secret=SECRET, socket=sock, socket_buffer=setting)
    got = wsgi_socket_buffers(config) if path == "wsgi" else asyncio.run(aiohttp_socket_buffers(config))
    system = system_buffers()
    if not size:
        assert got == system
    elif sys.platform == "darwin":
        # macOS: 8 KiB raised to the size, exactly
        assert got == tuple(max(size, value) for value in system)
    else:
        # Linux keeps twice what it is given, and a larger default is never lowered
        assert all(value >= max(size, default) for value, default in zip(got, system))


def test_a_larger_buffer_is_never_lowered():
    # As Linux's default (about 208 KiB): left as it is, the other one raised
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 * DEFAULT_SOCKET_BUFFER)
        before = buffers_of(sock)
        client_module.raise_buffers(sock, DEFAULT_SOCKET_BUFFER)
        after = buffers_of(sock)
    assert before[0] > DEFAULT_SOCKET_BUFFER and after[0] == before[0]
    assert after[1] >= DEFAULT_SOCKET_BUFFER


@pytest.fixture
def fresh_pool(monkeypatch):
    """The WSGI path's kept connections emptied for the test (every call on a new connection), closed after it."""
    pool = client_module._Connections()
    monkeypatch.setattr(client_module, "_CONNECTIONS", pool)
    yield
    for idle in pool._idle.values():
        for connection, _ in idle:
            connection.close()


@PATHS
def test_tcp_connections_get_no_buffers(render_url, socket_endpoint, fresh_pool, path, monkeypatch):
    raised = []
    raise_buffers = client_module.raise_buffers

    def noted(sock, size):
        raised.append((sock.family, size))
        raise_buffers(sock, size)

    monkeypatch.setattr(client_module, "raise_buffers", noted)
    _, sock = socket_endpoint
    renders(path, make(path, url=render_url))
    assert raised == []
    renders(path, make(path, url=render_url, socket=sock))
    assert raised == [(socket.AF_UNIX, DEFAULT_SOCKET_BUFFER)]


@PATHS
def test_buffers_that_cannot_be_raised_are_no_failure(socket_endpoint, fresh_pool, path, monkeypatch, caplog):
    # Past what setsockopt takes (a C int): each new connection fails to raise them and goes on, one warning in all
    monkeypatch.setattr(client_module, "_buffers_warned", False)
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="mariner_fe"):
        for size in (2**40, 2**41):
            [(body, _)] = renders(path, on_socket(socket_endpoint, path, socket_buffer=size))
            assert b"<fixture-render" in body
    [record] = caplog.records
    assert record.getMessage().startswith(
        f"Mariner: the Unix domain socket's buffers could not be raised to {2**40} bytes ("
    )

"""The clients' kept connections, against a server of the test's own that counts the connections it accepts: the
WSGI path's (``PageClient``) and the ASGI path's async client (the ``asgi`` extra's; skipped without it)."""

from __future__ import annotations

import asyncio
import gc
import importlib.util
import json
import logging
import threading
import time
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from mariner_fe import aio
from mariner_fe import client as client_module
from mariner_fe.client import PageAnswer, PageCall, PageClient
from mariner_fe.config import MarinerConfig


class _Endpoint:
    """A page endpoint answering the page `<p>n</p>`, n the call's number (the JSON form: `{"html": "<p>n</p>"}`);
    `close` how it ends each answer; `slow` a page answer chunked in two parts 300 ms apart; `cookie` a `Set-Cookie`
    with each answer; `headers` and `body` the last call's; `targets` each call's request target (as a proxy: the
    URL)."""

    def __init__(self, close: str = "keep", slow: bool = False, cookie: bool = False) -> None:
        self.connections = 0
        self.calls = 0
        self.headers: dict = {}
        self.body = b""
        self.targets: list = []
        endpoint = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def setup(self) -> None:
                super().setup()
                endpoint.connections += 1

            def do_POST(self) -> None:
                endpoint.body = self.rfile.read(int(self.headers["Content-Length"]))
                endpoint.headers = dict(self.headers.items())
                endpoint.targets.append(self.path)
                endpoint.calls += 1
                piped = self.headers.get("Content-Type", "").startswith("text/html")
                page = f"<p>{endpoint.calls}</p>"
                body = page.encode() if piped else json.dumps({"html": page}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8" if piped else "application/json")
                if cookie:
                    self.send_header("Set-Cookie", "mariner_seed=s1; Path=/")
                if close == "header":
                    self.send_header("Connection", "close")
                if slow and piped:
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    for part in (body[:3], body[3:]):
                        self.wfile.write(b"%x\r\n%s\r\n" % (len(part), part))
                        self.wfile.flush()
                        time.sleep(0.3)
                    self.wfile.write(b"0\r\n\r\n")
                else:
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                # "silent": the connection closed after the answer without saying so, as a server's idle timeout does
                self.close_connection = close != "keep"

            def log_message(self, *args: object) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/mfe/_mariner/render"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def endpoint_of():
    endpoints = []

    def make(close: str = "keep", slow: bool = False, cookie: bool = False) -> _Endpoint:
        endpoint = _Endpoint(close, slow, cookie)
        endpoints.append(endpoint)
        return endpoint

    yield make
    for endpoint in endpoints:
        endpoint.close()


def _client(url: str, secret: str = "") -> PageClient:
    return PageClient(MarinerConfig(url=url, timeout=2.0, secret=secret))


def _page(client: PageClient) -> str:
    """One call's answer read to its end."""
    answer = client.pipe(PageCall(page=b"<mariner-island ssr name=\"cart\"></mariner-island>", url="http://shop/"))
    try:
        parts = []
        while part := answer.read():
            parts.append(part)
        return b"".join(parts).decode()
    finally:
        answer.close()


def _posted(client: PageClient) -> str:
    """One call in the JSON form: the answer's html."""
    return client.post({}).html


#: The connection tests hold for both forms: each runs with the pipe and with the JSON form
CALLS = pytest.mark.parametrize("call", [_page, _posted], ids=["pipe", "json"])


@CALLS
def test_page_views_share_one_connection(endpoint_of, call):
    endpoint = endpoint_of()
    first, second = _client(endpoint.url), _client(endpoint.url)
    assert call(first) == "<p>1</p>"
    assert call(second) == "<p>2</p>"
    assert call(first) == "<p>3</p>"
    assert endpoint.connections == 1


@CALLS
def test_a_server_closing_each_connection_gets_a_new_one(endpoint_of, call):
    endpoint = endpoint_of("header")
    client = _client(endpoint.url)
    assert [call(client) for _ in range(3)] == ["<p>1</p>", "<p>2</p>", "<p>3</p>"]
    assert endpoint.connections == 3


@CALLS
def test_a_kept_connection_the_server_closed_is_tried_again_once(endpoint_of, call):
    endpoint = endpoint_of("silent")
    client = _client(endpoint.url)
    assert call(client) == "<p>1</p>"
    # The kept connection is closed at the server's end: the second call finds it so and goes on a new one
    assert call(client) == "<p>2</p>"
    assert endpoint.calls == 2
    assert endpoint.connections == 2


@CALLS
def test_a_connection_idle_too_long_is_not_used_again(endpoint_of, monkeypatch, call):
    endpoint = endpoint_of()
    client = _client(endpoint.url)
    call(client)
    monkeypatch.setattr(client_module, "IDLE_SECONDS", 0.0)
    call(client)
    assert endpoint.connections == 2


def test_the_json_call(endpoint_of):
    endpoint = endpoint_of()
    payload = {"html": "<p>é</p>", "request": {"url": "http://shop/", "headers": {"cookie": "a=b"}}, "base": "/shop"}
    answer = _client(endpoint.url, secret="s3cret").post(payload)
    assert answer == PageAnswer(html="<p>1</p>")
    # The payload as compact UTF-8 JSON, the call's own headers
    assert endpoint.body == json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    headers = {name.lower(): value for name, value in endpoint.headers.items()}
    assert headers["content-type"] == "application/json"
    assert headers["accept"] == "application/json"
    assert headers["authorization"] == "Bearer s3cret"
    assert "mariner-url" not in headers and "cookie" not in headers


def test_an_answer_closed_before_its_end_closes_its_connection(endpoint_of):
    endpoint = endpoint_of()
    client = _client(endpoint.url)
    answer = client.pipe(PageCall(page=b"<p></p>", url="http://shop/"))
    answer.close()
    assert _page(client) == "<p>2</p>"
    assert endpoint.connections == 2


# The ASGI path's client with the `asgi` extra (aiohttp), on one event loop per test unless it says otherwise

#: The extra's client (aiohttp) is installed
EXTRA = pytest.mark.skipif(importlib.util.find_spec("aiohttp") is None, reason="the asgi extra is not installed")


def _async_client(url: str, secret: str = "", timeout: float = 2.0) -> aio.AsyncPageClient:
    return aio.AiohttpPageClient(MarinerConfig(url=url, timeout=timeout, secret=secret))


async def _page_async(client: aio.AsyncPageClient, headers: dict | None = None) -> str:
    """One call's answer read to its end."""
    answer, first = await client.pipe(
        PageCall(page=b"<mariner-island ssr name=\"cart\"></mariner-island>", url="http://shop/", headers=headers or {})
    )
    try:
        parts = [first]
        while part := await answer.read():
            parts.append(part)
        return b"".join(parts).decode()
    finally:
        await answer.aclose()


async def _posted_async(client: aio.AsyncPageClient, headers: dict | None = None) -> str:
    return (await client.post({})).html


ASYNC_CALLS = pytest.mark.parametrize("call", [_page_async, _posted_async], ids=["pipe", "json"])


@EXTRA
@ASYNC_CALLS
def test_async_page_views_share_one_connection(endpoint_of, call):
    endpoint = endpoint_of()

    async def views():
        first, second = _async_client(endpoint.url), _async_client(endpoint.url)
        return [await call(first), await call(second), await call(first)]

    assert asyncio.run(views()) == ["<p>1</p>", "<p>2</p>", "<p>3</p>"]
    assert endpoint.connections == 1


@EXTRA
@ASYNC_CALLS
def test_async_a_server_closing_each_connection_gets_a_new_one(endpoint_of, call):
    endpoint = endpoint_of("header")

    async def views():
        client = _async_client(endpoint.url)
        return [await call(client) for _ in range(3)]

    assert asyncio.run(views()) == ["<p>1</p>", "<p>2</p>", "<p>3</p>"]
    assert endpoint.connections == 3


@EXTRA
@ASYNC_CALLS
def test_async_a_kept_connection_the_server_closed_is_not_a_failure(endpoint_of, call):
    endpoint = endpoint_of("silent")

    async def views():
        client = _async_client(endpoint.url)
        first = await call(client)
        await asyncio.sleep(0.05)
        return [first, await call(client)]

    # The kept connection is closed at the server's end: the second call goes on a new one
    assert asyncio.run(views()) == ["<p>1</p>", "<p>2</p>"]
    assert endpoint.calls == 2
    assert endpoint.connections == 2


@EXTRA
@ASYNC_CALLS
def test_async_a_connection_idle_too_long_is_not_used_again(endpoint_of, monkeypatch, call):
    endpoint = endpoint_of()
    monkeypatch.setattr(client_module, "IDLE_SECONDS", 0.1)

    async def views():
        client = _async_client(endpoint.url)
        await call(client)
        await asyncio.sleep(0.3)
        await call(client)

    asyncio.run(views())
    assert endpoint.connections == 2


@EXTRA
def test_async_an_answer_closed_before_its_end_closes_its_connection(endpoint_of):
    endpoint = endpoint_of(slow=True)

    async def views():
        client = _async_client(endpoint.url)
        answer, first = await client.pipe(PageCall(page=b"<p></p>", url="http://shop/"))
        assert first == b"<p>" and not answer.done
        await answer.aclose()
        return await _page_async(client)

    assert asyncio.run(views()) == "<p>2</p>"
    assert endpoint.connections == 2


@EXTRA
def test_async_a_streamed_answer_comes_part_by_part(endpoint_of):
    endpoint = endpoint_of(slow=True)

    async def view():
        client = _async_client(endpoint.url)
        started = time.monotonic()
        answer, first = await client.pipe(PageCall(page=b"<p></p>", url="http://shop/"))
        first_at = time.monotonic() - started
        parts = [first]
        while part := await answer.read():
            parts.append(part)
        await answer.aclose()
        return first_at, parts, answer.done, answer.length

    first_at, parts, done, length = asyncio.run(view())
    assert first_at < 0.25 and parts == [b"<p>", b"1</p>"] and done and length is None


@EXTRA
def test_async_the_pipes_headers(endpoint_of):
    endpoint = endpoint_of(cookie=True)
    visitor = {"cookie": "a=b", "user-agent": "visitor", "accept-encoding": "gzip", "x-other": "o"}

    async def views():
        client = _async_client(endpoint.url, secret="s3cret")
        await _page_async(client, visitor)
        first = {name.lower(): value for name, value in endpoint.headers.items()}
        await _page_async(client)
        return first, {name.lower(): value for name, value in endpoint.headers.items()}

    first, second = asyncio.run(views())
    assert first["cookie"] == "a=b" and first["user-agent"] == "visitor" and first["x-other"] == "o"
    assert first["accept-encoding"] == "identity" and first["authorization"] == "Bearer s3cret"
    assert first["content-type"] == "text/html; charset=utf-8" and first["mariner-url"] == "http://shop/"
    # No client's User-Agent, no cookie kept from the answer
    assert "user-agent" not in second and "cookie" not in second


@EXTRA
def test_async_the_json_call(endpoint_of):
    endpoint = endpoint_of()
    payload = {"html": "<p>é</p>", "request": {"url": "http://shop/", "headers": {"cookie": "a=b"}}, "base": "/shop"}
    answer = asyncio.run(_async_client(endpoint.url, secret="s3cret").post(payload))
    assert answer == PageAnswer(html="<p>1</p>")
    assert endpoint.body == json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    headers = {name.lower(): value for name, value in endpoint.headers.items()}
    assert headers["content-type"] == "application/json"
    assert headers["accept"] == "application/json"
    assert headers["authorization"] == "Bearer s3cret"
    assert "mariner-url" not in headers and "cookie" not in headers and "user-agent" not in headers


@EXTRA
def test_async_each_event_loop_has_its_own_connections(endpoint_of, caplog):
    endpoint = endpoint_of()
    client = _async_client(endpoint.url)
    pages = []

    def in_a_thread():
        pages.append(asyncio.run(_page_async(client)))

    with caplog.at_level(logging.WARNING), warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        # Loops one after the other, then two at once in threads: each its own pool, an ended loop's dropped
        pages.append(asyncio.run(_page_async(client)))
        pages.append(asyncio.run(_page_async(client)))
        threads = [threading.Thread(target=in_a_thread) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(5)
        pages.append(asyncio.run(_page_async(client)))
        gc.collect()
    assert sorted(pages) == [f"<p>{n}</p>" for n in range(1, 6)]
    assert endpoint.connections == 5
    unclosed = [str(warning.message) for warning in caught if "nclosed" in str(warning.message)]
    assert unclosed == [] and [record.getMessage() for record in caplog.records if "nclosed" in record.getMessage()] == []


# A proxy from the environment, on both paths


@pytest.fixture
def env_proxy(monkeypatch):
    """`http_proxy` set to a URL, every other proxy variable unset (so no system proxy is read either)."""

    def use(url: str) -> None:
        for name in ("no_proxy", "all_proxy", "https_proxy", "http_proxy"):
            monkeypatch.delenv(name, raising=False)
            monkeypatch.delenv(name.upper(), raising=False)
        monkeypatch.setenv("http_proxy", url)
        client_module.proxy_for.cache_clear()

    yield use
    client_module.proxy_for.cache_clear()


def _through_wsgi(url: str, call: str) -> str:
    client = _client(url)
    return _page(client) if call == "pipe" else _posted(client)


def _through_asgi(url: str, call: str) -> str:
    client = _async_client(url)
    return asyncio.run(_page_async(client) if call == "pipe" else _posted_async(client))


@pytest.mark.parametrize("call", ["pipe", "json"])
@pytest.mark.parametrize("through", [_through_wsgi, pytest.param(_through_asgi, marks=EXTRA)], ids=["wsgi", "asgi"])
def test_an_environment_proxy_takes_the_call(endpoint_of, env_proxy, through, call):
    # The endpoint server is the proxy: it gets the page endpoint's URL as the request target
    proxy = endpoint_of()
    env_proxy(proxy.url.split("/mfe/")[0])
    assert through("http://mariner.invalid:4000/mfe/_mariner/render", call) == "<p>1</p>"
    assert proxy.targets == ["http://mariner.invalid:4000/mfe/_mariner/page"]

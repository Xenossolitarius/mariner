"""The client's kept connections, against a server of the test's own that counts the connections it accepts."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from mariner_fe import client as client_module
from mariner_fe.client import PageAnswer, PageCall, PageClient
from mariner_fe.config import MarinerConfig


class _Endpoint:
    """A page endpoint answering the page `<p>n</p>`, n the call's number (the JSON form: `{"html": "<p>n</p>"}`);
    `close` how it ends each answer; `headers` and `body` the last call's."""

    def __init__(self, close: str = "keep") -> None:
        self.connections = 0
        self.calls = 0
        self.headers: dict = {}
        self.body = b""
        endpoint = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def setup(self) -> None:
                super().setup()
                endpoint.connections += 1

            def do_POST(self) -> None:
                endpoint.body = self.rfile.read(int(self.headers["Content-Length"]))
                endpoint.headers = dict(self.headers.items())
                endpoint.calls += 1
                piped = self.headers.get("Content-Type", "").startswith("text/html")
                page = f"<p>{endpoint.calls}</p>"
                body = page.encode() if piped else json.dumps({"html": page}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8" if piped else "application/json")
                self.send_header("Content-Length", str(len(body)))
                if close == "header":
                    self.send_header("Connection", "close")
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

    def make(close: str = "keep") -> _Endpoint:
        endpoint = _Endpoint(close)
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

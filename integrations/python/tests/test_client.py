"""The client's kept connections, against a server of the test's own that counts the connections it accepts."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from mariner_fe import client as client_module
from mariner_fe.client import PageClient
from mariner_fe.config import MarinerConfig


class _Endpoint:
    """A page endpoint answering `{"html": "<p>n</p>"}`, n the call's number; `close` how it ends each answer."""

    def __init__(self, close: str = "keep") -> None:
        self.connections = 0
        self.calls = 0
        endpoint = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def setup(self) -> None:
                super().setup()
                endpoint.connections += 1

            def do_POST(self) -> None:
                self.rfile.read(int(self.headers["Content-Length"]))
                endpoint.calls += 1
                body = json.dumps({"html": f"<p>{endpoint.calls}</p>"}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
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


def _client(url: str) -> PageClient:
    return PageClient(MarinerConfig(url=url, timeout=2.0))


def test_page_views_share_one_connection(endpoint_of):
    endpoint = endpoint_of()
    first, second = _client(endpoint.url), _client(endpoint.url)
    assert first.post({}).html == "<p>1</p>"
    assert second.post({}).html == "<p>2</p>"
    assert first.post({}).html == "<p>3</p>"
    assert endpoint.connections == 1


def test_a_server_closing_each_connection_gets_a_new_one(endpoint_of):
    endpoint = endpoint_of("header")
    client = _client(endpoint.url)
    assert [client.post({}).html for _ in range(3)] == ["<p>1</p>", "<p>2</p>", "<p>3</p>"]
    assert endpoint.connections == 3


def test_a_kept_connection_the_server_closed_is_tried_again_once(endpoint_of):
    endpoint = endpoint_of("silent")
    client = _client(endpoint.url)
    assert client.post({}).html == "<p>1</p>"
    # The kept connection is closed at the server's end: the second call finds it so and goes on a new one
    assert client.post({}).html == "<p>2</p>"
    assert endpoint.calls == 2
    assert endpoint.connections == 2


def test_a_connection_idle_too_long_is_not_used_again(endpoint_of, monkeypatch):
    endpoint = endpoint_of()
    client = _client(endpoint.url)
    client.post({})
    monkeypatch.setattr(client_module, "IDLE_SECONDS", 0.0)
    client.post({})
    assert endpoint.connections == 2

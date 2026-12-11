# frozen_string_literal: true

require_relative "test_helper"

# The client's kept connections and what it sends, against a server of the test's own that counts the connections it
# accepts
class ClientTest < Minitest::Test
  def setup
    Mariner::Connections.clear
    @endpoints = []
  end

  def teardown
    Mariner::Connections.idle_seconds = nil
    Mariner::Connections.clear
    @endpoints.each(&:stop)
  end

  def endpoint(close = :keep, **options)
    StubEndpoint.new(close, **options).tap { |made| @endpoints << made }
  end

  def client(url, **settings)
    Mariner::PageClient.new(Mariner::Config.new(url: url, timeout: 2.0, **settings))
  end

  def call(**fields)
    Mariner::PageCall.new(page: '<mariner-island ssr name="cart"></mariner-island>', url: "http://shop/", **fields)
  end

  # One call's answer read to its end
  def page(client, **fields)
    answer = client.pipe(call(**fields))
    parts = []
    while (part = answer.read)
      parts << part
    end
    parts.join
  ensure
    answer&.close
  end

  def test_page_views_share_one_connection
    server = endpoint
    first = client(server.url)
    second = client(server.url)
    assert_equal "<p>1</p>", page(first)
    assert_equal "<p>2</p>", page(second)
    assert_equal "<p>3</p>", page(first)
    assert_equal 1, server.connections
  end

  def test_a_server_closing_each_connection_gets_a_new_one
    server = endpoint(:header)
    piped = client(server.url)
    assert_equal ["<p>1</p>", "<p>2</p>", "<p>3</p>"], Array.new(3) { page(piped) }
    assert_equal 3, server.connections
  end

  def test_a_kept_connection_the_server_closed_is_tried_again_once
    server = endpoint(:silent)
    piped = client(server.url)
    assert_equal "<p>1</p>", page(piped)
    sleep 0.05 # the server's close reaches the client's socket
    assert_equal "<p>2</p>", page(piped)
    assert_equal 2, server.calls
    assert_equal 2, server.connections
  end

  def test_a_connection_idle_too_long_is_not_used_again
    server = endpoint
    piped = client(server.url)
    page(piped)
    Mariner::Connections.idle_seconds = 0
    page(piped)
    assert_equal 2, server.connections
  end

  def test_an_answer_closed_before_its_end_closes_its_connection
    server = endpoint
    piped = client(server.url)
    piped.pipe(call).close
    assert_equal "<p>2</p>", page(piped)
    assert_equal 2, server.connections
  end

  def test_what_goes_on_the_wire
    server = endpoint
    visitor = {
      "cookie" => "session=1", "mariner-release" => "cart@v2", "accept-language" => "hr",
      # The call's own: never the visitor's
      "host" => "evil.example", "authorization" => "Basic x", "accept-encoding" => "gzip", "mariner-proxy" => "1",
      "mariner-url" => "http://evil.example/", "content-type" => "text/plain"
    }
    page(client(server.url, secret: "s3"), headers: visitor, page_headers: { "cache-control" => "private" },
                                            base: "/shop", stream: "in-order")
    sent = server.requests.last
    assert_equal "text/html; charset=utf-8", sent["content-type"]
    assert_equal "http://shop/", sent["mariner-url"]
    assert_equal "/shop", sent["mariner-base"]
    assert_equal "in-order", sent["mariner-stream"]
    assert_equal "private", sent["mariner-page-cache-control"]
    assert_equal "Bearer s3", sent["authorization"]
    assert_equal "identity", sent["accept-encoding"]
    assert_equal "127.0.0.1:#{server.url[/:(\d+)/, 1]}", sent["host"]
    assert_equal ["session=1", "cart@v2", "hr"], sent.values_at("cookie", "mariner-release", "accept-language")
    refute sent.key?("mariner-proxy")
    # No User-Agent forwarded: none of Net::HTTP's either; buffered: no Mariner-Stream, no base, no secret
    refute sent.key?("user-agent")
    page(client(server.url), headers: { "user-agent" => "Browser/1" })
    sent = server.requests.last
    assert_equal "Browser/1", sent["user-agent"]
    refute sent.key?("mariner-stream")
    refute sent.key?("mariner-base")
    refute sent.key?("authorization")
  end

  # The JSON form (`post`): 78c191d's tests, its answer read whole on the same kept connections

  def test_page_views_share_one_connection_in_the_json_form
    server = endpoint(json: true)
    first = client(server.url)
    second = client(server.url)
    assert_equal "<p>1</p>", first.post({}).html
    assert_equal "<p>2</p>", second.post({}).html
    assert_equal "<p>3</p>", first.post({}).html
    assert_equal 1, server.connections
  end

  def test_a_server_closing_each_connection_gets_a_new_one_in_the_json_form
    server = endpoint(:header, json: true)
    page = client(server.url)
    assert_equal ["<p>1</p>", "<p>2</p>", "<p>3</p>"], Array.new(3) { page.post({}).html }
    assert_equal 3, server.connections
  end

  def test_a_kept_connection_the_server_closed_is_tried_again_once_in_the_json_form
    server = endpoint(:silent, json: true)
    page = client(server.url)
    assert_equal "<p>1</p>", page.post({}).html
    sleep 0.05 # the server's close reaches the client's socket
    assert_equal "<p>2</p>", page.post({}).html
    assert_equal 2, server.calls
    assert_equal 2, server.connections
  end

  def test_a_connection_idle_too_long_is_not_used_again_in_the_json_form
    server = endpoint(json: true)
    page = client(server.url)
    page.post({})
    Mariner::Connections.idle_seconds = 0
    page.post({})
    assert_equal 2, server.connections
  end

  def test_what_goes_on_the_wire_in_the_json_form
    server = endpoint(json: true)
    payload = { html: "<p>é</p>", request: { url: "http://shop/", headers: { "cookie" => "session=1" } }, base: "/shop" }
    answer = client(server.url, secret: "s3").post(payload)
    sent = server.requests.last
    assert_equal "application/json", sent["content-type"]
    assert_equal "application/json", sent["accept"]
    assert_equal "Bearer s3", sent["authorization"]
    # The payload is the body; the visitor's headers go in it, not on the call
    assert_equal JSON.parse(JSON.generate(payload)), JSON.parse(server.bodies.last)
    refute sent.key?("cookie")
    refute sent.key?("mariner-url")
    assert_equal ["<p>1</p>", true, []], [answer.html, answer.rendered, answer.islands]
  end
end

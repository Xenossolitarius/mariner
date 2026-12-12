# frozen_string_literal: true

require_relative "test_helper"

# The page endpoint over a Unix domain socket (`MARINER_RENDER_SOCKET`, `socket`), against a second fake listening on
# one: its echo's `socket` is the call's `Host` header and the number of the connection the call came on
class SocketTest < Minitest::Test
  include FixtureTest

  URL = "https://shop.example/product/1"
  PROXIES = %w[http_proxy HTTP_PROXY https_proxy HTTPS_PROXY all_proxy ALL_PROXY no_proxy NO_PROXY].freeze

  def setup
    super
    skip "the temp dir's path is too long for a socket (#{Dir.tmpdir}): set TMPDIR to a shorter one" unless Fixture.socket_fixture
    Mariner::Connections.clear
    @warnings = Warnings.new
  end

  def teardown
    Mariner::Connections.clear
  end

  # The socket fake's render URL (`http://localhost/mariner/_mariner/render`) and its socket
  def socket_url
    Fixture.socket_fixture[0]
  end

  def socket
    Fixture.socket_fixture[1]
  end

  def pages(url: socket_url, socket: self.socket, **settings)
    Mariner::Pages.new(Mariner::Config.new(url: url, secret: Fixture::SECRET, socket: socket, **settings), logger: @warnings)
  end

  def headers_for(page)
    { "content-type" => "text/html; charset=utf-8", "content-length" => page.bytesize.to_s, "cache-control" => "private, max-age=60" }
  end

  def render(pages, page = Fixture::PAGE, headers: headers_for(page))
    body = pages.render(page, headers, url: URL, request_headers: { "cookie" => "mariner_seed=s1" })
    [body.force_encoding(Encoding::UTF_8), headers]
  end

  def echo(pages)
    Fixture.echo_of(render(pages).first)
  end

  def test_the_pipe_over_a_socket
    html, headers = render(pages)
    assert_includes html, '<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/fixture/cart/navigator.js">'
    assert_includes html, '<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>'
    echo = Fixture.echo_of(html)
    assert_equal "buffered", echo["stream"]
    assert_equal "localhost", echo["socket"]["host"]
    assert_equal "Bearer #{Fixture::SECRET}", echo["authorization"]
    assert_equal URL, echo["request"]["url"]
    assert_equal "no-cache, private", headers["cache-control"]
    assert_equal html.bytesize.to_s, headers["content-length"]
    assert_empty @warnings.lines
  end

  def test_the_json_form_over_a_socket
    html, headers = render(pages(form: "json"))
    assert_includes html, '<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>'
    echo = Fixture.echo_of(html)
    refute echo.key?("stream")
    assert_equal "localhost", echo["socket"]["host"]
    assert_equal "Bearer #{Fixture::SECRET}", echo["authorization"]
    assert_equal "no-cache, private", headers["cache-control"]
    assert_equal html.bytesize.to_s, headers["content-length"]
    assert_empty @warnings.lines
  end

  %w[in-order any-order].each do |mode|
    define_method("test_a_streamed_page_over_a_socket: #{mode}") do
      page = Fixture::PAGE.sub("<body>", "<body><!-- fixture:pause=200 -->")
      headers = headers_for(page)
      piped = pages(stream: mode).pipe(page, headers, url: URL, request_headers: {})
      parts = []
      begin
        piped.each { |part| parts << part }
      ensure
        piped.close
      end
      # The page before its island, then the rest after the fake's pause
      assert piped.streamed?
      assert_equal 2, parts.size
      assert_includes parts[1], "<fixture-render"
      echo = Fixture.echo_of(parts.join.force_encoding(Encoding::UTF_8))
      assert_equal mode, echo["stream"]
      assert_equal "localhost", echo["socket"]["host"]
      assert_equal "no-store, private", headers["cache-control"]
      refute headers.key?("content-length")
      assert_empty @warnings.lines
    end
  end

  def test_the_host_header_is_the_urls
    {
      "http://mariner.test:8080/mariner/_mariner/render" => "mariner.test:8080",
      "http://127.0.0.1:4950/mariner/_mariner/render" => "127.0.0.1:4950",
      # An https URL: plain HTTP over the socket all the same, the Host as the URL has it
      "https://mariner.test/mariner/_mariner/render" => "mariner.test",
      "https://mariner.test:8443/mariner/_mariner/render" => "mariner.test:8443"
    }.each do |url, host|
      %w[pipe json].each do |form|
        assert_equal host, echo(pages(url: url, form: form))["socket"]["host"], "#{url} #{form}"
      end
    end
    assert_empty @warnings.lines
  end

  def test_calls_reuse_a_kept_connection_to_the_socket
    # Page views one after another, both forms, any URL host: one connection to the socket
    connections = [pages, pages, pages(form: "json"), pages(url: "http://mariner.test/mariner/_mariner/render")]
                  .map { |core| echo(core)["socket"]["connection"] }
    assert_kind_of Integer, connections.first
    assert_equal [connections.first] * 4, connections
  end

  def test_an_islands_redirect_keeps_the_connection
    # The answer, longer than one part, is read to its end though the page goes nowhere
    page = Fixture::REDIRECT_PAGE.sub("</body>", "#{"<p>x</p>" * 50_000}</body>")
    %w[pipe json].each do |form|
      core = pages(form: form, island_redirects: true)
      before = echo(core)["socket"]["connection"]
      assert_equal 302, core.pipe(page, headers_for(page), url: URL, request_headers: {}).status
      assert_equal before, echo(core)["socket"]["connection"], form
    end
    assert_empty @warnings.lines
  end

  def test_a_socket_and_a_tcp_origin_never_share_a_connection
    # One URL (the TCP fake's) with and without the socket: each call goes where its config says, on its own connection
    url = Fixture.render_url
    tcp = Mariner::Pages.new(Mariner::Config.new(url: url, secret: Fixture::SECRET), logger: @warnings)
    echoes = [tcp, pages(url: url), tcp, pages(url: url), tcp].map { |core| echo(core) }
    [0, 2, 4].each { |index| refute echoes[index].key?("socket"), index }
    assert_equal url[%r{//([^/]+)}, 1], echoes[1]["socket"]["host"]
    assert_equal echoes[1]["socket"]["connection"], echoes[3]["socket"]["connection"]
    assert_empty @warnings.lines
  end

  def test_the_environments_proxy_never_applies_to_a_socket_call
    saved = PROXIES.to_h { |name| [name, ENV.fetch(name, nil)] }
    # A proxy nobody answers on, for every scheme; no exceptions
    PROXIES.each { |name| ENV[name] = name.downcase == "no_proxy" ? nil : "http://127.0.0.1:#{closed_port}" }
    # A host that is not loopback (Net::HTTP skips the proxy for those): a TCP call there would take the proxy
    assert Net::HTTP.new("mariner.test", 80).proxy?
    %w[http://mariner.test https://mariner.test].each do |origin|
      %w[pipe json].each do |form|
        assert_equal "mariner.test", echo(pages(url: "#{origin}/mariner/_mariner/render", form: form))["socket"]["host"]
      end
    end
    assert_empty @warnings.lines
    # The connection itself takes none (with one, Net::HTTP would write the request line in absolute form, which the
    # fake reads all the same, and add the proxy's credentials)
    uri = URI("http://mariner.test/mariner/_mariner/page")
    request = Net::HTTP::Post.new(uri, "Content-Type" => "text/html; charset=utf-8", "Mariner-Url" => URL,
                                       "Authorization" => "Bearer #{Fixture::SECRET}")
    request.body = Fixture::PAGE
    proxied = nil
    Mariner::Connections.request(uri, request, 2.0, socket: socket) do |http, response|
      proxied = http.proxy?
      assert_equal "200", response.code
      response.body
    end
    assert_equal false, proxied
  ensure
    saved&.each { |name, value| ENV[name] = value }
  end

  { "a missing socket" => :missing, "a socket nobody listens on" => :refused }.each do |failure, kind|
    %w[pipe json].each do |form|
      define_method("test_a_failure_leaves_the_islands_to_the_browser: #{failure}, #{form}") do
        path = Fixture.socket_path("#{kind}.sock")
        # A socket file left by a server gone: connecting is refused
        UNIXServer.new(path).close if kind == :refused
        page = Fixture::PAGE
        headers = headers_for(page)
        html, = render(pages(socket: path, form: form), page, headers: headers)
        assert_includes html, '<mariner-island name="cart" props='
        refute_includes html, "ssr"
        assert_equal html.bytesize.to_s, headers["content-length"]
        assert_equal "private, max-age=60", headers["cache-control"]
        assert_equal 1, @warnings.lines.size
        assert_includes @warnings.lines.first,
                        "Mariner: the page endpoint failed, the page's islands render in the browser: " \
                        "the page endpoint did not answer (Failed to open a connection to the socket #{path} ("
      ensure
        FileUtils.rm_f(path) if path
      end
    end
  end

  def test_the_socket_setting
    assert_equal "", Mariner::Config.new.socket
    assert_equal "", Mariner::Config.from_env({}).socket
    assert_equal "/run/mariner/m.sock", Mariner::Config.from_env({ "MARINER_RENDER_SOCKET" => " /run/mariner/m.sock " }).socket
    assert_equal "/own.sock", Mariner::Config.from_env({ "MARINER_RENDER_SOCKET" => "/run/m.sock" }, socket: "/own.sock").socket
    # Off with an empty setting, whatever the environment says
    assert_equal "", Mariner::Config.from_env({ "MARINER_RENDER_SOCKET" => "/run/m.sock" }, socket: "").socket
    # `config.mariner.socket` in Rails (the Railtie passes `Config`'s members)
    assert_includes Mariner::Config.members, :socket
  end

  def test_the_socket_buffer_setting
    buffer = ->(value) { Mariner::Config.from_env({ "MARINER_RENDER_SOCKET_BUFFER" => value }) }
    # Unset or empty: 128 KiB
    assert_equal 131_072, Mariner::Config::DEFAULT_SOCKET_BUFFER
    [Mariner::Config.new, Mariner::Config.new(socket_buffer: nil), Mariner::Config.from_env({}), buffer.(""), buffer.("  ")]
      .each { |config| assert_equal 131_072, config.socket_buffer }
    # Off: the system's buffers as they are (0)
    ["0", "off", "OFF", " Off ", "none", "None", "false", "FALSE", "no", "No", "0k", "00"].each do |value|
      assert_equal 0, buffer.(value).socket_buffer, value
      assert_nil buffer.(value).invalid_socket_buffer, value
    end
    [0, false].each { |value| assert_equal 0, Mariner::Config.new(socket_buffer: value).socket_buffer, value.inspect }
    # Sizes: bytes, or k and m (binary, any case, kb/kib/mb/mib too), at least 1024
    {
      "1024" => 1024, "131072" => 131_072, " 65536 " => 65_536, "1k" => 1024, "128k" => 131_072, "128K" => 131_072,
      "128kb" => 131_072, "128KB" => 131_072, "128kib" => 131_072, "128KiB" => 131_072, "1m" => 1_048_576,
      "1M" => 1_048_576, "1mb" => 1_048_576, "2MiB" => 2_097_152, "256k" => 262_144
    }.each do |value, bytes|
      config = buffer.(value)
      assert_equal bytes, config.socket_buffer, value
      assert_nil config.invalid_socket_buffer, value
    end
    assert_equal 262_144, Mariner::Config.new(socket_buffer: 262_144).socket_buffer
    # The config field over the environment (nil: the environment's)
    assert_equal 0, Mariner::Config.from_env({ "MARINER_RENDER_SOCKET_BUFFER" => "1m" }, socket_buffer: "off").socket_buffer
    assert_equal 262_144, Mariner::Config.from_env({ "MARINER_RENDER_SOCKET_BUFFER" => "off" }, socket_buffer: "256k").socket_buffer
    assert_equal 131_072, Mariner::Config.from_env({ "MARINER_RENDER_SOCKET_BUFFER" => "off" }, socket_buffer: "").socket_buffer
    assert_equal 1_048_576, Mariner::Config.from_env({ "MARINER_RENDER_SOCKET_BUFFER" => "1m" }, socket_buffer: nil).socket_buffer
    overridden = Mariner::Config.from_env({ "MARINER_RENDER_SOCKET_BUFFER" => "lots" }, socket_buffer: "64k")
    assert_equal 65_536, overridden.socket_buffer
    assert_nil overridden.invalid_socket_buffer
    # `config.mariner.socket_buffer` in Rails
    assert_includes Mariner::Config.members, :socket_buffer
  end

  def test_an_invalid_socket_buffer_is_warned_once_and_the_default_used
    %w[lots 1023 512 1 -1 -128k 1.5m 0.5k 1g 128kbs 128kk k 0x400 1e6].push("128 k").each do |value|
      config = Mariner::Config.from_env({ "MARINER_RENDER_SOCKET_BUFFER" => " #{value} " })
      assert_equal 131_072, config.socket_buffer, value
      assert_equal value, config.invalid_socket_buffer
      warnings = Warnings.new
      Mariner::Pages.new(config, logger: warnings)
      assert_equal ["Mariner: MARINER_RENDER_SOCKET_BUFFER=#{value} is not a size (bytes, or a number with k or m, at " \
                    "least 1024) or off; 131072 bytes are used"], warnings.lines
    end
    # From the config field too (named by its variable, as the other settings' warnings are)
    assert_equal 131_072, Mariner::Config.new(socket_buffer: 512).socket_buffer
    assert_equal "512", Mariner::Config.new(socket_buffer: 512).invalid_socket_buffer
    # The calls go on with the default: the page rendered over a connection with 128 KiB buffers or more
    core = pages(socket_buffer: "lots")
    assert_equal 1, @warnings.lines.size
    html, = render(core)
    assert_includes html, "<fixture-render"
    assert_equal 1, @warnings.lines.size
    assert_buffers_at_least 131_072, buffers_of(kept_connection(core.config, 131_072))
    # A valid value or none: no warning
    warnings = Warnings.new
    ["", "off", "64k", "2048"].each { |value| Mariner::Pages.new(Mariner::Config.new(socket_buffer: value), logger: warnings) }
    assert_empty warnings.lines
  end

  def test_a_socket_connection_raises_its_buffers
    system = system_buffers
    # macOS gives a Unix socket 8 KiB (`net.local.stream.recvspace`, `sendspace`): below the default, raised
    assert_operator system.max, :<, 131_072 if macos?
    # The client's own socket, as the page view through the gem's middleware core connected and kept it
    { "" => 131_072, "256k" => 262_144, "64k" => 65_536 }.each do |setting, size|
      core = pages(socket_buffer: setting)
      html, = render(core)
      assert_includes html, "<fixture-render"
      buffers = buffers_of(kept_connection(core.config, size))
      # Raised where the system's are smaller, never lowered (Linux's ~208 KiB stays); macOS reads back the size
      assert_buffers_at_least size, buffers
      buffers.zip(system).each { |value, own| assert_operator value, :>=, own, setting }
      assert_equal [size, size], buffers, setting if macos?
    end
    # Off: the system's, as a socket nobody sized has them (macOS: 8192)
    core = pages(socket_buffer: "off")
    render(core)
    assert_equal system, buffers_of(kept_connection(core.config, 0))
    assert_empty @warnings.lines
  end

  def test_kept_connections_keep_their_buffers
    counting_buffers do |sizes|
      core = pages
      connections = Array.new(3) { echo(core)["socket"]["connection"] }
      # One connection, its buffers raised once as it connected: nothing per request
      assert_equal [connections.first] * 3, connections
      assert_equal [131_072], sizes
      # Another size is another connection (kept connections are keyed by the socket and the size)
      other = echo(pages(socket_buffer: "256k"))["socket"]["connection"]
      refute_equal connections.first, other
      assert_equal [131_072, 262_144], sizes
      # Off: a connection of its own, its buffers untouched
      off = echo(pages(socket_buffer: "off"))["socket"]["connection"]
      refute_includes [connections.first, other], off
      # Each again on its kept connection, nothing sized
      assert_equal [connections.first, other, off],
                   [pages, pages(socket_buffer: "256k"), pages(socket_buffer: "0")].map { |again| echo(again)["socket"]["connection"] }
      assert_equal [131_072, 262_144], sizes
    end
    assert_empty @warnings.lines
  end

  def test_tcp_calls_set_no_buffers
    url = Fixture.render_url
    counting_buffers do |sizes|
      # A size given, or the default, and no socket: TCP to the URL as before
      [Mariner::Config.new(url: url, secret: Fixture::SECRET, socket_buffer: "1m"),
       Mariner::Config.from_env({ "MARINER_RENDER_URL" => url, "MARINER_RENDER_SECRET" => Fixture::SECRET,
                                  "MARINER_RENDER_SOCKET_BUFFER" => "256k" }),
       Mariner::Config.new(url: url, secret: Fixture::SECRET)].each do |config|
        %w[pipe json].each do |form|
          refute echo(Mariner::Pages.new(config.with(form: form), logger: @warnings)).key?("socket")
        end
      end
      assert_empty sizes
    end
    # Net::HTTP's own connections on TCP sockets, kept by origin with no size
    uri = URI(url)
    kept = Mariner::Connections.instance_variable_get(:@idle)[[uri.scheme, uri.host, uri.port]].map(&:first)
    refute_empty kept
    kept.each do |http|
      assert_instance_of Net::HTTP, http
      assert_instance_of TCPSocket, http.instance_variable_get(:@socket).io
    end
    assert_empty @warnings.lines
  end

  def test_buffers_that_cannot_be_raised_are_no_failed_call
    Mariner::SocketHTTP.buffers_warned = false
    # Neither read nor set: the socket as it is, the first failure in the process one warning
    socket = Unsizable.new
    assert_same socket, Mariner::SocketHTTP.grow_buffers(socket, 131_072, @warnings)
    Mariner::SocketHTTP.grow_buffers(socket, 131_072, @warnings)
    assert_equal ["Mariner: a Unix socket's SO_RCVBUF could not be raised to 131072 bytes, the connection goes on with " \
                  "the system's (Errno::ENOPROTOOPT: #{Errno::ENOPROTOOPT.new.message})"], @warnings.lines
    # A real call whose buffers cannot be set (4 GiB: more than setsockopt's int takes): the page rendered all the same,
    # on a connection with the system's buffers
    Mariner::SocketHTTP.buffers_warned = false
    @warnings = Warnings.new
    core = pages(socket_buffer: "4096m")
    html, = render(core)
    assert_includes html, '<fixture-render app="cart">'
    assert_equal system_buffers, buffers_of(kept_connection(core.config, 4096 * 1024 * 1024))
    assert_equal 1, @warnings.lines.size
    assert @warnings.lines.first.start_with?("Mariner: a Unix socket's SO_RCVBUF could not be raised to 4294967296 " \
                                             "bytes, the connection goes on with the system's (RangeError: "),
           @warnings.lines.first
    # Another new connection failing alike: no second warning
    html, = render(pages(socket_buffer: "8192m"))
    assert_includes html, '<fixture-render app="cart">'
    assert_equal 1, @warnings.lines.size
  ensure
    Mariner::SocketHTTP.buffers_warned = false
  end

  private

  # A socket whose buffers can be neither read nor set
  class Unsizable
    def getsockopt(*)
      raise Errno::ENOPROTOOPT
    end

    def setsockopt(*)
      raise Errno::EINVAL
    end
  end

  def macos?
    RUBY_PLATFORM.include?("darwin")
  end

  # A new Unix stream socket's receive and send buffers: the system's
  def system_buffers
    socket = Socket.new(:UNIX, :STREAM)
    %i[RCVBUF SNDBUF].map { |option| socket.getsockopt(:SOCKET, option).int }
  ensure
    socket&.close
  end

  # The receive and send buffers of a connection the client made, read from its own socket
  def buffers_of(http)
    io = http.instance_variable_get(:@socket).io
    %i[RCVBUF SNDBUF].map { |option| io.getsockopt(:SOCKET, option).int }
  end

  # The connection a page view through `config` kept for the next one (kept by the socket and the buffers' size)
  def kept_connection(config, size)
    kept = Mariner::Connections.instance_variable_get(:@idle)[["unix", config.socket, size]]
    refute_empty kept, "no connection kept for #{config.socket} with #{size}-byte buffers"
    kept.last.first
  end

  def assert_buffers_at_least(size, buffers)
    buffers.each { |value| assert_operator value, :>=, size }
  end

  # The sizes `SocketHTTP.grow_buffers` was called with while the block runs (it still sizes the socket)
  def counting_buffers
    sizes = []
    original = Mariner::SocketHTTP.method(:grow_buffers)
    Mariner::SocketHTTP.define_singleton_method(:grow_buffers) do |socket, size, logger = nil|
      sizes << size
      original.call(socket, size, logger)
    end
    yield sizes
  ensure
    Mariner::SocketHTTP.define_singleton_method(:grow_buffers, original) if original
  end

  def closed_port
    server = TCPServer.new("127.0.0.1", 0)
    port = server.addr[1]
    server.close
    port
  end
end

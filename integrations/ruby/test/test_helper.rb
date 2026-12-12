# frozen_string_literal: true

$LOAD_PATH.unshift File.expand_path("../lib", __dir__)

require "fileutils"
require "json"
require "logger"
require "socket"
require "stringio"
require "tmpdir"
require "minitest/autorun"
require "mariner"

# The fake page endpoint (`integrations/fixtures/page-endpoint.mjs`), started once for the test run with `SECRET`; it
# exits when its stdin closes (this process went away)
module Fixture
  SECRET = "fixture-secret"
  SCRIPT = File.expand_path("../../fixtures/page-endpoint.mjs", __dir__)
  ECHO = %r{<script type="application/json" id="fixture-echo"[^>]*>(.*?)</script>}m
  PAGE = "<!doctype html><html><head><title>Shop</title></head><body>" \
         "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\">Loading…</mariner-island>" \
         "</body></html>"
  # The page with an island that redirects to `/login?next=1` before its own
  REDIRECT = '<mariner-island ssr name="redirect-login" props="{&quot;to&quot;:&quot;/login?next=1&quot;}"></mariner-island>'
  REDIRECT_PAGE = PAGE.sub("<body>", "<body>#{REDIRECT}").freeze

  module_function

  # Node, from `NODE` or the `PATH`; nil without it (the fake's tests are skipped)
  def node
    return ENV["NODE"] unless ENV["NODE"].to_s.empty?

    ENV.fetch("PATH", "").split(File::PATH_SEPARATOR).map { |dir| File.join(dir, "node") }.find { |path| File.executable?(path) }
  end

  # The fake's render URL (its page endpoint is the sibling `…/_mariner/page`)
  def render_url
    @render_url ||= begin
      io = IO.popen([node, SCRIPT, "--secret", SECRET], "r+")
      line = io.gets.to_s
      raise "the fake page endpoint did not start: #{line.inspect}" unless line.start_with?("ready ")

      at_exit do
        io.close_write
        io.close
      end
      line.delete_prefix("ready ").strip
    end
  end

  # The longest Unix domain socket path macOS takes (Linux: 107)
  SOCKET_MAX = 103

  # A second fake on a Unix domain socket (`--socket`), in a temp dir of its own (`Dir.tmpdir`: `TMPDIR`) removed when
  # it exits: [its render URL (`http://localhost/mariner/_mariner/render`), the socket's path]; nil when that path would
  # be too long for a socket
  def socket_fixture
    return @socket_fixture if defined?(@socket_fixture)

    dir = Dir.mktmpdir("mrb")
    path = File.join(dir, "f.sock")
    if path.bytesize > SOCKET_MAX
      FileUtils.remove_entry(dir)
      return @socket_fixture = nil
    end
    io = IO.popen([node, SCRIPT, "--secret", SECRET, "--socket", path], "r+")
    line = io.gets.to_s
    at_exit do
      io.close_write
      io.close
      FileUtils.remove_entry(dir)
    end
    raise "the fake page endpoint did not start on #{path}: #{line.inspect}" unless line.start_with?("ready ")

    @socket_fixture = [line.delete_prefix("ready ").strip, path]
  end

  # A path for a socket next to the fake's (in its temp dir, removed with it)
  def socket_path(name)
    File.join(File.dirname(socket_fixture[1]), name)
  end

  # What the fake read from the call, from the echo script it put in the page's head
  def echo_of(html)
    match = ECHO.match(html)
    raise "the page has no fixture echo: the fake did not render it" unless match

    JSON.parse(match[1])
  end
end

# A test against the fake: skipped without Node
module FixtureTest
  def setup
    skip "node is not installed: the fake page endpoint needs it" unless Fixture.node
    super
  end
end

# A logger keeping its warnings
class Warnings < Logger
  def initialize
    @io = StringIO.new
    super(@io, level: Logger::WARN, formatter: ->(_severity, _time, _program, message) { "#{message}\n" })
  end

  def lines
    @io.string.lines.map(&:chomp)
  end
end

# A page endpoint of the test's own on a raw `TCPServer`, counting the connections it accepts and keeping each call's
# request headers (names lower case) and body: every call answered `<p>n</p>` (n the call's number) as `type` (`json`:
# the JSON form's answer, `{"html":"<p>n</p>"}`); `close` how it ends each answer: `:keep`, `:header`
# (`Connection: close`) or `:silent` (closed after the answer without saying so, as an idle timeout does)
class StubEndpoint
  attr_reader :connections, :calls, :requests, :bodies, :url

  def initialize(close = :keep, type: "text/html; charset=utf-8", json: false)
    @close = close
    @type = json ? "application/json" : type
    @json = json
    @connections = 0
    @calls = 0
    @requests = []
    @bodies = []
    @server = TCPServer.new("127.0.0.1", 0)
    @url = "http://127.0.0.1:#{@server.addr[1]}/mfe/_mariner/render"
    @thread = Thread.new { accept }
  end

  def stop
    @thread.kill
    @server.close
  end

  private

  def accept
    loop do
      socket = @server.accept
      @connections += 1
      Thread.new(socket) { |client| serve(client) }
    end
  rescue IOError, SystemCallError
    nil
  end

  def serve(socket)
    while (line = socket.gets)
      next if line.strip.empty?

      headers = {}
      while (header = socket.gets) && header != "\r\n"
        name, value = header.split(":", 2)
        headers[name.strip.downcase] = value.to_s.strip
      end
      @bodies << socket.read(headers["content-length"].to_i)
      @requests << headers
      @calls += 1
      body = "<p>#{@calls}</p>"
      body = JSON.generate(html: body) if @json
      head = "HTTP/1.1 200 OK\r\nContent-Type: #{@type}\r\nContent-Length: #{body.bytesize}\r\n"
      head += "Connection: close\r\n" if @close == :header
      socket.write("#{head}\r\n#{body}")
      break unless @close == :keep
    end
  rescue IOError, SystemCallError
    nil
  ensure
    socket.close
  end
end

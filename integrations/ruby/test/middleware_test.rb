# frozen_string_literal: true

require_relative "test_helper"
require "rack"
require "rack/mock_request"
require "tmpdir"

# The Rack middleware around plain Rack apps
class MiddlewareTest < Minitest::Test
  include FixtureTest

  ISLAND = '<mariner-island ssr name="cart"></mariner-island>'
  PAGE = "<!doctype html><html><head></head><body>#{ISLAND}</body></html>".freeze

  # A streamed body: `each` only
  class Streamed
    def each
      yield "<!doctype html><html><head></head><body>"
      yield "#{ISLAND}</body></html>"
    end
  end

  def setup
    super
    @warnings = Warnings.new
    @dir = Dir.mktmpdir("mariner-ruby-")
    File.write(File.join(@dir, "static-page.html"), PAGE)
  end

  def teardown
    FileUtils.remove_entry(@dir) if @dir
  end

  def app(secret: Fixture::SECRET, base: "/shop", &block)
    inner = block || lambda do |env|
      case env["PATH_INFO"]
      when "/page"
        [200, { "content-type" => "text/html; charset=utf-8", "set-cookie" => "session=1; Path=/" }, env["REQUEST_METHOD"] == "HEAD" ? [] : [PAGE]]
      when "/streamed" then [200, { "content-type" => "text/html" }, Streamed.new]
      when "/missing" then [404, { "content-type" => "text/html" }, [ISLAND]]
      when "/data" then [200, { "content-type" => "application/json" }, [JSON.generate(html: ISLAND)]]
      else Rack::Files.new(@dir).call(env)
      end
    end
    config = Mariner::Config.new(url: Fixture.render_url, secret: secret, base: base)
    Rack::Lint.new(Mariner::Middleware.new(Rack::Lint.new(inner), config, logger: @warnings))
  end

  def request(path, method: "GET", app: self.app, **env)
    Rack::MockRequest.new(app).request(method, path, env)
  end

  def test_a_page_is_rendered
    response = request("/page?x=1", "HTTP_COOKIE" => "session=1", "HTTP_ACCEPT_LANGUAGE" => "hr")
    assert_equal 200, response.status
    assert_includes response.body, '<fixture-render app="cart">{}</fixture-render>'
    echo = Fixture.echo_of(response.body)
    assert_equal "http://example.org/page?x=1", echo["request"]["url"]
    assert_equal({ "cookie" => "session=1", "accept-language" => "hr" }, echo["request"]["headers"])
    assert_equal "/shop", echo["base"]
    assert_equal "no-store, private", response.headers["cache-control"]
    assert_equal "Cookie", response.headers["vary"]
    assert_equal ["session=1; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], response.headers["set-cookie"]
    assert_equal response.body.bytesize.to_s, response.headers["content-length"]
    assert_empty @warnings.lines
  end

  def test_what_is_not_a_page_passes
    assert_includes request("/streamed").body, ISLAND
    missing = request("/missing")
    assert_equal 404, missing.status
    assert_equal ISLAND, missing.body
    assert_includes request("/data").body, "<mariner-island ssr name="
    assert_includes request("/static-page.html").body, ISLAND
    refute_includes Array(request("/page", method: "HEAD").headers["set-cookie"]).join, "mariner_seed"
    assert_empty @warnings.lines
  end

  def test_proxy_mode_adds_the_base_and_calls_nothing
    response = request("/page", "HTTP_MARINER_PROXY" => "1")
    assert_includes response.body, ISLAND
    refute_includes response.body, "fixture-echo"
    assert_equal "/shop", response.headers["mariner-base"]
    assert_nil request("/data", "HTTP_MARINER_PROXY" => "1").headers["mariner-base"]
  end

  def test_a_failure_leaves_the_islands_to_the_browser
    response = request("/page", app: app(secret: "wrong"))
    assert_equal 200, response.status
    assert_includes response.body, '<mariner-island name="cart"></mariner-island>'
    assert_equal ["session=1; Path=/"], Array(response.headers["set-cookie"])
    assert_includes @warnings.lines.first, "the page endpoint answered 401"
  end
end

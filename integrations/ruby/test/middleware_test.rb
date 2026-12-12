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

  def app(secret: Fixture::SECRET, base: "/shop", stream: "buffered", form: "pipe", island_redirects: false, &block)
    inner = block || lambda do |env|
      case env["PATH_INFO"]
      when "/page"
        [200, { "content-type" => "text/html; charset=utf-8", "set-cookie" => "session=1; Path=/" }, env["REQUEST_METHOD"] == "HEAD" ? [] : [PAGE]]
      when "/streamed" then [200, { "content-type" => "text/html" }, Streamed.new]
      when "/redirect"
        [200, { "content-type" => "text/html", "etag" => '"page"', "set-cookie" => "session=1; Path=/" }, [Fixture::REDIRECT_PAGE]]
      when "/missing" then [404, { "content-type" => "text/html" }, [ISLAND]]
      when "/data" then [200, { "content-type" => "application/json" }, [JSON.generate(html: ISLAND)]]
      else Rack::Files.new(@dir).call(env)
      end
    end
    config = Mariner::Config.new(url: Fixture.render_url, secret: secret, base: base, stream: stream, form: form,
                                 island_redirects: island_redirects)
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
    assert_nil response.headers["mariner-island-redirects"]
    response = request("/page", app: app(island_redirects: true), "HTTP_MARINER_PROXY" => "1")
    assert_equal "1", response.headers["mariner-island-redirects"]
  end

  %w[pipe json].each do |form|
    define_method("test_an_islands_redirect_is_the_pages: #{form}") do
      response = request("/redirect", app: app(form: form, island_redirects: true))
      assert_equal 302, response.status
      assert_equal "/login?next=1", response.headers["location"]
      assert_equal "no-store", response.headers["cache-control"]
      assert_equal ["session=1; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], response.headers["set-cookie"]
      assert_empty response.body
      %w[content-type etag].each { |name| assert_nil response.headers[name], name }
      assert_empty @warnings.lines
    end

    define_method("test_an_islands_redirect_not_asked_for_is_the_browsers: #{form}") do
      response = request("/redirect", app: app(form: form))
      assert_equal 200, response.status
      assert_nil response.headers["location"]
      assert_includes response.body, '<mariner-island name="redirect-login"'
      assert_equal 1, @warnings.lines.size
      assert_includes @warnings.lines.first, "redirect-login"
    end
  end

  # The middleware called as a server calls it, under `Rack::Lint`: the response, its body not read yet
  def served(page, stream)
    inner = ->(_env) { [200, { "content-type" => "text/html; charset=utf-8" }, [page]] }
    app(stream: stream, &inner).call(Rack::MockRequest.env_for("/page"))
  end

  def test_a_buffered_answer_is_read_whole
    status, headers, body = served(PAGE, "buffered")
    # Rack::Lint's body over the Array: what Rack::ETag reads whole
    assert_equal 200, status
    assert body.respond_to?(:to_ary)
    html = body.to_ary.join
    assert_includes html, "<fixture-render"
    assert_equal html.bytesize.to_s, headers["content-length"]
  end

  # No server of the framework among the test gems (Puma, Falcon): the body's `each` is timed as a server calls it
  def test_a_streamed_answer_goes_out_as_it_arrives
    page = PAGE.sub("<body>", "<body><!-- fixture:pause=600 -->")
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    status, headers, body = served(page, "in-order")
    arrived = []
    begin
      body.each { |part| arrived << [part, Process.clock_gettime(Process::CLOCK_MONOTONIC) - started] }
    ensure
      body.close
    end
    # The page before its island before the fake's pause ended, the rest after it
    assert_equal 200, status
    refute body.respond_to?(:to_ary)
    assert_operator arrived.first[1], :<, 0.45
    assert_operator arrived.last[1], :>=, 0.6
    refute_includes arrived.first[0], "<mariner-island"
    assert_includes arrived.map(&:first).join, "<fixture-render"
    assert_equal "no-store, private", headers["cache-control"]
    assert_equal "no", headers["x-accel-buffering"]
    refute headers.key?("content-length")
    assert_empty @warnings.lines
  end

  def test_an_answer_that_breaks_off_raises_from_the_body
    page = PAGE.sub("<body>", "<body><!-- fixture:cut -->")
    %w[buffered in-order].each do |stream|
      warnings = @warnings.lines.size
      _, headers, body = served(page, stream)
      parts = []
      # The visitor's client gets the first part, then the server drops the connection
      assert_raises(Mariner::PageEndpointError) { body.each { |part| parts << part } }
      body.close
      assert_equal 1, parts.size, stream
      assert parts.first.start_with?("<!doctype html>")
      assert parts.first.end_with?("<!-- fixture:cut -->")
      # Buffered: the answer's Content-Length stays, longer than what came
      assert_operator headers["content-length"].to_i, :>, parts.join.bytesize if stream == "buffered"
      assert_equal warnings + 1, @warnings.lines.size
      assert_includes @warnings.lines.last, "the page endpoint's answer broke off, the page is cut short"
    end
  end

  def test_a_failure_leaves_the_islands_to_the_browser
    response = request("/page", app: app(secret: "wrong"))
    assert_equal 200, response.status
    assert_includes response.body, '<mariner-island name="cart"></mariner-island>'
    assert_equal ["session=1; Path=/"], Array(response.headers["set-cookie"])
    assert_includes @warnings.lines.first, "the page endpoint answered 401"
  end

  # The JSON form (`form: "json"`): 78c191d's tests, a copy per form of those that make a call

  def test_a_page_is_rendered_in_the_json_form
    response = request("/page?x=1", app: app(form: "json"), "HTTP_COOKIE" => "session=1", "HTTP_ACCEPT_LANGUAGE" => "hr")
    assert_equal 200, response.status
    assert_includes response.body, '<fixture-render app="cart">{}</fixture-render>'
    echo = Fixture.echo_of(response.body)
    assert_equal "http://example.org/page?x=1", echo["request"]["url"]
    assert_equal({ "cookie" => "session=1", "accept-language" => "hr" }, echo["request"]["headers"])
    assert_equal "/shop", echo["base"]
    refute echo.key?("stream")
    assert_equal "no-store, private", response.headers["cache-control"]
    assert_equal "Cookie", response.headers["vary"]
    assert_equal ["session=1; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], response.headers["set-cookie"]
    assert_equal response.body.bytesize.to_s, response.headers["content-length"]
    assert_empty @warnings.lines
  end

  def test_a_failure_leaves_the_islands_to_the_browser_in_the_json_form
    response = request("/page", app: app(secret: "wrong", form: "json"))
    assert_equal 200, response.status
    assert_includes response.body, '<mariner-island name="cart"></mariner-island>'
    assert_equal ["session=1; Path=/"], Array(response.headers["set-cookie"])
    assert_includes @warnings.lines.first, "the page endpoint answered 401"
  end

  def test_the_json_form_buffers_a_streamed_mode
    inner = ->(_env) { [200, { "content-type" => "text/html; charset=utf-8" }, [PAGE]] }
    served = app(stream: "in-order", form: "json", &inner)
    # Warned as the middleware is built, once
    assert_equal ["Mariner: the page endpoint's JSON form is buffered only; MARINER_STREAM=in-order is ignored"], @warnings.lines
    2.times do
      status, headers, body = served.call(Rack::MockRequest.env_for("/page"))
      # The page whole, an Array body with its Content-Length, nothing of a streamed page's
      assert_equal 200, status
      assert body.respond_to?(:to_ary)
      html = body.to_ary.join
      assert_includes html, "<fixture-render"
      refute Fixture.echo_of(html).key?("stream")
      assert_equal html.bytesize.to_s, headers["content-length"]
      refute headers.key?("x-accel-buffering")
    end
    assert_equal 1, @warnings.lines.size
  end
end

# frozen_string_literal: true

require_relative "test_helper"
require "socket"

# The core the middleware uses, against the fake page endpoint
class PagesTest < Minitest::Test
  include FixtureTest

  URL = "https://shop.example/product/1?color=red"
  REQUEST = {
    "cookie" => "session=abc; mariner_release=cart@v2; theme=dark",
    "accept-language" => "hr, en;q=0.8",
    "user-agent" => "minitest",
    "mariner-release" => "cart@v2",
    "x-private" => "not forwarded"
  }.freeze

  def setup
    super
    @warnings = Warnings.new
  end

  def response_headers(page = Fixture::PAGE)
    {
      "content-type" => "text/html; charset=utf-8",
      "content-length" => page.bytesize.to_s,
      "cache-control" => "private, max-age=60",
      "vary" => "Accept-Encoding",
      "set-cookie" => ["session=abc; Path=/"]
    }
  end

  def pages(url: Fixture.render_url, **settings)
    Mariner::Pages.new(Mariner::Config.new(url: url, secret: Fixture::SECRET, **settings), logger: @warnings)
  end

  def render(pages, page = Fixture::PAGE, headers: response_headers(page), request: REQUEST, nonce: nil)
    body = pages.render(page, headers, url: URL, request_headers: request, nonce: nonce)
    [body.force_encoding(Encoding::UTF_8), headers]
  end

  def test_the_answer_is_applied
    html, headers = render(pages)
    assert_includes html, '<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/fixture/cart/navigator.js">'
    assert_includes html, '<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>'
    assert_operator html.index('data-mariner-css="cart"'), :<, html.index("</head>")
    # The request had no seed: the fake drew one
    assert_equal "no-store, private", headers["cache-control"]
    assert_equal "Accept-Encoding, Cookie", headers["vary"]
    assert_equal ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], headers["set-cookie"]
    assert_equal html.bytesize.to_s, headers["content-length"]
    assert_equal "text/html; charset=utf-8", headers["content-type"]
    assert_empty @warnings.lines
  end

  def test_what_the_call_sends
    headers = response_headers.merge("content-security-policy" => "script-src 'nonce-r4nd0m' 'strict-dynamic'")
    request = REQUEST.merge("cookie" => "#{REQUEST["cookie"]}; mariner_seed=s1")
    html, headers = render(pages(base: "/shop"), headers: headers, request: request)
    echo = Fixture.echo_of(html)
    assert_equal({ "url" => URL, "headers" => {
                   "cookie" => "session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1",
                   "mariner-release" => "cart@v2", "accept-language" => "hr, en;q=0.8", "user-agent" => "minitest"
                 } }, echo["request"])
    assert_equal({ "cache-control" => "private, max-age=60",
                   "content-security-policy" => "script-src 'nonce-r4nd0m' 'strict-dynamic'",
                   "vary" => "Accept-Encoding" }, echo["headers"])
    assert_equal "/shop", echo["base"]
    assert_equal "Bearer #{Fixture::SECRET}", echo["authorization"]
    assert_includes html, 'id="fixture-echo" nonce="r4nd0m"'
    # A returning visitor: no cookie drawn, the page's private kept
    assert_equal "no-cache, private", headers["cache-control"]
    assert_equal ["session=abc; Path=/"], headers["set-cookie"]
  end

  def test_a_nonce_given_apart_from_the_headers
    html, = render(pages, nonce: "n0nce")
    assert_includes html, 'id="fixture-echo" nonce="n0nce"'
  end

  def test_forwarded_headers_and_cookies_are_configurable
    html, = render(pages(forward_headers: %w[Cookie X-Private], forward_cookies: %w[mariner_release mariner_seed]))
    assert_equal({ "cookie" => "mariner_release=cart@v2", "x-private" => "not forwarded" }, Fixture.echo_of(html)["request"]["headers"])
  end

  def test_props_and_cargo_are_read_back_by_the_endpoint
    title = "Fish & \"Chips\" <b> </script>   é 漢字"
    page = "<!doctype html><html><head>#{Mariner::Html.cargo("cart", { tip: title })}</head><body>" \
           "#{Mariner::Html.island("cart", { title: title }, fallback: "Loading", id: "cart-1")}</body></html>"
    html, = render(pages, page)
    echo = Fixture.echo_of(html)
    assert_equal [{ "app" => "cart", "id" => "cart-1", "props" => { "title" => title } }], echo["islands"]
    assert_equal({ "cart" => { "tip" => title } }, echo["cargo"])
  end

  def test_the_islands_left_to_the_browser_are_logged
    page = "<html><head></head><body>#{Mariner::Html.island("broken-cart", {}, fallback: "fallback", id: "b-1")}" \
           "#{Mariner::Html.island("cart", {})}</body></html>"
    html, = render(pages, page)
    assert_includes html, '<mariner-island name="broken-cart"'
    assert_includes html, '<fixture-render app="cart">'
    assert_equal ["Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed"], @warnings.lines
  end

  def test_no_call_without_an_island
    # The URL would fail: no call is made
    page = "<html><body><p>No islands</p></body></html>"
    headers = response_headers(page)
    html, = render(pages(url: "http://127.0.0.1:1/_mariner/render"), page, headers: headers)
    assert_equal page, html
    assert_equal "private, max-age=60", headers["cache-control"]
    assert_empty @warnings.lines
    # In any case
    upper = '<html><body><MARINER-ISLAND ssr name="cart"></MARINER-ISLAND></body></html>'
    render(pages(url: "http://127.0.0.1:1/_mariner/render"), upper, headers: response_headers(upper))
    assert_equal 1, @warnings.lines.size
  end

  def test_proxy_mode
    proxying = pages(base: "/shop")
    refute proxying.proxied?(REQUEST)
    assert proxying.proxied?({ "mariner-proxy" => "1" })
    assert pages(proxy: true).proxied?(REQUEST)
    assert_equal "/shop", proxying.for_proxy(response_headers)["mariner-base"]
    assert_equal "/own", proxying.for_proxy({ "content-type" => "text/html", "Mariner-Base" => "/own" })["Mariner-Base"]
    refute proxying.for_proxy({ "content-type" => "application/json" }).key?("mariner-base")
    refute pages.for_proxy({ "content-type" => "text/html" }).key?("mariner-base")
    refute proxying.for_proxy(response_headers).key?("mariner-island-redirects")
    redirecting = pages(island_redirects: true)
    assert_equal "1", redirecting.for_proxy(response_headers)["mariner-island-redirects"]
    own = { "content-type" => "text/html", "Mariner-Island-Redirects" => "0" }
    assert_equal own.dup, redirecting.for_proxy(own)
    refute redirecting.for_proxy({ "content-type" => "application/json" }).key?("mariner-island-redirects")
  end

  # The page with an island that redirects, through `pipe`: the piped page, its body, its headers
  def piped(pages, page = Fixture::REDIRECT_PAGE)
    headers = response_headers(page).merge("ETag" => '"page"', "x-own" => "kept")
    piped = pages.pipe(page, headers, url: URL, request_headers: REQUEST)
    body = piped.streamed? ? piped.read_all : piped.buffered.join
    [piped, body.force_encoding(Encoding::UTF_8), headers]
  end

  %w[pipe json].each do |form|
    define_method("test_an_islands_redirect_is_the_pages: #{form}") do
      page, body, headers = piped(pages(form: form, island_redirects: true))
      assert_equal 302, page.status
      assert_empty body
      # The page's headers but those of its body, the answer's cookies after its own
      assert_equal({ "vary" => "Accept-Encoding", "x-own" => "kept", "location" => "/login?next=1", "cache-control" => "no-store",
                     "set-cookie" => ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"] }, headers)
      assert_empty @warnings.lines
      # No island redirected: the page
      page, body, = piped(pages(form: form, island_redirects: true), Fixture::PAGE)
      assert_equal 200, page.status
      assert_includes body, '<fixture-render app="cart">'
      # Read whole (`render`) there is no status: the page
      body, headers = render(pages(form: form, island_redirects: true), Fixture::REDIRECT_PAGE)
      assert_includes body, '<fixture-render app="cart">'
      refute headers.key?("location")
    end

    define_method("test_an_islands_redirect_not_asked_for_is_the_browsers: #{form}") do
      page, body, headers = piped(pages(form: form))
      assert_equal 200, page.status
      refute headers.key?("location")
      assert_includes body, '<mariner-island name="redirect-login"'
      assert_includes body, '<fixture-render app="cart">'
      assert_equal 1, @warnings.lines.size
      assert_includes @warnings.lines.first, "islands left to the browser: redirect-login: "
    end
  end

  def test_a_streamed_page_has_no_redirect
    # Its status has left
    page, body, headers = piped(pages(stream: "in-order", island_redirects: true))
    assert page.streamed?
    assert_equal 200, page.status
    refute headers.key?("location")
    assert_includes body, '<mariner-island name="redirect-login"'
  end

  def test_which_responses_are_pages
    assert Mariner::Pages.page?("GET", 200, { "content-type" => "text/html; charset=utf-8" })
    assert Mariner::Pages.page?("POST", 200, {})
    assert Mariner::Pages.page?("GET", 200, { "Content-Type" => "TEXT/HTML", "content-encoding" => "identity", "accept-ranges" => "none" })
    refute Mariner::Pages.page?("HEAD", 200, { "content-type" => "text/html" })
    refute Mariner::Pages.page?("GET", 404, { "content-type" => "text/html" })
    refute Mariner::Pages.page?("GET", 200, { "content-type" => "application/json" })
    refute Mariner::Pages.page?("GET", 200, { "content-type" => "text/html", "content-disposition" => "attachment; filename=a.html" })
    refute Mariner::Pages.page?("GET", 200, { "content-type" => "text/html", "content-encoding" => "gzip" })
    refute Mariner::Pages.page?("GET", 200, { "content-type" => "text/html", "accept-ranges" => "bytes" })
  end

  def test_vary_is_merged
    assert_equal "Cookie", Mariner::Pages.merged_vary(nil, "Cookie")
    assert_equal "Accept-Encoding, Cookie", Mariner::Pages.merged_vary("Accept-Encoding", "Cookie")
    assert_equal "cookie, Accept", Mariner::Pages.merged_vary("cookie", "Cookie, Accept")
    assert_equal "*", Mariner::Pages.merged_vary("*", "Cookie")
  end

  FAILURES = {
    "no URL" => ["", "", "MARINER_RENDER_URL is not set"],
    "not /render" => ["http://127.0.0.1:1/_mariner/other", "", "MARINER_RENDER_URL does not end with /render"],
    "a closed port" => [:closed, "", "the page endpoint did not answer ("],
    "a 500" => [:fixture, "<!-- fixture:status=500 -->", "the page endpoint answered 500: fixture: status 500"],
    "a streamed 500" => [:streamed, "<!-- fixture:status=500 -->", "the page endpoint answered 500: fixture: status 500"],
    "a wrong secret" => [:wrong_secret, "", "the page endpoint answered 401"],
    "not a page" => [:not_a_page, "", "the answer is not a page (Content-Type: application/json)"],
    "a bad base" => [:bad_base, "", "MARINER_BASE is not a path starting with /: //elsewhere"]
  }.freeze

  FAILURES.each do |failure, (given, marker, reason)|
    define_method("test_a_failure_leaves_the_islands_to_the_browser: #{failure}") do
      stub = StubEndpoint.new(type: "application/json") if given == :not_a_page
      tried = case given
              when :closed then pages(url: "http://127.0.0.1:#{closed_port}/_mariner/render")
              when :fixture then pages
              when :streamed then pages(stream: "in-order")
              when :wrong_secret then Mariner::Pages.new(Mariner::Config.new(url: Fixture.render_url, secret: "wrong"), logger: @warnings)
              when :not_a_page then pages(url: stub.url)
              when :bad_base then pages(base: "//elsewhere")
              else pages(url: given)
              end
      page = Fixture::PAGE.sub("</body>", "#{marker}</body>")
      headers = response_headers(page)
      begin
        html, = render(tried, page, headers: headers)
      ensure
        stub&.stop
      end
      assert_includes html, '<mariner-island name="cart" props='
      refute_includes html, "ssr"
      assert_equal html.bytesize.to_s, headers["content-length"]
      assert_equal "private, max-age=60", headers["cache-control"]
      assert_equal ["session=abc; Path=/"], headers["set-cookie"]
      assert_equal 1, @warnings.lines.size
      assert @warnings.lines.first.start_with?("Mariner: the page endpoint failed, the page's islands render in the browser: ")
      assert_includes @warnings.lines.first, reason
    end
  end

  def test_the_timeout
    page = Fixture::PAGE.sub("</body>", "<!-- fixture:delay=1500 --></body>")
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    html, = render(pages(timeout: 0.3), page)
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 1.2
    assert_includes html, '<mariner-island name="cart"'
    assert_includes @warnings.lines.first, "the page endpoint did not answer within 0.3 s"
  end

  def test_the_timeout_is_for_the_first_byte
    # The first part comes at once, the rest 800 ms later: past the timeout, still the whole page
    page = Fixture::PAGE.sub("<body>", "<body><!-- fixture:pause=800 -->")
    html, headers = render(pages(timeout: 0.3), page)
    assert_includes html, "<fixture-render"
    assert html.end_with?("</body></html>")
    assert_equal html.bytesize.to_s, headers["content-length"]
    assert_empty @warnings.lines
  end

  %w[in-order any-order].each do |mode|
    define_method("test_a_streamed_page_goes_part_by_part: #{mode}") do
      page = Fixture::PAGE.sub("<body>", "<body><!-- fixture:pause=500 -->")
      headers = response_headers(page)
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      piped = pages(stream: mode).pipe(page, headers, url: URL, request_headers: { "cookie" => "session=abc" })
      arrived = []
      begin
        piped.each { |part| arrived << [part, Process.clock_gettime(Process::CLOCK_MONOTONIC) - started] }
      ensure
        piped.close
      end
      # The page before its island at once, the rest after the fake's pause
      assert piped.streamed?
      assert_equal 2, arrived.size
      assert_operator arrived[0][1], :<, 0.4
      assert_operator arrived[1][1], :>=, 0.45
      refute_includes arrived[0][0], "<mariner-island"
      assert_includes arrived[1][0], "<fixture-render"
      assert_equal mode, Fixture.echo_of(arrived.map(&:first).join.force_encoding(Encoding::UTF_8))["stream"]
      assert_equal "no-store, private", headers["cache-control"]
      assert_equal "no", headers["x-accel-buffering"]
      assert_equal ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], headers["set-cookie"]
      refute headers.key?("content-length")
      assert_empty @warnings.lines
    end
  end

  def test_an_answer_that_breaks_off
    page = Fixture::PAGE.sub("<body>", "<body><!-- fixture:cut -->")
    %w[buffered in-order].each do |mode|
      warnings = Warnings.new
      core = Mariner::Pages.new(Mariner::Config.new(url: Fixture.render_url, secret: Fixture::SECRET, stream: mode), logger: warnings)
      # The page as far as it came (before its island), one warning
      body = core.render(page, response_headers(page), url: URL, request_headers: {})
      assert body.start_with?("<!doctype html>"), mode
      refute_includes body, "<mariner-island"
      assert_equal 1, warnings.lines.size
      assert warnings.lines.first.start_with?("Mariner: the page endpoint's answer broke off, the page is cut short: "), warnings.lines.first
      # Iterated (a server sending it): the first part, then the error
      piped = core.pipe(page, response_headers(page), url: URL, request_headers: {})
      parts = []
      assert_raises(Mariner::PageEndpointError) { piped.each { |part| parts << part } }
      piped.close
      assert_equal [body], parts
      assert_equal 2, warnings.lines.size
    end
  end

  def test_a_latin_1_page_goes_in_utf_8_and_comes_back_in_latin_1
    props = { name: "Žuta é 漢" }
    page = "<html><head></head><body><p>é</p>#{Mariner::Html.island("cart", props)}</body></html>"
    page = page.encode("ISO-8859-1", fallback: ->(character) { "&##{character.ord};" })
    headers = { "content-type" => "text/html; charset=ISO-8859-1" }
    body = pages.render(page, headers, url: URL, request_headers: {})
    # The fake read the props whole; its HTML back in Latin-1, what Latin-1 lacks as references
    assert_includes body, "<p>\xE9</p>".b
    assert_includes body, '<fixture-render app="cart">{&quot;name&quot;:&quot;&#381;uta '.b + "\xE9".b + " &#28450;&quot;}</fixture-render>".b
    assert_equal "text/html; charset=ISO-8859-1", headers["content-type"]
    assert_equal body.bytesize.to_s, headers["content-length"]
    assert_empty @warnings.lines
  end

  def test_the_answer_is_written_back_part_by_part
    recoder = Mariner::Pages::Recoder.new(Encoding::ISO_8859_1)
    # é is two bytes in UTF-8, 漢 three: each split between two parts
    assert_equal "".b, recoder.recode("\xC3".b)
    assert_equal "\xE9 ".b, recoder.recode("\xA9 \xE6\xBC".b)
    assert_equal "&#28450; \xFC".b, recoder.recode("\xA2 \xC3\xBC".b)
    assert_equal "a".b, recoder.recode("a\xC3".b)
    assert_equal "&#65533;".b, recoder.finish
  end

  def test_the_page_url_and_the_environment
    assert_equal "http://localhost:4951/_mariner/page", Mariner::Config.new(url: "http://localhost:4951/_mariner/render/").page_url
    assert_nil Mariner::Config.new(url: "http://localhost:4951/_mariner/renderer").page_url
    assert_nil Mariner::Config.new.page_url
    config = Mariner::Config.from_env({
                                        "MARINER_RENDER_URL" => " http://mariner/_mariner/render ", "MARINER_RENDER_SECRET" => "s",
                                        "MARINER_RENDER_TIMEOUT" => "2.5", "MARINER_BASE" => "/shop", "MARINER_PROXY" => "Yes"
                                      }, forward_cookies: ["mariner_seed"])
    assert_equal ["http://mariner/_mariner/render", "s", 2.5, "/shop", true], [config.url, config.secret, config.timeout, config.base, config.proxy]
    assert_equal ["mariner_seed"], config.forward_cookies
    assert_equal %w[cookie mariner-release accept-language user-agent], config.forward_headers
    assert_equal 1.5, Mariner::Config.seconds("soon")
    assert_equal 1.5, Mariner::Config.seconds("-1")
    assert_equal "buffered", config.stream
    {
      "" => "buffered", "false" => "buffered", "nope" => "buffered", "in-order" => "in-order", " IN-ORDER " => "in-order",
      "ANY-ORDER" => "any-order", "stream" => "any-order", "1" => "any-order", "true" => "any-order", "yes" => "any-order"
    }.each do |value, mode|
      assert_equal mode, Mariner::Config.from_env({ "MARINER_STREAM" => value }).stream, value
    end
    assert_equal "in-order", Mariner::Config.from_env({ "MARINER_STREAM" => "any-order" }, stream: "in-order").stream
    assert_equal "any-order", Mariner::Config.new(stream: true).stream
    { "" => false, "0" => false, "off" => false, "1" => true, " Yes " => true, "true" => true, "ON" => true }.each do |value, on|
      assert_equal on, Mariner::Config.from_env({ "MARINER_ISLAND_REDIRECTS" => value }).island_redirects, value
    end
    assert_equal false, Mariner::Config.from_env({}).island_redirects
    assert_equal false, Mariner::Config.from_env({ "MARINER_ISLAND_REDIRECTS" => "1" }, island_redirects: false).island_redirects
  end

  # The JSON form (`form: "json"`): 78c191d's tests, a copy per form of those that make a call

  def json_pages(**settings)
    pages(form: "json", **settings)
  end

  def test_the_answer_is_applied_in_the_json_form
    html, headers = render(json_pages)
    assert_includes html, '<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/fixture/cart/navigator.js">'
    assert_includes html, '<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>'
    assert_operator html.index('data-mariner-css="cart"'), :<, html.index("</head>")
    # The request had no seed: the fake drew one
    assert_equal "no-store, private", headers["cache-control"]
    assert_equal "Accept-Encoding, Cookie", headers["vary"]
    assert_equal ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], headers["set-cookie"]
    assert_equal html.bytesize.to_s, headers["content-length"]
    assert_equal "text/html; charset=utf-8", headers["content-type"]
    assert_empty @warnings.lines
  end

  def test_what_the_call_sends_in_the_json_form
    headers = response_headers.merge("content-security-policy" => "script-src 'nonce-r4nd0m' 'strict-dynamic'")
    request = REQUEST.merge("cookie" => "#{REQUEST["cookie"]}; mariner_seed=s1")
    html, headers = render(json_pages(base: "/shop"), headers: headers, request: request)
    echo = Fixture.echo_of(html)
    assert_equal({ "url" => URL, "headers" => {
                   "cookie" => "session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1",
                   "mariner-release" => "cart@v2", "accept-language" => "hr, en;q=0.8", "user-agent" => "minitest"
                 } }, echo["request"])
    assert_equal({ "cache-control" => "private, max-age=60",
                   "content-security-policy" => "script-src 'nonce-r4nd0m' 'strict-dynamic'",
                   "vary" => "Accept-Encoding" }, echo["headers"])
    assert_equal "/shop", echo["base"]
    assert_equal "Bearer #{Fixture::SECRET}", echo["authorization"]
    # The JSON form, not the pipe: the fake echoes a pipe's stream mode
    refute echo.key?("stream")
    assert_includes html, 'id="fixture-echo" nonce="r4nd0m"'
    # A returning visitor: no cookie drawn, the page's private kept
    assert_equal "no-cache, private", headers["cache-control"]
    assert_equal ["session=abc; Path=/"], headers["set-cookie"]
  end

  def test_a_nonce_given_apart_from_the_headers_in_the_json_form
    html, = render(json_pages, nonce: "n0nce")
    assert_includes html, 'id="fixture-echo" nonce="n0nce"'
  end

  def test_forwarded_headers_and_cookies_are_configurable_in_the_json_form
    html, = render(json_pages(forward_headers: %w[Cookie X-Private], forward_cookies: %w[mariner_release mariner_seed]))
    assert_equal({ "cookie" => "mariner_release=cart@v2", "x-private" => "not forwarded" }, Fixture.echo_of(html)["request"]["headers"])
  end

  def test_props_and_cargo_are_read_back_by_the_endpoint_in_the_json_form
    title = "Fish & \"Chips\" <b> </script>   é 漢字"
    page = "<!doctype html><html><head>#{Mariner::Html.cargo("cart", { tip: title })}</head><body>" \
           "#{Mariner::Html.island("cart", { title: title }, fallback: "Loading", id: "cart-1")}</body></html>"
    html, = render(json_pages, page)
    echo = Fixture.echo_of(html)
    assert_equal [{ "app" => "cart", "id" => "cart-1", "props" => { "title" => title } }], echo["islands"]
    assert_equal({ "cart" => { "tip" => title } }, echo["cargo"])
  end

  def test_the_islands_left_to_the_browser_are_logged_in_the_json_form
    page = "<html><head></head><body>#{Mariner::Html.island("broken-cart", {}, fallback: "fallback", id: "b-1")}" \
           "#{Mariner::Html.island("cart", {})}</body></html>"
    html, = render(json_pages, page)
    assert_includes html, '<mariner-island name="broken-cart"'
    assert_includes html, '<fixture-render app="cart">'
    assert_equal ["Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed"], @warnings.lines
  end

  def test_no_call_without_an_island_in_the_json_form
    # The URL would fail: no call is made
    page = "<html><body><p>No islands</p></body></html>"
    headers = response_headers(page)
    html, = render(json_pages(url: "http://127.0.0.1:1/_mariner/render"), page, headers: headers)
    assert_equal page, html
    assert_equal "private, max-age=60", headers["cache-control"]
    assert_empty @warnings.lines
    # In any case
    upper = '<html><body><MARINER-ISLAND ssr name="cart"></MARINER-ISLAND></body></html>'
    render(json_pages(url: "http://127.0.0.1:1/_mariner/render"), upper, headers: response_headers(upper))
    assert_equal 1, @warnings.lines.size
  end

  JSON_FAILURES = {
    "no URL" => ["", "", "MARINER_RENDER_URL is not set"],
    "not /render" => ["http://127.0.0.1:1/_mariner/other", "", "MARINER_RENDER_URL does not end with /render"],
    "a closed port" => [:closed, "", "the page endpoint did not answer ("],
    "a 500" => [:fixture, "<!-- fixture:status=500 -->", "the page endpoint answered 500: fixture: status 500"],
    "bad JSON" => [:fixture, "<!-- fixture:bad-json -->", "the answer is not JSON"],
    "no html" => [:fixture, "<!-- fixture:bad-answer -->", "the answer has no html"],
    "a wrong secret" => [:wrong_secret, "", "the page endpoint answered 401"],
    "a bad base" => [:bad_base, "", "MARINER_BASE is not a path starting with /: //elsewhere"]
  }.freeze

  JSON_FAILURES.each do |failure, (given, marker, reason)|
    define_method("test_a_failure_leaves_the_islands_to_the_browser_in_the_json_form: #{failure}") do
      tried = case given
              when :closed then json_pages(url: "http://127.0.0.1:#{closed_port}/_mariner/render")
              when :fixture then json_pages
              when :wrong_secret
                Mariner::Pages.new(Mariner::Config.new(url: Fixture.render_url, secret: "wrong", form: "json"), logger: @warnings)
              when :bad_base then json_pages(base: "//elsewhere")
              else json_pages(url: given)
              end
      page = Fixture::PAGE.sub("</body>", "#{marker}</body>")
      headers = response_headers(page)
      html, = render(tried, page, headers: headers)
      assert_includes html, '<mariner-island name="cart" props='
      refute_includes html, "ssr"
      assert_equal html.bytesize.to_s, headers["content-length"]
      assert_equal "private, max-age=60", headers["cache-control"]
      assert_equal ["session=abc; Path=/"], headers["set-cookie"]
      assert_equal 1, @warnings.lines.size
      assert @warnings.lines.first.start_with?("Mariner: the page endpoint failed, the page's islands render in the browser: ")
      assert_includes @warnings.lines.first, reason
    end
  end

  def test_the_timeout_in_the_json_form
    page = Fixture::PAGE.sub("</body>", "<!-- fixture:delay=1500 --></body>")
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    html, = render(json_pages(timeout: 0.3), page)
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 1.2
    assert_includes html, '<mariner-island name="cart"'
    assert_includes @warnings.lines.first, "the page endpoint did not answer within 0.3 s"
  end

  def test_a_page_in_another_charset_in_the_json_form
    page = "<html><head></head><body><p>Café</p>#{Mariner::Html.island("cart", {})}</body></html>".encode("ISO-8859-1")
    headers = { "content-type" => "text/html; charset=iso-8859-1" }
    body = json_pages.render(page, headers, url: URL, request_headers: REQUEST)
    html = body.force_encoding("ISO-8859-1").encode("UTF-8")
    assert_includes html, "<p>Café</p>"
    assert_includes html, '<fixture-render app="cart">'
  end

  def test_the_page_form
    assert_equal "pipe", Mariner::Config.from_env({}).form
    assert_equal "pipe", Mariner::Config.new.form
    {
      "" => ["pipe", nil], "pipe" => ["pipe", nil], " PIPE " => ["pipe", nil], "json" => ["json", nil],
      " Json " => ["json", nil], "xml" => ["pipe", "xml"], " JSON5 " => ["pipe", "JSON5"]
    }.each do |value, (form, unknown)|
      config = Mariner::Config.from_env({ "MARINER_PAGE_FORM" => value })
      assert_equal [form, unknown], [config.form, config.unknown_form], value
    end
    assert_equal "json", Mariner::Config.from_env({ "MARINER_PAGE_FORM" => "pipe" }, form: :json).form
    # Unset, pipe or json: no warning
    [nil, "pipe", "json"].each { |form| pages(form: form) }
    assert_empty @warnings.lines
    # Something else: the pipe, warned once as the middleware is built
    piped = pages(form: "xml")
    assert_equal ["Mariner: MARINER_PAGE_FORM=xml is not a form of the page endpoint (pipe, json); the pipe is used"], @warnings.lines
    html, = render(piped)
    html2, = render(piped)
    assert_equal "buffered", Fixture.echo_of(html)["stream"]
    assert_includes html2, "<fixture-render"
    assert_equal 1, @warnings.lines.size
  end

  def test_the_json_form_is_buffered_only
    page = Fixture::PAGE
    { "in-order" => "MARINER_STREAM=in-order", "any-order" => "MARINER_STREAM=any-order" }.each do |mode, named|
      warnings = Warnings.new
      core = Mariner::Pages.new(Mariner::Config.new(url: Fixture.render_url, secret: Fixture::SECRET, form: "json", stream: mode),
                                logger: warnings)
      assert_equal ["Mariner: the page endpoint's JSON form is buffered only; #{named} is ignored"], warnings.lines
      # Buffered: one part with its Content-Length, nothing of a streamed page's (no `no-store`, no X-Accel-Buffering)
      2.times do
        headers = response_headers(page)
        piped = core.pipe(page, headers, url: URL, request_headers: { "cookie" => "mariner_seed=s1" })
        refute piped.streamed?
        parts = []
        piped.each { |part| parts << part }
        assert_equal 1, parts.size
        html = parts.first.force_encoding(Encoding::UTF_8)
        assert_includes html, "<fixture-render"
        refute Fixture.echo_of(html).key?("stream")
        assert_equal html.bytesize.to_s, headers["content-length"]
        assert_equal "no-cache, private", headers["cache-control"]
        refute headers.key?("x-accel-buffering")
      end
      # Warned once
      assert_equal 1, warnings.lines.size, mode
    end
  end

  private

  def closed_port
    server = TCPServer.new("127.0.0.1", 0)
    port = server.addr[1]
    server.close
    port
  end
end

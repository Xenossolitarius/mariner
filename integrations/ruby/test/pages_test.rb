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
    "bad JSON" => [:fixture, "<!-- fixture:bad-json -->", "the answer is not JSON"],
    "no html" => [:fixture, "<!-- fixture:bad-answer -->", "the answer has no html"],
    "a wrong secret" => [:wrong_secret, "", "the page endpoint answered 401"],
    "a bad base" => [:bad_base, "", "MARINER_BASE is not a path starting with /: //elsewhere"]
  }.freeze

  FAILURES.each do |failure, (given, marker, reason)|
    define_method("test_a_failure_leaves_the_islands_to_the_browser: #{failure}") do
      tried = case given
              when :closed then pages(url: "http://127.0.0.1:#{closed_port}/_mariner/render")
              when :fixture then pages
              when :wrong_secret then Mariner::Pages.new(Mariner::Config.new(url: Fixture.render_url, secret: "wrong"), logger: @warnings)
              when :bad_base then pages(base: "//elsewhere")
              else pages(url: given)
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

  def test_the_timeout
    page = Fixture::PAGE.sub("</body>", "<!-- fixture:delay=1500 --></body>")
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    html, = render(pages(timeout: 0.3), page)
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 1.2
    assert_includes html, '<mariner-island name="cart"'
    assert_includes @warnings.lines.first, "the page endpoint did not answer within 0.3 s"
  end

  def test_a_page_in_another_charset
    page = "<html><head></head><body><p>Café</p>#{Mariner::Html.island("cart", {})}</body></html>".encode("ISO-8859-1")
    headers = { "content-type" => "text/html; charset=iso-8859-1" }
    body = pages.render(page, headers, url: URL, request_headers: REQUEST)
    html = body.force_encoding("ISO-8859-1").encode("UTF-8")
    assert_includes html, "<p>Café</p>"
    assert_includes html, '<fixture-render app="cart">'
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
  end

  private

  def closed_port
    server = TCPServer.new("127.0.0.1", 0)
    port = server.addr[1]
    server.close
    port
  end
end

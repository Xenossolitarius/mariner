defmodule Mariner.PagesTest do
  # Its warnings are captured from every process: not async
  use ExUnit.Case, async: false

  @moduletag :fixture

  alias Mariner.{Config, Fixture, Html, Pages}

  @url "https://shop.example/product/1?color=red"
  @request [
    {"cookie", "session=abc; mariner_release=cart@v2; theme=dark"},
    {"accept-language", "hr, en;q=0.8"},
    {"user-agent", "exunit"},
    {"mariner-release", "cart@v2"},
    {"x-private", "not forwarded"}
  ]

  defp response_headers(page) do
    [
      {"content-type", "text/html; charset=utf-8"},
      {"content-length", Integer.to_string(byte_size(page))},
      {"cache-control", "private, max-age=60"},
      {"vary", "Accept-Encoding"},
      {"set-cookie", "session=abc; Path=/"}
    ]
  end

  defp config(settings \\ []) do
    Config.merge(%Config{url: Fixture.render_url(), secret: Fixture.secret()}, settings)
  end

  defp render(config, page \\ Fixture.page(), headers \\ nil, request \\ @request) do
    Fixture.warnings(fn -> Pages.render(config, page, headers || response_headers(page), @url, request) end)
  end

  defp values(headers, name), do: for({^name, value} <- headers, do: value)

  test "the answer is applied" do
    {{html, headers}, warnings} = render(config())

    assert html =~
             ~s(<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/fixture/cart/navigator.js">)

    assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
    assert :binary.match(html, ~s(data-mariner-css="cart")) < :binary.match(html, "</head>")
    # The request had no seed: the fake drew one
    assert Pages.header(headers, "cache-control") == "no-store, private"
    assert Pages.header(headers, "vary") == "Accept-Encoding, Cookie"

    assert values(headers, "set-cookie") ==
             ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]

    assert Pages.header(headers, "content-length") == Integer.to_string(byte_size(html))
    assert Pages.header(headers, "content-type") == "text/html; charset=utf-8"
    assert warnings == []
  end

  test "what the call sends" do
    headers =
      response_headers(Fixture.page()) ++ [{"content-security-policy", "script-src 'nonce-r4nd0m' 'strict-dynamic'"}]

    request =
      List.keyreplace(
        @request,
        "cookie",
        0,
        {"cookie", "session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1"}
      )

    {{html, headers}, _} = render(config(base: "/shop"), Fixture.page(), headers, request)
    echo = Fixture.echo_of(html)

    assert echo["request"] == %{
             "url" => @url,
             "headers" => %{
               "cookie" => "session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1",
               "mariner-release" => "cart@v2",
               "accept-language" => "hr, en;q=0.8",
               "user-agent" => "exunit"
             }
           }

    assert echo["headers"] == %{
             "cache-control" => "private, max-age=60",
             "content-security-policy" => "script-src 'nonce-r4nd0m' 'strict-dynamic'",
             "vary" => "Accept-Encoding"
           }

    assert echo["base"] == "/shop"
    assert echo["authorization"] == "Bearer " <> Fixture.secret()
    assert html =~ ~s(id="fixture-echo" nonce="r4nd0m")
    # A returning visitor: no cookie drawn, the page's private kept
    assert Pages.header(headers, "cache-control") == "no-cache, private"
    assert values(headers, "set-cookie") == ["session=abc; Path=/"]
  end

  test "forwarded headers and cookies are configurable" do
    {{html, _}, _} =
      render(config(forward_headers: ~w(Cookie X-Private), forward_cookies: ~w(mariner_release mariner_seed)))

    assert Fixture.echo_of(html)["request"]["headers"] == %{
             "cookie" => "mariner_release=cart@v2",
             "x-private" => "not forwarded"
           }

    # Cookie headers in several fields (HTTP/2) are one
    assert Config.forwarded(%Config{}, [{"cookie", "a=1"}, {"cookie", "mariner_seed=s"}]) == %{
             "cookie" => "a=1; mariner_seed=s"
           }
  end

  test "props and cargo are read back by the endpoint" do
    title = "Fish & \"Chips\" <b> </script> " <> <<0x2028::utf8>> <> " é 漢字"

    page =
      "<!doctype html><html><head>#{Html.cargo("cart", %{tip: title})}</head><body>" <>
        "#{Html.island("cart", %{title: title}, fallback: "Loading", id: "cart-1")}</body></html>"

    {{html, _}, _} = render(config(), page)
    echo = Fixture.echo_of(html)
    assert echo["islands"] == [%{"app" => "cart", "id" => "cart-1", "props" => %{"title" => title}}]
    assert echo["cargo"] == %{"cart" => %{"tip" => title}}
  end

  test "the islands left to the browser are logged" do
    page =
      "<html><head></head><body>#{Html.island("broken-cart", %{}, fallback: "fallback", id: "b-1")}" <>
        "#{Html.island("cart", %{})}</body></html>"

    {{html, _}, warnings} = render(config(), page)
    assert html =~ ~s(<mariner-island name="broken-cart")
    assert html =~ ~s(<fixture-render app="cart">)
    assert warnings == ["Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed"]
  end

  test "no call without an island" do
    # The URL would fail: no call is made
    failing = config(url: "http://127.0.0.1:1/_mariner/render")
    page = "<html><body><p>No islands</p></body></html>"
    {{html, headers}, warnings} = render(failing, page)
    assert html == page
    assert Pages.header(headers, "cache-control") == "private, max-age=60"
    assert warnings == []
    # In any case
    upper = ~s(<html><body><MARINER-ISLAND ssr name="cart"></MARINER-ISLAND></body></html>)
    {_, warnings} = render(failing, upper)
    assert length(warnings) == 1
  end

  test "proxy mode" do
    proxying = %Config{base: "/shop"}
    refute Pages.proxied?(proxying, @request)
    assert Pages.proxied?(proxying, [{"mariner-proxy", "1"}])
    assert Pages.proxied?(%Config{proxy: true}, @request)
    assert Pages.header(Pages.for_proxy(proxying, response_headers("")), "mariner-base") == "/shop"
    own = [{"content-type", "text/html"}, {"mariner-base", "/own"}]
    assert Pages.for_proxy(proxying, own) == own
    data = [{"content-type", "application/json"}]
    assert Pages.for_proxy(proxying, data) == data
    assert Pages.for_proxy(%Config{}, [{"content-type", "text/html"}]) == [{"content-type", "text/html"}]
  end

  test "which responses are pages" do
    assert Pages.page?("GET", 200, [{"content-type", "text/html; charset=utf-8"}])
    assert Pages.page?("POST", 200, [])

    assert Pages.page?("GET", 200, [
             {"Content-Type", "TEXT/HTML"},
             {"content-encoding", "identity"},
             {"accept-ranges", "none"}
           ])

    refute Pages.page?("HEAD", 200, [{"content-type", "text/html"}])
    refute Pages.page?("GET", 404, [{"content-type", "text/html"}])
    refute Pages.page?("GET", 200, [{"content-type", "application/json"}])

    refute Pages.page?("GET", 200, [
             {"content-type", "text/html"},
             {"content-disposition", "attachment; filename=a.html"}
           ])

    refute Pages.page?("GET", 200, [{"content-type", "text/html"}, {"content-encoding", "gzip"}])
    refute Pages.page?("GET", 200, [{"content-type", "text/html"}, {"accept-ranges", "bytes"}])
  end

  test "vary is merged" do
    assert Pages.merged_vary(nil, "Cookie") == "Cookie"
    assert Pages.merged_vary("Accept-Encoding", "Cookie") == "Accept-Encoding, Cookie"
    assert Pages.merged_vary("cookie", "Cookie, Accept") == "cookie, Accept"
    assert Pages.merged_vary("*", "Cookie") == "*"
  end

  defp closed_port do
    {:ok, socket} = :gen_tcp.listen(0, ip: {127, 0, 0, 1})
    {:ok, port} = :inet.port(socket)
    :gen_tcp.close(socket)
    port
  end

  for {failure, given, marker, reason} <- [
        {"no URL", :none, "", "MARINER_RENDER_URL is not set"},
        {"not /render", :other, "", "MARINER_RENDER_URL does not end with /render"},
        {"a closed port", :closed, "", "the page endpoint did not answer ("},
        {"a 500", :fixture, "<!-- fixture:status=500 -->", "the page endpoint answered 500: fixture: status 500"},
        {"bad JSON", :fixture, "<!-- fixture:bad-json -->", "the answer is not JSON"},
        {"no html", :fixture, "<!-- fixture:bad-answer -->", "the answer has no html"},
        {"a wrong secret", :wrong_secret, "", "the page endpoint answered 401"},
        {"a bad base", :bad_base, "", "MARINER_BASE is not a path starting with /: //elsewhere"},
        {"a charset it cannot read", :charset, "", "the page's charset shift_jis is not one Mariner reads"}
      ] do
    test "a failure leaves the islands to the browser: #{failure}" do
      tried =
        case unquote(given) do
          :none -> %Config{secret: Fixture.secret()}
          :other -> config(url: "http://127.0.0.1:1/_mariner/other")
          :closed -> config(url: "http://127.0.0.1:#{closed_port()}/_mariner/render")
          :fixture -> config()
          :charset -> config()
          :wrong_secret -> config(secret: "wrong")
          :bad_base -> config(base: "//elsewhere")
        end

      page = String.replace(Fixture.page(), "</body>", unquote(marker) <> "</body>")
      headers = response_headers(page)

      headers =
        if unquote(given) == :charset,
          do: Pages.put(headers, "content-type", "text/html; charset=Shift_JIS"),
          else: headers

      {{html, headers}, warnings} = render(tried, page, headers)
      assert html =~ ~s(<mariner-island name="cart" props=)
      refute html =~ "ssr"
      assert Pages.header(headers, "content-length") == Integer.to_string(byte_size(html))
      assert Pages.header(headers, "cache-control") == "private, max-age=60"
      assert values(headers, "set-cookie") == ["session=abc; Path=/"]
      assert [warning] = warnings

      assert String.starts_with?(
               warning,
               "Mariner: the page endpoint failed, the page's islands render in the browser: "
             )

      assert warning =~ unquote(reason)
    end
  end

  test "the timeout" do
    page = String.replace(Fixture.page(), "</body>", "<!-- fixture:delay=1500 --></body>")
    started = System.monotonic_time(:millisecond)
    {{html, _}, warnings} = render(config(timeout: 0.3), page)
    assert System.monotonic_time(:millisecond) - started < 1200
    assert html =~ ~s(<mariner-island name="cart")
    assert hd(warnings) =~ "the page endpoint did not answer within 0.3 s"
  end

  test "a page in another charset" do
    page =
      :unicode.characters_to_binary(
        "<html><head></head><body><p>Café</p>#{Html.island("cart", %{})}</body></html>",
        :utf8,
        :latin1
      )

    {{body, headers}, _} = render(config(), page, [{"content-type", "text/html; charset=iso-8859-1"}])
    assert body =~ "<p>Caf" <> <<0xE9>> <> "</p>"
    assert body =~ ~s(<fixture-render app="cart">)
    refute Pages.header(headers, "content-length")
  end

  test "the page URL and the environment" do
    assert Config.page_url(%Config{url: "http://localhost:4951/_mariner/render/"}) ==
             "http://localhost:4951/_mariner/page"

    assert Config.page_url(%Config{url: "http://localhost:4951/_mariner/renderer"}) == nil
    assert Config.page_url(%Config{}) == nil

    config =
      Config.from_env(%{
        "MARINER_RENDER_URL" => " http://mariner/_mariner/render ",
        "MARINER_RENDER_SECRET" => "s",
        "MARINER_RENDER_TIMEOUT" => "2.5",
        "MARINER_BASE" => "/shop",
        "MARINER_PROXY" => "Yes"
      })
      |> Config.merge(forward_cookies: ["mariner_seed"])

    assert {config.url, config.secret, config.timeout, config.base, config.proxy} ==
             {"http://mariner/_mariner/render", "s", 2.5, "/shop", true}

    assert config.forward_cookies == ["mariner_seed"]
    assert config.forward_headers == ~w(cookie mariner-release accept-language user-agent)
    assert Config.seconds("soon") == 1.5
    assert Config.seconds("-1") == 1.5
    refute Config.from_env(%{"MARINER_PROXY" => "0"}).proxy
  end
end

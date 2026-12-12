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
    assert echo["stream"] == "buffered"
    assert html =~ ~s(id="fixture-echo" nonce="r4nd0m")
    # A returning visitor: no cookie drawn, the page's private kept
    assert Pages.header(headers, "cache-control") == "no-cache, private"
    assert values(headers, "set-cookie") == ["session=abc; Path=/"]
  end

  test "forwarded headers and cookies are configurable" do
    {{html, _}, _} =
      render(config(forward_headers: ~w(Cookie X-Private), forward_cookies: ~w(mariner_release mariner_seed)))

    # The User-Agent not forwarded: an empty one, never Mint's
    assert Fixture.echo_of(html)["request"]["headers"] == %{
             "cookie" => "mariner_release=cart@v2",
             "x-private" => "not forwarded",
             "user-agent" => ""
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
    html = [{"content-type", "text/html"}]
    assert Pages.for_proxy(%Config{}, html) == html
    redirecting = %Config{island_redirects: true}
    assert Pages.for_proxy(redirecting, html) == html ++ [{"mariner-island-redirects", "1"}]
    off = [{"content-type", "text/html"}, {"mariner-island-redirects", "0"}]
    assert Pages.for_proxy(redirecting, off) == off
    assert Pages.for_proxy(redirecting, data) == data
  end

  for form <- [:pipe, :json] do
    test "an island's redirect: pipe/5 gives its status, render/5 the page, #{form}" do
      login = Html.island("redirect-login", %{to: "/login"})
      page = String.replace(Fixture.page(), "<body>", "<body>" <> login)
      config = config(form: unquote(form), island_redirects: true)

      {piped, warnings} =
        Fixture.warnings(fn -> Pages.pipe(config, page, response_headers(page), @url, @request) end)

      assert piped.status == 302
      assert {:ok, ""} = Mariner.PipedPage.read_all(piped)

      assert piped.headers == [
               {"vary", "Accept-Encoding"},
               {"set-cookie", "session=abc; Path=/"},
               {"location", "/login"},
               {"cache-control", "no-store"},
               {"set-cookie", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"}
             ]

      assert warnings == []
      assert Process.info(self(), :message_queue_len) == {:message_queue_len, 0}
      # Read whole there is no status to give: the page
      {{html, headers}, warnings} = render(config, page)
      assert html =~ ~s(<fixture-render app="cart">)
      assert html =~ ~s(<mariner-island name="redirect-login")
      refute Pages.header(headers, "location")
      assert length(warnings) == 1
    end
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
        {"a streamed 500", :streamed, "<!-- fixture:status=500 -->",
         "the page endpoint answered 500: fixture: status 500"},
        {"not a page", :not_a_page, "", "the answer is not a page (Content-Type: application/json)"},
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
          :streamed -> config(stream: :in_order)
          :not_a_page -> config(url: Fixture.not_a_page())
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
    # The call ended: nothing of it left in the caller's mailbox
    assert Process.info(self(), :message_queue_len) == {:message_queue_len, 0}
  end

  test "a call is never sent again" do
    # The second call on the kept connection gets no answer (the connection closed): a failure, not a call sent again
    url = Fixture.answering_once(self())
    {{first, _}, warnings} = render(config(url: url))
    assert first =~ "answered"
    assert warnings == []
    assert_received {:page_call, 1, 1}
    {{second, _}, [warning]} = render(config(url: url))
    assert second =~ ~s(<mariner-island name="cart")
    assert warning =~ "the page endpoint did not answer (:closed)"
    # On the connection the first call kept
    assert_received {:page_call, 2, 1}
    refute_receive {:page_call, 3, _}, 300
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
    assert Pages.header(headers, "content-length") == Integer.to_string(byte_size(body))
    # Piped, no length: the answer's is in UTF-8
    piped = Pages.pipe(config(), page, [{"content-type", "text/html; charset=iso-8859-1"}], @url, @request)
    refute Pages.header(piped.headers, "content-length")
    assert {:ok, ^body} = Mariner.PipedPage.read_all(piped)
  end

  test "the answer goes back to the page's charset part by part" do
    # A character Latin-1 lacks as a reference; one split between two parts of the answer whole
    answer = "é 漢 ü"

    {written, _} =
      [binary_part(answer, 0, 1), binary_part(answer, 1, 4), binary_part(answer, 5, byte_size(answer) - 5)]
      |> Enum.map_reduce({0xFF, ""}, fn part, recoder -> Pages.recode(recoder, part, false) end)

    assert IO.iodata_to_binary(written) == <<0xE9>> <> " &#28450; " <> <<0xFC>>
    # An answer ending inside a character; a byte that is no UTF-8
    {part, recoder} = Pages.recode({0xFF, ""}, "a" <> <<0xE6, 0xBC>>, false)
    assert part == "a"
    assert Pages.recode(recoder, "", true) == {"&#65533;", {0xFF, ""}}
    assert Pages.recode({0x7F, ""}, "a" <> <<0xFF>> <> "é", false) == {"a&#65533;&#233;", {0x7F, ""}}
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
    refute config.island_redirects
    assert Config.from_env(%{"MARINER_ISLAND_REDIRECTS" => " On "}).island_redirects
    refute Config.from_env(%{"MARINER_ISLAND_REDIRECTS" => "0"}).island_redirects
    assert Config.merge(%Config{}, island_redirects: true).island_redirects
    refute Config.merge(%Config{island_redirects: true}, island_redirects: false).island_redirects
    # MARINER_STREAM, as the Laravel package reads it
    assert config.stream == :buffered

    for {value, mode} <- [
          {"", :buffered},
          {"false", :buffered},
          {"buffered", :buffered},
          {"0", :buffered},
          {"soon", :buffered},
          {"In-Order", :in_order},
          {" in-order ", :in_order},
          {"any-order", :any_order},
          {"stream", :any_order},
          {"true", :any_order},
          {"1", :any_order},
          {"on", :any_order}
        ] do
      assert Config.from_env(%{"MARINER_STREAM" => value}).stream == mode
    end

    assert Config.merge(%Config{}, stream: :in_order).stream == :in_order
    assert Config.merge(%Config{}, stream: "any-order").stream == :any_order
    assert Config.merge(%Config{}, stream: true).stream == :any_order
  end

  test "the timeout is for the first byte only" do
    # The page up to its first island at once, the rest 800 ms later: past the timeout, still the answer
    page = String.replace(Fixture.page(), "</body>", "<!-- fixture:pause=800 --></body>")
    started = System.monotonic_time(:millisecond)
    {{html, _}, warnings} = render(config(timeout: 0.3), page)
    assert System.monotonic_time(:millisecond) - started >= 800
    assert html =~ ~s(<fixture-render app="cart">)
    assert warnings == []
  end

  for mode <- [:in_order, :any_order] do
    test "a streamed page, #{mode}" do
      page = String.replace(Fixture.page(), "</body>", "<!-- fixture:pause=600 --></body>")
      started = System.monotonic_time(:millisecond)

      {{first, rest, piped}, warnings} =
        Fixture.warnings(fn ->
          piped = Pages.pipe(config(stream: unquote(mode)), page, response_headers(page), @url, @request)
          {:ok, first, piped} = Mariner.PipedPage.read(piped)
          # The page's first part before the fake's pause ended, the rest after it
          assert System.monotonic_time(:millisecond) - started < 450
          {:ok, rest} = Mariner.PipedPage.read_all(piped)
          assert System.monotonic_time(:millisecond) - started >= 600
          {first, rest, piped}
        end)

      html = first <> rest
      assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
      assert Mariner.PipedPage.streamed?(piped)
      assert Fixture.echo_of(html)["stream"] == unquote(mode |> to_string() |> String.replace("_", "-"))
      assert Pages.header(piped.headers, "cache-control") == "no-store, private"
      assert Pages.header(piped.headers, "x-accel-buffering") == "no"

      assert values(piped.headers, "set-cookie") ==
               ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]

      refute Pages.header(piped.headers, "content-length")
      assert warnings == []
      assert Process.info(self(), :message_queue_len) == {:message_queue_len, 0}
    end
  end

  test "a buffered answer has its length" do
    piped = Pages.pipe(config(), Fixture.page(), response_headers(Fixture.page()), @url, @request)
    refute Mariner.PipedPage.streamed?(piped)
    {:ok, html} = Mariner.PipedPage.read_all(piped)
    assert Pages.header(piped.headers, "content-length") == Integer.to_string(byte_size(html))
  end

  for mode <- [:buffered, :in_order] do
    test "an answer that breaks off, #{mode}" do
      page = String.replace(Fixture.page(), "</body>", "<!-- fixture:cut --></body>")
      {{html, headers}, warnings} = render(config(stream: unquote(mode)), page)
      # The page as far as it came: up to its first island
      assert String.starts_with?(html, "<!doctype html>")
      refute html =~ "<mariner-island"
      assert Pages.header(headers, "content-length") == Integer.to_string(byte_size(html))
      assert [warning] = warnings
      assert String.starts_with?(warning, "Mariner: the page endpoint's answer broke off, the page is cut short: ")
      assert Process.info(self(), :message_queue_len) == {:message_queue_len, 0}
    end
  end
end

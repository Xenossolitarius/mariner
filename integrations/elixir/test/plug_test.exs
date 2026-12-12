defmodule Mariner.PlugTest do
  # Its warnings are captured from every process: not async
  use ExUnit.Case, async: false
  import Plug.Test
  import Plug.Conn

  @moduletag :fixture

  alias Mariner.Fixture

  @island ~s(<mariner-island ssr name="cart"></mariner-island>)
  @page "<!doctype html><html><head></head><body>#{@island}</body></html>"

  defmodule Site do
    use Plug.Router

    @island ~s(<mariner-island ssr name="cart"></mariner-island>)
    @page "<!doctype html><html><head></head><body>#{@island}</body></html>"

    plug :match
    plug :dispatch

    match "/page" do
      conn
      |> put_resp_content_type("text/html")
      |> put_resp_cookie("session", "1")
      |> send_resp(200, @page)
    end

    # An island the fake redirects to its `to` prop, beside the cart
    get "/redirecting" do
      login = ~s(<mariner-island ssr name="redirect-login" props="{&quot;to&quot;:&quot;/login?next=1&quot;}">)

      conn
      |> put_resp_content_type("text/html")
      |> put_resp_header("etag", ~s("page"))
      |> put_resp_header("x-page", "kept")
      |> put_resp_cookie("session", "1")
      |> send_resp(200, String.replace(@page, "<body>", "<body>#{login}</mariner-island>"))
    end

    # The fake's markers: its answer paused for 600 ms after the page's first part, or broken off there
    get "/paused" do
      page = String.replace(@page, "</body>", "<!-- fixture:pause=600 --></body>")
      conn |> put_resp_content_type("text/html") |> send_resp(200, page)
    end

    get "/cut" do
      page = String.replace(@page, "</body>", "<!-- fixture:cut --></body>")
      conn |> put_resp_content_type("text/html") |> send_resp(200, page)
    end

    get "/streamed" do
      conn = conn |> put_resp_content_type("text/html") |> send_chunked(200)
      {:ok, conn} = chunk(conn, "<!doctype html><html><head></head><body>")
      {:ok, conn} = chunk(conn, @island <> "</body></html>")
      conn
    end

    get("/missing", do: conn |> put_resp_content_type("text/html") |> send_resp(404, @island))

    get("/data",
      do: conn |> put_resp_content_type("application/json") |> send_resp(200, JSON.encode!(%{html: @island}))
    )

    get "/static-page.html" do
      conn |> put_resp_content_type("text/html") |> send_file(200, Path.expand("static/static-page.html", __DIR__))
    end
  end

  # Plug.Test's adapter, each chunk also a message to the request's process with its time
  defmodule Recorder do
    @behaviour Plug.Conn.Adapter
    alias Plug.Adapters.Test.Conn, as: Test

    @impl true
    def chunk(payload, body) do
      send(self(), {:chunk, System.monotonic_time(:millisecond), IO.iodata_to_binary(body)})
      Test.chunk(payload, body)
    end

    @impl true
    defdelegate send_resp(payload, status, headers, body), to: Test
    @impl true
    defdelegate send_file(payload, status, headers, path, offset, length), to: Test
    @impl true
    defdelegate send_chunked(payload, status, headers), to: Test
    @impl true
    defdelegate read_req_body(payload, options), to: Test
    @impl true
    defdelegate inform(payload, status, headers), to: Test
    @impl true
    defdelegate upgrade(payload, protocol, options), to: Test
    @impl true
    defdelegate push(payload, path, headers), to: Test
    @impl true
    defdelegate get_peer_data(payload), to: Test
    @impl true
    defdelegate get_http_protocol(payload), to: Test
    @impl true
    defdelegate get_sock_data(payload), to: Test
    @impl true
    defdelegate get_ssl_data(payload), to: Test
  end

  defp options(options) do
    Keyword.merge([url: Fixture.render_url(), secret: Fixture.secret(), base: "/shop"], options)
  end

  defp with_headers(conn, headers),
    do: Enum.reduce(headers, conn, fn {name, value}, conn -> put_req_header(conn, name, value) end)

  # The site wrapped as `use Mariner.Plug` wraps it
  defp request(method, path, headers \\ [], options \\ []) do
    Fixture.warnings(fn ->
      conn(method, path)
      |> with_headers(headers)
      |> Mariner.Plug.wrap(options(options), &Site.call(&1, Site.init([])))
    end)
  end

  # The site after `plug Mariner.Plug`, the first form
  defp plugged(path, options) do
    Fixture.warnings(fn ->
      conn(:get, path) |> Mariner.Plug.call(Mariner.Plug.init(options(options))) |> Site.call(Site.init([]))
    end)
  end

  defp recorded(path, options) do
    conn(:get, path)
    |> then(fn %{adapter: {_, payload}} = conn -> %{conn | adapter: {Recorder, payload}} end)
    |> Mariner.Plug.wrap(options(options), &Site.call(&1, Site.init([])))
  end

  defp chunks do
    receive do
      {:chunk, at, part} -> [{at, part} | chunks()]
    after
      0 -> []
    end
  end

  test "a page is rendered" do
    {conn, warnings} = request(:get, "/page?x=1", [{"cookie", "session=1"}, {"accept-language", "hr"}])
    assert conn.status == 200
    assert conn.state == :sent
    assert {Plug.Adapters.Test.Conn, _} = conn.adapter
    assert conn.resp_body =~ ~s(<fixture-render app="cart">{}</fixture-render>)
    echo = Fixture.echo_of(conn.resp_body)
    assert echo["request"]["url"] == "http://www.example.com/page?x=1"
    # No User-Agent from the visitor: an empty one, never Mint's (Mint adds its own to a request without one)
    assert echo["request"]["headers"] == %{"cookie" => "session=1", "accept-language" => "hr", "user-agent" => ""}
    assert echo["base"] == "/shop"
    assert get_resp_header(conn, "cache-control") == ["no-store, private"]
    assert get_resp_header(conn, "vary") == ["Cookie"]
    assert get_resp_header(conn, "content-length") == [Integer.to_string(byte_size(conn.resp_body))]

    assert [_session, "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"] = get_resp_header(conn, "set-cookie")
    assert hd(get_resp_header(conn, "set-cookie")) =~ "session=1"
    assert warnings == []
  end

  test "what is not a page passes" do
    {streamed, _} = request(:get, "/streamed")
    assert streamed.resp_body =~ @island
    assert streamed.state == :chunked
    {missing, _} = request(:get, "/missing")
    assert missing.status == 404
    assert missing.resp_body == @island
    {data, _} = request(:get, "/data")
    assert data.resp_body =~ ~s(<mariner-island ssr name=\\"cart\\")
    {file, _} = request(:get, "/static-page.html")
    assert file.resp_body == File.read!(Path.expand("static/static-page.html", __DIR__))
    {head, _} = request(:head, "/page")
    refute Enum.any?(get_resp_header(head, "set-cookie"), &(&1 =~ "mariner_seed"))
    {upgrade, warnings} = request(:get, "/page", [{"upgrade", "websocket"}])
    assert upgrade.resp_body == @page
    assert warnings == []
  end

  test "proxy mode adds the base and calls nothing" do
    {conn, warnings} = request(:get, "/page", [{"mariner-proxy", "1"}], secret: "wrong")
    assert conn.resp_body == @page
    assert get_resp_header(conn, "mariner-base") == ["/shop"]
    {data, _} = request(:get, "/data", [{"mariner-proxy", "1"}])
    assert get_resp_header(data, "mariner-base") == []
    {streamed, _} = request(:get, "/streamed", [{"mariner-proxy", "1"}])
    assert get_resp_header(streamed, "mariner-base") == ["/shop"]
    assert get_resp_header(conn, "mariner-island-redirects") == []
    {redirecting, _} = request(:get, "/page", [{"mariner-proxy", "1"}], island_redirects: true)
    assert get_resp_header(redirecting, "mariner-island-redirects") == ["1"]
    assert warnings == []
  end

  for form <- [:pipe, :json], entry <- [:wrap, :plug] do
    test "an island's redirect is the page's: #{form}, #{entry}" do
      answered = fn options ->
        options = [form: unquote(form)] ++ options

        if unquote(entry) == :wrap,
          do: request(:get, "/redirecting", [], options),
          else: plugged("/redirecting", options)
      end

      {conn, warnings} = answered.(island_redirects: true)
      assert {conn.status, conn.state, conn.resp_body} == {302, :sent, ""}
      assert get_resp_header(conn, "location") == ["/login?next=1"]
      assert get_resp_header(conn, "cache-control") == ["no-store"]
      assert get_resp_header(conn, "x-page") == ["kept"]

      assert ["session=1" <> _, "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"] =
               get_resp_header(conn, "set-cookie")

      for name <- ~w(content-type content-length etag), do: assert(get_resp_header(conn, name) == [])
      assert warnings == []

      # Not asked for: the page, the island left to the browser
      {conn, warnings} = answered.([])
      assert {conn.status, get_resp_header(conn, "location")} == {200, []}
      assert conn.resp_body =~ ~s(<mariner-island name="redirect-login")
      assert conn.resp_body =~ ~s(<fixture-render app="cart">)
      assert get_resp_header(conn, "etag") == [~s("page")]
      assert [warning] = warnings
      assert warning =~ "Mariner: islands left to the browser: redirect-login: "
    end
  end

  test "a streamed page keeps its status: an island's redirect is the browser's" do
    {conn, _warnings} = request(:get, "/redirecting", [], stream: :in_order, island_redirects: true)
    assert {conn.status, conn.state, get_resp_header(conn, "location")} == {200, :chunked, []}
    assert conn.resp_body =~ ~s(<mariner-island name="redirect-login")
  end

  test "a failing endpoint leaves the page as it was" do
    {conn, warnings} = request(:get, "/page", [], secret: "wrong")
    assert conn.status == 200
    assert conn.resp_body == String.replace(@page, "<mariner-island ssr ", "<mariner-island ")
    assert [warning] = warnings
    assert warning =~ "the page endpoint answered 401"
  end

  test "a streamed answer goes out as it arrives" do
    started = System.monotonic_time(:millisecond)
    {conn, warnings} = Fixture.warnings(fn -> recorded("/paused", stream: :any_order) end)
    assert [{first_at, first} | rest] = chunks()
    # The page's first part before the fake's pause ended, the rest after it
    assert first_at - started < 450
    assert {last_at, _} = List.last(rest)
    assert last_at - started >= 600
    assert first <> Enum.map_join(rest, &elem(&1, 1)) == conn.resp_body
    assert conn.resp_body =~ ~s(<fixture-render app="cart">{}</fixture-render>)
    assert conn.state == :chunked
    assert {Recorder, _} = conn.adapter
    assert get_resp_header(conn, "content-length") == []
    assert get_resp_header(conn, "cache-control") == ["no-store, private"]
    assert get_resp_header(conn, "x-accel-buffering") == ["no"]
    assert get_resp_header(conn, "set-cookie") == ["mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
    assert warnings == []
  end

  for mode <- [:buffered, :in_order] do
    test "an answer that breaks off aborts the response, #{mode}" do
      {_, warnings} =
        Fixture.warnings(fn ->
          assert_raise Mariner.PageEndpointError, fn -> recorded("/cut", stream: unquote(mode)) end
        end)

      # What came went out (the page up to its first island), then the response ended without its end
      assert [{_, first}] = chunks()
      assert String.starts_with?(first, "<!doctype html>")
      refute first =~ "<mariner-island"
      assert [warning] = warnings
      assert warning =~ "Mariner: the page endpoint's answer broke off, the page is cut short: "
    end
  end

  test "plug Mariner.Plug reads the answer whole" do
    {conn, warnings} =
      Fixture.warnings(fn ->
        conn(:get, "/paused")
        |> Mariner.Plug.call(Mariner.Plug.init(options(stream: :in_order)))
        |> Site.call(Site.init([]))
      end)

    assert conn.state == :sent
    assert conn.resp_body =~ ~s(<fixture-render app="cart">{}</fixture-render>)
    assert get_resp_header(conn, "cache-control") == ["no-store, private"]
    assert get_resp_header(conn, "content-length") == [Integer.to_string(byte_size(conn.resp_body))]
    assert warnings == []

    {failed, warnings} =
      Fixture.warnings(fn ->
        conn(:get, "/page")
        |> Mariner.Plug.call(Mariner.Plug.init(options(secret: "wrong")))
        |> Site.call(Site.init([]))
      end)

    assert failed.resp_body == String.replace(@page, "<mariner-island ssr ", "<mariner-island ")
    assert [_] = warnings
  end
end

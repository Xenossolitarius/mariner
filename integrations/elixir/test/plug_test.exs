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

  defp request(method, path, headers \\ [], options \\ []) do
    options = Keyword.merge([url: Fixture.render_url(), secret: Fixture.secret(), base: "/shop"], options)

    {conn, warnings} =
      Fixture.warnings(fn ->
        Enum.reduce(headers, conn(method, path), fn {name, value}, conn -> put_req_header(conn, name, value) end)
        |> Mariner.Plug.call(Mariner.Plug.init(options))
        |> Site.call(Site.init([]))
      end)

    {conn, warnings}
  end

  test "a page is rendered" do
    {conn, warnings} = request(:get, "/page?x=1", [{"cookie", "session=1"}, {"accept-language", "hr"}])
    assert conn.status == 200
    assert conn.resp_body =~ ~s(<fixture-render app="cart">{}</fixture-render>)
    echo = Fixture.echo_of(conn.resp_body)
    assert echo["request"]["url"] == "http://www.example.com/page?x=1"
    assert echo["request"]["headers"] == %{"cookie" => "session=1", "accept-language" => "hr"}
    assert echo["base"] == "/shop"
    assert get_resp_header(conn, "cache-control") == ["no-store, private"]
    assert get_resp_header(conn, "vary") == ["Cookie"]

    assert [_session, "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"] = get_resp_header(conn, "set-cookie")
    assert hd(get_resp_header(conn, "set-cookie")) =~ "session=1"
    assert warnings == []
  end

  test "what is not a page passes" do
    {streamed, _} = request(:get, "/streamed")
    assert streamed.resp_body =~ @island
    {missing, _} = request(:get, "/missing")
    assert missing.status == 404
    assert missing.resp_body == @island
    {data, _} = request(:get, "/data")
    assert data.resp_body =~ ~s(<mariner-island ssr name=\\"cart\\")
    {file, _} = request(:get, "/static-page.html")
    assert file.resp_body == File.read!(Path.expand("static/static-page.html", __DIR__))
    {head, warnings} = request(:head, "/page")
    refute Enum.any?(get_resp_header(head, "set-cookie"), &(&1 =~ "mariner_seed"))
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
    assert warnings == []
  end

  test "a failing endpoint leaves the page as it was" do
    {conn, warnings} = request(:get, "/page", [], secret: "wrong")
    assert conn.status == 200
    assert conn.resp_body == String.replace(@page, "<mariner-island ssr ", "<mariner-island ")
    assert [warning] = warnings
    assert warning =~ "the page endpoint answered 401"
  end
end

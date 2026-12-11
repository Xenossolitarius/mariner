# A Phoenix 1.8 app (endpoint, router, a controller's HEEx page, a LiveView's first render) with `use Mariner.Plug` in
# its endpoint, through Phoenix.ConnTest
Application.put_env(:mariner_fe, MarinerTest.Endpoint,
  secret_key_base: String.duplicate("mariner", 10),
  live_view: [signing_salt: "mariner-live"],
  server: false
)

defmodule MarinerTest.Layouts do
  use Phoenix.Component

  def root(assigns) do
    ~H"""
    <!doctype html>
    <html>
      <head>
        <title>Shop</title>
      </head>
      <body>{@inner_content}</body>
    </html>
    """
  end
end

defmodule MarinerTest.PageHTML do
  use Phoenix.Component
  import Mariner.Components

  def page(assigns) do
    ~H"""
    <.mariner_cargo app="cart" data={@cargo} />
    <.mariner_island name="cart" props={@cart} id="cart-1">Loading</.mariner_island>
    """
  end
end

defmodule MarinerTest.PageController do
  use Phoenix.Controller, formats: [:html]

  def page(conn, _params) do
    conn
    |> put_session(:visited, true)
    |> put_view(MarinerTest.PageHTML)
    |> render(:page, cart: %{count: 2}, cargo: %{tip: "<b>"})
  end

  def data(conn, _params), do: json(conn, %{html: ~s(<mariner-island ssr name="cart">)})

  def streamed(conn, _params) do
    conn = conn |> put_resp_content_type("text/html") |> send_chunked(200)

    {:ok, conn} =
      chunk(conn, ~s(<html><head></head><body><mariner-island ssr name="cart"></mariner-island></body></html>))

    conn
  end
end

defmodule MarinerTest.CartLive do
  use Phoenix.LiveView
  import Mariner.Components

  def mount(_params, _session, socket), do: {:ok, assign(socket, count: 2, ssr: not connected?(socket))}

  def render(assigns) do
    ~H"""
    <.mariner_island name="cart" props={%{count: @count}} id="cart-live" ssr={@ssr} phx-update="ignore">
      Loading
    </.mariner_island>
    """
  end
end

defmodule MarinerTest.Router do
  use Phoenix.Router
  import Phoenix.LiveView.Router

  pipeline :browser do
    plug :accepts, ["html"]
    plug :fetch_session
    plug :put_root_layout, html: {MarinerTest.Layouts, :root}
  end

  scope "/" do
    pipe_through :browser
    get "/page", MarinerTest.PageController, :page
    get "/streamed", MarinerTest.PageController, :streamed
    live "/live", MarinerTest.CartLive
  end

  get "/data", MarinerTest.PageController, :data
end

defmodule MarinerTest.Endpoint do
  use Phoenix.Endpoint, otp_app: :mariner_fe
  use Mariner.Plug

  plug Plug.Static, at: "/", from: Path.expand("static", __DIR__), only: ~w(static-page.html)
  plug Plug.Head
  plug Plug.Session, store: :cookie, key: "_shop", signing_salt: "mariner-session"
  plug MarinerTest.Router
end

defmodule Mariner.PhoenixTest do
  # The plug reads `config :mariner_fe`: not async
  use ExUnit.Case, async: false
  import Phoenix.ConnTest
  import Plug.Conn

  @moduletag :fixture
  @endpoint MarinerTest.Endpoint

  alias Mariner.Fixture

  setup_all do
    start_supervised!(MarinerTest.Endpoint)
    :ok
  end

  setup do
    Application.put_env(:mariner_fe, :url, Fixture.render_url())
    Application.put_env(:mariner_fe, :secret, Fixture.secret())
    Application.put_env(:mariner_fe, :base, "/shop")

    on_exit(fn ->
      for key <- [:url, :secret, :base, :stream, :form], do: Application.delete_env(:mariner_fe, key)
    end)
  end

  defp request(method, path, headers \\ []) do
    Fixture.warnings(fn ->
      headers
      |> Enum.reduce(build_conn(), fn {name, value}, conn -> put_req_header(conn, name, value) end)
      |> dispatch(@endpoint, method, path)
    end)
  end

  test "a controller's page is rendered" do
    {conn, warnings} = request(:get, "/page")
    html = html_response(conn, 200)

    assert html =~
             ~s(<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" src="/fixture/cart/navigator.js">)

    assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
    echo = Fixture.echo_of(html)
    assert echo["cargo"] == %{"cart" => %{"tip" => "<b>"}}
    assert echo["base"] == "/shop"
    assert echo["request"]["url"] == "http://www.example.com/page"
    assert get_resp_header(conn, "cache-control") == ["no-store, private"]
    assert Enum.any?(get_resp_header(conn, "set-cookie"), &String.starts_with?(&1, "mariner_seed=fixture-seed"))
    assert Enum.any?(get_resp_header(conn, "set-cookie"), &String.starts_with?(&1, "_shop="))
    assert conn.state == :sent
    assert {Plug.Adapters.Test.Conn, _} = conn.adapter
    assert warnings == []
  end

  test "a streamed page goes out chunked" do
    Application.put_env(:mariner_fe, :stream, "in-order")
    {conn, warnings} = request(:get, "/page")
    html = html_response(conn, 200)
    assert conn.state == :chunked
    assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
    assert Fixture.echo_of(html)["stream"] == "in-order"
    assert get_resp_header(conn, "content-length") == []
    assert get_resp_header(conn, "x-accel-buffering") == ["no"]
    assert Enum.any?(get_resp_header(conn, "set-cookie"), &String.starts_with?(&1, "_shop="))
    assert warnings == []
  end

  test "the JSON form renders the page whole" do
    Application.put_env(:mariner_fe, :form, :json)
    {conn, warnings} = request(:get, "/page")
    html = html_response(conn, 200)
    assert conn.state == :sent
    assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
    refute Map.has_key?(Fixture.echo_of(html), "stream")
    assert Fixture.echo_of(html)["cargo"] == %{"cart" => %{"tip" => "<b>"}}
    assert get_resp_header(conn, "cache-control") == ["no-store, private"]
    assert Enum.any?(get_resp_header(conn, "set-cookie"), &String.starts_with?(&1, "_shop="))
    assert warnings == []
  end

  test "a LiveView's first render is rendered, its island ignored by LiveView's patches" do
    {conn, warnings} = request(:get, "/live")
    html = html_response(conn, 200)

    assert html =~
             ~s(<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-live" phx-update="ignore" src="/fixture/cart/navigator.js">)

    assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
    assert warnings == []
  end

  test "what is not a page passes" do
    {data, _} = request(:get, "/data")
    assert json_response(data, 200) == %{"html" => ~s(<mariner-island ssr name="cart">)}
    {streamed, _} = request(:get, "/streamed")
    assert streamed.resp_body =~ ~s(<mariner-island ssr name="cart">)
    {file, _} = request(:get, "/static-page.html")
    assert file.resp_body =~ ~s(<mariner-island ssr name="cart">)
    {head, warnings} = request(:head, "/page")
    refute Enum.any?(get_resp_header(head, "set-cookie"), &(&1 =~ "mariner_seed"))
    assert warnings == []
  end

  test "proxy mode" do
    {conn, warnings} = request(:get, "/page", [{"mariner-proxy", "1"}])
    html = html_response(conn, 200)

    assert html =~
             ~s(<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1">Loading</mariner-island>)

    assert get_resp_header(conn, "mariner-base") == ["/shop"]
    assert warnings == []
  end
end

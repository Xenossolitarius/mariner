defmodule Mariner.SocketTest do
  # The calls over a Unix domain socket (`socket`, MARINER_RENDER_SOCKET): the fake started a second time on one
  # (test_helper.exs), its echo naming the call's Host header and the connection it came on. Its warnings are captured
  # from every process, a test sets proxy variables and the buffer tests restart the application: not async
  use ExUnit.Case, async: false

  @moduletag :fixture

  alias Mariner.{Config, Fixture, Html, Pages, PipedPage}

  @url "https://shop.example/product/1?color=red"
  @proxies ~w(HTTP_PROXY http_proxy HTTPS_PROXY https_proxy ALL_PROXY all_proxy)
  @buffer_env "MARINER_RENDER_SOCKET_BUFFER"

  defp config(settings \\ []) do
    Config.merge(%Config{url: Fixture.socket_url(), socket: Fixture.socket(), secret: Fixture.secret()}, settings)
  end

  defp response_headers(page) do
    [{"content-type", "text/html; charset=utf-8"}, {"content-length", Integer.to_string(byte_size(page))}]
  end

  defp render(config, page \\ Fixture.page()) do
    Fixture.warnings(fn -> Pages.render(config, page, response_headers(page), @url, [{"user-agent", "exunit"}]) end)
  end

  defp socket_of(html), do: Fixture.echo_of(html)["socket"]

  # A Unix stream socket's own receive and send buffers, read from one opened for it (macOS: 8 KiB; Linux: ~208 KiB)
  defp system_buffers do
    {:ok, probe} = :socket.open(:local, :stream, :default)
    {:ok, recbuf} = :socket.getopt(probe, {:socket, :rcvbuf})
    {:ok, sndbuf} = :socket.getopt(probe, {:socket, :sndbuf})
    :socket.close(probe)
    %{recbuf: recbuf, sndbuf: sndbuf}
  end

  # The package's open connections to `peer` (an address as `:inet.peername/1` gives it), read from their sockets: each
  # one's `options` (`:inet.getopts/2`). Its owner is alive: a stopped pool's sockets are closing
  defp connections(peer, options) do
    for port <- Port.list(),
        Port.info(port, :name) == {:name, ~c"tcp_inet"},
        :inet.peername(port) == {:ok, peer},
        {:connected, owner} <- [Port.info(port, :connected)],
        Process.alive?(owner),
        {:ok, values} <- [:inet.getopts(port, options)],
        do: Map.new(values)
  end

  # MARINER_RENDER_SOCKET_BUFFER (nil: unset) and `config :mariner_fe, socket_buffer:` (nil: unset) as they are when the
  # application starts, then put back (the application started again) when the test ends
  defp restarted(buffer, configured \\ nil) do
    saved = {System.get_env(@buffer_env), Application.get_env(:mariner_fe, :socket_buffer)}
    on_exit({__MODULE__, :restarted}, fn -> restart(saved) end)
    restart({buffer, configured})
  end

  # The application stopped, the settings put, the application started (its pools started anew): what it logged
  defp restart({buffer, configured}) do
    ExUnit.CaptureLog.capture_log([level: :warning], fn ->
      :ok = Application.stop(:mariner_fe)
      if buffer, do: System.put_env(@buffer_env, buffer), else: System.delete_env(@buffer_env)

      if configured,
        do: Application.put_env(:mariner_fe, :socket_buffer, configured),
        else: Application.delete_env(:mariner_fe, :socket_buffer)

      :ok = Application.start(:mariner_fe)
    end)
  end

  test "the setting" do
    assert %Config{}.socket == ""
    assert Config.from_env(%{}).socket == ""
    assert Config.from_env(%{"MARINER_RENDER_SOCKET" => " /run/mariner/m.sock "}).socket == "/run/mariner/m.sock"
    assert Config.merge(%Config{socket: "/a.sock"}, socket: "/b.sock").socket == "/b.sock"
    assert Config.merge(%Config{socket: "/a.sock"}, socket: nil).socket == "/a.sock"
    # Empty: TCP to the URL's host and port
    assert Config.merge(%Config{socket: "/a.sock"}, socket: "").socket == ""
  end

  test "the buffer setting" do
    # Unset or empty: nil, the default (128 KiB)
    assert %Config{}.socket_buffer == nil
    assert Config.default_socket_buffer() == 131_072
    assert Config.from_env(%{}).socket_buffer == nil

    for value <- ["", "  "], do: assert(Config.from_env(%{@buffer_env => value}).socket_buffer == nil)

    # Off: the system's buffers
    for value <- ~w(0 off OFF none False no), do: assert({value, Config.socket_buffer(value)} == {value, :off})
    for value <- [:off, :none, false, 0], do: assert(Config.socket_buffer(value) == :off)
    assert Config.from_env(%{@buffer_env => " off "}).socket_buffer == :off

    # Sizes: bytes, or a number with k or m (binary)
    for {value, size} <- [
          {"131072", 131_072},
          {"1024", 1024},
          {" 128k ", 131_072},
          {"128K", 131_072},
          {"128kb", 131_072},
          {"128KiB", 131_072},
          {"256 k", 262_144},
          {"1m", 1_048_576},
          {"1MB", 1_048_576},
          {"2mib", 2_097_152},
          {"1.5m", 1_572_864},
          {262_144, 262_144}
        ] do
      assert {value, Config.socket_buffer(value)} == {value, size}
    end

    assert Config.from_env(%{@buffer_env => "64k"}).socket_buffer == 65_536
    # The config field wins over the environment; nil leaves the environment's, empty is the default
    env = Config.from_env(%{@buffer_env => "64k"})
    assert Config.merge(env, socket_buffer: "off").socket_buffer == :off
    assert Config.merge(env, socket_buffer: :off).socket_buffer == :off
    assert Config.merge(env, socket_buffer: 262_144).socket_buffer == 262_144
    assert Config.merge(env, socket_buffer: "1m").socket_buffer == 1_048_576
    assert Config.merge(env, socket_buffer: nil).socket_buffer == 65_536
    assert Config.merge(env, socket_buffer: "").socket_buffer == nil
  end

  test "a buffer setting that is not a size: one warning, then the default" do
    :persistent_term.erase({Config, :socket_buffer_warned})

    {config, warnings} = Fixture.warnings(fn -> Config.from_env(%{@buffer_env => " 12q "}) end)
    assert config.socket_buffer == nil

    assert warnings == [
             "Mariner: MARINER_RENDER_SOCKET_BUFFER=12q is not a size (bytes, or a number with k or m, at least " <>
               "1024) or off: the socket's buffers are raised to the default, 128 KiB, where the system's are smaller"
           ]

    # One warning in the VM: none for the next
    for value <- ["512", "1023", "0.5k", "1.5", "-1", "3g", "128 kbit", "1e6", "2048m", "true"] do
      {config, warnings} = Fixture.warnings(fn -> Config.from_env(%{@buffer_env => value}) end)
      assert {value, config.socket_buffer, warnings} == {value, nil, []}
    end

    for value <- [512, -1, 2_147_483_648, 1.5, true, :big] do
      assert {value, Config.socket_buffer(value)} == {value, nil}
    end

    # The config field's, named as it is written
    :persistent_term.erase({Config, :socket_buffer_warned})
    {config, warnings} = Fixture.warnings(fn -> Config.merge(%Config{}, socket_buffer: 512) end)
    assert config.socket_buffer == nil
    assert [warning] = warnings
    assert warning =~ "Mariner: socket_buffer: 512 (MARINER_RENDER_SOCKET_BUFFER) is not a size"
  end

  test "the buffer setting the pools start with: the environment, then the application's config" do
    saved = {System.get_env(@buffer_env), Application.get_env(:mariner_fe, :socket_buffer)}

    on_exit(fn ->
      {buffer, configured} = saved
      if buffer, do: System.put_env(@buffer_env, buffer), else: System.delete_env(@buffer_env)

      if configured,
        do: Application.put_env(:mariner_fe, :socket_buffer, configured),
        else: Application.delete_env(:mariner_fe, :socket_buffer)
    end)

    System.delete_env(@buffer_env)
    Application.delete_env(:mariner_fe, :socket_buffer)
    assert Mariner.Application.socket_buffer() == nil
    System.put_env(@buffer_env, "64k")
    assert Mariner.Application.socket_buffer() == 65_536
    Application.put_env(:mariner_fe, :socket_buffer, :off)
    assert Mariner.Application.socket_buffer() == :off
    Application.put_env(:mariner_fe, :socket_buffer, "256k")
    assert Mariner.Application.socket_buffer() == 262_144
  end

  test "the socket pool's transport options: only the buffers the system makes smaller" do
    system = system_buffers()

    expected = fn size ->
      for {option, own} <- [recbuf: system.recbuf, sndbuf: system.sndbuf], own < size, do: {option, size}
    end

    assert Mariner.Application.socket_options(:off) == []
    assert Mariner.Application.socket_options(nil) == expected.(131_072)

    for size <- [1024, 131_072, 262_144, 4_194_304] do
      assert {size, Mariner.Application.socket_options(size)} == {size, expected.(size)}
    end

    # macOS gives a Unix socket 8 KiB: both raised by default; Linux's ~208 KiB are left alone
    if system.recbuf < 131_072 and system.sndbuf < 131_072,
      do: assert(Mariner.Application.socket_options(nil) == [recbuf: 131_072, sndbuf: 131_072])
  end

  # Each one's settings and the size its connections' buffers are raised to (`:off`: the system's)
  for {name, buffer, configured, size} <- [
        {"the default", nil, nil, 131_072},
        {"off", "off", nil, :off},
        {"256k", "256k", nil, 262_144},
        {"not a size: the default", "12q", nil, 131_072},
        {"the config field's over the environment's", "256k", "off", :off}
      ] do
    test "a socket connection's buffers, MARINER_RENDER_SOCKET_BUFFER set before the application starts: #{name}" do
      :persistent_term.erase({Config, :socket_buffer_warned})
      log = restarted(unquote(buffer), unquote(configured))
      system = system_buffers()

      {{html, _}, []} = render(config())
      assert html =~ ~s(<fixture-render app="cart">)
      # The client's own socket: the connection the call went on, kept in the pool
      assert [buffers] = connections({:local, Fixture.socket()}, [:recbuf, :sndbuf, :buffer])
      assert_buffers(Map.take(buffers, [:recbuf, :sndbuf]), system, unquote(size))
      # Mint sets the user-level buffer to the largest of the three once connected (each read at most that)
      assert buffers.buffer >= max(buffers.recbuf, buffers.sndbuf)

      if unquote(buffer) == "12q",
        do: assert(log =~ "MARINER_RENDER_SOCKET_BUFFER=12q is not a size"),
        else: refute(log =~ "[warning]")
    end
  end

  test "TCP connections keep the system's buffers" do
    # A size above TCP's defaults: a socket connection's raised to it, a TCP connection's not
    restarted("4m")
    system = system_buffers()
    {{html, _}, []} = render(config())
    assert html =~ ~s(<fixture-render app="cart">)
    assert [buffers] = connections({:local, Fixture.socket()}, [:recbuf, :sndbuf])
    assert_buffers(buffers, system, 4_194_304)

    {{html, _}, []} = render(config(url: Fixture.render_url(), socket: ""))
    refute Map.has_key?(Fixture.echo_of(html), "socket")
    port = URI.parse(Fixture.render_url()).port
    {:ok, address} = :inet.getaddr(~c"127.0.0.1", :inet)
    assert [tcp] = connections({address, port}, [:recbuf, :sndbuf])
    assert tcp.recbuf < 4_194_304
    assert tcp.sndbuf < 4_194_304
  end

  # A socket connection's buffers against the system's: the system's with `:off`; else never lowered, and raised where
  # the system's is smaller (macOS: to the size; Linux caps it at `rmem_max`/`wmem_max` and reads back twice that)
  defp assert_buffers(buffers, system, :off), do: assert(buffers == system)

  defp assert_buffers(buffers, system, size) do
    for option <- [:recbuf, :sndbuf] do
      {own, got} = {system[option], buffers[option]}
      assert {option, got >= own} == {option, true}

      cond do
        own >= size -> :ok
        match?({:unix, :darwin}, :os.type()) -> assert {option, got} == {option, size}
        true -> assert {option, got > own} == {option, true}
      end
    end
  end

  test "the pipe goes over the socket" do
    {{html, headers}, warnings} = render(config())
    assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
    echo = Fixture.echo_of(html)
    assert %{"host" => "localhost", "connection" => connection} = echo["socket"]
    assert is_integer(connection)
    assert echo["stream"] == "buffered"
    assert echo["authorization"] == "Bearer " <> Fixture.secret()
    assert echo["request"] == %{"url" => @url, "headers" => %{"user-agent" => "exunit"}}
    assert Pages.header(headers, "content-length") == Integer.to_string(byte_size(html))
    assert warnings == []
  end

  test "the JSON form goes over the socket" do
    {{html, _}, warnings} = render(config(form: :json))
    assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
    echo = Fixture.echo_of(html)
    assert %{"host" => "localhost"} = echo["socket"]
    # The JSON form's call: no stream mode
    refute Map.has_key?(echo, "stream")
    assert warnings == []

    payload = %{html: Fixture.page(), request: %{url: @url, headers: %{}}}
    assert {:ok, answer} = Mariner.PageClient.post(config(), payload)
    assert %{"host" => "localhost"} = socket_of(answer.html)
  end

  for mode <- [:in_order, :any_order] do
    test "a streamed page over the socket, #{mode}" do
      page = String.replace(Fixture.page(), "</body>", "<!-- fixture:pause=600 --></body>")
      started = System.monotonic_time(:millisecond)

      {{first, rest, piped}, warnings} =
        Fixture.warnings(fn ->
          piped = Pages.pipe(config(stream: unquote(mode)), page, response_headers(page), @url, [])
          {:ok, first, piped} = PipedPage.read(piped)
          # The page's first part before the fake's pause ended, the rest after it
          assert System.monotonic_time(:millisecond) - started < 450
          {:ok, rest} = PipedPage.read_all(piped)
          assert System.monotonic_time(:millisecond) - started >= 600
          {first, rest, piped}
        end)

      html = first <> rest
      assert html =~ ~s(<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>)
      assert PipedPage.streamed?(piped)
      echo = Fixture.echo_of(html)
      assert echo["stream"] == unquote(mode |> to_string() |> String.replace("_", "-"))
      assert %{"host" => "localhost"} = echo["socket"]
      assert Pages.header(piped.headers, "cache-control") == "no-store, private"
      refute Pages.header(piped.headers, "content-length")
      assert warnings == []
      assert Process.info(self(), :message_queue_len) == {:message_queue_len, 0}
    end
  end

  test "the Host header is the URL's" do
    # As Mint writes it for TCP: the port only when it is not the scheme's default. An https URL's call is plain HTTP
    # over the socket
    for {url, host} <- [
          {"http://localhost/mariner/_mariner/render", "localhost"},
          {"http://localhost:4000/mariner/_mariner/render", "localhost:4000"},
          {"http://mariner.internal:80/mariner/_mariner/render", "mariner.internal"},
          {"https://mariner.internal/mariner/_mariner/render", "mariner.internal"},
          {"https://mariner.internal:8443/mariner/_mariner/render", "mariner.internal:8443"},
          {"http://[::1]:4000/mariner/_mariner/render", "[::1]:4000"}
        ] do
      {{html, _}, warnings} = render(config(url: url))
      assert {url, socket_of(html)["host"]} == {url, host}
      assert warnings == []
    end
  end

  test "a connection to the socket is kept, in a pool of its own" do
    {{first, _}, []} = render(config())
    # A call to the TCP fake between: its pool is another
    {{tcp, _}, []} = render(config(url: Fixture.render_url(), socket: ""))
    refute Map.has_key?(Fixture.echo_of(tcp), "socket")
    {{second, _}, []} = render(config(form: :json))
    # An island's redirect, its answer's page read and left
    login = Html.island("redirect-login", %{to: "/login"})
    assert Pages.pipe(config(island_redirects: true), login, response_headers(login), @url, []).status == 302
    {{third, _}, []} = render(config(stream: :in_order))
    assert socket_of(first)["connection"] == socket_of(second)["connection"]
    assert socket_of(second)["connection"] == socket_of(third)["connection"]
    # Finch's pool for the socket: keyed by its path, in the sockets' Finch, not in the TCP origins'
    pool = Finch.Pool.new({:http, {:local, Fixture.socket()}})
    assert {:ok, _} = Finch.find_pool(Mariner.SocketFinch, pool)
    assert :error = Finch.find_pool(Mariner.Finch, pool)
  end

  test "a proxy in the environment never applies to a socket call" do
    {{kept, _}, []} = render(config())
    saved = Map.new(@proxies, &{&1, System.get_env(&1)})

    on_exit(fn ->
      Enum.each(saved, fn
        {name, nil} -> System.delete_env(name)
        {name, value} -> System.put_env(name, value)
      end)
    end)

    Enum.each(@proxies, &System.put_env(&1, "http://127.0.0.1:1"))
    # The same socket by another path: another pool, a new connection made with the proxies set
    socket = Path.join([Path.dirname(Fixture.socket()), ".", Path.basename(Fixture.socket())])

    for url <- [Fixture.socket_url(), "https://mariner.internal/mariner/_mariner/render"] do
      {{html, _}, warnings} = render(config(url: url, socket: socket))
      assert html =~ ~s(<fixture-render app="cart">)
      assert socket_of(html)["connection"] != socket_of(kept)["connection"]
      assert warnings == []
    end
  end

  test "a socket that is missing or refuses fails as a closed port does" do
    refused = Fixture.refusing_socket()
    on_exit(fn -> File.rm(refused) end)
    missing = Fixture.socket() <> "-missing"

    for {settings, reason} <- [
          {[socket: missing], ":enoent"},
          {[socket: missing, form: :json], ":enoent"},
          {[socket: refused], ":econnrefused"}
        ] do
      started = System.monotonic_time(:millisecond)
      {{html, headers}, warnings} = render(config(settings))
      assert System.monotonic_time(:millisecond) - started < 1200
      assert html =~ ~s(<mariner-island name="cart" props=)
      refute html =~ "ssr"
      assert Pages.header(headers, "content-length") == Integer.to_string(byte_size(html))

      assert warnings == [
               "Mariner: the page endpoint failed, the page's islands render in the browser: " <>
                 "the page endpoint did not answer (#{reason})"
             ]
    end

    refute File.exists?(missing)
  end

  test "the timeout over the socket" do
    page = String.replace(Fixture.page(), "</body>", "<!-- fixture:delay=1500 --></body>")
    started = System.monotonic_time(:millisecond)
    {{html, _}, warnings} = render(config(timeout: 0.3), page)
    assert System.monotonic_time(:millisecond) - started < 1200
    assert html =~ ~s(<mariner-island name="cart")
    assert hd(warnings) =~ "the page endpoint did not answer within 0.3 s"
    assert Process.info(self(), :message_queue_len) == {:message_queue_len, 0}
  end

  test "the plug carries the setting" do
    page = Fixture.page()

    {conn, warnings} =
      Fixture.warnings(fn ->
        Plug.Test.conn(:get, "/page")
        |> Mariner.Plug.wrap([url: Fixture.socket_url(), socket: Fixture.socket(), secret: Fixture.secret()], fn conn ->
          conn |> Plug.Conn.put_resp_content_type("text/html") |> Plug.Conn.send_resp(200, page)
        end)
      end)

    assert conn.status == 200
    assert conn.resp_body =~ ~s(<fixture-render app="cart">)
    assert %{"host" => "localhost"} = socket_of(conn.resp_body)
    assert warnings == []
  end
end

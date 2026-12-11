# The fake page endpoint (integrations/fixtures/page-endpoint.mjs), started once for the run with the secret; it exits
# when its stdin closes (this VM went away). Without Node the tests tagged :fixture are skipped.
defmodule Mariner.Fixture do
  @secret "fixture-secret"
  @script Path.expand("../../fixtures/page-endpoint.mjs", __DIR__)
  @page ~s(<!doctype html><html><head><title>Shop</title></head><body>) <>
          ~s(<mariner-island ssr name="cart" props="{&quot;count&quot;:2}">Loading…</mariner-island>) <>
          ~s(</body></html>)

  def secret, do: @secret
  def page, do: @page

  def node_path do
    case System.get_env("NODE") do
      value when value in [nil, ""] -> System.find_executable("node")
      value -> value
    end
  end

  def start do
    port =
      Port.open({:spawn_executable, node_path()}, [
        :binary,
        :use_stdio,
        line: 4096,
        args: [@script, "--secret", @secret]
      ])

    receive do
      {^port, {:data, {:eol, "ready " <> url}}} -> :persistent_term.put({__MODULE__, :url}, String.trim(url))
    after
      10_000 -> raise "the fake page endpoint did not start"
    end
  end

  @doc "The fake's render URL (its page endpoint is the sibling …/_mariner/page)"
  def render_url, do: :persistent_term.get({__MODULE__, :url})

  @doc "What the fake read from the call, from the echo script it put in the page's head"
  def echo_of(html) do
    case Regex.run(~r{<script type="application/json" id="fixture-echo"[^>]*>(.*?)</script>}s, html) do
      [_, json] -> JSON.decode!(json)
      nil -> raise "the page has no fixture echo: the fake did not render it\n#{html}"
    end
  end

  @doc """
  A page endpoint of the test's own answering every call `200` with JSON (a page endpoint that answers no page): its
  render URL. Each connection: the call read, the answer written, the connection closed.
  """
  def not_a_page do
    {:ok, listener} = :gen_tcp.listen(0, [:binary, ip: {127, 0, 0, 1}, active: false, reuseaddr: true])
    {:ok, port} = :inet.port(listener)

    spawn_link(fn -> answer_json(listener) end)
    "http://127.0.0.1:#{port}/_mariner/render"
  end

  defp answer_json(listener) do
    with {:ok, socket} <- :gen_tcp.accept(listener) do
      read_call(socket, "")
      body = ~s({"html":""})

      :gen_tcp.send(
        socket,
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: #{byte_size(body)}\r\n" <>
          "Connection: close\r\n\r\n" <> body
      )

      :gen_tcp.close(socket)
      answer_json(listener)
    end
  end

  # The call's head and its Content-Length's body
  defp read_call(socket, buffer) do
    case :binary.split(buffer, "\r\n\r\n") do
      [head, body] ->
        length =
          case Regex.run(~r/content-length:\s*(\d+)/i, head) do
            [_, length] -> String.to_integer(length)
            nil -> 0
          end

        if byte_size(body) < length, do: read_more(socket, buffer)

      [_] ->
        read_more(socket, buffer)
    end
  end

  defp read_more(socket, buffer) do
    case :gen_tcp.recv(socket, 0, 5_000) do
      {:ok, bytes} -> read_call(socket, buffer <> bytes)
      _ -> :ok
    end
  end

  @doc """
  A page endpoint of the test's own that answers the first call with a page on a connection it keeps open, then reads
  the next call on that connection and closes it without an answer: its render URL. Each call read is
  `{:page_call, n, connection}` to `test` (both counted from 1); a call sent again would be a third.
  """
  def answering_once(test) do
    {:ok, listener} = :gen_tcp.listen(0, [:binary, ip: {127, 0, 0, 1}, active: false, reuseaddr: true])
    {:ok, port} = :inet.port(listener)

    spawn_link(fn -> answer_once(listener, test, {1, 1}) end)
    "http://127.0.0.1:#{port}/_mariner/render"
  end

  defp answer_once(listener, test, {n, connection}) do
    with {:ok, socket} <- :gen_tcp.accept(listener),
         do: answer_once(listener, test, {calls(socket, test, n, connection), connection + 1})
  end

  # Each call on a connection: the first answered (the connection kept), a later one read and the connection closed
  defp calls(socket, test, n, connection) do
    case call_came(socket, "") do
      :ok when n == 1 ->
        send(test, {:page_call, n, connection})
        body = "<!doctype html><html><head></head><body>answered</body></html>"

        :gen_tcp.send(
          socket,
          "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: #{byte_size(body)}\r\n\r\n" <>
            body
        )

        calls(socket, test, n + 1, connection)

      :ok ->
        send(test, {:page_call, n, connection})
        :gen_tcp.close(socket)
        n + 1

      :closed ->
        :gen_tcp.close(socket)
        n
    end
  end

  # A whole call (its head and its Content-Length's body) came, or the connection closed first
  defp call_came(socket, buffer) do
    with [head, body] <- :binary.split(buffer, "\r\n\r\n"),
         [_, length] <- Regex.run(~r/content-length:\s*(\d+)/i, head),
         true <- byte_size(body) >= String.to_integer(length) do
      :ok
    else
      _ ->
        case :gen_tcp.recv(socket, 0, 5_000) do
          {:ok, bytes} -> call_came(socket, buffer <> bytes)
          _ -> :closed
        end
    end
  end

  @doc "The warnings a function logged, and its result"
  def warnings(fun) do
    {result, log} = ExUnit.CaptureLog.with_log([level: :warning], fun)
    {result, Regex.scan(~r/\[warning\] (.+)/, log) |> Enum.map(fn [_, line] -> String.trim(line) end)}
  end
end

Application.put_env(:phoenix, :json_library, JSON)

if Mariner.Fixture.node_path() do
  Mariner.Fixture.start()
  ExUnit.start()
else
  IO.puts("node is not installed: the fake page endpoint's tests are skipped")
  ExUnit.start(exclude: [:fixture])
end

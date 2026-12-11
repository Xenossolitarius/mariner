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

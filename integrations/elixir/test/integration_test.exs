defmodule Mariner.IntegrationTest do
  # Against a real page endpoint (sail dev, sail serve --render): skipped unless MARINER_RENDER_URL is set; over a Unix
  # domain socket when MARINER_RENDER_SOCKET is set too (sail serve --render --socket <path>, the URL
  # http://localhost/{rootBase}/_mariner/render). MARINER_TEST_APP names an ssr app it serves (default tides, the
  # playground's). The JSON form, then the pipe in each mode: the page rendered whole, in order and in any order. Its
  # warnings are captured from every process and it sets MARINER_RENDER_SOCKET: not async
  use ExUnit.Case, async: false

  @moduletag skip: if(String.trim(System.get_env("MARINER_RENDER_URL", "")) == "", do: "MARINER_RENDER_URL is not set")

  alias Mariner.{Config, Fixture, Pages}

  # MARINER_RENDER_SOCKET back in the environment, where Config.load reads it (test_helper.exs keeps it aside)
  setup do
    if socket = Fixture.env_socket() do
      System.put_env("MARINER_RENDER_SOCKET", socket)
      on_exit(fn -> System.delete_env("MARINER_RENDER_SOCKET") end)
    end

    :ok
  end

  defp app, do: System.get_env("MARINER_TEST_APP", "") |> then(&if(&1 == "", do: "tides", else: &1))

  # sail dev's first render of an app can take seconds
  defp timeout, do: if(System.get_env("MARINER_RENDER_TIMEOUT", "") == "", do: [timeout: 5], else: [])

  test "the page endpoint renders an island, the JSON form" do
    app = app()

    page =
      "<!doctype html><html><head><title>t</title></head><body>#{Mariner.Html.island(app, %{}, id: "it-1")}</body></html>"

    assert {:ok, answer} =
             Mariner.PageClient.post(Config.load([form: :json] ++ timeout()), %{
               html: page,
               request: %{url: "http://localhost/", headers: %{}}
             })

    assert [%{"app" => ^app} = island] = answer.islands
    assert answer.rendered
    refute island["error"]
    assert answer.html =~ ~s(name="#{app}")
    assert answer.html =~ "<mariner-island ssr "
  end

  for mode <- Config.stream_modes() do
    @tag mode: mode
    test "the page endpoint renders an island, the pipe #{mode}", %{mode: mode} do
      app = app()
      island = Mariner.Html.island(app, %{}, id: "it-1", fallback: "Loading")
      page = "<!doctype html><html><head><title>t</title></head><body>#{island}</body></html>"
      config = Config.load([form: :pipe, stream: mode] ++ timeout())
      headers = [{"content-type", "text/html; charset=utf-8"}, {"cache-control", "private, max-age=60"}]

      {{html, headers}, warnings} =
        Fixture.warnings(fn -> Pages.render(config, page, headers, "http://localhost/", []) end)

      assert warnings == []
      assert html =~ ~s(name="#{app}")
      assert html =~ ~s(id="it-1")
      assert String.ends_with?(html, "</body></html>")

      case mode do
        :buffered ->
          assert html =~ "<mariner-island ssr "
          refute html =~ ">Loading</mariner-island>"

        :in_order ->
          assert html =~ "<mariner-swap hidden></mariner-swap>"
          assert Pages.header(headers, "cache-control") == "no-store, private"

        :any_order ->
          assert html =~ "<mariner-island stream "
          assert html =~ ~s(<template data-mariner-result="#{app}">)
          assert Pages.header(headers, "cache-control") == "no-store, private"
      end
    end
  end
end

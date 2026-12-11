defmodule Mariner.IntegrationTest do
  # Against a real page endpoint (sail dev, sail serve --render): skipped unless MARINER_RENDER_URL is set.
  # MARINER_TEST_APP names an ssr app it serves (default tides, the playground's).
  use ExUnit.Case, async: true

  @moduletag skip: if(String.trim(System.get_env("MARINER_RENDER_URL", "")) == "", do: "MARINER_RENDER_URL is not set")

  test "the page endpoint renders an island" do
    app = System.get_env("MARINER_TEST_APP", "") |> then(&if(&1 == "", do: "tides", else: &1))

    page =
      "<!doctype html><html><head><title>t</title></head><body>#{Mariner.Html.island(app, %{}, id: "it-1")}</body></html>"

    assert {:ok, answer} =
             Mariner.PageClient.post(Mariner.Config.load(), %{
               html: page,
               request: %{url: "http://localhost/", headers: %{}}
             })

    assert [%{"app" => ^app} = island] = answer.islands
    assert answer.rendered
    refute island["error"]
    assert answer.html =~ ~s(name="#{app}")
  end
end

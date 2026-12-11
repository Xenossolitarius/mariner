defmodule Mariner.ComponentsTest do
  use ExUnit.Case, async: true

  import Phoenix.Component
  import Mariner.Components

  @line_separator <<0x2028::utf8>>

  defp html(rendered), do: rendered |> Phoenix.HTML.Safe.to_iodata() |> IO.iodata_to_binary() |> String.trim()

  test "the island component writes the helper's tag" do
    assigns = %{cart: %{count: 2}, title: "<Loading>"}

    island =
      html(~H"""
      <.mariner_island name="cart" props={@cart} id="cart-1" timeout={500} class="wide" hidden>
        <p>{@title}</p>
      </.mariner_island>
      """)

    # The global attributes after the helper's own, in HEEx's order
    assert island =~
             ~r|^<mariner-island ssr name="cart" props="\{&quot;count&quot;:2\}" id="cart-1" timeout="500"( hidden\| class="wide"){2}>|

    assert String.ends_with?(island, ">\n  <p>&lt;Loading&gt;</p>\n</mariner-island>")

    assert html(~H"""
           <.mariner_island name="menu" ssr={false} loading="idle" phx-update="ignore" />
           """) == ~s(<mariner-island name="menu" loading="idle" phx-update="ignore"></mariner-island>)
  end

  test "the island component escapes the props as the helper does" do
    props = %{title: "Fish & \"Chips\" <b> 'x' " <> @line_separator <> " é"}
    assigns = %{props: props}

    rendered =
      html(~H"""
      <.mariner_island name="cart" props={@props} />
      """)

    assert rendered == Mariner.Html.island("cart", props)
  end

  test "the cargo component" do
    assigns = %{cargo: %{tip: "<b>"}}

    assert html(~H"""
           <.mariner_cargo app="cart" data={@cargo} nonce="r4nd0m" />
           """) == Mariner.Html.cargo("cart", %{tip: "<b>"}, nonce: "r4nd0m")
  end
end

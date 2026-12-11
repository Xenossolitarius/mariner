defmodule Mariner.HtmlTest do
  use ExUnit.Case, async: true

  alias Mariner.Html

  @line_separator <<0x2028::utf8>>
  @paragraph_separator <<0x2029::utf8>>
  @tricky "Fish & \"Chips\" <b> 'x' </script> " <> @line_separator <> @paragraph_separator <> " é 漢字"

  test "the island tag" do
    assert Html.island("cart", %{count: 2}, fallback: "<p>Loading</p>", id: "cart-1", loading: "visible", timeout: 2000) ==
             ~s(<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" loading="visible" timeout="2000"><p>Loading</p></mariner-island>)

    assert Html.island("cart", nil, ssr: false, src: "/x/cart/navigator.js") ==
             ~s(<mariner-island name="cart" src="/x/cart/navigator.js"></mariner-island>)

    assert Html.island_start("cart", %{}) == ~s(<mariner-island ssr name="cart" props="{}">)
  end

  test "props are escaped and read back" do
    tag = Html.island("cart", %{title: @tricky})

    for raw <- ["<b>", "</script", @line_separator, @paragraph_separator, ~s("Chips"), "'x'", "& "] do
      refute String.contains?(tag, raw), "#{inspect(raw)} is in the tag unescaped: #{tag}"
    end

    assert String.contains?(tag, "\\u" <> "2028" <> "\\u" <> "2029")
    [_, attribute] = Regex.run(~r/props="([^"]*)"/, tag)
    # What a browser reads from the attribute, then JSON.parse
    text =
      attribute
      |> String.replace("&quot;", "\"")
      |> String.replace("&#39;", "'")
      |> String.replace("&lt;", "<")
      |> String.replace("&gt;", ">")
      |> String.replace("&amp;", "&")

    assert JSON.decode!(text) == %{"title" => @tricky}
  end

  test "the cargo script" do
    script = Html.cargo(~s(a"b), %{tip: @tricky}, nonce: ~s(n"1))

    assert String.starts_with?(
             script,
             ~s(<script type="application/json" data-mariner="cargo" data-app="a&quot;b" nonce="n&quot;1">)
           )

    [_, text] = Regex.run(~r/^<script[^>]*>(.*)<\/script>$/s, script)

    for raw <- ["<", @line_separator, @paragraph_separator] do
      refute String.contains?(text, raw), "#{inspect(raw)} is in the script unescaped: #{text}"
    end

    assert String.contains?(text, "\\u" <> "003c/script")
    assert JSON.decode!(text) == %{"tip" => @tricky}

    assert Html.cargo("cart", nil) ==
             ~s(<script type="application/json" data-mariner="cargo" data-app="cart">null</script>)
  end

  test "extra attributes" do
    attributes = [
      class: ~s(wide "x"),
      hidden: true,
      "data-empty": "",
      "data-off": false,
      "data-nil": nil,
      "data-n": 3,
      NAME: "ignored",
      ssr: true
    ]

    assert Html.island("cart", nil, attributes: attributes) ==
             ~s(<mariner-island ssr name="cart" class="wide &quot;x&quot;" hidden data-empty data-n="3"></mariner-island>)

    assert Html.island("cart", nil, attributes: %{"phx-update" => "ignore"}) ==
             ~s(<mariner-island ssr name="cart" phx-update="ignore"></mariner-island>)

    assert_raise ArgumentError, fn -> Html.island("cart", nil, attributes: [{~s(on"x), "1"}]) end
  end

  test "props are a JSON object" do
    for props <- [[1], "text", 3] do
      assert_raise ArgumentError, fn -> Html.island("cart", props) end
    end
  end

  test "escape" do
    assert Html.escape(~s(<a href="x">'&'</a>)) == "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"
  end
end

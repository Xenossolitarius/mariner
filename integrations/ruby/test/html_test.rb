# frozen_string_literal: true

require_relative "test_helper"
require "cgi"

# The island tag and the cargo script: their escaping, read back as a browser reads it
class HtmlTest < Minitest::Test
  TRICKY = "Fish & \"Chips\" 'n' <b>bold</b> </script><script>alert(1)</script> \u2028\u2029 é ü 漢字 🐟"

  # The props attribute's value as an HTML parser gives it to the island, then as JSON
  def props_of(html)
    JSON.parse(CGI.unescapeHTML(html[/props="([^"]*)"/, 1]))
  end

  def test_the_island_tag
    assert_equal(
      '<mariner-island ssr name="cart" props="{&quot;count&quot;:2,&quot;tags&quot;:[&quot;a&quot;]}" id="cart-1" ' \
      'src="/cart/navigator.js" loading="visible" timeout="3000"><p>Loading…</p></mariner-island>',
      Mariner::Html.island("cart", { count: 2, tags: ["a"] }, fallback: "<p>Loading…</p>", id: "cart-1",
                                                              src: "/cart/navigator.js", loading: "visible", timeout: 3000)
    )
    assert_equal '<mariner-island name="cart"></mariner-island>', Mariner::Html.island("cart", ssr: false)
  end

  def test_quotes_and_markup_in_props_are_escaped
    html = Mariner::Html.island("cart", { title: TRICKY })
    props = html[/props="([^"]*)"/, 1]
    refute_match(/["<>']/, props)
    assert_includes props, "&quot;"
    assert_equal TRICKY, props_of(html)["title"]
  end

  def test_line_and_paragraph_separators_are_json_escapes
    html = Mariner::Html.island("cart", { text: "a\u2028b\u2029c" })
    assert_includes html, "\\u2028"
    assert_includes html, "\\u2029"
    refute_includes html, "\u2028"
    refute_includes html, "\u2029"
    assert_equal "a\u2028b\u2029c", props_of(html)["text"]
  end

  def test_non_ascii_is_read_back
    html = Mariner::Html.island("cart", { name: "Ćevapi é 漢字 🐟" })
    assert_includes html, "Ćevapi é 漢字 🐟"
    assert_equal "Ćevapi é 漢字 🐟", props_of(html)["name"]
  end

  def test_the_cargo_script
    html = Mariner::Html.cargo("cart\"x", { tip: TRICKY }, nonce: "n\"1")
    assert html.start_with?('<script type="application/json" data-mariner="cargo" data-app="cart&quot;x" nonce="n&quot;1">')
    text = html[%r{\A<script [^>]*>(.*)</script>\z}m, 1]
    # Nothing in the script's text ends it or starts a comment: `<` is a JSON escape there
    refute_includes text, "<"
    assert_includes text, "\\u003c/script"
    refute_includes text, "\u2028"
    assert_equal TRICKY, JSON.parse(text)["tip"]
    assert_equal '<script type="application/json" data-mariner="cargo" data-app="cart">null</script>', Mariner::Html.cargo("cart", nil)
  end

  def test_extra_attributes
    html = Mariner::Html.island("cart", attributes: {
                                  "class" => 'a "b"', hidden: true, "data-empty" => "", "data-off" => false,
                                  "data-nil" => nil, "NAME" => "other", "ssr" => false
                                })
    assert_equal '<mariner-island ssr name="cart" class="a &quot;b&quot;" hidden data-empty></mariner-island>', html
    assert_raises(ArgumentError) { Mariner::Html.island("cart", attributes: { "on click" => "x" }) }
    assert_raises(ArgumentError) { Mariner::Html.island("cart", attributes: { "x\"y" => "x" }) }
  end

  def test_props_are_a_json_object
    assert_raises(ArgumentError) { Mariner::Html.island("cart", '{"a":1}') }
    assert_raises(ArgumentError) { Mariner::Html.island("cart", [1, 2]) }
    assert_includes Mariner::Html.island("cart", { "Key" => 1 }), "{&quot;Key&quot;:1}"
  end

  def test_names_and_the_fallback_as_given
    assert_equal '<mariner-island ssr name="a&quot;&gt;&lt;b" id="x&amp;y"><b>as given</b></mariner-island>',
                 Mariner::Html.island("a\"><b", fallback: "<b>as given</b>", id: "x&y")
    assert_equal "&amp;&lt;&gt;&quot;&#39;", Mariner::Html.escape("&<>\"'")
  end
end

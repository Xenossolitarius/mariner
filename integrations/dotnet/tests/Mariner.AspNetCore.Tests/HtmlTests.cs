using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Mariner.AspNetCore.Tests;

/// <summary>The island tag and the cargo script: their escaping, read back as a browser reads it</summary>
public partial class HtmlTests
{
  private const string Tricky = "Fish & \"Chips\" 'n' <b>bold</b> </script><script>alert(1)</script> \u2028\u2029 é ü 漢字 🐟";

  [GeneratedRegex("props=\"([^\"]*)\"")]
  private static partial Regex PropsAttribute();

  [GeneratedRegex("^<script [^>]*>(.*)</script>$", RegexOptions.Singleline)]
  private static partial Regex ScriptText();

  /// <summary>The props attribute's value as an HTML parser gives it to the island, then as JSON</summary>
  private static JsonElement PropsOf(string html) =>
      JsonDocument.Parse(WebUtility.HtmlDecode(PropsAttribute().Match(html).Groups[1].Value)).RootElement;

  [Fact]
  public void TheIslandTag()
  {
    Assert.Equal(
        "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2,&quot;tags&quot;:[&quot;a&quot;]}\" id=\"cart-1\" src=\"/cart/navigator.js\" loading=\"visible\" timeout=\"3000\"><p>Loading…</p></mariner-island>",
        MarinerHtml.Island("cart", new { count = 2, tags = new[] { "a" } }, "<p>Loading…</p>", id: "cart-1", src: "/cart/navigator.js", loading: "visible", timeout: 3000));
    Assert.Equal("<mariner-island name=\"cart\"></mariner-island>", MarinerHtml.Island("cart", ssr: false));
  }

  [Fact]
  public void QuotesAndMarkupInPropsAreEscaped()
  {
    var html = MarinerHtml.Island("cart", new Dictionary<string, object> { ["title"] = Tricky });
    var props = PropsAttribute().Match(html).Groups[1].Value;
    Assert.DoesNotContain("\"", props);
    Assert.DoesNotContain("<", props);
    Assert.DoesNotContain(">", props);
    Assert.DoesNotContain("'", props);
    Assert.Contains("&amp;", props);
    Assert.Equal(Tricky, PropsOf(html).GetProperty("title").GetString());
  }

  [Fact]
  public void LineAndParagraphSeparatorsAreJsonEscapes()
  {
    var html = MarinerHtml.Island("cart", new { text = "a\u2028b\u2029c" });
    Assert.Contains("\\u2028", html);
    Assert.Contains("\\u2029", html);
    Assert.DoesNotContain("\u2028", html);
    Assert.DoesNotContain("\u2029", html);
    Assert.Equal("a\u2028b\u2029c", PropsOf(html).GetProperty("text").GetString());
  }

  [Fact]
  public void NonAsciiIsReadBack()
  {
    var html = MarinerHtml.Island("cart", new { name = "Ćevapi é 漢字" });
    Assert.Contains("Ćevapi é 漢字", html);
    Assert.Equal("Ćevapi é 漢字", PropsOf(html).GetProperty("name").GetString());
    Assert.Equal("🐟", PropsOf(MarinerHtml.Island("cart", new { fish = "🐟" })).GetProperty("fish").GetString());
  }

  [Fact]
  public void TheCargoScript()
  {
    var html = MarinerHtml.Cargo("cart\"x", new Dictionary<string, object> { ["tip"] = Tricky }, "n\"1");
    Assert.StartsWith("<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"cart&quot;x\" nonce=\"n&quot;1\">", html);
    var text = ScriptText().Match(html).Groups[1].Value;
    // Nothing in the script's text ends it or starts a comment: `<` is a JSON escape there
    Assert.DoesNotContain("<", text);
    Assert.Contains("\\u003c/script>", text);
    Assert.DoesNotContain("\u2028", text);
    Assert.Equal(Tricky, JsonDocument.Parse(text).RootElement.GetProperty("tip").GetString());
    Assert.Equal("<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"cart\">null</script>", MarinerHtml.Cargo("cart", null));
  }

  [Fact]
  public void ExtraAttributes()
  {
    var html = MarinerHtml.Island("cart", attributes: new Dictionary<string, object?>
    {
      ["class"] = "a \"b\"",
      ["hidden"] = true,
      ["data-empty"] = "",
      ["data-off"] = false,
      ["data-null"] = null,
      ["NAME"] = "other",
      ["ssr"] = false,
    });
    Assert.Equal("<mariner-island ssr name=\"cart\" class=\"a &quot;b&quot;\" hidden data-empty></mariner-island>", html);
    Assert.Throws<ArgumentException>(() => MarinerHtml.Island("cart", attributes: new Dictionary<string, object?> { ["on click"] = "x" }));
    Assert.Throws<ArgumentException>(() => MarinerHtml.Island("cart", attributes: new Dictionary<string, object?> { ["x\"y"] = "x" }));
  }

  [Fact]
  public void PropsAreAJsonObject()
  {
    Assert.Throws<ArgumentException>(() => MarinerHtml.Island("cart", "{\"a\":1}"));
    Assert.Throws<ArgumentException>(() => MarinerHtml.Island("cart", new[] { 1, 2 }));
    // Web defaults: camelCase properties, dictionary keys as they are; JSON nodes as they are
    Assert.Contains("{&quot;productId&quot;:1}", MarinerHtml.Island("cart", new Product(1)));
    Assert.Contains("{&quot;Key&quot;:1}", MarinerHtml.Island("cart", new Dictionary<string, int> { ["Key"] = 1 }));
    Assert.Contains("{&quot;a&quot;:1}", MarinerHtml.Island("cart", JsonDocument.Parse("{\"a\":1}").RootElement));
  }

  [Fact]
  public void NamesAndTheFallbackAsGiven()
  {
    Assert.Equal(
        "<mariner-island ssr name=\"a&quot;&gt;&lt;b\" id=\"x&amp;y\"><b>as given</b></mariner-island>",
        MarinerHtml.Island("a\"><b", fallback: "<b>as given</b>", id: "x&y"));
    Assert.Equal("&amp;&lt;&gt;&quot;&#39;", MarinerHtml.Escape("&<>\"'"));
  }

  private sealed record Product(int ProductId);
}

using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Mariner.AspNetCore;

/// <summary>
/// The island tag and the cargo script as strings, escaped as the Islands guide says for server templates. Razor
/// prints them with the Tag Helpers (<c>&lt;mariner-island&gt;</c>, <c>&lt;mariner-cargo&gt;</c>), the
/// <c>Html.MarinerIsland</c>/<c>Html.MarinerCargo</c> helpers, or Blazor's <c>MarinerIsland</c> component.
/// </summary>
public static partial class MarinerHtml
{
  /// <summary>
  /// How props and cargo become JSON: <see cref="JsonSerializerDefaults.Web"/> (camelCase property names,
  /// dictionary keys as they are) with non-ASCII text written as it is. Set it once at startup for other options.
  /// </summary>
  public static JsonSerializerOptions JsonOptions { get; set; } =
      new(JsonSerializerDefaults.Web) { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

  /// <summary>Attributes the helper writes from its own arguments</summary>
  internal static readonly HashSet<string> Own = new(StringComparer.OrdinalIgnoreCase)
    {
        "ssr", "name", "props", "id", "src", "loading", "timeout",
    };

  [GeneratedRegex("^[A-Za-z_:][A-Za-z0-9_:.-]*$")]
  private static partial Regex AttributeName();

  /// <summary><c>&amp;</c>, <c>&lt;</c>, <c>&gt;</c>, <c>"</c> and <c>'</c> as character references: an attribute value or text</summary>
  public static string Escape(object? value)
  {
    var text = Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture) ?? "";
    if (text.AsSpan().IndexOfAny("&<>\"'") < 0) return text;
    var escaped = new StringBuilder(text.Length + 16);
    foreach (var character in text)
    {
      escaped.Append(character switch
      {
        '&' => "&amp;",
        '<' => "&lt;",
        '>' => "&gt;",
        '"' => "&quot;",
        '\'' => "&#39;",
        _ => character.ToString(),
      });
    }
    return escaped.ToString();
  }

  /// <summary>JSON as the render service writes it: U+2028 and U+2029 as JSON's escapes</summary>
  internal static string Json(object? value) =>
      JsonSerializer.Serialize(value, JsonOptions).Replace("\u2028", "\\u2028").Replace("\u2029", "\\u2029");

  /// <summary>An island's props as JSON text: a value that serializes to a JSON object, else an <see cref="ArgumentException"/></summary>
  public static string PropsJson(object props)
  {
    var text = Json(props);
    if (!text.StartsWith('{'))
    {
      throw new ArgumentException("Mariner: an island's props are names and values (a JSON object)", nameof(props));
    }
    return text;
  }

  /// <summary>
  /// <c>&lt;mariner-island ssr name="…" props="…"&gt;fallback&lt;/mariner-island&gt;</c>: <c>ssr</c> first
  /// (<paramref name="ssr"/> false: a client-only island, no <c>ssr</c>), the props JSON in the attribute,
  /// HTML-escaped, then <c>id</c>, <c>src</c>, <c>loading</c>, <c>timeout</c> and <paramref name="attributes"/>
  /// (a true value or <c>""</c> writes the name alone, false and null nothing, the helper's own names skipped). The
  /// fallback is HTML the template made, written as it is.
  /// </summary>
  public static string Island(
      string name,
      object? props = null,
      string? fallback = null,
      string? id = null,
      string? src = null,
      string? loading = null,
      int? timeout = null,
      bool ssr = true,
      IEnumerable<KeyValuePair<string, object?>>? attributes = null) =>
      StartTag(name, props, id, src, loading, timeout, ssr, attributes)
          .Append('>')
          .Append(fallback)
          .Append("</mariner-island>")
          .ToString();

  /// <summary>The island's start tag without its closing <c>&gt;</c>: the Tag Helper adds Razor's attributes</summary>
  internal static StringBuilder StartTag(
      string name,
      object? props,
      string? id,
      string? src,
      string? loading,
      int? timeout,
      bool ssr,
      IEnumerable<KeyValuePair<string, object?>>? attributes)
  {
    var html = new StringBuilder("<mariner-island");
    if (ssr) html.Append(" ssr");
    html.Append(" name=\"").Append(Escape(name)).Append('"');
    if (props is not null) html.Append(" props=\"").Append(Escape(PropsJson(props))).Append('"');
    Attribute(html, "id", id);
    Attribute(html, "src", src);
    Attribute(html, "loading", loading);
    Attribute(html, "timeout", timeout?.ToString(System.Globalization.CultureInfo.InvariantCulture));
    foreach (var (attribute, value) in attributes ?? [])
    {
      CheckName(attribute);
      if (Own.Contains(attribute) || value is null || value is false) continue;
      if (value is true || value is "") html.Append(' ').Append(attribute);
      else html.Append(' ').Append(attribute).Append("=\"").Append(Escape(value)).Append('"');
    }
    return html;
  }

  /// <summary>
  /// <c>&lt;script type="application/json" data-mariner="cargo" data-app="…"&gt;</c> with the app's cargo for this
  /// page view, as Mariner's <c>embeddedCargo</c> writes it: the JSON not HTML-escaped, <c>&lt;</c> (and U+2028,
  /// U+2029) as JSON escapes; the app's name and the nonce attribute-escaped.
  /// </summary>
  public static string Cargo(string app, object? data, string? nonce = null)
  {
    var text = Json(data).Replace("<", "\\u003c");
    var nonceAttribute = string.IsNullOrEmpty(nonce) ? "" : $" nonce=\"{Escape(nonce)}\"";
    return $"<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"{Escape(app)}\"{nonceAttribute}>{text}</script>";
  }

  /// <summary>An attribute name an HTML parser reads as one, else an <see cref="ArgumentException"/></summary>
  internal static void CheckName(string attribute)
  {
    if (!AttributeName().IsMatch(attribute))
    {
      throw new ArgumentException($"Mariner: \"{attribute}\" is no attribute name", nameof(attribute));
    }
  }

  private static void Attribute(StringBuilder html, string attribute, string? value)
  {
    if (!string.IsNullOrEmpty(value)) html.Append(' ').Append(attribute).Append("=\"").Append(Escape(value)).Append('"');
  }
}

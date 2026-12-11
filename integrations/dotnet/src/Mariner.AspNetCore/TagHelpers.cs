using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Razor.TagHelpers;

namespace Mariner.AspNetCore.TagHelpers;

/// <summary>
/// <c>&lt;mariner-island name="cart" props="Model.Cart"&gt;fallback&lt;/mariner-island&gt;</c> in a Razor view or
/// page (<c>@addTagHelper *, Mariner.AspNetCore</c>): the tag <see cref="MarinerHtml.Island"/> writes, <c>ssr</c>
/// first, its content the fallback. <c>props</c> is a C# value (it serializes to a JSON object), <c>ssr="false"</c>
/// a client-only island; any other attribute is written after the helper's own, as Razor encodes it.
/// <c>&lt;!mariner-island&gt;</c> opts a hand-written tag out.
/// </summary>
[HtmlTargetElement("mariner-island")]
public sealed class MarinerIslandTagHelper(HtmlEncoder encoder) : TagHelper
{
  [HtmlAttributeName("name")]
  public string Name { get; set; } = "";

  [HtmlAttributeName("props")]
  public object? Props { get; set; }

  [HtmlAttributeName("id")]
  public string? Id { get; set; }

  [HtmlAttributeName("src")]
  public string? Src { get; set; }

  [HtmlAttributeName("loading")]
  public string? Loading { get; set; }

  [HtmlAttributeName("timeout")]
  public int? Timeout { get; set; }

  [HtmlAttributeName("ssr")]
  public bool Ssr { get; set; } = true;

  public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
  {
    var fallback = (await output.GetChildContentAsync()).GetContent(encoder);
    var html = new StringWriter(MarinerHtml.StartTag(Name, Props, Id, Src, Loading, Timeout, Ssr, null));
    // The other attributes as Razor wrote them
    foreach (var attribute in output.Attributes)
    {
      if (MarinerHtml.Own.Contains(attribute.Name)) continue;
      html.Write(' ');
      attribute.WriteTo(html, encoder);
    }
    html.Write('>');
    html.Write(fallback);
    html.Write("</mariner-island>");
    output.TagName = null;
    output.Attributes.Clear();
    output.Content.SetHtmlContent(html.ToString());
  }
}

/// <summary>
/// <c>&lt;mariner-cargo app="cart" data="Model.CartCargo" nonce="@nonce" /&gt;</c>: the app's cargo script
/// (<see cref="MarinerHtml.Cargo"/>) for this page view. <c>data</c> is a C# value.
/// </summary>
[HtmlTargetElement("mariner-cargo")]
public sealed class MarinerCargoTagHelper : TagHelper
{
  [HtmlAttributeName("app")]
  public string App { get; set; } = "";

  [HtmlAttributeName("data")]
  public object? Data { get; set; }

  [HtmlAttributeName("nonce")]
  public string? Nonce { get; set; }

  public override void Process(TagHelperContext context, TagHelperOutput output)
  {
    output.TagName = null;
    output.Attributes.Clear();
    output.Content.SetHtmlContent(MarinerHtml.Cargo(App, Data, Nonce));
  }
}

using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Rendering;

namespace Mariner.AspNetCore.Components;

/// <summary>
/// <c>&lt;MarinerIsland Name="cart" Props="cart"&gt;fallback&lt;/MarinerIsland&gt;</c> in a Blazor component: the
/// island tag, <c>ssr</c> first, its child content the fallback. In Blazor's static server rendering the island is
/// written with <c>data-permanent</c> (its <c>Id</c>, else its <c>Name</c>), so enhanced navigation keeps a running
/// island when the next page has the same one (its attributes updated: new props reach the app), and with
/// <c>data-enhance-nav="false"</c>, so Blazor leaves the links inside it to the browser (and Helm). Inside an
/// interactive component (Server, WebAssembly, Auto, prerendered or not) it is client-only: no <c>ssr</c>, since
/// Blazor renders that part again in the browser.
/// </summary>
public sealed class MarinerIsland : ComponentBase
{
  /// <summary>The app's name</summary>
  [Parameter, EditorRequired]
  public string Name { get; set; } = "";

  /// <summary>The app's props: a value that serializes to a JSON object</summary>
  [Parameter]
  public object? Props { get; set; }

  [Parameter]
  public string? Id { get; set; }

  [Parameter]
  public string? Src { get; set; }

  /// <summary><c>eager</c>, <c>visible</c> or <c>idle</c></summary>
  [Parameter]
  public string? Loading { get; set; }

  /// <summary>Milliseconds the island waits for its app before it gives up</summary>
  [Parameter]
  public int? Timeout { get; set; }

  /// <summary>False: a client-only island</summary>
  [Parameter]
  public bool Ssr { get; set; } = true;

  /// <summary>The fallback: what the island shows until its app runs, and keeps when it cannot</summary>
  [Parameter]
  public RenderFragment? ChildContent { get; set; }

  /// <summary>More attributes, written after the island's own (<c>data-permanent</c> and <c>data-enhance-nav</c> too)</summary>
  [Parameter(CaptureUnmatchedValues = true)]
  public IReadOnlyDictionary<string, object>? AdditionalAttributes { get; set; }

  /// <summary>Blazor's static server rendering: the page the middleware renders, the HTML enhanced navigation brings</summary>
  private bool Static => !RendererInfo.IsInteractive && AssignedRenderMode is null;

  protected override void BuildRenderTree(RenderTreeBuilder builder)
  {
    builder.OpenElement(0, "mariner-island");
    if (Ssr && Static) builder.AddAttribute(1, "ssr", true);
    builder.AddAttribute(2, "name", Name);
    if (Props is not null) builder.AddAttribute(3, "props", MarinerHtml.PropsJson(Props));
    if (!string.IsNullOrEmpty(Id)) builder.AddAttribute(4, "id", Id);
    if (!string.IsNullOrEmpty(Src)) builder.AddAttribute(5, "src", Src);
    if (!string.IsNullOrEmpty(Loading)) builder.AddAttribute(6, "loading", Loading);
    if (Timeout is { } timeout) builder.AddAttribute(7, "timeout", timeout.ToString(System.Globalization.CultureInfo.InvariantCulture));
    if (Static)
    {
      builder.AddAttribute(8, "data-permanent", string.IsNullOrEmpty(Id) ? Name : Id);
      builder.AddAttribute(9, "data-enhance-nav", "false");
    }
    if (AdditionalAttributes is not null)
    {
      foreach (var name in AdditionalAttributes.Keys) MarinerHtml.CheckName(name);
      builder.AddMultipleAttributes(10, AdditionalAttributes.Where(attribute => !MarinerHtml.Own.Contains(attribute.Key)));
    }
    builder.AddContent(11, ChildContent);
    builder.CloseElement();
  }
}

/// <summary>
/// <c>&lt;MarinerCargo App="cart" Data="cargo" Nonce="@nonce" /&gt;</c>: the app's cargo script
/// (<see cref="MarinerHtml.Cargo"/>) for this page view.
/// </summary>
public sealed class MarinerCargo : ComponentBase
{
  [Parameter, EditorRequired]
  public string App { get; set; } = "";

  [Parameter]
  public object? Data { get; set; }

  [Parameter]
  public string? Nonce { get; set; }

  protected override void BuildRenderTree(RenderTreeBuilder builder) =>
      builder.AddMarkupContent(0, MarinerHtml.Cargo(App, Data, Nonce));
}

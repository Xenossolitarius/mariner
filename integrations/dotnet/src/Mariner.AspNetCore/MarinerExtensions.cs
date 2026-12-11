using Mariner.AspNetCore;
using Microsoft.AspNetCore.Html;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

// The usual namespaces, so `builder.Services.AddMariner()`, `app.UseMariner()` and `Html.MarinerIsland(…)` need no using
namespace Microsoft.Extensions.DependencyInjection
{
  public static class MarinerServiceCollectionExtensions
  {
    /// <summary>
    /// Mariner's settings from the configuration's <c>MARINER_RENDER_URL</c>, <c>MARINER_RENDER_SOCKET</c>,
    /// <c>MARINER_RENDER_SOCKET_BUFFER</c>, <c>MARINER_RENDER_SECRET</c>, <c>MARINER_RENDER_TIMEOUT</c>,
    /// <c>MARINER_BASE</c>, <c>MARINER_STREAM</c>, <c>MARINER_PAGE_FORM</c> and <c>MARINER_PROXY</c> (the environment's,
    /// in a default host), then <paramref name="configure"/>; the page endpoint's client and <see cref="MarinerPages"/>.
    /// </summary>
    public static IServiceCollection AddMariner(this IServiceCollection services, Action<MarinerOptions>? configure = null)
    {
      var options = services.AddOptions<MarinerOptions>().Configure<IConfiguration>((options, configuration) => options.ReadFrom(configuration));
      if (configure is not null) options.Configure(configure);
      services.TryAddSingleton(provider => new PageClient(
          provider.GetRequiredService<IOptions<MarinerOptions>>().Value,
          logger: provider.GetService<ILogger<PageClient>>()));
      services.TryAddSingleton(provider => new MarinerPages(
          provider.GetRequiredService<IOptions<MarinerOptions>>().Value,
          provider.GetRequiredService<PageClient>(),
          provider.GetRequiredService<ILogger<MarinerPages>>()));
      return services;
    }
  }
}

namespace Microsoft.AspNetCore.Builder
{
  public static class MarinerApplicationBuilderExtensions
  {
    /// <summary>
    /// The middleware rendering each page's <c>ssr</c> islands in one call of Mariner's page endpoint, its answer sent
    /// as it arrives (the JSON form's once complete). Put it after the exception handler and compression and before
    /// what makes pages (static files, routing, Razor Pages, MVC, Blazor).
    /// </summary>
    public static IApplicationBuilder UseMariner(this IApplicationBuilder app) => app.UseMiddleware<MarinerMiddleware>();
  }
}

namespace Microsoft.AspNetCore.Mvc.Rendering
{
  public static class MarinerHtmlHelperExtensions
  {
    /// <summary>The island tag (<see cref="MarinerHtml.Island"/>) as HTML Razor prints as it is</summary>
    public static IHtmlContent MarinerIsland(
        this IHtmlHelper html,
        string name,
        object? props = null,
        string? fallback = null,
        string? id = null,
        string? src = null,
        string? loading = null,
        int? timeout = null,
        bool ssr = true,
        IEnumerable<KeyValuePair<string, object?>>? attributes = null) =>
        new HtmlString(MarinerHtml.Island(name, props, fallback, id, src, loading, timeout, ssr, attributes));

    /// <summary>The cargo script (<see cref="MarinerHtml.Cargo"/>) as HTML Razor prints as it is</summary>
    public static IHtmlContent MarinerCargo(this IHtmlHelper html, string app, object? data, string? nonce = null) =>
        new HtmlString(MarinerHtml.Cargo(app, data, nonce));
  }
}

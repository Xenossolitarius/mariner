using Mariner.AspNetCore.Tests.Components;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Mariner.AspNetCore.Tests;

/// <summary>
/// An ASP.NET Core app on a random port with the middleware: a Razor page (<c>/razor</c>), Blazor pages
/// (<c>/blazor</c>, <c>/blazor/streamed</c>, <c>/blazor/interactive</c>), minimal API answers (<c>/paused</c> and
/// <c>/cut</c> with the fake's markers, <c>/redirecting</c> with an island that redirects) and a static file.
/// </summary>
public sealed class TestApp : IAsyncDisposable
{
  public const string Island = "<mariner-island ssr name=\"cart\"></mariner-island>";

  /// <summary>An island the fake redirects to <c>/login?next=1</c></summary>
  public const string RedirectingIsland =
      "<mariner-island ssr name=\"redirect-login\" props=\"{&quot;to&quot;:&quot;/login?next=1&quot;}\"></mariner-island>";

  private readonly WebApplication _app;
  private readonly string _root;

  public HttpClient Http { get; }

  public Warnings Warnings { get; }

  private TestApp(WebApplication app, string root, Warnings warnings)
  {
    _app = app;
    _root = root;
    Warnings = warnings;
    Http = new HttpClient(new SocketsHttpHandler { UseCookies = false, AllowAutoRedirect = false })
    {
      BaseAddress = new Uri(app.Urls.First()),
    };
  }

  /// <summary>The Mariner warnings the app logged</summary>
  public IEnumerable<string> MarinerWarnings => Warnings.Lines.Where(line => line.StartsWith("Mariner:", StringComparison.Ordinal));

  public static async Task<TestApp> StartAsync(Action<MarinerOptions> configure)
  {
    var root = Directory.CreateTempSubdirectory("mariner-dotnet-").FullName;
    var page = $"<!doctype html><html><head></head><body>{Island}</body></html>";
    await File.WriteAllTextAsync(Path.Combine(root, "static-page.html"), page);
    var warnings = new Warnings();
    var builder = WebApplication.CreateBuilder(new WebApplicationOptions
    {
      ApplicationName = typeof(TestApp).Assembly.GetName().Name,
      ContentRootPath = AppContext.BaseDirectory,
      WebRootPath = root,
      EnvironmentName = "Testing",
    });
    builder.WebHost.UseUrls("http://127.0.0.1:0");
    builder.Logging.ClearProviders();
    builder.Logging.AddProvider(warnings);
    builder.Services.AddRazorPages();
    builder.Services.AddRazorComponents().AddInteractiveServerComponents();
    // The environment's socket is the integration test's (MARINER_RENDER_SOCKET with MARINER_RENDER_URL): the apps
    // call the fake their test names
    builder.Services.AddMariner(options =>
    {
      options.Socket = "";
      configure(options);
    });

    var app = builder.Build();
    app.UseMariner();
    app.UseStaticFiles();
    app.UseAntiforgery();
    app.MapRazorPages();
    app.MapRazorComponents<App>().AddInteractiveServerRenderMode();
    app.MapGet("/minimal", () => Results.Content(page, "text/html"));
    // The fake's answer in two parts 600 ms apart, or cut 200 ms after the first (Kestrel has sent it by then: an
    // abort drops what its output still holds)
    app.MapGet("/paused", () => Results.Content(page.Replace("<body>", "<body><!-- fixture:pause=600 -->"), "text/html"));
    app.MapGet("/cut", () => Results.Content(page.Replace("<body>", "<body><!-- fixture:pause=200 --><!-- fixture:cut -->"), "text/html"));
    app.MapGet("/redirecting", (HttpResponse response) =>
    {
      var html = page.Replace("<body>", "<body>" + RedirectingIsland);
      response.Headers.SetCookie = "theme=dark; Path=/";
      response.Headers["X-Own"] = "kept";
      response.Headers.ETag = "\"page\"";
      response.Headers.LastModified = "Sat, 12 Dec 2026 10:00:00 GMT";
      response.Headers.ContentDisposition = "inline";
      response.Headers.ContentLanguage = "hr";
      return Results.Content(html, "text/html");
    });
    app.MapGet("/streamed", async (HttpContext context) =>
    {
      context.Response.ContentType = "text/html; charset=utf-8";
      context.Features.GetRequiredFeature<IHttpResponseBodyFeature>().DisableBuffering();
      await context.Response.WriteAsync("<!doctype html><html><head></head><body>");
      await context.Response.Body.FlushAsync();
      await context.Response.WriteAsync(Island + "</body></html>");
    });
    app.MapGet("/data", () => Results.Json(new { html = Island }));
    app.MapGet("/missing", () => Results.Content(Island, "text/html", statusCode: 404));
    app.MapGet("/file", () => Results.File(Path.Combine(root, "static-page.html"), "text/html"));
    await app.StartAsync();
    return new TestApp(app, root, warnings);
  }

  public async ValueTask DisposeAsync()
  {
    Http.Dispose();
    await _app.StopAsync();
    await _app.DisposeAsync();
    Directory.Delete(_root, recursive: true);
  }
}

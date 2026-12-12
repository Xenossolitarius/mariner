using System.Diagnostics;
using System.Text;
using static Mariner.AspNetCore.Tests.PageEndpoint;

namespace Mariner.AspNetCore.Tests;

/// <summary>The app <see cref="MiddlewareTests"/> share: the fake's secret, the page base <c>/shop</c></summary>
public sealed class RenderingApp : IAsyncLifetime
{
  public TestApp App { get; private set; } = null!;

  public async Task InitializeAsync()
  {
    if (Node is null) return;
    App = await TestApp.StartAsync(options =>
    {
      options.Url = RenderUrl;
      options.Secret = Secret;
      options.Base = "/shop";
    });
  }

  public async Task DisposeAsync()
  {
    if (App is not null) await App.DisposeAsync();
  }
}

/// <summary>The middleware, the Tag Helpers and the Blazor components in an ASP.NET Core app, over HTTP</summary>
public class MiddlewareTests(RenderingApp rendering) : IClassFixture<RenderingApp>
{
  private TestApp App => rendering.App;

  private async Task<HttpResponseMessage> Send(string path, string method = "GET", params (string Name, string Value)[] headers)
  {
    var request = new HttpRequestMessage(new HttpMethod(method), path);
    foreach (var (name, value) in headers) request.Headers.TryAddWithoutValidation(name, value);
    return await App.Http.SendAsync(request);
  }

  private static string Header(HttpResponseMessage response, string name) =>
      response.Headers.TryGetValues(name, out var values) || response.Content.Headers.TryGetValues(name, out values)
          ? string.Join(", ", values)
          : "";

  [FixtureFact]
  public async Task ARazorPageIsRendered()
  {
    var response = await Send("/razor?x=1", headers: [("Cookie", "session=1"), ("Accept-Language", "hr")]);
    var html = await response.Content.ReadAsStringAsync();
    Assert.Equal(200, (int)response.StatusCode);
    Assert.Contains(
        "<mariner-island ssr name=\"cart\" props=\"{&quot;title&quot;:&quot;Fish &amp; &lt;Chips&gt; é&quot;}\" id=\"cart-1\" loading=\"visible\" class=\"wide x\" src=\"/fixture/cart/navigator.js\"><fixture-render app=\"cart\">{&quot;title&quot;:&quot;Fish &amp; &lt;Chips&gt; é&quot;}</fixture-render></mariner-island>",
        html);
    Assert.Contains("<mariner-island name=\"note\"><p>Note</p></mariner-island>", html);
    Assert.Contains("<fixture-render app=\"helper\">{&quot;n&quot;:1}</fixture-render>", html);
    var echo = EchoOf(html);
    var islands = echo.GetProperty("islands");
    Assert.Equal(2, islands.GetArrayLength());
    Assert.Equal("cart-1", islands[0].GetProperty("id").GetString());
    Assert.Equal("Fish & <Chips> é", islands[0].GetProperty("props").GetProperty("title").GetString());
    Assert.Equal("helper", islands[1].GetProperty("app").GetString());
    Assert.Equal("</script>", echo.GetProperty("cargo").GetProperty("cart").GetProperty("tip").GetString());
    Assert.Equal($"{App.Http.BaseAddress!.ToString().TrimEnd('/')}/razor?x=1", echo.GetProperty("request").GetProperty("url").GetString());
    // The visitor's headers exactly: no traceparent of the request's activity, no User-Agent of HttpClient's
    Assert.Equal(
        """{"cookie":"session=1","accept-language":"hr"}""",
        echo.GetProperty("request").GetProperty("headers").GetRawText());
    Assert.Equal("/shop", echo.GetProperty("base").GetString());
    Assert.Equal("no-store, private", Header(response, "Cache-Control"));
    Assert.Contains("Cookie", Header(response, "Vary"));
    Assert.Equal(["mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], response.Headers.GetValues("Set-Cookie"));
    Assert.Equal(Encoding.UTF8.GetByteCount(html), response.Content.Headers.ContentLength);
  }

  [FixtureFact]
  public async Task ABlazorPageIsRendered()
  {
    var response = await Send("/blazor");
    var html = await response.Content.ReadAsStringAsync();
    Assert.Contains(
        "<mariner-island ssr name=\"cart\" props=\"{&quot;title&quot;:&quot;Fish &amp; &lt;Chips&gt; ",
        html);
    Assert.Contains(
        "id=\"cart-1\" data-permanent=\"cart-1\" data-enhance-nav=\"false\" class=\"wide\" src=\"/fixture/cart/navigator.js\"><fixture-render app=\"cart\">",
        html);
    Assert.Contains("<mariner-island name=\"note\" data-permanent=\"note\" data-enhance-nav=\"false\">Note</mariner-island>", html);
    var echo = EchoOf(html);
    Assert.Equal("Fish & <Chips> é", echo.GetProperty("islands")[0].GetProperty("props").GetProperty("title").GetString());
    Assert.Equal("</script>", echo.GetProperty("cargo").GetProperty("cart").GetProperty("tip").GetString());
    Assert.Equal("no-store, private", Header(response, "Cache-Control"));
  }

  [FixtureFact]
  public async Task AStreamRenderingBlazorPageIsBuffered()
  {
    var html = await (await Send("/blazor/streamed")).Content.ReadAsStringAsync();
    // The first render and the update Blazor streams later, in one rendered page
    Assert.Contains("<p>Waiting</p>", html);
    Assert.Contains("<blazor-ssr>", html);
    Assert.Contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>", html);
    Assert.True(html.IndexOf("<blazor-ssr>", StringComparison.Ordinal) < html.IndexOf("<fixture-render", StringComparison.Ordinal));
  }

  [FixtureFact]
  public async Task AnIslandInAnInteractiveComponentIsClientOnly()
  {
    var html = await (await Send("/blazor/interactive")).Content.ReadAsStringAsync();
    Assert.Contains("<mariner-island name=\"cart\" props=\"{&quot;count&quot;:1}\">Loading</mariner-island>", html);
    Assert.DoesNotContain("fixture-echo", html);
  }

  [FixtureFact]
  public async Task AMinimalApiPageIsRendered()
  {
    var html = await (await Send("/minimal")).Content.ReadAsStringAsync();
    Assert.Contains("<fixture-render app=\"cart\">{}</fixture-render>", html);
  }

  [FixtureFact]
  public async Task WhatIsNotAPagePasses()
  {
    Assert.Contains(TestApp.Island, await (await Send("/streamed")).Content.ReadAsStringAsync());
    var missing = await Send("/missing");
    Assert.Equal(404, (int)missing.StatusCode);
    Assert.Equal(TestApp.Island, await missing.Content.ReadAsStringAsync());
    Assert.Contains("<mariner-island ssr name=", await (await Send("/data")).Content.ReadAsStringAsync());
    Assert.Contains(TestApp.Island, await (await Send("/static-page.html")).Content.ReadAsStringAsync());
    Assert.Contains(TestApp.Island, await (await Send("/file")).Content.ReadAsStringAsync());
    var head = await Send("/razor", "HEAD");
    Assert.False(head.Headers.Contains("Set-Cookie"));
    Assert.Empty(App.MarinerWarnings);
  }

  [FixtureFact]
  public async Task ProxyModeAddsTheBaseAndCallsNothing()
  {
    var response = await Send("/razor", headers: [("Mariner-Proxy", "1")]);
    var html = await response.Content.ReadAsStringAsync();
    Assert.Contains("<mariner-island ssr name=\"cart\"", html);
    Assert.DoesNotContain("fixture-echo", html);
    Assert.Equal("/shop", Header(response, "Mariner-Base"));
    Assert.Equal("", Header(await Send("/data", headers: [("Mariner-Proxy", "1")]), "Mariner-Base"));
  }
}

/// <summary>The middleware with an island that redirects while it renders, each on an app of its own</summary>
public class MiddlewareRedirectTests
{
  private static Task<TestApp> Start(string form, bool redirects, string stream = MarinerOptions.StreamBuffered) =>
      TestApp.StartAsync(options =>
      {
        options.Url = RenderUrl;
        options.Secret = Secret;
        options.Form = form;
        options.Stream = stream;
        options.IslandRedirects = redirects;
      });

  [FixtureTheory]
  [InlineData(MarinerOptions.FormPipe)]
  [InlineData(MarinerOptions.FormJson)]
  public async Task AnIslandsRedirectIsThePages(string form)
  {
    await using var app = await Start(form, redirects: true);
    using var response = await app.Http.GetAsync("/redirecting");
    Assert.Equal(302, (int)response.StatusCode);
    // As Mariner gave it, not made absolute
    Assert.Equal(["/login?next=1"], response.Headers.GetValues("Location"));
    Assert.Equal(["no-store"], response.Headers.GetValues("Cache-Control"));
    Assert.Equal(
        ["theme=dark; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"],
        response.Headers.GetValues("Set-Cookie"));
    Assert.Equal(["kept"], response.Headers.GetValues("X-Own"));
    Assert.False(response.Headers.Contains("ETag"));
    // No header of a body but its length
    var field = Assert.Single(response.Content.Headers.NonValidated);
    Assert.Equal(("Content-Length", "0"), (field.Key, field.Value.ToString()));
    Assert.Empty(await response.Content.ReadAsByteArrayAsync());
    // A page whose islands render is the page
    Assert.Contains("<fixture-render app=\"cart\">", await app.Http.GetStringAsync("/minimal"));
    // Mariner in front: told, on an HTML page
    using var proxied = await SendProxied(app, "/redirecting");
    Assert.Equal(200, (int)proxied.StatusCode);
    Assert.Equal(["1"], proxied.Headers.GetValues("Mariner-Island-Redirects"));
    Assert.Contains(TestApp.RedirectingIsland, await proxied.Content.ReadAsStringAsync());
    using var data = await SendProxied(app, "/data");
    Assert.False(data.Headers.Contains("Mariner-Island-Redirects"));
    Assert.Empty(app.MarinerWarnings);
  }

  /// <summary>Not asked for, or a streamed page (its status has left): the page, the island left to the browser</summary>
  [FixtureTheory]
  [InlineData(MarinerOptions.FormPipe, false, MarinerOptions.StreamBuffered)]
  [InlineData(MarinerOptions.FormJson, false, MarinerOptions.StreamBuffered)]
  [InlineData(MarinerOptions.FormPipe, true, MarinerOptions.StreamInOrder)]
  public async Task OrThePage(string form, bool redirects, string stream)
  {
    await using var app = await Start(form, redirects, stream);
    using var response = await app.Http.GetAsync("/redirecting");
    Assert.Equal(200, (int)response.StatusCode);
    Assert.False(response.Headers.Contains("Location"));
    Assert.Equal("text/html", response.Content.Headers.ContentType?.MediaType);
    var html = await response.Content.ReadAsStringAsync();
    Assert.Contains("<mariner-island name=\"redirect-login\"", html);
    Assert.Contains("<fixture-render app=\"cart\">", html);
    if (stream == MarinerOptions.StreamBuffered)
    {
      Assert.Equal(
          ["Mariner: islands left to the browser: redirect-login: fixture: redirect-login redirected to /login?next=1"],
          app.MarinerWarnings);
    }
    using var proxied = await SendProxied(app, "/redirecting");
    Assert.Equal(redirects, proxied.Headers.Contains("Mariner-Island-Redirects"));
  }

  private static Task<HttpResponseMessage> SendProxied(TestApp app, string path)
  {
    var request = new HttpRequestMessage(HttpMethod.Get, path);
    request.Headers.Add("Mariner-Proxy", "1");
    return app.Http.SendAsync(request);
  }
}

/// <summary>The middleware when the call fails: the page as it was, its islands client-only</summary>
public class MiddlewareFailureTests
{
  [FixtureFact]
  public async Task AWrongSecretLeavesTheIslandsToTheBrowser()
  {
    await using var app = await TestApp.StartAsync(options =>
    {
      options.Url = RenderUrl;
      options.Secret = "wrong";
    });
    var response = await app.Http.GetAsync("/blazor");
    var html = await response.Content.ReadAsStringAsync();
    Assert.Equal(200, (int)response.StatusCode);
    Assert.Contains("<mariner-island name=\"cart\" props=", html);
    Assert.DoesNotContain(" ssr", html);
    Assert.Contains("the page endpoint answered 401", Assert.Single(app.MarinerWarnings));
  }
}

/// <summary>The middleware with Mariner's answer streamed or broken off, on Kestrel</summary>
public class MiddlewareStreamTests
{
  private static Task<TestApp> Start(string mode) => TestApp.StartAsync(options =>
  {
    options.Url = RenderUrl;
    options.Secret = Secret;
    options.Stream = mode;
  });

  [FixtureFact]
  public async Task AStreamedAnswerGoesOutAsItArrives()
  {
    await using var app = await Start(MarinerOptions.StreamAnyOrder);
    // Warm: the first request's own work is not the answer's
    (await app.Http.GetAsync("/minimal")).EnsureSuccessStatusCode();
    var watch = Stopwatch.StartNew();
    using var response = await app.Http.GetAsync("/paused", HttpCompletionOption.ResponseHeadersRead);
    await using var body = await response.Content.ReadAsStreamAsync();
    var first = new byte[64];
    var read = await body.ReadAsync(first);
    // The page's first part before the fake's pause ended, the rest after it
    Assert.True(read > 0 && watch.Elapsed < TimeSpan.FromMilliseconds(450), $"the first part came after {watch.Elapsed}");
    var rest = await new StreamReader(body).ReadToEndAsync();
    Assert.True(watch.Elapsed >= TimeSpan.FromMilliseconds(590), $"the page ended after {watch.Elapsed}");
    Assert.Contains("<fixture-render app=\"cart\">{}</fixture-render>", Encoding.UTF8.GetString(first, 0, read) + rest);
    Assert.Null(response.Content.Headers.ContentLength);
    Assert.True(response.Headers.TransferEncodingChunked);
    Assert.Equal("no-store, private", response.Headers.CacheControl?.ToString());
    Assert.Equal(["no"], response.Headers.GetValues("X-Accel-Buffering"));
    Assert.Equal(["mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], response.Headers.GetValues("Set-Cookie"));
    Assert.Empty(app.MarinerWarnings);
  }

  [FixtureTheory]
  [InlineData(MarinerOptions.StreamBuffered)]
  [InlineData(MarinerOptions.StreamInOrder)]
  public async Task AnAnswerThatBreaksOffAbortsTheResponse(string mode)
  {
    await using var app = await Start(mode);
    using var response = await app.Http.GetAsync("/cut", HttpCompletionOption.ResponseHeadersRead);
    Assert.Equal(200, (int)response.StatusCode);
    await using var body = await response.Content.ReadAsStreamAsync();
    var page = new MemoryStream();
    var buffer = new byte[4096];
    Exception? error = null;
    try
    {
      int read;
      while ((read = await body.ReadAsync(buffer)) > 0) page.Write(buffer, 0, read);
    }
    catch (Exception thrown) when (thrown is IOException or HttpRequestException)
    {
      error = thrown;
    }
    // Cut short, and the client told so: the connection ends before the page does
    var html = Encoding.UTF8.GetString(page.ToArray());
    Assert.True(error is not null, $"the response ended as a whole page: {html}");
    Assert.StartsWith("<!doctype html>", html);
    Assert.DoesNotContain("<mariner-island", html);
    Assert.Contains("the page endpoint's answer broke off", Assert.Single(app.MarinerWarnings));
  }
}

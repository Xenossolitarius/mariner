using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using static Mariner.AspNetCore.Tests.PageEndpoint;

namespace Mariner.AspNetCore.Tests;

/// <summary>The core in the JSON form (<see cref="MarinerOptions.FormJson"/>), against the fake page endpoint</summary>
public class JsonFormPagesTests
{
  private const string Url = "https://shop.example/product/1?color=red";

  private static IHeaderDictionary Request() => new HeaderDictionary
  {
    ["Cookie"] = "session=abc; mariner_release=cart@v2; theme=dark",
    ["Accept-Language"] = "hr, en;q=0.8",
    ["User-Agent"] = "xunit",
    ["Mariner-Release"] = "cart@v2",
    ["X-Private"] = "not forwarded",
  };

  private static IHeaderDictionary Response(string page = Page) => new HeaderDictionary
  {
    ["Content-Type"] = "text/html; charset=utf-8",
    ["Content-Length"] = Encoding.UTF8.GetByteCount(page).ToString(),
    ["Cache-Control"] = "private, max-age=60",
    ["Vary"] = "Accept-Encoding",
    ["Set-Cookie"] = "session=abc; Path=/",
  };

  private readonly Warnings _warnings = new();

  private MarinerPages Pages(Action<MarinerOptions>? configure = null, string? url = null)
  {
    var options = new MarinerOptions { Url = url ?? RenderUrl, Secret = Secret, Form = MarinerOptions.FormJson };
    configure?.Invoke(options);
    return new MarinerPages(options, logger: _warnings);
  }

  private async Task<(string Html, IHeaderDictionary Headers)> Render(
      MarinerPages pages, string page = Page, IHeaderDictionary? response = null, IHeaderDictionary? request = null)
  {
    var headers = response ?? Response(page);
    var body = await pages.RenderAsync(Encoding.UTF8.GetBytes(page), headers, Url, request ?? Request());
    return (Encoding.UTF8.GetString(body), headers);
  }

  [FixtureFact]
  public async Task TheAnswerIsApplied()
  {
    var (html, headers) = await Render(Pages());
    Assert.Contains("<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\" src=\"/fixture/cart/navigator.js\">", html);
    Assert.Contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>", html);
    Assert.True(html.IndexOf("data-mariner-css=\"cart\"", StringComparison.Ordinal) < html.IndexOf("</head>", StringComparison.Ordinal));
    // The request had no seed: the fake drew one
    Assert.Equal("no-store, private", headers.CacheControl);
    Assert.Equal("Accept-Encoding, Cookie", headers.Vary);
    Assert.Equal(["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"], Cookies(headers));
    Assert.Equal(Encoding.UTF8.GetByteCount(html), headers.ContentLength);
    Assert.Equal("text/html; charset=utf-8", headers.ContentType);
    Assert.Empty(_warnings.Lines);
  }

  [FixtureFact]
  public async Task WhatTheCallSends()
  {
    var response = Response();
    response.ContentSecurityPolicy = "script-src 'nonce-r4nd0m' 'strict-dynamic'";
    var request = Request();
    request.Cookie = request.Cookie + "; mariner_seed=s1";
    var (html, headers) = await Render(Pages(options => options.Base = "/shop"), response: response, request: request);
    var echo = EchoOf(html);
    Assert.Equal(Url, echo.GetProperty("request").GetProperty("url").GetString());
    Assert.Equal(
        """{"cookie":"session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1","mariner-release":"cart@v2","accept-language":"hr, en;q=0.8","user-agent":"xunit"}""",
        echo.GetProperty("request").GetProperty("headers").GetRawText());
    Assert.Equal(
        """{"cache-control":"private, max-age=60","content-security-policy":"script-src 'nonce-r4nd0m' 'strict-dynamic'","vary":"Accept-Encoding"}""",
        echo.GetProperty("headers").GetRawText());
    Assert.Equal("/shop", echo.GetProperty("base").GetString());
    Assert.Equal($"Bearer {Secret}", echo.GetProperty("authorization").GetString());
    Assert.Contains("id=\"fixture-echo\" nonce=\"r4nd0m\"", html);
    // A returning visitor: no cookie drawn, the page's private kept
    Assert.Equal("no-cache, private", headers.CacheControl);
    Assert.Equal(["session=abc; Path=/"], Cookies(headers));
  }

  [FixtureFact]
  public async Task ForwardedHeadersAndCookiesAreConfigurable()
  {
    var (html, _) = await Render(Pages(options =>
    {
      options.ForwardHeaders = ["Cookie", "X-Private"];
      options.ForwardCookies = ["mariner_release", "mariner_seed"];
    }));
    Assert.Equal(
        """{"cookie":"mariner_release=cart@v2","x-private":"not forwarded"}""",
        EchoOf(html).GetProperty("request").GetProperty("headers").GetRawText());
  }

  [FixtureFact]
  public async Task PropsAndCargoAreReadBackByTheEndpoint()
  {
    var title = "Fish & \"Chips\" <b> </script> \u2028 é 漢字";
    var page = "<!doctype html><html><head>" + MarinerHtml.Cargo("cart", new { tip = title })
        + "</head><body>" + MarinerHtml.Island("cart", new { title }, "Loading", id: "cart-1") + "</body></html>";
    var (html, _) = await Render(Pages(), page);
    var echo = EchoOf(html);
    Assert.Equal(title, echo.GetProperty("islands")[0].GetProperty("props").GetProperty("title").GetString());
    Assert.Equal("cart-1", echo.GetProperty("islands")[0].GetProperty("id").GetString());
    Assert.Equal(title, echo.GetProperty("cargo").GetProperty("cart").GetProperty("tip").GetString());
  }

  [FixtureFact]
  public async Task TheIslandsLeftToTheBrowserAreLogged()
  {
    var page = "<html><head></head><body>" + MarinerHtml.Island("broken-cart", new { }, "fallback", id: "b-1")
        + MarinerHtml.Island("cart", new { }) + "</body></html>";
    var (html, _) = await Render(Pages(), page);
    Assert.Contains("<mariner-island name=\"broken-cart\"", html);
    Assert.Contains("<fixture-render app=\"cart\">", html);
    Assert.Equal(["Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed"], _warnings.Lines);
  }

  [Fact]
  public async Task NoCallWithoutAnIsland()
  {
    // The URL would fail: no call is made
    var pages = Pages(url: "http://127.0.0.1:1/_mariner/render");
    var page = "<html><body><p>No islands</p></body></html>";
    var headers = Response(page);
    var body = Encoding.UTF8.GetBytes(page);
    Assert.Same(body, await pages.RenderAsync(body, headers, Url, Request()));
    Assert.Equal("private, max-age=60", headers.CacheControl);
    Assert.Empty(_warnings.Lines);
    // In any case
    var upper = "<html><body><MARINER-ISLAND ssr name=\"cart\"></MARINER-ISLAND></body></html>";
    await pages.RenderAsync(Encoding.UTF8.GetBytes(upper), Response(upper), Url, Request());
    Assert.Single(_warnings.Lines);
  }

  public static TheoryData<string, string, string> Failures => new()
    {
        { "no URL", "", "MARINER_RENDER_URL is not set" },
        { "not /render", "http://127.0.0.1:1/_mariner/other", "MARINER_RENDER_URL does not end with /render" },
        { "a closed port", "closed", "the page endpoint did not answer (" },
        { "a 500", "<!-- fixture:status=500 -->", "the page endpoint answered 500: fixture: status 500" },
        { "bad JSON", "<!-- fixture:bad-json -->", "the answer is not JSON" },
        { "no html", "<!-- fixture:bad-answer -->", "the answer has no html" },
    };

  [FixtureTheory]
  [MemberData(nameof(Failures))]
  public async Task AFailureLeavesTheIslandsToTheBrowser(string failure, string given, string reason)
  {
    var url = given switch
    {
      "" => "",
      "closed" => $"http://127.0.0.1:{ClosedPort()}/_mariner/render",
      _ when given.StartsWith("http", StringComparison.Ordinal) => given,
      _ => RenderUrl,
    };
    var page = Page.Replace("</body>", (given.StartsWith("<!--", StringComparison.Ordinal) ? given : "") + "</body>", StringComparison.Ordinal);
    var headers = Response(page);
    var body = await Pages(url: url).RenderAsync(Encoding.UTF8.GetBytes(page), headers, Url, Request());
    var html = Encoding.UTF8.GetString(body);
    Assert.Contains("<mariner-island name=\"cart\" props=", html);
    Assert.DoesNotContain("ssr", html);
    Assert.Equal(body.Length, headers.ContentLength);
    Assert.Equal("private, max-age=60", headers.CacheControl);
    Assert.Equal(["session=abc; Path=/"], Cookies(headers));
    var warning = Assert.Single(_warnings.Lines);
    Assert.StartsWith("Mariner: the page endpoint failed, the page's islands render in the browser: ", warning);
    Assert.Contains(reason, warning);
    Assert.NotEqual("", failure);
  }

  [FixtureFact]
  public async Task AWrongSecret()
  {
    var pages = new MarinerPages(
        new MarinerOptions { Url = RenderUrl, Secret = "wrong", Form = MarinerOptions.FormJson }, logger: _warnings);
    var (html, _) = await Render(pages);
    Assert.Contains("<mariner-island name=\"cart\"", html);
    Assert.Contains("the page endpoint answered 401", Assert.Single(_warnings.Lines));
  }

  [FixtureFact]
  public async Task TheTimeout()
  {
    var page = Page.Replace("</body>", "<!-- fixture:delay=1500 --></body>", StringComparison.Ordinal);
    var watch = Stopwatch.StartNew();
    var (html, _) = await Render(Pages(options => options.Timeout = TimeSpan.FromSeconds(0.3)), page);
    Assert.True(watch.Elapsed < TimeSpan.FromSeconds(1.2), $"took {watch.Elapsed}");
    Assert.Contains("<mariner-island name=\"cart\"", html);
    Assert.Contains("the page endpoint did not answer within 0.3 s", Assert.Single(_warnings.Lines));
  }

  [FixtureFact]
  public async Task ABadBase()
  {
    var (html, _) = await Render(Pages(options => options.Base = "//elsewhere"));
    Assert.Contains("<mariner-island name=\"cart\"", html);
    Assert.Contains("MARINER_BASE is not a path starting with /: //elsewhere", Assert.Single(_warnings.Lines));
  }

  [FixtureFact]
  public async Task APageInAnotherCharset()
  {
    var page = "<html><head></head><body><p>Café</p>" + MarinerHtml.Island("cart", new { }) + "</body></html>";
    IHeaderDictionary headers = new HeaderDictionary { ["Content-Type"] = "text/html; charset=iso-8859-1" };
    var body = await Pages().RenderAsync(Encoding.Latin1.GetBytes(page), headers, Url, Request());
    var html = Encoding.Latin1.GetString(body);
    Assert.Contains("<p>Café</p>", html);
    Assert.Contains("<fixture-render app=\"cart\">", html);
  }

  [FixtureTheory]
  [InlineData(null, MarinerOptions.FormPipe, null)]
  [InlineData("", MarinerOptions.FormPipe, null)]
  [InlineData("pipe", MarinerOptions.FormPipe, null)]
  [InlineData("json", MarinerOptions.FormJson, null)]
  [InlineData(" JSON ", MarinerOptions.FormJson, null)]
  [InlineData("xml", MarinerOptions.FormPipe, "Mariner: MARINER_PAGE_FORM=xml is not pipe or json, the page is piped")]
  public async Task TheFormOption(string? value, string form, string? warning)
  {
    var settings = new Dictionary<string, string?> { ["MARINER_RENDER_URL"] = RenderUrl, ["MARINER_RENDER_SECRET"] = Secret };
    if (value is not null) settings["MARINER_PAGE_FORM"] = value;
    var options = new MarinerOptions().ReadFrom(new ConfigurationBuilder().AddInMemoryCollection(settings).Build());
    string[] warned = warning is null ? [] : [warning];
    // Said once, when the pages are made
    var pages = new MarinerPages(options, logger: _warnings);
    Assert.Equal(form, pages.Form);
    Assert.Equal(form, MarinerOptions.PageForm(value));
    Assert.Equal(warned, _warnings.Lines);
    // The call it takes: the pipe's echo has the stream mode, the JSON form's none
    var (html, _) = await Render(pages);
    Assert.Contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>", html);
    Assert.Equal(form == MarinerOptions.FormPipe, EchoOf(html).TryGetProperty("stream", out _));
    Assert.Equal(warned, _warnings.Lines);
  }

  [FixtureTheory]
  [InlineData("in-order", MarinerOptions.StreamInOrder)]
  [InlineData("true", MarinerOptions.StreamAnyOrder)]
  public async Task AStreamedModeIsWarnedOnceAndBuffered(string value, string mode)
  {
    var options = new MarinerOptions().ReadFrom(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    {
      ["MARINER_RENDER_URL"] = RenderUrl,
      ["MARINER_RENDER_SECRET"] = Secret,
      ["MARINER_PAGE_FORM"] = "json",
      ["MARINER_STREAM"] = value,
    }).Build());
    var pages = new MarinerPages(options, logger: _warnings);
    string[] warned = [$"Mariner: the JSON form is buffered only; MARINER_STREAM={mode} is ignored"];
    Assert.Equal(warned, _warnings.Lines);
    var (html, headers) = await Render(pages);
    Assert.Contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>", html);
    Assert.False(EchoOf(html).TryGetProperty("stream", out _));
    Assert.Equal(Encoding.UTF8.GetByteCount(html), headers.ContentLength);
    Assert.False(headers.ContainsKey("X-Accel-Buffering"));
    // Written out: the same page, whole, with its length
    var written = Response();
    var output = new MemoryStream();
    await pages.WriteAsync(Encoding.UTF8.GetBytes(Page), written, Url, Request(), output);
    Assert.Equal(html, Encoding.UTF8.GetString(output.ToArray()));
    Assert.Equal(output.Length, written.ContentLength);
    Assert.Equal(warned, _warnings.Lines);
  }

  private static string[] Cookies(IHeaderDictionary headers) => [.. headers.SetCookie.Select(cookie => cookie ?? "")];

  private static int ClosedPort()
  {
    var listener = new TcpListener(IPAddress.Loopback, 0);
    listener.Start();
    var port = ((IPEndPoint)listener.LocalEndpoint).Port;
    listener.Stop();
    return port;
  }
}

/// <summary>The app <see cref="JsonFormMiddlewareTests"/> share: the JSON form, the fake's secret, the page base <c>/shop</c></summary>
public sealed class JsonRenderingApp : IAsyncLifetime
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
      options.Form = MarinerOptions.FormJson;
    });
  }

  public async Task DisposeAsync()
  {
    if (App is not null) await App.DisposeAsync();
  }
}

/// <summary>The middleware in the JSON form, with the Tag Helpers and the Blazor components, over HTTP</summary>
public class JsonFormMiddlewareTests(JsonRenderingApp rendering) : IClassFixture<JsonRenderingApp>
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
    Assert.Equal("session=1", echo.GetProperty("request").GetProperty("headers").GetProperty("cookie").GetString());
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

/// <summary>The middleware in the JSON form when the call fails, and with a streamed mode, each on an app of its own</summary>
public class JsonFormMiddlewareAppTests
{
  [FixtureFact]
  public async Task AWrongSecretLeavesTheIslandsToTheBrowser()
  {
    await using var app = await TestApp.StartAsync(options =>
    {
      options.Url = RenderUrl;
      options.Secret = "wrong";
      options.Form = MarinerOptions.FormJson;
    });
    var response = await app.Http.GetAsync("/blazor");
    var html = await response.Content.ReadAsStringAsync();
    Assert.Equal(200, (int)response.StatusCode);
    Assert.Contains("<mariner-island name=\"cart\" props=", html);
    Assert.DoesNotContain(" ssr", html);
    Assert.Contains("the page endpoint answered 401", Assert.Single(app.MarinerWarnings));
  }

  [FixtureFact]
  public async Task AStreamedModeIsWarnedAtStartAndBuffered()
  {
    await using var app = await TestApp.StartAsync(options =>
    {
      options.Url = RenderUrl;
      options.Secret = Secret;
      options.Form = MarinerOptions.FormJson;
      options.Stream = MarinerOptions.StreamAnyOrder;
    });
    string[] warned = ["Mariner: the JSON form is buffered only; MARINER_STREAM=any-order is ignored"];
    Assert.Equal(warned, app.MarinerWarnings);
    foreach (var _ in new[] { 1, 2 })
    {
      using var response = await app.Http.GetAsync("/paused");
      var html = await response.Content.ReadAsStringAsync();
      Assert.Contains("<fixture-render app=\"cart\">{}</fixture-render>", html);
      Assert.EndsWith("</body></html>", html);
      // Whole, with its length: not chunked, not streamed
      Assert.Equal(Encoding.UTF8.GetByteCount(html), response.Content.Headers.ContentLength);
      Assert.NotEqual(true, response.Headers.TransferEncodingChunked);
      Assert.False(response.Headers.Contains("X-Accel-Buffering"));
    }
    Assert.Equal(warned, app.MarinerWarnings);
  }
}

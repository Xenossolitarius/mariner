using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using static Mariner.AspNetCore.Tests.PageEndpoint;

namespace Mariner.AspNetCore.Tests;

/// <summary>The core the middleware uses, against the fake page endpoint</summary>
public class PagesTests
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
    var options = new MarinerOptions { Url = url ?? RenderUrl, Secret = Secret };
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

  [Fact]
  public void ProxyMode()
  {
    var pages = Pages(options => options.Base = "/shop");
    Assert.False(pages.Proxied(Request()));
    Assert.True(pages.Proxied(new HeaderDictionary { ["Mariner-Proxy"] = "1" }));
    Assert.True(Pages(options => options.Proxy = true).Proxied(Request()));
    var headers = Response();
    pages.ForProxy(headers);
    Assert.Equal("/shop", headers["Mariner-Base"]);
    var own = new HeaderDictionary { ["Content-Type"] = "text/html", ["Mariner-Base"] = "/own" };
    pages.ForProxy(own);
    Assert.Equal("/own", own["Mariner-Base"]);
    var json = new HeaderDictionary { ["Content-Type"] = "application/json" };
    pages.ForProxy(json);
    Assert.False(json.ContainsKey("Mariner-Base"));
    var none = new HeaderDictionary { ["Content-Type"] = "text/html" };
    Pages().ForProxy(none);
    Assert.False(none.ContainsKey("Mariner-Base"));
  }

  [Fact]
  public void WhichResponsesArePages()
  {
    static HeaderDictionary With(params (string Name, string Value)[] headers)
    {
      var dictionary = new HeaderDictionary();
      foreach (var (name, value) in headers) dictionary[name] = value;
      return dictionary;
    }
    Assert.True(MarinerPages.IsPage("GET", 200, With(("Content-Type", "text/html; charset=utf-8"))));
    Assert.True(MarinerPages.IsPage("POST", 200, With()));
    Assert.True(MarinerPages.IsPage("GET", 200, With(("Content-Type", "TEXT/HTML"), ("Content-Encoding", "identity"), ("Accept-Ranges", "none"))));
    Assert.False(MarinerPages.IsPage("HEAD", 200, With(("Content-Type", "text/html"))));
    Assert.False(MarinerPages.IsPage("GET", 404, With(("Content-Type", "text/html"))));
    Assert.False(MarinerPages.IsPage("GET", 200, With(("Content-Type", "application/json"))));
    Assert.False(MarinerPages.IsPage("GET", 200, With(("Content-Type", "text/html"), ("Content-Disposition", "attachment; filename=a.html"))));
    Assert.False(MarinerPages.IsPage("GET", 200, With(("Content-Type", "text/html"), ("Content-Encoding", "gzip"))));
    Assert.False(MarinerPages.IsPage("GET", 200, With(("Content-Type", "text/html"), ("Accept-Ranges", "bytes"))));
  }

  [Fact]
  public void VaryIsMerged()
  {
    Assert.Equal("Cookie", MarinerPages.MergedVary(null, "Cookie"));
    Assert.Equal("Accept-Encoding, Cookie", MarinerPages.MergedVary("Accept-Encoding", "Cookie"));
    Assert.Equal("cookie, Accept", MarinerPages.MergedVary("cookie", "Cookie, Accept"));
    Assert.Equal("*", MarinerPages.MergedVary("*", "Cookie"));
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
    var pages = new MarinerPages(new MarinerOptions { Url = RenderUrl, Secret = "wrong" }, logger: _warnings);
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

  [Fact]
  public void ThePageUrlAndTheEnvironment()
  {
    Assert.Equal("http://localhost:4951/_mariner/page", new MarinerOptions { Url = "http://localhost:4951/_mariner/render/" }.PageUrl);
    Assert.Null(new MarinerOptions { Url = "http://localhost:4951/_mariner/renderer" }.PageUrl);
    Assert.Null(new MarinerOptions().PageUrl);
    var options = new MarinerOptions().ReadFrom(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    {
      ["MARINER_RENDER_URL"] = " http://mariner/_mariner/render ",
      ["MARINER_RENDER_SECRET"] = "s",
      ["MARINER_RENDER_TIMEOUT"] = "2.5",
      ["MARINER_BASE"] = "/shop",
      ["MARINER_PROXY"] = "Yes",
    }).Build());
    Assert.Equal("http://mariner/_mariner/render", options.Url);
    Assert.Equal("s", options.Secret);
    Assert.Equal(TimeSpan.FromSeconds(2.5), options.Timeout);
    Assert.Equal("/shop", options.Base);
    Assert.True(options.Proxy);
    Assert.Equal(MarinerOptions.DefaultTimeout, MarinerOptions.Seconds("soon"));
    Assert.Equal(MarinerOptions.DefaultTimeout, MarinerOptions.Seconds("-1"));
    Assert.Equal(["cookie", "mariner-release", "accept-language", "user-agent"], options.ForwardHeaders);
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

/// <summary>A theory against the fake page endpoint: skipped without Node</summary>
public sealed class FixtureTheoryAttribute : TheoryAttribute
{
  public FixtureTheoryAttribute()
  {
    if (PageEndpoint.Node is null) Skip = "node is not installed: the fake page endpoint needs it";
  }
}

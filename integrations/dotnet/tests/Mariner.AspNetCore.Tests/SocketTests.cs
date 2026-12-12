using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using static Mariner.AspNetCore.Tests.PageEndpoint;

namespace Mariner.AspNetCore.Tests;

/// <summary>
/// The calls over a Unix domain socket (<see cref="MarinerOptions.Socket"/>), against the fake listening on one
/// (<see cref="PageEndpoint.SocketPath"/>): its echo's <c>socket</c> has the call's Host header and the number of the
/// connection it came on
/// </summary>
public class SocketTests
{
  private const string Url = "https://shop.example/product/1";

  private readonly Warnings _warnings = new();

  private MarinerPages Pages(Action<MarinerOptions>? configure = null)
  {
    var options = new MarinerOptions { Url = SocketRenderUrl, Socket = SocketPath, Secret = Secret };
    configure?.Invoke(options);
    return new MarinerPages(options, logger: _warnings);
  }

  private static IHeaderDictionary Response() => new HeaderDictionary
  {
    ["Content-Type"] = "text/html; charset=utf-8",
    ["Cache-Control"] = "private, max-age=60",
  };

  private static async Task<(string Html, IHeaderDictionary Headers)> Render(MarinerPages pages, string page = Page)
  {
    var headers = Response();
    var body = await pages.RenderAsync(Encoding.UTF8.GetBytes(page), headers, Url, new HeaderDictionary { ["Cookie"] = "mariner_seed=s1" });
    return (Encoding.UTF8.GetString(body), headers);
  }

  [FixtureTheory]
  [InlineData(MarinerOptions.FormPipe)]
  [InlineData(MarinerOptions.FormJson)]
  public async Task ACallOverTheSocket(string form)
  {
    var (html, headers) = await Render(Pages(options => options.Form = form));
    Assert.Contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>", html);
    var echo = EchoOf(html);
    Assert.Equal("localhost", echo.GetProperty("socket").GetProperty("host").GetString());
    Assert.Equal($"Bearer {Secret}", echo.GetProperty("authorization").GetString());
    Assert.Equal(Url, echo.GetProperty("request").GetProperty("url").GetString());
    Assert.Equal("no-cache, private", headers.CacheControl);
    Assert.Equal(Encoding.UTF8.GetByteCount(html), headers.ContentLength);
    Assert.Empty(_warnings.Lines);
  }

  [FixtureTheory]
  [InlineData(MarinerOptions.StreamInOrder)]
  [InlineData(MarinerOptions.StreamAnyOrder)]
  public async Task AStreamedPageOverTheSocket(string mode)
  {
    var headers = Response();
    var output = new MemoryStream();
    // A first part at once, the rest 300 ms later
    var page = Page.Replace("</body>", "<!-- fixture:pause=300 --></body>", StringComparison.Ordinal);
    await Pages(options => options.Stream = mode).WriteAsync(Encoding.UTF8.GetBytes(page), headers, Url, new HeaderDictionary(), output);
    var html = Encoding.UTF8.GetString(output.ToArray());
    Assert.Contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>", html);
    Assert.EndsWith("</body></html>", html);
    var echo = EchoOf(html);
    Assert.Equal(mode, echo.GetProperty("stream").GetString());
    Assert.Equal("localhost", echo.GetProperty("socket").GetProperty("host").GetString());
    Assert.Equal("no-store, private", headers.CacheControl);
    Assert.Null(headers.ContentLength);
    Assert.Empty(_warnings.Lines);
  }

  /// <summary>The Host header is the URL's host and port; an https URL is plain HTTP over the socket</summary>
  [FixtureTheory]
  [InlineData("http://localhost/mariner/_mariner/render", "localhost")]
  [InlineData("http://mariner.internal:8080/mariner/_mariner/render", "mariner.internal:8080")]
  [InlineData("https://mariner.internal/mariner/_mariner/render", "mariner.internal")]
  [InlineData("https://mariner.internal:8443/mariner/_mariner/render", "mariner.internal:8443")]
  public async Task TheHostHeaderIsTheUrls(string url, string host)
  {
    _ = SocketRenderUrl;
    var (html, _) = await Render(Pages(options => options.Url = url));
    Assert.Equal(host, EchoOf(html).GetProperty("socket").GetProperty("host").GetString());
    Assert.Empty(_warnings.Lines);
  }

  [FixtureFact]
  public async Task KeptConnectionsAreTheSocketsOwn()
  {
    var pages = Pages();
    var options = pages.Options;
    var first = Connection((await Render(pages)).Html);
    // The calls in a row on the kept connection: the pipe buffered and streamed, the JSON form
    Assert.Equal(first, Connection((await Render(pages)).Html));
    options.Stream = MarinerOptions.StreamInOrder;
    Assert.Equal(first, Connection((await Render(pages)).Html));
    options.Stream = MarinerOptions.StreamBuffered;
    options.Form = MarinerOptions.FormJson;
    Assert.Equal(first, Connection((await Render(pages)).Html));
    // An island's redirect in place of the page: its answer read to its end, so the connection serves the next call
    var redirecting = Encoding.UTF8.GetBytes(Page.Replace("<body>", "<body>" + TestApp.RedirectingIsland, StringComparison.Ordinal));
    Assert.True(await pages.PipeAsync(redirecting, Response(), Url, new HeaderDictionary(), Stream.Null, redirects: true, default));
    Assert.Equal(first, Connection((await Render(pages)).Html));
    // The same client over TCP reaches the TCP fake (no socket in its echo), then the socket's kept connection again
    options.Form = MarinerOptions.FormPipe;
    options.Url = RenderUrl;
    options.Socket = "";
    Assert.False(EchoOf((await Render(pages)).Html).TryGetProperty("socket", out _));
    options.Url = SocketRenderUrl;
    options.Socket = SocketPath;
    Assert.Equal(first, Connection((await Render(pages)).Html));
    // Another client: its own pool, a new connection
    Assert.NotEqual(first, Connection((await Render(Pages())).Html));
    Assert.Empty(_warnings.Lines);
  }

  public static TheoryData<string, string> Failures => new()
    {
        { "a missing socket", MarinerOptions.FormPipe },
        { "a missing socket", MarinerOptions.FormJson },
        { "a refusing socket", MarinerOptions.FormPipe },
        { "a refusing socket", MarinerOptions.FormJson },
    };

  [Theory]
  [MemberData(nameof(Failures))]
  public async Task AFailedConnectionLeavesTheIslandsToTheBrowser(string failure, string form)
  {
    var path = Path.Combine(SocketDir, $"{(failure == "a missing socket" ? "missing" : "refusing")}-{form}.sock");
    // A socket file bound, not listening: connecting is refused
    using var refusing = failure == "a refusing socket" ? new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified) : null;
    refusing?.Bind(new UnixDomainSocketEndPoint(path));
    try
    {
      var (html, headers) = await Render(Pages(options =>
      {
        options.Url = "http://localhost/mariner/_mariner/render";
        options.Socket = path;
        options.Form = form;
      }));
      Assert.Equal(Page.Replace("<mariner-island ssr ", "<mariner-island ", StringComparison.Ordinal), html);
      Assert.Equal("private, max-age=60", headers.CacheControl);
      var warning = Assert.Single(_warnings.Lines);
      Assert.StartsWith($"Mariner: the page endpoint failed, the page's islands render in the browser: the page endpoint did not answer on {path} (", warning);
      if (failure == "a refusing socket") Assert.Contains("Connection refused", warning);
    }
    finally
    {
      refusing?.Dispose();
      File.Delete(path);
    }
  }

  [FixtureTheory]
  [InlineData(MarinerOptions.FormPipe)]
  [InlineData(MarinerOptions.FormJson)]
  public async Task TheTimeoutOverTheSocket(string form)
  {
    var page = Page.Replace("</body>", "<!-- fixture:delay=1500 --></body>", StringComparison.Ordinal);
    _ = SocketRenderUrl;
    var watch = Stopwatch.StartNew();
    var (html, _) = await Render(Pages(options =>
    {
      options.Form = form;
      options.Timeout = TimeSpan.FromSeconds(0.3);
    }), page);
    Assert.True(watch.Elapsed < TimeSpan.FromSeconds(1.2), $"took {watch.Elapsed}");
    Assert.Contains("<mariner-island name=\"cart\"", html);
    Assert.Contains("the page endpoint did not answer within 0.3 s", Assert.Single(_warnings.Lines));
  }

  [FixtureFact]
  public async Task TheMiddlewareOverTheSocket()
  {
    _ = SocketRenderUrl;
    await using var app = await TestApp.StartAsync(options =>
    {
      options.Url = SocketRenderUrl;
      options.Socket = SocketPath;
      options.Secret = Secret;
    });
    var html = await app.Http.GetStringAsync("/minimal");
    Assert.Contains("<fixture-render app=\"cart\">", html);
    Assert.Equal("localhost", EchoOf(html).GetProperty("socket").GetProperty("host").GetString());
    Assert.Empty(app.MarinerWarnings);
  }

  [Fact]
  public void TheSettingFromTheConfiguration()
  {
    Assert.Equal("", new MarinerOptions().Socket);
    var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    {
      ["MARINER_RENDER_URL"] = "http://localhost/mfe/_mariner/render",
      ["MARINER_RENDER_SOCKET"] = " /run/mariner/m.sock ",
    }).Build();
    Assert.Equal("/run/mariner/m.sock", new MarinerOptions().ReadFrom(configuration).Socket);
    var services = new ServiceCollection().AddSingleton<IConfiguration>(configuration).AddMariner();
    using var provider = services.BuildServiceProvider();
    var options = provider.GetRequiredService<IOptions<MarinerOptions>>().Value;
    Assert.Equal("/run/mariner/m.sock", options.Socket);
    Assert.Equal("http://localhost/mfe/_mariner/page", options.PageUrl);
    // Empty: off
    Assert.Equal("", new MarinerOptions().ReadFrom(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    {
      ["MARINER_RENDER_SOCKET"] = "",
    }).Build()).Socket);
  }

  [Theory]
  [InlineData(null, MarinerOptions.DefaultSocketBuffer)]
  [InlineData("", MarinerOptions.DefaultSocketBuffer)]
  [InlineData("  ", MarinerOptions.DefaultSocketBuffer)]
  [InlineData("0", 0)]
  [InlineData("off", 0)]
  [InlineData(" OFF ", 0)]
  [InlineData("None", 0)]
  [InlineData("false", 0)]
  [InlineData("no", 0)]
  [InlineData("1024", 1024)]
  [InlineData("131072", 131072)]
  [InlineData("1k", 1024)]
  [InlineData("128k", 131072)]
  [InlineData("128K", 131072)]
  [InlineData("128kb", 131072)]
  [InlineData("128KiB", 131072)]
  [InlineData(" 256k ", 262144)]
  [InlineData("1m", 1048576)]
  [InlineData("2MB", 2097152)]
  [InlineData("4mib", 4194304)]
  [InlineData("2047m", 2047 * 1048576)]
  public void TheSocketBufferSizes(string? value, int size)
  {
    Assert.Equal(size, MarinerOptions.SocketBufferSize(value));
    Assert.True(MarinerOptions.KnownSocketBuffer(value));
  }

  /// <summary>Not a size or off: the default</summary>
  [Theory]
  [InlineData("lots")]
  [InlineData("1023")]
  [InlineData("0k")]
  [InlineData("00")]
  [InlineData("1.5m")]
  [InlineData("-1")]
  [InlineData("+1024")]
  [InlineData("128 k")]
  [InlineData("128g")]
  [InlineData("k")]
  [InlineData("on")]
  [InlineData("2048m")]
  [InlineData("99999999999999999999")]
  public void NotASocketBufferSize(string value)
  {
    Assert.Equal(MarinerOptions.DefaultSocketBuffer, MarinerOptions.SocketBufferSize(value));
    Assert.False(MarinerOptions.KnownSocketBuffer(value));
  }

  [Fact]
  public void ASocketBufferThatIsNotASizeIsWarnedAboutOnce()
  {
    using (new PageClient(new MarinerOptions { SocketBuffer = " lots " }, logger: _warnings))
    {
      Assert.Equal(
          "Mariner: MARINER_RENDER_SOCKET_BUFFER=lots is not a size or off, the default (131072 bytes) is used",
          Assert.Single(_warnings.Lines));
    }
    // The pages' own client: one warning, the client's
    var warnings = new Warnings();
    _ = new MarinerPages(new MarinerOptions { SocketBuffer = "1.5m" }, logger: warnings);
    Assert.Contains("MARINER_RENDER_SOCKET_BUFFER=1.5m", Assert.Single(warnings.Lines));
    // AddMariner's client, through the app's logging
    var services = new ServiceCollection()
        .AddSingleton<IConfiguration>(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
          ["MARINER_RENDER_SOCKET_BUFFER"] = "huge",
        }).Build())
        .AddLogging(logging => logging.AddProvider(warnings))
        .AddMariner();
    using (var provider = services.BuildServiceProvider()) provider.GetRequiredService<MarinerPages>();
    Assert.Contains("MARINER_RENDER_SOCKET_BUFFER=huge", warnings.Lines[^1]);
    Assert.Equal(2, warnings.Lines.Count);
    // A size, off, nothing: no warning; nor with a handler of the app's (the socket not used)
    var quiet = new Warnings();
    foreach (var value in new[] { "", "off", "0", "256k", "65536" })
    {
      using var client = new PageClient(new MarinerOptions { SocketBuffer = value }, logger: quiet);
    }
    using (new PageClient(new MarinerOptions { SocketBuffer = "lots" }, new HttpClientHandler(), quiet)) { }
    Assert.Empty(quiet.Lines);
  }

  [Fact]
  public void TheSocketBufferFromTheConfiguration()
  {
    Assert.Equal("", new MarinerOptions().SocketBuffer);
    Assert.Equal("", new MarinerOptions().ReadFrom(new ConfigurationBuilder().Build()).SocketBuffer);
    var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    {
      ["MARINER_RENDER_SOCKET_BUFFER"] = " 256K ",
    }).Build();
    Assert.Equal("256K", new MarinerOptions().ReadFrom(configuration).SocketBuffer);
    using (var provider = new ServiceCollection().AddSingleton<IConfiguration>(configuration).AddMariner().BuildServiceProvider())
    {
      Assert.Equal("256K", provider.GetRequiredService<IOptions<MarinerOptions>>().Value.SocketBuffer);
    }
    // The code's setting over the configuration's
    using (var provider = new ServiceCollection()
        .AddSingleton<IConfiguration>(configuration)
        .AddMariner(options => options.SocketBuffer = "off")
        .BuildServiceProvider())
    {
      Assert.Equal("off", provider.GetRequiredService<IOptions<MarinerOptions>>().Value.SocketBuffer);
    }
  }

  /// <summary>
  /// The client's own sockets (<see cref="PageClient.SocketMade"/>), read while their connections are kept: raised to
  /// the size where the OS gives less (macOS's 8 KiB), never lowered (Linux's ~208 KiB), the OS's with <c>off</c>; set
  /// once per connection, and a size of its own a pool of its own
  /// </summary>
  [FixtureFact]
  public async Task TheSocketsBuffers()
  {
    _ = SocketRenderUrl;
    var (receive, send) = OsBuffers();
    var options = new MarinerOptions { Url = SocketRenderUrl, Socket = SocketPath, Secret = Secret };
    using var client = new PageClient(options, logger: _warnings);
    var made = new List<Socket>();
    client.SocketMade = socket =>
    {
      lock (made) made.Add(socket);
    };
    var pages = new MarinerPages(options, client, _warnings);
    // The default: 128 KiB at least, the OS's when larger; three calls on one connection, its buffers set once
    var first = Connection((await Render(pages)).Html);
    Assert.Equal(first, Connection((await Render(pages)).Html));
    options.Stream = MarinerOptions.StreamInOrder;
    Assert.Equal(first, Connection((await Render(pages)).Html));
    options.Stream = MarinerOptions.StreamBuffered;
    var socket = Assert.Single(made);
    AtLeast(Math.Max(MarinerOptions.DefaultSocketBuffer, receive), socket.ReceiveBufferSize, "SO_RCVBUF");
    AtLeast(Math.Max(MarinerOptions.DefaultSocketBuffer, send), socket.SendBufferSize, "SO_SNDBUF");
    // Off: a connection of its own with the OS's buffers (8 KiB on macOS)
    options.SocketBuffer = "off";
    var off = Connection((await Render(pages)).Html);
    Assert.NotEqual(first, off);
    Assert.Equal(2, made.Count);
    Assert.Equal(receive, made[1].ReceiveBufferSize);
    Assert.Equal(send, made[1].SendBufferSize);
    // 256k: another one, raised to it
    options.SocketBuffer = "256k";
    Assert.NotEqual(off, Connection((await Render(pages)).Html));
    Assert.Equal(3, made.Count);
    AtLeast(Math.Max(262144, receive), made[2].ReceiveBufferSize, "SO_RCVBUF");
    AtLeast(Math.Max(262144, send), made[2].SendBufferSize, "SO_SNDBUF");
    // 128k and 131072 are the default's size: its connection again, nothing made
    foreach (var value in new[] { "128k", "131072", "" })
    {
      options.SocketBuffer = value;
      Assert.Equal(first, Connection((await Render(pages)).Html));
    }
    Assert.Equal(3, made.Count);
    Assert.Empty(_warnings.Lines);
    // Not a size: one warning, then the default's
    var warnings = new Warnings();
    var invalid = new MarinerOptions { Url = SocketRenderUrl, Socket = SocketPath, Secret = Secret, SocketBuffer = "lots" };
    using var invalidClient = new PageClient(invalid, logger: warnings);
    Socket? invalidSocket = null;
    invalidClient.SocketMade = connection => invalidSocket = connection;
    Assert.Contains("<fixture-render app=\"cart\">", (await Render(new MarinerPages(invalid, invalidClient, warnings))).Html);
    Assert.NotNull(invalidSocket);
    AtLeast(Math.Max(MarinerOptions.DefaultSocketBuffer, receive), invalidSocket.ReceiveBufferSize, "SO_RCVBUF");
    AtLeast(Math.Max(MarinerOptions.DefaultSocketBuffer, send), invalidSocket.SendBufferSize, "SO_SNDBUF");
    Assert.Contains("MARINER_RENDER_SOCKET_BUFFER=lots", Assert.Single(warnings.Lines));
  }

  /// <summary>A TCP call makes no socket of the package's: .NET's own connection, its buffers the OS's</summary>
  [FixtureFact]
  public async Task TcpCallsAreLeftAlone()
  {
    var options = new MarinerOptions { Url = RenderUrl, Secret = Secret, SocketBuffer = "1m" };
    using var client = new PageClient(options, logger: _warnings);
    var made = 0;
    client.SocketMade = _ => Interlocked.Increment(ref made);
    var (html, _) = await Render(new MarinerPages(options, client, _warnings));
    Assert.Contains("<fixture-render app=\"cart\">", html);
    Assert.False(EchoOf(html).TryGetProperty("socket", out _));
    Assert.Equal(0, made);
    Assert.Empty(_warnings.Lines);
  }

  /// <summary>A new Unix stream socket's buffers: the OS's defaults</summary>
  private static (int Receive, int Send) OsBuffers()
  {
    using var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
    return (socket.ReceiveBufferSize, socket.SendBufferSize);
  }

  private static void AtLeast(int expected, int actual, string name) =>
      Assert.True(actual >= expected, $"{name} is {actual}, expected {expected} at least");

  private static int Connection(string html) => EchoOf(html).GetProperty("socket").GetProperty("connection").GetInt32();
}

/// <summary>Tests that change the process's proxy settings: run alone, after the others</summary>
[CollectionDefinition(nameof(EnvironmentProxy), DisableParallelization = true)]
public sealed class EnvironmentProxy;

/// <summary>
/// A proxy in the environment never applies to a socket call (its handler has <c>UseProxy = false</c>); a TCP call
/// still goes through it, as before. .NET reads the environment's proxy once per process into
/// <see cref="HttpClient.DefaultProxy"/>: the test sets the variables and that, a proxy noting each URL it is asked
/// about (a socket call's connection ignores where a proxy would send it: only the asking shows).
/// </summary>
[Collection(nameof(EnvironmentProxy))]
public class SocketProxyTests
{
  private static readonly string[] Variables = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"];

  [FixtureFact]
  public async Task TheEnvironmentsProxyIsNotUsedOverTheSocket()
  {
    // Both fakes started before the proxy is set
    _ = RenderUrl;
    _ = SocketRenderUrl;
    var bogus = $"http://127.0.0.1:{ClosedPort()}";
    var saved = Variables.ToDictionary(name => name, Environment.GetEnvironmentVariable);
    var defaultProxy = HttpClient.DefaultProxy;
    try
    {
      foreach (var name in Variables) Environment.SetEnvironmentVariable(name, bogus);
      var proxy = new AskedProxy(new Uri(bogus));
      HttpClient.DefaultProxy = proxy;
      var page = Encoding.UTF8.GetBytes(Page);
      // Over the socket: rendered
      var warnings = new Warnings();
      var socketPages = new MarinerPages(new MarinerOptions { Url = SocketRenderUrl, Socket = SocketPath, Secret = Secret }, logger: warnings);
      foreach (var form in new[] { MarinerOptions.FormPipe, MarinerOptions.FormJson })
      {
        socketPages.Options.Form = form;
        var html = Encoding.UTF8.GetString(await socketPages.RenderAsync(page, new HeaderDictionary { ["Content-Type"] = "text/html" }, "http://shop.example/", new HeaderDictionary()));
        Assert.Contains("<fixture-render app=\"cart\">", html);
      }
      Assert.Empty(warnings.Lines);
      Assert.Empty(proxy.Asked);
      // Over TCP the proxy is used, as before: it refuses, the islands left to the browser
      var tcpPages = new MarinerPages(new MarinerOptions { Url = RenderUrl, Secret = Secret }, logger: warnings);
      var tcp = Encoding.UTF8.GetString(await tcpPages.RenderAsync(page, new HeaderDictionary { ["Content-Type"] = "text/html" }, "http://shop.example/", new HeaderDictionary()));
      Assert.DoesNotContain("<fixture-render", tcp);
      Assert.Contains("the page endpoint did not answer (", Assert.Single(warnings.Lines));
      Assert.Contains(new Uri(new Uri(RenderUrl), "page"), proxy.Asked);
    }
    finally
    {
      HttpClient.DefaultProxy = defaultProxy;
      foreach (var (name, value) in saved) Environment.SetEnvironmentVariable(name, value);
    }
  }

  private static int ClosedPort()
  {
    var listener = new TcpListener(IPAddress.Loopback, 0);
    listener.Start();
    var port = ((IPEndPoint)listener.LocalEndpoint).Port;
    listener.Stop();
    return port;
  }

  /// <summary>A proxy at <paramref name="address"/> for every URL, noting each it is asked about</summary>
  private sealed class AskedProxy(Uri address) : IWebProxy
  {
    private readonly List<Uri> _asked = [];

    public IReadOnlyList<Uri> Asked
    {
      get
      {
        lock (_asked) return [.. _asked];
      }
    }

    public ICredentials? Credentials { get; set; }

    public Uri GetProxy(Uri destination)
    {
      lock (_asked) _asked.Add(destination);
      return address;
    }

    public bool IsBypassed(Uri host)
    {
      lock (_asked) _asked.Add(host);
      return false;
    }
  }
}

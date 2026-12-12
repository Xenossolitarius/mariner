using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace Mariner.AspNetCore;

/// <summary>
/// The call failed: no URL, the network, the timeout, a status other than 200, an answer that is not a page (the
/// pipe) or not one (the JSON form); or the answer broke off after its first part (<see cref="MarinerPages.WriteAsync"/>)
/// </summary>
public sealed class PageEndpointException(string message) : Exception(message);

/// <summary>
/// What the page endpoint answered in the JSON form. <c>Redirect</c>: where an island redirected while it rendered, a
/// path on the page's own origin or a URL (null: none did); <c>Html</c> is the page all the same, that island left to
/// the browser.
/// </summary>
public sealed record PageAnswer(
    string Html,
    string? CacheControl,
    string? Vary,
    IReadOnlyList<string> Cookies,
    IReadOnlyList<JsonElement> Islands,
    bool Rendered,
    string? Redirect = null)
{
  /// <summary>
  /// The answer's JSON, checked: <c>html</c> a string, <c>headers</c> an object of strings, <c>cookies</c> a list of
  /// strings, <c>islands</c> a list of objects; else a <see cref="PageEndpointException"/>.
  /// </summary>
  public static PageAnswer Parse(ReadOnlySpan<byte> body)
  {
    JsonDocument document;
    try
    {
      document = JsonDocument.Parse(body.ToArray());
    }
    catch (JsonException error)
    {
      throw new PageEndpointException($"the answer is not JSON ({error.Message})");
    }
    using (document)
    {
      var root = document.RootElement;
      if (root.ValueKind != JsonValueKind.Object
          || !root.TryGetProperty("html", out var html)
          || html.ValueKind != JsonValueKind.String)
      {
        throw new PageEndpointException("the answer has no html");
      }
      string? cacheControl = null, vary = null;
      if (Present(root, "headers", out var headers))
      {
        if (headers.ValueKind != JsonValueKind.Object
            || headers.EnumerateObject().Any(header => header.Value.ValueKind != JsonValueKind.String))
        {
          throw new PageEndpointException("the answer's headers are not an object of strings");
        }
        foreach (var header in headers.EnumerateObject())
        {
          if (header.NameEquals("cache-control")) cacheControl = header.Value.GetString();
          else if (header.NameEquals("vary")) vary = header.Value.GetString();
        }
      }
      var cookies = new List<string>();
      if (Present(root, "cookies", out var cookieList))
      {
        if (cookieList.ValueKind != JsonValueKind.Array
            || cookieList.EnumerateArray().Any(cookie => cookie.ValueKind != JsonValueKind.String))
        {
          throw new PageEndpointException("the answer's cookies are not a list of strings");
        }
        cookies.AddRange(cookieList.EnumerateArray().Select(cookie => cookie.GetString()!));
      }
      var islands = new List<JsonElement>();
      if (Present(root, "islands", out var islandList))
      {
        if (islandList.ValueKind != JsonValueKind.Array
            || islandList.EnumerateArray().Any(island => island.ValueKind != JsonValueKind.Object))
        {
          throw new PageEndpointException("the answer's islands are not a list of objects");
        }
        islands.AddRange(islandList.EnumerateArray().Select(island => island.Clone()));
      }
      var rendered = !(root.TryGetProperty("rendered", out var flag) && flag.ValueKind == JsonValueKind.False);
      var redirect = root.TryGetProperty("redirect", out var location) && location.ValueKind == JsonValueKind.String
          ? location.GetString()
          : null;
      return new PageAnswer(html.GetString()!, cacheControl, vary, cookies, islands, rendered, redirect);
    }
  }

  /// <summary>A field that is there and not null</summary>
  private static bool Present(JsonElement root, string name, out JsonElement value) =>
      root.TryGetProperty(name, out value) && value.ValueKind != JsonValueKind.Null;
}

/// <summary>One page for the page endpoint: its bytes go as the call's body, the rest as the call's headers</summary>
public sealed record PageCall
{
  /// <summary>The page's HTML in UTF-8</summary>
  public required byte[] Page { get; init; }

  /// <summary>The visitor's URL (<c>Mariner-Url</c>)</summary>
  public required string Url { get; init; }

  /// <summary>The visitor's headers that go with it (names lower case: a call header's name is skipped)</summary>
  public IReadOnlyDictionary<string, string> Headers { get; init; } = new Dictionary<string, string>();

  /// <summary>
  /// The page's own response headers the answer depends on (<c>cache-control</c>, <c>content-security-policy</c>,
  /// <c>vary</c>), sent as <c>Mariner-Page-…</c>
  /// </summary>
  public IReadOnlyDictionary<string, string> PageHeaders { get; init; } = new Dictionary<string, string>();

  /// <summary>The page base of the apps' routes (<c>Mariner-Base</c>; empty: none)</summary>
  public string Base { get; init; } = "";

  /// <summary>How the page comes back (<c>Mariner-Stream</c>): <see cref="MarinerOptions.StreamBuffered"/> and the others</summary>
  public string Stream { get; init; } = MarinerOptions.StreamBuffered;
}

/// <summary>
/// Calls Mariner's page endpoint (<c>POST /{rootBase}/_mariner/page</c>) with .NET's <see cref="HttpClient"/>, one
/// for both forms: <see cref="PipeAsync"/> pipes a page through it (<c>Content-Type: text/html</c>: the page's bytes
/// as the body, its metadata as headers, the answer the page itself), <see cref="PostAsync"/> posts one in the JSON
/// form.
/// </summary>
public sealed class PageClient : IDisposable
{
  /// <summary>The call's header with the visitor's URL</summary>
  public const string UrlHeader = "Mariner-Url";

  /// <summary>The call's header saying how the page comes back (<c>in-order</c>, <c>any-order</c>; none: buffered)</summary>
  public const string StreamHeader = "Mariner-Stream";

  /// <summary>
  /// The prefix of the page's own response headers the answer depends on (<c>Mariner-Page-Cache-Control</c>,
  /// <c>Mariner-Page-Content-Security-Policy</c>, <c>Mariner-Page-Vary</c>)
  /// </summary>
  public const string PageHeaderPrefix = "Mariner-Page-";

  /// <summary>The answer's islands left to the browser, JSON: <c>[{ "app", "id", "error" }]</c></summary>
  public const string IslandErrorsHeader = "Mariner-Island-Errors";

  /// <summary>
  /// Where an island redirected while it rendered (a buffered answer's): <see cref="MarinerOptions.IslandRedirects"/>
  /// </summary>
  public const string IslandRedirectHeader = "Mariner-Island-Redirect";

  /// <summary>
  /// The call's own headers: a forwarded header of these names cannot go (Mariner would take it for the call's); every
  /// <c>Mariner-*</c> header but <c>Mariner-Release</c> is the call's too
  /// </summary>
  private static readonly HashSet<string> CallHeaders = new(StringComparer.OrdinalIgnoreCase)
  {
    "accept", "accept-encoding", "authorization", "connection", "content-length", "content-type", "expect", "host",
    "keep-alive", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade",
  };

  private static readonly JsonSerializerOptions Payload = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

  /// <summary>A socket's buffers could not be raised in this process: said once (1)</summary>
  private static int _buffersFailed;

  private readonly MarinerOptions _options;
  private readonly HttpClient _http;
  private readonly ILogger _logger;

  /// <summary>A handler was given: it makes every call, the socket setting not used</summary>
  private readonly bool _handlerGiven;

  /// <summary>
  /// The clients of the calls over a Unix domain socket (<see cref="MarinerOptions.Socket"/>), one per socket path and
  /// buffer size (<see cref="MarinerOptions.SocketBuffer"/>): each its own handler and pool of kept connections, never
  /// mixed with the TCP one's or another socket's or size's
  /// </summary>
  private readonly ConcurrentDictionary<(string Path, int Buffer), HttpClient> _sockets = new();

  /// <summary>
  /// <paramref name="handler"/> (a test's, an app's own) makes every call when given (how it connects is its own:
  /// <see cref="MarinerOptions.Socket"/> is not used); else a <see cref="SocketsHttpHandler"/> of its own, and one more
  /// per socket path when <see cref="MarinerOptions.Socket"/> is set. <paramref name="logger"/> has the warnings: a
  /// <see cref="MarinerOptions.SocketBuffer"/> that is not a size (once, here), a socket's buffers that could not be
  /// raised (once per process).
  /// </summary>
  public PageClient(MarinerOptions options, HttpMessageHandler? handler = null, ILogger? logger = null)
  {
    _options = options;
    _handlerGiven = handler is not null;
    _logger = logger ?? NullLogger.Instance;
    _http = Client(handler ?? Handler(options));
    if (!_handlerGiven && !MarinerOptions.KnownSocketBuffer(options.SocketBuffer))
    {
      _logger.LogWarning(
          "Mariner: MARINER_RENDER_SOCKET_BUFFER={SocketBuffer} is not a size or off, the default ({Size} bytes) is used",
          options.SocketBuffer.Trim(),
          MarinerOptions.DefaultSocketBuffer);
    }
  }

  /// <summary>Each new connection's socket over <see cref="MarinerOptions.Socket"/>, before it connects (the tests')</summary>
  internal Action<Socket>? SocketMade { get; set; }

  /// <summary>
  /// Posts the page as it is and gives Mariner's answer once its headers came: a 200 HTML page whose body the caller
  /// reads as it arrives (<c>Content.ReadAsStreamAsync</c>) and disposes. The timeout bounds the call until then
  /// (connecting, sending the page, Mariner's headers); after it only the caller's token ends it (the visitor gone).
  /// Any failure is a <see cref="PageEndpointException"/>, the answer disposed.
  /// </summary>
  public async Task<HttpResponseMessage> PipeAsync(PageCall call, CancellationToken cancellationToken = default)
  {
    var url = _options.PageUrl ?? throw new PageEndpointException(
        string.IsNullOrWhiteSpace(_options.Url) ? "MARINER_RENDER_URL is not set" : "MARINER_RENDER_URL does not end with /render");
    using var request = new HttpRequestMessage(HttpMethod.Post, url)
    {
      Content = new ByteArrayContent(call.Page)
      {
        Headers = { ContentType = new MediaTypeHeaderValue("text/html") { CharSet = "utf-8" } },
      },
      Version = HttpVersion.Version11,
    };
    var socket = SocketPath;
    if (socket is not null) request.RequestUri = OverSocket(request.RequestUri);
    foreach (var (name, value) in call.Headers)
    {
      if (IsCallHeader(name)) continue;
      // A content header's name (Content-Language) goes with the content's
      if (!request.Headers.TryAddWithoutValidation(name, value)) request.Content.Headers.TryAddWithoutValidation(name, value);
    }
    foreach (var (name, value) in call.PageHeaders)
    {
      request.Headers.TryAddWithoutValidation(PageHeaderPrefix + Canonical(name), value);
    }
    request.Headers.TryAddWithoutValidation(UrlHeader, call.Url);
    if (call.Base.Length > 0) request.Headers.TryAddWithoutValidation(MarinerPages.BaseHeader, call.Base);
    var stream = MarinerOptions.StreamMode(call.Stream);
    if (stream != MarinerOptions.StreamBuffered) request.Headers.TryAddWithoutValidation(StreamHeader, stream);
    if (!string.IsNullOrEmpty(_options.Secret))
    {
      request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _options.Secret);
    }
    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
    timeout.CancelAfter(_options.Timeout);
    HttpResponseMessage response;
    try
    {
      // Until the headers: the handler leaves the body's reads to the token they are given
      response = await ClientFor(socket).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
    }
    catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
    {
      throw new PageEndpointException($"the page endpoint did not answer within {_options.TimeoutText} s");
    }
    catch (HttpRequestException error)
    {
      throw new PageEndpointException($"the page endpoint did not answer{Over(socket)} ({error.Message})");
    }
    try
    {
      if (response.StatusCode != HttpStatusCode.OK)
      {
        throw new PageEndpointException(
            $"the page endpoint answered {(int)response.StatusCode}{ErrorOf(await ErrorBodyAsync(response, timeout.Token))}");
      }
      var type = response.Content.Headers.NonValidated.TryGetValues("Content-Type", out var values) ? values.ToString().Trim() : "";
      if (!type.StartsWith("text/html", StringComparison.OrdinalIgnoreCase))
      {
        throw new PageEndpointException($"the answer is not a page (Content-Type: {(type.Length > 0 ? type.ToLowerInvariant() : "none")})");
      }
      return response;
    }
    catch
    {
      response.Dispose();
      throw;
    }
  }

  /// <summary>The JSON form: one call, the whole of it within the configured timeout</summary>
  public async Task<PageAnswer> PostAsync(object payload, CancellationToken cancellationToken = default)
  {
    var url = _options.PageUrl ?? throw new PageEndpointException(
        string.IsNullOrWhiteSpace(_options.Url) ? "MARINER_RENDER_URL is not set" : "MARINER_RENDER_URL does not end with /render");
    using var request = new HttpRequestMessage(HttpMethod.Post, url)
    {
      Content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(payload, Payload))
      {
        Headers = { ContentType = new MediaTypeHeaderValue("application/json") { CharSet = "utf-8" } },
      },
      Version = HttpVersion.Version11,
    };
    var socket = SocketPath;
    if (socket is not null) request.RequestUri = OverSocket(request.RequestUri);
    request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
    if (!string.IsNullOrEmpty(_options.Secret))
    {
      request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _options.Secret);
    }
    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
    timeout.CancelAfter(_options.Timeout);
    try
    {
      using var response = await ClientFor(socket).SendAsync(request, HttpCompletionOption.ResponseContentRead, timeout.Token);
      var body = await response.Content.ReadAsByteArrayAsync(timeout.Token);
      if (response.StatusCode != HttpStatusCode.OK)
      {
        throw new PageEndpointException($"the page endpoint answered {(int)response.StatusCode}{ErrorOf(body)}");
      }
      return PageAnswer.Parse(body);
    }
    catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
    {
      throw new PageEndpointException($"the page endpoint did not answer within {_options.TimeoutText} s");
    }
    catch (HttpRequestException error)
    {
      throw new PageEndpointException($"the page endpoint did not answer{Over(socket)} ({error.Message})");
    }
  }

  public void Dispose()
  {
    _http.Dispose();
    foreach (var client in _sockets.Values) client.Dispose();
  }

  /// <summary>The handler of the calls: no redirects, kept connections (2 minutes each), no cookies kept, no <c>traceparent</c></summary>
  private static SocketsHttpHandler Handler(MarinerOptions options) => new()
  {
    AllowAutoRedirect = false,
    PooledConnectionLifetime = TimeSpan.FromMinutes(2),
    ConnectTimeout = options.Timeout,
    // The answer's Set-Cookie headers are the visitor's, never kept for the next call
    UseCookies = false,
    // No traceparent of its own: Mariner would take it for the visitor's (as a User-Agent, which HttpClient sends
    // none of)
    ActivityHeadersPropagator = null,
  };

  private static HttpClient Client(HttpMessageHandler handler) => new(handler)
  {
    // The deadline is the call's own: the pipe's until the answer's headers (a streamed answer is not cut), the JSON
    // form's the whole call
    Timeout = System.Threading.Timeout.InfiniteTimeSpan,
  };

  /// <summary>A failure's words for the socket: <c>" on {path}"</c>, nothing over TCP</summary>
  private static string Over(string? socket) => socket is null ? "" : $" on {socket}";

  /// <summary>The socket path the calls connect to; null: none (TCP, or a handler was given)</summary>
  private string? SocketPath => _handlerGiven || string.IsNullOrWhiteSpace(_options.Socket) ? null : _options.Socket;

  /// <summary>
  /// The client of a call: the socket's for the buffer size the options give now when there is one, else the TCP one
  /// </summary>
  private HttpClient ClientFor(string? socket) =>
      socket is null
          ? _http
          : _sockets.GetOrAdd(
              (socket, MarinerOptions.SocketBufferSize(_options.SocketBuffer)),
              static (key, client) => Client(client.SocketHandler(key.Path, key.Buffer)),
              this);

  /// <summary>
  /// The handler of the calls over the socket at <paramref name="path"/>: the TCP one's settings, each connection a
  /// Unix domain socket to the path (the URL's host and port only name the Host header), its buffers raised to
  /// <paramref name="buffer"/> bytes before it connects (0: the OS's), and no proxy: neither the environment's
  /// (<c>HTTP_PROXY</c>, <c>HTTPS_PROXY</c>, <c>ALL_PROXY</c>) nor <see cref="HttpClient.DefaultProxy"/>
  /// </summary>
  private SocketsHttpHandler SocketHandler(string path, int buffer)
  {
    var handler = Handler(_options);
    handler.UseProxy = false;
    handler.ConnectCallback = async (_, cancellationToken) =>
    {
      var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
      try
      {
        if (buffer > 0) RaiseBuffers(socket, buffer, _logger);
        SocketMade?.Invoke(socket);
        await socket.ConnectAsync(new UnixDomainSocketEndPoint(path), cancellationToken);
        return new NetworkStream(socket, ownsSocket: true);
      }
      catch
      {
        socket.Dispose();
        throw;
      }
    };
    return handler;
  }

  /// <summary>
  /// Raises <paramref name="socket"/>'s receive and send buffers (<c>SO_RCVBUF</c>, <c>SO_SNDBUF</c>) that are smaller
  /// than <paramref name="size"/> to it; a larger one (Linux's) left alone. A failure leaves them as they are: the
  /// connection goes on, one warning per process.
  /// </summary>
  private static void RaiseBuffers(Socket socket, int size, ILogger logger)
  {
    try
    {
      if (socket.ReceiveBufferSize < size) socket.ReceiveBufferSize = size;
      if (socket.SendBufferSize < size) socket.SendBufferSize = size;
    }
    catch (Exception error) when (error is SocketException or PlatformNotSupportedException)
    {
      if (Interlocked.Exchange(ref _buffersFailed, 1) == 0)
      {
        logger.LogWarning("Mariner: the socket's buffers could not be raised to {Size} bytes, the OS's are used ({Reason})", size, error.Message);
      }
    }
  }

  /// <summary>
  /// A call's URL over a socket: plain HTTP, an <c>https</c> URL's scheme not used (the socket carries plain
  /// HTTP/1.1), its host and port kept for the Host header
  /// </summary>
  private static Uri? OverSocket(Uri? uri) =>
      uri is { IsAbsoluteUri: true } && uri.Scheme == Uri.UriSchemeHttps
          ? new UriBuilder(uri) { Scheme = Uri.UriSchemeHttp, Port = uri.IsDefaultPort ? -1 : uri.Port }.Uri
          : uri;

  /// <summary>A header the call sets itself, never one of the visitor's</summary>
  internal static bool IsCallHeader(string name) =>
      CallHeaders.Contains(name)
      || (name.StartsWith("mariner-", StringComparison.OrdinalIgnoreCase) && !name.Equals("mariner-release", StringComparison.OrdinalIgnoreCase));

  /// <summary><c>content-security-policy</c> as <c>Content-Security-Policy</c></summary>
  private static string Canonical(string name) =>
      string.Join('-', name.Split('-').Select(part => part.Length == 0 ? part : char.ToUpperInvariant(part[0]) + part[1..].ToLowerInvariant()));

  /// <summary>An error answer's body, 64 KiB at most (what came when it cannot be read)</summary>
  private static async Task<byte[]> ErrorBodyAsync(HttpResponseMessage response, CancellationToken cancellationToken)
  {
    var body = new MemoryStream();
    try
    {
      await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
      var buffer = new byte[8192];
      int read;
      while (body.Length < 64 * 1024 && (read = await stream.ReadAsync(buffer, cancellationToken)) > 0) body.Write(buffer, 0, read);
    }
    catch (Exception error) when (error is IOException or HttpRequestException or OperationCanceledException)
    {
      // The status says enough
    }
    return body.ToArray();
  }

  /// <summary>The <c>error</c> of an error answer, <c>": …"</c>, or nothing</summary>
  private static string ErrorOf(byte[] body)
  {
    try
    {
      using var document = JsonDocument.Parse(body);
      return document.RootElement.ValueKind == JsonValueKind.Object
          && document.RootElement.TryGetProperty("error", out var error)
          && error.ValueKind == JsonValueKind.String
          && error.GetString() is { Length: > 0 } text
              ? $": {text}"
              : "";
    }
    catch (JsonException)
    {
      return "";
    }
  }
}

using System.Buffers;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Primitives;

namespace Mariner.AspNetCore;

/// <summary>
/// The page endpoint's side in the backend: <see cref="WriteAsync"/> pipes a page's bytes through the page endpoint
/// and writes what it answers as it arrives, the page with its <c>ssr</c> islands rendered and the answer's headers
/// applied, or the page as it was with those islands left to the browser; <see cref="RenderAsync"/> the same into
/// memory. With <see cref="MarinerOptions.FormJson"/> both post the page in the JSON form instead, buffered. Neither
/// takes the page down.
/// </summary>
public sealed partial class MarinerPages
{
  /// <summary>The request header Mariner in front sends (<c>sail serve --proxy</c>, <c>sail dev --proxy</c>)</summary>
  public const string ProxyHeader = "Mariner-Proxy";

  /// <summary>The response header telling Mariner in front the page base</summary>
  public const string BaseHeader = "Mariner-Base";

  /// <summary>The response header telling Mariner in front to answer an island's redirect as the page's</summary>
  public const string RedirectsHeader = "Mariner-Island-Redirects";

  /// <summary>The page's headers a redirect in its place does not carry: they say what the body is (its length is 0)</summary>
  private static readonly string[] BodyHeaders =
      ["Content-Disposition", "Content-Encoding", "Content-Language", "Content-Type", "ETag", "Last-Modified"];

  /// <summary>The page headers the answer depends on</summary>
  private static readonly string[] PageHeaders = ["cache-control", "content-security-policy", "vary"];

  /// <summary>The island helper's exact form, which the failure path turns into a client-only island</summary>
  private static readonly byte[] SsrForm = "<mariner-island ssr "u8.ToArray();
  private static readonly byte[] ClientForm = "<mariner-island "u8.ToArray();
  private static readonly byte[] Island = "<mariner-island"u8.ToArray();

  /// <summary>The most of the answer read at once</summary>
  private const int PartSize = 32 * 1024;

  [GeneratedRegex("charset\\s*=\\s*\"?([^\\s;\"]+)", RegexOptions.IgnoreCase)]
  private static partial Regex Charset();

  private readonly MarinerOptions _options;
  private readonly PageClient _client;
  private readonly ILogger _logger;

  public MarinerPages(MarinerOptions options, PageClient? client = null, ILogger? logger = null)
  {
    _options = options;
    _client = client ?? new PageClient(options, logger: logger);
    _logger = logger ?? NullLogger.Instance;
    // Said once, where the middleware is made (start-up)
    if (!MarinerOptions.KnownForm(options.Form))
    {
      _logger.LogWarning("Mariner: MARINER_PAGE_FORM={Form} is not pipe or json, the page is piped", options.Form.Trim());
    }
    else if (Json && MarinerOptions.StreamMode(options.Stream) is var stream && stream != MarinerOptions.StreamBuffered)
    {
      _logger.LogWarning("Mariner: the JSON form is buffered only; MARINER_STREAM={Stream} is ignored", stream);
    }
  }

  public MarinerOptions Options => _options;

  /// <summary>
  /// The form the calls take: <see cref="MarinerOptions.FormPipe"/> or <see cref="MarinerOptions.FormJson"/>
  /// (<see cref="MarinerOptions.Form"/> as <see cref="MarinerOptions.PageForm"/> reads it)
  /// </summary>
  public string Form => MarinerOptions.PageForm(_options.Form);

  private bool Json => Form == MarinerOptions.FormJson;

  /// <summary>Mariner is in front (the request's <c>Mariner-Proxy</c> header, or <c>MARINER_PROXY</c>): it renders the page</summary>
  public bool Proxied(IHeaderDictionary requestHeaders) =>
      _options.Proxy || !string.IsNullOrWhiteSpace(requestHeaders[ProxyHeader].ToString());

  /// <summary>
  /// Proxy mode: <c>Mariner-Base</c> on an HTML response, when configured, and <c>Mariner-Island-Redirects</c> with
  /// <see cref="MarinerOptions.IslandRedirects"/>, unless it has them
  /// </summary>
  public void ForProxy(IHeaderDictionary responseHeaders)
  {
    if (!IsHtml(responseHeaders)) return;
    var pageBase = _options.Base.Trim();
    if (pageBase.Length > 0 && !responseHeaders.ContainsKey(BaseHeader)) responseHeaders[BaseHeader] = pageBase;
    if (_options.IslandRedirects && !responseHeaders.ContainsKey(RedirectsHeader)) responseHeaders[RedirectsHeader] = "1";
  }

  /// <summary>An HTML page (or a response of no type), not a download</summary>
  public static bool IsHtml(IHeaderDictionary headers)
  {
    if (headers.ContentDisposition.ToString().TrimStart().StartsWith("attachment", StringComparison.OrdinalIgnoreCase)) return false;
    var contentType = headers.ContentType.ToString();
    return contentType.Length == 0 || contentType.TrimStart().StartsWith("text/html", StringComparison.OrdinalIgnoreCase);
  }

  /// <summary>
  /// A response the middleware renders: a 200 HTML page to a request that is not <c>HEAD</c>, not compressed, not a
  /// file (a response with <c>Accept-Ranges</c>, what file responses send).
  /// </summary>
  public static bool IsPage(string method, int status, IHeaderDictionary headers)
  {
    if (HttpMethods.IsHead(method) || status != StatusCodes.Status200OK || !IsHtml(headers)) return false;
    var encoding = headers.ContentEncoding.ToString().Trim();
    var ranges = headers.AcceptRanges.ToString().Trim();
    return (encoding.Length == 0 || encoding.Equals("identity", StringComparison.OrdinalIgnoreCase))
        && (ranges.Length == 0 || ranges.Equals("none", StringComparison.OrdinalIgnoreCase));
  }

  /// <summary>
  /// Writes the page to <paramref name="output"/> with its <c>ssr</c> islands rendered, as the page endpoint sends it
  /// back: <paramref name="responseHeaders"/> (the page's) get the answer's <c>Cache-Control</c>, its <c>Vary</c>
  /// names, its cookies, <c>X-Accel-Buffering</c> and its <c>Content-Length</c> (none when it streams or the page is
  /// in another charset), then the answer's body goes out as it arrives (flushed part by part when Mariner streams
  /// it). Until Mariner's first byte any failure writes the page as it was, every <c>&lt;mariner-island ssr </c> a
  /// client-only island, and logs one warning; a page without <c>&lt;mariner-island</c> (in any case) goes out as it
  /// is, no call made. After that byte the answer is the page: one that breaks off leaves it cut short, logs one
  /// warning and throws a <see cref="PageEndpointException"/> (abort the response, <c>HttpContext.Abort()</c>, as the
  /// middleware does, so the browser and any cache see it incomplete). <paramref name="url"/> is the visitor's URL,
  /// <paramref name="requestHeaders"/> their headers; <paramref name="cancellationToken"/> ends the call (the visitor
  /// gone). In the JSON form the page is rendered whole (<see cref="RenderAsync"/>), then written: it never throws for
  /// the call. <see cref="MarinerOptions.IslandRedirects"/> does not apply (it has no status to give): it writes the
  /// page.
  /// </summary>
  public async Task WriteAsync(
      byte[] body,
      IHeaderDictionary responseHeaders,
      string url,
      IHeaderDictionary requestHeaders,
      Stream output,
      CancellationToken cancellationToken = default)
  {
    if (Json)
    {
      var (page, _) = await RenderJsonAsync(body, responseHeaders, url, requestHeaders, redirects: false, cancellationToken);
      await output.WriteAsync(page, cancellationToken);
      return;
    }
    await PipeAsync(body, responseHeaders, url, requestHeaders, output, redirects: false, cancellationToken);
  }

  /// <summary>
  /// <see cref="WriteAsync"/> through the pipe. With <paramref name="redirects"/>, true when an island redirected while
  /// it rendered: <paramref name="responseHeaders"/> are the redirect's, nothing is written, the response is a 302.
  /// </summary>
  internal async Task<bool> PipeAsync(
      byte[] body,
      IHeaderDictionary responseHeaders,
      string url,
      IHeaderDictionary requestHeaders,
      Stream output,
      bool redirects,
      CancellationToken cancellationToken)
  {
    var (answer, page, redirected) = await OpenAsync(body, responseHeaders, url, requestHeaders, redirects, cancellationToken);
    if (redirected) return true;
    if (answer is null)
    {
      await output.WriteAsync(page, cancellationToken);
      return false;
    }
    using (answer) await CopyAsync(answer, output, cancellationToken);
    return false;
  }

  /// <summary>
  /// <see cref="WriteAsync"/> into memory, for a caller that needs the page's bytes (the answer read whole):
  /// <paramref name="responseHeaders"/> get the answer's headers and the page's <c>Content-Length</c>. It never throws:
  /// an answer that broke off gives the page as far as it came. In the JSON form, the page the answer's
  /// <c>html</c>. <see cref="MarinerOptions.IslandRedirects"/> does not apply: it gives the page.
  /// </summary>
  public async Task<byte[]> RenderAsync(
      byte[] body,
      IHeaderDictionary responseHeaders,
      string url,
      IHeaderDictionary requestHeaders,
      CancellationToken cancellationToken = default)
  {
    if (Json) return (await RenderJsonAsync(body, responseHeaders, url, requestHeaders, redirects: false, cancellationToken)).Page;
    var (answer, page, _) = await OpenAsync(body, responseHeaders, url, requestHeaders, redirects: false, cancellationToken);
    if (answer is null) return page;
    using (answer)
    {
      var output = new MemoryStream();
      try
      {
        await CopyAsync(answer, output, cancellationToken);
      }
      catch (PageEndpointException)
      {
        // Broke off (the warning logged): the page as far as it came
      }
      responseHeaders.ContentLength = output.Length;
      return output.ToArray();
    }
  }

  /// <summary>
  /// The call and its answer's first part (read before anything is written: an answer ending before it is a failure),
  /// its headers applied; or no answer and the page to send: as it was without an island, minus <c>ssr</c> on a
  /// failure (one warning); or, with <paramref name="redirects"/>, an island's redirect in place of the page, the
  /// headers the redirect's. It never throws.
  /// </summary>
  private async Task<(PipedAnswer? Answer, byte[] Page, bool Redirected)> OpenAsync(
      byte[] body,
      IHeaderDictionary responseHeaders,
      string url,
      IHeaderDictionary requestHeaders,
      bool redirects,
      CancellationToken cancellationToken)
  {
    if (body.AsSpan().IndexOf(Island) < 0 && !ContainsIsland(body)) return (null, body, false);
    HttpResponseMessage? response = null;
    byte[]? buffer = null;
    try
    {
      var encoding = EncodingOf(responseHeaders);
      var utf8 = encoding.CodePage == Encoding.UTF8.CodePage;
      byte[] page;
      try
      {
        page = utf8 ? body : Encoding.UTF8.GetBytes(encoding.GetString(body));
      }
      catch (DecoderFallbackException)
      {
        throw new PageEndpointException($"the page is not {encoding.WebName} text");
      }
      var pageBase = _options.Base.Trim();
      if (pageBase.Length > 0 && (!pageBase.StartsWith('/') || pageBase.StartsWith("//", StringComparison.Ordinal)))
      {
        throw new PageEndpointException($"MARINER_BASE is not a path starting with /: {pageBase}");
      }
      var pageHeaders = new Dictionary<string, string>();
      foreach (var name in PageHeaders)
      {
        var value = responseHeaders[name].ToString();
        if (value.Length > 0) pageHeaders[name] = value;
      }
      var call = new PageCall
      {
        Page = page,
        Url = url,
        Headers = Forwarded(requestHeaders),
        PageHeaders = pageHeaders,
        Base = pageBase,
        Stream = _options.Stream,
      };
      response = await _client.PipeAsync(call, cancellationToken);
      var answerHeaders = response.Headers.NonValidated;
      if (redirects && Joined(answerHeaders, PageClient.IslandRedirectHeader) is { Length: > 0 } location)
      {
        RedirectTo(responseHeaders, location, answerHeaders.TryGetValues("Set-Cookie", out var cookies) ? [.. cookies] : []);
        await DrainAsync(response, cancellationToken);
        return (null, [], true);
      }
      // The body read with the visitor's token only: the timeout ended with the headers
      var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
      buffer = ArrayPool<byte>.Shared.Rent(PartSize);
      int first;
      try
      {
        first = await stream.ReadAsync(buffer, cancellationToken);
      }
      catch (Exception error) when (!cancellationToken.IsCancellationRequested)
      {
        throw new PageEndpointException($"the answer broke off before its first byte ({error.Message})");
      }
      if (first == 0) throw new PageEndpointException("the answer is empty");
      Apply(response, responseHeaders, utf8);
      var answer = new PipedAnswer(response, stream, buffer, first, utf8 ? null : new Recoder(encoding));
      response = null;
      buffer = null;
      return (answer, [], false);
    }
    catch (Exception error)
    {
      // Never take the page down
      response?.Dispose();
      if (buffer is not null) ArrayPool<byte>.Shared.Return(buffer);
      _logger.LogWarning("Mariner: the page endpoint failed, the page's islands render in the browser: {Reason}", error.Message);
      return (null, WithoutSsr(body, responseHeaders), false);
    }
  }

  /// <summary>The answer read to its end and left: the connection is kept for the next call</summary>
  private static async Task DrainAsync(HttpResponseMessage answer, CancellationToken cancellationToken)
  {
    using (answer)
    {
      try
      {
        await answer.Content.CopyToAsync(Stream.Null, cancellationToken);
      }
      catch (Exception)
      {
        // Broke off, or the visitor gone: what its headers said stands
      }
    }
  }

  /// <summary>
  /// The page's headers made a redirect's in its place: where to, never stored, the answer's cookies after the page's
  /// own, without what says what the body is. The location first: one the server refuses throws with the page's headers
  /// as they were.
  /// </summary>
  private static void RedirectTo(IHeaderDictionary headers, string location, string[] cookies)
  {
    headers.Location = location;
    headers.CacheControl = "no-store";
    foreach (var name in BodyHeaders) headers.Remove(name);
    headers.ContentLength = 0;
    if (cookies.Length > 0) headers.SetCookie = StringValues.Concat(headers.SetCookie, cookies);
  }

  /// <summary>
  /// The answer's body to <paramref name="output"/> part by part as it arrives (flushed after each when it streams),
  /// back in the page's charset when it is not UTF-8. A visitor gone ends it quietly; an answer that breaks off: one
  /// warning, what came flushed, a <see cref="PageEndpointException"/>.
  /// </summary>
  private async Task CopyAsync(PipedAnswer answer, Stream output, CancellationToken cancellationToken)
  {
    var read = answer.First;
    while (true)
    {
      try
      {
        if (read > 0)
        {
          var part = answer.Recoder is { } recoder
              ? recoder.Recode(answer.Buffer.AsSpan(0, read), final: false)
              : answer.Buffer.AsMemory(0, read);
          await output.WriteAsync(part, cancellationToken);
          if (answer.Streamed) await output.FlushAsync(cancellationToken);
        }
        else
        {
          if (answer.Recoder is { } recoder) await output.WriteAsync(recoder.Recode([], final: true), cancellationToken);
          return;
        }
      }
      catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
      {
        // The visitor gone
        return;
      }
      try
      {
        read = await answer.Body.ReadAsync(answer.Buffer, cancellationToken);
      }
      catch (Exception) when (cancellationToken.IsCancellationRequested)
      {
        // The visitor gone
        return;
      }
      catch (Exception error)
      {
        _logger.LogWarning("Mariner: the page endpoint's answer broke off, the page is cut short: {Reason}", error.Message);
        try
        {
          // What came goes out before the caller aborts the response
          await output.FlushAsync(cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
          // The visitor gone too
        }
        throw new PageEndpointException(error.Message);
      }
    }
  }

  /// <summary>
  /// The answer's headers on the page's: <c>Cache-Control</c> replaced, <c>Vary</c> merged, <c>Set-Cookie</c> added,
  /// <c>X-Accel-Buffering</c>, <c>Content-Length</c> the answer's (none when it streams or the page is written in
  /// another charset); its islands left to the browser one warning
  /// </summary>
  private void Apply(HttpResponseMessage answer, IHeaderDictionary headers, bool sameLength)
  {
    var answerHeaders = answer.Headers.NonValidated;
    if (Joined(answerHeaders, "Cache-Control") is { Length: > 0 } cacheControl) headers.CacheControl = cacheControl;
    if (Joined(answerHeaders, "Vary") is { Length: > 0 } answerVary)
    {
      var vary = MergedVary(headers.Vary.Count == 0 ? null : headers.Vary.ToString(), answerVary);
      if (vary is not null) headers.Vary = vary;
    }
    if (answerHeaders.TryGetValues("Set-Cookie", out var cookies))
    {
      headers.SetCookie = StringValues.Concat(headers.SetCookie, new StringValues([.. cookies]));
    }
    if (Joined(answerHeaders, "X-Accel-Buffering") is { Length: > 0 } buffering) headers["X-Accel-Buffering"] = buffering;
    headers.ContentLength = sameLength ? answer.Content.Headers.ContentLength : null;
    if (Joined(answerHeaders, PageClient.IslandErrorsHeader) is { Length: > 0 } report)
    {
      _logger.LogWarning("Mariner: islands left to the browser: {Islands}", IslandErrors(report));
    }
  }

  /// <summary>
  /// The islands of <c>Mariner-Island-Errors</c>, <c>app (id): error; …</c> (the header as it came when it is not that
  /// JSON)
  /// </summary>
  internal static string IslandErrors(string report)
  {
    try
    {
      using var document = JsonDocument.Parse(report);
      if (document.RootElement.ValueKind != JsonValueKind.Array) return report;
      return string.Join("; ", document.RootElement.EnumerateArray()
          .Where(island => island.ValueKind == JsonValueKind.Object)
          .Select(Described));
    }
    catch (JsonException)
    {
      return report;
    }
  }

  /// <summary>
  /// The JSON form: the page with its <c>ssr</c> islands rendered: <paramref name="responseHeaders"/> get the answer's
  /// <c>Cache-Control</c>, its <c>Vary</c> names, its cookies and the new <c>Content-Length</c>. On any failure the
  /// page as it was with every <c>&lt;mariner-island ssr </c> a client-only island, and one warning. With
  /// <paramref name="redirects"/>, an island's redirect in place of the page: an empty one, the headers the redirect's,
  /// the response a 302. It never throws.
  /// </summary>
  internal async Task<(byte[] Page, bool Redirected)> RenderJsonAsync(
      byte[] body,
      IHeaderDictionary responseHeaders,
      string url,
      IHeaderDictionary requestHeaders,
      bool redirects,
      CancellationToken cancellationToken)
  {
    try
    {
      if (body.AsSpan().IndexOf(Island) < 0 && !ContainsIsland(body)) return (body, false);
      var encoding = EncodingOf(responseHeaders);
      string html;
      try
      {
        html = encoding.GetString(body);
      }
      catch (DecoderFallbackException)
      {
        throw new PageEndpointException($"the page is not {encoding.WebName} text");
      }
      var payload = new Dictionary<string, object>
      {
        ["html"] = html,
        ["request"] = new Dictionary<string, object>
        {
          ["url"] = url,
          ["headers"] = Forwarded(requestHeaders),
        },
      };
      var pageHeaders = new Dictionary<string, string>();
      foreach (var name in PageHeaders)
      {
        var value = responseHeaders[name].ToString();
        if (value.Length > 0) pageHeaders[name] = value;
      }
      if (pageHeaders.Count > 0) payload["headers"] = pageHeaders;
      var pageBase = _options.Base.Trim();
      if (pageBase.Length > 0)
      {
        if (!pageBase.StartsWith('/') || pageBase.StartsWith("//", StringComparison.Ordinal))
        {
          throw new PageEndpointException($"MARINER_BASE is not a path starting with /: {pageBase}");
        }
        payload["base"] = pageBase;
      }
      var answer = await _client.PostAsync(payload, cancellationToken);
      if (redirects && answer.Redirect is { Length: > 0 } location)
      {
        RedirectTo(responseHeaders, location, [.. answer.Cookies]);
        return ([], true);
      }
      return (Applied(answer, encoding, responseHeaders), false);
    }
    catch (Exception error)
    {
      // Never take the page down
      _logger.LogWarning("Mariner: the page endpoint failed, the page's islands render in the browser: {Reason}", error.Message);
      return (WithoutSsr(body, responseHeaders), false);
    }
  }

  /// <summary>
  /// The JSON form's answer on the page: its <c>html</c> in the page's charset, <c>Cache-Control</c> replaced,
  /// <c>Vary</c> merged, the cookies added, the new <c>Content-Length</c>; the islands with an <c>error</c> one warning
  /// </summary>
  private byte[] Applied(PageAnswer answer, Encoding encoding, IHeaderDictionary headers)
  {
    var body = encoding.GetBytes(answer.Html);
    if (answer.CacheControl is not null) headers.CacheControl = answer.CacheControl;
    if (!string.IsNullOrEmpty(answer.Vary))
    {
      var vary = MergedVary(headers.Vary.Count == 0 ? null : headers.Vary.ToString(), answer.Vary);
      if (vary is not null) headers.Vary = vary;
    }
    if (answer.Cookies.Count > 0) headers.SetCookie = StringValues.Concat(headers.SetCookie, answer.Cookies.ToArray());
    headers.ContentLength = body.Length;
    var left = answer.Islands.Where(island => Text(island, "error") is { Length: > 0 }).Select(Described).ToList();
    if (left.Count > 0) _logger.LogWarning("Mariner: islands left to the browser: {Islands}", string.Join("; ", left));
    return body;
  }

  /// <summary>Every <c>&lt;mariner-island ssr </c> turned into <c>&lt;mariner-island </c>: those islands mount in the browser</summary>
  public static byte[] WithoutSsr(byte[] body, IHeaderDictionary responseHeaders)
  {
    if (body.AsSpan().IndexOf(SsrForm) < 0) return body;
    var output = new MemoryStream(body.Length);
    var rest = body.AsSpan();
    int at;
    while ((at = rest.IndexOf(SsrForm)) >= 0)
    {
      output.Write(rest[..at]);
      output.Write(ClientForm);
      rest = rest[(at + SsrForm.Length)..];
    }
    output.Write(rest);
    var changed = output.ToArray();
    if (responseHeaders.ContentLength is not null) responseHeaders.ContentLength = changed.Length;
    return changed;
  }

  /// <summary>The page's <c>Vary</c> with <paramref name="vary"/>'s names added (once each; <c>*</c> stays <c>*</c>)</summary>
  public static string? MergedVary(string? current, string vary)
  {
    var names = (current ?? "").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).ToList();
    if (names.Contains("*")) return current;
    var known = new HashSet<string>(names, StringComparer.OrdinalIgnoreCase);
    var added = vary.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Where(known.Add).ToList();
    return added.Count == 0 ? current : string.Join(", ", names.Concat(added));
  }

  /// <summary>
  /// The request headers that go with the page (names lower case): those <see cref="MarinerOptions.ForwardHeaders"/>
  /// lists, the <c>Cookie</c> header with only the cookies <see cref="MarinerOptions.ForwardCookies"/> names (all
  /// when it is null); empty values left out.
  /// </summary>
  internal Dictionary<string, string> Forwarded(IHeaderDictionary requestHeaders)
  {
    var forwarded = new Dictionary<string, string>();
    foreach (var configured in _options.ForwardHeaders)
    {
      var name = configured.Trim().ToLowerInvariant();
      if (name.Length == 0 || !requestHeaders.TryGetValue(name, out var values) || values.Count == 0) continue;
      var value = name == "cookie" ? string.Join("; ", values.ToArray()) : string.Join(", ", values.ToArray());
      if (name == "cookie" && _options.ForwardCookies is { } kept)
      {
        value = string.Join("; ", value.Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Where(pair => kept.Contains(pair.Split('=', 2)[0].Trim())));
      }
      if (value.Length > 0) forwarded[name] = value;
    }
    return forwarded;
  }

  /// <summary><c>&lt;mariner-island</c> in any case</summary>
  private static bool ContainsIsland(byte[] body) =>
      Encoding.Latin1.GetString(body).Contains("<mariner-island", StringComparison.OrdinalIgnoreCase);

  /// <summary>The page's charset (UTF-8 when it names none), strict: bytes it cannot read are a failure</summary>
  internal static Encoding EncodingOf(IHeaderDictionary headers)
  {
    var match = Charset().Match(headers.ContentType.ToString());
    var name = match.Success ? match.Groups[1].Value : "utf-8";
    try
    {
      return Encoding.GetEncoding(name, new CharacterReferenceFallback(), DecoderFallback.ExceptionFallback);
    }
    catch (ArgumentException)
    {
      throw new PageEndpointException($"the page's charset {name} is not one .NET reads");
    }
  }

  /// <summary>Every value of a header joined with <c>, </c> (null when there is none)</summary>
  private static string? Joined(HttpHeadersNonValidated headers, string name) =>
      headers.TryGetValues(name, out var values) ? string.Join(", ", values) : null;

  private static string? Text(JsonElement island, string name) =>
      island.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

  private static string Described(JsonElement island)
  {
    var name = Text(island, "app") ?? "?";
    if (Text(island, "id") is { Length: > 0 } id) name += $" ({id})";
    return $"{name}: {Text(island, "error")}";
  }

  /// <summary>Mariner's answer once its first part came: the response, its body, the part read</summary>
  private sealed class PipedAnswer(HttpResponseMessage response, Stream body, byte[] buffer, int first, Recoder? recoder) : IDisposable
  {
    public Stream Body => body;
    public byte[] Buffer => buffer;
    public int First => first;
    public Recoder? Recoder => recoder;

    /// <summary>Mariner streams it (no length): each part flushed as it comes</summary>
    public bool Streamed { get; } = response.Content.Headers.ContentLength is null;

    public void Dispose()
    {
      response.Dispose();
      ArrayPool<byte>.Shared.Return(buffer);
    }
  }

  /// <summary>A character the page's charset cannot write, as an HTML character reference</summary>
  private sealed class CharacterReferenceFallback : EncoderFallback
  {
    public override int MaxCharCount => 10;

    public override EncoderFallbackBuffer CreateFallbackBuffer() => new Buffer();

    private sealed class Buffer : EncoderFallbackBuffer
    {
      private string _text = "";
      private int _index;

      public override int Remaining => _text.Length - _index;

      public override bool Fallback(char unknown, int index) => Take(unknown);

      public override bool Fallback(char high, char low, int index) => Take(char.ConvertToUtf32(high, low));

      public override char GetNextChar() => _index < _text.Length ? _text[_index++] : '\0';

      public override bool MovePrevious()
      {
        if (_index == 0) return false;
        _index--;
        return true;
      }

      public override void Reset()
      {
        _text = "";
        _index = 0;
      }

      private bool Take(int codePoint)
      {
        _text = $"&#{codePoint};";
        _index = 0;
        return true;
      }
    }
  }
}

/// <summary>
/// The answer's UTF-8 back in the page's charset, part by part: a character split between two parts kept for the
/// next, the characters the charset lacks as references (its encoder's fallback), one left unfinished at the end
/// U+FFFD's
/// </summary>
internal sealed class Recoder(Encoding charset)
{
  private readonly Decoder _decoder = Encoding.UTF8.GetDecoder();
  private readonly Encoder _encoder = charset.GetEncoder();

  public byte[] Recode(ReadOnlySpan<byte> part, bool final)
  {
    var chars = new char[_decoder.GetCharCount(part, final)];
    var count = _decoder.GetChars(part, chars, final);
    var text = chars.AsSpan(0, count);
    var bytes = new byte[_encoder.GetByteCount(text, final)];
    _encoder.GetBytes(text, bytes, final);
    return bytes;
  }
}

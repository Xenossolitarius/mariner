using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Primitives;

namespace Mariner.AspNetCore;

/// <summary>
/// The page endpoint's side in the backend: <see cref="RenderAsync"/> takes a page's bytes and its response headers
/// and gives the page back, its <c>ssr</c> islands rendered and the answer's headers applied, or as it was with those
/// islands left to the browser. It never throws.
/// </summary>
public sealed partial class MarinerPages
{
  /// <summary>The request header Mariner in front sends (<c>sail serve --proxy</c>, <c>sail dev --proxy</c>)</summary>
  public const string ProxyHeader = "Mariner-Proxy";

  /// <summary>The response header telling Mariner in front the page base</summary>
  public const string BaseHeader = "Mariner-Base";

  /// <summary>The page headers the answer depends on</summary>
  private static readonly string[] PageHeaders = ["cache-control", "content-security-policy", "vary"];

  /// <summary>The island helper's exact form, which the failure path turns into a client-only island</summary>
  private static readonly byte[] SsrForm = "<mariner-island ssr "u8.ToArray();
  private static readonly byte[] ClientForm = "<mariner-island "u8.ToArray();
  private static readonly byte[] Island = "<mariner-island"u8.ToArray();

  [GeneratedRegex("charset\\s*=\\s*\"?([^\\s;\"]+)", RegexOptions.IgnoreCase)]
  private static partial Regex Charset();

  private readonly MarinerOptions _options;
  private readonly PageClient _client;
  private readonly ILogger _logger;

  public MarinerPages(MarinerOptions options, PageClient? client = null, ILogger? logger = null)
  {
    _options = options;
    _client = client ?? new PageClient(options);
    _logger = logger ?? NullLogger.Instance;
  }

  public MarinerOptions Options => _options;

  /// <summary>Mariner is in front (the request's <c>Mariner-Proxy</c> header, or <c>MARINER_PROXY</c>): it renders the page</summary>
  public bool Proxied(IHeaderDictionary requestHeaders) =>
      _options.Proxy || !string.IsNullOrWhiteSpace(requestHeaders[ProxyHeader].ToString());

  /// <summary>Proxy mode: <c>Mariner-Base</c> on an HTML response, when configured, unless it has one</summary>
  public void ForProxy(IHeaderDictionary responseHeaders)
  {
    var pageBase = _options.Base.Trim();
    if (pageBase.Length > 0 && IsHtml(responseHeaders) && !responseHeaders.ContainsKey(BaseHeader))
    {
      responseHeaders[BaseHeader] = pageBase;
    }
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
  /// The page with its <c>ssr</c> islands rendered: <paramref name="responseHeaders"/> get the answer's
  /// <c>Cache-Control</c>, its <c>Vary</c> names, its cookies and the new <c>Content-Length</c>. On any failure
  /// the page as it was with every <c>&lt;mariner-island ssr </c> a client-only island, and one warning.
  /// </summary>
  public async Task<byte[]> RenderAsync(
      byte[] body,
      IHeaderDictionary responseHeaders,
      string url,
      IHeaderDictionary requestHeaders,
      CancellationToken cancellationToken = default)
  {
    try
    {
      if (body.AsSpan().IndexOf(Island) < 0 && !ContainsIsland(body)) return body;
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
      return Applied(answer, encoding, responseHeaders);
    }
    catch (Exception error)
    {
      // Never take the page down
      _logger.LogWarning("Mariner: the page endpoint failed, the page's islands render in the browser: {Reason}", error.Message);
      return WithoutSsr(body, responseHeaders);
    }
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
  private static Encoding EncodingOf(IHeaderDictionary headers)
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

  private static string? Text(JsonElement island, string name) =>
      island.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

  private static string Described(JsonElement island)
  {
    var name = Text(island, "app") ?? "?";
    if (Text(island, "id") is { Length: > 0 } id) name += $" ({id})";
    return $"{name}: {Text(island, "error")}";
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

using System.Net;
using System.Net.Http.Headers;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace Mariner.AspNetCore;

/// <summary>The call failed: no URL, the network, the timeout, a status other than 200, an answer that is not one</summary>
public sealed class PageEndpointException(string message) : Exception(message);

/// <summary>What the page endpoint answered</summary>
public sealed record PageAnswer(
    string Html,
    string? CacheControl,
    string? Vary,
    IReadOnlyList<string> Cookies,
    IReadOnlyList<JsonElement> Islands,
    bool Rendered)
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
      return new PageAnswer(html.GetString()!, cacheControl, vary, cookies, islands, rendered);
    }
  }

  /// <summary>A field that is there and not null</summary>
  private static bool Present(JsonElement root, string name, out JsonElement value) =>
      root.TryGetProperty(name, out value) && value.ValueKind != JsonValueKind.Null;
}

/// <summary>Posts a page to Mariner's page endpoint (<c>POST /{rootBase}/_mariner/page</c>) with .NET's <see cref="HttpClient"/></summary>
public sealed class PageClient : IDisposable
{
  private static readonly JsonSerializerOptions Payload = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

  private readonly MarinerOptions _options;
  private readonly HttpClient _http;

  public PageClient(MarinerOptions options, HttpMessageHandler? handler = null)
  {
    _options = options;
    _http = new HttpClient(handler ?? new SocketsHttpHandler
    {
      AllowAutoRedirect = false,
      PooledConnectionLifetime = TimeSpan.FromMinutes(2),
      ConnectTimeout = options.Timeout,
    })
    {
      Timeout = System.Threading.Timeout.InfiniteTimeSpan,
    };
  }

  /// <summary>One call, the whole of it within the configured timeout</summary>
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
    request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
    if (!string.IsNullOrEmpty(_options.Secret))
    {
      request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _options.Secret);
    }
    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
    timeout.CancelAfter(_options.Timeout);
    try
    {
      using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseContentRead, timeout.Token);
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
      throw new PageEndpointException($"the page endpoint did not answer ({error.Message})");
    }
  }

  public void Dispose() => _http.Dispose();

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

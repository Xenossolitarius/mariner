using System.Globalization;
using Microsoft.Extensions.Configuration;

namespace Mariner.AspNetCore;

/// <summary>
/// Where the render service is and what goes to it, with the Laravel package's names: <c>MARINER_RENDER_URL</c>
/// (<see cref="Url"/>), <c>MARINER_RENDER_SECRET</c> (<see cref="Secret"/>), <c>MARINER_RENDER_TIMEOUT</c> in seconds
/// (<see cref="Timeout"/>), <c>MARINER_BASE</c> (<see cref="Base"/>), <c>MARINER_STREAM</c> (<see cref="Stream"/>),
/// <c>MARINER_PAGE_FORM</c> (<see cref="Form"/>), <c>MARINER_PROXY</c> (<see cref="Proxy"/>).
/// </summary>
public sealed class MarinerOptions
{
  /// <summary>The request headers sent along with the page by default (Laravel's <c>forward_headers</c>)</summary>
  public static readonly IReadOnlyList<string> DefaultForwardHeaders = ["cookie", "mariner-release", "accept-language", "user-agent"];

  /// <summary>How long the page endpoint has to start answering by default</summary>
  public static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(1.5);

  /// <summary>The page rendered whole, then sent (<see cref="Stream"/>'s default)</summary>
  public const string StreamBuffered = "buffered";

  /// <summary>The page streamed top to bottom, each island in its place once its app's HTML came</summary>
  public const string StreamInOrder = "in-order";

  /// <summary>The page streamed with each island's fallback, then each app's HTML as its render finishes</summary>
  public const string StreamAnyOrder = "any-order";

  /// <summary>
  /// The page endpoint's pipe: the page's bytes as the call's body, the answer the page itself, streamed when asked
  /// (<see cref="Form"/>'s default)
  /// </summary>
  public const string FormPipe = "pipe";

  /// <summary>
  /// The page endpoint's JSON form: the page in a JSON object, the answer one (each island's outcome in it); buffered
  /// only
  /// </summary>
  public const string FormJson = "json";

  private static readonly string[] True = ["1", "true", "on", "yes"];

  /// <summary>
  /// The render endpoint (<c>…/_mariner/render</c>); the page endpoint is its sibling, the trailing <c>/render</c>
  /// replaced with <c>/page</c>. Empty: nothing is rendered on the server, the islands mount in the browser.
  /// </summary>
  public string Url { get; set; } = "";

  /// <summary>Sent as <c>Authorization: Bearer …</c> when set</summary>
  public string Secret { get; set; } = "";

  /// <summary>
  /// The deadline for the answer's first byte (connecting, sending the page, Mariner's headers); none after it: a
  /// streamed page takes as long as its slowest island (Mariner bounds its own renders). The JSON form's: the whole
  /// call.
  /// </summary>
  public TimeSpan Timeout { get; set; } = DefaultTimeout;

  /// <summary>The page base of the apps' routes (Helm's), sent as the call's <c>Mariner-Base</c></summary>
  public string Base { get; set; } = "";

  /// <summary>
  /// How the page comes back: <see cref="StreamBuffered"/>, <see cref="StreamInOrder"/>, <see cref="StreamAnyOrder"/>
  /// (another value as <see cref="StreamMode"/> reads it)
  /// </summary>
  public string Stream { get; set; } = StreamBuffered;

  /// <summary>
  /// The form the calls take: <see cref="FormPipe"/> or <see cref="FormJson"/> (as <see cref="PageForm"/> reads it:
  /// another value is the pipe, with one warning). The JSON form is buffered only: a streamed <see cref="Stream"/> is
  /// not used, with one warning.
  /// </summary>
  public string Form { get; set; } = FormPipe;

  /// <summary>Mariner is in front of every request (<c>sail serve --proxy</c>): it renders the page itself</summary>
  public bool Proxy { get; set; }

  /// <summary>The request headers that go with the page (names in any case)</summary>
  public IList<string> ForwardHeaders { get; set; } = [.. DefaultForwardHeaders];

  /// <summary>The cookies of the forwarded <c>Cookie</c> header; null: all of them</summary>
  public IList<string>? ForwardCookies { get; set; }

  /// <summary>
  /// The page endpoint: <see cref="Url"/>'s trailing <c>/render</c> replaced with <c>/page</c>; null when the URL is
  /// empty or ends otherwise (a failure: the islands mount in the browser).
  /// </summary>
  public string? PageUrl
  {
    get
    {
      var url = Url.Trim().TrimEnd('/');
      return url.EndsWith("/render", StringComparison.Ordinal) ? url[..^"render".Length] + "page" : null;
    }
  }

  /// <summary>The settings in <paramref name="configuration"/> under the environment's names, on top of these</summary>
  public MarinerOptions ReadFrom(IConfiguration configuration)
  {
    var url = configuration["MARINER_RENDER_URL"];
    if (url is not null) Url = url.Trim();
    var secret = configuration["MARINER_RENDER_SECRET"];
    if (secret is not null) Secret = secret.Trim();
    var timeout = configuration["MARINER_RENDER_TIMEOUT"];
    if (timeout is not null) Timeout = Seconds(timeout);
    var pageBase = configuration["MARINER_BASE"];
    if (pageBase is not null) Base = pageBase.Trim();
    var stream = configuration["MARINER_STREAM"];
    if (stream is not null) Stream = StreamMode(stream);
    var form = configuration["MARINER_PAGE_FORM"];
    if (form is not null) Form = form.Trim();
    var proxy = configuration["MARINER_PROXY"];
    if (proxy is not null) Proxy = True.Contains(proxy.Trim().ToLowerInvariant());
    return this;
  }

  /// <summary>The settings the process environment gives</summary>
  public static MarinerOptions FromEnvironment() =>
      new MarinerOptions().ReadFrom(new ConfigurationBuilder().AddEnvironmentVariables().Build());

  /// <summary>
  /// <c>MARINER_STREAM</c> as the Laravel package reads its stream setting: <c>in-order</c> is
  /// <see cref="StreamInOrder"/>; <c>any-order</c>, <c>stream</c> or a true value (<c>1</c>, <c>true</c>, <c>on</c>,
  /// <c>yes</c>) <see cref="StreamAnyOrder"/>; anything else <see cref="StreamBuffered"/>.
  /// </summary>
  public static string StreamMode(string? value)
  {
    var text = (value ?? "").Trim().ToLowerInvariant();
    if (text == StreamInOrder) return StreamInOrder;
    return text == StreamAnyOrder || text == "stream" || True.Contains(text) ? StreamAnyOrder : StreamBuffered;
  }

  /// <summary>
  /// <c>MARINER_PAGE_FORM</c>: <c>json</c> (in any case) is <see cref="FormJson"/>; anything else
  /// <see cref="FormPipe"/>.
  /// </summary>
  public static string PageForm(string? value) =>
      value.AsSpan().Trim().Equals(FormJson, StringComparison.OrdinalIgnoreCase) ? FormJson : FormPipe;

  /// <summary>A form <see cref="PageForm"/> knows: <c>pipe</c>, <c>json</c>, or none (empty)</summary>
  internal static bool KnownForm(string? value)
  {
    var text = value.AsSpan().Trim();
    return text.IsEmpty
        || text.Equals(FormPipe, StringComparison.OrdinalIgnoreCase)
        || text.Equals(FormJson, StringComparison.OrdinalIgnoreCase);
  }

  /// <summary><c>MARINER_RENDER_TIMEOUT</c>'s seconds; empty, not a number or not positive: the default</summary>
  internal static TimeSpan Seconds(string? value) =>
      double.TryParse(value?.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var seconds)
      && seconds > 0
      && double.IsFinite(seconds)
          ? TimeSpan.FromSeconds(seconds)
          : DefaultTimeout;

  /// <summary>The timeout in seconds as the messages write it (<c>1.5</c>)</summary>
  internal string TimeoutText => Timeout.TotalSeconds.ToString("0.###", CultureInfo.InvariantCulture);
}

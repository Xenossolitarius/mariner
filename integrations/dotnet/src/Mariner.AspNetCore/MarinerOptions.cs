using System.Globalization;
using Microsoft.Extensions.Configuration;

namespace Mariner.AspNetCore;

/// <summary>
/// Where the render service is and what goes to it, with the Laravel package's names: <c>MARINER_RENDER_URL</c>
/// (<see cref="Url"/>), <c>MARINER_RENDER_SECRET</c> (<see cref="Secret"/>), <c>MARINER_RENDER_TIMEOUT</c> in seconds
/// (<see cref="Timeout"/>), <c>MARINER_BASE</c> (<see cref="Base"/>), <c>MARINER_PROXY</c> (<see cref="Proxy"/>).
/// </summary>
public sealed class MarinerOptions
{
  /// <summary>The request headers sent along with the page by default (Laravel's <c>forward_headers</c>)</summary>
  public static readonly IReadOnlyList<string> DefaultForwardHeaders = ["cookie", "mariner-release", "accept-language", "user-agent"];

  /// <summary>Seconds the page endpoint has to answer by default</summary>
  public static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(1.5);

  private static readonly string[] True = ["1", "true", "on", "yes"];

  /// <summary>
  /// The render endpoint (<c>…/_mariner/render</c>); the page endpoint is its sibling, the trailing <c>/render</c>
  /// replaced with <c>/page</c>. Empty: nothing is rendered on the server, the islands mount in the browser.
  /// </summary>
  public string Url { get; set; } = "";

  /// <summary>Sent as <c>Authorization: Bearer …</c> when set</summary>
  public string Secret { get; set; } = "";

  /// <summary>How long the page endpoint has to answer, the whole call</summary>
  public TimeSpan Timeout { get; set; } = DefaultTimeout;

  /// <summary>The page base of the apps' routes (Helm's), sent as the call's <c>base</c></summary>
  public string Base { get; set; } = "";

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
    var proxy = configuration["MARINER_PROXY"];
    if (proxy is not null) Proxy = True.Contains(proxy.Trim().ToLowerInvariant());
    return this;
  }

  /// <summary>The settings the process environment gives</summary>
  public static MarinerOptions FromEnvironment() =>
      new MarinerOptions().ReadFrom(new ConfigurationBuilder().AddEnvironmentVariables().Build());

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

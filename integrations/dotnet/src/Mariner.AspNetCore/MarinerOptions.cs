using System.Globalization;
using Microsoft.Extensions.Configuration;

namespace Mariner.AspNetCore;

/// <summary>
/// Where the render service is and what goes to it, with the Laravel package's names: <c>MARINER_RENDER_URL</c>
/// (<see cref="Url"/>), <c>MARINER_RENDER_SOCKET</c> (<see cref="Socket"/>), <c>MARINER_RENDER_SOCKET_BUFFER</c>
/// (<see cref="SocketBuffer"/>), <c>MARINER_RENDER_SECRET</c> (<see cref="Secret"/>), <c>MARINER_RENDER_TIMEOUT</c> in
/// seconds (<see cref="Timeout"/>), <c>MARINER_BASE</c> (<see cref="Base"/>), <c>MARINER_STREAM</c>
/// (<see cref="Stream"/>), <c>MARINER_PAGE_FORM</c> (<see cref="Form"/>), <c>MARINER_PROXY</c> (<see cref="Proxy"/>),
/// <c>MARINER_ISLAND_REDIRECTS</c> (<see cref="IslandRedirects"/>).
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

  /// <summary>
  /// The size a socket connection's buffers are raised to by default (<see cref="SocketBuffer"/>): 128 KiB, TCP's on
  /// macOS
  /// </summary>
  public const int DefaultSocketBuffer = 128 * 1024;

  /// <summary>The smallest size <see cref="SocketBuffer"/> takes</summary>
  public const int MinSocketBuffer = 1024;

  private static readonly string[] True = ["1", "true", "on", "yes"];

  /// <summary>The values of <see cref="SocketBuffer"/> leaving the OS's buffers alone</summary>
  private static readonly string[] Off = ["0", "off", "none", "false", "no"];

  /// <summary>
  /// The render endpoint (<c>…/_mariner/render</c>); the page endpoint is its sibling, the trailing <c>/render</c>
  /// replaced with <c>/page</c>. Empty: nothing is rendered on the server, the islands mount in the browser.
  /// </summary>
  public string Url { get; set; } = "";

  /// <summary>
  /// A Unix domain socket file Mariner listens on (<c>sail serve --render --socket &lt;path&gt;</c>): every call
  /// connects there instead of to the URL's host and port, which still make the Host header, its own kept connections,
  /// no proxy; plain HTTP (an <c>https</c> URL's scheme is not used over it). Empty: TCP to the URL's host and port.
  /// </summary>
  public string Socket { get; set; } = "";

  /// <summary>
  /// The size each new connection over <see cref="Socket"/> raises its receive and send buffers to, before it
  /// connects, where the OS gives less (macOS gives a Unix socket 8 KiB; Linux's larger defaults are never lowered).
  /// Kept as given, read by <see cref="SocketBufferSize"/>: empty the default, 128 KiB; <c>off</c> or <c>0</c> (also
  /// <c>none</c>, <c>false</c>, <c>no</c>; any case) the OS's left alone; a whole number of bytes, or one with
  /// <c>k</c> or <c>m</c> (binary: <c>256k</c>; <c>kb</c>, <c>kib</c>, <c>mb</c>, <c>mib</c> too), 1024 at least;
  /// anything else the default, with one warning. TCP connections are left alone.
  /// </summary>
  public string SocketBuffer { get; set; } = "";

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

  /// <summary>
  /// A page whose island redirected while it rendered is a 302 to where it went, in place of the page (the middleware's
  /// buffered pages only). False, the default: the page goes out and that island's app navigates in the browser.
  /// </summary>
  public bool IslandRedirects { get; set; }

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
    var socket = configuration["MARINER_RENDER_SOCKET"];
    if (socket is not null) Socket = socket.Trim();
    var socketBuffer = configuration["MARINER_RENDER_SOCKET_BUFFER"];
    if (socketBuffer is not null) SocketBuffer = socketBuffer.Trim();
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
    var islandRedirects = configuration["MARINER_ISLAND_REDIRECTS"];
    if (islandRedirects is not null) IslandRedirects = True.Contains(islandRedirects.Trim().ToLowerInvariant());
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

  /// <summary>
  /// <c>MARINER_RENDER_SOCKET_BUFFER</c> in bytes: empty <see cref="DefaultSocketBuffer"/>; <c>0</c>, <c>off</c>,
  /// <c>none</c>, <c>false</c> or <c>no</c> (any case) 0, the OS's buffers left alone; a whole number of bytes, or one
  /// with <c>k</c>, <c>kb</c>, <c>kib</c>, <c>m</c>, <c>mb</c> or <c>mib</c> (any case, binary: <c>128k</c> is
  /// 131072), <see cref="MinSocketBuffer"/> at least; anything else the default (<see cref="KnownSocketBuffer"/>).
  /// </summary>
  public static int SocketBufferSize(string? value) => ParsedSocketBuffer(value) ?? DefaultSocketBuffer;

  /// <summary>A value <see cref="SocketBufferSize"/> reads as written: empty, off or a size</summary>
  internal static bool KnownSocketBuffer(string? value) => ParsedSocketBuffer(value) is not null;

  /// <summary><see cref="SocketBufferSize"/>'s reading; null: not a size</summary>
  private static int? ParsedSocketBuffer(string? value)
  {
    var text = (value ?? "").Trim().ToLowerInvariant();
    if (text.Length == 0) return DefaultSocketBuffer;
    if (Off.Contains(text)) return 0;
    var digits = 0;
    while (digits < text.Length && char.IsAsciiDigit(text[digits])) digits++;
    long unit = text[digits..] switch
    {
      "" => 1,
      "k" or "kb" or "kib" => 1024,
      "m" or "mb" or "mib" => 1024 * 1024,
      _ => 0,
    };
    if (digits == 0 || unit == 0 || !long.TryParse(text.AsSpan(0, digits), NumberStyles.None, CultureInfo.InvariantCulture, out var number))
    {
      return null;
    }
    // At most int.MaxValue: the size a socket option takes
    return number <= int.MaxValue / unit && number * unit >= MinSocketBuffer ? (int)(number * unit) : null;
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

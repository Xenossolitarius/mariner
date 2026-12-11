using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;

namespace Mariner.AspNetCore.Tests;

/// <summary>
/// The fake page endpoint (<c>integrations/fixtures/page-endpoint.mjs</c>), started once for the test run with
/// <see cref="Secret"/>; it exits when its stdin closes (this process went away). A second one on a Unix domain socket
/// (<see cref="SocketPath"/>) when a test asks for it.
/// </summary>
public static partial class PageEndpoint
{
  public const string Secret = "fixture-secret";

  public const string Page =
      "<!doctype html><html><head><title>Shop</title></head><body>"
      + "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\">Loading…</mariner-island>"
      + "</body></html>";

  private static readonly Lazy<string> Started = new(() => Start([]));

  private static readonly Lazy<string> SocketStarted = new(() => Start(["--socket", SocketPath]));

  private static readonly Lazy<string> SocketDirectory = new(MakeSocketDirectory);

  /// <summary>The fake's render URL (its page endpoint is the sibling <c>…/_mariner/page</c>)</summary>
  public static string RenderUrl => Started.Value;

  /// <summary>
  /// The render URL of the fake on <see cref="SocketPath"/> (<c>http://localhost/mariner/_mariner/render</c>: the
  /// host only names the Host header)
  /// </summary>
  public static string SocketRenderUrl => SocketStarted.Value;

  /// <summary>
  /// A directory of its own for the tests' socket files, short (a socket path is 103 bytes at most on macOS), removed
  /// when the run ends
  /// </summary>
  public static string SocketDir => SocketDirectory.Value;

  /// <summary>The socket the second fake listens on (it removes the file when it exits)</summary>
  public static string SocketPath => Path.Combine(SocketDir, "fake.sock");

  /// <summary>Node, from <c>NODE</c> or the <c>PATH</c>; null without it (the fake's tests are skipped)</summary>
  public static string? Node { get; } = FindNode();

  private static string Start(string[] arguments)
  {
    var fixture = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../../fixtures/page-endpoint.mjs"));
    var start = new ProcessStartInfo(Node ?? throw new InvalidOperationException("node is not installed"))
    {
      RedirectStandardInput = true,
      RedirectStandardOutput = true,
      UseShellExecute = false,
    };
    start.ArgumentList.Add(fixture);
    start.ArgumentList.Add("--secret");
    start.ArgumentList.Add(Secret);
    foreach (var argument in arguments) start.ArgumentList.Add(argument);
    var process = Process.Start(start)!;
    var line = process.StandardOutput.ReadLine() ?? "";
    if (!line.StartsWith("ready ", StringComparison.Ordinal))
    {
      throw new InvalidOperationException($"the fake page endpoint did not start: {line}");
    }
    AppDomain.CurrentDomain.ProcessExit += (_, _) =>
    {
      process.StandardInput.Close();
      process.WaitForExit(5000);
    };
    return line["ready ".Length..].Trim();
  }

  private static string MakeSocketDirectory()
  {
    var dir = Directory.CreateTempSubdirectory("mn-").FullName;
    // Room for the longest name the tests use
    if (Encoding.UTF8.GetByteCount(Path.Combine(dir, "refusing-pipe.sock")) > 103)
    {
      Directory.Delete(dir);
      throw new InvalidOperationException($"the temp dir's socket paths are too long ({dir}): set TMPDIR to a shorter dir");
    }
    AppDomain.CurrentDomain.ProcessExit += (_, _) =>
    {
      try
      {
        Directory.Delete(dir, recursive: true);
      }
      catch (IOException)
      {
        // Gone already
      }
    };
    return dir;
  }

  private static string? FindNode()
  {
    var node = Environment.GetEnvironmentVariable("NODE");
    if (!string.IsNullOrEmpty(node)) return node;
    foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
    {
      foreach (var name in new[] { "node", "node.exe" })
      {
        var candidate = Path.Combine(dir, name);
        if (File.Exists(candidate)) return candidate;
      }
    }
    return null;
  }

  [GeneratedRegex("<script type=\"application/json\" id=\"fixture-echo\"[^>]*>(.*?)</script>", RegexOptions.Singleline)]
  private static partial Regex EchoScript();

  /// <summary>What the fake read from the call, from the echo script it put in the page's head</summary>
  public static JsonElement EchoOf(string html)
  {
    var match = EchoScript().Match(html);
    Assert.True(match.Success, "the page has no fixture echo: the fake did not render it");
    return JsonDocument.Parse(match.Groups[1].Value).RootElement.Clone();
  }
}

/// <summary>A test against the fake page endpoint: skipped without Node</summary>
public sealed class FixtureFactAttribute : FactAttribute
{
  public FixtureFactAttribute()
  {
    if (PageEndpoint.Node is null) Skip = "node is not installed: the fake page endpoint needs it";
  }
}

/// <summary>The warnings a test's code logged</summary>
public sealed class Warnings : ILoggerProvider, ILogger
{
  private readonly List<string> _lines = [];

  public IReadOnlyList<string> Lines
  {
    get
    {
      lock (_lines) return [.. _lines];
    }
  }

  public ILogger CreateLogger(string categoryName) => this;

  public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

  public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Warning;

  public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
  {
    if (!IsEnabled(logLevel)) return;
    lock (_lines) _lines.Add(formatter(state, exception));
  }

  public void Dispose() { }
}

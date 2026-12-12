using System.IO.Pipelines;
using Microsoft.AspNetCore.Components.Endpoints;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.AspNetCore.Http.Features;

namespace Mariner.AspNetCore;

/// <summary>
/// Renders a page's <c>ssr</c> islands through Mariner's page endpoint once the app made the page: a 200 HTML response
/// is held (its writes and flushes) until the app is done, then piped through the endpoint, Mariner's answer going
/// out as it arrives (<see cref="MarinerPages.WriteAsync"/>; one that breaks off mid-page aborts the response); in
/// the JSON form (<see cref="MarinerOptions.FormJson"/>) posted, then sent rendered whole
/// (<see cref="MarinerPages.RenderAsync"/>). With <see cref="MarinerOptions.IslandRedirects"/> a page whose island
/// redirected while it rendered is a 302 to where it went (buffered answers only). A response that is not a page, a file
/// (<c>SendFileAsync</c>), a stream (<c>DisableBuffering()</c>, except a Blazor page's <c>[StreamRendering]</c>, which is
/// held whole) or a body past <see cref="MaxHeld"/> goes out as the app writes it. In proxy mode it renders nothing and
/// adds <c>Mariner-Base</c> and <c>Mariner-Island-Redirects</c>.
/// </summary>
public sealed class MarinerMiddleware(RequestDelegate next, MarinerPages pages)
{
  /// <summary>A page held past this many bytes goes out as it is (the page endpoint's own limit)</summary>
  public const int MaxHeld = 8 * 1024 * 1024;

  public async Task InvokeAsync(HttpContext context)
  {
    if (pages.Proxied(context.Request.Headers))
    {
      context.Response.OnStarting(() =>
      {
        pages.ForProxy(context.Response.Headers);
        return Task.CompletedTask;
      });
      await next(context);
      return;
    }
    if (HttpMethods.IsHead(context.Request.Method))
    {
      await next(context);
      return;
    }
    var inner = context.Features.GetRequiredFeature<IHttpResponseBodyFeature>();
    var held = new HeldResponse(context, inner);
    context.Features.Set<IHttpResponseBodyFeature>(held);
    try
    {
      await next(context);
      await held.SettleAsync();
    }
    finally
    {
      // Whatever the app threw, a page it had not sent is dropped (an error handler before this one can answer)
      context.Features.Set(inner);
    }
    if (held.Body is not { } body) return;
    var response = context.Response;
    if (body.Length == 0 || !MarinerPages.IsPage(context.Request.Method, response.StatusCode, response.Headers))
    {
      await held.SendAsync(body, context.RequestAborted);
    }
    else if (pages.Form == MarinerOptions.FormJson)
    {
      // The JSON form: the page rendered whole, then sent as the app's would have been
      var (page, redirected) = await pages.RenderJsonAsync(
          body, response.Headers, context.Request.GetEncodedUrl(), context.Request.Headers, pages.Options.IslandRedirects, context.RequestAborted);
      if (redirected) response.StatusCode = StatusCodes.Status302Found;
      await held.SendAsync(page, context.RequestAborted);
    }
    else
    {
      try
      {
        var redirected = await pages.PipeAsync(
            body, response.Headers, context.Request.GetEncodedUrl(), context.Request.Headers, response.Body, pages.Options.IslandRedirects, context.RequestAborted);
        if (redirected) response.StatusCode = StatusCodes.Status302Found;
      }
      catch (PageEndpointException)
      {
        // The answer broke off after its first part (one warning logged): the response is aborted, as YARP aborts
        // one, so the browser and any cache see it incomplete (what the server's output still held is dropped)
        context.Abort();
        return;
      }
    }
    await held.EndAsync();
  }

  /// <summary>
  /// The response body while the app writes it: held in memory for a page, passed on for anything else. It decides at
  /// the first write, flush or start (the status and the headers are set by then).
  /// </summary>
  private sealed class HeldResponse(HttpContext context, IHttpResponseBodyFeature inner) : IHttpResponseBodyFeature
  {
    private readonly MemoryStream _held = new();
    private HeldStream? _stream;
    private PipeWriter? _writer;
    private bool _decided;
    private bool _passing;
    private bool _streaming;
    private bool _started;
    private bool _completed;

    public Stream Stream => _stream ??= new HeldStream(this);

    public PipeWriter Writer => _writer ??= PipeWriter.Create(Stream, new StreamPipeWriterOptions(leaveOpen: true));

    /// <summary>The held page once the app is done, null when it went out as the app wrote it</summary>
    public byte[]? Body => _passing ? null : _held.ToArray();

    public void DisableBuffering()
    {
      // A Blazor page with [StreamRendering] asks for it: held whole all the same (its updates come later in the
      // same response, Blazor's script applies them where they arrive)
      if (context.GetEndpoint()?.Metadata.GetMetadata<RootComponentMetadata>() is not null) return;
      _streaming = true;
      inner.DisableBuffering();
    }

    public async Task StartAsync(CancellationToken cancellationToken = default)
    {
      if (await PassingAsync(0, cancellationToken)) await inner.StartAsync(cancellationToken);
      else _started = true;
    }

    public async Task SendFileAsync(string path, long offset, long? count, CancellationToken cancellationToken = default)
    {
      if (_writer is not null) await _writer.FlushAsync(cancellationToken);
      await ReleaseAsync(cancellationToken);
      await inner.SendFileAsync(path, offset, count, cancellationToken);
    }

    public async Task CompleteAsync()
    {
      if (_writer is not null) await _writer.FlushAsync();
      if (await PassingAsync(0, default)) await inner.CompleteAsync();
      else _completed = true;
    }

    /// <summary>The writer's last bytes in, once the app is done</summary>
    public async Task SettleAsync()
    {
      if (_writer is not null) await _writer.FlushAsync();
    }

    /// <summary>The held body sent as it is (a start when it is empty and the app asked for one)</summary>
    public async Task SendAsync(byte[] body, CancellationToken cancellationToken)
    {
      if (body.Length > 0) await inner.Stream.WriteAsync(body, cancellationToken);
      else if (_started) await inner.StartAsync(cancellationToken);
    }

    /// <summary>The response completed when the app asked for it meanwhile</summary>
    public async Task EndAsync()
    {
      if (_completed) await inner.CompleteAsync();
    }

    /// <summary>
    /// Whether bytes go on as they come: decided at the first call (a page is held, anything else passes), then a
    /// stream, or a held body that would grow past <see cref="MaxHeld"/>, released and passing from then on.
    /// </summary>
    internal async ValueTask<bool> PassingAsync(int adding, CancellationToken cancellationToken)
    {
      if (!_passing && (!Holds() || _streaming || _held.Length + adding > MaxHeld)) await ReleaseAsync(cancellationToken);
      return _passing;
    }

    internal bool Passing(int adding)
    {
      if (!_passing && (!Holds() || _streaming || _held.Length + adding > MaxHeld))
      {
        _passing = true;
        if (_held.Length > 0) inner.Stream.Write(_held.GetBuffer(), 0, (int)_held.Length);
        _held.SetLength(0);
      }
      return _passing;
    }

    internal void Hold(ReadOnlySpan<byte> bytes) => _held.Write(bytes);

    internal Stream Inner => inner.Stream;

    private bool Holds()
    {
      if (!_decided)
      {
        _decided = true;
        var response = context.Response;
        _passing = !MarinerPages.IsPage(context.Request.Method, response.StatusCode, response.Headers);
      }
      return !_passing;
    }

    private async Task ReleaseAsync(CancellationToken cancellationToken)
    {
      if (_passing) return;
      _decided = true;
      _passing = true;
      if (_held.Length > 0) await inner.Stream.WriteAsync(_held.GetBuffer().AsMemory(0, (int)_held.Length), cancellationToken);
      _held.SetLength(0);
      if (_started) await inner.StartAsync(cancellationToken);
    }
  }

  /// <summary>The app's response stream: each write held or passed on by <see cref="HeldResponse"/></summary>
  private sealed class HeldStream(HeldResponse owner) : Stream
  {
    public override bool CanRead => false;
    public override bool CanSeek => false;
    public override bool CanWrite => true;
    public override long Length => throw new NotSupportedException();

    public override long Position
    {
      get => throw new NotSupportedException();
      set => throw new NotSupportedException();
    }

    public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));

    public override void Write(ReadOnlySpan<byte> buffer)
    {
      if (owner.Passing(buffer.Length)) owner.Inner.Write(buffer);
      else owner.Hold(buffer);
    }

    public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        WriteAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
    {
      if (await owner.PassingAsync(buffer.Length, cancellationToken)) await owner.Inner.WriteAsync(buffer, cancellationToken);
      else owner.Hold(buffer.Span);
    }

    public override void Flush()
    {
      if (owner.Passing(0)) owner.Inner.Flush();
    }

    public override async Task FlushAsync(CancellationToken cancellationToken)
    {
      if (await owner.PassingAsync(0, cancellationToken)) await owner.Inner.FlushAsync(cancellationToken);
    }

    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
  }
}

using System.Text;
using Microsoft.AspNetCore.Http;

namespace Mariner.AspNetCore.Tests;

/// <summary>A test against a real page endpoint (<c>sail dev</c>, <c>sail serve --render</c>): skipped without <c>MARINER_RENDER_URL</c></summary>
public sealed class IntegrationTheoryAttribute : TheoryAttribute
{
  public IntegrationTheoryAttribute()
  {
    if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("MARINER_RENDER_URL"))) Skip = "MARINER_RENDER_URL is not set";
  }
}

/// <summary>
/// <c>MARINER_TEST_APP</c> names an <c>ssr</c> app the endpoint serves (default <c>tides</c>, the playground's); the
/// timeout is 5 s unless <c>MARINER_RENDER_TIMEOUT</c> is set (<c>sail dev</c>'s first render compiles the app); with
/// <c>MARINER_RENDER_SOCKET</c> the calls go over that socket (<c>sail serve --render --socket</c>). The pipe in each
/// mode: the page rendered whole, in order and in any order; the JSON form, rendered whole.
/// </summary>
public class IntegrationTests
{
  [IntegrationTheory]
  [InlineData(MarinerOptions.FormPipe, MarinerOptions.StreamBuffered)]
  [InlineData(MarinerOptions.FormPipe, MarinerOptions.StreamInOrder)]
  [InlineData(MarinerOptions.FormPipe, MarinerOptions.StreamAnyOrder)]
  [InlineData(MarinerOptions.FormJson, MarinerOptions.StreamBuffered)]
  public async Task ThePageEndpointRendersAnIsland(string form, string mode)
  {
    var app = Environment.GetEnvironmentVariable("MARINER_TEST_APP") is { Length: > 0 } name ? name : "tides";
    var page = "<!doctype html><html><head><title>t</title></head><body>"
        + MarinerHtml.Island(app, new { }, "<p>fallback</p>", id: "it-1") + "</body></html>";
    var options = MarinerOptions.FromEnvironment();
    options.Form = form;
    options.Stream = mode;
    if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("MARINER_RENDER_TIMEOUT"))) options.Timeout = TimeSpan.FromSeconds(5);
    var warnings = new Warnings();
    IHeaderDictionary headers = new HeaderDictionary
    {
      ["Content-Type"] = "text/html; charset=utf-8",
      ["Cache-Control"] = "private, max-age=60",
    };
    var body = await new MarinerPages(options, logger: warnings)
        .RenderAsync(Encoding.UTF8.GetBytes(page), headers, "http://localhost/", new HeaderDictionary());
    var html = Encoding.UTF8.GetString(body);
    Assert.Empty(warnings.Lines);
    Assert.Contains($"name=\"{app}\"", html);
    Assert.Contains("id=\"it-1\"", html);
    Assert.EndsWith("</body></html>", html);
    switch (mode)
    {
      case MarinerOptions.StreamBuffered:
        Assert.Contains("<mariner-island ssr ", html);
        Assert.DoesNotContain("<p>fallback</p>", html);
        break;
      case MarinerOptions.StreamInOrder:
        Assert.Contains("<mariner-swap hidden></mariner-swap>", html);
        Assert.Equal("no-store, private", headers.CacheControl);
        break;
      default:
        Assert.Contains("<mariner-island stream ", html);
        Assert.Contains($"<template data-mariner-result=\"{app}\">", html);
        Assert.Equal("no-store, private", headers.CacheControl);
        break;
    }
  }
}

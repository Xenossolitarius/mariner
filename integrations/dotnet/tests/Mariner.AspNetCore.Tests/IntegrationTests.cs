using System.Text.Json;

namespace Mariner.AspNetCore.Tests;

/// <summary>A test against a real page endpoint (<c>sail dev</c>, <c>sail serve --render</c>): skipped without <c>MARINER_RENDER_URL</c></summary>
public sealed class IntegrationFactAttribute : FactAttribute
{
  public IntegrationFactAttribute()
  {
    if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("MARINER_RENDER_URL"))) Skip = "MARINER_RENDER_URL is not set";
  }
}

/// <summary><c>MARINER_TEST_APP</c> names an <c>ssr</c> app the endpoint serves (default <c>tides</c>, the playground's)</summary>
public class IntegrationTests
{
  [IntegrationFact]
  public async Task ThePageEndpointRendersAnIsland()
  {
    var app = Environment.GetEnvironmentVariable("MARINER_TEST_APP") is { Length: > 0 } name ? name : "tides";
    var page = "<!doctype html><html><head><title>t</title></head><body>"
        + MarinerHtml.Island(app, new { }, id: "it-1") + "</body></html>";
    using var client = new PageClient(MarinerOptions.FromEnvironment());
    var answer = await client.PostAsync(new
    {
      html = page,
      request = new { url = "http://localhost/", headers = new Dictionary<string, string>() },
    });
    var island = Assert.Single(answer.Islands);
    Assert.Equal(app, island.GetProperty("app").GetString());
    Assert.True(answer.Rendered);
    Assert.False(island.TryGetProperty("error", out var error), error.ValueKind == JsonValueKind.String ? error.GetString() : null);
    Assert.Contains($"name=\"{app}\"", answer.Html);
  }
}

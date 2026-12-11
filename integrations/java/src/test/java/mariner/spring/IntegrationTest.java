package mariner.spring;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Against a real page endpoint ({@code sail dev}, {@code sail serve --render}): skipped unless MARINER_RENDER_URL is
 * set. MARINER_TEST_APP names an {@code ssr} app it serves (default {@code tides}, the playground's). The pipe in each
 * mode (the page rendered whole, in order and in any order), then the JSON form (buffered). With MARINER_RENDER_SOCKET
 * ({@code sail serve --render --socket}) every call goes over that socket
 */
@EnabledIfEnvironmentVariable(named = "MARINER_RENDER_URL", matches = ".+")
class IntegrationTest {

  @ParameterizedTest
  @ValueSource(strings = {MarinerConfig.STREAM_BUFFERED, MarinerConfig.STREAM_IN_ORDER, MarinerConfig.STREAM_ANY_ORDER})
  void thePageEndpointRendersAnIsland(String mode) {
    String app = System.getenv().getOrDefault("MARINER_TEST_APP", "tides");
    String page =
        "<!doctype html><html><head><title>t</title></head><body>"
            + IslandTag.island(app, Map.of(), IslandOptions.defaults().withId("it-1").withFallback("Loading"))
            + "</body></html>";
    MarinerConfig config = MarinerConfig.fromEnv().withForm(MarinerConfig.FORM_PIPE).withStream(mode);
    String timeout = System.getenv("MARINER_RENDER_TIMEOUT");
    if (timeout == null || timeout.isBlank()) {
      // sail dev's first render of an app can take seconds
      config = config.withTimeout(5);
    }
    List<String> warnings = new ArrayList<>();
    MarinerPages pages = new MarinerPages(config, new PageClient(config), warnings::add);
    Map<String, String> headers =
        Map.of("content-type", "text/html; charset=utf-8", "cache-control", "private, max-age=60");
    Function<String, String> header = name -> headers.get(name.toLowerCase(Locale.ROOT));
    PageResult result = pages.render(page.getBytes(StandardCharsets.UTF_8), header, "http://localhost/", Map.of());
    String html = new String(result.body(), StandardCharsets.UTF_8);
    assertThat(warnings).isEmpty();
    assertThat(html).contains("name=\"" + app + "\"").contains("id=\"it-1\"").endsWith("</body></html>");
    switch (mode) {
      case MarinerConfig.STREAM_BUFFERED -> assertThat(html)
          .contains("<mariner-island ssr ")
          .doesNotContain(">Loading</mariner-island>");
      case MarinerConfig.STREAM_IN_ORDER -> {
        assertThat(html).contains("<mariner-swap hidden></mariner-swap>");
        assertThat(result.cacheControl()).isEqualTo("no-store, private");
      }
      default -> {
        assertThat(html).contains("<mariner-island stream ").contains("<template data-mariner-result=\"" + app + "\">");
        assertThat(result.cacheControl()).isEqualTo("no-store, private");
      }
    }
  }

  /** The JSON form ({@code form} json): buffered */
  @Test
  void theJsonFormRendersAnIsland() {
    String app = System.getenv().getOrDefault("MARINER_TEST_APP", "tides");
    String page =
        "<!doctype html><html><head><title>t</title></head><body>"
            + IslandTag.island(app, Map.of(), IslandOptions.defaults().withId("it-1").withFallback("Loading"))
            + "</body></html>";
    MarinerConfig config =
        MarinerConfig.fromEnv().withForm(MarinerConfig.FORM_JSON).withStream(MarinerConfig.STREAM_BUFFERED);
    String timeout = System.getenv("MARINER_RENDER_TIMEOUT");
    if (timeout == null || timeout.isBlank()) {
      // sail dev's first render of an app can take seconds
      config = config.withTimeout(5);
    }
    List<String> warnings = new ArrayList<>();
    MarinerPages pages = new MarinerPages(config, new PageClient(config), warnings::add);
    Map<String, String> headers =
        Map.of("content-type", "text/html; charset=utf-8", "cache-control", "private, max-age=60");
    Function<String, String> header = name -> headers.get(name.toLowerCase(Locale.ROOT));
    PageResult result = pages.render(page.getBytes(StandardCharsets.UTF_8), header, "http://localhost/", Map.of());
    String html = new String(result.body(), StandardCharsets.UTF_8);
    assertThat(warnings).isEmpty();
    assertThat(html)
        .contains("name=\"" + app + "\"")
        .contains("id=\"it-1\"")
        .contains("<mariner-island ssr ")
        .doesNotContain(">Loading</mariner-island>")
        .endsWith("</body></html>");
  }
}

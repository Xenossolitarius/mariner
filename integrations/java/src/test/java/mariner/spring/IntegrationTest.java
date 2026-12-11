package mariner.spring;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/**
 * Against a real page endpoint ({@code sail dev}, {@code sail serve --render}): skipped unless MARINER_RENDER_URL is
 * set. MARINER_TEST_APP names an {@code ssr} app it serves (default {@code tides}, the playground's)
 */
@EnabledIfEnvironmentVariable(named = "MARINER_RENDER_URL", matches = ".+")
class IntegrationTest {

  @Test
  void thePageEndpointRendersAnIsland() throws Exception {
    String app = System.getenv().getOrDefault("MARINER_TEST_APP", "tides");
    String page =
        "<!doctype html><html><head><title>t</title></head><body>"
            + IslandTag.island(app, Map.of(), IslandOptions.defaults().withId("it-1"))
            + "</body></html>";
    PageAnswer answer =
        new PageClient(MarinerConfig.fromEnv())
            .post(Map.of("html", page, "request", Map.of("url", "http://localhost/", "headers", Map.of())));
    assertThat(answer.islands()).isNotEmpty();
    assertThat(answer.islands().get(0).get("app")).isEqualTo(app);
    assertThat(answer.islands().get(0).get("error")).isNull();
    assertThat(answer.rendered()).isTrue();
    assertThat(answer.html()).contains("name=\"" + app + "\"");
  }
}

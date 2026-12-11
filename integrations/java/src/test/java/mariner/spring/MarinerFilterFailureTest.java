package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import mariner.spring.app.TestApp;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/** A wrong secret: the page as it was, its islands left to the browser, one warning */
@SpringBootTest(classes = TestApp.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(MarinerFilterFailureTest.Warnings.class)
class MarinerFilterFailureTest {

  static final List<String> WARNINGS = new CopyOnWriteArrayList<>();

  @TestConfiguration
  static class Warnings {
    @Bean
    MarinerPages marinerPages(MarinerProperties properties) {
      MarinerConfig config = properties.toConfig();
      return new MarinerPages(config, new PageClient(config), WARNINGS::add);
    }
  }

  @BeforeAll
  static void endpoint() {
    PageEndpointFixture.renderUrl();
  }

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("mariner.render.url", PageEndpointFixture::renderUrl);
    registry.add("mariner.render.secret", () -> SECRET + "-wrong");
  }

  @Value("${local.server.port}")
  int port;

  @Test
  void theIslandsMountInTheBrowser() throws Exception {
    HttpResponse<String> response =
        HttpClient.newHttpClient()
            .send(
                HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/page")).build(),
                HttpResponse.BodyHandlers.ofString());
    assertThat(response.statusCode()).isEqualTo(200);
    assertThat(response.body()).contains("<mariner-island name=\"cart\"").doesNotContain("<mariner-island ssr");
    assertThat(response.headers().firstValueAsLong("Content-Length"))
        .hasValue(response.body().getBytes(StandardCharsets.UTF_8).length);
    assertThat(WARNINGS).hasSize(1);
    assertThat(WARNINGS.get(0)).contains("answered 401");
  }
}

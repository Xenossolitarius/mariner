package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static mariner.spring.PageEndpointFixture.echoOf;
import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import mariner.spring.app.TestApp;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * The filter with {@code mariner.page.form=json} (the page endpoint's JSON form) in a Spring Boot app, over HTTP;
 * {@code mariner.stream=in-order} too, which the JSON form ignores (buffered only)
 */
@SpringBootTest(classes = TestApp.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(MarinerFilterJsonTest.Warnings.class)
class MarinerFilterJsonTest {

  static final List<String> WARNINGS = new CopyOnWriteArrayList<>();

  /** The warnings of the start-up, as the core was made */
  static final List<String> STARTUP = new CopyOnWriteArrayList<>();

  @TestConfiguration
  static class Warnings {
    @Bean
    MarinerPages marinerPages(MarinerProperties properties) {
      MarinerConfig config = properties.toConfig();
      MarinerPages pages = new MarinerPages(config, new PageClient(config), WARNINGS::add);
      STARTUP.addAll(WARNINGS);
      WARNINGS.clear();
      return pages;
    }
  }

  @BeforeAll
  static void endpoint() {
    PageEndpointFixture.renderUrl();
  }

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("mariner.render.url", PageEndpointFixture::renderUrl);
    registry.add("mariner.render.secret", () -> SECRET);
    registry.add("mariner.base", () -> "/shop");
    registry.add("mariner.page.form", () -> "json");
    registry.add("mariner.stream", () -> "in-order");
  }

  @Value("${local.server.port}")
  int port;

  final HttpClient http = HttpClient.newHttpClient();

  @BeforeEach
  void clear() {
    WARNINGS.clear();
  }

  HttpResponse<String> send(String method, String path, String... headers) throws Exception {
    HttpRequest.Builder request =
        HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
            .method(method, HttpRequest.BodyPublishers.noBody());
    if (headers.length > 0) {
      request.headers(headers);
    }
    return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
  }

  @Test
  void theJsonFormIsBufferedOnly() {
    assertThat(STARTUP).containsExactly("Mariner: the JSON form is buffered only; MARINER_STREAM=in-order is ignored");
  }

  @Test
  @SuppressWarnings("unchecked")
  void aThymeleafPageIsRendered() throws Exception {
    HttpResponse<String> response = send("GET", "/page?x=1", "Cookie", "session=1", "Accept-Language", "hr");
    assertThat(response.statusCode()).isEqualTo(200);
    String html = response.body();
    assertThat(html)
        .contains(
            "<fixture-render app=\"cart\">{&quot;title&quot;:&quot;Fish &amp; &lt;Chips&gt; é&quot;}</fixture-render>");
    assertThat(html).contains("<mariner-island name=\"note\"><p>Loading…</p></mariner-island>");
    assertThat(html).contains("id=\"cart-1\" class=\"wide\" hidden");
    Map<String, Object> echo = echoOf(html);
    assertThat(echo.get("islands"))
        .isEqualTo(List.of(Map.of("app", "cart", "id", "cart-1", "props", Map.of("title", "Fish & <Chips> é"))));
    assertThat(echo.get("cargo")).isEqualTo(Map.of("cart", Map.of("tip", "</script>")));
    Map<String, Object> request = (Map<String, Object>) echo.get("request");
    assertThat(request.get("url")).isEqualTo("http://localhost:" + port + "/page?x=1");
    assertThat(((Map<String, Object>) request.get("headers")).get("cookie")).isEqualTo("session=1");
    assertThat(echo.get("base")).isEqualTo("/shop");
    // The JSON form: no mode sent
    assertThat(echo).doesNotContainKey("stream");
    assertThat(response.headers().firstValue("Cache-Control")).hasValue("no-store, private");
    assertThat(response.headers().allValues("Vary")).contains("Cookie");
    assertThat(response.headers().allValues("Set-Cookie"))
        .containsExactly("theme=dark; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly");
    // Buffered, whatever mariner.stream says: the page whole, its length
    assertThat(response.headers().firstValue("X-Accel-Buffering")).isEmpty();
    assertThat(response.headers().firstValueAsLong("Content-Length"))
        .hasValue(html.getBytes(StandardCharsets.UTF_8).length);
    assertThat(WARNINGS).isEmpty();
  }

  @Test
  void aResponseBodyPageIsRendered() throws Exception {
    assertThat(send("GET", "/raw").body()).contains("<fixture-render app=\"cart\">");
  }

  @Test
  void whatIsNotAPagePasses() throws Exception {
    assertThat(send("GET", "/stream").body()).contains(MarinerFilterTest.TestApp_ISLAND);
    HttpResponse<String> missing = send("GET", "/missing");
    assertThat(missing.statusCode()).isEqualTo(404);
    assertThat(missing.body()).isEqualTo(MarinerFilterTest.TestApp_ISLAND);
    assertThat(send("GET", "/data").body()).contains("<mariner-island ssr name=");
    assertThat(send("GET", "/static-page.html").body()).contains(MarinerFilterTest.TestApp_ISLAND);
    HttpResponse<String> head = send("HEAD", "/page");
    assertThat(head.headers().allValues("Set-Cookie")).containsExactly("theme=dark; Path=/");
    assertThat(WARNINGS).isEmpty();
  }

  @Test
  void proxyModeAddsTheBaseAndCallsNothing() throws Exception {
    HttpResponse<String> response = send("GET", "/page", "Mariner-Proxy", "1");
    assertThat(response.body()).contains("<mariner-island ssr name=\"cart\"").doesNotContain("fixture-echo");
    assertThat(response.headers().firstValue("Mariner-Base")).hasValue("/shop");
    assertThat(response.headers().firstValue("Mariner-Island-Redirects")).isEmpty();
  }

  @Test
  void aFailureLeavesTheIslandsToTheBrowser() throws Exception {
    HttpResponse<String> response = send("GET", "/failing");
    assertThat(response.statusCode()).isEqualTo(200);
    assertThat(response.body()).contains("<mariner-island name=\"cart\"").doesNotContain("<mariner-island ssr");
    assertThat(response.headers().firstValueAsLong("Content-Length"))
        .hasValue(response.body().getBytes(StandardCharsets.UTF_8).length);
    assertThat(response.headers().allValues("Set-Cookie")).isEmpty();
    assertThat(WARNINGS).hasSize(1);
    assertThat(WARNINGS.get(0))
        .isEqualTo(
            "Mariner: the page endpoint failed, the page's islands render in the browser: "
                + "the page endpoint answered 500: fixture: status 500");
  }
}

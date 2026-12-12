package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static mariner.spring.PageEndpointFixture.echoOf;
import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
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

/** The filter and the dialect in a Spring Boot app, over HTTP */
@SpringBootTest(classes = TestApp.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(MarinerFilterTest.Warnings.class)
class MarinerFilterTest {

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
    registry.add("mariner.render.secret", () -> SECRET);
    registry.add("mariner.base", () -> "/shop");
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

  /** What a visitor read: the body as far as it came, the error that ended it (null: a whole response), when */
  record Visit(HttpHeaders headers, String body, IOException error, long firstMillis, long endMillis) {}

  /** A GET read as it arrives */
  static Visit visit(int port, String path) throws Exception {
    long start = System.nanoTime();
    HttpResponse<InputStream> response =
        HttpClient.newHttpClient()
            .send(
                HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).build(),
                HttpResponse.BodyHandlers.ofInputStream());
    ByteArrayOutputStream body = new ByteArrayOutputStream();
    long first = -1;
    IOException error = null;
    try (InputStream in = response.body()) {
      byte[] buffer = new byte[8192];
      for (int read; (read = in.read(buffer)) >= 0; ) {
        if (first < 0) {
          first = (System.nanoTime() - start) / 1_000_000;
        }
        body.write(buffer, 0, read);
      }
    } catch (IOException failure) {
      error = failure;
    }
    long end = (System.nanoTime() - start) / 1_000_000;
    return new Visit(response.headers(), body.toString(StandardCharsets.UTF_8), error, first, end);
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
    assertThat(echo.get("stream")).isEqualTo("buffered");
    assertThat(response.headers().firstValue("Cache-Control")).hasValue("no-store, private");
    assertThat(response.headers().allValues("Vary")).contains("Cookie");
    assertThat(response.headers().allValues("Set-Cookie"))
        .containsExactly("theme=dark; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly");
    assertThat(response.headers().firstValue("X-Accel-Buffering")).isEmpty();
    // Buffered: the answer's length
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
    assertThat(send("GET", "/stream").body()).contains(TestApp_ISLAND);
    HttpResponse<String> missing = send("GET", "/missing");
    assertThat(missing.statusCode()).isEqualTo(404);
    assertThat(missing.body()).isEqualTo(TestApp_ISLAND);
    assertThat(send("GET", "/data").body()).contains("<mariner-island ssr name=");
    assertThat(send("GET", "/static-page.html").body()).contains(TestApp_ISLAND);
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
  void anAnswerThatBreaksOffAbortsTheResponse() throws Exception {
    Visit visit = visit(port, "/cut");
    // Cut short, and the visitor told so: the connection ends before the page does
    assertThat(visit.error()).as("the response ended as a whole page: %s", visit.body()).isNotNull();
    assertThat(visit.body()).startsWith("<!doctype html>").contains("fixture-echo").doesNotContain("<mariner-island");
    assertThat(WARNINGS).hasSize(1);
    assertThat(WARNINGS.get(0)).startsWith("Mariner: the page endpoint's answer broke off, the page is cut short: ");
  }

  static final String TestApp_ISLAND = "<mariner-island ssr name=\"cart\"></mariner-island>";
}

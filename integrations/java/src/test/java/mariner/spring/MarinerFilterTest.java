package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static mariner.spring.PageEndpointFixture.echoOf;
import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import mariner.spring.app.TestApp;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/** The filter and the dialect in a Spring Boot app, over HTTP */
@SpringBootTest(classes = TestApp.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class MarinerFilterTest {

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
    assertThat(response.headers().firstValue("Cache-Control")).hasValue("no-store, private");
    assertThat(response.headers().allValues("Vary")).contains("Cookie");
    assertThat(response.headers().allValues("Set-Cookie"))
        .containsExactly("mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly");
    assertThat(response.headers().firstValueAsLong("Content-Length"))
        .hasValue(html.getBytes(java.nio.charset.StandardCharsets.UTF_8).length);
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
    assertThat(head.headers().firstValue("Set-Cookie")).isEmpty();
  }

  @Test
  void proxyModeAddsTheBaseAndCallsNothing() throws Exception {
    HttpResponse<String> response = send("GET", "/page", "Mariner-Proxy", "1");
    assertThat(response.body()).contains("<mariner-island ssr name=\"cart\"").doesNotContain("fixture-echo");
    assertThat(response.headers().firstValue("Mariner-Base")).hasValue("/shop");
  }

  static final String TestApp_ISLAND = "<mariner-island ssr name=\"cart\"></mariner-island>";
}

package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static mariner.spring.PageEndpointFixture.echoOf;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import mariner.spring.MarinerFilterTest.Visit;
import mariner.spring.app.TestApp;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * The filter calling over a Unix domain socket ({@code mariner.render.socket}, with {@code mariner.stream=in-order}):
 * the auto-configuration's own {@link MarinerPages}, on Tomcat
 */
@SpringBootTest(classes = TestApp.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class MarinerFilterSocketTest {

  @BeforeAll
  static void endpoint() {
    PageEndpointFixture.socket();
  }

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("mariner.render.url", () -> PageEndpointFixture.socket().url());
    registry.add("mariner.render.socket", () -> PageEndpointFixture.socket().path());
    registry.add("mariner.render.secret", () -> SECRET);
    registry.add("mariner.stream", () -> "in-order");
  }

  @Value("${local.server.port}")
  int port;

  @Autowired MarinerPages pages;

  @Test
  @SuppressWarnings("unchecked")
  void aPageRenderedOverTheSocket() throws Exception {
    assertThat(pages.config().socket()).isEqualTo(PageEndpointFixture.socket().path());
    Visit visit = MarinerFilterTest.visit(port, "/page");
    assertThat(visit.error()).isNull();
    assertThat(visit.body())
        .contains("<mariner-island ssr name=\"cart\"")
        .contains("<fixture-render app=\"cart\">")
        .endsWith("</html>\n");
    Map<String, Object> echo = echoOf(visit.body());
    assertThat(echo.get("stream")).isEqualTo("in-order");
    assertThat(((Map<String, Object>) echo.get("socket")).get("host")).isEqualTo("localhost");
    assertThat(visit.headers().firstValue("Content-Length")).isEmpty();
    assertThat(visit.headers().firstValue("X-Accel-Buffering")).hasValue("no");
    assertThat(visit.headers().allValues("Set-Cookie"))
        .containsExactly("theme=dark; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly");
  }
}

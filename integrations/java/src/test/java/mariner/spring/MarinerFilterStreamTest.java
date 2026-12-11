package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import mariner.spring.MarinerFilterTest.Visit;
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

/** The filter with {@code mariner.stream=in-order}, on Tomcat, the visitor reading as it arrives */
@SpringBootTest(classes = TestApp.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(MarinerFilterStreamTest.Warnings.class)
class MarinerFilterStreamTest {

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
    registry.add("mariner.stream", () -> "in-order");
  }

  @Value("${local.server.port}")
  int port;

  @BeforeEach
  void clear() {
    WARNINGS.clear();
  }

  @Test
  void aStreamedAnswerGoesOutAsItArrives() throws Exception {
    // The app warmed (its first request initializes the dispatcher)
    MarinerFilterTest.visit(port, "/raw");
    WARNINGS.clear();
    Visit visit = MarinerFilterTest.visit(port, "/paused");
    assertThat(visit.error()).isNull();
    // The page's first part before the fake's 600 ms pause ended, the rest after it
    assertThat(visit.firstMillis()).isLessThan(450);
    assertThat(visit.endMillis()).isGreaterThanOrEqualTo(600);
    assertThat(visit.body())
        .contains("<fixture-render app=\"cart\">{}</fixture-render>")
        .endsWith("</body></html>");
    assertThat(PageEndpointFixture.echoOf(visit.body()).get("stream")).isEqualTo("in-order");
    assertThat(visit.headers().firstValue("Content-Length")).isEmpty();
    assertThat(visit.headers().firstValue("Cache-Control")).hasValue("no-store, private");
    assertThat(visit.headers().firstValue("X-Accel-Buffering")).hasValue("no");
    assertThat(visit.headers().allValues("Set-Cookie"))
        .containsExactly("theme=dark; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly");
    assertThat(WARNINGS).isEmpty();
  }

  @Test
  void anAnswerThatBreaksOffAbortsTheResponse() throws Exception {
    Visit visit = MarinerFilterTest.visit(port, "/cut");
    // Cut short, and the visitor told so: no end chunk, the connection closed
    assertThat(visit.error()).as("the response ended as a whole page: %s", visit.body()).isNotNull();
    assertThat(visit.body()).startsWith("<!doctype html>").contains("fixture-echo").doesNotContain("<mariner-island");
    assertThat(WARNINGS).hasSize(1);
    assertThat(WARNINGS.get(0)).startsWith("Mariner: the page endpoint's answer broke off, the page is cut short: ");
  }
}

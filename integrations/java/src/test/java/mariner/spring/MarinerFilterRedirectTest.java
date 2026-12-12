package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import mariner.spring.app.TestApp;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** The filter with {@code mariner.island-redirects}, on Tomcat: an island's redirect is the page's, in both forms */
class MarinerFilterRedirectTest {

  static final List<String> WARNINGS = new CopyOnWriteArrayList<>();

  @Configuration(proxyBeanMethods = false)
  static class Warnings {
    @Bean
    MarinerPages marinerPages(MarinerProperties properties) {
      MarinerConfig config = properties.toConfig();
      return new MarinerPages(config, new PageClient(config), WARNINGS::add);
    }
  }

  static HttpResponse<String> get(ConfigurableApplicationContext app, String path, String... headers) throws Exception {
    String port = app.getEnvironment().getProperty("local.server.port");
    HttpRequest.Builder request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path));
    if (headers.length > 0) {
      request.headers(headers);
    }
    return HttpClient.newHttpClient().send(request.build(), HttpResponse.BodyHandlers.ofString());
  }

  @ParameterizedTest
  @ValueSource(strings = {MarinerConfig.FORM_PIPE, MarinerConfig.FORM_JSON})
  void anIslandsRedirectIsThePages(String form) throws Exception {
    WARNINGS.clear();
    try (ConfigurableApplicationContext app =
        new SpringApplicationBuilder(TestApp.class, Warnings.class)
            .run(
                "--server.port=0",
                "--mariner.render.url=" + PageEndpointFixture.renderUrl(),
                "--mariner.render.secret=" + SECRET,
                "--mariner.page.form=" + form,
                "--mariner.island-redirects=true")) {
      HttpResponse<String> response = get(app, "/redirecting");
      assertThat(response.statusCode()).isEqualTo(302);
      // As Mariner gave it, not made absolute
      assertThat(response.headers().allValues("Location")).containsExactly("/login?next=1");
      assertThat(response.headers().allValues("Cache-Control")).containsExactly("no-store");
      assertThat(response.headers().allValues("Set-Cookie"))
          .containsExactly("theme=dark; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly");
      assertThat(response.headers().firstValue("X-Own")).hasValue("kept");
      assertThat(response.headers().map())
          .doesNotContainKeys("Content-Disposition", "Content-Language", "Content-Type", "ETag", "Last-Modified");
      assertThat(response.headers().firstValue("Content-Length")).hasValue("0");
      assertThat(response.body()).isEmpty();
      // A page whose islands render is the page
      assertThat(get(app, "/raw").body()).contains("<fixture-render app=\"cart\">");
      // Mariner in front: told, on an HTML page
      HttpResponse<String> proxied = get(app, "/redirecting", "Mariner-Proxy", "1");
      assertThat(proxied.statusCode()).isEqualTo(200);
      assertThat(proxied.body()).contains("<mariner-island ssr name=\"redirect-login\"");
      assertThat(proxied.headers().allValues("Mariner-Island-Redirects")).containsExactly("1");
      assertThat(get(app, "/data", "Mariner-Proxy", "1").headers().firstValue("Mariner-Island-Redirects")).isEmpty();
      assertThat(WARNINGS).isEmpty();
    }
  }
}

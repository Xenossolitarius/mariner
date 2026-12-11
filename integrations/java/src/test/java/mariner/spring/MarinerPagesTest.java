package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static mariner.spring.PageEndpointFixture.echoOf;
import static mariner.spring.PageEndpointFixture.renderUrl;
import static org.assertj.core.api.Assertions.assertThat;

import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.api.Test;

/** The core the filter uses, against the fake page endpoint */
class MarinerPagesTest {

  static final String URL = "https://shop.example/product/1?color=red";
  static final String PAGE =
      "<!doctype html><html><head><title>Shop</title></head><body>"
          + "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\">Loading…</mariner-island>"
          + "</body></html>";
  static final Map<String, String> REQUEST =
      Map.of(
          "cookie", "session=abc; mariner_release=cart@v2; theme=dark",
          "accept-language", "hr, en;q=0.8",
          "user-agent", "junit",
          "mariner-release", "cart@v2",
          "x-private", "not forwarded");

  final List<String> warnings = new ArrayList<>();

  MarinerPages pages(MarinerConfig config) {
    return new MarinerPages(config, new PageClient(config), warnings::add);
  }

  MarinerConfig config() {
    return MarinerConfig.defaults().withUrl(renderUrl()).withSecret(SECRET);
  }

  static Function<String, String> headers(String... namesAndValues) {
    Map<String, String> map = new LinkedHashMap<>();
    for (int i = 0; i < namesAndValues.length; i += 2) {
      map.put(namesAndValues[i].toLowerCase(Locale.ROOT), namesAndValues[i + 1]);
    }
    return name -> map.get(name.toLowerCase(Locale.ROOT));
  }

  static final Function<String, String> PAGE_HEADERS =
      headers("Content-Type", "text/html; charset=utf-8", "Cache-Control", "private, max-age=60", "Vary", "Accept-Encoding");

  @Test
  void theAnswerIsApplied() {
    PageResult result = pages(config()).render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    String html = new String(result.body(), StandardCharsets.UTF_8);
    assertThat(html)
        .contains(
            "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\" src=\"/fixture/cart/navigator.js\">",
            "<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>");
    assertThat(html.indexOf("data-mariner-css=\"cart\"")).isLessThan(html.indexOf("</head>"));
    assertThat(result.cacheControl()).isEqualTo("no-store, private");
    assertThat(result.vary()).isEqualTo("Accept-Encoding, Cookie");
    assertThat(result.cookies()).containsExactly("mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly");
    assertThat(result.changed()).isTrue();
    assertThat(warnings).isEmpty();
  }

  @Test
  @SuppressWarnings("unchecked")
  void whatTheCallSends() {
    Map<String, String> request = new LinkedHashMap<>(REQUEST);
    request.put("cookie", REQUEST.get("cookie") + "; mariner_seed=s1");
    Function<String, String> page =
        headers(
            "Content-Type", "text/html",
            "Cache-Control", "private, max-age=60",
            "Vary", "Accept-Encoding",
            "Content-Security-Policy", "script-src 'nonce-r4nd0m' 'strict-dynamic'");
    PageResult result =
        pages(config().withBase("/shop")).render(PAGE.getBytes(StandardCharsets.UTF_8), page, URL, request);
    String html = new String(result.body(), StandardCharsets.UTF_8);
    Map<String, Object> echo = echoOf(html);
    Map<String, Object> sent = (Map<String, Object>) echo.get("request");
    assertThat(sent.get("url")).isEqualTo(URL);
    assertThat((Map<String, Object>) sent.get("headers"))
        .containsExactlyInAnyOrderEntriesOf(
            Map.of(
                "cookie", "session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1",
                "mariner-release", "cart@v2",
                "accept-language", "hr, en;q=0.8",
                "user-agent", "junit"));
    assertThat(echo.get("headers"))
        .isEqualTo(
            Map.of(
                "cache-control", "private, max-age=60",
                "content-security-policy", "script-src 'nonce-r4nd0m' 'strict-dynamic'",
                "vary", "Accept-Encoding"));
    assertThat(echo.get("base")).isEqualTo("/shop");
    assertThat(echo.get("authorization")).isEqualTo("Bearer " + SECRET);
    assertThat(html).contains("id=\"fixture-echo\" nonce=\"r4nd0m\"");
    assertThat(result.cacheControl()).isEqualTo("no-cache, private");
    assertThat(result.cookies()).isEmpty();
  }

  @Test
  @SuppressWarnings("unchecked")
  void forwardedHeadersAndCookiesAreConfigurable() {
    MarinerConfig config =
        config().withForwardHeaders(List.of("Cookie", "x-private")).withForwardCookies(List.of("mariner_release"));
    PageResult result = pages(config).render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    Map<String, Object> sent = (Map<String, Object>) echoOf(new String(result.body(), StandardCharsets.UTF_8)).get("request");
    assertThat(sent.get("headers")).isEqualTo(Map.of("cookie", "mariner_release=cart@v2", "x-private", "not forwarded"));
  }

  @Test
  void propsAndCargoReadBackAsWritten() {
    Map<String, Object> props = new LinkedHashMap<>(IslandTagTest.TRICKY);
    Map<String, Object> cargo = Map.of("note", "</script><!--", "line", " ", "text", "ñ");
    String page =
        "<html><head></head><body>"
            + IslandTag.island("cart", props, IslandOptions.defaults().withFallback("<p>…</p>").withId("cart-1"))
            + IslandTag.cargo("cart", cargo)
            + "</body></html>";
    PageResult result = pages(config()).render(page.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, Map.of());
    Map<String, Object> echo = echoOf(new String(result.body(), StandardCharsets.UTF_8));
    assertThat(echo.get("islands")).isEqualTo(List.of(Map.of("app", "cart", "id", "cart-1", "props", props)));
    assertThat(echo.get("cargo")).isEqualTo(Map.of("cart", cargo));
  }

  @Test
  void anIslandThatFailsIsLoggedOnce() {
    String page =
        "<html><head></head><body>"
            + IslandTag.island("broken-cart", null, IslandOptions.defaults().withFallback("fb"))
            + IslandTag.island("cart")
            + "</body></html>";
    PageResult result = pages(config()).render(page.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, Map.of());
    assertThat(new String(result.body(), StandardCharsets.UTF_8))
        .contains("<mariner-island name=\"broken-cart\">fb</mariner-island>");
    assertThat(warnings).containsExactly("Mariner: islands left to the browser: broken-cart: fixture: broken-cart failed");
  }

  @Test
  void aPageWithNoIslandIsNotSent() {
    MarinerConfig config = MarinerConfig.defaults().withUrl("http://127.0.0.1:1/_mariner/render");
    byte[] page = "<html><body><p>No islands</p></body></html>".getBytes(StandardCharsets.UTF_8);
    PageResult result = pages(config).render(page, PAGE_HEADERS, URL, Map.of());
    assertThat(result.body()).isSameAs(page);
    assertThat(result.changed()).isFalse();
    assertThat(warnings).isEmpty();
  }

  @Test
  void clientOnlyIslandsComeBackAsSent() {
    byte[] page =
        ("<html><body>" + IslandTag.island("cart", null, IslandOptions.defaults().withSsr(false)) + "</body></html>")
            .getBytes(StandardCharsets.UTF_8);
    PageResult result = pages(config()).render(page, PAGE_HEADERS, URL, Map.of());
    assertThat(result.body()).isEqualTo(page);
    assertThat(result.cacheControl()).isNull();
    assertThat(result.vary()).isNull();
  }

  @Test
  void proxyMode() {
    MarinerPages core = pages(MarinerConfig.defaults().withBase("/shop"));
    assertThat(core.proxied(Map.of("mariner-proxy", "1"))).isTrue();
    assertThat(core.proxied(Map.of())).isFalse();
    assertThat(core.proxyBase(PAGE_HEADERS)).isEqualTo("/shop");
    assertThat(core.proxyBase(headers("Content-Type", "text/html", "Mariner-Base", "/own"))).isNull();
    assertThat(core.proxyBase(headers("Content-Type", "application/json"))).isNull();
    assertThat(pages(MarinerConfig.defaults().withProxy(true)).proxied(Map.of())).isTrue();
    assertThat(pages(MarinerConfig.defaults()).proxyBase(PAGE_HEADERS)).isNull();
  }

  @Test
  void whichResponsesArePages() {
    assertThat(MarinerPages.isPage("GET", 200, PAGE_HEADERS)).isTrue();
    assertThat(MarinerPages.isPage("GET", 200, headers())).isTrue();
    assertThat(MarinerPages.isPage("HEAD", 200, PAGE_HEADERS)).isFalse();
    assertThat(MarinerPages.isPage("GET", 404, PAGE_HEADERS)).isFalse();
    assertThat(MarinerPages.isPage("GET", 200, headers("Content-Type", "application/json"))).isFalse();
    assertThat(MarinerPages.isPage("GET", 200, headers("Content-Encoding", "gzip"))).isFalse();
    assertThat(MarinerPages.isPage("GET", 200, headers("Accept-Ranges", "bytes"))).isFalse();
    assertThat(MarinerPages.isPage("GET", 200, headers("Content-Disposition", "attachment; filename=a.html"))).isFalse();
  }

  static int closedPort() throws Exception {
    try (ServerSocket socket = new ServerSocket(0)) {
      return socket.getLocalPort();
    }
  }

  @ParameterizedTest
  @ValueSource(
      strings = {"no url", "not render", "network", "timeout", "status", "secret", "bad json", "bad answer", "base"})
  void failuresLeaveThePageToTheBrowser(String failure) throws Exception {
    MarinerConfig config = config();
    String marker = "";
    switch (failure) {
      case "no url" -> config = config.withUrl("");
      case "not render" -> config = config.withUrl(renderUrl().replace("/render", "/other"));
      case "network" -> config = config.withUrl("http://127.0.0.1:" + closedPort() + "/mariner/_mariner/render");
      case "timeout" -> {
        config = config.withTimeout(0.3);
        marker = "<!-- fixture:delay=1500 -->";
      }
      case "status" -> marker = "<!-- fixture:status=500 -->";
      case "secret" -> config = config.withSecret("wrong");
      case "bad json" -> marker = "<!-- fixture:bad-json -->";
      case "bad answer" -> marker = "<!-- fixture:bad-answer -->";
      case "base" -> config = config.withBase("shop");
      default -> throw new IllegalArgumentException(failure);
    }
    String page =
        "<html><head></head><body>"
            + marker
            + IslandTag.island("cart", Map.of("n", 1), IslandOptions.defaults().withFallback("<p>fb</p>"))
            + IslandTag.island("cart", null, IslandOptions.defaults().withSsr(false))
            + "</body></html>";
    long start = System.nanoTime();
    PageResult result = pages(config).render(page.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    assertThat(new String(result.body(), StandardCharsets.UTF_8))
        .isEqualTo(page.replace("<mariner-island ssr ", "<mariner-island "));
    assertThat(result.cacheControl()).isNull();
    assertThat(result.vary()).isNull();
    assertThat(result.cookies()).isEmpty();
    assertThat(warnings).hasSize(1);
    assertThat(warnings.get(0)).startsWith("Mariner: the page endpoint failed, the page's islands render in the browser: ");
    if (failure.equals("timeout")) {
      assertThat(warnings.get(0)).contains("within 0.3 s");
      assertThat((System.nanoTime() - start) / 1_000_000).isLessThan(1200);
    }
  }

  @Test
  void thePageUrlIsTheRenderUrlsSibling() {
    assertThat(MarinerConfig.defaults().withUrl("http://m:4000/mfe/_mariner/render").pageUrl())
        .hasValueSatisfying(url -> assertThat(url.toString()).isEqualTo("http://m:4000/mfe/_mariner/page"));
    assertThat(MarinerConfig.defaults().withUrl("http://m:4000/_mariner/render/").pageUrl())
        .hasValueSatisfying(url -> assertThat(url.toString()).isEqualTo("http://m:4000/_mariner/page"));
    assertThat(MarinerConfig.defaults().withUrl("http://m:4000/_mariner/other").pageUrl()).isEmpty();
    assertThat(MarinerConfig.defaults().pageUrl()).isEmpty();
  }

  @Test
  void theEnvironment() {
    MarinerConfig config =
        MarinerConfig.fromEnv(
            Map.of(
                "MARINER_RENDER_URL", " http://m/_mariner/render ",
                "MARINER_RENDER_SECRET", "s",
                "MARINER_RENDER_TIMEOUT", "2.5",
                "MARINER_BASE", "/shop",
                "MARINER_PROXY", "true"));
    assertThat(config)
        .isEqualTo(new MarinerConfig("http://m/_mariner/render", "s", 2.5, "/shop", true, null, null));
    assertThat(MarinerConfig.fromEnv(Map.of("MARINER_RENDER_TIMEOUT", "soon")).timeout()).isEqualTo(1.5);
    assertThat(MarinerConfig.fromEnv(Map.of()).forwardHeaders())
        .containsExactly("cookie", "mariner-release", "accept-language", "user-agent");
  }
}

package mariner.spring;

import static mariner.spring.PageEndpointFixture.SECRET;
import static mariner.spring.PageEndpointFixture.echoOf;
import static mariner.spring.PageEndpointFixture.renderUrl;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Function;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.ConfigurationPropertySources;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

/** The core the filter uses, against the fake page endpoint */
class MarinerPagesTest {

  static final String URL = "https://shop.example/product/1?color=red";
  static final String PAGE =
      "<!doctype html><html><head><title>Shop</title></head><body>"
          + "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\">Loading…</mariner-island>"
          + "</body></html>";
  static final String REDIRECTING =
      PAGE.replace(
          "<body>",
          "<body><mariner-island ssr name=\"redirect-login\" props=\"{&quot;to&quot;:&quot;/login?next=1&quot;}\">"
              + "</mariner-island>");
  static final Map<String, String> REQUEST =
      Map.of(
          "cookie", "session=abc; mariner_release=cart@v2; theme=dark",
          "accept-language", "hr, en;q=0.8",
          "user-agent", "junit",
          "mariner-release", "cart@v2",
          "x-private", "not forwarded");
  static final String SEED = "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly";

  /**
   * An endpoint of the test's own: {@code /json/…} answers every call 200 with JSON, {@code /empty/…} with nothing,
   * {@code /redirect/…} with a large page whose island redirected (the port each call came from kept)
   */
  static HttpServer stub;

  static final List<Integer> CALLERS = new CopyOnWriteArrayList<>();

  final List<String> warnings = new ArrayList<>();

  @BeforeAll
  static void startStub() throws Exception {
    stub = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    stub.createContext(
        "/json/_mariner/page",
        exchange -> {
          exchange.getRequestBody().readAllBytes();
          byte[] answer = "{\"html\":\"\"}".getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().set("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, answer.length);
          exchange.getResponseBody().write(answer);
          exchange.close();
        });
    stub.createContext(
        "/empty/_mariner/page",
        exchange -> {
          exchange.getRequestBody().readAllBytes();
          exchange.getResponseHeaders().set("Content-Type", "text/html; charset=utf-8");
          exchange.sendResponseHeaders(200, -1);
          exchange.close();
        });
    stub.createContext(
        "/redirect/_mariner/page",
        exchange -> {
          CALLERS.add(exchange.getRemoteAddress().getPort());
          exchange.getRequestBody().readAllBytes();
          byte[] answer = "<p>a long page</p>".repeat(40_000).getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().set("Content-Type", "text/html; charset=utf-8");
          exchange.getResponseHeaders().set("Mariner-Island-Redirect", "https://id.example/login");
          exchange.sendResponseHeaders(200, answer.length);
          exchange.getResponseBody().write(answer);
          exchange.close();
        });
    stub.start();
  }

  @AfterAll
  static void stopStub() {
    stub.stop(0);
  }

  static String stubUrl(String path) {
    return "http://127.0.0.1:" + stub.getAddress().getPort() + path + "/_mariner/render";
  }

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

  static String marked(String marker) {
    return PAGE.replace("</body>", marker + "</body>");
  }

  @Test
  void theAnswerIsApplied() {
    PipedPage page = pages(config()).pipe(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    byte[] body = page.readAll();
    String html = new String(body, StandardCharsets.UTF_8);
    assertThat(html)
        .contains(
            "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\" src=\"/fixture/cart/navigator.js\">",
            "<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>");
    assertThat(html.indexOf("data-mariner-css=\"cart\"")).isLessThan(html.indexOf("</head>"));
    // The request had no seed: the fake drew one
    assertThat(page.cacheControl()).isEqualTo("no-store, private");
    assertThat(page.vary()).isEqualTo("Accept-Encoding, Cookie");
    assertThat(page.cookies()).containsExactly(SEED);
    assertThat(page.accelBuffering()).isNull();
    // Buffered: the answer's length, written as it comes without flushes
    assertThat(page.contentLength()).isEqualTo(body.length);
    assertThat(page.streamed()).isFalse();
    assertThat(page.changed()).isTrue();
    assertThat(warnings).isEmpty();
    PageResult result = pages(config()).render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    assertThat(result.body()).isEqualTo(body);
    assertThat(result.cacheControl()).isEqualTo("no-store, private");
    assertThat(result.vary()).isEqualTo("Accept-Encoding, Cookie");
    assertThat(result.cookies()).containsExactly(SEED);
    assertThat(result.changed()).isTrue();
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
    assertThat(echo.get("stream")).isEqualTo("buffered");
    assertThat(html).contains("id=\"fixture-echo\" nonce=\"r4nd0m\"");
    // A returning visitor: no cookie drawn, the page's private kept
    assertThat(result.cacheControl()).isEqualTo("no-cache, private");
    assertThat(result.cookies()).isEmpty();
  }

  @Test
  @SuppressWarnings("unchecked")
  void forwardedHeadersAndCookiesAreConfigurable() {
    MarinerConfig config =
        config()
            .withForwardHeaders(List.of("Cookie", "x-private", "accept", "host", "content-type", "mariner-stream"))
            .withForwardCookies(List.of("mariner_release"));
    Map<String, String> request = new LinkedHashMap<>(REQUEST);
    request.putAll(
        Map.of("accept", "*/*", "host", "shop.example", "content-type", "text/plain", "mariner-stream", "true"));
    PageResult result = pages(config).render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, request);
    Map<String, Object> echo = echoOf(new String(result.body(), StandardCharsets.UTF_8));
    // The call's own names are not the visitor's; no User-Agent forwarded: an empty one, not the JDK's
    assertThat(((Map<String, Object>) echo.get("request")).get("headers"))
        .isEqualTo(Map.of("cookie", "mariner_release=cart@v2", "x-private", "not forwarded", "user-agent", ""));
    assertThat(echo.get("stream")).isEqualTo("buffered");
    assertThat(PageClient.isCallHeader("Mariner-Url")).isTrue();
    assertThat(PageClient.isCallHeader("Mariner-Release")).isFalse();
    assertThat(PageClient.isCallHeader("Transfer-Encoding")).isTrue();
    assertThat(PageClient.isCallHeader("Accept-Language")).isFalse();
  }

  @Test
  void propsAndCargoReadBackAsWritten() {
    Map<String, Object> props = new LinkedHashMap<>(IslandTagTest.TRICKY);
    Map<String, Object> cargo = Map.of("note", "</script><!--", "line", " ", "text", "ñ");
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
  void theIslandsLeftToTheBrowserAreLoggedOnce() {
    String page =
        "<html><head></head><body>"
            + IslandTag.island("broken-cart", null, IslandOptions.defaults().withFallback("fb").withId("b-1"))
            + IslandTag.island("cart")
            + "</body></html>";
    PageResult result = pages(config()).render(page.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, Map.of());
    assertThat(new String(result.body(), StandardCharsets.UTF_8))
        .contains("<mariner-island name=\"broken-cart\"")
        .contains("<fixture-render app=\"cart\">");
    assertThat(warnings)
        .containsExactly("Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed");
    // Mariner-Island-Errors that is not that JSON: as it came
    assertThat(MarinerPages.islandErrors("cart failed")).isEqualTo("cart failed");
    assertThat(MarinerPages.islandErrors("[{\"app\":\"a\",\"error\":\"x\"},{\"app\":\"b\",\"id\":\"b-1\",\"error\":\"y\"}]"))
        .isEqualTo("a: x; b (b-1): y");
  }

  @Test
  void aPageWithNoIslandIsNotSent() {
    MarinerConfig config = MarinerConfig.defaults().withUrl("http://127.0.0.1:1/_mariner/render");
    byte[] page = "<html><body><p>No islands</p></body></html>".getBytes(StandardCharsets.UTF_8);
    PageResult result = pages(config).render(page, PAGE_HEADERS, URL, Map.of());
    assertThat(result.body()).isEqualTo(page);
    assertThat(result.changed()).isFalse();
    assertThat(pages(config).pipe(page, PAGE_HEADERS, URL, Map.of()).contentLength()).isEqualTo(page.length);
    assertThat(warnings).isEmpty();
    // In any case
    byte[] upper = "<html><body><MARINER-ISLAND ssr name=\"cart\"></MARINER-ISLAND></body></html>".getBytes(StandardCharsets.UTF_8);
    pages(config).render(upper, PAGE_HEADERS, URL, Map.of());
    assertThat(warnings).hasSize(1);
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
    assertThat(warnings).isEmpty();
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
    assertThat(core.proxyRedirects(PAGE_HEADERS)).isFalse();
    MarinerPages redirecting = pages(MarinerConfig.defaults().withIslandRedirects(true));
    assertThat(redirecting.proxyRedirects(PAGE_HEADERS)).isTrue();
    assertThat(redirecting.proxyRedirects(headers("Content-Type", "text/html", "Mariner-Island-Redirects", "0")))
        .isFalse();
    assertThat(redirecting.proxyRedirects(headers("Content-Type", "application/json"))).isFalse();
  }

  @ParameterizedTest
  @ValueSource(strings = {MarinerConfig.FORM_PIPE, MarinerConfig.FORM_JSON})
  void anIslandsRedirectIsThePages(String form) {
    byte[] sent = REDIRECTING.getBytes(StandardCharsets.UTF_8);
    MarinerConfig config = config().withForm(form).withIslandRedirects(true);
    PipedPage page = pages(config).pipe(sent, PAGE_HEADERS, URL, REQUEST);
    assertThat(page.redirect()).isEqualTo("/login?next=1");
    assertThat(page.cacheControl()).isEqualTo("no-store");
    assertThat(page.vary()).isNull();
    assertThat(page.cookies()).containsExactly(SEED);
    assertThat(page.contentLength()).isZero();
    assertThat(page.readAll()).isEmpty();
    assertThat(warnings).isEmpty();
    // Not asked for: the page, the island left to the browser
    PipedPage left = pages(config().withForm(form)).pipe(sent, PAGE_HEADERS, URL, REQUEST);
    assertThat(left.redirect()).isNull();
    assertThat(left.cacheControl()).isEqualTo("no-store, private");
    byte[] body = left.readAll();
    assertThat(new String(body, StandardCharsets.UTF_8))
        .contains("<mariner-island name=\"redirect-login\"", "<fixture-render app=\"cart\">");
    String warning =
        "Mariner: islands left to the browser: redirect-login: fixture: redirect-login redirected to /login?next=1";
    assertThat(warnings).containsExactly(warning);
    // Read whole there is no status to give: the page
    assertThat(pages(config).render(sent, PAGE_HEADERS, URL, REQUEST).body()).isEqualTo(body);
    assertThat(warnings).containsExactly(warning, warning);
  }

  @Test
  void aStreamedPageIsNoRedirect() {
    // Its status has left before its islands render
    MarinerConfig config = config().withStream(MarinerConfig.STREAM_IN_ORDER).withIslandRedirects(true);
    PipedPage page = pages(config).pipe(REDIRECTING.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    assertThat(page.redirect()).isNull();
    assertThat(new String(page.readAll(), StandardCharsets.UTF_8))
        .contains("<mariner-island name=\"redirect-login\"", "<fixture-render app=\"cart\">");
  }

  @Test
  void aRedirectsConnectionIsKept() {
    CALLERS.clear();
    MarinerPages pages = pages(MarinerConfig.defaults().withUrl(stubUrl("/redirect")).withIslandRedirects(true));
    for (int call = 0; call < 3; call++) {
      try (PipedPage page = pages.pipe(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST)) {
        assertThat(page.redirect()).isEqualTo("https://id.example/login");
      }
    }
    assertThat(CALLERS).hasSize(3).containsOnly(CALLERS.get(0));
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
      strings = {
        "no url",
        "not render",
        "network",
        "timeout",
        "status",
        "streamed status",
        "not a page",
        "empty",
        "secret",
        "base",
        "charset"
      })
  void failuresLeaveThePageToTheBrowser(String failure) throws Exception {
    MarinerConfig config = config();
    Function<String, String> responseHeaders = PAGE_HEADERS;
    String marker = "";
    String reason;
    switch (failure) {
      case "no url" -> {
        config = config.withUrl("");
        reason = "MARINER_RENDER_URL is not set";
      }
      case "not render" -> {
        config = config.withUrl(renderUrl().replace("/render", "/other"));
        reason = "MARINER_RENDER_URL does not end with /render";
      }
      case "network" -> {
        config = config.withUrl("http://127.0.0.1:" + closedPort() + "/mariner/_mariner/render");
        reason = "the page endpoint did not answer (";
      }
      case "timeout" -> {
        config = config.withTimeout(0.3);
        marker = "<!-- fixture:delay=1500 -->";
        reason = "the page endpoint did not answer within 0.3 s";
      }
      case "status" -> {
        marker = "<!-- fixture:status=500 -->";
        reason = "the page endpoint answered 500: fixture: status 500";
      }
      case "streamed status" -> {
        config = config.withStream(MarinerConfig.STREAM_IN_ORDER);
        marker = "<!-- fixture:status=500 -->";
        reason = "the page endpoint answered 500: fixture: status 500";
      }
      case "not a page" -> {
        config = config.withUrl(stubUrl("/json"));
        reason = "the answer is not a page (Content-Type: application/json)";
      }
      case "empty" -> {
        config = config.withUrl(stubUrl("/empty"));
        reason = "the answer is empty";
      }
      case "secret" -> {
        config = config.withSecret("wrong");
        reason = "the page endpoint answered 401";
      }
      case "base" -> {
        config = config.withBase("shop");
        reason = "MARINER_BASE is not a path starting with /: shop";
      }
      case "charset" -> {
        responseHeaders = headers("Content-Type", "text/html; charset=x-unknown", "Cache-Control", "private");
        reason = "the page's charset x-unknown is not known";
      }
      default -> throw new IllegalArgumentException(failure);
    }
    String page =
        "<html><head></head><body>"
            + marker
            + IslandTag.island("cart", Map.of("n", 1), IslandOptions.defaults().withFallback("<p>fb</p>"))
            + IslandTag.island("cart", null, IslandOptions.defaults().withSsr(false))
            + "</body></html>";
    long start = System.nanoTime();
    PipedPage piped = pages(config).pipe(page.getBytes(StandardCharsets.UTF_8), responseHeaders, URL, REQUEST);
    byte[] body = piped.readAll();
    assertThat(new String(body, StandardCharsets.UTF_8))
        .isEqualTo(page.replace("<mariner-island ssr ", "<mariner-island "));
    assertThat(piped.contentLength()).isEqualTo(body.length);
    assertThat(piped.cacheControl()).isNull();
    assertThat(piped.vary()).isNull();
    assertThat(piped.cookies()).isEmpty();
    assertThat(piped.accelBuffering()).isNull();
    assertThat(warnings).hasSize(1);
    assertThat(warnings.get(0))
        .startsWith("Mariner: the page endpoint failed, the page's islands render in the browser: ")
        .contains(reason);
    if (failure.equals("timeout")) {
      assertThat((System.nanoTime() - start) / 1_000_000).isLessThan(1200);
    }
  }

  @Test
  void theTimeoutIsForTheFirstByteOnly() {
    // The page up to its first island at once, the rest 800 ms later: past the timeout, still the answer
    long start = System.nanoTime();
    PageResult result =
        pages(config().withTimeout(0.3))
            .render(marked("<!-- fixture:pause=800 -->").getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    assertThat((System.nanoTime() - start) / 1_000_000).isGreaterThanOrEqualTo(800);
    assertThat(new String(result.body(), StandardCharsets.UTF_8))
        .contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>")
        .endsWith("</body></html>");
    assertThat(warnings).isEmpty();
  }

  @ParameterizedTest
  @ValueSource(strings = {MarinerConfig.STREAM_IN_ORDER, MarinerConfig.STREAM_ANY_ORDER})
  void aStreamedPage(String mode) {
    PipedPage page =
        pages(config().withStream(mode)).pipe(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    assertThat(page.cacheControl()).isEqualTo("no-store, private");
    assertThat(page.accelBuffering()).isEqualTo("no");
    assertThat(page.cookies()).containsExactly(SEED);
    // No length: the server chunks it, flushed part by part
    assertThat(page.contentLength()).isEqualTo(-1);
    assertThat(page.streamed()).isTrue();
    String html = new String(page.readAll(), StandardCharsets.UTF_8);
    assertThat(html).contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>");
    assertThat(echoOf(html).get("stream")).isEqualTo(mode);
    assertThat(warnings).isEmpty();
  }

  @ParameterizedTest
  @ValueSource(strings = {MarinerConfig.STREAM_BUFFERED, MarinerConfig.STREAM_IN_ORDER})
  void anAnswerThatBreaksOff(String mode) {
    byte[] page = marked("<!-- fixture:cut -->").getBytes(StandardCharsets.UTF_8);
    PipedPage piped = pages(config().withStream(mode)).pipe(page, PAGE_HEADERS, URL, REQUEST);
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    assertThatThrownBy(() -> piped.writeTo(out))
        .isInstanceOf(PageEndpointException.class)
        .hasMessageStartingWith("the page endpoint's answer broke off");
    // The page as far as it came: up to its first island
    String html = out.toString(StandardCharsets.UTF_8);
    assertThat(html).startsWith("<!doctype html>").contains("fixture-echo").doesNotContain("<mariner-island");
    assertThat(warnings).hasSize(1);
    assertThat(warnings.get(0)).startsWith("Mariner: the page endpoint's answer broke off, the page is cut short: ");
    // Read whole: as far as it came, never a throw
    PageResult result = pages(config().withStream(mode)).render(page, PAGE_HEADERS, URL, REQUEST);
    assertThat(new String(result.body(), StandardCharsets.UTF_8)).isEqualTo(html);
    assertThat(warnings).hasSize(2);
  }

  @Test
  void theAnswerGoesBackToThePagesCharset() {
    Recoder recoder = new Recoder(StandardCharsets.ISO_8859_1);
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    // A character Latin-1 lacks as a reference; one split between two parts whole
    byte[] answer = "é 漢 ü 😀".getBytes(StandardCharsets.UTF_8);
    out.writeBytes(recoder.part(answer, 0, 1));
    out.writeBytes(recoder.part(answer, 1, 4));
    out.writeBytes(recoder.part(answer, 5, 6));
    out.writeBytes(recoder.part(answer, 11, answer.length - 11));
    assertThat(out.toString(StandardCharsets.ISO_8859_1)).isEqualTo("é &#28450; ü &#128512;");
    // An answer ending inside a character
    out.writeBytes(recoder.part("aæ".getBytes(StandardCharsets.ISO_8859_1), 0, 1));
    out.writeBytes(recoder.part(new byte[] {(byte) 0xe6, (byte) 0xbc}, 0, 2));
    out.writeBytes(recoder.finish());
    assertThat(out.toString(StandardCharsets.ISO_8859_1)).isEqualTo("é &#28450; ü &#128512;a&#65533;");
  }

  @Test
  void aLatin1PageGoesAndComesBack() {
    String page =
        "<html><head></head><body><p>Café</p>"
            + "<mariner-island ssr name=\"cart\" props=\"{&quot;t&quot;:&quot;&#28450;é&quot;}\"></mariner-island>"
            + "</body></html>";
    Function<String, String> latin = headers("Content-Type", "text/html; charset=ISO-8859-1");
    PipedPage piped = pages(config()).pipe(page.getBytes(StandardCharsets.ISO_8859_1), latin, URL, REQUEST);
    // Written back in Latin-1: its length is not the answer's
    assertThat(piped.contentLength()).isEqualTo(-1);
    assertThat(piped.streamed()).isFalse();
    String html = new String(piped.readAll(), StandardCharsets.ISO_8859_1);
    assertThat(html)
        .contains("<p>Café</p>")
        .contains("<fixture-render app=\"cart\">{&quot;t&quot;:&quot;&#28450;é&quot;}</fixture-render>");
    assertThat(warnings).isEmpty();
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
                "MARINER_STREAM", "in-order",
                "MARINER_PROXY", "true"));
    assertThat(config)
        .isEqualTo(new MarinerConfig("http://m/_mariner/render", "s", 2.5, "/shop", "in-order", true, null, null));
    assertThat(MarinerConfig.fromEnv(Map.of("MARINER_RENDER_TIMEOUT", "soon")).timeout()).isEqualTo(1.5);
    assertThat(config.islandRedirects()).isFalse();
    assertThat(MarinerConfig.fromEnv(Map.of("MARINER_ISLAND_REDIRECTS", "Yes")).islandRedirects()).isTrue();
    assertThat(MarinerConfig.fromEnv(Map.of("MARINER_ISLAND_REDIRECTS", "0")).islandRedirects()).isFalse();
    // A copy of the config keeps it
    assertThat(config.withIslandRedirects(true).withBase("/").withForwardCookies(List.of()).islandRedirects()).isTrue();
    // Spring Boot binds MARINER_ISLAND_REDIRECTS to mariner.island-redirects
    MarinerProperties properties =
        new Binder(
                ConfigurationPropertySources.from(
                    new SystemEnvironmentPropertySource(
                        StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                        Map.<String, Object>of("MARINER_ISLAND_REDIRECTS", "true"))))
            .bind("mariner", Bindable.ofInstance(new MarinerProperties()))
            .get();
    assertThat(properties.toConfig().islandRedirects()).isTrue();
    assertThat(new MarinerProperties().toConfig().islandRedirects()).isFalse();
    assertThat(MarinerConfig.fromEnv(Map.of()).forwardHeaders())
        .containsExactly("cookie", "mariner-release", "accept-language", "user-agent");
    // MARINER_STREAM, as the Laravel package reads it
    assertThat(MarinerConfig.fromEnv(Map.of()).stream()).isEqualTo(MarinerConfig.STREAM_BUFFERED);
    Map<String, String> modes = new LinkedHashMap<>();
    for (String value : List.of("", "false", "buffered", "0", "soon")) {
      modes.put(value, MarinerConfig.STREAM_BUFFERED);
    }
    for (String value : List.of("In-Order", " in-order ")) {
      modes.put(value, MarinerConfig.STREAM_IN_ORDER);
    }
    for (String value : List.of("any-order", "stream", "true", "1", "on", "Yes")) {
      modes.put(value, MarinerConfig.STREAM_ANY_ORDER);
    }
    modes.forEach(
        (value, mode) ->
            assertThat(MarinerConfig.fromEnv(Map.of("MARINER_STREAM", value)).stream()).as(value).isEqualTo(mode));
    assertThat(MarinerConfig.defaults().withStream("true").stream()).isEqualTo(MarinerConfig.STREAM_ANY_ORDER);
  }
}

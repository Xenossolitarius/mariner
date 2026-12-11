package mariner.spring;

import static mariner.spring.MarinerPagesTest.PAGE;
import static mariner.spring.MarinerPagesTest.PAGE_HEADERS;
import static mariner.spring.MarinerPagesTest.REQUEST;
import static mariner.spring.MarinerPagesTest.URL;
import static mariner.spring.MarinerPagesTest.closedPort;
import static mariner.spring.MarinerPagesTest.headers;
import static mariner.spring.PageEndpointFixture.SECRET;
import static mariner.spring.PageEndpointFixture.echoOf;
import static mariner.spring.PageEndpointFixture.renderUrl;
import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Function;
import java.util.logging.Handler;
import java.util.logging.LogRecord;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.ConfigurationPropertySources;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import tools.jackson.databind.json.JsonMapper;

/** The core with {@code form} json (the page endpoint's JSON form), against the fake page endpoint */
class MarinerPagesJsonTest {

  /**
   * An endpoint of the test's own: {@code /capture/…} keeps each call's method, headers (lower case) and JSON body and
   * answers a page; {@code /slow/…} sends the answer's headers and half its JSON at once, the rest 800 ms later
   */
  static HttpServer stub;

  static ExecutorService threads;
  static final List<Map<String, Object>> CALLS = new CopyOnWriteArrayList<>();
  static final JsonMapper JSON = JsonMapper.builder().build();

  final List<String> warnings = new ArrayList<>();

  @BeforeAll
  @SuppressWarnings("unchecked")
  static void startStub() throws Exception {
    stub = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    threads = Executors.newCachedThreadPool();
    stub.setExecutor(threads);
    stub.createContext(
        "/capture/_mariner/page",
        exchange -> {
          Map<String, Object> call = new LinkedHashMap<>();
          call.put("method", exchange.getRequestMethod());
          Map<String, String> sent = new LinkedHashMap<>();
          exchange.getRequestHeaders().forEach((name, values) -> sent.put(name.toLowerCase(Locale.ROOT), values.get(0)));
          call.put("headers", sent);
          call.put("body", JSON.readValue(exchange.getRequestBody().readAllBytes(), Map.class));
          CALLS.add(call);
          byte[] answer =
              "{\"html\":\"<p>rendered</p>\",\"headers\":{},\"cookies\":[],\"islands\":[],\"rendered\":true}"
                  .getBytes(StandardCharsets.UTF_8);
          exchange.getResponseHeaders().set("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, answer.length);
          exchange.getResponseBody().write(answer);
          exchange.close();
        });
    stub.createContext(
        "/slow/_mariner/page",
        exchange -> {
          exchange.getRequestBody().readAllBytes();
          exchange.getResponseHeaders().set("Content-Type", "application/json");
          exchange.sendResponseHeaders(200, 0);
          try (OutputStream out = exchange.getResponseBody()) {
            out.write("{\"html\":\"<p>".getBytes(StandardCharsets.UTF_8));
            out.flush();
            Thread.sleep(800);
            out.write("late</p>\"}".getBytes(StandardCharsets.UTF_8));
          } catch (InterruptedException | java.io.IOException error) {
            // The caller gave up
          } finally {
            exchange.close();
          }
        });
    stub.start();
  }

  @AfterAll
  static void stopStub() {
    stub.stop(0);
    threads.shutdownNow();
  }

  @BeforeEach
  void clear() {
    CALLS.clear();
  }

  static String stubUrl(String path) {
    return "http://127.0.0.1:" + stub.getAddress().getPort() + path + "/_mariner/render";
  }

  MarinerPages pages(MarinerConfig config) {
    return new MarinerPages(config, new PageClient(config), warnings::add);
  }

  MarinerConfig config() {
    return MarinerConfig.defaults().withUrl(renderUrl()).withSecret(SECRET).withForm(MarinerConfig.FORM_JSON);
  }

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
    assertThat(result.accelBuffering()).isNull();
    assertThat(result.changed()).isTrue();
    // The JSON form's echo: no mode
    assertThat(echoOf(html)).doesNotContainKey("stream");
    assertThat(warnings).isEmpty();
    // pipe: the same answer, whole, its length known
    PipedPage page = pages(config()).pipe(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    assertThat(page.cacheControl()).isEqualTo("no-store, private");
    assertThat(page.vary()).isEqualTo("Accept-Encoding, Cookie");
    assertThat(page.cookies()).containsExactly("mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly");
    assertThat(page.accelBuffering()).isNull();
    assertThat(page.streamed()).isFalse();
    assertThat(page.changed()).isTrue();
    byte[] body = page.readAll();
    assertThat(body).isEqualTo(result.body());
    assertThat(page.contentLength()).isEqualTo(body.length);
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
  void theJsonCallsBodyAndHeaders() {
    MarinerConfig config = config().withUrl(stubUrl("/capture")).withBase("/shop");
    PageResult result = pages(config).render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    assertThat(new String(result.body(), StandardCharsets.UTF_8)).isEqualTo("<p>rendered</p>");
    assertThat(CALLS).hasSize(1);
    Map<String, Object> call = CALLS.get(0);
    assertThat(call.get("method")).isEqualTo("POST");
    @SuppressWarnings("unchecked")
    Map<String, String> sent = (Map<String, String>) call.get("headers");
    assertThat(sent)
        .containsEntry("content-type", "application/json")
        .containsEntry("accept", "application/json")
        .containsEntry("authorization", "Bearer " + SECRET)
        .doesNotContainKeys("mariner-url", "mariner-stream", "mariner-base", "cookie", "accept-language");
    // Everything in the body: the page, the visitor's request with the forwarded headers, the page's headers, the base
    assertThat(call.get("body"))
        .isEqualTo(
            Map.of(
                "html", PAGE,
                "request",
                    Map.of(
                        "url", URL,
                        "headers",
                            Map.of(
                                "cookie", "session=abc; mariner_release=cart@v2; theme=dark",
                                "mariner-release", "cart@v2",
                                "accept-language", "hr, en;q=0.8",
                                "user-agent", "junit")),
                "headers", Map.of("cache-control", "private, max-age=60", "vary", "Accept-Encoding"),
                "base", "/shop"));
    assertThat(warnings).isEmpty();
  }

  @Test
  @SuppressWarnings("unchecked")
  void forwardedHeadersAndCookiesAreConfigurable() {
    MarinerConfig config =
        config().withForwardHeaders(List.of("Cookie", "x-private")).withForwardCookies(List.of("mariner_release"));
    PageResult result = pages(config).render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    Map<String, Object> sent =
        (Map<String, Object>) echoOf(new String(result.body(), StandardCharsets.UTF_8)).get("request");
    assertThat(sent.get("headers")).isEqualTo(Map.of("cookie", "mariner_release=cart@v2", "x-private", "not forwarded"));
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
    MarinerConfig config =
        MarinerConfig.defaults().withUrl("http://127.0.0.1:1/_mariner/render").withForm(MarinerConfig.FORM_JSON);
    byte[] page = "<html><body><p>No islands</p></body></html>".getBytes(StandardCharsets.UTF_8);
    PageResult result = pages(config).render(page, PAGE_HEADERS, URL, Map.of());
    assertThat(result.body()).isSameAs(page);
    assertThat(result.changed()).isFalse();
    assertThat(pages(config).pipe(page, PAGE_HEADERS, URL, Map.of()).contentLength()).isEqualTo(page.length);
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
  void theTimeoutIsForTheWholeAnswer() {
    // The answer's headers and first bytes in time, the rest 800 ms later: past the 300 ms timeout, a failure
    long start = System.nanoTime();
    PageResult result =
        pages(config().withUrl(stubUrl("/slow")).withTimeout(0.3))
            .render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    assertThat((System.nanoTime() - start) / 1_000_000).isLessThan(750);
    assertThat(new String(result.body(), StandardCharsets.UTF_8))
        .isEqualTo(PAGE.replace("<mariner-island ssr ", "<mariner-island "));
    assertThat(warnings)
        .containsExactly(
            "Mariner: the page endpoint failed, the page's islands render in the browser: "
                + "the page endpoint did not answer within 0.3 s");
  }

  @ParameterizedTest
  @ValueSource(strings = {MarinerConfig.STREAM_IN_ORDER, MarinerConfig.STREAM_ANY_ORDER})
  void theJsonFormIsBufferedOnly(String mode) {
    MarinerPages core = pages(config().withUrl(stubUrl("/capture")).withStream(mode));
    // Once, where the core is made: the mode ignored
    assertThat(warnings)
        .containsExactly("Mariner: the JSON form is buffered only; MARINER_STREAM=" + mode + " is ignored");
    assertThat(core.config().stream()).isEqualTo(MarinerConfig.STREAM_BUFFERED);
    assertThat(core.config().form()).isEqualTo(MarinerConfig.FORM_JSON);
    for (int i = 0; i < 2; i++) {
      PipedPage page = core.pipe(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
      assertThat(page.streamed()).isFalse();
      assertThat(page.accelBuffering()).isNull();
      assertThat(new String(page.readAll(), StandardCharsets.UTF_8)).isEqualTo("<p>rendered</p>");
      assertThat(page.contentLength()).isEqualTo("<p>rendered</p>".length());
    }
    // Buffered: no mode anywhere in the calls
    assertThat(CALLS).hasSize(2);
    for (Map<String, Object> call : CALLS) {
      assertThat(((Map<?, ?>) call.get("headers")).containsKey("mariner-stream")).isFalse();
      assertThat(((Map<?, ?>) call.get("body")).containsKey("stream")).isFalse();
    }
    assertThat(warnings).hasSize(1);
    // The pipe streams: no warning
    List<String> piped = new ArrayList<>();
    MarinerConfig streamed = config().withForm(MarinerConfig.FORM_PIPE).withStream(mode);
    new MarinerPages(streamed, new PageClient(streamed), piped::add);
    assertThat(piped).isEmpty();
  }

  /** What the {@code System.Logger} {@code mariner} logs while {@code run} runs (the JDK's: java.util.logging) */
  static List<String> logged(Runnable run) {
    java.util.logging.Logger logger = java.util.logging.Logger.getLogger("mariner");
    List<String> messages = new CopyOnWriteArrayList<>();
    Handler handler =
        new Handler() {
          @Override
          public void publish(LogRecord record) {
            messages.add(record.getMessage());
          }

          @Override
          public void flush() {}

          @Override
          public void close() {}
        };
    logger.addHandler(handler);
    try {
      run.run();
    } finally {
      logger.removeHandler(handler);
    }
    return messages;
  }

  @Test
  void theFormOption() {
    // MARINER_PAGE_FORM unset: the pipe
    assertThat(MarinerConfig.fromEnv(Map.of()).form()).isEqualTo(MarinerConfig.FORM_PIPE);
    assertThat(MarinerConfig.defaults().form()).isEqualTo(MarinerConfig.FORM_PIPE);
    Map<String, String> forms = new LinkedHashMap<>();
    for (String value : List.of("", "pipe", " Pipe ")) {
      forms.put(value, MarinerConfig.FORM_PIPE);
    }
    for (String value : List.of("json", "JSON", " json ")) {
      forms.put(value, MarinerConfig.FORM_JSON);
    }
    for (String value : List.of("soap", "true", "html")) {
      forms.put(value, MarinerConfig.FORM_PIPE);
    }
    List<String> told =
        logged(
            () ->
                forms.forEach(
                    (value, form) -> {
                      assertThat(MarinerConfig.fromEnv(Map.of("MARINER_PAGE_FORM", value)).form())
                          .as(value)
                          .isEqualTo(form);
                      assertThat(MarinerConfig.pageForm(value)).as(value).isEqualTo(form);
                    }));
    // Something else: the pipe, with a warning
    assertThat(told)
        .containsExactly(
            "Mariner: MARINER_PAGE_FORM=soap is neither pipe nor json; the pipe is used",
            "Mariner: MARINER_PAGE_FORM=true is neither pipe nor json; the pipe is used",
            "Mariner: MARINER_PAGE_FORM=html is neither pipe nor json; the pipe is used");
    // Warned once, where the config is made: its copies warn no more
    assertThat(
            logged(
                () ->
                    assertThat(
                            MarinerConfig.fromEnv(Map.of("MARINER_PAGE_FORM", " soap "))
                                .withBase("/shop")
                                .withTimeout(2)
                                .form())
                        .isEqualTo(MarinerConfig.FORM_PIPE)))
        .containsExactly("Mariner: MARINER_PAGE_FORM=soap is neither pipe nor json; the pipe is used");
    assertThat(logged(() -> MarinerConfig.fromEnv(Map.of("MARINER_PAGE_FORM", "json")).withBase("/shop"))).isEmpty();
    assertThat(logged(() -> MarinerConfig.fromEnv(Map.of("MARINER_PAGE_FORM", "pipe")))).isEmpty();
    // Spring Boot binds MARINER_PAGE_FORM to mariner.page.form
    MarinerProperties properties =
        new Binder(
                ConfigurationPropertySources.from(
                    new SystemEnvironmentPropertySource(
                        StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                        Map.<String, Object>of("MARINER_PAGE_FORM", "json", "MARINER_STREAM", "in-order"))))
            .bind("mariner", Bindable.ofInstance(new MarinerProperties()))
            .get();
    assertThat(properties.getPage().getForm()).isEqualTo("json");
    assertThat(properties.toConfig().form()).isEqualTo(MarinerConfig.FORM_JSON);
    assertThat(properties.toConfig().stream()).isEqualTo(MarinerConfig.STREAM_IN_ORDER);
    assertThat(new MarinerProperties().toConfig().form()).isEqualTo(MarinerConfig.FORM_PIPE);
  }
}

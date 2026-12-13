package mariner.spring;

import static mariner.spring.MarinerPagesJsonTest.logged;
import static mariner.spring.MarinerPagesTest.PAGE;
import static mariner.spring.MarinerPagesTest.PAGE_HEADERS;
import static mariner.spring.MarinerPagesTest.REQUEST;
import static mariner.spring.MarinerPagesTest.SEED;
import static mariner.spring.MarinerPagesTest.URL;
import static mariner.spring.MarinerPagesTest.marked;
import static mariner.spring.PageEndpointFixture.SECRET;
import static mariner.spring.PageEndpointFixture.echoOf;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketAddress;
import java.net.StandardProtocolFamily;
import java.net.StandardSocketOptions;
import java.net.URI;
import java.net.UnixDomainSocketAddress;
import java.net.http.HttpResponse;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.function.Function;
import org.eclipse.jetty.io.ClientConnector;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.ConfigurationPropertySources;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

/**
 * The calls over a Unix domain socket ({@code socket}, {@code MARINER_RENDER_SOCKET}) through Jetty's client, against
 * the fake listening on one ({@link PageEndpointFixture#socket}): its echo's {@code socket} names the call's
 * {@code Host} and the connection it came on
 */
class MarinerPagesSocketTest {

  final List<String> warnings = new ArrayList<>();

  static MarinerConfig config() {
    PageEndpointFixture.Socket fake = PageEndpointFixture.socket();
    return MarinerConfig.defaults().withUrl(fake.url()).withSocket(fake.path()).withSecret(SECRET);
  }

  MarinerPages pages(MarinerConfig config) {
    return new MarinerPages(config, new PageClient(config), warnings::add);
  }

  @SuppressWarnings("unchecked")
  static Map<String, Object> socketOf(Map<String, Object> echo) {
    return (Map<String, Object>) echo.get("socket");
  }

  /** The page through the pipe over the socket: what the call sends and the answer applied, as over TCP */
  @Test
  @SuppressWarnings("unchecked")
  void thePipe() {
    Function<String, String> page =
        MarinerPagesTest.headers(
            "Content-Type", "text/html; charset=utf-8",
            "Cache-Control", "private, max-age=60",
            "Vary", "Accept-Encoding",
            "Content-Security-Policy", "script-src 'nonce-r4nd0m' 'strict-dynamic'");
    PipedPage piped = pages(config().withBase("/shop")).pipe(PAGE.getBytes(StandardCharsets.UTF_8), page, URL, REQUEST);
    byte[] body = piped.readAll();
    String html = new String(body, StandardCharsets.UTF_8);
    assertThat(html)
        .contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>")
        .contains("id=\"fixture-echo\" nonce=\"r4nd0m\"")
        .endsWith("</body></html>");
    Map<String, Object> echo = echoOf(html);
    Map<String, Object> sent = (Map<String, Object>) echo.get("request");
    assertThat(sent.get("url")).isEqualTo(URL);
    assertThat((Map<String, Object>) sent.get("headers"))
        .containsExactlyInAnyOrderEntriesOf(
            Map.of(
                "cookie", "session=abc; mariner_release=cart@v2; theme=dark",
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
    assertThat(socketOf(echo).get("host")).isEqualTo("localhost");
    assertThat(socketOf(echo).get("connection")).isInstanceOf(Integer.class);
    assertThat(piped.cacheControl()).isEqualTo("no-store, private");
    assertThat(piped.vary()).isEqualTo("Accept-Encoding, Cookie");
    assertThat(piped.cookies()).containsExactly(SEED);
    assertThat(piped.contentLength()).isEqualTo(body.length);
    assertThat(piped.streamed()).isFalse();
    assertThat(warnings).isEmpty();
  }

  /** No visitor's User-Agent: an empty one, as over TCP (Jetty adds none of its own) */
  @Test
  @SuppressWarnings("unchecked")
  void noUserAgentOfItsOwn() {
    PageResult result =
        pages(config()).render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, Map.of("cookie", "a=1"));
    Map<String, Object> echo = echoOf(new String(result.body(), StandardCharsets.UTF_8));
    assertThat(((Map<String, Object>) echo.get("request")).get("headers"))
        .isEqualTo(Map.of("cookie", "a=1", "user-agent", ""));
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
    assertThat(page.contentLength()).isEqualTo(-1);
    assertThat(page.streamed()).isTrue();
    String html = new String(page.readAll(), StandardCharsets.UTF_8);
    assertThat(html).contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>");
    assertThat(echoOf(html).get("stream")).isEqualTo(mode);
    assertThat(socketOf(echoOf(html)).get("host")).isEqualTo("localhost");
    assertThat(warnings).isEmpty();
  }

  /** The JSON form over the socket */
  @Test
  @SuppressWarnings("unchecked")
  void theJsonForm() {
    MarinerConfig config = config().withForm(MarinerConfig.FORM_JSON).withBase("/shop");
    String page =
        "<html><head></head><body>"
            + IslandTag.island("broken-cart", null, IslandOptions.defaults().withFallback("fb").withId("b-1"))
            + IslandTag.island("cart", Map.of("count", 2), IslandOptions.defaults())
            + "</body></html>";
    PageResult result = pages(config).render(page.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
    String html = new String(result.body(), StandardCharsets.UTF_8);
    assertThat(html)
        .contains("<fixture-render app=\"cart\">{&quot;count&quot;:2}</fixture-render>")
        .contains("<mariner-island name=\"broken-cart\"");
    Map<String, Object> echo = echoOf(html);
    assertThat(((Map<String, Object>) echo.get("request")).get("url")).isEqualTo(URL);
    assertThat(echo.get("base")).isEqualTo("/shop");
    assertThat(echo.get("authorization")).isEqualTo("Bearer " + SECRET);
    assertThat(echo).doesNotContainKey("stream");
    assertThat(socketOf(echo).get("host")).isEqualTo("localhost");
    assertThat(result.cacheControl()).isEqualTo("no-store, private");
    assertThat(result.vary()).isEqualTo("Accept-Encoding, Cookie");
    assertThat(result.cookies()).containsExactly(SEED);
    assertThat(warnings)
        .containsExactly("Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed");
  }

  /**
   * The {@code Host} header is the URL's (its port when it has one other than its scheme's), whatever the name
   * resolves to: it is never looked up. An {@code https} URL is plain HTTP over the socket
   */
  @ParameterizedTest
  @CsvSource({
    "http://localhost/mariner/_mariner/render, localhost",
    "http://mariner.invalid:8080/mariner/_mariner/render, mariner.invalid:8080",
    "http://mariner.invalid:80/mariner/_mariner/render, mariner.invalid",
    "https://mariner.invalid/mariner/_mariner/render, mariner.invalid",
    "https://mariner.invalid:8443/mariner/_mariner/render, mariner.invalid:8443",
    "http://[::1]:3000/mariner/_mariner/render, '[::1]:3000'"
  })
  void theHostHeaderIsTheUrls(String url, String host) {
    for (String form : List.of(MarinerConfig.FORM_PIPE, MarinerConfig.FORM_JSON)) {
      PageResult result =
          pages(config().withUrl(url).withForm(form))
              .render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
      assertThat(socketOf(echoOf(new String(result.body(), StandardCharsets.UTF_8))).get("host"))
          .as(form)
          .isEqualTo(host);
    }
    assertThat(warnings).isEmpty();
  }

  /**
   * A kept connection to the socket serves the next call (any mode, both forms, after a redirect); each client keeps
   * its own, never another's: the fake numbers its connections
   */
  @Test
  @SuppressWarnings("unchecked")
  void keptConnectionsAreReused() throws Exception {
    PageClient client = new PageClient(config());
    List<Object> connections = new ArrayList<>();
    for (String mode :
        List.of(
            MarinerConfig.STREAM_BUFFERED,
            MarinerConfig.STREAM_BUFFERED,
            MarinerConfig.STREAM_IN_ORDER,
            MarinerConfig.STREAM_ANY_ORDER)) {
      HttpResponse<InputStream> answer =
          client.pipe(new PageCall(PAGE.getBytes(StandardCharsets.UTF_8), URL, Map.of(), Map.of(), "", mode));
      String html;
      try (InputStream body = answer.body()) {
        html = new String(body.readAllBytes(), StandardCharsets.UTF_8);
      }
      assertThat(answer.statusCode()).isEqualTo(200);
      connections.add(socketOf(echoOf(html)).get("connection"));
    }
    PageAnswer posted = client.post(Map.of("html", PAGE, "request", Map.of("url", URL, "headers", Map.of())));
    connections.add(socketOf(echoOf(posted.html())).get("connection"));
    // An island's redirect in place of the page: its answer read to its end, so the connection serves the next call
    MarinerPages redirecting = new MarinerPages(config().withIslandRedirects(true), client, warnings::add);
    byte[] redirects = MarinerPagesTest.REDIRECTING.getBytes(StandardCharsets.UTF_8);
    assertThat(redirecting.pipe(redirects, PAGE_HEADERS, URL, Map.of()).redirect()).isEqualTo("/login?next=1");
    PageResult next = redirecting.render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, Map.of());
    connections.add(socketOf(echoOf(new String(next.body(), StandardCharsets.UTF_8))).get("connection"));
    assertThat(connections).hasSize(6).doesNotContainNull().containsOnly(connections.get(0));
    // Another client: a connection of its own
    HttpResponse<InputStream> other =
        new PageClient(config())
            .pipe(new PageCall(PAGE.getBytes(StandardCharsets.UTF_8), URL, Map.of(), Map.of(), "", "buffered"));
    try (InputStream body = other.body()) {
      Object connection = socketOf(echoOf(new String(body.readAllBytes(), StandardCharsets.UTF_8))).get("connection");
      assertThat(connection).isNotEqualTo(connections.get(0));
    }
  }

  /**
   * A proxy configured for the JVM (the {@code http.proxyHost} and {@code https.proxyHost} properties, with
   * {@code http.nonProxyHosts} cleared, and a default {@code ProxySelector}) never applies to a socket call: the
   * selector is never asked. The same settings take a TCP call (the JDK's client) to the bogus proxy
   */
  @Test
  void theJvmsProxyIsNotUsed() {
    String tcpUrl = PageEndpointFixture.renderUrl();
    MarinerConfig socketConfig = config();
    ProxySelector before = ProxySelector.getDefault();
    Map<String, String> properties = new LinkedHashMap<>();
    for (String name :
        List.of("http.proxyHost", "http.proxyPort", "https.proxyHost", "https.proxyPort", "http.nonProxyHosts")) {
      properties.put(name, System.getProperty(name));
    }
    AtomicInteger asked = new AtomicInteger();
    Proxy bogus = new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", 1));
    try {
      System.setProperty("http.proxyHost", "127.0.0.1");
      System.setProperty("http.proxyPort", "1");
      System.setProperty("https.proxyHost", "127.0.0.1");
      System.setProperty("https.proxyPort", "1");
      System.setProperty("http.nonProxyHosts", "");
      ProxySelector.setDefault(
          new ProxySelector() {
            @Override
            public List<Proxy> select(URI uri) {
              asked.incrementAndGet();
              return List.of(bogus);
            }

            @Override
            public void connectFailed(URI uri, SocketAddress address, IOException error) {}
          });
      for (String form : List.of(MarinerConfig.FORM_PIPE, MarinerConfig.FORM_JSON)) {
        PageResult result =
            pages(socketConfig.withForm(form))
                .render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
        assertThat(new String(result.body(), StandardCharsets.UTF_8))
            .as(form)
            .contains("<fixture-render app=\"cart\">");
      }
      assertThat(warnings).isEmpty();
      assertThat(asked).hasValue(0);
      // The control: over TCP the JDK's client asks the selector and goes to the bogus proxy
      PageResult tcp =
          pages(MarinerConfig.defaults().withUrl(tcpUrl).withSecret(SECRET))
              .render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
      assertThat(new String(tcp.body(), StandardCharsets.UTF_8)).doesNotContain("<fixture-render");
      assertThat(asked.get()).isPositive();
      assertThat(warnings).hasSize(1);
    } finally {
      ProxySelector.setDefault(before);
      properties.forEach(
          (name, value) -> {
            if (value == null) {
              System.clearProperty(name);
            } else {
              System.setProperty(name, value);
            }
          });
    }
  }

  /** As over TCP: the page as it was, its {@code ssr} islands left to the browser, one warning */
  @ParameterizedTest
  @ValueSource(strings = {"missing", "refused", "timeout", "secret", "json missing", "json timeout"})
  void failuresLeaveThePageToTheBrowser(String failure) throws Exception {
    MarinerConfig config = config();
    String marker = "";
    String reason;
    Path dir = null;
    if (failure.startsWith("json ")) {
      config = config.withForm(MarinerConfig.FORM_JSON);
    }
    switch (failure.replace("json ", "")) {
      case "missing" -> {
        dir = Files.createTempDirectory("mrn");
        config = config.withSocket(dir.resolve("none.sock").toString());
        reason = "the page endpoint did not answer (";
      }
      case "refused" -> {
        // A socket file nothing listens on any more
        dir = Files.createTempDirectory("mrn");
        Path path = dir.resolve("r.sock");
        try (ServerSocketChannel server = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
          server.bind(UnixDomainSocketAddress.of(path));
        }
        assertThat(path).exists();
        config = config.withSocket(path.toString());
        reason = "the page endpoint did not answer (";
      }
      case "timeout" -> {
        config = config.withTimeout(0.3);
        marker = "<!-- fixture:delay=1500 -->";
        reason = "the page endpoint did not answer within 0.3 s";
      }
      case "secret" -> {
        config = config.withSecret("wrong");
        reason = "the page endpoint answered 401";
      }
      default -> throw new IllegalArgumentException(failure);
    }
    String page =
        "<html><head></head><body>"
            + marker
            + IslandTag.island("cart", Map.of("n", 1), IslandOptions.defaults().withFallback("<p>fb</p>"))
            + IslandTag.island("cart", null, IslandOptions.defaults().withSsr(false))
            + "</body></html>";
    try {
      long start = System.nanoTime();
      PageResult result = pages(config).render(page.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
      assertThat(new String(result.body(), StandardCharsets.UTF_8))
          .isEqualTo(page.replace("<mariner-island ssr ", "<mariner-island "));
      assertThat(result.cacheControl()).isNull();
      assertThat(result.cookies()).isEmpty();
      assertThat(warnings).hasSize(1);
      assertThat(warnings.get(0))
          .startsWith("Mariner: the page endpoint failed, the page's islands render in the browser: ")
          .contains(reason);
      if (failure.endsWith("timeout")) {
        assertThat((System.nanoTime() - start) / 1_000_000).isLessThan(1200);
      }
    } finally {
      if (dir != null) {
        try (var files = Files.list(dir)) {
          for (Path file : files.toList()) {
            Files.delete(file);
          }
        }
        Files.delete(dir);
      }
    }
  }

  @Test
  void theTimeoutIsForTheFirstByteOnly() {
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
  @ValueSource(strings = {MarinerConfig.STREAM_BUFFERED, MarinerConfig.STREAM_IN_ORDER})
  void anAnswerThatBreaksOff(String mode) {
    byte[] page = marked("<!-- fixture:cut -->").getBytes(StandardCharsets.UTF_8);
    PipedPage piped = pages(config().withStream(mode)).pipe(page, PAGE_HEADERS, URL, REQUEST);
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    assertThatThrownBy(() -> piped.writeTo(out))
        .isInstanceOf(PageEndpointException.class)
        .hasMessageStartingWith("the page endpoint's answer broke off");
    assertThat(out.toString(StandardCharsets.UTF_8)).startsWith("<!doctype html>").doesNotContain("<mariner-island");
    assertThat(warnings).hasSize(1);
    assertThat(warnings.get(0)).startsWith("Mariner: the page endpoint's answer broke off, the page is cut short: ");
  }

  /** {@code MARINER_RENDER_SOCKET}, {@code mariner.render.socket} */
  @Test
  void theSetting() {
    assertThat(MarinerConfig.defaults().socket()).isEmpty();
    assertThat(MarinerConfig.fromEnv(Map.of()).socket()).isEmpty();
    assertThat(MarinerConfig.fromEnv(Map.of("MARINER_RENDER_SOCKET", " /run/mariner/m.sock ")).socket())
        .isEqualTo("/run/mariner/m.sock");
    assertThat(MarinerConfig.defaults().withSocket("/s").withBase("/shop").withTimeout(2).socket()).isEqualTo("/s");
    assertThat(MarinerConfig.defaults().withSocket(null).socket()).isEmpty();
    // The constructors without it: none
    assertThat(new MarinerConfig("u", "", 1, "", "buffered", "pipe", false, null, null).socket()).isEmpty();
    // Spring Boot binds MARINER_RENDER_SOCKET to mariner.render.socket
    MarinerProperties properties =
        new Binder(
                ConfigurationPropertySources.from(
                    new SystemEnvironmentPropertySource(
                        StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                        Map.<String, Object>of(
                            "MARINER_RENDER_URL", "http://localhost/mfe/_mariner/render",
                            "MARINER_RENDER_SOCKET", "/run/mariner/m.sock"))))
            .bind("mariner", Bindable.ofInstance(new MarinerProperties()))
            .get();
    assertThat(properties.getRender().getSocket()).isEqualTo("/run/mariner/m.sock");
    assertThat(properties.toConfig().socket()).isEqualTo("/run/mariner/m.sock");
    assertThat(properties.toConfig().url()).isEqualTo("http://localhost/mfe/_mariner/render");
    assertThat(new MarinerProperties().toConfig().socket()).isEmpty();
  }

  /**
   * {@code MARINER_RENDER_SOCKET_BUFFER}, {@code mariner.render.socket-buffer}: 128 KiB by default, {@code off} or
   * {@code 0} the system's, sizes with units; anything else one warning (where the client is made, only with a
   * socket), then the default
   */
  @Test
  void theBufferSetting() {
    int kib = 1024;
    for (String unset : new String[] {null, "", "  "}) {
      assertThat(MarinerConfig.socketBufferSize(unset)).as("[%s]", unset).isEqualTo(128 * kib);
    }
    for (String off : List.of("0", "off", "OFF", " Off ", "none", "false", "False", "no", "NO")) {
      assertThat(MarinerConfig.socketBufferSize(off)).as(off).isZero();
    }
    Map<String, Integer> sizes = new LinkedHashMap<>();
    sizes.put("131072", 128 * kib);
    sizes.put("1024", kib);
    sizes.put("128k", 128 * kib);
    sizes.put("128K", 128 * kib);
    sizes.put("128kb", 128 * kib);
    sizes.put("128KiB", 128 * kib);
    sizes.put(" 256k ", 256 * kib);
    sizes.put("1m", kib * kib);
    sizes.put("1MB", kib * kib);
    sizes.put("2mib", 2 * kib * kib);
    sizes.put("1k", kib);
    sizes.forEach(
        (value, bytes) -> {
          List<String> told = new ArrayList<>();
          assertThat(MarinerConfig.socketBufferSize(value, told::add)).as(value).isEqualTo(bytes);
          assertThat(told).as(value).isEmpty();
        });
    for (String bad :
        List.of(
            "1023", "abc", "1.5m", "-1", "128 k", "128g", "k", "0x400", "4096m", "99999999999999999999", "1,024")) {
      List<String> told = new ArrayList<>();
      assertThat(MarinerConfig.socketBufferSize(bad, told::add)).as(bad).isEqualTo(128 * kib);
      assertThat(told)
          .as(bad)
          .containsExactly(
              "Mariner: MARINER_RENDER_SOCKET_BUFFER="
                  + bad
                  + " is not a size (bytes, or a number with k or m, at least 1024, or off); 128 KiB is used");
    }
    // The config field: empty by default, the environment's, a copy's own over it
    assertThat(MarinerConfig.defaults().socketBuffer()).isEmpty();
    assertThat(MarinerConfig.fromEnv(Map.of()).socketBuffer()).isEmpty();
    MarinerConfig fromEnv = MarinerConfig.fromEnv(Map.of("MARINER_RENDER_SOCKET_BUFFER", " 64k "));
    assertThat(fromEnv.socketBuffer()).isEqualTo("64k");
    assertThat(fromEnv.withSocketBuffer("off").socketBuffer()).isEqualTo("off");
    assertThat(fromEnv.withSocketBuffer(null).socketBuffer()).isEmpty();
    assertThat(fromEnv.withSocket("/s").withStream("in-order").socketBuffer()).isEqualTo("64k");
    assertThat(new MarinerConfig("u", "", 1, "", "buffered", "pipe", false, null, null).socketBuffer()).isEmpty();
    // Spring Boot binds MARINER_RENDER_SOCKET_BUFFER to mariner.render.socket-buffer
    MarinerProperties properties =
        new Binder(
                ConfigurationPropertySources.from(
                    new SystemEnvironmentPropertySource(
                        StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                        Map.<String, Object>of(
                            "MARINER_RENDER_SOCKET", "/run/mariner/m.sock",
                            "MARINER_RENDER_SOCKET_BUFFER", "256k"))))
            .bind("mariner", Bindable.ofInstance(new MarinerProperties()))
            .get();
    assertThat(properties.getRender().getSocketBuffer()).isEqualTo("256k");
    assertThat(properties.toConfig().socketBuffer()).isEqualTo("256k");
    assertThat(new MarinerProperties().toConfig().socketBuffer()).isEmpty();
    // A value that is not a size: one warning where a socket's client is made, none over TCP (never read there)
    List<String> socketLog =
        logged(() -> assertThat(new PageClient(config().withSocketBuffer("lots")).socket()).isNotNull());
    assertThat(socketLog)
        .containsExactly(
            "Mariner: MARINER_RENDER_SOCKET_BUFFER=lots is not a size (bytes, or a number with k or m, at least 1024,"
                + " or off); 128 KiB is used");
    MarinerConfig tcp = MarinerConfig.defaults().withUrl(PageEndpointFixture.renderUrl()).withSecret(SECRET);
    assertThat(logged(() -> assertThat(new PageClient(tcp.withSocketBuffer("lots")).socket()).isNull())).isEmpty();
  }

  /**
   * A new connection's buffers, read from the client's own channel (Jetty's connect listener): raised to the size
   * before it connects where the system's are smaller (macOS: 8 KiB), never lowered (Linux: about 208 KiB), left as
   * they are with {@code off}; the connection kept for the next calls with them
   */
  @ParameterizedTest
  @ValueSource(strings = {"", "off", "0", "256k", "1k"})
  void aNewConnectionsBuffers(String setting) throws Exception {
    int size = MarinerConfig.socketBufferSize(setting);
    Map<String, Integer> system = systemBuffers();
    PageClient client = new PageClient(config().withSocketBuffer(setting));
    List<SocketChannel> channels = new CopyOnWriteArrayList<>();
    List<Map<String, Integer>> beforeConnecting = new CopyOnWriteArrayList<>();
    client
        .socket()
        .connector()
        .addEventListener(
            new ClientConnector.ConnectListener() {
              @Override
              public void onConnectBegin(SocketChannel channel, SocketAddress address) {
                beforeConnecting.add(buffersOf(channel));
              }

              @Override
              public void onConnectSuccess(SocketChannel channel) {
                channels.add(channel);
              }
            });
    for (String mode : List.of(MarinerConfig.STREAM_BUFFERED, MarinerConfig.STREAM_IN_ORDER)) {
      HttpResponse<InputStream> answer =
          client.pipe(new PageCall(PAGE.getBytes(StandardCharsets.UTF_8), URL, Map.of(), Map.of(), "", mode));
      try (InputStream body = answer.body()) {
        assertThat(new String(body.readAllBytes(), StandardCharsets.UTF_8)).contains("<fixture-render app=\"cart\">");
      }
    }
    PageAnswer posted = client.post(Map.of("html", PAGE, "request", Map.of("url", URL, "headers", Map.of())));
    assertThat(posted.html()).contains("<fixture-render app=\"cart\">");
    // Kept connections for the three calls, still open: usually one, a second when a call starts before Jetty has put
    // the connection back in its pool (it does so just after the answer's end), never one per call
    assertThat(channels).isNotEmpty().hasSizeLessThan(3);
    assertThat(beforeConnecting).hasSameSizeAs(channels);
    boolean mac = System.getProperty("os.name").toLowerCase(Locale.ROOT).contains("mac");
    for (int i = 0; i < channels.size(); i++) {
      SocketChannel channel = channels.get(i);
      assertThat(channel.isOpen()).isTrue();
      Map<String, Integer> kept = buffersOf(channel);
      Map<String, Integer> before = beforeConnecting.get(i);
      for (String option : system.keySet()) {
        int was = system.get(option);
        if (size == 0 || was >= size) {
          assertThat(kept.get(option)).as(option).isEqualTo(was);
          assertThat(before.get(option)).as(option).isEqualTo(was);
        } else if (mac) {
          // macOS's own (net.local.stream.recvspace and sendspace: 8 KiB) raised to the size
          assertThat(kept.get(option)).as(option).isEqualTo(size);
          assertThat(before.get(option)).as(option).isEqualTo(size);
        } else {
          // Linux reads back twice what was set
          assertThat(kept.get(option)).as(option).isGreaterThanOrEqualTo(size);
          assertThat(before.get(option)).as(option).isGreaterThanOrEqualTo(size);
        }
      }
      if (mac && setting.isEmpty()) {
        assertThat(kept.values()).allSatisfy(bytes -> assertThat(bytes).isGreaterThanOrEqualTo(128 * 1024));
      }
    }
  }

  /**
   * The function the connector calls on each new channel: each buffer raised where smaller, never lowered; one that
   * cannot be read or set left as it is, one warning per process, never a failure
   */
  @Test
  void raisingTheBuffers() throws Exception {
    Map<String, Integer> system = systemBuffers();
    try (SocketChannel channel = SocketChannel.open(StandardProtocolFamily.UNIX)) {
      SocketClient.raiseBuffers(channel, 1024);
      assertThat(buffersOf(channel)).isEqualTo(system);
      SocketClient.raiseBuffers(channel, 192 * 1024);
      Map<String, Integer> raised = buffersOf(channel);
      for (String option : system.keySet()) {
        assertThat(raised.get(option)).as(option).isGreaterThanOrEqualTo(Math.max(192 * 1024, system.get(option)));
      }
      SocketClient.raiseBuffers(channel, 1024);
      assertThat(buffersOf(channel)).isEqualTo(raised);
    }
    SocketChannel closed = SocketChannel.open(StandardProtocolFamily.UNIX);
    closed.close();
    boolean warned = SocketClient.BUFFER_WARNED.getAndSet(false);
    try {
      List<String> log =
          logged(
              () -> {
                SocketClient.raiseBuffers(closed, 128 * 1024);
                SocketClient.raiseBuffers(closed, 128 * 1024);
              });
      assertThat(log)
          .containsExactly(
              "Mariner: the socket's SO_RCVBUF could not be raised to 131072 bytes"
                  + " (java.nio.channels.ClosedChannelException); the connection keeps the system's");
    } finally {
      SocketClient.BUFFER_WARNED.set(warned);
    }
  }

  /** Over TCP nothing of it: the JDK's client, no socket client, the setting never read */
  @Test
  void tcpCallsAreUntouched() {
    MarinerConfig tcp = MarinerConfig.defaults().withUrl(PageEndpointFixture.renderUrl()).withSecret(SECRET);
    for (String setting : List.of("", "off", "1m")) {
      PageClient client = new PageClient(tcp.withSocketBuffer(setting));
      assertThat(client.socket()).as(setting).isNull();
      PageResult result =
          new MarinerPages(tcp, client, warnings::add)
              .render(PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
      Map<String, Object> echo = echoOf(new String(result.body(), StandardCharsets.UTF_8));
      assertThat(echo).doesNotContainKey("socket");
    }
    assertThat(warnings).isEmpty();
  }

  /** A fresh Unix socket's buffers: the system's */
  static Map<String, Integer> systemBuffers() throws IOException {
    try (SocketChannel probe = SocketChannel.open(StandardProtocolFamily.UNIX)) {
      return buffersOf(probe);
    }
  }

  static Map<String, Integer> buffersOf(SocketChannel channel) {
    try {
      Map<String, Integer> buffers = new LinkedHashMap<>();
      buffers.put("SO_RCVBUF", channel.getOption(StandardSocketOptions.SO_RCVBUF));
      buffers.put("SO_SNDBUF", channel.getOption(StandardSocketOptions.SO_SNDBUF));
      return buffers;
    } catch (IOException error) {
      throw new AssertionError(error);
    }
  }

  /**
   * Jetty is an optional dependency: without it on the classpath the TCP calls work as ever (the JDK's client), and a
   * socket is one warning when the client is made, then each call a failure naming what is missing
   */
  @Test
  void withoutJettyOnTheClasspath() throws Exception {
    ClassLoader loader = new WithoutJetty(getClass().getClassLoader());
    assertThatThrownBy(() -> loader.loadClass("org.eclipse.jetty.client.HttpClient"))
        .isInstanceOf(ClassNotFoundException.class);
    Class<?> configType = loader.loadClass("mariner.spring.MarinerConfig");
    assertThat(configType).isNotSameAs(MarinerConfig.class);
    Class<?> clientType = loader.loadClass("mariner.spring.PageClient");
    Class<?> pagesType = loader.loadClass("mariner.spring.MarinerPages");
    PageEndpointFixture.Socket fake = PageEndpointFixture.socket();
    Map<String, Map<String, String>> environments =
        Map.of(
            "tcp",
            Map.of("MARINER_RENDER_URL", PageEndpointFixture.renderUrl(), "MARINER_RENDER_SECRET", SECRET),
            "socket",
            Map.of(
                "MARINER_RENDER_URL", fake.url(),
                "MARINER_RENDER_SECRET", SECRET,
                "MARINER_RENDER_SOCKET", fake.path()));
    Map<String, String> bodies = new LinkedHashMap<>();
    Map<String, List<String>> logs = new LinkedHashMap<>();
    for (Map.Entry<String, Map<String, String>> environment : environments.entrySet()) {
      Object config = configType.getMethod("fromEnv", Map.class).invoke(null, environment.getValue());
      List<Object> client = new ArrayList<>();
      logs.put(
          environment.getKey(),
          logged(
              () -> {
                try {
                  client.add(clientType.getConstructor(configType).newInstance(config));
                } catch (ReflectiveOperationException error) {
                  throw new AssertionError(error);
                }
              }));
      Consumer<String> warn = warnings::add;
      Object pages =
          pagesType.getConstructor(configType, clientType, Consumer.class).newInstance(config, client.get(0), warn);
      Object result =
          pagesType
              .getMethod("render", byte[].class, Function.class, String.class, Map.class)
              .invoke(pages, PAGE.getBytes(StandardCharsets.UTF_8), PAGE_HEADERS, URL, REQUEST);
      byte[] body = (byte[]) result.getClass().getMethod("body").invoke(result);
      bodies.put(environment.getKey(), new String(body, StandardCharsets.UTF_8));
    }
    String missing =
        "MARINER_RENDER_SOCKET needs Jetty's HTTP client (org.eclipse.jetty:jetty-client) on the classpath";
    assertThat(bodies.get("tcp")).contains("<fixture-render app=\"cart\">");
    assertThat(logs.get("tcp")).isEmpty();
    assertThat(bodies.get("socket")).isEqualTo(PAGE.replace("<mariner-island ssr ", "<mariner-island "));
    assertThat(logs.get("socket")).containsExactly("Mariner: " + missing + "; the islands render in the browser");
    assertThat(warnings)
        .containsExactly("Mariner: the page endpoint failed, the page's islands render in the browser: " + missing);
  }

  /** The package's own classes defined again, Jetty's not found: an app without it */
  static final class WithoutJetty extends ClassLoader {

    WithoutJetty(ClassLoader parent) {
      super(parent);
    }

    @Override
    protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
      synchronized (getClassLoadingLock(name)) {
        if (name.startsWith("org.eclipse.jetty.")) {
          throw new ClassNotFoundException(name);
        }
        if (!name.startsWith("mariner.spring.")) {
          return super.loadClass(name, resolve);
        }
        Class<?> loaded = findLoadedClass(name);
        if (loaded == null) {
          byte[] bytes;
          try (InputStream in = getParent().getResourceAsStream(name.replace('.', '/') + ".class")) {
            if (in == null) {
              throw new ClassNotFoundException(name);
            }
            bytes = in.readAllBytes();
          } catch (IOException error) {
            throw new ClassNotFoundException(name, error);
          }
          loaded = defineClass(name, bytes, 0, bytes.length);
        }
        if (resolve) {
          resolveClass(loaded);
        }
        return loaded;
      }
    }
  }
}

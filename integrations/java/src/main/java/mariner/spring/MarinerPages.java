package mariner.spring;

import java.io.IOException;
import java.io.InputStream;
import java.net.http.HttpHeaders;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The page endpoint's side in the backend: which responses are pages, the call (the page piped through the endpoint,
 * or posted in its JSON form with {@code form} {@link MarinerConfig#FORM_JSON}), the answer's headers to apply, and
 * the failure path (the page as it was, its {@code ssr} islands left to the browser). {@link #pipe} and {@link #render}
 * never throw.
 */
public final class MarinerPages {

  /** The request header Mariner in front sends ({@code sail serve --proxy}, {@code sail dev --proxy}) */
  public static final String PROXY_HEADER = "mariner-proxy";

  /** The response header telling Mariner in front the page base */
  public static final String BASE_HEADER = "Mariner-Base";

  /** The response header telling Mariner in front to answer an island's redirect as the page's */
  public static final String REDIRECTS_HEADER = "Mariner-Island-Redirects";

  private static final List<String> PAGE_HEADERS = List.of("cache-control", "content-security-policy", "vary");
  private static final byte[] ISLAND = "<mariner-island".getBytes(StandardCharsets.US_ASCII);
  private static final byte[] SSR_FORM = "<mariner-island ssr ".getBytes(StandardCharsets.US_ASCII);
  private static final byte[] CLIENT_FORM = "<mariner-island ".getBytes(StandardCharsets.US_ASCII);
  private static final Pattern CHARSET = Pattern.compile("charset\\s*=\\s*\"?([^\\s;\"]+)", Pattern.CASE_INSENSITIVE);
  private static final JsonMapper JSON = JsonMapper.builder().build();

  private final MarinerConfig config;
  private final PageClient client;
  private final Consumer<String> warn;

  public MarinerPages(MarinerConfig config) {
    this(config, new PageClient(config), null);
  }

  /**
   * The JSON form is buffered only: with a streamed mode its config's {@code stream} is buffered, and one warning goes
   * out here
   *
   * @param warn where the warnings go (null: the JDK's {@code System.Logger} named {@code mariner})
   */
  public MarinerPages(MarinerConfig config, PageClient client, Consumer<String> warn) {
    System.Logger logger = System.getLogger("mariner");
    this.warn = warn != null ? warn : message -> logger.log(System.Logger.Level.WARNING, message);
    if (config.form().equals(MarinerConfig.FORM_JSON) && !config.stream().equals(MarinerConfig.STREAM_BUFFERED)) {
      this.warn.accept("Mariner: the JSON form is buffered only; MARINER_STREAM=" + config.stream() + " is ignored");
      config = config.withStream(MarinerConfig.STREAM_BUFFERED);
    }
    this.config = config;
    this.client = client;
  }

  public MarinerConfig config() {
    return config;
  }

  /** Mariner is in front (the request's {@code Mariner-Proxy} header, or {@code MARINER_PROXY}): it renders the page */
  public boolean proxied(Map<String, String> requestHeaders) {
    String header = requestHeaders.get(PROXY_HEADER);
    return config.proxy() || (header != null && !header.isBlank());
  }

  /** Proxy mode: the {@code Mariner-Base} to add to a response, null when none is configured or it has one */
  public String proxyBase(Function<String, String> responseHeader) {
    if (config.base().isEmpty() || !isHtml(responseHeader) || responseHeader.apply(BASE_HEADER) != null) {
      return null;
    }
    return config.base();
  }

  /**
   * Proxy mode: {@code Mariner-Island-Redirects: 1} is to be added to a response: an HTML page without one, with
   * {@link MarinerConfig#islandRedirects}
   */
  public boolean proxyRedirects(Function<String, String> responseHeader) {
    return config.islandRedirects() && isHtml(responseHeader) && responseHeader.apply(REDIRECTS_HEADER) == null;
  }

  /** An HTML page (or a response of no type), not a download */
  public static boolean isHtml(Function<String, String> header) {
    String disposition = header.apply("Content-Disposition");
    if (disposition != null && disposition.trim().toLowerCase(Locale.ROOT).startsWith("attachment")) {
      return false;
    }
    String type = header.apply("Content-Type");
    return type == null || type.trim().toLowerCase(Locale.ROOT).startsWith("text/html");
  }

  /**
   * A response the middleware renders: a 200 HTML page to a request that is not {@code HEAD}, not compressed, not a
   * file (a response with {@code Accept-Ranges}, what file responses send)
   */
  public static boolean isPage(String method, int status, Function<String, String> header) {
    if ("HEAD".equalsIgnoreCase(method) || status != 200 || !isHtml(header)) {
      return false;
    }
    String encoding = header.apply("Content-Encoding");
    if (encoding != null && !encoding.isBlank() && !"identity".equalsIgnoreCase(encoding.trim())) {
      return false;
    }
    String ranges = header.apply("Accept-Ranges");
    return ranges == null || ranges.isBlank() || "none".equalsIgnoreCase(ranges.trim());
  }

  /**
   * The page through the page endpoint's pipe: its {@code ssr} islands rendered, the answer's first part read (the
   * timeout bounds the call until its headers), the rest read as {@link PipedPage#writeTo} writes it; or the page as
   * it was with those islands left to the browser (one warning) when anything fails before that first part; unchanged
   * when it holds no {@code <mariner-island} (in any case), no call made. Never throws. With {@code form}
   * {@link MarinerConfig#FORM_JSON} the page is posted in the JSON form instead ({@link #render}'s), the answer's page
   * whole, its length known. With {@link MarinerConfig#islandRedirects}, a page whose island redirected while it
   * rendered is that redirect instead ({@link PipedPage#redirect}; buffered answers only).
   *
   * @param responseHeader the response's headers by name (any case; several values joined with {@code ", "})
   * @param url the visitor's URL, absolute
   * @param requestHeaders the request's headers, names lower case
   */
  public PipedPage pipe(
      byte[] body, Function<String, String> responseHeader, String url, Map<String, String> requestHeaders) {
    return piped(body, responseHeader, url, requestHeaders, config.islandRedirects());
  }

  private PipedPage piped(
      byte[] body,
      Function<String, String> responseHeader,
      String url,
      Map<String, String> requestHeaders,
      boolean redirects) {
    if (config.form().equals(MarinerConfig.FORM_JSON)) {
      return posted(body, responseHeader, url, requestHeaders, redirects);
    }
    if (indexOf(body, ISLAND, true, 0) < 0) {
      return PipedPage.whole(body, false);
    }
    HttpResponse<InputStream> answer = null;
    try {
      Charset charset = charsetOf(responseHeader.apply("Content-Type"));
      boolean utf8 = charset.equals(StandardCharsets.UTF_8);
      Map<String, String> pageHeaders = new LinkedHashMap<>();
      for (String name : PAGE_HEADERS) {
        String value = responseHeader.apply(name);
        if (value != null && !value.isEmpty()) {
          pageHeaders.put(name, value);
        }
      }
      if (!config.base().isEmpty() && (!config.base().startsWith("/") || config.base().startsWith("//"))) {
        throw new PageEndpointException("MARINER_BASE is not a path starting with /: " + config.base());
      }
      byte[] page = utf8 ? body : utf8(body, charset);
      PageCall call = new PageCall(page, url, forwarded(requestHeaders), pageHeaders, config.base(), config.stream());
      answer = client.pipe(call);
      String redirect = answer.headers().firstValue(PageClient.ISLAND_REDIRECT_HEADER).orElse("");
      if (redirects && !redirect.isEmpty()) {
        PageClient.drain(answer.body());
        return PipedPage.redirected(redirect, answer.headers().allValues("Set-Cookie"));
      }
      // Nothing goes to the visitor before the answer's first part came: an answer that ends before it is a failure
      byte[] buffer = new byte[PipedPage.PART_SIZE];
      int read;
      try {
        read = answer.body().read(buffer);
      } catch (IOException error) {
        throw new PageEndpointException("the answer broke off before its first byte (" + reasonOf(error) + ")");
      }
      if (read < 0) {
        throw new PageEndpointException("the answer is empty");
      }
      HttpHeaders headers = answer.headers();
      long length = headers.firstValueAsLong("Content-Length").orElse(-1);
      String vary = joined(headers.allValues("Vary"));
      String report = joined(headers.allValues(PageClient.ISLAND_ERRORS_HEADER));
      if (report != null) {
        warn.accept("Mariner: islands left to the browser: " + islandErrors(report));
      }
      Recoder recoder = utf8 ? null : new Recoder(charset);
      byte[] first = recoder == null ? buffer : recoder.part(buffer, 0, read);
      return new PipedPage(
          first,
          recoder == null ? read : first.length,
          answer.body(),
          recoder,
          joined(headers.allValues("Cache-Control")),
          vary == null ? null : mergedVary(responseHeader.apply("Vary"), vary),
          headers.allValues("Set-Cookie"),
          headers.firstValue("X-Accel-Buffering").orElse(null),
          utf8 ? length : -1,
          length < 0,
          true,
          warn,
          null);
    } catch (PageEndpointException | RuntimeException error) {
      if (answer != null) {
        PageClient.close(answer.body());
      }
      warn.accept("Mariner: the page endpoint failed, the page's islands render in the browser: " + error.getMessage());
      byte[] stripped = withoutSsr(body);
      return PipedPage.whole(stripped, stripped != body);
    }
  }

  /**
   * {@link #pipe} read whole, for a caller that needs the page's bytes: the page with its {@code ssr} islands
   * rendered (as far as it came when the answer broke off, one warning), or as it was with those islands left to the
   * browser (one warning); unchanged when it holds no island. Never throws. With {@code form}
   * {@link MarinerConfig#FORM_JSON}: the page posted in the JSON form, one call within the timeout, its answer's
   * {@code html} in the page's charset, the islands with an {@code error} logged in one warning.
   * {@link MarinerConfig#islandRedirects} does not apply: it gives the page.
   *
   * @param responseHeader the response's headers by name (any case; several values joined with {@code ", "})
   * @param requestHeaders the request's headers, names lower case
   */
  public PageResult render(
      byte[] body, Function<String, String> responseHeader, String url, Map<String, String> requestHeaders) {
    PipedPage page = piped(body, responseHeader, url, requestHeaders, false);
    return new PageResult(
        page.readAll(), page.cacheControl(), page.vary(), page.cookies(), page.accelBuffering(), page.changed());
  }

  /**
   * The JSON form's call: the page in {@code html}, the answer applied (with {@code redirects}, an island's redirect in
   * place of the page), or the failure path
   */
  private PipedPage posted(
      byte[] body,
      Function<String, String> responseHeader,
      String url,
      Map<String, String> requestHeaders,
      boolean redirects) {
    try {
      if (indexOf(body, ISLAND, true, 0) < 0) {
        return PipedPage.whole(body, false);
      }
      Charset charset = charsetOf(responseHeader.apply("Content-Type"));
      String html = decode(body, charset);
      Map<String, Object> payload = new LinkedHashMap<>();
      payload.put("html", html);
      payload.put("request", Map.of("url", url, "headers", forwarded(requestHeaders)));
      Map<String, String> pageHeaders = new LinkedHashMap<>();
      for (String name : PAGE_HEADERS) {
        String value = responseHeader.apply(name);
        if (value != null && !value.isEmpty()) {
          pageHeaders.put(name, value);
        }
      }
      if (!pageHeaders.isEmpty()) {
        payload.put("headers", pageHeaders);
      }
      if (!config.base().isEmpty()) {
        if (!config.base().startsWith("/") || config.base().startsWith("//")) {
          throw new PageEndpointException("MARINER_BASE is not a path starting with /: " + config.base());
        }
        payload.put("base", config.base());
      }
      PageAnswer answer = client.post(payload);
      if (redirects && answer.redirect() != null && !answer.redirect().isEmpty()) {
        return PipedPage.redirected(answer.redirect(), answer.cookies());
      }
      List<String> left = new ArrayList<>();
      for (Map<String, Object> island : answer.islands()) {
        Object error = island.get("error");
        if (error != null && !"".equals(error)) {
          Object id = island.get("id");
          left.add(island.get("app") + (id == null ? "" : " (" + id + ")") + ": " + error);
        }
      }
      if (!left.isEmpty()) {
        warn.accept("Mariner: islands left to the browser: " + String.join("; ", left));
      }
      String vary = answer.vary() == null ? null : mergedVary(responseHeader.apply("Vary"), answer.vary());
      return PipedPage.whole(answer.html().getBytes(charset), answer.cacheControl(), vary, answer.cookies());
    } catch (PageEndpointException | RuntimeException error) {
      warn.accept("Mariner: the page endpoint failed, the page's islands render in the browser: " + error.getMessage());
      byte[] stripped = withoutSsr(body);
      return PipedPage.whole(stripped, stripped != body);
    }
  }

  /** The configured request headers, the {@code Cookie} header with only the configured cookies */
  Map<String, String> forwarded(Map<String, String> requestHeaders) {
    Map<String, String> out = new LinkedHashMap<>();
    for (String name : config.forwardHeaders()) {
      String value = requestHeaders.get(name);
      if (name.isEmpty() || value == null || value.isEmpty()) {
        continue;
      }
      if (name.equals("cookie") && config.forwardCookies() != null) {
        List<String> kept = new ArrayList<>();
        for (String pair : value.split(";")) {
          String cookie = pair.trim();
          String cookieName = cookie.split("=", 2)[0].trim();
          if (config.forwardCookies().contains(cookieName)) {
            kept.add(cookie);
          }
        }
        value = String.join("; ", kept);
        if (value.isEmpty()) {
          continue;
        }
      }
      out.put(name, value);
    }
    return out;
  }

  /** The page's {@code Vary} with the answer's names added once each ({@code *} stays {@code *}); null: unchanged */
  static String mergedVary(String page, String answer) {
    Set<String> known = new LinkedHashSet<>();
    List<String> names = new ArrayList<>();
    for (String name : (page == null ? "" : page).split(",")) {
      String trimmed = name.trim();
      if (!trimmed.isEmpty() && known.add(trimmed.toLowerCase(Locale.ROOT))) {
        names.add(trimmed);
      }
    }
    if (known.contains("*")) {
      return null;
    }
    boolean added = false;
    for (String name : answer.split(",")) {
      String trimmed = name.trim();
      if (!trimmed.isEmpty() && known.add(trimmed.toLowerCase(Locale.ROOT))) {
        names.add(trimmed);
        added = true;
      }
    }
    return added ? String.join(", ", names) : null;
  }

  /**
   * The islands of {@code Mariner-Island-Errors}, {@code app (id): error; …} (the header as it came when it is not
   * that JSON)
   */
  static String islandErrors(String report) {
    JsonNode islands;
    try {
      islands = JSON.readTree(report);
    } catch (RuntimeException error) {
      return report;
    }
    if (islands == null || !islands.isArray()) {
      return report;
    }
    List<String> left = new ArrayList<>();
    for (JsonNode island : islands) {
      if (island.isObject()) {
        String id = island.path("id").asString("");
        String name = island.path("app").asString("?") + (id.isEmpty() ? "" : " (" + id + ")");
        left.add(name + ": " + island.path("error").asString(""));
      }
    }
    return String.join("; ", left);
  }

  /** Every {@code <mariner-island ssr } made {@code <mariner-island }: those islands mount in the browser */
  public static byte[] withoutSsr(byte[] body) {
    int at = indexOf(body, SSR_FORM, false, 0);
    if (at < 0) {
      return body;
    }
    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream(body.length);
    int from = 0;
    while (at >= 0) {
      out.write(body, from, at - from);
      out.write(CLIENT_FORM, 0, CLIENT_FORM.length);
      from = at + SSR_FORM.length;
      at = indexOf(body, SSR_FORM, false, from);
    }
    out.write(body, from, body.length - from);
    return out.toByteArray();
  }

  private static int indexOf(byte[] body, byte[] needle, boolean anyCase, int from) {
    outer:
    for (int i = from; i <= body.length - needle.length; i++) {
      for (int j = 0; j < needle.length; j++) {
        byte b = body[i + j];
        if (anyCase && b >= 'A' && b <= 'Z') {
          b = (byte) (b + 32);
        }
        if (b != needle[j]) {
          continue outer;
        }
      }
      return i;
    }
    return -1;
  }

  /** The page's charset ({@code Content-Type}'s, else UTF-8); one Java cannot write is a failure */
  private static Charset charsetOf(String contentType) {
    Matcher match = CHARSET.matcher(contentType == null ? "" : contentType);
    if (!match.find()) {
      return StandardCharsets.UTF_8;
    }
    Charset charset;
    try {
      charset = Charset.forName(match.group(1));
    } catch (RuntimeException error) {
      throw new IllegalArgumentException("the page's charset " + match.group(1) + " is not known");
    }
    if (!charset.canEncode()) {
      throw new IllegalArgumentException("the page's charset " + match.group(1) + " cannot be written");
    }
    return charset;
  }

  /** The page in UTF-8, as the page endpoint takes it */
  private static byte[] utf8(byte[] body, Charset charset) throws PageEndpointException {
    CharsetDecoder decoder =
        charset.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT);
    try {
      ByteBuffer page = StandardCharsets.UTF_8.encode(decoder.decode(ByteBuffer.wrap(body)));
      byte[] bytes = new byte[page.remaining()];
      page.get(bytes);
      return bytes;
    } catch (CharacterCodingException error) {
      throw new PageEndpointException("the page is not " + charset.name() + " text");
    }
  }

  /** The page as text, for the JSON form's {@code html} */
  private static String decode(byte[] body, Charset charset) throws PageEndpointException {
    CharsetDecoder decoder =
        charset.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT);
    try {
      return decoder.decode(ByteBuffer.wrap(body)).toString();
    } catch (CharacterCodingException error) {
      throw new PageEndpointException("the page is not " + charset.name() + " text");
    }
  }

  private static String joined(List<String> values) {
    return values.isEmpty() ? null : String.join(", ", values);
  }

  private static String reasonOf(IOException error) {
    return error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
  }
}

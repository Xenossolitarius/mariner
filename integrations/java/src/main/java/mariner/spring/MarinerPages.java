package mariner.spring;

import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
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

/**
 * The page endpoint's side in the backend: which responses are pages, the call, the answer to apply, and the
 * failure path (the page as it was, its {@code ssr} islands left to the browser). {@link #render} never throws.
 */
public final class MarinerPages {

  /** The request header Mariner in front sends ({@code sail serve --proxy}, {@code sail dev --proxy}) */
  public static final String PROXY_HEADER = "mariner-proxy";

  /** The response header telling Mariner in front the page base */
  public static final String BASE_HEADER = "Mariner-Base";

  private static final List<String> PAGE_HEADERS = List.of("cache-control", "content-security-policy", "vary");
  private static final byte[] ISLAND = "<mariner-island".getBytes(StandardCharsets.US_ASCII);
  private static final byte[] SSR_FORM = "<mariner-island ssr ".getBytes(StandardCharsets.US_ASCII);
  private static final byte[] CLIENT_FORM = "<mariner-island ".getBytes(StandardCharsets.US_ASCII);
  private static final Pattern CHARSET = Pattern.compile("charset\\s*=\\s*\"?([^\\s;\"]+)", Pattern.CASE_INSENSITIVE);

  private final MarinerConfig config;
  private final PageClient client;
  private final Consumer<String> warn;

  public MarinerPages(MarinerConfig config) {
    this(config, new PageClient(config), null);
  }

  /**
   * @param warn where the warnings go (null: the JDK's {@code System.Logger} named {@code mariner})
   */
  public MarinerPages(MarinerConfig config, PageClient client, Consumer<String> warn) {
    this.config = config;
    this.client = client;
    System.Logger logger = System.getLogger("mariner");
    this.warn = warn != null ? warn : message -> logger.log(System.Logger.Level.WARNING, message);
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
   * The page with its {@code ssr} islands rendered, or as it was with those islands left to the browser (one
   * warning); unchanged when it holds no island
   *
   * @param responseHeader the response's headers by name (any case; several values joined with {@code ", "})
   * @param requestHeaders the request's headers, names lower case
   */
  public PageResult render(
      byte[] body, Function<String, String> responseHeader, String url, Map<String, String> requestHeaders) {
    try {
      if (indexOf(body, ISLAND, true, 0) < 0) {
        return PageResult.unchanged(body);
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
      return new PageResult(answer.html().getBytes(charset), answer.cacheControl(), vary, answer.cookies(), true);
    } catch (PageEndpointException | RuntimeException error) {
      warn.accept("Mariner: the page endpoint failed, the page's islands render in the browser: " + error.getMessage());
      byte[] stripped = withoutSsr(body);
      return new PageResult(stripped, null, null, List.of(), stripped != body);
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

  private static Charset charsetOf(String contentType) {
    Matcher match = CHARSET.matcher(contentType == null ? "" : contentType);
    if (match.find()) {
      try {
        return Charset.forName(match.group(1));
      } catch (RuntimeException error) {
        throw new IllegalArgumentException("the page's charset " + match.group(1) + " is not known");
      }
    }
    return StandardCharsets.UTF_8;
  }

  private static String decode(byte[] body, Charset charset) throws PageEndpointException {
    CharsetDecoder decoder =
        charset.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT);
    try {
      return decoder.decode(ByteBuffer.wrap(body)).toString();
    } catch (CharacterCodingException error) {
      throw new PageEndpointException("the page is not " + charset.name() + " text");
    }
  }
}

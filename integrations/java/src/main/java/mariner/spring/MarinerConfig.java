package mariner.spring;

import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;

/**
 * Where the render service is and what goes to it.
 *
 * @param url the render endpoint ({@code …/_mariner/render}, {@code MARINER_RENDER_URL}); the page endpoint is its
 *     sibling, the trailing {@code /render} replaced with {@code /page}. Empty: nothing is rendered on the server,
 *     the islands mount in the browser
 * @param secret sent as {@code Authorization: Bearer} ({@code MARINER_RENDER_SECRET})
 * @param timeout seconds until the page endpoint's answer's first byte, its headers ({@code MARINER_RENDER_TIMEOUT},
 *     1.5): connecting, sending the page and Mariner's render (a buffered page) or its first part (a streamed one);
 *     none after it. The JSON form: seconds the page endpoint has to answer, the whole answer
 * @param base the page base of the apps' routes ({@code MARINER_BASE})
 * @param stream how the page endpoint sends the page back ({@code MARINER_STREAM}): {@link #STREAM_BUFFERED},
 *     {@link #STREAM_IN_ORDER}, {@link #STREAM_ANY_ORDER}, read by {@link #streamMode}
 * @param form the page endpoint's form the call takes ({@code MARINER_PAGE_FORM}): {@link #FORM_PIPE} (the default)
 *     or {@link #FORM_JSON} (buffered only), read by {@link #pageForm}
 * @param proxy Mariner is in front of every request ({@code MARINER_PROXY}): it renders the page itself
 * @param forwardHeaders the request headers sent along, lower case
 * @param forwardCookies the cookies of the forwarded {@code Cookie} header; null: all of them
 */
public record MarinerConfig(
    String url,
    String secret,
    double timeout,
    String base,
    String stream,
    String form,
    boolean proxy,
    List<String> forwardHeaders,
    List<String> forwardCookies) {

  /** The request headers sent along with the page by default (the Laravel package's {@code forward_headers}) */
  public static final List<String> DEFAULT_FORWARD_HEADERS =
      List.of("cookie", "mariner-release", "accept-language", "user-agent");

  /** Seconds until the page endpoint's answer's first byte by default */
  public static final double DEFAULT_TIMEOUT = 1.5;

  /** The page rendered whole, then sent */
  public static final String STREAM_BUFFERED = "buffered";

  /** The page streamed top to bottom, each island in its place once its app's HTML came */
  public static final String STREAM_IN_ORDER = "in-order";

  /** The page streamed with each island's fallback, then each app's HTML as its render finishes */
  public static final String STREAM_ANY_ORDER = "any-order";

  /** The page endpoint's pipe: the page's bytes as the body, the answer the page itself (the default) */
  public static final String FORM_PIPE = "pipe";

  /**
   * The page endpoint's JSON form: the page in {@code html} with the request, the answer JSON (each island's result,
   * {@code rendered}); buffered only
   */
  public static final String FORM_JSON = "json";

  private static final Set<String> TRUE = Set.of("1", "true", "on", "yes");

  public MarinerConfig {
    url = url == null ? "" : url.trim();
    secret = secret == null ? "" : secret.trim();
    timeout = timeout > 0 && Double.isFinite(timeout) ? timeout : DEFAULT_TIMEOUT;
    base = base == null ? "" : base.trim();
    stream = streamMode(stream);
    form = pageForm(form, MarinerConfig::warn);
    forwardHeaders =
        forwardHeaders == null
            ? DEFAULT_FORWARD_HEADERS
            : forwardHeaders.stream().map(name -> name.trim().toLowerCase(Locale.ROOT)).toList();
    forwardCookies = forwardCookies == null ? null : List.copyOf(forwardCookies);
  }

  /** The settings through the pipe ({@link #FORM_PIPE}) */
  public MarinerConfig(
      String url,
      String secret,
      double timeout,
      String base,
      String stream,
      boolean proxy,
      List<String> forwardHeaders,
      List<String> forwardCookies) {
    this(url, secret, timeout, base, stream, FORM_PIPE, proxy, forwardHeaders, forwardCookies);
  }

  /** No render service: every island mounts in the browser */
  public static MarinerConfig defaults() {
    return new MarinerConfig("", "", DEFAULT_TIMEOUT, "", STREAM_BUFFERED, FORM_PIPE, false, null, null);
  }

  /** The settings the process's environment gives */
  public static MarinerConfig fromEnv() {
    return fromEnv(System.getenv());
  }

  /** The settings an environment gives, with the Laravel package's names */
  public static MarinerConfig fromEnv(Map<String, String> env) {
    return new MarinerConfig(
        env.getOrDefault("MARINER_RENDER_URL", ""),
        env.getOrDefault("MARINER_RENDER_SECRET", ""),
        seconds(env.get("MARINER_RENDER_TIMEOUT")),
        env.getOrDefault("MARINER_BASE", ""),
        env.get("MARINER_STREAM"),
        env.get("MARINER_PAGE_FORM"),
        truthy(env.get("MARINER_PROXY")),
        null,
        null);
  }

  /**
   * {@code MARINER_STREAM} read as the Laravel package reads its stream setting: {@code in-order} is
   * {@link #STREAM_IN_ORDER}; {@code any-order}, {@code stream} or a true value ({@code 1}, {@code true}, {@code on},
   * {@code yes}) {@link #STREAM_ANY_ORDER}; anything else (none too) {@link #STREAM_BUFFERED}
   */
  public static String streamMode(String value) {
    String text = value == null ? "" : value.trim().toLowerCase(Locale.ROOT);
    if (text.equals(STREAM_IN_ORDER)) {
      return STREAM_IN_ORDER;
    }
    if (text.equals(STREAM_ANY_ORDER) || text.equals("stream") || truthy(text)) {
      return STREAM_ANY_ORDER;
    }
    return STREAM_BUFFERED;
  }

  /**
   * {@code MARINER_PAGE_FORM}: {@code json} (in any case) is {@link #FORM_JSON}; anything else (none too)
   * {@link #FORM_PIPE}. A value that is neither {@code pipe} nor {@code json} is warned about once where the config is
   * made (the {@code System.Logger} {@code mariner})
   */
  public static String pageForm(String value) {
    return pageForm(value, null);
  }

  /** {@link #pageForm(String)}, a value that is neither form told to {@code warn} (null: none) */
  static String pageForm(String value, Consumer<String> warn) {
    String text = value == null ? "" : value.trim().toLowerCase(Locale.ROOT);
    if (text.equals(FORM_JSON)) {
      return FORM_JSON;
    }
    if (!text.isEmpty() && !text.equals(FORM_PIPE) && warn != null) {
      warn.accept("Mariner: MARINER_PAGE_FORM=" + value.trim() + " is neither pipe nor json; the pipe is used");
    }
    return FORM_PIPE;
  }

  /**
   * The page endpoint: the render endpoint's trailing {@code /render} replaced with {@code /page}; empty when the URL
   * is empty or ends otherwise
   */
  public Optional<URI> pageUrl() {
    String trimmed = url;
    while (trimmed.endsWith("/")) {
      trimmed = trimmed.substring(0, trimmed.length() - 1);
    }
    if (!trimmed.endsWith("/render")) {
      return Optional.empty();
    }
    try {
      return Optional.of(URI.create(trimmed.substring(0, trimmed.length() - "render".length()) + "page"));
    } catch (IllegalArgumentException error) {
      return Optional.empty();
    }
  }

  public MarinerConfig withUrl(String value) {
    return new MarinerConfig(value, secret, timeout, base, stream, form, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withSecret(String value) {
    return new MarinerConfig(url, value, timeout, base, stream, form, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withTimeout(double value) {
    return new MarinerConfig(url, secret, value, base, stream, form, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withBase(String value) {
    return new MarinerConfig(url, secret, timeout, value, stream, form, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withStream(String value) {
    return new MarinerConfig(url, secret, timeout, base, value, form, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withForm(String value) {
    return new MarinerConfig(url, secret, timeout, base, stream, value, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withProxy(boolean value) {
    return new MarinerConfig(url, secret, timeout, base, stream, form, value, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withForwardHeaders(List<String> value) {
    return new MarinerConfig(url, secret, timeout, base, stream, form, proxy, value, forwardCookies);
  }

  public MarinerConfig withForwardCookies(List<String> value) {
    return new MarinerConfig(url, secret, timeout, base, stream, form, proxy, forwardHeaders, value);
  }

  /** A warning about a setting, where the config is made: the {@code System.Logger} {@code mariner} */
  private static void warn(String message) {
    System.getLogger("mariner").log(System.Logger.Level.WARNING, message);
  }

  private static boolean truthy(String value) {
    return value != null && TRUE.contains(value.trim().toLowerCase(Locale.ROOT));
  }

  private static double seconds(String value) {
    if (value == null || value.isBlank()) {
      return DEFAULT_TIMEOUT;
    }
    try {
      return Double.parseDouble(value.trim());
    } catch (NumberFormatException error) {
      return DEFAULT_TIMEOUT;
    }
  }
}

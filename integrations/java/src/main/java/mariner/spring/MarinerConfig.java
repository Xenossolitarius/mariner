package mariner.spring;

import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Where the render service is and what goes to it.
 *
 * @param url the render endpoint ({@code …/_mariner/render}, {@code MARINER_RENDER_URL}); the page endpoint is its
 *     sibling, the trailing {@code /render} replaced with {@code /page}. Empty: nothing is rendered on the server,
 *     the islands mount in the browser
 * @param secret sent as {@code Authorization: Bearer} ({@code MARINER_RENDER_SECRET})
 * @param timeout seconds the page endpoint has to answer ({@code MARINER_RENDER_TIMEOUT}, 1.5)
 * @param base the page base of the apps' routes ({@code MARINER_BASE})
 * @param proxy Mariner is in front of every request ({@code MARINER_PROXY}): it renders the page itself
 * @param forwardHeaders the request headers sent along, lower case
 * @param forwardCookies the cookies of the forwarded {@code Cookie} header; null: all of them
 */
public record MarinerConfig(
    String url,
    String secret,
    double timeout,
    String base,
    boolean proxy,
    List<String> forwardHeaders,
    List<String> forwardCookies) {

  /** The request headers sent along with the page by default (the Laravel package's {@code forward_headers}) */
  public static final List<String> DEFAULT_FORWARD_HEADERS =
      List.of("cookie", "mariner-release", "accept-language", "user-agent");

  /** Seconds the page endpoint has to answer by default */
  public static final double DEFAULT_TIMEOUT = 1.5;

  private static final Set<String> TRUE = Set.of("1", "true", "on", "yes");

  public MarinerConfig {
    url = url == null ? "" : url.trim();
    secret = secret == null ? "" : secret.trim();
    timeout = timeout > 0 && Double.isFinite(timeout) ? timeout : DEFAULT_TIMEOUT;
    base = base == null ? "" : base.trim();
    forwardHeaders =
        forwardHeaders == null
            ? DEFAULT_FORWARD_HEADERS
            : forwardHeaders.stream().map(name -> name.trim().toLowerCase(Locale.ROOT)).toList();
    forwardCookies = forwardCookies == null ? null : List.copyOf(forwardCookies);
  }

  /** No render service: every island mounts in the browser */
  public static MarinerConfig defaults() {
    return new MarinerConfig("", "", DEFAULT_TIMEOUT, "", false, null, null);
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
        TRUE.contains(env.getOrDefault("MARINER_PROXY", "").trim().toLowerCase(Locale.ROOT)),
        null,
        null);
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
    return new MarinerConfig(value, secret, timeout, base, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withSecret(String value) {
    return new MarinerConfig(url, value, timeout, base, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withTimeout(double value) {
    return new MarinerConfig(url, secret, value, base, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withBase(String value) {
    return new MarinerConfig(url, secret, timeout, value, proxy, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withProxy(boolean value) {
    return new MarinerConfig(url, secret, timeout, base, value, forwardHeaders, forwardCookies);
  }

  public MarinerConfig withForwardHeaders(List<String> value) {
    return new MarinerConfig(url, secret, timeout, base, proxy, value, forwardCookies);
  }

  public MarinerConfig withForwardCookies(List<String> value) {
    return new MarinerConfig(url, secret, timeout, base, proxy, forwardHeaders, value);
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

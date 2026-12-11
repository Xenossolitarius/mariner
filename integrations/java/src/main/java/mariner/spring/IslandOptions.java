package mariner.spring;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * An island's options: the fallback (HTML, written as it is), its {@code id}, {@code src}, {@code loading},
 * {@code timeout}, {@code ssr} (false: a client-only island) and more attributes ({@code true} or {@code ""} writes
 * the name alone, {@code false} and null nothing).
 */
public record IslandOptions(
    String fallback,
    String id,
    String src,
    String loading,
    Integer timeout,
    boolean ssr,
    Map<String, Object> attributes) {

  /** Attributes the tag writes from its own arguments */
  static final Set<String> OWN = Set.of("ssr", "name", "props", "id", "src", "loading", "timeout");

  public IslandOptions {
    fallback = fallback == null ? "" : fallback;
    attributes = attributes == null ? Map.of() : new LinkedHashMap<>(attributes);
  }

  public static IslandOptions defaults() {
    return new IslandOptions("", null, null, null, null, true, null);
  }

  /**
   * The options a template gives as a map: {@code fallback}, {@code id}, {@code src}, {@code loading},
   * {@code timeout}, {@code ssr}, {@code attributes} (a map)
   */
  public static IslandOptions of(Map<String, ?> options) {
    if (options == null) {
      return defaults();
    }
    Object timeout = options.get("timeout");
    Object ssr = options.get("ssr");
    Object attributes = options.get("attributes");
    Map<String, Object> extra = new LinkedHashMap<>();
    if (attributes instanceof Map<?, ?> map) {
      map.forEach((name, value) -> extra.put(String.valueOf(name), value));
    }
    return new IslandOptions(
        text(options.get("fallback")),
        text(options.get("id")),
        text(options.get("src")),
        text(options.get("loading")),
        timeout instanceof Number number ? Integer.valueOf(number.intValue()) : timeout == null ? null : Integer.valueOf(timeout.toString().trim()),
        ssr == null || !(Boolean.FALSE.equals(ssr) || "false".equals(ssr)),
        extra);
  }

  public IslandOptions withFallback(String value) {
    return new IslandOptions(value, id, src, loading, timeout, ssr, attributes);
  }

  public IslandOptions withId(String value) {
    return new IslandOptions(fallback, value, src, loading, timeout, ssr, attributes);
  }

  public IslandOptions withSrc(String value) {
    return new IslandOptions(fallback, id, value, loading, timeout, ssr, attributes);
  }

  public IslandOptions withLoading(String value) {
    return new IslandOptions(fallback, id, src, value, timeout, ssr, attributes);
  }

  public IslandOptions withTimeout(Integer value) {
    return new IslandOptions(fallback, id, src, loading, value, ssr, attributes);
  }

  public IslandOptions withSsr(boolean value) {
    return new IslandOptions(fallback, id, src, loading, timeout, value, attributes);
  }

  public IslandOptions withAttributes(Map<String, Object> value) {
    return new IslandOptions(fallback, id, src, loading, timeout, ssr, value);
  }

  private static String text(Object value) {
    return value == null ? null : value.toString();
  }
}

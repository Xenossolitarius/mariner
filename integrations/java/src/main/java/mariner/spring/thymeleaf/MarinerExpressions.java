package mariner.spring.thymeleaf;

import java.util.Map;
import mariner.spring.IslandOptions;
import mariner.spring.IslandTag;

/** {@code #mariner} in templates: the island tag and an app's cargo script, as HTML to write unescaped */
public final class MarinerExpressions {

  public static final MarinerExpressions INSTANCE = new MarinerExpressions();

  private MarinerExpressions() {}

  public String island(String name) {
    return IslandTag.island(name);
  }

  public String island(String name, Object props) {
    return IslandTag.island(name, props);
  }

  /**
   * @param options {@code fallback} (HTML), {@code id}, {@code src}, {@code loading}, {@code timeout}, {@code ssr}
   *     (false: a client-only island), {@code attributes} (a map)
   */
  public String island(String name, Object props, Map<String, ?> options) {
    return IslandTag.island(name, props, IslandOptions.of(options));
  }

  public String cargo(String app, Object data) {
    return IslandTag.cargo(app, data);
  }

  public String cargo(String app, Object data, String nonce) {
    return IslandTag.cargo(app, data, nonce);
  }
}

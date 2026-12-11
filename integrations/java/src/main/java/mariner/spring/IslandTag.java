package mariner.spring;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Writes {@code <mariner-island>} tags and an app's cargo script, escaped as the Islands guide says for server
 * templates: attribute values HTML-escaped, the props' JSON in the {@code props} attribute; the cargo's JSON not
 * HTML-escaped, {@code <} written as a JSON escape.
 */
public final class IslandTag {

  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final Pattern NAME = Pattern.compile("^[A-Za-z_:][A-Za-z0-9_:.-]*$");

  private IslandTag() {}

  /** {@code &}, {@code <}, {@code >}, {@code "} and {@code '} as character references */
  public static String escapeHtml(Object value) {
    String text = value == null ? "" : value.toString();
    StringBuilder out = new StringBuilder(text.length() + 16);
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      switch (c) {
        case '&' -> out.append("&amp;");
        case '<' -> out.append("&lt;");
        case '>' -> out.append("&gt;");
        case '"' -> out.append("&quot;");
        case '\'' -> out.append("&#39;");
        default -> out.append(c);
      }
    }
    return out.toString();
  }

  /** An {@code ssr} island with no props and no fallback */
  public static String island(String name) {
    return island(name, null, IslandOptions.defaults());
  }

  /** An {@code ssr} island with its props (null: none) */
  public static String island(String name, Object props) {
    return island(name, props, IslandOptions.defaults());
  }

  /**
   * {@code <mariner-island ssr name="…" props="…">fallback</mariner-island>}: {@code ssr} first (none for a
   * client-only island), the props JSON in the attribute, HTML-escaped (U+2028 and U+2029 as JSON escapes), the
   * fallback written as it is (HTML the template made)
   *
   * @throws IllegalArgumentException for props that are no JSON object, or an attribute name that is no name
   */
  public static String island(String name, Object props, IslandOptions options) {
    IslandOptions given = options == null ? IslandOptions.defaults() : options;
    StringBuilder out = new StringBuilder("<mariner-island");
    if (given.ssr()) {
      out.append(" ssr");
    }
    out.append(" name=\"").append(escapeHtml(name)).append('"');
    if (props != null) {
      out.append(" props=\"").append(escapeHtml(propsJson(props))).append('"');
    }
    attribute(out, "id", given.id());
    attribute(out, "src", given.src());
    attribute(out, "loading", given.loading());
    attribute(out, "timeout", given.timeout());
    for (Map.Entry<String, Object> entry : given.attributes().entrySet()) {
      String attribute = entry.getKey();
      Object value = entry.getValue();
      if (!NAME.matcher(attribute).matches()) {
        throw new IllegalArgumentException("Mariner: \"" + attribute + "\" is no attribute name");
      }
      if (IslandOptions.OWN.contains(attribute.toLowerCase(java.util.Locale.ROOT))
          || value == null
          || Boolean.FALSE.equals(value)) {
        continue;
      }
      if (Boolean.TRUE.equals(value) || "".equals(value)) {
        out.append(' ').append(attribute);
      } else {
        out.append(' ').append(attribute).append("=\"").append(escapeHtml(value)).append('"');
      }
    }
    return out.append('>').append(given.fallback()).append("</mariner-island>").toString();
  }

  /** An island's props as JSON text: an object of names and values */
  public static String propsJson(Object props) {
    JsonNode tree = JSON.valueToTree(props);
    if (tree == null || !tree.isObject()) {
      throw new IllegalArgumentException("Mariner: an island's props are names and values (a JSON object)");
    }
    return json(tree);
  }

  /** The app's cargo script with no nonce */
  public static String cargo(String app, Object data) {
    return cargo(app, data, null);
  }

  /**
   * {@code <script type="application/json" data-mariner="cargo" data-app="…">}: the app's cargo for this page view,
   * as Mariner's {@code embeddedCargo} writes it (the JSON with {@code <}, U+2028 and U+2029 as JSON escapes; the
   * name and the nonce attribute-escaped)
   */
  public static String cargo(String app, Object data, String nonce) {
    String text = json(JSON.valueToTree(data)).replace("<", "\\u003c");
    String nonceAttribute = nonce == null || nonce.isEmpty() ? "" : " nonce=\"" + escapeHtml(nonce) + "\"";
    return "<script type=\"application/json\" data-mariner=\"cargo\" data-app=\""
        + escapeHtml(app)
        + "\""
        + nonceAttribute
        + ">"
        + text
        + "</script>";
  }

  private static String json(JsonNode tree) {
    String text = tree == null ? "null" : JSON.writeValueAsString(tree);
    return text.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
  }

  private static void attribute(StringBuilder out, String name, Object value) {
    if (value != null && !"".equals(value)) {
      out.append(' ').append(name).append("=\"").append(escapeHtml(value)).append('"');
    }
  }

  /** A map of the given names and values, in order (for props written in Java) */
  public static Map<String, Object> props(Object... namesAndValues) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i + 1 < namesAndValues.length; i += 2) {
      map.put(String.valueOf(namesAndValues[i]), namesAndValues[i + 1]);
    }
    return map;
  }
}

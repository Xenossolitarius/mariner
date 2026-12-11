package mariner.spring;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class IslandTagTest {

  static final Map<String, Object> TRICKY = new LinkedHashMap<>();

  static {
    TRICKY.put("quote", "say \"hi\"");
    TRICKY.put("apostrophe", "it's");
    TRICKY.put("tags", "<b>bold</b> & more");
    TRICKY.put("script", "</script><script>alert(1)</script>");
    TRICKY.put("separators", "line\u2028paragraph\u2029end");
    TRICKY.put("unicode", "é 日本 🚢");
    TRICKY.put("nested", Map.of("list", Arrays.asList(1, 2.5, true, null)));
  }

  static String unescape(String value) {
    return value
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
  }

  static String attribute(String tag, String name) {
    Matcher match = Pattern.compile(" " + name + "=\"([^\"]*)\"").matcher(tag);
    assertThat(match.find()).as("%s in %s", name, tag).isTrue();
    return match.group(1);
  }

  @Test
  void theTagStartsWithSsrAndItsName() {
    assertThat(IslandTag.island("cart", Map.of("count", 2), IslandOptions.defaults().withFallback("<p>Loading…</p>")))
        .isEqualTo(
            "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\"><p>Loading…</p></mariner-island>");
  }

  @Test
  void propsAreEscapedForTheAttributeAndReadBack() {
    String tag = IslandTag.island("cart", TRICKY);
    String start = tag.substring(0, tag.indexOf('>') + 1);
    assertThat(start.substring(1)).doesNotContain("<");
    String value = attribute(start, "props");
    assertThat(value).doesNotContain("<", ">", "\"", "'");
    String text = unescape(value);
    assertThat(text).contains("\\u2028", "\\u2029", "é 日本 🚢").doesNotContain("\u2028");
    assertThat(JsonMapper.builder().build().readValue(text, Map.class)).isEqualTo(TRICKY);
  }

  @Test
  void optionsAndAttributes() {
    Map<String, Object> extra = new LinkedHashMap<>();
    extra.put("class", "a \"b\"");
    extra.put("data-flag", true);
    extra.put("hidden", false);
    extra.put("title", null);
    extra.put("name", "ignored");
    String tag =
        IslandTag.island(
            "cart",
            null,
            new IslandOptions("", "cart-1", "/mariner/cart/navigator.js", "visible", 3000, true, extra));
    assertThat(tag)
        .isEqualTo(
            "<mariner-island ssr name=\"cart\" id=\"cart-1\" src=\"/mariner/cart/navigator.js\" loading=\"visible\""
                + " timeout=\"3000\" class=\"a &quot;b&quot;\" data-flag></mariner-island>");
  }

  @Test
  void optionsFromATemplatesMap() {
    Map<String, Object> options = new LinkedHashMap<>();
    options.put("fallback", "<i>…</i>");
    options.put("id", "c");
    options.put("timeout", 500L);
    options.put("ssr", false);
    options.put("attributes", Map.of("hidden", true));
    assertThat(IslandTag.island("cart", Map.of(), IslandOptions.of(options)))
        .isEqualTo("<mariner-island name=\"cart\" props=\"{}\" id=\"c\" timeout=\"500\" hidden><i>…</i></mariner-island>");
  }

  @Test
  void aClientOnlyIslandHasNoSsr() {
    assertThat(IslandTag.island("cart", null, IslandOptions.defaults().withSsr(false)))
        .isEqualTo("<mariner-island name=\"cart\"></mariner-island>");
  }

  @Test
  void theNameIsEscaped() {
    assertThat(IslandTag.island("a\"><b")).contains("name=\"a&quot;&gt;&lt;b\"");
  }

  @Test
  void refusals() {
    assertThatThrownBy(() -> IslandTag.island("cart", List.of(1, 2))).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () ->
                IslandTag.island(
                    "cart", null, IslandOptions.defaults().withAttributes(Map.of("on click", "x"))))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void cargoAsEmbeddedCargoWritesIt() {
    assertThat(IslandTag.cargo("cart", Map.of("items", List.of("a"))))
        .isEqualTo("<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"cart\">{\"items\":[\"a\"]}</script>");
    assertThat(IslandTag.cargo("cart", null, "abc"))
        .isEqualTo("<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"cart\" nonce=\"abc\">null</script>");
  }

  @Test
  void cargoNeverEndsItsScriptAndReadsBack() {
    String script = IslandTag.cargo("a\"b", TRICKY, "n\"<");
    assertThat(script)
        .startsWith(
            "<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"a&quot;b\" nonce=\"n&quot;&lt;\">");
    String text = script.substring(script.indexOf('>') + 1, script.length() - "</script>".length());
    assertThat(text).doesNotContain("<", "\u2028", "\u2029", "&lt;").contains("\\u003c/script", "é 日本 🚢");
    assertThat(JsonMapper.builder().build().readValue(text, Map.class)).isEqualTo(TRICKY);
  }
}

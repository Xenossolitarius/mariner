package mariner.spring;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * What the page endpoint answered in the JSON form ({@link PageClient#post})
 *
 * @param html the page to send
 * @param cacheControl the {@code Cache-Control} to set (null: the page's stays)
 * @param vary the names to add to the page's {@code Vary} (null: none)
 * @param cookies {@code Set-Cookie} values to append after the page's own
 * @param islands what happened to each island: {@code app}, {@code id}, {@code error}, {@code cached}
 * @param rendered false when no island rendered here ({@code html} is the page as sent)
 * @param redirect where an island redirected while it rendered, a path on the page's own origin or a URL (null: none
 *     did); {@code html} is the page all the same, that island left to the browser
 */
public record PageAnswer(
    String html,
    String cacheControl,
    String vary,
    List<String> cookies,
    List<Map<String, Object>> islands,
    boolean rendered,
    String redirect) {

  private static final JsonMapper JSON = JsonMapper.builder().build();

  /** The answer's JSON, checked */
  public static PageAnswer parse(byte[] body) throws PageEndpointException {
    JsonNode data;
    try {
      data = JSON.readTree(body);
    } catch (JacksonException error) {
      throw new PageEndpointException("the answer is not JSON (" + error.getOriginalMessage() + ")");
    }
    if (data == null || !data.isObject() || !data.path("html").isString()) {
      throw new PageEndpointException("the answer has no html");
    }
    JsonNode headers = data.path("headers");
    if (!headers.isMissingNode() && !headers.isNull() && !headers.isObject()) {
      throw new PageEndpointException("the answer's headers are not an object");
    }
    String cacheControl = text(headers, "cache-control");
    String vary = text(headers, "vary");
    List<String> cookies = new ArrayList<>();
    JsonNode cookieList = data.path("cookies");
    if (!cookieList.isMissingNode() && !cookieList.isNull()) {
      if (!cookieList.isArray()) {
        throw new PageEndpointException("the answer's cookies are not a list");
      }
      for (JsonNode cookie : cookieList) {
        if (!cookie.isString()) {
          throw new PageEndpointException("the answer's cookies are not strings");
        }
        cookies.add(cookie.stringValue());
      }
    }
    List<Map<String, Object>> islands = new ArrayList<>();
    JsonNode islandList = data.path("islands");
    if (!islandList.isMissingNode() && !islandList.isNull()) {
      if (!islandList.isArray()) {
        throw new PageEndpointException("the answer's islands are not a list");
      }
      for (JsonNode island : islandList) {
        if (!island.isObject()) {
          throw new PageEndpointException("the answer's islands are not objects");
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> map = JSON.convertValue(island, Map.class);
        islands.add(map);
      }
    }
    boolean rendered = !(data.path("rendered").isBoolean() && !data.path("rendered").booleanValue());
    String redirect = data.path("redirect").stringValue(null);
    return new PageAnswer(data.path("html").stringValue(), cacheControl, vary, cookies, islands, rendered, redirect);
  }

  private static String text(JsonNode headers, String name) throws PageEndpointException {
    JsonNode value = headers.path(name);
    if (value.isMissingNode() || value.isNull()) {
      return null;
    }
    if (!value.isString()) {
      throw new PageEndpointException("the answer's " + name + " is not a string");
    }
    return value.stringValue();
  }
}

package mariner.spring;

import java.util.List;

/**
 * A page after the middleware: its body, and the response headers to change
 *
 * @param body the page to send
 * @param cacheControl the {@code Cache-Control} to set; null: unchanged
 * @param vary the whole {@code Vary} to set (the page's names and the answer's); null: unchanged
 * @param cookies {@code Set-Cookie} values to append
 * @param changed whether the body is not the one given
 */
public record PageResult(byte[] body, String cacheControl, String vary, List<String> cookies, boolean changed) {

  static PageResult unchanged(byte[] body) {
    return new PageResult(body, null, null, List.of(), false);
  }
}

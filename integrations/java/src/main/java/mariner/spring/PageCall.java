package mariner.spring;

import java.util.Map;

/**
 * One page for the page endpoint's pipe: its bytes go as the call's body, the rest as the call's headers
 *
 * @param page the page's HTML in UTF-8
 * @param url the visitor's URL, absolute ({@code Mariner-Url})
 * @param headers the visitor's headers that go with it, names lower case ({@code MarinerPages}' forwarded ones; a name
 *     the call sets itself is left out)
 * @param pageHeaders the page's own response headers the answer depends on ({@code cache-control},
 *     {@code content-security-policy}, {@code vary}: {@code Mariner-Page-*})
 * @param base the page base of the apps' routes ({@code Mariner-Base}; empty: none)
 * @param stream how the page comes back ({@code Mariner-Stream}): {@link MarinerConfig#STREAM_BUFFERED} (none sent),
 *     {@link MarinerConfig#STREAM_IN_ORDER}, {@link MarinerConfig#STREAM_ANY_ORDER}
 */
public record PageCall(
    byte[] page,
    String url,
    Map<String, String> headers,
    Map<String, String> pageHeaders,
    String base,
    String stream) {

  public PageCall {
    headers = headers == null ? Map.of() : headers;
    pageHeaders = pageHeaders == null ? Map.of() : pageHeaders;
    base = base == null ? "" : base;
    stream = MarinerConfig.streamMode(stream);
  }
}

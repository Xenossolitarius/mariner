package mariner.spring;

import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.WriteListener;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpServletResponseWrapper;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.Charset;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import org.springframework.core.Ordered;

/**
 * The servlet filter: renders a page's {@code ssr} islands through Mariner's page endpoint.
 *
 * <p>It holds the body of every response (a flush is held too) and, once the chain returned, pipes a {@code 200} HTML
 * page (not to {@code HEAD}, not compressed, not a file) holding {@code <mariner-island} through the endpoint and
 * copies the answer to the browser as it arrives, flushed part by part when Mariner streams it; with {@code form}
 * {@link MarinerConfig#FORM_JSON} ({@link MarinerPages#pipe} picks the call) it posts the page in the JSON form and
 * sends the answer's page whole, with its {@code Content-Length}. With {@link MarinerConfig#islandRedirects} a page
 * whose island redirected while it rendered is a {@code 302} to where it went (buffered answers only). A response that
 * went asynchronous ({@code StreamingResponseBody}, SSE, …), or whose body passed {@link #MAX_HELD} bytes, streams on
 * from there as it comes. In proxy mode it only adds {@code Mariner-Base} and {@code Mariner-Island-Redirects}.
 */
public class MarinerFilter implements Filter, Ordered {

  /** The most it holds: the page endpoint's own limit ({@code PAGE_MAX_BODY}, 8 MiB) */
  public static final int MAX_HELD = 8 * 1024 * 1024;

  /** The page's headers a redirect in its place does not carry: they say what the body is (its length set apart) */
  private static final List<String> BODY_HEADERS =
      List.of("Content-Disposition", "Content-Encoding", "Content-Language", "Content-Type", "ETag", "Last-Modified");

  private final MarinerPages pages;
  private int order = Ordered.HIGHEST_PRECEDENCE + 10;

  public MarinerFilter(MarinerPages pages) {
    this.pages = pages;
  }

  @Override
  public int getOrder() {
    return order;
  }

  public void setOrder(int order) {
    this.order = order;
  }

  @Override
  public void doFilter(ServletRequest req, ServletResponse res, FilterChain chain)
      throws IOException, ServletException {
    if (!(req instanceof HttpServletRequest request) || !(res instanceof HttpServletResponse response)) {
      chain.doFilter(req, res);
      return;
    }
    Map<String, String> requestHeaders = requestHeaders(request);
    if (pages.proxied(requestHeaders)) {
      ProxyResponse proxied = new ProxyResponse(response, pages);
      chain.doFilter(request, proxied);
      proxied.addHeaders();
      return;
    }
    HeldResponse held = new HeldResponse(response);
    try {
      chain.doFilter(request, held);
    } catch (IOException | ServletException | RuntimeException error) {
      held.release();
      throw error;
    }
    held.settle();
    if (request.isAsyncStarted() || held.streaming() || response.isCommitted()) {
      held.release();
      return;
    }
    byte[] body = held.body();
    Function<String, String> header = name -> joined(response.getHeaders(name));
    if (!MarinerPages.isPage(request.getMethod(), response.getStatus(), header)) {
      held.release();
      return;
    }
    try (PipedPage page = pages.pipe(body, header, requestUrl(request), requestHeaders)) {
      if (page.redirect() != null) {
        for (String name : BODY_HEADERS) {
          response.setHeader(name, null);
        }
        // Tomcat keeps the Content-Language of a response's locale apart from its headers
        response.setLocale(null);
        response.setStatus(HttpServletResponse.SC_FOUND);
        // Not sendRedirect: it may make the location absolute and write a body
        response.setHeader("Location", page.redirect());
      }
      if (page.cacheControl() != null) {
        response.setHeader("Cache-Control", page.cacheControl());
      }
      if (page.vary() != null) {
        response.setHeader("Vary", page.vary());
      }
      for (String cookie : page.cookies()) {
        response.addHeader("Set-Cookie", cookie);
      }
      if (page.accelBuffering() != null) {
        response.setHeader("X-Accel-Buffering", page.accelBuffering());
      }
      if (page.contentLength() >= 0) {
        response.setContentLengthLong(page.contentLength());
      }
      // An answer that breaks off throws once what came is out: the exception propagates, and the server ends the
      // committed response without its end (Tomcat closes the connection), so the visitor sees it cut short
      page.writeTo(response.getOutputStream());
    }
  }

  private static String requestUrl(HttpServletRequest request) {
    String query = request.getQueryString();
    return request.getRequestURL() + (query == null || query.isEmpty() ? "" : "?" + query);
  }

  private static Map<String, String> requestHeaders(HttpServletRequest request) {
    Map<String, String> headers = new LinkedHashMap<>();
    for (String name : Collections.list(request.getHeaderNames())) {
      String key = name.toLowerCase(Locale.ROOT);
      String value = String.join("cookie".equals(key) ? "; " : ", ", Collections.list(request.getHeaders(name)));
      headers.merge(key, value, (a, b) -> a + ("cookie".equals(key) ? "; " : ", ") + b);
    }
    return headers;
  }

  private static String joined(Collection<String> values) {
    return values == null || values.isEmpty() ? null : String.join(", ", values);
  }

  /** Proxy mode: {@code Mariner-Base} and {@code Mariner-Island-Redirects} added before the response is committed */
  static final class ProxyResponse extends HttpServletResponseWrapper {

    private final HttpServletResponse response;
    private final MarinerPages pages;
    private boolean added;

    ProxyResponse(HttpServletResponse response, MarinerPages pages) {
      super(response);
      this.response = response;
      this.pages = pages;
    }

    void addHeaders() {
      if (added || response.isCommitted()) {
        return;
      }
      added = true;
      Function<String, String> header = name -> joined(response.getHeaders(name));
      String base = pages.proxyBase(header);
      if (base != null) {
        response.setHeader(MarinerPages.BASE_HEADER, base);
      }
      if (pages.proxyRedirects(header)) {
        response.setHeader(MarinerPages.REDIRECTS_HEADER, "1");
      }
    }

    @Override
    public ServletOutputStream getOutputStream() throws IOException {
      addHeaders();
      return super.getOutputStream();
    }

    @Override
    public PrintWriter getWriter() throws IOException {
      addHeaders();
      return super.getWriter();
    }

    @Override
    public void flushBuffer() throws IOException {
      addHeaders();
      super.flushBuffer();
    }
  }

  /**
   * The response with its body held: writes and flushes go to a buffer until {@link #release()} (or past
   * {@link #MAX_HELD}), from where they go to the response as they come. The length is set at the end.
   */
  static final class HeldResponse extends HttpServletResponseWrapper {

    private final HttpServletResponse response;
    private final ByteArrayOutputStream buffer = new ByteArrayOutputStream();
    private final Stream stream = new Stream();
    private PrintWriter writer;
    private boolean passing;
    private long contentLength = -1;

    HeldResponse(HttpServletResponse response) {
      super(response);
      this.response = response;
    }

    boolean streaming() {
      return passing;
    }

    /** The writer's bytes into the buffer (past {@link #MAX_HELD} the response streams from here) */
    void settle() {
      if (writer != null) {
        writer.flush();
      }
    }

    byte[] body() {
      return buffer.toByteArray();
    }

    /** What it held goes out, and the rest as it comes */
    void release() throws IOException {
      if (!passing) {
        passing = true;
        if (contentLength >= 0 && !response.isCommitted()) {
          response.setContentLengthLong(contentLength);
        }
        if (buffer.size() > 0) {
          response.getOutputStream().write(buffer.toByteArray());
          buffer.reset();
        }
      }
      // What the writer still holds came after the buffer: it goes through now
      if (writer != null) {
        writer.flush();
      }
    }

    @Override
    public ServletOutputStream getOutputStream() {
      return stream;
    }

    @Override
    public PrintWriter getWriter() {
      if (writer == null) {
        String encoding = getCharacterEncoding();
        Charset charset = encoding == null ? java.nio.charset.StandardCharsets.ISO_8859_1 : Charset.forName(encoding);
        writer = new PrintWriter(new OutputStreamWriter(stream, charset));
      }
      return writer;
    }

    @Override
    public void flushBuffer() throws IOException {
      if (writer != null) {
        writer.flush();
      }
      if (passing) {
        response.flushBuffer();
      }
    }

    @Override
    public void resetBuffer() {
      buffer.reset();
      if (passing) {
        response.resetBuffer();
      }
    }

    @Override
    public void reset() {
      buffer.reset();
      contentLength = -1;
      response.reset();
    }

    @Override
    public boolean isCommitted() {
      return passing && response.isCommitted();
    }

    @Override
    public void setContentLength(int length) {
      setContentLengthLong(length);
    }

    @Override
    public void setContentLengthLong(long length) {
      if (passing) {
        response.setContentLengthLong(length);
      } else {
        contentLength = length;
      }
    }

    @Override
    public void setHeader(String name, String value) {
      if ("content-length".equalsIgnoreCase(name) && !passing) {
        contentLength = value == null ? -1 : Long.parseLong(value.trim());
        return;
      }
      super.setHeader(name, value);
    }

    @Override
    public void addHeader(String name, String value) {
      if ("content-length".equalsIgnoreCase(name) && !passing) {
        contentLength = value == null ? -1 : Long.parseLong(value.trim());
        return;
      }
      super.addHeader(name, value);
    }

    @Override
    public void setIntHeader(String name, int value) {
      if ("content-length".equalsIgnoreCase(name) && !passing) {
        contentLength = value;
        return;
      }
      super.setIntHeader(name, value);
    }

    private final class Stream extends ServletOutputStream {

      @Override
      public void write(int b) throws IOException {
        if (passing) {
          response.getOutputStream().write(b);
          return;
        }
        buffer.write(b);
        overflow();
      }

      @Override
      public void write(byte[] bytes, int offset, int length) throws IOException {
        if (passing) {
          response.getOutputStream().write(bytes, offset, length);
          return;
        }
        buffer.write(bytes, offset, length);
        overflow();
      }

      @Override
      public void flush() throws IOException {
        if (passing) {
          response.getOutputStream().flush();
        }
      }

      @Override
      public boolean isReady() {
        if (passing) {
          try {
            return response.getOutputStream().isReady();
          } catch (IOException error) {
            return false;
          }
        }
        return true;
      }

      @Override
      public void setWriteListener(WriteListener listener) {
        try {
          release();
          response.getOutputStream().setWriteListener(listener);
        } catch (IOException error) {
          listener.onError(error);
        }
      }

      private void overflow() throws IOException {
        if (buffer.size() > MAX_HELD) {
          release();
        }
      }
    }
  }
}

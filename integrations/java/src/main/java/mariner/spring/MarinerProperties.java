package mariner.spring;

import java.util.ArrayList;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * {@code mariner.*}: the environment's {@code MARINER_RENDER_URL}, {@code MARINER_RENDER_SECRET},
 * {@code MARINER_RENDER_TIMEOUT}, {@code MARINER_RENDER_SOCKET}, {@code MARINER_RENDER_SOCKET_BUFFER},
 * {@code MARINER_BASE}, {@code MARINER_STREAM}, {@code MARINER_PAGE_FORM}, {@code MARINER_PROXY} and
 * {@code MARINER_ISLAND_REDIRECTS} bind here as Spring Boot maps them ({@code mariner.render.url},
 * {@code mariner.render.socket}, {@code mariner.render.socket-buffer}, {@code mariner.page.form},
 * {@code mariner.island-redirects}, …), as do {@code application.properties}' keys
 */
@ConfigurationProperties("mariner")
public class MarinerProperties {

  private final Render render = new Render();
  private final Page page = new Page();
  private String base = "";
  private String stream = MarinerConfig.STREAM_BUFFERED;
  private boolean proxy;
  private boolean islandRedirects;
  private List<String> forwardHeaders = new ArrayList<>(MarinerConfig.DEFAULT_FORWARD_HEADERS);
  private List<String> forwardCookies;

  public Render getRender() {
    return render;
  }

  public Page getPage() {
    return page;
  }

  public String getBase() {
    return base;
  }

  public void setBase(String base) {
    this.base = base;
  }

  /** {@code buffered}, {@code in-order}, {@code any-order} (or {@code true}): read by {@link MarinerConfig#streamMode} */
  public String getStream() {
    return stream;
  }

  public void setStream(String stream) {
    this.stream = stream;
  }

  public boolean isProxy() {
    return proxy;
  }

  public void setProxy(boolean proxy) {
    this.proxy = proxy;
  }

  /** A page whose island redirected while it rendered is a {@code 302} to where it went (buffered pages only) */
  public boolean isIslandRedirects() {
    return islandRedirects;
  }

  public void setIslandRedirects(boolean islandRedirects) {
    this.islandRedirects = islandRedirects;
  }

  public List<String> getForwardHeaders() {
    return forwardHeaders;
  }

  public void setForwardHeaders(List<String> forwardHeaders) {
    this.forwardHeaders = forwardHeaders;
  }

  /** The cookies of the forwarded {@code Cookie} header; none set: all of them */
  public List<String> getForwardCookies() {
    return forwardCookies;
  }

  public void setForwardCookies(List<String> forwardCookies) {
    this.forwardCookies = forwardCookies;
  }

  public MarinerConfig toConfig() {
    return new MarinerConfig(
        render.url,
        render.secret,
        render.timeout,
        render.socket,
        render.socketBuffer,
        base,
        stream,
        page.form,
        proxy,
        islandRedirects,
        forwardHeaders,
        forwardCookies);
  }

  /** {@code mariner.render.*} */
  public static class Render {

    private String url = "";
    private String secret = "";
    private double timeout = MarinerConfig.DEFAULT_TIMEOUT;
    private String socket = "";
    private String socketBuffer = "";

    /** The render endpoint, {@code …/_mariner/render}: the page endpoint is its sibling {@code …/_mariner/page} */
    public String getUrl() {
      return url;
    }

    public void setUrl(String url) {
      this.url = url;
    }

    public String getSecret() {
      return secret;
    }

    public void setSecret(String secret) {
      this.secret = secret;
    }

    /** Seconds until the answer's first byte (the JSON form: the whole answer) */
    public double getTimeout() {
      return timeout;
    }

    public void setTimeout(double timeout) {
      this.timeout = timeout;
    }

    /**
     * A Unix domain socket to call instead of the URL's host and port ({@code sail serve --render --socket}): the
     * URL keeps its host and path; it needs {@code org.eclipse.jetty:jetty-client} on the classpath. Empty: none
     */
    public String getSocket() {
      return socket;
    }

    public void setSocket(String socket) {
      this.socket = socket;
    }

    /**
     * The size the socket's receive and send buffers are raised to where the system gives less: empty for 128 KiB,
     * {@code off} (or {@code 0}) for the system's, bytes or a number with {@code k} or {@code m} ({@code 256k}), read
     * by {@link MarinerConfig#socketBufferSize}. Only with a {@code socket}
     */
    public String getSocketBuffer() {
      return socketBuffer;
    }

    public void setSocketBuffer(String socketBuffer) {
      this.socketBuffer = socketBuffer;
    }
  }

  /** {@code mariner.page.*} */
  public static class Page {

    private String form = MarinerConfig.FORM_PIPE;

    /** {@code pipe} or {@code json} (buffered only): read by {@link MarinerConfig#pageForm} */
    public String getForm() {
      return form;
    }

    public void setForm(String form) {
      this.form = form;
    }
  }
}

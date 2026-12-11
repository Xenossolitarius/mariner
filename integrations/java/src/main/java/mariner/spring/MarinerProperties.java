package mariner.spring;

import java.util.ArrayList;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * {@code mariner.*}: the environment's {@code MARINER_RENDER_URL}, {@code MARINER_RENDER_SECRET},
 * {@code MARINER_RENDER_TIMEOUT}, {@code MARINER_BASE} and {@code MARINER_PROXY} bind here as Spring Boot maps them
 * ({@code mariner.render.url}, …), as do {@code application.properties}' keys
 */
@ConfigurationProperties("mariner")
public class MarinerProperties {

  private final Render render = new Render();
  private String base = "";
  private boolean proxy;
  private List<String> forwardHeaders = new ArrayList<>(MarinerConfig.DEFAULT_FORWARD_HEADERS);
  private List<String> forwardCookies;

  public Render getRender() {
    return render;
  }

  public String getBase() {
    return base;
  }

  public void setBase(String base) {
    this.base = base;
  }

  public boolean isProxy() {
    return proxy;
  }

  public void setProxy(boolean proxy) {
    this.proxy = proxy;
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
        render.url, render.secret, render.timeout, base, proxy, forwardHeaders, forwardCookies);
  }

  /** {@code mariner.render.*} */
  public static class Render {

    private String url = "";
    private String secret = "";
    private double timeout = MarinerConfig.DEFAULT_TIMEOUT;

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

    /** Seconds */
    public double getTimeout() {
      return timeout;
    }

    public void setTimeout(double timeout) {
      this.timeout = timeout;
    }
  }
}

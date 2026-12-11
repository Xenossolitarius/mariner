package mariner.spring;

import java.io.IOException;
import java.io.InputStream;
import java.net.SocketOption;
import java.net.SocketTimeoutException;
import java.net.StandardSocketOptions;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.channels.NetworkChannel;
import java.nio.channels.SelectableChannel;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.SSLSession;
import org.eclipse.jetty.client.BytesRequestContent;
import org.eclipse.jetty.client.CompletableResponseListener;
import org.eclipse.jetty.client.ContentResponse;
import org.eclipse.jetty.client.HttpClient;
import org.eclipse.jetty.client.InputStreamResponseListener;
import org.eclipse.jetty.client.ProxyAuthenticationProtocolHandler;
import org.eclipse.jetty.client.RedirectProtocolHandler;
import org.eclipse.jetty.client.Request;
import org.eclipse.jetty.client.Response;
import org.eclipse.jetty.client.WWWAuthenticationProtocolHandler;
import org.eclipse.jetty.client.transport.HttpClientTransportOverHTTP;
import org.eclipse.jetty.http.HttpField;
import org.eclipse.jetty.http.HttpFields;
import org.eclipse.jetty.http.HttpMethod;
import org.eclipse.jetty.io.ClientConnector;
import org.eclipse.jetty.io.Transport;
import org.eclipse.jetty.util.thread.QueuedThreadPool;
import org.eclipse.jetty.util.thread.ScheduledExecutorScheduler;

/**
 * The page endpoint's calls over a Unix domain socket ({@link MarinerConfig#socket}), for {@link PageClient}: the JDK's
 * HTTP client cannot connect to one, so these go through Jetty's ({@code org.eclipse.jetty:jetty-client}, an optional
 * dependency: this class, the only one naming Jetty, is loaded only when a socket is configured). Its connector opens
 * a Java 16+ Unix-domain {@code SocketChannel} (no native code), HTTP/1.1, plain HTTP over the socket; its kept
 * connections are pooled per origin, the socket's path part of it ({@code Transport.TCPUnix}), on a client of its
 * own: never mixed with the JDK client's TCP connections. No proxy (Jetty reads neither the {@code http.proxyHost}
 * properties nor the {@code ProxySelector}, and its proxy list is empty), no redirects, no authentication, no
 * {@code Accept-Encoding}, no {@code User-Agent} of its own: the call's headers as {@link PageClient} gives them, and
 * the answer as the JDK's {@code HttpResponse}. Each new connection's receive and send buffers are raised to the
 * configured size where the system gives less ({@link MarinerConfig#socketBuffer}: macOS gives a Unix socket 8 KiB),
 * before it connects; a kept connection keeps them
 */
final class SocketClient {

  /** The socket options raised on each new connection */
  private static final List<SocketOption<Integer>> BUFFERS =
      List.of(StandardSocketOptions.SO_RCVBUF, StandardSocketOptions.SO_SNDBUF);

  /** A buffer that could not be read or raised: one warning per process */
  static final AtomicBoolean BUFFER_WARNED = new AtomicBoolean();

  private final HttpClient jetty;
  private final Transport transport;
  private final double seconds;

  /**
   * Starts the client (daemon threads, as the JDK client's: nothing to stop)
   *
   * @param socket the socket file
   * @param connectMillis the connect timeout
   * @param seconds the configured timeout, for the failures' messages
   * @param buffer the size each new connection's buffers are raised to where they are smaller (bytes); 0: the
   *     system's left alone
   */
  SocketClient(Path socket, long connectMillis, double seconds, int buffer) throws Exception {
    QueuedThreadPool threads = new QueuedThreadPool(200, 2);
    threads.setName("mariner-socket");
    threads.setDaemon(true);
    // Jetty's default transport and connector (HTTP/1.1, one selector), the connector raising the buffers
    ClientConnector connector = buffer > 0 ? new BufferedConnector(buffer) : new ClientConnector();
    HttpClient client = new HttpClient(new HttpClientTransportOverHTTP(connector));
    client.setExecutor(threads);
    client.setScheduler(new ScheduledExecutorScheduler("mariner-socket-scheduler", true));
    client.setConnectTimeout(connectMillis);
    client.setFollowRedirects(false);
    client.setUserAgentField(null);
    client.start();
    // Installed by start: the answer as it comes (no Accept-Encoding sent), any status as it is
    client.getContentDecoderFactories().clear();
    client.getProtocolHandlers().remove(RedirectProtocolHandler.NAME);
    client.getProtocolHandlers().remove(WWWAuthenticationProtocolHandler.NAME);
    client.getProtocolHandlers().remove(ProxyAuthenticationProtocolHandler.NAME);
    this.jetty = client;
    this.transport = new Transport.TCPUnix(socket);
    this.seconds = seconds;
  }

  /**
   * The pipe's call: the answer once its headers came, within {@code timeoutMillis} (connecting, sending the page,
   * Mariner's first byte; the exchange aborted past it); its body read as it arrives, with no deadline
   */
  HttpResponse<InputStream> pipe(URI url, List<Map.Entry<String, String>> headers, byte[] body, long timeoutMillis)
      throws PageEndpointException {
    // No idle timeout while the answer comes (the client's applies to a kept connection between calls)
    Request request = request(url, headers, body).idleTimeout(0, TimeUnit.MILLISECONDS);
    InputStreamResponseListener listener = new InputStreamResponseListener();
    request.send(listener);
    Response response;
    try {
      response = listener.get(timeoutMillis, TimeUnit.MILLISECONDS);
    } catch (TimeoutException error) {
      request.abort(error);
      throw new PageEndpointException("the page endpoint did not answer within " + seconds + " s");
    } catch (InterruptedException error) {
      request.abort(error);
      Thread.currentThread().interrupt();
      throw new PageEndpointException("interrupted");
    } catch (ExecutionException error) {
      throw failure(error.getCause());
    }
    return new Answer<>(url, response.getStatus(), headersOf(response.getHeaders()), listener.getInputStream());
  }

  /** The JSON form's call: the answer read whole, the whole of it within {@code timeoutMillis} */
  HttpResponse<byte[]> post(URI url, List<Map.Entry<String, String>> headers, byte[] body, long timeoutMillis)
      throws PageEndpointException {
    Request request = request(url, headers, body).timeout(timeoutMillis, TimeUnit.MILLISECONDS);
    // No length limit, as the JDK's ofByteArray
    CompletableFuture<ContentResponse> call = new CompletableResponseListener(request, Integer.MAX_VALUE).send();
    ContentResponse response;
    try {
      response = call.get(timeoutMillis, TimeUnit.MILLISECONDS);
    } catch (TimeoutException error) {
      call.cancel(true);
      throw new PageEndpointException("the page endpoint did not answer within " + seconds + " s");
    } catch (InterruptedException error) {
      call.cancel(true);
      Thread.currentThread().interrupt();
      throw new PageEndpointException("interrupted");
    } catch (ExecutionException error) {
      throw failure(error.getCause());
    }
    return new Answer<>(url, response.getStatus(), headersOf(response.getHeaders()), response.getContent());
  }

  /**
   * A POST to the URL's path over the socket: the scheme http (no TLS on the socket), the {@code Host} the URL's host,
   * and its port when it has one other than its scheme's (as the JDK's client writes it), then the headers in order
   */
  private Request request(URI url, List<Map.Entry<String, String>> headers, byte[] body) {
    URI target = url;
    if (!"http".equalsIgnoreCase(url.getScheme())) {
      try {
        target = new URI("http", null, url.getHost(), url.getPort(), url.getRawPath(), url.getRawQuery(), null);
      } catch (URISyntaxException error) {
        throw new IllegalArgumentException(error.getMessage(), error);
      }
    }
    String host = hostOf(url);
    return jetty
        .newRequest(target)
        .method(HttpMethod.POST)
        .transport(transport)
        .headers(
            fields -> {
              fields.put("Host", host);
              for (Map.Entry<String, String> header : headers) {
                fields.add(header.getKey(), header.getValue());
              }
            })
        .body(new BytesRequestContent(body));
  }

  /** Jetty's connector, for the tests: its connect listeners see each new connection's channel */
  ClientConnector connector() {
    return jetty.getClientConnector();
  }

  /**
   * Raises the channel's receive and send buffers ({@code SO_RCVBUF}, {@code SO_SNDBUF}) each to {@code size} where it
   * is smaller, a larger one left as it is (Linux's 208 KiB). A buffer that cannot be read or set stays as it is: the
   * connection goes on, one warning per process ({@code System.Logger} {@code mariner})
   */
  static void raiseBuffers(NetworkChannel channel, int size) {
    for (SocketOption<Integer> option : BUFFERS) {
      try {
        Integer current = channel.getOption(option);
        if (current == null || current < size) {
          channel.setOption(option, size);
        }
      } catch (IOException | RuntimeException error) {
        if (BUFFER_WARNED.compareAndSet(false, true)) {
          System.getLogger("mariner")
              .log(
                  System.Logger.Level.WARNING,
                  "Mariner: the socket's "
                      + option.name()
                      + " could not be raised to "
                      + size
                      + " bytes ("
                      + error
                      + "); the connection keeps the system's");
        }
      }
    }
  }

  /** The URL's {@code Host}: its host, with its port when it has one that is not its scheme's default */
  static String hostOf(URI url) {
    int port = url.getPort();
    boolean secure = "https".equalsIgnoreCase(url.getScheme());
    boolean defaultPort = port == -1 || port == (secure ? 443 : 80);
    return defaultPort ? url.getHost() : url.getHost() + ":" + port;
  }

  /** A failed exchange as {@link PageClient}'s message says it */
  private PageEndpointException failure(Throwable cause) {
    if (cause instanceof TimeoutException || cause instanceof SocketTimeoutException) {
      return new PageEndpointException("the page endpoint did not answer within " + seconds + " s");
    }
    String reason =
        cause instanceof IOException && cause.getMessage() == null
            ? cause.getClass().getSimpleName()
            : String.valueOf(cause.getMessage());
    return new PageEndpointException("the page endpoint did not answer (" + reason + ")");
  }

  /** Jetty's fields as the JDK's headers: names in any case, each name's values in order */
  private static HttpHeaders headersOf(HttpFields fields) {
    Map<String, List<String>> map = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
    for (HttpField field : fields) {
      map.computeIfAbsent(field.getName(), name -> new ArrayList<>()).add(field.getValue());
    }
    return HttpHeaders.of(map, (name, value) -> true);
  }

  /**
   * Jetty's connector with each new channel's buffers raised ({@link #raiseBuffers}): {@code configure} runs on the
   * channel Jetty has just opened, before it connects (its TCP options, which a Unix channel refuses, left to Jetty)
   */
  private static final class BufferedConnector extends ClientConnector {

    private final int size;

    BufferedConnector(int size) {
      this.size = size;
    }

    @Override
    protected void configure(SelectableChannel selectable) throws IOException {
      super.configure(selectable);
      if (selectable instanceof NetworkChannel channel) {
        raiseBuffers(channel, size);
      }
    }
  }

  /** Jetty's answer as the JDK's {@code HttpResponse}, what {@link MarinerPages} reads */
  private record Answer<T>(URI uri, int statusCode, HttpHeaders headers, T body) implements HttpResponse<T> {

    @Override
    public HttpRequest request() {
      return HttpRequest.newBuilder(uri).POST(HttpRequest.BodyPublishers.noBody()).build();
    }

    @Override
    public Optional<HttpResponse<T>> previousResponse() {
      return Optional.empty();
    }

    @Override
    public Optional<SSLSession> sslSession() {
      return Optional.empty();
    }

    @Override
    public java.net.http.HttpClient.Version version() {
      return java.net.http.HttpClient.Version.HTTP_1_1;
    }
  }
}

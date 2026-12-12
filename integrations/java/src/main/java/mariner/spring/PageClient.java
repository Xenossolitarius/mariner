package mariner.spring;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Pipes a page through Mariner's page endpoint ({@code POST /{rootBase}/_mariner/page} with
 * {@code Content-Type: text/html}) with the JDK's HTTP client: the page's bytes as the body, the rest as headers, the
 * answer the page itself ({@link #pipe}); or posts it in the endpoint's JSON form ({@link #post}). With a
 * {@link MarinerConfig#socket} every call goes over that Unix domain socket instead, through Jetty's HTTP client
 * ({@link SocketClient}: {@code org.eclipse.jetty:jetty-client} on the classpath), the same headers and answers
 */
public class PageClient {

  /** The visitor's URL, absolute */
  public static final String URL_HEADER = "Mariner-Url";

  /** How the page comes back ({@code in-order}, {@code any-order}; none: buffered) */
  public static final String STREAM_HEADER = "Mariner-Stream";

  /**
   * Before the page's own response headers the answer depends on: {@code Mariner-Page-Cache-Control},
   * {@code Mariner-Page-Content-Security-Policy}, {@code Mariner-Page-Vary}
   */
  public static final String PAGE_HEADER_PREFIX = "Mariner-Page-";

  /** The answer's islands left to the browser, JSON: {@code [{ "app", "id"?, "error" }]} */
  public static final String ISLAND_ERRORS_HEADER = "Mariner-Island-Errors";

  /** Where an island redirected while it rendered (a buffered answer's): {@link MarinerConfig#islandRedirects} */
  public static final String ISLAND_REDIRECT_HEADER = "Mariner-Island-Redirect";

  /**
   * The call's own headers: a forwarded header of these names is not sent (Mariner would take it for the call's);
   * every {@code mariner-*} header but {@code mariner-release} is the call's too
   */
  static final Set<String> CALL_HEADERS =
      Set.of(
          "accept",
          "accept-encoding",
          "authorization",
          "connection",
          "content-length",
          "content-type",
          "expect",
          "host",
          "keep-alive",
          "proxy-authorization",
          "proxy-connection",
          "te",
          "trailer",
          "transfer-encoding",
          "upgrade");

  private static final JsonMapper JSON = JsonMapper.builder().build();

  private final MarinerConfig config;
  private final HttpClient http;
  private final SocketClient socket;
  private final String socketFailure;

  /**
   * With a {@link MarinerConfig#socket}, Jetty's client started for it, raising each new connection's buffers to
   * {@link MarinerConfig#socketBuffer} (a value that is not a size: one warning, then the default): when it cannot
   * start (Jetty is not on the classpath), one warning ({@code System.Logger} {@code mariner}) and every call fails
   * with the reason (the page's islands render in the browser)
   */
  public PageClient(MarinerConfig config) {
    this.config = config;
    if (config.socket().isEmpty()) {
      this.http =
          HttpClient.newBuilder()
              .version(HttpClient.Version.HTTP_1_1)
              .connectTimeout(Duration.ofMillis(millis(config.timeout())))
              .followRedirects(HttpClient.Redirect.NEVER)
              .build();
      this.socket = null;
      this.socketFailure = null;
      return;
    }
    this.http = null;
    SocketClient started = null;
    String failure = null;
    int buffer = MarinerConfig.socketBufferSize(config.socketBuffer(), PageClient::warn);
    try {
      started = new SocketClient(Path.of(config.socket()), millis(config.timeout()), config.timeout(), buffer);
    } catch (LinkageError error) {
      failure = "MARINER_RENDER_SOCKET needs Jetty's HTTP client (org.eclipse.jetty:jetty-client) on the classpath";
    } catch (Exception error) {
      failure = "the client for MARINER_RENDER_SOCKET did not start (" + error.getMessage() + ")";
    }
    this.socket = started;
    this.socketFailure = failure;
    if (failure != null) {
      warn("Mariner: " + failure + "; the islands render in the browser");
    }
  }

  /** A warning about the client's settings, where it is made: the {@code System.Logger} {@code mariner} */
  private static void warn(String message) {
    System.getLogger("mariner").log(System.Logger.Level.WARNING, message);
  }

  /** A name the call sets itself: a visitor's header of that name is not sent */
  public static boolean isCallHeader(String name) {
    String lower = name.toLowerCase(Locale.ROOT);
    return CALL_HEADERS.contains(lower) || (lower.startsWith("mariner-") && !lower.equals("mariner-release"));
  }

  /**
   * Posts the page as it is and gives Mariner's answer once its headers came: a {@code 200} HTML page whose body the
   * caller reads as it arrives and closes. The timeout bounds the call until then (connecting, sending the page,
   * Mariner's first byte); the body has no deadline. Any failure is a {@link PageEndpointException}, the answer closed.
   */
  public HttpResponse<InputStream> pipe(PageCall call) throws PageEndpointException {
    URI url =
        config
            .pageUrl()
            .orElseThrow(
                () ->
                    new PageEndpointException(
                        config.url().isEmpty()
                            ? "MARINER_RENDER_URL is not set"
                            : "MARINER_RENDER_URL does not end with /render"));
    long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(millis(config.timeout()));
    HttpResponse<InputStream> answer;
    if (!config.socket().isEmpty()) {
      answer = socketClient().pipe(url, headers(call), call.page(), remaining(deadline));
    } else {
      List<URI> targets = targets(url);
      for (int index = 0; ; index++) {
        try {
          answer = send(targets.get(index), call, deadline);
          break;
        } catch (Refused refused) {
          if (index + 1 == targets.size()) {
            throw refused.failure;
          }
        }
      }
    }
    if (answer.statusCode() != 200) {
      String error = errorOf(answer.body());
      throw new PageEndpointException("the page endpoint answered " + answer.statusCode() + error);
    }
    String type = answer.headers().firstValue("Content-Type").orElse("").trim().toLowerCase(Locale.ROOT);
    if (!type.startsWith("text/html")) {
      close(answer.body());
      throw new PageEndpointException("the answer is not a page (Content-Type: " + type + ")");
    }
    return answer;
  }

  /** The JSON form: one call, the whole of it within the timeout */
  public PageAnswer post(Object payload) throws PageEndpointException {
    URI url =
        config
            .pageUrl()
            .orElseThrow(
                () ->
                    new PageEndpointException(
                        config.url().isEmpty()
                            ? "MARINER_RENDER_URL is not set"
                            : "MARINER_RENDER_URL does not end with /render"));
    long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(millis(config.timeout()));
    byte[] body = JSON.writeValueAsBytes(payload);
    if (!config.socket().isEmpty()) {
      return answerOf(socketClient().post(url, jsonHeaders(), body, remaining(deadline)));
    }
    List<URI> targets = targets(url);
    for (int index = 0; ; index++) {
      try {
        return send(targets.get(index), body, deadline);
      } catch (Refused refused) {
        if (index + 1 == targets.size()) {
          throw refused.failure;
        }
      }
    }
  }

  /**
   * The URL, then for a host that resolves to loopback addresses only ({@code localhost}) each other address as a
   * literal: the JDK's client connects to the first address alone, and Node ({@code sail serve}, {@code sail dev})
   * listens on {@code ::1} alone for {@code localhost} on macOS and many Linux systems. Any other host as it is: its
   * {@code Host} header stays its name
   */
  private static List<URI> targets(URI url) {
    List<URI> targets = new ArrayList<>(List.of(url));
    try {
      InetAddress[] addresses = InetAddress.getAllByName(url.getHost());
      if (addresses.length > 1 && Arrays.stream(addresses).allMatch(InetAddress::isLoopbackAddress)) {
        for (int index = 1; index < addresses.length; index++) {
          targets.add(
              new URI(
                  url.getScheme(),
                  url.getUserInfo(),
                  addresses[index].getHostAddress(),
                  url.getPort(),
                  url.getPath(),
                  url.getQuery(),
                  url.getFragment()));
        }
      }
    } catch (UnknownHostException | URISyntaxException | RuntimeException error) {
      // The URL as it is: the call says what is wrong
    }
    return targets;
  }

  /** A connection refused: the next address may answer */
  private static final class Refused extends Exception {
    private final PageEndpointException failure;

    Refused(PageEndpointException failure) {
      super(failure.getMessage(), null, false, false);
      this.failure = failure;
    }
  }

  /** The call, with no request timeout: the JDK's bounds the response's body too (Java 27) */
  private HttpRequest request(URI url, PageCall call) {
    HttpRequest.Builder request =
        HttpRequest.newBuilder(url).POST(HttpRequest.BodyPublishers.ofByteArray(call.page()));
    for (Map.Entry<String, String> header : headers(call)) {
      request.header(header.getKey(), header.getValue());
    }
    return request.build();
  }

  /**
   * The pipe's headers in order: the visitor's (a call header's name skipped), the page's, then the call's own
   */
  private List<Map.Entry<String, String>> headers(PageCall call) {
    List<Map.Entry<String, String>> headers = new ArrayList<>();
    boolean agent = false;
    for (Map.Entry<String, String> header : call.headers().entrySet()) {
      if (!isCallHeader(header.getKey())) {
        headers.add(Map.entry(header.getKey(), header.getValue()));
        agent |= header.getKey().equalsIgnoreCase("user-agent");
      }
    }
    if (!agent) {
      // An empty one: the JDK's own (Java-http-client/…) would be taken for the visitor's, and it adds it to a call
      // without one
      headers.add(Map.entry("User-Agent", ""));
    }
    for (Map.Entry<String, String> header : call.pageHeaders().entrySet()) {
      headers.add(Map.entry(PAGE_HEADER_PREFIX + header.getKey(), header.getValue()));
    }
    headers.add(Map.entry("Content-Type", "text/html; charset=utf-8"));
    headers.add(Map.entry(URL_HEADER, call.url()));
    if (!call.base().isEmpty()) {
      headers.add(Map.entry(MarinerPages.BASE_HEADER, call.base()));
    }
    if (!call.stream().equals(MarinerConfig.STREAM_BUFFERED)) {
      headers.add(Map.entry(STREAM_HEADER, call.stream()));
    }
    if (!config.secret().isEmpty()) {
      headers.add(Map.entry("Authorization", "Bearer " + config.secret()));
    }
    return headers;
  }

  /** The JSON form's headers over the socket, the JDK request's: {@code Content-Type}, {@code Accept}, the secret */
  private List<Map.Entry<String, String>> jsonHeaders() {
    List<Map.Entry<String, String>> headers = new ArrayList<>();
    headers.add(Map.entry("Content-Type", "application/json"));
    headers.add(Map.entry("Accept", "application/json"));
    if (!config.secret().isEmpty()) {
      headers.add(Map.entry("Authorization", "Bearer " + config.secret()));
    }
    return headers;
  }

  /** The socket's client, for the tests: null over TCP, or when it could not start */
  SocketClient socket() {
    return socket;
  }

  /** The socket's client, or the reason it could not start as the call's failure */
  private SocketClient socketClient() throws PageEndpointException {
    if (socket == null) {
      throw new PageEndpointException(socketFailure);
    }
    return socket;
  }

  /** What is left of the timeout, at least 1 ms */
  private static long remaining(long deadline) {
    return Math.max(1, TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime()));
  }

  private HttpResponse<InputStream> send(URI url, PageCall page, long deadline)
      throws PageEndpointException, Refused {
    long timeout = Math.max(1, TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime()));
    // The answer once its headers came (ofInputStream's body is the stream, read afterwards): the wait for it is the
    // deadline, the call cancelled past it (which aborts the exchange); the body has none
    CompletableFuture<HttpResponse<InputStream>> call =
        http.sendAsync(request(url, page), HttpResponse.BodyHandlers.ofInputStream());
    try {
      return call.get(timeout, TimeUnit.MILLISECONDS);
    } catch (TimeoutException error) {
      abandon(call);
      throw new PageEndpointException("the page endpoint did not answer within " + config.timeout() + " s");
    } catch (InterruptedException error) {
      abandon(call);
      Thread.currentThread().interrupt();
      throw new PageEndpointException("interrupted");
    } catch (ExecutionException error) {
      Throwable cause = error.getCause();
      if (cause instanceof HttpTimeoutException) {
        throw new PageEndpointException("the page endpoint did not answer within " + config.timeout() + " s");
      }
      String reason =
          cause instanceof IOException && cause.getMessage() == null
              ? cause.getClass().getSimpleName()
              : String.valueOf(cause.getMessage());
      PageEndpointException failure = new PageEndpointException("the page endpoint did not answer (" + reason + ")");
      if (cause instanceof ConnectException) {
        throw new Refused(failure);
      }
      throw failure;
    }
  }

  /** The JSON form's call: the answer read whole, the whole of it within the deadline */
  private PageAnswer send(URI url, byte[] body, long deadline) throws PageEndpointException, Refused {
    long timeout = Math.max(1, TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime()));
    HttpRequest.Builder request =
        HttpRequest.newBuilder(url)
            .timeout(Duration.ofMillis(timeout))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(body));
    if (!config.secret().isEmpty()) {
      request.header("Authorization", "Bearer " + config.secret());
    }
    CompletableFuture<HttpResponse<byte[]>> call =
        http.sendAsync(request.build(), HttpResponse.BodyHandlers.ofByteArray());
    HttpResponse<byte[]> response;
    try {
      response = call.get(timeout, TimeUnit.MILLISECONDS);
    } catch (TimeoutException error) {
      call.cancel(true);
      throw new PageEndpointException("the page endpoint did not answer within " + config.timeout() + " s");
    } catch (InterruptedException error) {
      call.cancel(true);
      Thread.currentThread().interrupt();
      throw new PageEndpointException("interrupted");
    } catch (ExecutionException error) {
      Throwable cause = error.getCause();
      if (cause instanceof HttpTimeoutException) {
        throw new PageEndpointException("the page endpoint did not answer within " + config.timeout() + " s");
      }
      String reason =
          cause instanceof IOException && cause.getMessage() == null
              ? cause.getClass().getSimpleName()
              : String.valueOf(cause.getMessage());
      PageEndpointException failure = new PageEndpointException("the page endpoint did not answer (" + reason + ")");
      if (cause instanceof ConnectException) {
        throw new Refused(failure);
      }
      throw failure;
    }
    return answerOf(response);
  }

  /** The JSON form's answer: a {@code 200} parsed, any other status a failure with its {@code error} */
  private static PageAnswer answerOf(HttpResponse<byte[]> response) throws PageEndpointException {
    if (response.statusCode() != 200) {
      throw new PageEndpointException("the page endpoint answered " + response.statusCode() + errorOf(response.body()));
    }
    return PageAnswer.parse(response.body());
  }

  /** A call given up: cancelled (the exchange aborted), or its answer closed should it have come meanwhile */
  private static void abandon(CompletableFuture<HttpResponse<InputStream>> call) {
    call.cancel(true);
    call.whenComplete(
        (answer, error) -> {
          if (answer != null) {
            close(answer.body());
          }
        });
  }

  /** The answer read to its end and left: the connection is kept for the next call */
  static void drain(InputStream body) {
    try (body) {
      body.transferTo(OutputStream.nullOutputStream());
    } catch (IOException ignored) {
      // Broke off: what it said in its headers stands
    }
  }

  static void close(InputStream body) {
    try {
      body.close();
    } catch (IOException ignored) {
      // The answer is given up
    }
  }

  private static long millis(double seconds) {
    return Math.max(1, Math.round(seconds * 1000));
  }

  /** The error of the JSON form's error answer, ": …", or nothing */
  private static String errorOf(byte[] body) {
    try {
      JsonNode error = JSON.readTree(body).path("error");
      return error.isString() && !error.stringValue().isEmpty() ? ": " + error.stringValue() : "";
    } catch (RuntimeException failure) {
      return "";
    }
  }

  /** The error of an error answer, ": …", or nothing; the answer closed */
  private static String errorOf(InputStream body) {
    try (body) {
      JsonNode error = JSON.readTree(body.readNBytes(64 * 1024)).path("error");
      return error.isString() && !error.stringValue().isEmpty() ? ": " + error.stringValue() : "";
    } catch (IOException | RuntimeException failure) {
      return "";
    }
  }
}

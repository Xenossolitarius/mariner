package mariner.spring;

import java.io.IOException;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Posts a page to Mariner's page endpoint ({@code POST /{rootBase}/_mariner/page}) with the JDK's HTTP client */
public class PageClient {

  private static final JsonMapper JSON = JsonMapper.builder().build();

  private final MarinerConfig config;
  private final HttpClient http;

  public PageClient(MarinerConfig config) {
    this.config = config;
    this.http =
        HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofMillis(millis(config.timeout())))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();
  }

  /** One call, the whole of it within the timeout */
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
      if (cause instanceof java.net.http.HttpTimeoutException) {
        throw new PageEndpointException("the page endpoint did not answer within " + config.timeout() + " s");
      }
      String reason = cause instanceof IOException && cause.getMessage() == null ? cause.getClass().getSimpleName() : String.valueOf(cause.getMessage());
      PageEndpointException failure = new PageEndpointException("the page endpoint did not answer (" + reason + ")");
      if (cause instanceof ConnectException) {
        throw new Refused(failure);
      }
      throw failure;
    }
    if (response.statusCode() != 200) {
      throw new PageEndpointException("the page endpoint answered " + response.statusCode() + errorOf(response.body()));
    }
    return PageAnswer.parse(response.body());
  }

  private static long millis(double seconds) {
    return Math.max(1, Math.round(seconds * 1000));
  }

  private static String errorOf(byte[] body) {
    try {
      JsonNode error = JSON.readTree(body).path("error");
      return error.isString() && !error.stringValue().isEmpty() ? ": " + error.stringValue() : "";
    } catch (RuntimeException failure) {
      return "";
    }
  }
}

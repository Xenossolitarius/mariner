package mariner.spring;

import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.json.JsonMapper;

/** The fake page endpoint ({@code integrations/fixtures/page-endpoint.mjs}), started once per test JVM */
public final class PageEndpointFixture {

  public static final String SECRET = "fixture-secret";
  private static final Pattern ECHO =
      Pattern.compile("<script type=\"application/json\" id=\"fixture-echo\"[^>]*>(.*?)</script>", Pattern.DOTALL);
  private static String url;
  private static Socket socket;

  private PageEndpointFixture() {}

  /** Its render URL (the page endpoint is the sibling {@code …/_mariner/page}); skips the test without Node */
  public static synchronized String renderUrl() {
    if (url != null) {
      return url;
    }
    url = start(List.of("--secret", SECRET), null);
    return url;
  }

  /**
   * A second fake listening on a Unix domain socket ({@code --socket}), started once per test JVM: its render URL
   * ({@code http://localhost/mariner/_mariner/render}) and the socket's path (in the JDK's temp dir, removed with its
   * dir when the JVM exits); its echo adds {@code socket}: {@code { host, connection }}. Skips the test without Node
   * or when the temp dir's path is too long for a socket
   */
  public static synchronized Socket socket() {
    if (socket != null) {
      return socket;
    }
    Path dir;
    try {
      dir = Files.createTempDirectory("mrn");
    } catch (IOException error) {
      throw new UncheckedIOException(error);
    }
    Path path = dir.resolve("f.sock");
    // macOS allows 103 bytes, Linux 107
    assumeTrue(
        path.toString().getBytes(StandardCharsets.UTF_8).length <= 100, "the temp dir's path is too long: " + path);
    String render =
        start(
            List.of("--secret", SECRET, "--socket", path.toString()),
            () -> {
              try {
                Files.deleteIfExists(path);
                Files.deleteIfExists(dir);
              } catch (IOException ignored) {
                // the JVM exits
              }
            });
    socket = new Socket(render, path.toString());
    return socket;
  }

  /** The fake on a socket: its render URL, and where to connect */
  public record Socket(String url, String path) {}

  /**
   * The fake started with {@code args}: its render URL. When the JVM exits its stdin is closed (it exits, removing its
   * socket file), it is stopped if it has not within 2 s, then {@code after} runs
   */
  private static String start(List<String> args, Runnable after) {
    String node = System.getenv().getOrDefault("NODE", "node");
    Path fixture = Path.of("..", "fixtures", "page-endpoint.mjs").toAbsolutePath().normalize();
    List<String> command = new ArrayList<>(List.of(node, fixture.toString()));
    command.addAll(args);
    String line;
    try {
      Process process = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.INHERIT).start();
      line = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8)).readLine();
      Runtime.getRuntime()
          .addShutdownHook(
              new Thread(
                  () -> {
                    try {
                      process.getOutputStream().close();
                    } catch (IOException ignored) {
                      // it exits with its stdin, or here
                    }
                    if (after != null) {
                      try {
                        process.waitFor(2, TimeUnit.SECONDS);
                      } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                      }
                    }
                    process.destroy();
                    if (after != null) {
                      after.run();
                    }
                  }));
    } catch (IOException error) {
      line = null;
    }
    assumeTrue(line != null && line.startsWith("ready "), "node and the fake page endpoint are needed");
    return line.substring("ready ".length()).trim();
  }

  /** What the fake read from the call: the echo script it put in the page's head */
  @SuppressWarnings("unchecked")
  public static Map<String, Object> echoOf(String html) {
    Matcher match = ECHO.matcher(html);
    if (!match.find()) {
      throw new AssertionError("the page has no fixture echo: the fake did not render it\n" + html);
    }
    return JsonMapper.builder().build().readValue(match.group(1), Map.class);
  }
}

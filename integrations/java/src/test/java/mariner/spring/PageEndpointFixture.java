package mariner.spring;

import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.json.JsonMapper;

/** The fake page endpoint ({@code integrations/fixtures/page-endpoint.mjs}), started once per test JVM */
public final class PageEndpointFixture {

  public static final String SECRET = "fixture-secret";
  private static final Pattern ECHO =
      Pattern.compile("<script type=\"application/json\" id=\"fixture-echo\"[^>]*>(.*?)</script>", Pattern.DOTALL);
  private static String url;

  private PageEndpointFixture() {}

  /** Its render URL (the page endpoint is the sibling {@code …/_mariner/page}); skips the test without Node */
  public static synchronized String renderUrl() {
    if (url != null) {
      return url;
    }
    String node = System.getenv().getOrDefault("NODE", "node");
    Path fixture = Path.of("..", "fixtures", "page-endpoint.mjs").toAbsolutePath().normalize();
    String line;
    try {
      Process process =
          new ProcessBuilder(node, fixture.toString(), "--secret", SECRET)
              .redirectError(ProcessBuilder.Redirect.INHERIT)
              .start();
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
                    process.destroy();
                  }));
    } catch (IOException error) {
      line = null;
    }
    assumeTrue(line != null && line.startsWith("ready "), "node and the fake page endpoint are needed");
    url = line.substring("ready ".length()).trim();
    return url;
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

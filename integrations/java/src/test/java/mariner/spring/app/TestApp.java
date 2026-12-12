package mariner.spring.app;

import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ResponseBody;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** A Spring Boot app with Thymeleaf pages, for the filter's tests */
@SpringBootApplication
public class TestApp {

  static final String ISLAND = "<mariner-island ssr name=\"cart\"></mariner-island>";

  /** A page whose island the fake answers with the marker's behaviour */
  static String marked(String marker) {
    return "<!doctype html><html><head></head><body>" + ISLAND + marker + "</body></html>";
  }

  @Controller
  static class Pages {

    @GetMapping("/page")
    String page(Model model, HttpServletResponse response) {
      response.addHeader("Set-Cookie", "theme=dark; Path=/");
      Map<String, Object> props = new LinkedHashMap<>();
      props.put("title", "Fish & <Chips> é");
      model.addAttribute("title", "Shop");
      model.addAttribute("props", props);
      model.addAttribute("fallback", "<p>Loading…</p>");
      model.addAttribute("cargo", Map.of("tip", "</script>"));
      model.addAttribute("nonce", "n0");
      return "page";
    }

    @GetMapping(value = "/raw", produces = MediaType.TEXT_HTML_VALUE)
    @ResponseBody
    String raw() {
      return "<html><head></head><body>" + ISLAND + "</body></html>";
    }

    /** The fake's answer paused for 600 ms after the page's first part */
    @GetMapping(value = "/paused", produces = MediaType.TEXT_HTML_VALUE)
    @ResponseBody
    String paused(HttpServletResponse response) {
      response.addHeader("Set-Cookie", "theme=dark; Path=/");
      return marked("<!-- fixture:pause=600 -->");
    }

    /** The fake's answer broken off after the page's first part */
    @GetMapping(value = "/cut", produces = MediaType.TEXT_HTML_VALUE)
    @ResponseBody
    String cut() {
      return marked("<!-- fixture:cut -->");
    }

    /** The fake's answer a 500 */
    @GetMapping(value = "/failing", produces = MediaType.TEXT_HTML_VALUE)
    @ResponseBody
    String failing() {
      return marked("<!-- fixture:status=500 -->");
    }

    /** An island that redirects to {@code /login?next=1}, the page with every header that says what its body is */
    @GetMapping(value = "/redirecting", produces = MediaType.TEXT_HTML_VALUE)
    @ResponseBody
    String redirecting(HttpServletResponse response) {
      response.addHeader("Set-Cookie", "theme=dark; Path=/");
      response.setHeader("X-Own", "kept");
      response.setHeader("ETag", "\"page\"");
      response.setHeader("Last-Modified", "Sat, 12 Dec 2026 10:00:00 GMT");
      response.setHeader("Content-Disposition", "inline");
      response.setLocale(Locale.forLanguageTag("hr"));
      return marked(
          "<mariner-island ssr name=\"redirect-login\" props=\"{&quot;to&quot;:&quot;/login?next=1&quot;}\">"
              + "</mariner-island>");
    }

    @GetMapping("/stream")
    ResponseEntity<StreamingResponseBody> stream() {
      StreamingResponseBody body =
          out -> {
            out.write("<html><body>".getBytes(StandardCharsets.UTF_8));
            out.flush();
            out.write((ISLAND + "</body></html>").getBytes(StandardCharsets.UTF_8));
          };
      return ResponseEntity.ok().contentType(MediaType.TEXT_HTML).body(body);
    }

    @GetMapping(value = "/missing", produces = MediaType.TEXT_HTML_VALUE)
    ResponseEntity<String> missing() {
      return ResponseEntity.status(404).body(ISLAND);
    }

    @GetMapping("/data")
    @ResponseBody
    Map<String, String> data() {
      return Map.of("html", ISLAND);
    }
  }
}

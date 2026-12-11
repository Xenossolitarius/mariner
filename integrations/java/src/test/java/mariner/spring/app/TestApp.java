package mariner.spring.app;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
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

  @Controller
  static class Pages {

    @GetMapping("/page")
    String page(Model model) {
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

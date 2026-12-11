# frozen_string_literal: true

require_relative "test_helper"

# Against a real page endpoint (`sail dev`, `sail serve --render`): skipped unless MARINER_RENDER_URL is set; over the
# Unix domain socket MARINER_RENDER_SOCKET names when it is set (`sail serve --render --socket <path>`, the URL then
# `http://localhost/{rootBase}/_mariner/render`). MARINER_TEST_APP names an `ssr` app it serves (default `tides`, the
# playground's); the timeout is 5 s unless MARINER_RENDER_TIMEOUT is set (`sail dev`'s first render compiles the
# app). The pipe in each stream mode, then the JSON form (buffered only).
class IntegrationTest < Minitest::Test
  CASES = {
    Mariner::Config::STREAM_BUFFERED => [Mariner::Config::FORM_PIPE, Mariner::Config::STREAM_BUFFERED],
    Mariner::Config::STREAM_IN_ORDER => [Mariner::Config::FORM_PIPE, Mariner::Config::STREAM_IN_ORDER],
    Mariner::Config::STREAM_ANY_ORDER => [Mariner::Config::FORM_PIPE, Mariner::Config::STREAM_ANY_ORDER],
    Mariner::Config::FORM_JSON => [Mariner::Config::FORM_JSON, Mariner::Config::STREAM_BUFFERED]
  }.freeze

  CASES.each do |name, (form, mode)|
    define_method("test_the_page_endpoint_renders_an_island: #{name}") do
      skip "MARINER_RENDER_URL is not set" if ENV["MARINER_RENDER_URL"].to_s.strip.empty?

      app = ENV.fetch("MARINER_TEST_APP", "").then { |named| named.empty? ? "tides" : named }
      overrides = { form: form, stream: mode }
      overrides[:timeout] = 5.0 if ENV["MARINER_RENDER_TIMEOUT"].to_s.strip.empty?
      page = "<!doctype html><html><head><title>t</title></head><body>" \
             "#{Mariner::Html.island(app, {}, id: "it-1", fallback: "<p>fallback</p>")}</body></html>"
      headers = { "content-type" => "text/html; charset=utf-8" }
      warnings = Warnings.new
      html = Mariner::Pages.new(Mariner::Config.from_env(ENV, **overrides), logger: warnings)
                           .render(page, headers, url: "http://localhost/", request_headers: {})
                           .force_encoding(Encoding::UTF_8)
      assert_empty warnings.lines
      assert_includes html, %(name="#{app}")
      assert_includes html, 'id="it-1"'
      assert html.end_with?("</body></html>"), html[-200..]
      case mode
      when Mariner::Config::STREAM_BUFFERED
        assert_includes html, "<mariner-island ssr "
        refute_includes html, "<p>fallback</p>"
      when Mariner::Config::STREAM_IN_ORDER
        assert_includes html, "<mariner-swap hidden></mariner-swap>"
        assert_equal "no-store, private", headers["cache-control"]
      else
        assert_includes html, "<mariner-island stream "
        assert_includes html, %(<template data-mariner-result="#{app}">)
        assert_equal "no-store, private", headers["cache-control"]
      end
    end
  end
end

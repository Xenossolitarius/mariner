# frozen_string_literal: true

require_relative "test_helper"

# Against a real page endpoint (`sail dev`, `sail serve --render`): skipped unless MARINER_RENDER_URL is set.
# MARINER_TEST_APP names an `ssr` app it serves (default `tides`, the playground's).
class IntegrationTest < Minitest::Test
  def test_the_page_endpoint_renders_an_island
    skip "MARINER_RENDER_URL is not set" if ENV["MARINER_RENDER_URL"].to_s.strip.empty?

    app = ENV.fetch("MARINER_TEST_APP", "").then { |name| name.empty? ? "tides" : name }
    page = "<!doctype html><html><head><title>t</title></head><body>#{Mariner::Html.island(app, {}, id: "it-1")}</body></html>"
    answer = Mariner::PageClient.new(Mariner::Config.from_env).post(
      { html: page, request: { url: "http://localhost/", headers: {} } }
    )
    assert_equal 1, answer.islands.size
    assert_equal app, answer.islands.first["app"]
    assert answer.rendered
    assert_nil answer.islands.first["error"]
    assert_includes answer.html, %(name="#{app}")
  end
end

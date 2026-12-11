# frozen_string_literal: true

$LOAD_PATH.unshift File.expand_path("../lib", __dir__)

require "json"
require "logger"
require "stringio"
require "minitest/autorun"
require "mariner"

# The fake page endpoint (`integrations/fixtures/page-endpoint.mjs`), started once for the test run with `SECRET`; it
# exits when its stdin closes (this process went away)
module Fixture
  SECRET = "fixture-secret"
  SCRIPT = File.expand_path("../../fixtures/page-endpoint.mjs", __dir__)
  ECHO = %r{<script type="application/json" id="fixture-echo"[^>]*>(.*?)</script>}m
  PAGE = "<!doctype html><html><head><title>Shop</title></head><body>" \
         "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\">Loading…</mariner-island>" \
         "</body></html>"

  module_function

  # Node, from `NODE` or the `PATH`; nil without it (the fake's tests are skipped)
  def node
    return ENV["NODE"] unless ENV["NODE"].to_s.empty?

    ENV.fetch("PATH", "").split(File::PATH_SEPARATOR).map { |dir| File.join(dir, "node") }.find { |path| File.executable?(path) }
  end

  # The fake's render URL (its page endpoint is the sibling `…/_mariner/page`)
  def render_url
    @render_url ||= begin
      io = IO.popen([node, SCRIPT, "--secret", SECRET], "r+")
      line = io.gets.to_s
      raise "the fake page endpoint did not start: #{line.inspect}" unless line.start_with?("ready ")

      at_exit do
        io.close_write
        io.close
      end
      line.delete_prefix("ready ").strip
    end
  end

  # What the fake read from the call, from the echo script it put in the page's head
  def echo_of(html)
    match = ECHO.match(html)
    raise "the page has no fixture echo: the fake did not render it" unless match

    JSON.parse(match[1])
  end
end

# A test against the fake: skipped without Node
module FixtureTest
  def setup
    skip "node is not installed: the fake page endpoint needs it" unless Fixture.node
    super
  end
end

# A logger keeping its warnings
class Warnings < Logger
  def initialize
    @io = StringIO.new
    super(@io, level: Logger::WARN, formatter: ->(_severity, _time, _program, message) { "#{message}\n" })
  end

  def lines
    @io.string.lines.map(&:chomp)
  end
end

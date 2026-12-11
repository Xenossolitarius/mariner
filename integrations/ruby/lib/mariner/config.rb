# frozen_string_literal: true

module Mariner
  # Where the render service is and what goes to it, from the environment with the Laravel package's names.
  #
  # `url` is the render endpoint (`…/_mariner/render`, `MARINER_RENDER_URL`); the page endpoint is its sibling, the
  # trailing `/render` replaced with `/page`. Empty: nothing is rendered on the server, the islands mount in the
  # browser. `secret` (`MARINER_RENDER_SECRET`) goes as `Authorization: Bearer`, `timeout` (`MARINER_RENDER_TIMEOUT`)
  # in seconds, `base` (`MARINER_BASE`) is the page base of the apps' routes, `proxy` (`MARINER_PROXY`) says Mariner is
  # in front of every request (it renders the page itself). `forward_cookies`: the cookies of the forwarded `Cookie`
  # header (nil: all of them).
  class Config < Data.define(:url, :secret, :timeout, :base, :proxy, :forward_headers, :forward_cookies)
    # The request headers sent along with the page by default (Laravel's `forward_headers`)
    DEFAULT_FORWARD_HEADERS = %w[cookie mariner-release accept-language user-agent].freeze
    # Seconds the page endpoint has to answer
    DEFAULT_TIMEOUT = 1.5
    TRUE = %w[1 true on yes].freeze

    def initialize(url: "", secret: "", timeout: DEFAULT_TIMEOUT, base: "", proxy: false,
                   forward_headers: DEFAULT_FORWARD_HEADERS, forward_cookies: nil)
      super(
        url: url.to_s.strip,
        secret: secret.to_s.strip,
        timeout: timeout,
        base: base.to_s.strip,
        proxy: proxy ? true : false,
        forward_headers: forward_headers.map { |name| name.to_s.strip.downcase }.freeze,
        forward_cookies: forward_cookies&.map(&:to_s)&.freeze
      )
    end

    # The settings the environment gives (`ENV` by default), with `overrides` on top
    def self.from_env(env = ENV, **overrides)
      new(
        url: env.fetch("MARINER_RENDER_URL", ""),
        secret: env.fetch("MARINER_RENDER_SECRET", ""),
        timeout: seconds(env["MARINER_RENDER_TIMEOUT"]),
        base: env.fetch("MARINER_BASE", ""),
        proxy: TRUE.include?(env.fetch("MARINER_PROXY", "").strip.downcase),
        **overrides.compact
      )
    end

    # `MARINER_RENDER_TIMEOUT`'s seconds; empty, not a number or not positive: the default
    def self.seconds(value)
      seconds = Float(value.to_s.strip, exception: false)
      seconds&.positive? && seconds.finite? ? seconds : DEFAULT_TIMEOUT
    end

    # The page endpoint: the render endpoint's trailing `/render` replaced with `/page`; nil when `url` is empty or
    # ends otherwise (a failure: the islands mount in the browser)
    def page_url
      url = self.url.sub(%r{/+\z}, "")
      url.end_with?("/render") ? "#{url.delete_suffix("render")}page" : nil
    end

    # The request headers that go with the page (names lower case): those `forward_headers` lists, the `Cookie`
    # header with only the cookies `forward_cookies` names (all when nil); empty values left out. `headers` maps
    # lower-case names to values.
    def forwarded(headers)
      forward_headers.each_with_object({}) do |name, out|
        value = headers[name].to_s
        next if name.empty? || value.empty?

        if name == "cookie" && forward_cookies
          value = value.split(";").map(&:strip).select { |pair| forward_cookies.include?(pair.split("=", 2).first.to_s.strip) }.join("; ")
          next if value.empty?
        end
        out[name] = value
      end
    end
  end
end

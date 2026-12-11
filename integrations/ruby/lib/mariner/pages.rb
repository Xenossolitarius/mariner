# frozen_string_literal: true

require "logger"

module Mariner
  # The page endpoint's side in the backend: `render` takes a page's bytes and its response headers and gives them
  # back, its `ssr` islands rendered, or as they were with those islands left to the browser. It never raises.
  class Pages
    # The response header telling Mariner in front the page base
    BASE_HEADER = "mariner-base"
    # The page headers the answer depends on
    PAGE_HEADERS = %w[cache-control content-security-policy vary].freeze
    ISLAND = /<mariner-island/i
    # The island helper's exact form, which the failure path turns into a client-only island
    SSR_FORM = "<mariner-island ssr ".b.freeze
    CLIENT_FORM = "<mariner-island ".b.freeze
    CHARSET = /charset\s*=\s*"?([^\s;"]+)/i

    attr_reader :config

    def initialize(config = nil, client: nil, logger: nil)
      @config = config || Config.from_env
      @client = client || PageClient.new(@config)
      @logger = logger || Logger.new($stderr)
    end

    # Every value of a header joined with `, ` (nil when there is none); the name in any case. Rack 3 headers may
    # hold an Array of values, Rack 2's several lines.
    def self.header(headers, name)
      values = headers.filter_map { |key, value| value if key.to_s.casecmp?(name) }
      values = values.flat_map { |value| value.is_a?(Array) ? value : value.to_s.split("\n") }
      values.empty? ? nil : values.join(", ")
    end

    # The headers without `name` (in any case), then `name` set to `value`
    def self.set(headers, name, value)
      headers.each_key.select { |key| key.to_s.casecmp?(name) }.each { |key| headers.delete(key) }
      headers[name] = value
      headers
    end

    # An HTML page (or a response of no type), not a download
    def self.html?(headers)
      return false if header(headers, "content-disposition").to_s.strip.downcase.start_with?("attachment")

      type = header(headers, "content-type")
      type.nil? || type.strip.downcase.start_with?("text/html")
    end

    # A response the middleware renders: a 200 HTML page to a request that is not `HEAD`, not compressed, not a file
    # (a response with `Accept-Ranges`, what file responses send)
    def self.page?(method, status, headers)
      return false if method.to_s.upcase == "HEAD" || status.to_i != 200 || !html?(headers)

      ["", "identity"].include?(header(headers, "content-encoding").to_s.strip.downcase) &&
        ["", "none"].include?(header(headers, "accept-ranges").to_s.strip.downcase)
    end

    # Mariner is in front (the request's `Mariner-Proxy` header, or `MARINER_PROXY`): it renders the page.
    # `request_headers` maps lower-case names to values.
    def proxied?(request_headers)
      config.proxy || !request_headers["mariner-proxy"].to_s.strip.empty?
    end

    # Proxy mode: `Mariner-Base` on an HTML response, when configured, unless it has one
    def for_proxy(headers)
      return headers if config.base.empty? || !self.class.html?(headers) || self.class.header(headers, BASE_HEADER)

      headers[BASE_HEADER] = config.base
      headers
    end

    # The page with its `ssr` islands rendered: `headers` (changed in place) get the answer's `cache-control`, its
    # `vary` names, its cookies and the new `content-length`. On any failure the page as it was with every
    # `<mariner-island ssr ` a client-only island, and one warning. `request_headers` maps lower-case names to
    # values; `nonce` is the page's CSP nonce when its response does not say it (Rails sets the header later).
    def render(body, headers, url:, request_headers:, nonce: nil)
      body = body.b
      return body unless ISLAND.match?(body)

      charset = self.class.header(headers, "content-type").to_s[CHARSET, 1] || "utf-8"
      html = decoded(body, charset)
      answer = @client.post(payload(html, headers, url, request_headers, nonce))
      applied(answer, charset, headers)
    rescue StandardError => e # never take the page down
      @logger.warn("Mariner: the page endpoint failed, the page's islands render in the browser: #{e.message}")
      self.class.without_ssr(body, headers)
    end

    # Every `<mariner-island ssr ` turned into `<mariner-island `: those islands mount in the browser
    def self.without_ssr(body, headers)
      return body unless body.include?(SSR_FORM)

      body = body.gsub(SSR_FORM, CLIENT_FORM)
      set(headers, "content-length", body.bytesize.to_s) if header(headers, "content-length")
      body
    end

    # The page's `Vary` with the answer's names added (once each; `*` stays `*`)
    def self.merged_vary(current, vary)
      names = current.to_s.split(",").map(&:strip).reject(&:empty?)
      return current if names.include?("*")

      known = names.map(&:downcase)
      added = vary.split(",").map(&:strip).reject(&:empty?).select do |name|
        known.include?(name.downcase) ? false : (known << name.downcase)
      end
      added.empty? ? current : (names + added).join(", ")
    end

    private

    def decoded(body, charset)
      encoding = Encoding.find(charset)
      html = body.dup.force_encoding(encoding)
      raise PageEndpointError, "the page is not #{charset} text" unless html.valid_encoding?

      html.encode(Encoding::UTF_8)
    rescue ArgumentError, EncodingError
      raise PageEndpointError, "the page is not #{charset} text"
    end

    def payload(html, headers, url, request_headers, nonce)
      payload = { html: html, request: { url: url, headers: config.forwarded(request_headers) } }
      page_headers = PAGE_HEADERS.to_h { |name| [name, self.class.header(headers, name)] }.compact
      page_headers["content-security-policy"] ||= "script-src 'nonce-#{nonce}'; style-src 'nonce-#{nonce}'" if nonce
      payload[:headers] = page_headers unless page_headers.empty?
      unless config.base.empty?
        raise PageEndpointError, "MARINER_BASE is not a path starting with /: #{config.base}" if !config.base.start_with?("/") || config.base.start_with?("//")

        payload[:base] = config.base
      end
      payload
    end

    def applied(answer, charset, headers)
      body = answer.html.encode(charset, fallback: ->(character) { "&##{character.ord};" }).b
      self.class.set(headers, "cache-control", answer.cache_control) if answer.cache_control
      if answer.vary && !answer.vary.empty?
        vary = self.class.merged_vary(self.class.header(headers, "vary"), answer.vary)
        self.class.set(headers, "vary", vary) if vary
      end
      append_cookies(headers, answer.cookies) unless answer.cookies.empty?
      self.class.set(headers, "content-length", body.bytesize.to_s)
      left = answer.islands.select { |island| island["error"].is_a?(String) && !island["error"].empty? }
      @logger.warn("Mariner: islands left to the browser: #{left.map { |island| described(island) }.join("; ")}") unless left.empty?
      body
    end

    # The answer's cookies after the page's own: an Array in Rack 3, lines in Rack 2
    def append_cookies(headers, cookies)
      key = headers.each_key.find { |name| name.to_s.casecmp?("set-cookie") } || "set-cookie"
      current = headers[key]
      current = current.is_a?(Array) ? current : current.to_s.split("\n")
      headers.delete(key)
      all = current + cookies
      headers["set-cookie"] = rack3? ? all : all.join("\n")
    end

    def rack3?
      !defined?(Rack.release) || Gem::Version.new(Rack.release) >= Gem::Version.new("3")
    end

    def described(island)
      name = island["app"].to_s
      name += " (#{island["id"]})" if island["id"].is_a?(String) && !island["id"].empty?
      "#{name}: #{island["error"]}"
    end
  end
end

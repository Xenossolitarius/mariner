# frozen_string_literal: true

module Mariner
  # Where the render service is and what goes to it, from the environment with the Laravel package's names.
  #
  # `url` is the render endpoint (`…/_mariner/render`, `MARINER_RENDER_URL`); the page endpoint is its sibling, the
  # trailing `/render` replaced with `/page`. Empty: nothing is rendered on the server, the islands mount in the
  # browser. `secret` (`MARINER_RENDER_SECRET`) goes as `Authorization: Bearer`, `timeout` (`MARINER_RENDER_TIMEOUT`)
  # in seconds, until the answer's first byte (the JSON form: the whole answer), `base` (`MARINER_BASE`) is the page
  # base of the apps' routes, `stream` (`MARINER_STREAM`, read by `stream_mode`) how the answer comes: `buffered` (the
  # page whole), `in-order` or `any-order` (streamed as Mariner writes it), `form` (`MARINER_PAGE_FORM`, read by
  # `page_form`) the page endpoint's form the call takes: `pipe` (the default: the page as the body, the answer the
  # page) or `json` (the page in a JSON payload, the answer read whole: buffered only), `proxy` (`MARINER_PROXY`) says
  # Mariner is in front of every request (it renders the page itself). `forward_cookies`: the cookies of the forwarded
  # `Cookie` header (nil: all of them). `socket` (`MARINER_RENDER_SOCKET`) is the path of a Unix domain socket Mariner
  # listens on (`sail serve --render --socket <path>`): every call connects there instead of the URL's host and port,
  # the URL still giving the path and the `Host` header, plain HTTP whatever its scheme. Empty: TCP to the URL.
  # `socket_buffer` (`MARINER_RENDER_SOCKET_BUFFER`, read by `socket_buffer_size`) is the size in bytes each new
  # connection to that socket raises its receive and send buffers to where the system's are smaller (macOS gives a Unix
  # socket 8 KiB; Linux's larger ones are never lowered): 128 KiB by default, 0 (`off`) the system's as they are.
  # `island_redirects` (`MARINER_ISLAND_REDIRECTS`): a page whose island redirected while it rendered is a `302` to
  # where it went, in place of the page (buffered pages only); off, the default, the page goes out and that island's app
  # navigates in the browser.
  class Config < Data.define(:url, :secret, :timeout, :base, :stream, :form, :proxy, :forward_headers, :forward_cookies,
                             :socket, :socket_buffer, :island_redirects)
    # The request headers sent along with the page by default (Laravel's `forward_headers`)
    DEFAULT_FORWARD_HEADERS = %w[cookie mariner-release accept-language user-agent].freeze
    # Seconds the page endpoint has to send the answer's first byte (the JSON form: the whole answer)
    DEFAULT_TIMEOUT = 1.5
    # The stream modes (`MARINER_STREAM`, the Laravel package's names): the page whole, or streamed in one of two orders
    STREAM_BUFFERED = "buffered"
    STREAM_IN_ORDER = "in-order"
    STREAM_ANY_ORDER = "any-order"
    # The page endpoint's forms (`MARINER_PAGE_FORM`): the pipe (the default), or the JSON form (buffered only)
    FORM_PIPE = "pipe"
    FORM_JSON = "json"
    TRUE = %w[1 true on yes].freeze
    # The socket buffers' size by default (`MARINER_RENDER_SOCKET_BUFFER` unset or empty): TCP's on macOS
    DEFAULT_SOCKET_BUFFER = 128 * 1024
    # The smallest size `MARINER_RENDER_SOCKET_BUFFER` takes
    MIN_SOCKET_BUFFER = 1024
    # `MARINER_RENDER_SOCKET_BUFFER`'s values (any case) leaving the system's buffers as they are
    SOCKET_BUFFER_OFF = %w[0 off none false no].freeze
    SOCKET_BUFFER_UNITS = { "k" => 1024, "kb" => 1024, "kib" => 1024, "m" => 1024 * 1024, "mb" => 1024 * 1024,
                            "mib" => 1024 * 1024 }.freeze

    # The `form` given when it was neither `pipe` nor `json` (nor empty): the pipe is used, and `Pages` warns once
    attr_reader :unknown_form
    # The `socket_buffer` given when it was neither a size nor off (nor empty): the default is used, and `Pages` warns
    # once
    attr_reader :invalid_socket_buffer

    def initialize(url: "", secret: "", timeout: DEFAULT_TIMEOUT, base: "", stream: STREAM_BUFFERED, form: FORM_PIPE,
                   proxy: false, forward_headers: DEFAULT_FORWARD_HEADERS, forward_cookies: nil, socket: "",
                   socket_buffer: "", island_redirects: false)
      given = form.to_s.strip
      @unknown_form = given unless given.empty? || [FORM_PIPE, FORM_JSON].include?(given.downcase)
      buffer = self.class.socket_buffer_size(socket_buffer)
      @invalid_socket_buffer = socket_buffer.to_s.strip unless buffer
      super(
        url: url.to_s.strip,
        secret: secret.to_s.strip,
        timeout: timeout,
        base: base.to_s.strip,
        stream: self.class.stream_mode(stream),
        form: self.class.page_form(given),
        proxy: proxy ? true : false,
        forward_headers: forward_headers.map { |name| name.to_s.strip.downcase }.freeze,
        forward_cookies: forward_cookies&.map(&:to_s)&.freeze,
        socket: socket.to_s.strip,
        socket_buffer: buffer || DEFAULT_SOCKET_BUFFER,
        island_redirects: island_redirects ? true : false
      )
    end

    # The settings the environment gives (`ENV` by default), with `overrides` on top
    def self.from_env(env = ENV, **overrides)
      new(
        url: env.fetch("MARINER_RENDER_URL", ""),
        secret: env.fetch("MARINER_RENDER_SECRET", ""),
        timeout: seconds(env["MARINER_RENDER_TIMEOUT"]),
        base: env.fetch("MARINER_BASE", ""),
        stream: env.fetch("MARINER_STREAM", ""),
        form: env.fetch("MARINER_PAGE_FORM", ""),
        proxy: TRUE.include?(env.fetch("MARINER_PROXY", "").strip.downcase),
        socket: env.fetch("MARINER_RENDER_SOCKET", ""),
        socket_buffer: env.fetch("MARINER_RENDER_SOCKET_BUFFER", ""),
        island_redirects: TRUE.include?(env.fetch("MARINER_ISLAND_REDIRECTS", "").strip.downcase),
        **overrides.compact
      )
    end

    # `MARINER_RENDER_TIMEOUT`'s seconds; empty, not a number or not positive: the default
    def self.seconds(value)
      seconds = Float(value.to_s.strip, exception: false)
      seconds&.positive? && seconds.finite? ? seconds : DEFAULT_TIMEOUT
    end

    # `MARINER_STREAM` as the Laravel package reads it: `in-order`; `any-order`, `stream` or a true value (`true` too)
    # any order; anything else buffered
    def self.stream_mode(value)
      text = value.to_s.strip.downcase
      return STREAM_IN_ORDER if text == STREAM_IN_ORDER
      return STREAM_ANY_ORDER if text == STREAM_ANY_ORDER || text == "stream" || TRUE.include?(text)

      STREAM_BUFFERED
    end

    # `MARINER_PAGE_FORM`: `json` (in any case) the JSON form; anything else the pipe
    def self.page_form(value)
      value.to_s.strip.downcase == FORM_JSON ? FORM_JSON : FORM_PIPE
    end

    # `MARINER_RENDER_SOCKET_BUFFER` in bytes: empty the default (128 KiB); `0`, `off`, `none`, `false` or `no` (any
    # case) 0, the system's buffers left alone; a whole number of bytes, or one with `k` or `m` (binary; `kb`, `kib`,
    # `mb`, `mib` too; any case), at least 1024: that size; anything else nil (`Config` takes the default and notes it)
    def self.socket_buffer_size(value)
      text = value.to_s.strip.downcase
      return DEFAULT_SOCKET_BUFFER if text.empty?
      return 0 if SOCKET_BUFFER_OFF.include?(text)

      match = /\A(\d+)([a-z]*)\z/.match(text)
      unit = match && (match[2].empty? ? 1 : SOCKET_BUFFER_UNITS[match[2]])
      return nil unless unit

      bytes = Integer(match[1], 10) * unit
      return 0 if bytes.zero?

      bytes >= MIN_SOCKET_BUFFER ? bytes : nil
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

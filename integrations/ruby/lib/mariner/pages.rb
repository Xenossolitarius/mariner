# frozen_string_literal: true

require "json"
require "logger"

module Mariner
  # The page endpoint's side in the backend: `pipe` takes a page's bytes and its response headers and gives the page as
  # it goes to the visitor (a `PipedPage`, a Rack body), its `ssr` islands rendered (streamed as the answer arrives when
  # `stream` says so), or as it was with those islands left to the browser; `render` the same read whole. Neither
  # raises. The config's `form` picks the call: the pipe, or the JSON form (buffered only: the page one part). With its
  # `island_redirects`, a page whose island redirected while it rendered comes back from `pipe` as a `302` to where it
  # went (`PipedPage#status`; buffered answers only); `render` has no status to give, so it gives the page.
  class Pages
    # The response header telling Mariner in front the page base
    BASE_HEADER = "mariner-base"
    # The response header telling Mariner in front to answer an island's redirect as the page's
    REDIRECTS_HEADER = "mariner-island-redirects"
    # The page headers the answer depends on
    PAGE_HEADERS = %w[cache-control content-security-policy vary].freeze
    # The page's headers a redirect in its place does not carry: they say what the body is
    BODY_HEADERS = %w[
      content-disposition content-encoding content-language content-length content-type etag last-modified
    ].freeze
    ISLAND = /<mariner-island/i
    # The island helper's exact form, which the failure path turns into a client-only island
    SSR_FORM = "<mariner-island ssr ".b.freeze
    CLIENT_FORM = "<mariner-island ".b.freeze
    CHARSET = /charset\s*=\s*"?([^\s;"]+)/i

    attr_reader :config

    def initialize(config = nil, client: nil, logger: nil)
      @config = config || Config.from_env
      @logger = logger || Logger.new($stderr)
      @client = client || PageClient.new(@config, logger: @logger)
      noted_form
      noted_socket_buffer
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
      remove(headers, name)
      headers[name] = value
      headers
    end

    # The headers without `name` (in any case)
    def self.remove(headers, name)
      headers.each_key.select { |key| key.to_s.casecmp?(name) }.each { |key| headers.delete(key) }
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

    # Proxy mode: `Mariner-Base` on an HTML response, when configured, and `Mariner-Island-Redirects` with
    # `island_redirects`, unless it has them
    def for_proxy(headers)
      return headers unless self.class.html?(headers)

      headers[BASE_HEADER] = config.base unless config.base.empty? || self.class.header(headers, BASE_HEADER)
      headers[REDIRECTS_HEADER] = "1" if config.island_redirects && !self.class.header(headers, REDIRECTS_HEADER)
      headers
    end

    # The page through the page endpoint's pipe, the answer's first part read (the timeout runs until its headers):
    # `headers` (changed in place) get the answer's `cache-control`, its `vary` names, its cookies,
    # `x-accel-buffering`, and its `content-length` when it has one (a buffered answer) and the page is UTF-8. On any
    # failure before that part the page as it was with every `<mariner-island ssr ` a client-only island, and one
    # warning. `request_headers` maps lower-case names to values; `nonce` is the page's CSP nonce when its response
    # does not say it (Rails sets the header later). In the JSON form (`form` json) the page is posted and its answer
    # applied whole (`posted`): one part. With `island_redirects` an island's redirect is the page's (`redirected`).
    def pipe(body, headers, url:, request_headers:, nonce: nil)
      piped(body, headers, url, request_headers, nonce, config.island_redirects)
    end

    # `pipe` read whole: the page's bytes (an answer that broke off: as far as it came), `headers` with their
    # `content-length`; never raises. In the JSON form the page with the answer applied, as the gem did before the pipe.
    # `island_redirects` does not apply: it gives the page.
    def render(body, headers, url:, request_headers:, nonce: nil)
      piped(body, headers, url, request_headers, nonce, false).read_all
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

    # The islands of `Mariner-Island-Errors`, `app (id): error; …` (the header as it came when it is not that JSON)
    def self.island_errors(report)
      islands = JSON.parse(report)
      return report unless islands.is_a?(Array)

      islands.select { |island| island.is_a?(Hash) }.map { |island| described(island) }.join("; ")
    rescue JSON::ParserError
      report
    end

    # An island left to the browser in the warning's words: `app (id): error`
    def self.described(island)
      name = island["app"].to_s
      name += " (#{island["id"]})" if island["id"].is_a?(String) && !island["id"].empty?
      "#{name}: #{island["error"]}"
    end

    # The answer's UTF-8 back in the page's charset, part by part: a character split between two parts kept for the
    # next, characters the charset lacks as references (`&#N;`), one left unfinished at the end U+FFFD's
    class Recoder
      REFERENCE = ->(character) { "&##{character.ord};" }

      def initialize(encoding)
        @encoding = encoding
        @pending = "".b
      end

      # A part of the answer in the page's charset (empty while it holds only a split character)
      def recode(part)
        data = @pending.empty? ? part.b : @pending + part.b
        size = complete(data)
        @pending = data.byteslice(size, data.bytesize - size)
        written(data.byteslice(0, size))
      end

      # What is left at the answer's end
      def finish
        rest = @pending
        @pending = "".b
        written(rest)
      end

      private

      # The bytes up to the last whole character: a character the data ends inside waits for the next part
      def complete(data)
        size = data.bytesize
        back = 1
        while back <= 3 && back <= size
          byte = data.getbyte(size - back)
          if byte & 0xC0 == 0x80
            back += 1
            next
          end
          length = case byte
                   when 0xC0..0xDF then 2
                   when 0xE0..0xEF then 3
                   when 0xF0..0xF7 then 4
                   else 1
                   end
          return length > back ? size - back : size
        end
        size
      end

      def written(utf8)
        return "".b if utf8.empty?

        utf8.force_encoding(Encoding::UTF_8).scrub.encode(@encoding, fallback: REFERENCE).b
      end
    end

    private

    def json?
      config.form == Config::FORM_JSON
    end

    # The form's warnings, once, as the middleware is built: a `form` that is none (the pipe taken), the JSON form with a
    # streamed mode (buffered)
    def noted_form
      if config.unknown_form
        @logger.warn("Mariner: MARINER_PAGE_FORM=#{config.unknown_form} is not a form of the page endpoint (pipe, json); the pipe is used")
      end
      return unless json? && config.stream != Config::STREAM_BUFFERED

      @logger.warn("Mariner: the page endpoint's JSON form is buffered only; MARINER_STREAM=#{config.stream} is ignored")
    end

    # A `socket_buffer` that is neither a size nor off: warned once, as the middleware is built (the default is used)
    def noted_socket_buffer
      return unless config.invalid_socket_buffer

      @logger.warn("Mariner: MARINER_RENDER_SOCKET_BUFFER=#{config.invalid_socket_buffer} is not a size (bytes, or a " \
                   "number with k or m, at least 1024) or off; #{Config::DEFAULT_SOCKET_BUFFER} bytes are used")
    end

    # `pipe`; with `redirects`, an island's redirect in place of the page
    def piped(body, headers, url, request_headers, nonce, redirects)
      body = body.b
      return PipedPage.new(headers, body) unless ISLAND.match?(body)
      return posted(body, headers, url, request_headers, nonce, redirects) if json?

      call, encoding = prepared(body, headers, url, request_headers, nonce)
      opened(call, encoding, headers, redirects)
    rescue StandardError => e # never take the page down
      @logger.warn("Mariner: the page endpoint failed, the page's islands render in the browser: #{e.message}")
      PipedPage.new(headers, self.class.without_ssr(body, headers))
    end

    # The JSON form: the page posted, its answer applied (`headers` changed in place), one part; a failure raises
    def posted(body, headers, url, request_headers, nonce, redirects)
      charset = self.class.header(headers, "content-type").to_s[CHARSET, 1] || "utf-8"
      html = decoded(body, charset)
      answer = @client.post(payload(html, headers, url, request_headers, nonce))
      return redirected(headers, answer.redirect, answer.cookies) if redirects && answer.redirect

      PipedPage.new(headers, answered(answer, charset, headers))
    end

    # The JSON form's page: its text in UTF-8, read by its charset
    def decoded(body, charset)
      encoding = Encoding.find(charset)
      html = body.dup.force_encoding(encoding)
      raise PageEndpointError, "the page is not #{charset} text" unless html.valid_encoding?

      html.encode(Encoding::UTF_8)
    rescue ArgumentError, EncodingError
      raise PageEndpointError, "the page is not #{charset} text"
    end

    # The JSON form's call: the page, the request, the page's headers the answer depends on, the base (checked)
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

    # The JSON answer on the page: its html in the page's charset, `cache-control`, `vary` merged, the cookies added,
    # the new `content-length`; its islands with an `error` one warning
    def answered(answer, charset, headers)
      body = answer.html.encode(charset, fallback: ->(character) { "&##{character.ord};" }).b
      self.class.set(headers, "cache-control", answer.cache_control) if answer.cache_control
      if answer.vary && !answer.vary.empty?
        vary = self.class.merged_vary(self.class.header(headers, "vary"), answer.vary)
        self.class.set(headers, "vary", vary) if vary
      end
      append_cookies(headers, answer.cookies) unless answer.cookies.empty?
      self.class.set(headers, "content-length", body.bytesize.to_s)
      left = answer.islands.select { |island| island["error"].is_a?(String) && !island["error"].empty? }
      @logger.warn("Mariner: islands left to the browser: #{left.map { |island| self.class.described(island) }.join("; ")}") unless left.empty?
      body
    end

    # The call ready to go, with the page's encoding when it is not UTF-8 (the answer is written back in it)
    def prepared(body, headers, url, request_headers, nonce)
      charset = self.class.header(headers, "content-type").to_s[CHARSET, 1] || "utf-8"
      page, encoding = utf8_page(body, charset)
      base = config.base
      if !base.empty? && (!base.start_with?("/") || base.start_with?("//"))
        raise PageEndpointError, "MARINER_BASE is not a path starting with /: #{base}"
      end

      page_headers = PAGE_HEADERS.to_h { |name| [name, self.class.header(headers, name)] }.compact
      page_headers["content-security-policy"] ||= "script-src 'nonce-#{nonce}'; style-src 'nonce-#{nonce}'" if nonce
      call = PageCall.new(page: page, url: url, headers: config.forwarded(request_headers), page_headers: page_headers,
                          base: base, stream: config.stream)
      [call, encoding]
    end

    # The page's bytes in UTF-8, and its encoding when it is another
    def utf8_page(body, charset)
      encoding = Encoding.find(charset)
      page = body.dup.force_encoding(encoding)
      raise PageEndpointError, "the page is not #{charset} text" unless page.valid_encoding?
      return [body, nil] if encoding == Encoding::UTF_8

      [page.encode(Encoding::UTF_8).b, encoding]
    rescue ArgumentError, EncodingError
      raise PageEndpointError, "the page is not #{charset} text"
    end

    # The call, its answer's first part read (an answer that ends before it is a failure) and its headers applied; with
    # `redirects`, an island's redirect in place of the page
    def opened(call, encoding, headers, redirects)
      answer = @client.pipe(call)
      begin
        first = first_part(answer)
        location = redirects ? answer[PageClient::ISLAND_REDIRECT_HEADER].to_s : ""
        unless location.empty?
          # The page read to its end and left: the connection is kept for the next call
          PipedPage.new({}, first, answer).read_all
          return redirected(headers, location, answer.fields("set-cookie"))
        end
        recoder = encoding && Recoder.new(encoding)
        first = recoder.recode(first) if recoder
        applied(answer, headers, recoder.nil?)
      rescue StandardError
        answer.close
        raise
      end
      PipedPage.new(headers, first, answer, recoder: recoder, logger: @logger)
    end

    def first_part(answer)
      first = begin
        answer.read
      rescue PageEndpointError => e
        raise PageEndpointError, "the answer broke off before its first byte (#{(e.cause || e).message})"
      end
      raise PageEndpointError, "the answer is empty" if first.nil?

      first
    end

    # The answer's headers on the page's: `cache-control` replaced, `vary` merged, `set-cookie` added,
    # `x-accel-buffering`, `content-length` the answer's (none when it streams or the page is written in another
    # charset); its islands left to the browser one warning
    def applied(answer, headers, utf8)
      cache_control = answer["cache-control"]
      vary = answer["vary"]
      cookies = answer.fields("set-cookie")
      buffering = answer["x-accel-buffering"]
      report = answer[PageClient::ISLAND_ERRORS_HEADER]
      self.class.remove(headers, "content-length")
      self.class.set(headers, "cache-control", cache_control) if cache_control && !cache_control.empty?
      if vary && !vary.empty?
        merged = self.class.merged_vary(self.class.header(headers, "vary"), vary)
        self.class.set(headers, "vary", merged) if merged
      end
      append_cookies(headers, cookies) unless cookies.empty?
      self.class.set(headers, "x-accel-buffering", buffering) if buffering && !buffering.empty?
      self.class.set(headers, "content-length", answer.length.to_s) if utf8 && answer.length
      @logger.warn("Mariner: islands left to the browser: #{self.class.island_errors(report)}") if report && !report.empty?
    end

    # An island's redirect in place of the page: a `302` to `location`, never stored, its body empty; `headers` (changed
    # in place) without those that say what the page's body is, the answer's cookies after the page's own
    def redirected(headers, location, cookies)
      BODY_HEADERS.each { |name| self.class.remove(headers, name) }
      self.class.set(headers, "location", location)
      self.class.set(headers, "cache-control", "no-store")
      append_cookies(headers, cookies) unless cookies.empty?
      PipedPage.new(headers, "".b, status: 302)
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
  end

  # A page as it goes to the visitor, and a Rack body: its `status` (200; 302: an island's redirect in place of the
  # page, its body empty), its `headers` (the page's, the answer's applied), then its parts as the page endpoint's answer
  # arrives (`each`, each part written by the server as it comes); `close` ends the call. A page that went to no call (no
  # island, a failure) is one part. An answer that breaks off after its first part: one warning, then a
  # `PageEndpointError` raised from `each` (the server drops the connection: the visitor's client sees an error, not a
  # whole page).
  class PipedPage
    attr_reader :status, :headers

    def initialize(headers, first, answer = nil, recoder: nil, logger: nil, status: 200)
      @status = status
      @headers = headers
      @held = first
      @answer = answer
      @recoder = recoder
      @logger = logger
      @ended = answer.nil?
      @broken = nil
    end

    # The answer comes without a length (a streamed page): its parts go out as they arrive
    def streamed?
      !@answer.nil? && @answer.length.nil?
    end

    def each
      while (part = next_part)
        yield part unless part.empty?
      end
    end

    def close
      @answer&.close
    end

    # Every part joined, `content-length` set when there was an answer; an answer that broke off: the page as far as it
    # came. Never raises.
    def read_all
      page = "".b
      begin
        while (part = next_part)
          page << part
        end
      rescue PageEndpointError
        nil
      ensure
        close
      end
      Pages.set(@headers, "content-length", page.bytesize.to_s) unless @answer.nil?
      page
    end

    # The body for a page that is not streamed, read whole: an Array (what `Rack::ETag` and `Rack::ConditionalGet`
    # read), `content-length` set when there was an answer; an answer that broke off is this page again, what came
    # then the error (its `content-length` the answer's: the visitor's client sees it short)
    def buffered
      page = "".b
      begin
        while (part = next_part)
          page << part
        end
      rescue PageEndpointError
        @held = page
        return self
      end
      close
      Pages.set(@headers, "content-length", page.bytesize.to_s) unless @answer.nil?
      [page]
    end

    private

    # The next part (maybe empty), nil at the end
    def next_part
      unless @held.nil?
        part = @held
        @held = nil
        return part
      end
      raise @broken if @broken
      return nil if @ended

      pulled
    end

    # The answer's next part in the page's charset; a break-off one warning, then the `PageEndpointError`
    def pulled
      part = @answer.read
      if part.nil?
        @ended = true
        return @recoder&.finish
      end
      @recoder ? @recoder.recode(part) : part
    rescue PageEndpointError => e
      @broken = e
      @logger&.warn("Mariner: the page endpoint's answer broke off, the page is cut short: #{e.message}")
      raise
    end
  end
end

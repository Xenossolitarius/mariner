# frozen_string_literal: true

require "json"
require "net/http"
require "openssl"
require "socket"
require "timeout"
require "uri"

module Mariner
  # The call failed: no URL, the network, the timeout, a status other than 200, an answer that is not a page (the JSON
  # form: not one of its answers), or an answer that broke off
  class PageEndpointError < StandardError; end

  # One page through the page endpoint: the page in UTF-8, the visitor's URL and forwarded headers (names lower case),
  # the page's headers the answer depends on (`cache-control`, `content-security-policy`, `vary`), the page base, the
  # stream mode
  PageCall = Data.define(:page, :url, :headers, :page_headers, :base, :stream) do
    def initialize(page:, url:, headers: {}, page_headers: {}, base: "", stream: Config::STREAM_BUFFERED)
      super(page: page.to_s.b, url: url.to_s, headers: headers, page_headers: page_headers, base: base.to_s, stream: stream)
    end
  end

  # What the page endpoint answered in the JSON form. `redirect`: where an island redirected while it rendered, a path
  # on the page's own origin or a URL (nil: none did); `html` is the page all the same, that island left to the browser
  PageAnswer = Data.define(:html, :cache_control, :vary, :cookies, :islands, :rendered, :redirect) do
    # The answer's JSON, checked: `html` a string, `headers` an object of strings, `cookies` a list of strings,
    # `islands` a list of objects
    def self.parse(body)
      begin
        data = JSON.parse(body.to_s.dup.force_encoding(Encoding::UTF_8))
      rescue JSON::ParserError => e
        raise PageEndpointError, "the answer is not JSON (#{e.message.lines.first&.strip})"
      end
      raise PageEndpointError, "the answer has no html" unless data.is_a?(Hash) && data["html"].is_a?(String)

      headers = data["headers"] || {}
      cookies = data["cookies"] || []
      islands = data["islands"] || []
      unless headers.is_a?(Hash) && headers.values.all?(String)
        raise PageEndpointError, "the answer's headers are not an object of strings"
      end
      unless cookies.is_a?(Array) && cookies.all?(String)
        raise PageEndpointError, "the answer's cookies are not a list of strings"
      end
      raise PageEndpointError, "the answer's islands are not a list of objects" unless islands.is_a?(Array) && islands.all?(Hash)

      new(
        html: data["html"],
        cache_control: headers["cache-control"],
        vary: headers["vary"],
        cookies: cookies,
        islands: islands,
        rendered: data["rendered"] != false,
        redirect: data["redirect"].is_a?(String) && !data["redirect"].empty? ? data["redirect"] : nil
      )
    end
  end

  # `Net::HTTP` on a Unix domain socket (`MARINER_RENDER_SOCKET`): the same calls, the connection opened on the socket
  # file instead of the URL's host and port (`Net::HTTP`'s own `connect` for plain HTTP, the socket in its place, the
  # open timeout as `Timeout` gives it); the `Host` header stays the request's, the URL's. Made with no proxy, so the
  # environment's never applies. Each new connection's receive and send buffers are raised to `socket_buffer` bytes
  # (`MARINER_RENDER_SOCKET_BUFFER`; 0: the system's) before it connects; a kept one keeps them.
  class SocketHTTP < Net::HTTP
    @buffer_lock = Mutex.new
    @buffers_warned = false

    class << self
      # A failure to size a socket's buffers was warned about: once per process (the tests set it back)
      attr_accessor :buffers_warned

      # A Unix stream socket, not connected yet, its buffers raised to `size` bytes (`grow_buffers`); 0: the system's
      def unix_socket(size, logger = nil)
        socket = Socket.new(:UNIX, :STREAM)
        grow_buffers(socket, size, logger) if size.positive?
        socket
      end

      # `SO_RCVBUF` and `SO_SNDBUF` each set to `size` where it is smaller (macOS gives a Unix socket 8 KiB; a larger
      # one, Linux's ~208 KiB, is left alone). One that cannot be read or set stays as it is: the connection goes on,
      # and the first failure in the process is one warning.
      def grow_buffers(socket, size, logger = nil)
        %i[RCVBUF SNDBUF].each do |option|
          socket.setsockopt(:SOCKET, option, size) if socket.getsockopt(:SOCKET, option).int < size
        rescue StandardError => e
          buffer_failed(option, size, e, logger)
        end
        socket
      end

      private

      def buffer_failed(option, size, error, logger)
        return unless @buffer_lock.synchronize { !@buffers_warned && (@buffers_warned = true) }

        message = "Mariner: a Unix socket's SO_#{option} could not be raised to #{size} bytes, the connection goes " \
                  "on with the system's (#{error.class}: #{error.message})"
        logger ? logger.warn(message) : Kernel.warn(message)
      end
    end

    attr_accessor :socket_path, :socket_logger
    attr_writer :socket_buffer

    # The buffers' size for a new connection: 128 KiB unless set (0: the system's)
    def socket_buffer
      @socket_buffer || Config::DEFAULT_SOCKET_BUFFER
    end

    private

    def connect
      debug "opening connection to #{socket_path}..."
      begin
        # Sized before it connects: the request's first byte already goes through the raised buffers
        s = SocketHTTP.unix_socket(socket_buffer, socket_logger)
        Timeout.timeout(@open_timeout, Net::OpenTimeout) { s.connect(Socket.sockaddr_un(socket_path)) }
      rescue StandardError => e
        raise e, "Failed to open a connection to the socket #{socket_path} (#{e.message})"
      end
      debug "opened"
      @socket = Net::BufferedIO.new(s, read_timeout: @read_timeout, write_timeout: @write_timeout,
                                       continue_timeout: @continue_timeout, debug_output: @debug_output)
      @last_communicated = nil
      on_connect
    rescue StandardError => e
      if s
        debug "Conn close because of connect error #{e}"
        s.close
      end
      raise
    end
  end

  # Kept connections per origin (a socket's path and buffer size for a socket's), shared by every client in the process
  # (Puma's threads, Falcon's fibers): a page view reuses a started `Net::HTTP` instead of connecting again
  module Connections
    # A connection idle this long is not used again: Node (`sail serve`, `sail dev`) closes one after 5 s
    IDLE_SECONDS = 4
    # Idle connections kept per origin
    KEPT_PER_ORIGIN = 16
    # What a kept connection the server closed while it idled raises when it is used again
    CLOSED = [EOFError, Errno::ECONNRESET, Errno::EPIPE, Errno::ECONNABORTED].freeze

    @lock = Mutex.new
    @idle = Hash.new { |hash, origin| hash[origin] = [] }

    class << self
      attr_writer :idle_seconds

      def idle_seconds
        @idle_seconds || IDLE_SECONDS
      end

      # `request` at `uri`, on a kept connection when there is one: the block gets the connection and the answer, its
      # body unread (`Net::HTTP` reads a body inside the request's block). The connection is kept again only once the
      # block read the answer to its end; when it raises, the connection is closed. A kept one the server closed before
      # answering is tried again once on a new connection. With a `socket` path the connection is to that Unix domain
      # socket (plain HTTP, no proxy), kept apart from every TCP origin's, its buffers raised to `socket_buffer` bytes
      # as it connects (0: the system's; `logger` warns when they cannot be); a TCP connection's are never touched.
      def request(uri, request, timeout, socket: nil, socket_buffer: Config::DEFAULT_SOCKET_BUFFER, logger: nil)
        socket = nil if socket.to_s.empty?
        origin = socket ? ["unix", socket, socket_buffer] : [uri.scheme, uri.host, uri.port]
        http = take(origin)
        answered = false
        begin
          reused = !http.nil?
          http ||= socket ? socket_connection(uri, socket, socket_buffer, logger) : connection(uri)
          http.open_timeout = timeout
          http.read_timeout = timeout
          http.write_timeout = timeout
          http.start unless http.started?
          http.request(request) do |response|
            answered = true
            yield http, response
          end
        rescue *CLOSED
          close(http)
          raise if answered || !reused

          http = nil
          retry
        rescue StandardError
          close(http)
          raise
        end
        give(origin, http)
      end

      def clear
        @lock.synchronize { @idle.clear }
      end

      def close(http)
        http&.finish if http&.started?
      rescue IOError, SystemCallError
        nil
      end

      private

      def connection(uri)
        http = Net::HTTP.new(uri.host, uri.port)
        http.use_ssl = uri.scheme == "https"
        http.keep_alive_timeout = idle_seconds
        # An answer shorter than its Content-Length broke off: an error, not the end
        http.ignore_eof = false
        http
      end

      # A connection to the socket at `path`: no proxy (`nil`, not the environment's), plain HTTP, its buffers raised to
      # `buffer` bytes as it connects
      def socket_connection(uri, path, buffer, logger)
        http = SocketHTTP.new(uri.host, uri.port, nil)
        http.socket_path = path
        http.socket_buffer = buffer
        http.socket_logger = logger
        http.keep_alive_timeout = idle_seconds
        http.ignore_eof = false
        http
      end

      def take(origin)
        now = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        stale = []
        found = @lock.synchronize do
          idle = @idle[origin]
          kept = nil
          while (entry = idle.pop)
            http, since = entry
            if now - since < idle_seconds
              kept = http
              break
            end
            stale << http
          end
          kept
        end
        stale.each { |http| close(http) }
        found
      end

      def give(origin, http)
        return close(http) unless http.started?

        kept = @lock.synchronize do
          idle = @idle[origin]
          next false if idle.size >= KEPT_PER_ORIGIN

          idle << [http, Process.clock_gettime(Process::CLOCK_MONOTONIC)]
          true
        end
        close(http) unless kept
        nil
      end
    end
  end

  # The page endpoint's answer to a pipe once its headers came: `code`, the headers (`[]`, every value of one with
  # `fields`), `length` (`Content-Length`; nil when streamed) and the body part by part as it arrives (`read`).
  #
  # `Net::HTTP` reads a body inside the request's block, so the call runs in a `Fiber` that stops there after the
  # headers and after each part: the middleware returns with the headers and the first part, and the Rack server reads
  # the rest later. The fiber is resumed on the thread that started it (as Rack servers call a body: Puma, Falcon,
  # Unicorn). `close` ends the call: the connection is kept for the next page view only when the answer was read to
  # its end, else closed.
  class PipedAnswer
    # The answer was left before its end: raised inside the call, where `Net::HTTP` closes the connection
    class Left < StandardError; end
    private_constant :Left

    # The call made, up to the answer's headers (the connection's timeouts until then, none after them); over the Unix
    # domain socket at `socket` when one is given (its buffers `socket_buffer` bytes, `Connections.request`)
    def initialize(uri, request, timeout, socket: nil, socket_buffer: Config::DEFAULT_SOCKET_BUFFER, logger: nil)
      @done = false
      @http = nil
      @fiber = Fiber.new do
        Connections.request(uri, request, timeout, socket: socket, socket_buffer: socket_buffer,
                            logger: logger) do |http, response|
          @http = http
          # The first byte came: the rest as long as it takes (Mariner bounds its renders)
          http.read_timeout = nil
          raise Left unless Fiber.yield(response) == :read

          response.read_body { |part| raise Left unless Fiber.yield(part) == :read }
        end
        nil
      rescue Left
        nil
      end
      @response = @fiber.resume
      raise PageEndpointError, "the page endpoint did not answer" unless @response.is_a?(Net::HTTPResponse)
    end

    def code
      @response.code
    end

    # A header's values joined with `, ` (nil when there is none)
    def [](name)
      @response[name]
    end

    # Every value of a header (`set-cookie` once per cookie)
    def fields(name)
      @response.get_fields(name) || []
    end

    # The answer's `Content-Length`; nil when it is streamed (chunked)
    def length
      @response.chunked? ? nil : @response.content_length
    rescue Net::HTTPHeaderSyntaxError
      nil
    end

    # The answer's next part as it arrives (binary), nil at its end; a `PageEndpointError` when it broke off
    def read
      until @done
        part = @fiber.resume(:read)
        if part.nil?
          @done = true
        elsif !part.empty?
          return part.b
        end
      end
      nil
    rescue StandardError => e
      @done = true
      Connections.close(@http)
      raise PageEndpointError, "the answer broke off (#{e.message})"
    end

    def close
      return if @done

      @done = true
      @fiber.resume(:close)
    rescue StandardError
      Connections.close(@http)
    end
  end

  # Pipes a page through Mariner's page endpoint (`POST /{rootBase}/_mariner/page`, `Content-Type: text/html`) with
  # Ruby's `Net::HTTP`, on a connection kept for the next page view: the page as the body, its metadata as headers, the
  # answer the page itself (`pipe`); or posts it in the endpoint's JSON form, the answer read whole (`post`)
  class PageClient
    # The visitor's URL, absolute
    URL_HEADER = "Mariner-Url"
    # The stream mode (`in-order`, `any-order`; none: buffered)
    STREAM_HEADER = "Mariner-Stream"
    # The page base of the apps' routes
    BASE_HEADER = "Mariner-Base"
    # Before the page's own headers the answer depends on: `Mariner-Page-Cache-Control`, `-Content-Security-Policy`,
    # `-Vary`
    PAGE_HEADER_PREFIX = "Mariner-Page-"
    # The answer's islands that could not render here and were left to the browser (JSON, `[{ app, id?, error }]`)
    ISLAND_ERRORS_HEADER = "Mariner-Island-Errors"
    # Where an island redirected while it rendered (a buffered answer's): the config's `island_redirects`
    ISLAND_REDIRECT_HEADER = "Mariner-Island-Redirect"
    # The call's own headers, never the visitor's (Mariner leaves them out of what it forwards; so does every
    # `mariner-*` header but `mariner-release`)
    CALL_HEADERS = %w[
      accept accept-encoding authorization connection content-length content-type expect host keep-alive
      proxy-authorization proxy-connection te trailer transfer-encoding upgrade
    ].freeze
    # The most of an error answer read for its `error`
    ERROR_SIZE = 64 * 1024

    # A name the call sets itself: a visitor's header of that name is not sent
    def self.call_header?(name)
      name = name.to_s.downcase
      CALL_HEADERS.include?(name) || (name.start_with?("mariner-") && name != "mariner-release")
    end

    # `logger`: where a socket connection's buffers that cannot be raised are warned about (once per process; none:
    # `warn`)
    def initialize(config, logger: nil)
      @config = config
      @logger = logger
    end

    # The call, with the configured timeout until the answer's headers (connecting, writing and each wait for bytes,
    # as `Net::HTTP` counts it), none after them; the answer to read (and close)
    def pipe(call)
      url = @config.page_url
      unless url
        raise PageEndpointError, @config.url.empty? ? "MARINER_RENDER_URL is not set" : "MARINER_RENDER_URL does not end with /render"
      end

      uri = URI(url)
      headers = headers(call)
      request = Net::HTTP::Post.new(uri, headers)
      # None forwarded: Net::HTTP's own would be taken for the visitor's
      request.delete("user-agent") unless headers.key?("user-agent")
      request.body = call.page
      timeout = @config.timeout
      begin
        answer = PipedAnswer.new(uri, request, timeout, socket: @config.socket, socket_buffer: @config.socket_buffer,
                                 logger: @logger)
      rescue Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout
        raise PageEndpointError, "the page endpoint did not answer within #{format("%g", timeout)} s"
      rescue SystemCallError, IOError, SocketError, OpenSSL::SSL::SSLError => e
        raise PageEndpointError, "the page endpoint did not answer (#{e.message})"
      end
      raise PageEndpointError, "the page endpoint answered #{answer.code}#{error_of(bounded(answer))}" unless answer.code == "200"

      type = answer["content-type"].to_s.strip
      unless type.downcase.start_with?("text/html")
        answer.close
        raise PageEndpointError, "the answer is not a page (Content-Type: #{type.empty? ? "none" : type})"
      end
      answer
    end

    # The JSON form: one call with the configured timeout (connecting, writing and each wait for bytes, as `Net::HTTP`
    # counts it, the answer's body included), the answer read whole
    def post(payload)
      url = @config.page_url
      unless url
        raise PageEndpointError, @config.url.empty? ? "MARINER_RENDER_URL is not set" : "MARINER_RENDER_URL does not end with /render"
      end

      uri = URI(url)
      request = Net::HTTP::Post.new(uri)
      request["Content-Type"] = "application/json"
      request["Accept"] = "application/json"
      request["Authorization"] = "Bearer #{@config.secret}" unless @config.secret.empty?
      request.body = JSON.generate(payload)
      timeout = @config.timeout
      response = nil
      begin
        # Read to its end inside the request's block: the connection is kept for the next page view
        Connections.request(uri, request, timeout, socket: @config.socket, socket_buffer: @config.socket_buffer,
                            logger: @logger) { |_http, answer| (response = answer).body }
      rescue Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout
        raise PageEndpointError, "the page endpoint did not answer within #{format("%g", timeout)} s"
      rescue SystemCallError, IOError, SocketError, OpenSSL::SSL::SSLError => e
        raise PageEndpointError, "the page endpoint did not answer (#{e.message})"
      end
      raise PageEndpointError, "the page endpoint answered #{response.code}#{error_of(response.body)}" unless response.code == "200"

      PageAnswer.parse(response.body)
    end

    private

    def headers(call)
      headers = {}
      call.headers.each do |name, value|
        name = name.to_s.downcase
        headers[name] = value.to_s unless value.to_s.empty? || self.class.call_header?(name)
      end
      call.page_headers.each do |name, value|
        headers["#{PAGE_HEADER_PREFIX}#{name}"] = value.to_s unless value.to_s.empty?
      end
      headers["Content-Type"] = "text/html; charset=utf-8"
      headers["Accept"] = "text/html"
      # The answer's bytes go to the visitor as they come, with its Content-Length
      headers["Accept-Encoding"] = "identity"
      headers[URL_HEADER] = call.url
      headers[BASE_HEADER] = call.base unless call.base.empty?
      stream = Config.stream_mode(call.stream)
      headers[STREAM_HEADER] = stream unless stream == Config::STREAM_BUFFERED
      headers["Authorization"] = "Bearer #{@config.secret}" unless @config.secret.empty?
      headers
    end

    # An error answer's first `ERROR_SIZE` bytes, the answer closed
    def bounded(answer)
      body = "".b
      while body.bytesize < ERROR_SIZE && (part = answer.read)
        body << part
      end
      body
    rescue PageEndpointError
      body
    ensure
      answer.close
    end

    # The `error` of an error answer, `": …"`, or nothing
    def error_of(body)
      error = JSON.parse(body.to_s)["error"]
      error.is_a?(String) && !error.empty? ? ": #{error}" : ""
    rescue JSON::ParserError, NoMethodError, TypeError
      ""
    end
  end
end

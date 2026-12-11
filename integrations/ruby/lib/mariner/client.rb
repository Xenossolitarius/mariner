# frozen_string_literal: true

require "json"
require "net/http"
require "openssl"
require "uri"

module Mariner
  # The call failed: no URL, the network, the timeout, a status other than 200, an answer that is not one
  class PageEndpointError < StandardError; end

  # What the page endpoint answered
  PageAnswer = Data.define(:html, :cache_control, :vary, :cookies, :islands, :rendered) do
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
        rendered: data["rendered"] != false
      )
    end
  end

  # Kept connections per origin, shared by every client in the process (Puma's threads, Falcon's fibers): a page view
  # reuses a started `Net::HTTP` instead of connecting again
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

      # The answer to `request` at `uri`, on a kept connection when there is one; a kept one the server closed is tried
      # again once on a new connection
      def request(uri, request, timeout)
        origin = [uri.scheme, uri.host, uri.port]
        http = take(origin)
        begin
          reused = !http.nil?
          http ||= connection(uri)
          http.open_timeout = timeout
          http.read_timeout = timeout
          http.write_timeout = timeout
          http.start unless http.started?
          response = http.request(request)
        rescue *CLOSED
          close(http)
          raise unless reused

          http = nil
          retry
        rescue StandardError
          close(http)
          raise
        end
        give(origin, http)
        response
      end

      def clear
        @lock.synchronize { @idle.clear }
      end

      private

      def connection(uri)
        http = Net::HTTP.new(uri.host, uri.port)
        http.use_ssl = uri.scheme == "https"
        http.keep_alive_timeout = idle_seconds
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
      end

      def close(http)
        http&.finish if http&.started?
      rescue IOError, SystemCallError
        nil
      end
    end
  end

  # Posts a page to Mariner's page endpoint (`POST /{rootBase}/_mariner/page`) with Ruby's `Net::HTTP`, on a connection
  # kept for the next page view
  class PageClient
    def initialize(config)
      @config = config
    end

    # One call with the configured timeout (connecting, writing and each wait for bytes, as `Net::HTTP` counts it)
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
      begin
        response = Connections.request(uri, request, timeout)
      rescue Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout
        raise PageEndpointError, "the page endpoint did not answer within #{format("%g", timeout)} s"
      rescue SystemCallError, IOError, SocketError, OpenSSL::SSL::SSLError => e
        raise PageEndpointError, "the page endpoint did not answer (#{e.message})"
      end
      raise PageEndpointError, "the page endpoint answered #{response.code}#{error_of(response.body)}" unless response.code == "200"

      PageAnswer.parse(response.body)
    end

    private

    # The `error` of an error answer, `": …"`, or nothing
    def error_of(body)
      error = JSON.parse(body.to_s)["error"]
      error.is_a?(String) && !error.empty? ? ": #{error}" : ""
    rescue JSON::ParserError, NoMethodError, TypeError
      ""
    end
  end
end

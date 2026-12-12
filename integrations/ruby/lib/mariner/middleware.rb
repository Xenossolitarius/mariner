# frozen_string_literal: true

module Mariner
  # The Rack middleware: renders a page's `ssr` islands through Mariner's page endpoint's pipe (or its JSON form, with
  # `MARINER_PAGE_FORM=json`).
  #
  # A `200` HTML page whose body is complete (it responds to `to_ary`, as Rails' and most Rack apps' do) is piped
  # through the endpoint and the answer goes to the browser: a buffered answer (it has a `Content-Length`) read whole,
  # an Array body (so `Rack::ETag`, `Rack::ConditionalGet` and `Content-Length` see the rendered page); a streamed one
  # (`MARINER_STREAM`) a body whose `each` yields each part as it arrives (`PipedPage`; its `close` ends the call). In
  # the JSON form the page is posted and the answer applied whole: an Array body, as a buffered answer. A streamed
  # body (`ActionController::Live`, a body that only responds to `each` or `call`) or a file (`to_path`,
  # `Accept-Ranges`) passes as it is. With `island_redirects` an island's redirect is the response, a `302` with an
  # empty body (buffered answers only). In proxy mode it only adds `Mariner-Base` and `Mariner-Island-Redirects`.
  # `use Mariner::Middleware` (Rails: the Railtie adds it). `nonce`: a callable giving the page's CSP nonce from the
  # Rack env, for a framework that sets the `Content-Security-Policy` header after this middleware.
  class Middleware
    def initialize(app, config = nil, pages: nil, logger: nil, nonce: nil)
      @app = app
      @pages = pages || Pages.new(config, logger: logger)
      @nonce = nonce
    end

    def call(env)
      request_headers = self.class.request_headers(env)
      status, headers, body = @app.call(env)
      if @pages.proxied?(request_headers)
        @pages.for_proxy(headers)
        return [status, headers, body]
      end
      unless Pages.page?(env["REQUEST_METHOD"], status, headers) && body.respond_to?(:to_ary) && !body.respond_to?(:to_path)
        return [status, headers, body]
      end

      page = @pages.pipe(read(body), headers, url: url(env), request_headers: request_headers, nonce: nonce(env))
      # Streamed: each part goes out as it arrives (an answer that breaks off raises from `each`, the server drops the
      # connection); else the page read whole
      [page.status, headers, page.streamed? ? page : page.buffered]
    end

    # The request's headers by lower-case name, from the Rack env's `HTTP_*` keys
    def self.request_headers(env)
      env.each_with_object({}) do |(key, value), headers|
        headers[key.delete_prefix("HTTP_").downcase.tr("_", "-")] = value if key.start_with?("HTTP_") && value.is_a?(String)
      end
    end

    private

    # A complete body's bytes; the body closed (Rack 3's `to_ary` closes it already, Rails' and Rack 2's do not)
    def read(body)
      body.to_ary.map { |part| part.to_s.b }.join.b
    ensure
      body.close if body.respond_to?(:close)
    end

    def url(env)
      require "rack/request"
      Rack::Request.new(env).url
    end

    def nonce(env)
      value = @nonce&.call(env)
      value.nil? || value.to_s.empty? ? nil : value.to_s
    rescue StandardError
      nil
    end
  end
end

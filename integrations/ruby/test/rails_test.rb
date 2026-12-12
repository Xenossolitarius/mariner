# frozen_string_literal: true

require_relative "test_helper"
require "digest"
require "rails"
require "action_controller/railtie"
require "action_view/railtie"
require "rack/mock_request"
# Bundler requires the gem after Rails in an app; here `mariner` came first, so its Railtie is required now
require "mariner/railtie"

# A Rails app with the Railtie: its middleware, the request's CSP nonce, the view helper
module MarinerRails
  ISLAND = '<mariner-island ssr name="cart"></mariner-island>'
  LOG = StringIO.new

  class Application < Rails::Application
    config.root = __dir__
    config.eager_load = false
    config.logger = Logger.new(LOG, level: :warn)
    config.secret_key_base = "s" * 64
    config.hosts.clear
    config.content_security_policy { |policy| policy.script_src :self }
    config.content_security_policy_nonce_generator = ->(_request) { "r4nd0m" }
    config.content_security_policy_nonce_directives = %w[script-src]
    config.mariner.base = "/shop"
    config.mariner.island_redirects = true
  end

  class PagesController < ActionController::Base
    PAGE = <<~ERB
      <!doctype html>
      <html>
      <head><title>Rails</title><%= mariner_cargo "cart", { tip: "</script>" }, nonce: true %></head>
      <body>
      <%= mariner_island "cart", @cart, id: "cart-1", attributes: { class: "wide" } do %><p>Loading…</p><% end %>
      <%= mariner_island "note", ssr: false, fallback: "<p>Note</p>" %>
      </body>
      </html>
    ERB

    def show
      @cart = { title: "Fish & <Chips> é" }
      render inline: PAGE, layout: false
    end

    def redirect
      render html: Fixture::REDIRECT_PAGE.html_safe, layout: false
    end

    def data
      render json: { html: ISLAND }
    end

    def file
      send_file File.join(Dir.tmpdir, "mariner-ruby-static.html"), type: "text/html", disposition: "inline"
    end
  end

  class LiveController < ActionController::Base
    include ActionController::Live

    def show
      response.headers["Content-Type"] = "text/html"
      response.stream.write "<!doctype html><html><head></head><body>"
      response.stream.write "#{ISLAND}</body></html>"
    ensure
      response.stream.close
    end
  end

  # Initialized once, when the fake page endpoint runs
  def self.app
    @app ||= begin
      Application.config.mariner.url = Fixture.render_url
      Application.config.mariner.secret = Fixture::SECRET
      # TCP to the fake, whatever MARINER_RENDER_SOCKET says (an integration run sets it)
      Application.config.mariner.socket = ""
      Application.initialize!
      Application.routes.draw do
        get "/page" => "mariner_rails/pages#show"
        get "/redirect" => "mariner_rails/pages#redirect"
        get "/data" => "mariner_rails/pages#data"
        get "/file" => "mariner_rails/pages#file"
        get "/live" => "mariner_rails/live#show"
      end
      static = File.join(Dir.tmpdir, "mariner-ruby-static.html")
      File.write(static, "<!doctype html><html><body>#{ISLAND}</body></html>")
      Minitest.after_run { FileUtils.rm_f(static) }
      Application
    end
  end
end

class RailsTest < Minitest::Test
  include FixtureTest

  def request(path, **env)
    Rack::MockRequest.new(MarinerRails.app).get(path, env)
  end

  def test_a_rails_page_is_rendered
    response = request("/page?x=1", "HTTP_COOKIE" => "session=1")
    html = response.body
    assert_equal 200, response.status
    assert_includes html, '<mariner-island ssr name="cart" props="{&quot;title&quot;:'
    assert_includes html, 'id="cart-1" class="wide" src="/fixture/cart/navigator.js"><fixture-render app="cart">'
    assert_includes html, '<mariner-island name="note"><p>Note</p></mariner-island>'
    echo = Fixture.echo_of(html)
    assert_equal [{ "app" => "cart", "id" => "cart-1", "props" => { "title" => "Fish & <Chips> é" } }], echo["islands"]
    assert_equal({ "cart" => { "tip" => "</script>" } }, echo["cargo"])
    assert_equal "http://example.org/page?x=1", echo["request"]["url"]
    assert_equal "session=1", echo["request"]["headers"]["cookie"]
    assert_equal "/shop", echo["base"]
    # The request's nonce: on the cargo script, on what the endpoint added, in Rails' header
    assert_includes html, 'data-app="cart" nonce="r4nd0m">'
    assert_includes html, 'id="fixture-echo" nonce="r4nd0m"'
    assert_includes response.headers["content-security-policy"], "'nonce-r4nd0m'"
    assert_equal "no-store, private", response.headers["cache-control"]
    assert_includes response.headers["vary"], "Cookie"
    assert_includes Array(response.headers["set-cookie"]), "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"
    assert_equal html.bytesize.to_s, response.headers["content-length"]
    # Rack::ETag, outside the middleware, hashed the rendered page
    assert_equal %(W/"#{Digest::SHA256.hexdigest(html)[0, 32]}"), response.headers["etag"]
  end

  def test_what_is_not_a_page_passes
    assert_includes request("/live").body, MarinerRails::ISLAND
    assert_includes request("/data").body, "mariner-island ssr name"
    assert_includes request("/file").body, MarinerRails::ISLAND
    assert_equal 404, request("/missing").status
    refute_includes MarinerRails::LOG.string, "Mariner:"
  end

  def test_proxy_mode_adds_the_base_and_calls_nothing
    response = request("/page", "HTTP_MARINER_PROXY" => "1")
    assert_includes response.body, '<mariner-island ssr name="cart"'
    refute_includes response.body, "fixture-echo"
    assert_equal "/shop", response.headers["mariner-base"]
    assert_equal "1", response.headers["mariner-island-redirects"]
  end

  def test_an_islands_redirect_is_the_pages
    response = request("/redirect")
    assert_equal 302, response.status
    assert_equal "/login?next=1", response.headers["location"]
    assert_equal "no-store", response.headers["cache-control"]
    assert_includes Array(response.headers["set-cookie"]), "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"
    assert_empty response.body
    %w[content-type etag].each { |name| assert_nil response.headers[name], name }
    refute_includes MarinerRails::LOG.string, "redirect-login"
  end
end

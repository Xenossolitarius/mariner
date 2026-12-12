# frozen_string_literal: true

module Mariner
  # Rails: `config.mariner` (`url`, `secret`, `timeout`, `socket`, `socket_buffer`, `base`, `stream`, `form`, `proxy`,
  # `island_redirects`, `forward_headers`, `forward_cookies`, on top of the environment's `MARINER_*`), the middleware
  # at the end of the stack (inside `Rack::ETag`, so the ETag is the rendered page's when the answer is buffered), the
  # request's CSP nonce for the call, and the view helper.
  class Railtie < ::Rails::Railtie
    config.mariner = ActiveSupport::OrderedOptions.new

    # The page's CSP nonce, which Rails' Content-Security-Policy middleware (outside this one) writes into the header
    # later: generated now when the app has a policy and a nonce generator, and kept for that middleware
    NONCE = lambda do |env|
      request = ActionDispatch::Request.new(env)
      request.content_security_policy && request.content_security_policy_nonce
    end

    initializer "mariner.middleware" do |app|
      config = Mariner::Config.from_env(ENV, **app.config.mariner.to_h.slice(*Mariner::Config.members))
      app.middleware.use Mariner::Middleware, config, logger: Rails.logger, nonce: NONCE
    end

    initializer "mariner.helper" do
      ActiveSupport.on_load(:action_view) { include Mariner::Helper }
    end
  end
end

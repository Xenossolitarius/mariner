# frozen_string_literal: true

module Mariner
  # The Rails view helper (the Railtie includes it in Action View): `mariner_island` and `mariner_cargo`, HTML-safe
  module Helper
    # `<%= mariner_island "cart", @cart, id: "cart" do %><p>Loading…</p><% end %>`: an `ssr` island (`ssr: false` for
    # a client-only one), its props JSON in the attribute, HTML-escaped; the fallback is the block's HTML, or
    # `fallback:` (written as it is). The other options are `Mariner::Html.island`'s.
    def mariner_island(name, props = nil, **options, &block)
      options[:fallback] = capture(&block) if block
      Html.island(name, props, **options).html_safe
    end

    # `<%= mariner_cargo "cart", @cart_cargo, nonce: true %>`: the app's cargo for this page view, the script its browser
    # code (and the render service) read first. `nonce: true` takes the request's CSP nonce, as `javascript_tag` does.
    def mariner_cargo(app, data, nonce: nil)
      nonce = content_security_policy_nonce if nonce == true
      Html.cargo(app, data, nonce: nonce).html_safe
    end
  end
end

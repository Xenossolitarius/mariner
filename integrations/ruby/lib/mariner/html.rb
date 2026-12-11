# frozen_string_literal: true

require "json"

module Mariner
  # The island tag and the cargo script, escaped as the Islands guide says for server templates
  module Html
    NAME = /\A[A-Za-z_:][A-Za-z0-9_:.-]*\z/
    # Attributes the helper writes from its own arguments
    OWN = %w[ssr name props id src loading timeout].freeze
    ESCAPES = { "&" => "&amp;", "<" => "&lt;", ">" => "&gt;", '"' => "&quot;", "'" => "&#39;" }.freeze

    module_function

    # `&`, `<`, `>`, `"` and `'` as character references: an attribute value or text
    def escape(value)
      value.to_s.gsub(/[&<>"']/, ESCAPES)
    end

    # JSON as the render service writes it: U+2028 and U+2029 as JSON's escapes. With ActiveSupport loaded, its
    # encoder (an object's `as_json`; it also writes `<`, `>`, `&` as JSON escapes)
    def json(value)
      text = defined?(ActiveSupport::JSON) ? ActiveSupport::JSON.encode(value) : JSON.generate(value)
      text.gsub("\u2028", "\\u2028").gsub("\u2029", "\\u2029")
    end

    # An island's props as JSON text: a value that encodes to a JSON object, else an ArgumentError
    def props_json(props)
      text = json(props)
      raise ArgumentError, "Mariner: an island's props are names and values (a JSON object)" unless text.start_with?("{")

      text
    end

    # `<mariner-island ssr name="…" props="…">fallback</mariner-island>`: `ssr` first (`ssr: false`: a client-only
    # island), the props JSON in the attribute, HTML-escaped, then `id`, `src`, `loading`, `timeout` and `attributes`
    # (true or `""` writes the name alone, false and nil nothing, the helper's own names skipped). The fallback is
    # HTML the template made, written as it is.
    def island(name, props = nil, fallback: "", id: nil, src: nil, loading: nil, timeout: nil, ssr: true, attributes: nil)
      html = +"<mariner-island"
      html << " ssr" if ssr
      html << %( name="#{escape(name)}")
      html << %( props="#{escape(props_json(props))}") unless props.nil?
      { "id" => id, "src" => src, "loading" => loading, "timeout" => timeout }.each do |attribute, value|
        html << %( #{attribute}="#{escape(value)}") unless value.nil? || value.to_s.empty?
      end
      (attributes || {}).each do |attribute, value|
        attribute = attribute.to_s
        raise ArgumentError, %(Mariner: "#{attribute}" is no attribute name) unless NAME.match?(attribute)
        next if OWN.include?(attribute.downcase) || value.nil? || value == false

        html << (value == true || value == "" ? " #{attribute}" : %( #{attribute}="#{escape(value)}"))
      end
      html << ">" << fallback.to_s << "</mariner-island>"
    end

    # `<script type="application/json" data-mariner="cargo" data-app="…">` with the app's cargo for this page view, as
    # Mariner's `embeddedCargo` writes it: the JSON not HTML-escaped, `<` (and U+2028, U+2029) as JSON escapes; the
    # app's name and the nonce attribute-escaped
    def cargo(app, data, nonce: nil)
      text = json(data).gsub("<", "\\u003c")
      nonce_attribute = nonce.nil? || nonce.to_s.empty? ? "" : %( nonce="#{escape(nonce)}")
      %(<script type="application/json" data-mariner="cargo" data-app="#{escape(app)}"#{nonce_attribute}>#{text}</script>)
    end
  end
end

defmodule Mariner.Html do
  @moduledoc """
  The island tag and the cargo script as strings, escaped as the Islands guide says for server templates. In a
  Phoenix template, `Mariner.Components` writes them; in EEx, `raw(Mariner.Html.island(…))`.
  """

  @name ~r/\A[A-Za-z_:][A-Za-z0-9_:.-]*\z/
  # Attributes the helper writes from its own options
  @own ~w(ssr name props id src loading timeout)
  # U+2028, U+2029 and their JSON escapes (the escape text written in two parts)
  @line_separator <<0x2028::utf8>>
  @paragraph_separator <<0x2029::utf8>>
  @line_separator_escape "\\u" <> "2028"
  @paragraph_separator_escape "\\u" <> "2029"
  @less_than_escape "\\u" <> "003c"

  @doc "`&`, `<`, `>`, `\"` and `'` as character references: an attribute value or text"
  def escape(value) do
    value
    |> to_string()
    |> String.replace(["&", "<", ">", "\"", "'"], fn
      "&" -> "&amp;"
      "<" -> "&lt;"
      ">" -> "&gt;"
      "\"" -> "&quot;"
      "'" -> "&#39;"
    end)
  end

  @doc """
  JSON as the render service writes it: U+2028 and U+2029 as JSON's escapes. The encoder is Elixir's `JSON`, or the
  module `config :mariner_fe, :json_library` names (`Jason`: structs deriving `Jason.Encoder`).
  """
  def json(value) do
    Application.get_env(:mariner_fe, :json_library, JSON).encode!(value)
    |> IO.iodata_to_binary()
    |> String.replace(@line_separator, @line_separator_escape)
    |> String.replace(@paragraph_separator, @paragraph_separator_escape)
  end

  @doc "An island's props as JSON text: a value that encodes to a JSON object, else an `ArgumentError`; nil: none"
  def props_json(nil), do: nil

  def props_json(props) do
    text = json(props)

    unless String.starts_with?(text, "{") do
      raise ArgumentError, "Mariner: an island's props are names and values (a JSON object), not #{text}"
    end

    text
  end

  @doc """
  `<mariner-island ssr name="…" props="…">fallback</mariner-island>`: `ssr` first (`ssr: false`: a client-only island),
  the props JSON in the attribute, HTML-escaped, then `:id`, `:src`, `:loading`, `:timeout` and `:attributes` (a
  keyword list or map, in order: `true` or `""` writes the name alone, `false` and `nil` nothing, the helper's own names
  skipped). `:fallback` is HTML the template made, written as it is.
  """
  def island(name, props \\ nil, options \\ []) do
    island_start(name, props, options) <> to_string(Keyword.get(options, :fallback, "")) <> "</mariner-island>"
  end

  @doc "The island's start tag only (`island/3`'s options but `:fallback`): the template writes the rest"
  def island_start(name, props \\ nil, options \\ []) do
    own =
      for key <- [:id, :src, :loading, :timeout],
          value = Keyword.get(options, key),
          value not in [nil, ""],
          do: ~s( #{key}="#{escape(value)}")

    extra = Enum.map(Keyword.get(options, :attributes, []), &attribute/1)
    props = props_json(props)

    IO.iodata_to_binary([
      "<mariner-island",
      if(Keyword.get(options, :ssr, true), do: " ssr", else: ""),
      ~s( name="#{escape(name)}"),
      if(props, do: ~s( props="#{escape(props)}"), else: ""),
      own,
      extra,
      ">"
    ])
  end

  defp attribute({name, value}) do
    name = to_string(name)
    unless Regex.match?(@name, name), do: raise(ArgumentError, ~s(Mariner: "#{name}" is no attribute name))

    cond do
      String.downcase(name) in @own -> ""
      value in [nil, false] -> ""
      value in [true, ""] -> " " <> name
      true -> ~s( #{name}="#{escape(value)}")
    end
  end

  @doc """
  `<script type="application/json" data-mariner="cargo" data-app="…">` with the app's cargo for this page view, as
  Mariner's `embeddedCargo` writes it: the JSON not HTML-escaped, `<` (and U+2028, U+2029) as JSON escapes; the app's
  name and the `:nonce` attribute-escaped
  """
  def cargo(app, data, options \\ []) do
    text = data |> json() |> String.replace("<", @less_than_escape)

    nonce =
      case Keyword.get(options, :nonce) do
        value when value in [nil, ""] -> ""
        value -> ~s( nonce="#{escape(value)}")
      end

    ~s(<script type="application/json" data-mariner="cargo" data-app="#{escape(app)}"#{nonce}>#{text}</script>)
  end
end

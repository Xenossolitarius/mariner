defmodule Mariner.Config do
  @moduledoc """
  Where the render service is and what goes to it.

  `url` is the render endpoint (`…/_mariner/render`, `MARINER_RENDER_URL`); the page endpoint is its sibling, the
  trailing `/render` replaced with `/page`. Empty: nothing is rendered on the server, the islands mount in the browser.
  `secret` (`MARINER_RENDER_SECRET`) goes as `Authorization: Bearer`, `timeout` (`MARINER_RENDER_TIMEOUT`, in seconds)
  is the deadline for the answer's first byte, `base` (`MARINER_BASE`) is the page base of the apps' routes, `stream`
  (`MARINER_STREAM`) how the page comes back (`:buffered`, `:in_order`, `:any_order`: `stream_mode/1`), `form`
  (`MARINER_PAGE_FORM`) the page endpoint's form the call takes (`:pipe`, the default, or `:json`, buffered only:
  `page_form/1`), `proxy` (`MARINER_PROXY`) says Mariner is in front of every request (it renders the page itself).
  `forward_cookies`: the cookies of the forwarded `Cookie` header (nil: all of them).
  """

  require Logger

  @default_forward_headers ~w(cookie mariner-release accept-language user-agent)
  @default_timeout 1.5
  @keys [:url, :secret, :timeout, :base, :stream, :form, :proxy, :forward_headers, :forward_cookies]
  # How the page endpoint sends the page back: whole, then sent; streamed top to bottom, each island in its place once
  # its app's HTML came; streamed with each island's fallback, then each app's HTML as its render finishes
  @stream_modes [:buffered, :in_order, :any_order]
  # The page endpoint's two forms: the page as the body and the answer the page (streamed when asked), or the page in a
  # JSON object and the answer one (the islands' outcomes in it; buffered only)
  @forms [:pipe, :json]
  # Set once the JSON form with a streamed mode was warned about: one warning per VM
  @json_streamed {__MODULE__, :json_streamed}

  defstruct url: "",
            secret: "",
            timeout: @default_timeout,
            base: "",
            stream: :buffered,
            form: :pipe,
            proxy: false,
            forward_headers: @default_forward_headers,
            forward_cookies: nil

  @type t :: %__MODULE__{
          url: String.t(),
          secret: String.t(),
          timeout: number(),
          base: String.t(),
          stream: stream_mode(),
          form: form(),
          proxy: boolean(),
          forward_headers: [String.t()],
          forward_cookies: [String.t()] | nil
        }

  @typedoc "How the page comes back: `:buffered` (whole, then sent), `:in_order`, `:any_order` (streamed)"
  @type stream_mode :: :buffered | :in_order | :any_order

  @typedoc "The page endpoint's form: `:pipe` (the page as the body, the answer the page) or `:json`"
  @type form :: :pipe | :json

  @doc "The request headers sent along with the page by default (Laravel's `forward_headers`)"
  def default_forward_headers, do: @default_forward_headers

  @doc "The three modes of `stream`: `[:buffered, :in_order, :any_order]`"
  def stream_modes, do: @stream_modes

  @doc "The two forms of `form`: `[:pipe, :json]`"
  def forms, do: @forms

  @doc """
  The settings for a request: the environment's variables, then the application's (`config :mariner_fe, base: "/shop"`
  in `config/runtime.exs`), then `overrides` (the plug's options). The JSON form is buffered only: with a streamed
  mode it is buffered, and one warning is logged (the first time).
  """
  def load(overrides \\ []) do
    from_env(System.get_env())
    |> merge(Application.get_all_env(:mariner_fe))
    |> merge(overrides)
    |> buffered_json()
  end

  defp buffered_json(%__MODULE__{form: :json, stream: stream} = config) when stream != :buffered do
    unless :persistent_term.get(@json_streamed, false) do
      :persistent_term.put(@json_streamed, true)

      Logger.warning(
        "Mariner: the page endpoint's JSON form (MARINER_PAGE_FORM=json) is buffered only: " <>
          "MARINER_STREAM=#{Map.fetch!(%{in_order: "in-order", any_order: "any-order"}, stream)} is not used"
      )
    end

    %{config | stream: :buffered}
  end

  defp buffered_json(config), do: config

  @doc "The settings `env` (a map of variables) gives, with the Laravel package's names"
  def from_env(env) when is_map(env) do
    %__MODULE__{
      url: trimmed(env["MARINER_RENDER_URL"]),
      secret: trimmed(env["MARINER_RENDER_SECRET"]),
      timeout: seconds(env["MARINER_RENDER_TIMEOUT"]),
      base: trimmed(env["MARINER_BASE"]),
      stream: stream_mode(env["MARINER_STREAM"]),
      form: page_form(env["MARINER_PAGE_FORM"]),
      proxy: String.downcase(trimmed(env["MARINER_PROXY"])) in ~w(1 true on yes)
    }
  end

  @doc "`config` with the settings in `overrides` (a keyword list or map; other keys ignored)"
  def merge(%__MODULE__{} = config, overrides) do
    Enum.reduce(overrides, config, fn
      {key, value}, config when key in @keys and not is_nil(value) -> Map.put(config, key, normalized(key, value))
      _, config -> config
    end)
  end

  defp normalized(key, value) when key in [:url, :secret, :base], do: trimmed(value)
  defp normalized(:timeout, value) when is_number(value) and value > 0, do: value
  defp normalized(:timeout, value), do: seconds(to_string(value))
  defp normalized(:stream, value), do: stream_mode(value)
  defp normalized(:form, value), do: page_form(value)
  defp normalized(:proxy, value), do: value in [true, "1", "true", "on", "yes"]

  defp normalized(:forward_headers, names),
    do: Enum.map(names, &(&1 |> to_string() |> String.trim() |> String.downcase()))

  defp normalized(:forward_cookies, names), do: Enum.map(names, &to_string/1)

  defp trimmed(nil), do: ""
  defp trimmed(value), do: value |> to_string() |> String.trim()

  @doc "`MARINER_RENDER_TIMEOUT`'s seconds; empty, not a number or not positive: the default"
  def seconds(value) do
    case Float.parse(trimmed(value)) do
      {seconds, ""} when seconds > 0 and seconds < 1.0e6 -> seconds
      _ -> @default_timeout
    end
  end

  @doc """
  `MARINER_STREAM` read as the Laravel package reads its stream setting: `in-order` is `:in_order`; `any-order`,
  `stream` or a true value (`1`, `true`, `on`, `yes`) `:any_order`; anything else `:buffered`. A mode (`:in_order`, …)
  is itself, `true` `:any_order`, `false` `:buffered`.
  """
  def stream_mode(mode) when mode in @stream_modes, do: mode
  def stream_mode(true), do: :any_order
  def stream_mode(false), do: :buffered

  def stream_mode(value) do
    case value |> trimmed() |> String.downcase() do
      "in-order" -> :in_order
      text when text in ~w(any-order stream 1 true on yes) -> :any_order
      _ -> :buffered
    end
  end

  @doc """
  `MARINER_PAGE_FORM`: `json` (in any case) is `:json`, anything else `:pipe`, the default. A form (`:pipe`, `:json`) is
  itself.
  """
  def page_form(form) when form in @forms, do: form

  def page_form(value) do
    if value |> trimmed() |> String.downcase() == "json", do: :json, else: :pipe
  end

  @doc """
  The page endpoint: the render endpoint's trailing `/render` replaced with `/page`; nil when `url` is empty or ends
  otherwise (a failure: the islands mount in the browser)
  """
  def page_url(%__MODULE__{url: url}) do
    url = String.trim_trailing(url, "/")
    if String.ends_with?(url, "/render"), do: String.replace_suffix(url, "render", "page")
  end

  @doc """
  The request headers that go with the page (names lower case): those `forward_headers` lists, the `Cookie` header
  with only the cookies `forward_cookies` names (all when nil); empty values left out. `headers` is a list of
  `{name, value}` (Plug's `req_headers`).
  """
  def forwarded(%__MODULE__{} = config, headers) do
    for name <- config.forward_headers,
        name != "",
        value = forwarded_value(config, name, headers),
        value != "",
        into: %{} do
      {name, value}
    end
  end

  defp forwarded_value(config, "cookie", headers) do
    value = headers |> values("cookie") |> Enum.join("; ")

    case config.forward_cookies do
      nil ->
        value

      names ->
        value
        |> String.split(";")
        |> Enum.map(&String.trim/1)
        |> Enum.filter(fn pair ->
          pair |> String.split("=", parts: 2) |> hd() |> String.trim() |> then(&(&1 in names))
        end)
        |> Enum.join("; ")
    end
  end

  defp forwarded_value(_config, name, headers), do: headers |> values(name) |> Enum.join(", ")

  defp values(headers, name), do: for({key, value} <- headers, String.downcase(key) == name, do: value)
end

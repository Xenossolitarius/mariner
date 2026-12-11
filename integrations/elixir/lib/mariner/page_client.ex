defmodule Mariner.PageAnswer do
  @moduledoc "What the page endpoint answered"

  defstruct html: "", cache_control: nil, vary: nil, cookies: [], islands: [], rendered: true

  @type t :: %__MODULE__{
          html: String.t(),
          cache_control: String.t() | nil,
          vary: String.t() | nil,
          cookies: [String.t()],
          islands: [map()],
          rendered: boolean()
        }

  @doc """
  The answer's JSON, checked: `html` a string, `headers` an object of strings, `cookies` a list of strings, `islands` a
  list of objects; else `{:error, reason}`
  """
  def parse(body) do
    with {:ok, data} <- decoded(body),
         {:ok, html} <- html(data),
         {:ok, headers} <-
           checked(data["headers"] || %{}, &strings?/1, "the answer's headers are not an object of strings"),
         {:ok, cookies} <-
           checked(
             data["cookies"] || [],
             &list_of?(&1, fn cookie -> is_binary(cookie) end),
             "the answer's cookies are not a list of strings"
           ),
         {:ok, islands} <-
           checked(
             data["islands"] || [],
             &list_of?(&1, fn island -> is_map(island) end),
             "the answer's islands are not a list of objects"
           ) do
      {:ok,
       %__MODULE__{
         html: html,
         cache_control: headers["cache-control"],
         vary: headers["vary"],
         cookies: cookies,
         islands: islands,
         rendered: data["rendered"] != false
       }}
    end
  end

  defp decoded(body) do
    case JSON.decode(body) do
      {:ok, data} -> {:ok, data}
      {:error, reason} -> {:error, "the answer is not JSON (#{inspect(reason)})"}
    end
  end

  defp html(%{"html" => html}) when is_binary(html), do: {:ok, html}
  defp html(_), do: {:error, "the answer has no html"}

  defp checked(value, check, reason), do: if(check.(value), do: {:ok, value}, else: {:error, reason})
  defp strings?(value), do: is_map(value) and Enum.all?(value, fn {_name, text} -> is_binary(text) end)
  defp list_of?(value, check), do: is_list(value) and Enum.all?(value, check)
end

defmodule Mariner.PageClient do
  @moduledoc """
  Posts a page to Mariner's page endpoint (`POST /{rootBase}/_mariner/page`) with Erlang's `:httpc`: no dependency,
  no redirects followed. The timeout bounds connecting, then the answer (`:httpc`'s `connect_timeout` and `timeout`).
  """

  alias Mariner.{Config, PageAnswer}

  @doc "One call; `{:ok, %Mariner.PageAnswer{}}` or `{:error, reason}`"
  def post(%Config{} = config, payload) do
    with {:ok, url} <- url(config),
         {:ok, status, body} <- request(config, url, JSON.encode!(payload)) do
      if status == 200,
        do: PageAnswer.parse(body),
        else: {:error, "the page endpoint answered #{status}#{error_of(body)}"}
    end
  end

  defp url(config) do
    cond do
      url = Config.page_url(config) -> {:ok, url}
      config.url == "" -> {:error, "MARINER_RENDER_URL is not set"}
      true -> {:error, "MARINER_RENDER_URL does not end with /render"}
    end
  end

  defp request(config, url, body) do
    timeout = max(round(config.timeout * 1000), 1)
    headers = [{~c"accept", ~c"application/json"}]

    headers =
      if config.secret == "",
        do: headers,
        else: [{~c"authorization", String.to_charlist("Bearer " <> config.secret)} | headers]

    options = [timeout: timeout, connect_timeout: timeout, autoredirect: false] ++ ssl(url)

    case :httpc.request(
           :post,
           {String.to_charlist(url), headers, ~c"application/json", body},
           options,
           [body_format: :binary],
           profile()
         ) do
      {:ok, {{_version, status, _reason}, _headers, answer}} ->
        {:ok, status, answer}

      {:error, :timeout} ->
        {:error, "the page endpoint did not answer within #{seconds(config.timeout)} s"}

      {:error, {:failed_connect, _} = reason} ->
        {:error, "the page endpoint did not answer (#{connect_reason(reason)})"}

      {:error, reason} ->
        {:error, "the page endpoint did not answer (#{inspect(reason)})"}
    end
  end

  # A profile of its own, IPv6 first then IPv4 (`inet6fb4`): the default profile (the app's too, left alone) looks a
  # host up over IPv4 only, and Node (`sail serve`, `sail dev`) listens on ::1 alone for `localhost` on macOS and on
  # many Linux systems
  @profile :mariner_fe

  defp profile do
    case :inets.start(:httpc, profile: @profile) do
      {:ok, _pid} -> :ok
      {:error, {:already_started, _pid}} -> :ok
    end

    :ok = :httpc.set_options([ipfamily: :inet6fb4], @profile)
    @profile
  end

  # https: the peer verified against the system's certificates
  defp ssl("https:" <> _) do
    [
      ssl: [
        verify: :verify_peer,
        cacerts: :public_key.cacerts_get(),
        customize_hostname_check: [match_fun: :public_key.pkix_verify_hostname_match_fun(:https)]
      ]
    ]
  end

  defp ssl(_url), do: []

  defp connect_reason({:failed_connect, details}) do
    case List.keyfind(details, :inet, 0) do
      {:inet, _families, :timeout} -> "connecting timed out"
      {:inet, _families, reason} -> inspect(reason)
      nil -> inspect(details)
    end
  end

  defp seconds(timeout) when is_integer(timeout), do: Integer.to_string(timeout)
  defp seconds(timeout), do: timeout |> :erlang.float_to_binary([:short]) |> String.replace_suffix(".0", "")

  # The `error` of an error answer, ": …", or nothing
  defp error_of(body) do
    case JSON.decode(body) do
      {:ok, %{"error" => error}} when is_binary(error) and error != "" -> ": " <> error
      _ -> ""
    end
  end
end

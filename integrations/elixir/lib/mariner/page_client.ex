defmodule Mariner.PageEndpointError do
  @moduledoc """
  The page endpoint's answer broke off after its first part: raised by `Mariner.Plug` once what came went out, so the
  server ends the response without its end and the browser (and any cache) sees it incomplete.
  """
  defexception [:message]
end

defmodule Mariner.PageCall do
  @moduledoc """
  One page through the page endpoint: `page` its HTML in UTF-8 (the call's body), `url` the visitor's URL,
  `headers` the visitor's forwarded headers (names lower case: `Mariner.Config.forwarded/2`), `page_headers` the page's
  own response headers the answer depends on (`cache-control`, `content-security-policy`, `vary`), `base` the page base
  of the apps' routes (`""`: none), `stream` how the page comes back.
  """

  defstruct page: "", url: "", headers: %{}, page_headers: %{}, base: "", stream: :buffered

  @type t :: %__MODULE__{
          page: binary(),
          url: String.t(),
          headers: %{optional(String.t()) => String.t()},
          page_headers: %{optional(String.t()) => String.t()},
          base: String.t(),
          stream: Mariner.Config.stream_mode()
        }
end

defmodule Mariner.PipedAnswer do
  @moduledoc """
  The page endpoint's answer to a pipe: a `200` page, its `headers` (`{name, value}`, names lower case, `set-cookie`
  once per cookie), `length` (its `Content-Length`; nil when Mariner streams it), its body read part by part as it
  arrives (`read/1`).

  The call runs in a process of its own, linked to the caller: Finch's `stream_while/5` on the package's pool
  (`Mariner.Finch`; `Mariner.SocketFinch` for a request to a Unix domain socket), each piece of the answer a message to
  the caller as Mint reads it from the socket, so a part goes on the moment it came (the bytes that came with the
  headers too). Read to its end, its connection goes back to the pool; `close/1` ends one left unread (the process
  stopped, its connection closed).
  """

  defstruct headers: [], length: nil, call: nil, first: nil

  @type t :: %__MODULE__{headers: [{String.t(), String.t()}], length: non_neg_integer() | nil}

  # The package's Finch pools (Mariner.Application): a TCP origin's, a Unix domain socket's (no `inet6`)
  @finch Mariner.Finch
  @socket_finch Mariner.SocketFinch

  @doc """
  The answer's next part as it arrives: `{:ok, part, answer}`, `{:done, answer}` at its end, or
  `{:error, reason, answer}` when it broke off (the connection closed)
  """
  def read(%__MODULE__{} = answer), do: read(answer, :infinity)

  @doc false
  # The next part within `wait` ms (`{:error, ":timeout", answer}` past it, the call ended)
  def read(%__MODULE__{} = answer, wait) do
    case next(answer, wait) do
      {:data, part, answer} -> {:ok, part, answer}
      {:done, answer} -> {:done, answer}
      {:error, error, answer} -> {:error, broken(error), answer}
      {:timeout, answer} -> {:error, inspect(:timeout), answer}
    end
  end

  @doc "Ends the call when its answer was not read to its end: its process stopped, its connection closed"
  def close(%__MODULE__{call: nil} = answer), do: %{answer | first: nil}

  def close(%__MODULE__{call: call} = answer) do
    Process.unlink(call)
    monitor = Process.monitor(call)
    Process.exit(call, :kill)

    receive do
      {:DOWN, ^monitor, _, _, _} -> :ok
    end

    # Whatever it sent before it stopped, and its exit when the caller traps exits
    flush(call)
    %{answer | call: nil, first: nil}
  end

  @doc false
  # The call started: `{:ok, status, answer}` once the answer's headers came within the deadline (a monotonic time in
  # ms), else `{:error, :timeout | reason}`, the call ended
  def open(%Finch.Request{} = request, deadline) do
    head(%__MODULE__{call: started(request)}, deadline, nil)
  end

  @doc false
  # The answer's first part read within the deadline, kept for `read/1`: `{:ok, answer}` (an empty answer as it is), or
  # `{:error, :timeout | reason}`, the call ended
  def first(%__MODULE__{} = answer, deadline) do
    case next(answer, remaining(deadline)) do
      {:data, part, answer} -> {:ok, %{answer | first: part}}
      {:done, answer} -> {:ok, answer}
      {:error, error, _answer} -> {:error, {:broken, broken(error)}}
      {:timeout, _answer} -> {:error, :timeout}
    end
  end

  @doc false
  # An error as the warning says it: a transport error's reason (`:econnrefused`, `:closed`), another's message
  def described(%{__struct__: struct, reason: reason})
      when struct in [Finch.TransportError, Mint.TransportError] and is_atom(reason),
      do: inspect(reason)

  def described(error) when is_exception(error), do: Exception.message(error)
  def described(error), do: inspect(error)

  @doc false
  def remaining(deadline), do: max(deadline - System.monotonic_time(:millisecond), 0)

  # The call's process: Finch's stream on the pool, each piece sent on (`{call, piece}`), then `:done` or `{:error, _}`.
  # No timeout of its own after the headers (the caller's deadline ends it before; Mariner bounds its renders). It
  # stops at the next piece once the caller is gone; anything Finch raises or exits with comes as an error, so the link
  # never takes the caller down.
  defp started(request) do
    caller = self()

    spawn_link(fn ->
      call = self()
      watched = Process.monitor(caller)

      forward = fn piece, acc ->
        if gone?(watched) do
          {:halt, acc}
        else
          send(caller, {call, piece})
          {:cont, acc}
        end
      end

      result =
        try do
          Finch.stream_while(request, finch(request), nil, forward, receive_timeout: :infinity, pool_timeout: :infinity)
        catch
          kind, reason -> {:error, Exception.normalize(kind, reason, __STACKTRACE__), nil}
        end

      case result do
        {:ok, _acc} -> send(caller, {call, :done})
        {:error, error, _acc} -> send(caller, {call, {:error, error}})
      end
    end)
  end

  defp finch(%Finch.Request{unix_socket: nil}), do: @finch
  defp finch(%Finch.Request{}), do: @socket_finch

  defp gone?(watched) do
    receive do
      {:DOWN, ^watched, _, _, _} -> true
    after
      0 -> false
    end
  end

  # The status and the headers (names lower case), an informational answer skipped
  defp head(%__MODULE__{call: call} = answer, deadline, status) do
    receive do
      {^call, {:status, status}} ->
        head(answer, deadline, status)

      {^call, {:headers, _headers}} when status in 100..199 ->
        head(answer, deadline, nil)

      {^call, {:headers, headers}} ->
        headers = for {name, value} <- headers, do: {String.downcase(name), value}
        {:ok, status, %{answer | headers: headers, length: content_length(headers)}}

      {^call, :done} ->
        ended(answer)
        {:error, :closed}

      {^call, {:error, error}} ->
        ended(answer)
        {:error, error}
    after
      remaining(deadline) ->
        close(answer)
        {:error, :timeout}
    end
  end

  defp next(%__MODULE__{first: first} = answer, _wait) when first != nil, do: {:data, first, %{answer | first: nil}}
  defp next(%__MODULE__{call: nil} = answer, _wait), do: {:done, answer}

  defp next(%__MODULE__{call: call} = answer, wait) do
    receive do
      {^call, {:data, ""}} -> next(answer, wait)
      {^call, {:data, part}} -> {:data, part, answer}
      {^call, {:trailers, _trailers}} -> next(answer, wait)
      {^call, :done} -> {:done, ended(answer)}
      {^call, {:error, error}} -> {:error, error, ended(answer)}
    after
      wait -> {:timeout, close(answer)}
    end
  end

  # The call's process ended (it sent its last message): the link dropped, its exit flushed for a caller trapping exits
  defp ended(%__MODULE__{call: call} = answer) do
    Process.unlink(call)

    receive do
      {:EXIT, ^call, _reason} -> :ok
    after
      0 -> :ok
    end

    %{answer | call: nil}
  end

  defp flush(call) do
    receive do
      {^call, _piece} -> flush(call)
      {:EXIT, ^call, _reason} -> flush(call)
    after
      0 -> :ok
    end
  end

  defp broken(%{__struct__: struct, reason: :closed}) when struct in [Finch.TransportError, Mint.TransportError],
    do: "the connection closed before the answer's end"

  defp broken(error), do: described(error)

  defp content_length(headers) do
    with {_, value} <- List.keyfind(headers, "content-length", 0),
         {length, ""} when length >= 0 <- Integer.parse(String.trim(value)) do
      length
    else
      _ -> nil
    end
  end
end

defmodule Mariner.PageAnswer do
  @moduledoc "What the page endpoint answered in its JSON form (`Mariner.PageClient.post/2`)"

  # `redirect`: where an island redirected while it rendered, a path on the page's own origin or a URL (nil: none did);
  # `html` is the page all the same, that island left to the browser
  defstruct html: "", cache_control: nil, vary: nil, cookies: [], islands: [], rendered: true, redirect: nil

  @type t :: %__MODULE__{
          html: String.t(),
          cache_control: String.t() | nil,
          vary: String.t() | nil,
          cookies: [String.t()],
          islands: [map()],
          rendered: boolean(),
          redirect: String.t() | nil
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
         rendered: data["rendered"] != false,
         redirect: if(is_binary(data["redirect"]), do: data["redirect"])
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
  Calls Mariner's page endpoint (`POST /{rootBase}/_mariner/page`) in either of its forms. The pipe (`pipe/2`,
  `Content-Type: text/html`): the page as the body, its metadata as headers, the answer the page itself, read part by
  part as it arrives (`Mariner.PipedAnswer`). The JSON form (`post/2`, `Content-Type: application/json`): the page and
  its metadata in a JSON object, the answer one (`Mariner.PageAnswer`), read whole.

  Over Finch (HTTP/1.1 on Mint): the package's pool, `Mariner.Finch` (`Mariner.Application`), keeps connections between
  calls; no redirects followed, no request sent again. The timeout is the pipe's deadline for the answer's first part
  (connecting, sending the page, Mariner's headers and first bytes; after them none: Mariner bounds its renders), the
  JSON form's for the whole answer.
  """

  alias Mariner.{Config, PageAnswer, PageCall, PipedAnswer}

  # The visitor's URL, absolute
  @url_header "Mariner-Url"
  # How the page comes back (in-order, any-order; none: buffered)
  @stream_header "Mariner-Stream"
  # The page base of the apps' routes
  @base_header "Mariner-Base"
  # Before the page's own headers the answer depends on: Mariner-Page-Cache-Control, -Content-Security-Policy, -Vary
  @page_header_prefix "Mariner-Page-"
  # The call's own headers, never the visitor's (Mariner leaves them out of what it forwards; so does every `mariner-*`
  # header but `mariner-release`)
  @call_headers ~w(accept accept-encoding authorization connection content-length content-type expect host keep-alive
                   proxy-authorization proxy-connection te trailer transfer-encoding upgrade)
  @stream_values %{in_order: "in-order", any_order: "any-order"}
  # An error answer's body read for its `error`, at most
  @error_body 64 * 1024

  @doc "A name the call sets itself: a visitor's header of that name is not sent"
  def call_header?(name) do
    name = String.downcase(name)
    name in @call_headers or (String.starts_with?(name, "mariner-") and name != "mariner-release")
  end

  @doc """
  The call: `{:ok, %Mariner.PipedAnswer{}}` once the answer's first part came (a `200` page, the rest of its body
  unread), or `{:error, reason}` (no URL, the network, the timeout, a status other than `200`, an answer that is not a
  page)
  """
  def pipe(%Config{} = config, %PageCall{} = call) do
    with {:ok, url} <- url(config) do
      deadline = deadline(config)
      request = request(config, url, headers(config, call), call.page)

      with {:ok, status, answer} <- opened(request, deadline, config.timeout) do
        type = (Mariner.Pages.header(answer.headers, "content-type") || "") |> String.trim() |> String.downcase()

        cond do
          status != 200 ->
            body = error_body(answer, deadline)
            {:error, "the page endpoint answered #{status}#{error_of(body)}"}

          not String.starts_with?(type, "text/html") ->
            PipedAnswer.close(answer)
            {:error, "the answer is not a page (Content-Type: #{if type == "", do: "none", else: type})"}

          true ->
            case PipedAnswer.first(answer, deadline) do
              {:ok, answer} ->
                {:ok, answer}

              {:error, {:broken, reason}} ->
                {:error, "the answer broke off before its first byte (#{reason})"}

              {:error, reason} ->
                reason(reason, config.timeout)
            end
        end
      end
    end
  end

  @doc """
  The JSON form's call, `payload` the JSON object (`html`, `request`, `headers`, `base`): `{:ok, %Mariner.PageAnswer{}}`
  or `{:error, reason}` (no URL, the network, the timeout, a status other than `200`, an answer that is not JSON of the
  right shape)
  """
  def post(%Config{} = config, payload) do
    with {:ok, url} <- url(config) do
      deadline = deadline(config)
      headers = [{"accept", "application/json"}, {"content-type", "application/json"}] ++ authorization(config)
      request = request(config, url, headers, JSON.encode!(payload))

      with {:ok, status, answer} <- opened(request, deadline, config.timeout),
           {:ok, body} <- whole(answer, deadline, config.timeout) do
        if status == 200,
          do: PageAnswer.parse(body),
          else: {:error, "the page endpoint answered #{status}#{error_of(body)}"}
      end
    end
  end

  # The call's request: to the URL's host and port, or with a socket (`MARINER_RENDER_SOCKET`) to that Unix domain
  # socket (Finch's `unix_socket`, a pool per path: `Mariner.SocketFinch`). The socket carries plain HTTP, an `https`
  # URL's too; the `Host` header is the URL's, as Mint writes it for TCP (the port only when not the scheme's default),
  # since Mint's own would be Finch's placeholder `localhost:0`. No proxy applies: neither Finch nor Mint reads one
  # from the environment.
  defp request(%Config{socket: ""}, url, headers, body), do: Finch.build(:post, url, headers, body)

  defp request(%Config{socket: socket}, url, headers, body) do
    uri = URI.parse(url)

    Finch.build(:post, URI.to_string(%{uri | scheme: "http"}), [{"Host", host_header(uri)} | headers], body,
      unix_socket: socket
    )
  end

  defp host_header(%URI{scheme: scheme, host: host, port: port}) do
    host = if String.contains?(host, ":"), do: "[#{host}]", else: host
    if port == URI.default_port(scheme), do: host, else: "#{host}:#{port}"
  end

  defp deadline(config), do: System.monotonic_time(:millisecond) + max(round(config.timeout * 1000), 1)

  defp opened(request, deadline, seconds) do
    case PipedAnswer.open(request, deadline) do
      {:ok, status, answer} -> {:ok, status, answer}
      {:error, reason} -> reason(reason, seconds)
    end
  end

  # The JSON form's answer read whole within the deadline
  defp whole(answer, deadline, seconds, body \\ []) do
    case PipedAnswer.read(answer, PipedAnswer.remaining(deadline)) do
      {:ok, part, answer} ->
        whole(answer, deadline, seconds, [body | part])

      {:done, _answer} ->
        {:ok, IO.iodata_to_binary(body)}

      # The deadline passed while it waited: the timeout
      {:error, reason, _answer} ->
        if PipedAnswer.remaining(deadline) == 0,
          do: reason(:timeout, seconds),
          else: {:error, "the page endpoint did not answer (#{reason})"}
    end
  end

  defp url(config) do
    cond do
      url = Config.page_url(config) -> checked(url)
      config.url == "" -> {:error, "MARINER_RENDER_URL is not set"}
      true -> {:error, "MARINER_RENDER_URL does not end with /render"}
    end
  end

  defp checked(url) do
    case URI.parse(url) do
      %URI{scheme: scheme, host: host} when scheme in ["http", "https"] and host not in [nil, ""] -> {:ok, url}
      _ -> {:error, "the page endpoint did not answer (not an http or https URL: #{url})"}
    end
  end

  defp headers(config, call) do
    visitor = for {name, value} <- call.headers, value != "", not call_header?(name), do: {name, value}
    page = for {name, value} <- call.page_headers, value != "", do: {@page_header_prefix <> page_name(name), value}

    headers =
      visitor ++
        page ++
        [{"Content-Type", "text/html; charset=utf-8"}, {@url_header, call.url}] ++
        if(call.base != "", do: [{@base_header, call.base}], else: []) ++
        if(stream = @stream_values[call.stream], do: [{@stream_header, stream}], else: []) ++
        authorization(config)

    # A line break in a value would end the header
    headers = Enum.reject(headers, fn {_name, value} -> String.contains?(value, ["\r", "\n"]) end)

    # Mint adds its own User-Agent to a request without one, which Mariner would take for the visitor's: an empty one
    # in its place when the visitor's is not forwarded
    if List.keymember?(headers, "user-agent", 0), do: headers, else: headers ++ [{"User-Agent", ""}]
  end

  defp authorization(%Config{secret: ""}), do: []
  defp authorization(%Config{secret: secret}), do: [{"Authorization", "Bearer " <> secret}]

  defp page_name(name), do: name |> String.split("-") |> Enum.map_join("-", &String.capitalize/1)

  # An error answer's first 64 KiB, within the deadline; the call ended
  defp error_body(answer, deadline, body \\ "") do
    case PipedAnswer.read(answer, PipedAnswer.remaining(deadline)) do
      {:ok, part, answer} when byte_size(body) + byte_size(part) < @error_body ->
        error_body(answer, deadline, body <> part)

      {:ok, part, answer} ->
        PipedAnswer.close(answer)
        body <> part

      {:done, _answer} ->
        body

      {:error, _reason, _answer} ->
        body
    end
  end

  defp reason(:timeout, seconds), do: {:error, "the page endpoint did not answer within #{seconds(seconds)} s"}
  defp reason(reason, _seconds) when is_binary(reason), do: {:error, reason}
  defp reason(reason, _seconds), do: {:error, "the page endpoint did not answer (#{PipedAnswer.described(reason)})"}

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

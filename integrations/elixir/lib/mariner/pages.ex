defmodule Mariner.PipedPage do
  @moduledoc """
  A page as it goes to the visitor: its `status` (`200`; `302`, the body empty, for an island's redirect with
  `island_redirects`) and `headers` (`{name, value}`, names lower case), then its parts as the page endpoint's answer
  arrives (`read/1`: the first part, read before the page was given, then each part of the answer, back in the page's
  charset). A page that went to no call (no island, a failure) is one part. An answer that breaks off after its first
  part: one warning, then `{:error, reason, page}` from `read/1` (the response is to be aborted).
  """

  require Logger

  alias Mariner.PipedAnswer

  defstruct status: 200, headers: [], first: "", answer: nil, recoder: nil

  @type t :: %__MODULE__{status: 200 | 302, headers: [{String.t(), String.t()}]}

  @doc "The page endpoint streams the answer (it has no length): each part is to go out as it comes"
  def streamed?(%__MODULE__{answer: %PipedAnswer{length: nil}}), do: true
  def streamed?(%__MODULE__{}), do: false

  @doc "The page went to the page endpoint and its answer is the page"
  def piped?(%__MODULE__{answer: answer}), do: answer != nil

  @doc "The next part: `{:ok, part, page}`, `{:done, page}`, or `{:error, reason, page}` when the answer broke off"
  def read(%__MODULE__{first: first} = page) when first != nil, do: {:ok, first, %{page | first: nil}}
  def read(%__MODULE__{answer: nil} = page), do: {:done, page}

  def read(%__MODULE__{answer: answer} = page) do
    case PipedAnswer.read(answer) do
      {:ok, part, answer} ->
        {part, recoder} = Mariner.Pages.recode(page.recoder, part, false)
        {:ok, part, %{page | answer: answer, recoder: recoder}}

      {:done, answer} ->
        # A character the answer left unfinished
        case Mariner.Pages.recode(page.recoder, "", true) do
          {"", _} -> {:done, %{page | answer: answer}}
          {part, recoder} -> {:ok, part, %{page | answer: answer, recoder: recoder}}
        end

      {:error, reason, answer} ->
        Logger.warning("Mariner: the page endpoint's answer broke off, the page is cut short: " <> reason)
        {:error, reason, %{page | answer: answer}}
    end
  end

  @doc "Every part joined: `{:ok, page}`, or `{:broken, page as far as it came}` when the answer broke off"
  def read_all(%__MODULE__{} = page, parts \\ []) do
    case read(page) do
      {:ok, part, page} -> read_all(page, [parts | part])
      {:done, _page} -> {:ok, IO.iodata_to_binary(parts)}
      {:error, _reason, _page} -> {:broken, IO.iodata_to_binary(parts)}
    end
  end

  @doc "Ends the call: the answer's connection closed when it was not read to its end"
  def close(%__MODULE__{answer: nil} = page), do: page
  def close(%__MODULE__{answer: answer} = page), do: %{page | answer: PipedAnswer.close(answer)}
end

defmodule Mariner.Pages do
  @moduledoc """
  The page endpoint's side in the backend, over Plug-style header lists (`{name, value}`, names lower case): `pipe/5`
  takes a page's bytes and its response headers and gives the page as it goes to the visitor (`Mariner.PipedPage`),
  its `ssr` islands rendered (streamed as it arrives when Mariner streams it), or as it was with those islands left to
  the browser; `render/5` the same read whole. Neither raises.

  The call takes the page endpoint's form `config.form` names: the pipe (`:pipe`, the default) or the JSON form
  (`:json`: the page in a JSON object, the answer one, applied whole; buffered only).
  """

  require Logger

  alias Mariner.{Config, PageAnswer, PageCall, PageClient, PipedAnswer, PipedPage}

  # The response header telling Mariner in front the page base
  @base_header "mariner-base"
  # The response header telling Mariner in front to answer an island's redirect as the page's
  @redirects_header "mariner-island-redirects"
  # The page headers the answer depends on
  @page_headers ~w(cache-control content-security-policy vary)
  # The answer's islands left to the browser (JSON, `[{ app, id?, error }]`)
  @island_errors_header "mariner-island-errors"
  # Where an island redirected while it rendered (a buffered answer's)
  @island_redirect_header "mariner-island-redirect"
  # The page's headers a redirect in its place does not carry: they say what the body is
  @body_headers ~w(content-disposition content-encoding content-language content-length content-type etag last-modified)
  # The island helper's exact form, which the failure path turns into a client-only island
  @ssr_form "<mariner-island ssr "
  @client_form "<mariner-island "

  @doc "Every value of a header joined with `, ` (nil when there is none); the name in any case"
  def header(headers, name) do
    case for({key, value} <- headers, String.downcase(key) == name, do: value) do
      [] -> nil
      values -> Enum.join(values, ", ")
    end
  end

  @doc "The headers without `name`, then `name` set to `value`"
  def put(headers, name, value), do: delete(headers, name) ++ [{name, value}]

  @doc false
  def delete(headers, name), do: Enum.reject(headers, fn {key, _} -> String.downcase(key) == name end)

  @doc "An HTML page (or a response of no type), not a download"
  def html?(headers) do
    type = (header(headers, "content-type") || "") |> String.trim() |> String.downcase()
    disposition = (header(headers, "content-disposition") || "") |> String.trim() |> String.downcase()
    not String.starts_with?(disposition, "attachment") and (type == "" or String.starts_with?(type, "text/html"))
  end

  @doc """
  A response the plug renders: a `200` HTML page to a request that is not `HEAD`, not compressed, not a file (a
  response with `Accept-Ranges`)
  """
  def page?(method, status, headers) do
    String.upcase(to_string(method)) != "HEAD" and status == 200 and html?(headers) and
      trimmed_lower(header(headers, "content-encoding")) in ["", "identity"] and
      trimmed_lower(header(headers, "accept-ranges")) in ["", "none"]
  end

  @doc "The page holds an island (`<mariner-island`, in any case): it goes to the page endpoint"
  def islands?(body), do: Regex.match?(~r/<mariner-island/i, body)

  defp trimmed_lower(nil), do: ""
  defp trimmed_lower(value), do: value |> String.trim() |> String.downcase()

  @doc "Mariner is in front (the request's `Mariner-Proxy` header, or `MARINER_PROXY`): it renders the page"
  def proxied?(%Config{} = config, request_headers) do
    config.proxy or String.trim(header(request_headers, "mariner-proxy") || "") != ""
  end

  @doc """
  Proxy mode: `Mariner-Base` on an HTML response, when configured, and `Mariner-Island-Redirects` with
  `island_redirects`, unless it has them
  """
  def for_proxy(%Config{} = config, headers) do
    if html?(headers) do
      added = [{@base_header, config.base}, {@redirects_header, if(config.island_redirects, do: "1", else: "")}]
      headers ++ for({name, value} <- added, value != "", header(headers, name) == nil, do: {name, value})
    else
      headers
    end
  end

  @doc """
  The page through the page endpoint's pipe, its answer's first part read (the timeout runs until the answer's first
  byte): the headers with the answer's `cache-control` (in place of the page's), its `vary` names added, its cookies
  after the page's own, its `x-accel-buffering`, its `content-length` when it has one and the page is UTF-8 (else
  none); the islands it left to the browser one warning. On any failure before the answer's first part, the page as it
  was with every `<mariner-island ssr ` a client-only island, and one warning. A page without `<mariner-island` goes as
  it is, no call made. `url` is the visitor's URL, `request_headers` their headers. The JSON form: the page whole, one
  part.

  With `island_redirects`, a page whose island redirected while it rendered is a `302` to where it went instead (the
  page's `status`): no body, `cache-control: no-store`, the page's other headers and cookies and the answer's cookies
  (buffered answers only).
  """
  def pipe(%Config{} = config, body, headers, url, request_headers) do
    if islands?(body) do
      answered =
        if config.form == :json,
          do: posted(config, body, headers, url, request_headers),
          else: opened(config, body, headers, url, request_headers)

      case answered do
        {:ok, page} -> page
        {:error, reason} -> failed(body, headers, reason)
      end
    else
      %PipedPage{headers: headers, first: body}
    end
  rescue
    # never take the page down
    error -> failed(body, headers, Exception.message(error))
  end

  @doc """
  `{page, headers}`: the page read whole. The pipe: `pipe/5` read whole, its `content-length` set when the page went
  through a call; an answer that broke off gives the page as far as it came. The JSON form: the page with its `ssr`
  islands rendered, the headers with the answer's `cache-control`, its `vary` names, its cookies (after the page's own)
  and a `content-length` updated when there was one; on any failure the page as it was with every
  `<mariner-island ssr ` a client-only island, and one warning. It never raises. `island_redirects` does not apply
  (there is no status to give): it gives the page.
  """
  def render(%Config{} = config, body, headers, url, request_headers) do
    page = pipe(%{config | island_redirects: false}, body, headers, url, request_headers)

    whole =
      try do
        page |> PipedPage.read_all() |> elem(1)
      rescue
        _ -> ""
      end

    if PipedPage.piped?(page),
      do: {whole, put(page.headers, "content-length", Integer.to_string(byte_size(whole)))},
      else: {whole, page.headers}
  end

  # The page's charset, from its Content-Type (none: UTF-8)
  defp charset(headers) do
    case Regex.run(~r/charset\s*=\s*"?([^\s;"]+)/i, header(headers, "content-type") || "") do
      [_, charset] -> String.downcase(charset)
      nil -> "utf-8"
    end
  end

  defp page_headers(headers),
    do: for(name <- @page_headers, value = header(headers, name), into: %{}, do: {name, value})

  defp opened(config, body, headers, url, request_headers) do
    with {:ok, page, limit} <- utf8_page(body, charset(headers)),
         {:ok, base} <- base(config),
         call = %PageCall{
           page: page,
           url: url,
           headers: Config.forwarded(config, request_headers),
           page_headers: page_headers(headers),
           base: base,
           stream: config.stream
         },
         {:ok, answer} <- PageClient.pipe(config, call),
         nil <- redirected(config, answer, headers),
         {:ok, first, answer} <- first_part(answer) do
      recoder = if limit, do: {limit, ""}
      {first, recoder} = recode(recoder, first, false)
      {:ok, %PipedPage{headers: applied(answer, headers, limit == nil), first: first, answer: answer, recoder: recoder}}
    end
  end

  # The JSON form's call: the answer's page back in the page's charset, its headers on the page's
  defp posted(config, body, headers, url, request_headers) do
    with {:ok, html, limit} <- utf8_page(body, charset(headers)),
         {:ok, payload} <- payload(config, html, headers, url, request_headers),
         {:ok, answer} <- PageClient.post(config, payload),
         nil <- redirected(config, answer, headers) do
      {page, _recoder} = recode(if(limit, do: {limit, ""}), answer.html, true)
      headers = if answer.cache_control, do: put(headers, "cache-control", answer.cache_control), else: headers

      headers =
        if answer.vary in [nil, ""],
          do: headers,
          else: put(headers, "vary", merged_vary(header(headers, "vary"), answer.vary))

      headers = headers ++ Enum.map(answer.cookies, &{"set-cookie", &1})

      headers =
        if header(headers, "content-length"),
          do: put(headers, "content-length", Integer.to_string(byte_size(page))),
          else: headers

      case for island <- answer.islands, is_binary(island["error"]) and island["error"] != "", do: described(island) do
        [] -> :ok
        left -> Logger.warning("Mariner: islands left to the browser: " <> Enum.join(left, "; "))
      end

      {:ok, %PipedPage{headers: headers, first: page}}
    end
  end

  # With `island_redirects`, an island's redirect in place of the page: `{:ok, page}`, nil when there is none
  defp redirected(%Config{island_redirects: false}, _answer, _headers), do: nil

  defp redirected(_config, %PipedAnswer{} = answer, headers) do
    case header(answer.headers, @island_redirect_header) do
      location when location in [nil, ""] ->
        nil

      location ->
        # The page read to its end and left: the connection is kept for the next call
        drained(answer)
        redirect_to(headers, location, for({"set-cookie", cookie} <- answer.headers, do: cookie))
    end
  end

  defp redirected(_config, %PageAnswer{redirect: location}, _headers) when location in [nil, ""], do: nil
  defp redirected(_config, %PageAnswer{} = answer, headers), do: redirect_to(headers, answer.redirect, answer.cookies)

  # The redirect in the page's place: where to, never stored, the page's headers without what says what the body is
  defp redirect_to(headers, location, cookies) do
    headers = @body_headers |> Enum.reduce(headers, &delete(&2, &1)) |> put("location", location)
    headers = put(headers, "cache-control", "no-store") ++ Enum.map(cookies, &{"set-cookie", &1})
    {:ok, %PipedPage{status: 302, headers: headers}}
  end

  defp drained(answer) do
    case PipedAnswer.read(answer) do
      {:ok, _part, answer} -> drained(answer)
      _ended -> :ok
    end
  end

  # The JSON form's request body: `html`, `request` (the visitor's URL and forwarded headers), `headers` (the page's own
  # the answer depends on), `base`
  defp payload(config, html, headers, url, request_headers) do
    page_headers = page_headers(headers)
    payload = %{html: html, request: %{url: url, headers: Config.forwarded(config, request_headers)}}
    payload = if page_headers == %{}, do: payload, else: Map.put(payload, :headers, page_headers)

    case base(config) do
      {:ok, ""} -> {:ok, payload}
      {:ok, base} -> {:ok, Map.put(payload, :base, base)}
      error -> error
    end
  end

  defp base(%Config{base: ""}), do: {:ok, ""}

  defp base(%Config{base: base}) do
    if String.starts_with?(base, "/") and not String.starts_with?(base, "//"),
      do: {:ok, base},
      else: {:error, "MARINER_BASE is not a path starting with /: " <> base}
  end

  # Nothing goes to the visitor before the answer's first part: an answer that ends before it is a failure too
  defp first_part(answer) do
    case PipedAnswer.read(answer) do
      {:ok, part, answer} -> {:ok, part, answer}
      {:done, _answer} -> {:error, "the answer is empty"}
      {:error, reason, _answer} -> {:error, "the answer broke off before its first byte (#{reason})"}
    end
  end

  # The answer's headers on the page's
  defp applied(answer, headers, same_length) do
    headers = delete(headers, "content-length")

    headers =
      case header(answer.headers, "cache-control") do
        value when value in [nil, ""] -> headers
        value -> put(headers, "cache-control", value)
      end

    headers =
      case header(answer.headers, "vary") do
        value when value in [nil, ""] -> headers
        value -> put(headers, "vary", merged_vary(header(headers, "vary"), value))
      end

    headers = headers ++ for({"set-cookie", cookie} <- answer.headers, do: {"set-cookie", cookie})

    headers =
      case header(answer.headers, "x-accel-buffering") do
        value when value in [nil, ""] -> headers
        value -> put(headers, "x-accel-buffering", value)
      end

    headers =
      if answer.length && same_length,
        do: headers ++ [{"content-length", Integer.to_string(answer.length)}],
        else: headers

    case header(answer.headers, @island_errors_header) do
      report when report in [nil, ""] -> :ok
      report -> Logger.warning("Mariner: islands left to the browser: " <> island_errors(report))
    end

    headers
  end

  defp failed(body, headers, reason) do
    Logger.warning("Mariner: the page endpoint failed, the page's islands render in the browser: " <> reason)
    {body, headers} = without_ssr(body, headers)
    %PipedPage{headers: headers, first: body}
  end

  @doc """
  The islands of `Mariner-Island-Errors`, `app (id): error; …` (the header as it came when it is not that JSON)
  """
  def island_errors(report) do
    case JSON.decode(report) do
      {:ok, islands} when is_list(islands) ->
        islands |> Enum.filter(&is_map/1) |> Enum.map_join("; ", &described/1)

      _ ->
        report
    end
  end

  defp described(island) do
    name = to_string(island["app"])
    name = if is_binary(island["id"]) and island["id"] != "", do: "#{name} (#{island["id"]})", else: name
    "#{name}: #{island["error"]}"
  end

  @doc "Every `<mariner-island ssr ` turned into `<mariner-island `: those islands mount in the browser"
  def without_ssr(body, headers) do
    if String.contains?(body, @ssr_form) do
      body = String.replace(body, @ssr_form, @client_form)

      headers =
        if header(headers, "content-length"),
          do: put(headers, "content-length", Integer.to_string(byte_size(body))),
          else: headers

      {body, headers}
    else
      {body, headers}
    end
  end

  @doc "The page's `Vary` with the answer's names added (once each, in any case; `*` stays `*`)"
  def merged_vary(current, vary) do
    names = split(current)

    if "*" in names do
      current
    else
      {names, _known} =
        Enum.reduce(split(vary), {names, MapSet.new(names, &String.downcase/1)}, fn name, {names, known} ->
          if MapSet.member?(known, String.downcase(name)),
            do: {names, known},
            else: {names ++ [name], MapSet.put(known, String.downcase(name))}
        end)

      Enum.join(names, ", ")
    end
  end

  defp split(nil), do: []
  defp split(value), do: value |> String.split(",") |> Enum.map(&String.trim/1) |> Enum.reject(&(&1 == ""))

  # The page in UTF-8, as the page endpoint takes it, and the largest character of its charset (nil: UTF-8 itself):
  # UTF-8 as it is, US-ASCII checked, ISO-8859-1 converted; Erlang reads no other charset
  defp utf8_page(body, charset) when charset in ~w(utf-8 utf8) do
    if String.valid?(body), do: {:ok, body, nil}, else: {:error, "the page is not #{charset} text"}
  end

  defp utf8_page(body, charset) when charset in ~w(us-ascii ascii) do
    if String.valid?(body), do: {:ok, body, 0x7F}, else: {:error, "the page is not #{charset} text"}
  end

  defp utf8_page(body, charset) when charset in ~w(iso-8859-1 latin1 l1 iso_8859-1) do
    {:ok, :unicode.characters_to_binary(body, :latin1, :utf8), 0xFF}
  end

  defp utf8_page(_body, charset),
    do: {:error, "the page's charset #{charset} is not one Mariner reads (UTF-8, ISO-8859-1)"}

  @doc false
  # The answer's UTF-8 back in the page's charset, part by part: `recoder` is `{limit, carry}` (nil: UTF-8 itself), the
  # characters past `limit` as references, a character split between two parts carried to the next, one left
  # unfinished at the end (`final`) U+FFFD's reference, a byte that is no UTF-8 too
  def recode(nil, part, _final), do: {part, nil}

  def recode({limit, carry}, part, final) do
    {out, carry} = latin(carry <> part, limit, [])
    out = if final and carry != "", do: [out | "&#65533;"], else: out
    {IO.iodata_to_binary(out), {limit, if(final, do: "", else: carry)}}
  end

  defp latin(text, limit, out) do
    case :unicode.characters_to_list(text, :utf8) do
      characters when is_list(characters) ->
        {[out | written(characters, limit)], ""}

      {:incomplete, characters, rest} ->
        {[out | written(characters, limit)], rest}

      {:error, characters, <<_byte, rest::binary>>} ->
        latin(rest, limit, [out, written(characters, limit) | "&#65533;"])
    end
  end

  defp written(characters, limit) do
    for character <- characters, into: <<>> do
      if character <= limit, do: <<character>>, else: "&##{character};"
    end
  end
end

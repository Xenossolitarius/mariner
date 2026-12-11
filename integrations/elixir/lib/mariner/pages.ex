defmodule Mariner.Pages do
  @moduledoc """
  The page endpoint's side in the backend: `render/5` takes a page's bytes and its response headers (Plug's
  `resp_headers`: `{name, value}` pairs, names lower case) and gives them back, its `ssr` islands rendered, or as they
  were with those islands left to the browser. It never raises.
  """

  require Logger

  alias Mariner.{Config, PageClient}

  # The response header telling Mariner in front the page base
  @base_header "mariner-base"
  # The page headers the answer depends on
  @page_headers ~w(cache-control content-security-policy vary)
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

  defp delete(headers, name), do: Enum.reject(headers, fn {key, _} -> String.downcase(key) == name end)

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

  defp trimmed_lower(nil), do: ""
  defp trimmed_lower(value), do: value |> String.trim() |> String.downcase()

  @doc "Mariner is in front (the request's `Mariner-Proxy` header, or `MARINER_PROXY`): it renders the page"
  def proxied?(%Config{} = config, request_headers) do
    config.proxy or String.trim(header(request_headers, "mariner-proxy") || "") != ""
  end

  @doc "Proxy mode: `Mariner-Base` on an HTML response, when configured, unless it has one"
  def for_proxy(%Config{} = config, headers) do
    if config.base != "" and html?(headers) and header(headers, @base_header) == nil,
      do: headers ++ [{@base_header, config.base}],
      else: headers
  end

  @doc """
  `{page, headers}`: the page with its `ssr` islands rendered, the headers with the answer's `cache-control`, its
  `vary` names, its cookies (after the page's own) and a `content-length` updated when there was one. On any failure
  the page as it was with every `<mariner-island ssr ` a client-only island, and one warning. `url` is the visitor's
  URL, `request_headers` their headers.
  """
  def render(%Config{} = config, body, headers, url, request_headers) do
    if Regex.match?(~r/<mariner-island/i, body) do
      case rendered(config, body, headers, url, request_headers) do
        {:ok, page, headers} ->
          {page, headers}

        {:error, reason} ->
          Logger.warning("Mariner: the page endpoint failed, the page's islands render in the browser: " <> reason)
          without_ssr(body, headers)
      end
    else
      {body, headers}
    end
  rescue
    # never take the page down
    error ->
      Logger.warning(
        "Mariner: the page endpoint failed, the page's islands render in the browser: " <> Exception.message(error)
      )

      without_ssr(body, headers)
  end

  defp rendered(config, body, headers, url, request_headers) do
    charset =
      case Regex.run(~r/charset\s*=\s*"?([^\s;"]+)/i, header(headers, "content-type") || "") do
        [_, charset] -> String.downcase(charset)
        nil -> "utf-8"
      end

    with {:ok, html} <- decoded(body, charset),
         {:ok, payload} <- payload(config, html, headers, url, request_headers),
         {:ok, answer} <- PageClient.post(config, payload) do
      page = encoded(answer.html, charset)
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

      {:ok, page, headers}
    end
  end

  defp payload(config, html, headers, url, request_headers) do
    page_headers = for name <- @page_headers, value = header(headers, name), into: %{}, do: {name, value}
    payload = %{html: html, request: %{url: url, headers: Config.forwarded(config, request_headers)}}
    payload = if page_headers == %{}, do: payload, else: Map.put(payload, :headers, page_headers)

    cond do
      config.base == "" ->
        {:ok, payload}

      String.starts_with?(config.base, "/") and not String.starts_with?(config.base, "//") ->
        {:ok, Map.put(payload, :base, config.base)}

      true ->
        {:error, "MARINER_BASE is not a path starting with /: " <> config.base}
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

  # The page's text: UTF-8 (or US-ASCII) and ISO-8859-1
  defp decoded(body, charset) when charset in ~w(utf-8 utf8 us-ascii ascii) do
    if String.valid?(body), do: {:ok, body}, else: {:error, "the page is not #{charset} text"}
  end

  defp decoded(body, charset) when charset in ~w(iso-8859-1 latin1 l1 iso_8859-1) do
    {:ok, :unicode.characters_to_binary(body, :latin1, :utf8)}
  end

  defp decoded(_body, charset),
    do: {:error, "the page's charset #{charset} is not one Mariner reads (UTF-8, ISO-8859-1)"}

  # The answer in the page's charset, the characters it lacks as character references
  defp encoded(html, charset) do
    limit =
      cond do
        charset in ~w(us-ascii ascii) -> 0x7F
        charset in ~w(iso-8859-1 latin1 l1 iso_8859-1) -> 0xFF
        true -> nil
      end

    if limit,
      do:
        for(<<codepoint::utf8 <- html>>,
          into: <<>>,
          do: if(codepoint <= limit, do: <<codepoint>>, else: "&##{codepoint};")
        ),
      else: html
  end
end

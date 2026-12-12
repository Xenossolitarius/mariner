if Code.ensure_loaded?(Plug) do
  defmodule Mariner.Plug.Adapter do
    @moduledoc false
    # Mariner.Plug's adapter in front of the server's while the app runs: a page holding islands sent whole
    # (send_resp) is held for the plug, everything else goes to the server's adapter as it is

    @behaviour Plug.Conn.Adapter

    alias Mariner.Pages

    defstruct [:adapter, :payload, :method, held: nil]

    @impl true
    def send_resp(%__MODULE__{held: nil} = held, status, headers, body) do
      if Pages.page?(held.method, status, headers) and Pages.islands?(IO.iodata_to_binary(body)) do
        {:ok, nil, %{held | held: {status, headers, body}}}
      else
        sent(held, held.adapter.send_resp(held.payload, status, headers, body))
      end
    end

    def send_resp(held, status, headers, body),
      do: sent(held, held.adapter.send_resp(held.payload, status, headers, body))

    @impl true
    def send_file(held, status, headers, path, offset, length),
      do: sent(held, held.adapter.send_file(held.payload, status, headers, path, offset, length))

    @impl true
    def send_chunked(held, status, headers), do: sent(held, held.adapter.send_chunked(held.payload, status, headers))

    @impl true
    def chunk(held, body) do
      case held.adapter.chunk(held.payload, body) do
        {:ok, sent, payload} -> {:ok, sent, %{held | payload: payload}}
        other -> other
      end
    end

    @impl true
    def read_req_body(held, options) do
      case held.adapter.read_req_body(held.payload, options) do
        {more, data, payload} when more in [:ok, :more] -> {more, data, %{held | payload: payload}}
        other -> other
      end
    end

    @impl true
    def inform(held, status, headers) do
      case held.adapter.inform(held.payload, status, headers) do
        {:ok, payload} -> {:ok, %{held | payload: payload}}
        other -> other
      end
    end

    @impl true
    def upgrade(held, protocol, options) do
      case held.adapter.upgrade(held.payload, protocol, options) do
        {:ok, payload} -> {:ok, %{held | payload: payload}}
        other -> other
      end
    end

    @impl true
    def push(held, path, headers), do: held.adapter.push(held.payload, path, headers)

    @impl true
    def get_peer_data(held), do: held.adapter.get_peer_data(held.payload)

    @impl true
    def get_http_protocol(held), do: held.adapter.get_http_protocol(held.payload)

    @impl true
    def get_sock_data(held), do: held.adapter.get_sock_data(held.payload)

    @impl true
    def get_ssl_data(held), do: held.adapter.get_ssl_data(held.payload)

    defp sent(held, {:ok, body, payload}), do: {:ok, body, %{held | payload: payload}}
  end

  defmodule Mariner.Plug do
    @moduledoc """
    Renders a page's `ssr` islands through Mariner's page endpoint, its answer going to the browser as it arrives.

    `use Mariner.Plug` in a Phoenix endpoint (after `use Phoenix.Endpoint`), a `Plug.Router` or any `Plug.Builder`
    module wraps its `call/2`: the response is taken while the app makes it, so the page endpoint's answer can be
    streamed to the browser (a `before_send` callback cannot: it must give the page back whole before it is sent).

        defmodule MyAppWeb.Endpoint do
          use Phoenix.Endpoint, otp_app: :my_app
          use Mariner.Plug
          # …
        end

    A `200` HTML response sent whole (`send_resp`) to a request that is not `HEAD` and holding `<mariner-island` is
    held, piped through the endpoint and the answer sent: whole with its `Content-Length` when Mariner sends it whole
    (buffered), else chunked, each part as it comes (`MARINER_STREAM`). A chunked response (`send_chunked`), a file
    (`send_file`, `Accept-Ranges`), another status or type, `HEAD` and a WebSocket upgrade pass as they are. An answer
    that breaks off after its first part ends the response with a `Mariner.PageEndpointError` raised once what came went
    out, so the server leaves it incomplete. In proxy mode it only adds `Mariner-Base` (and `Mariner-Island-Redirects`).

    With `island_redirects: true` (`MARINER_ISLAND_REDIRECTS`), a page whose island redirected while it rendered is a
    `302` to where it went, in place of the page (buffered only).

    With the page endpoint's JSON form (`form: :json`, `MARINER_PAGE_FORM=json`) the answer is read whole and the page
    sent whole, buffered.

    The options (`use Mariner.Plug, base: "/shop"`) are `Mariner.Config`'s fields, over `config :mariner_fe` and the
    environment, read on each request. `wrap/3` does the same around any function of a conn.

    `plug Mariner.Plug` (the package's first form) still works, through a `before_send` callback: the answer is read
    whole before the page goes out (a streamed one too), and one that breaks off raises before anything was sent.
    """

    @behaviour Plug

    alias Mariner.{Config, Pages, PipedPage}

    defmacro __using__(options) do
      quote do
        @mariner_plug unquote(options)
        @before_compile Mariner.Plug
      end
    end

    @doc false
    defmacro __before_compile__(_env) do
      quote do
        defoverridable call: 2

        def call(conn, opts), do: Mariner.Plug.wrap(conn, @mariner_plug, fn conn -> super(conn, opts) end)
      end
    end

    @doc """
    Runs `next` (the app, a function of the conn) with the page's islands rendered: a page it sends whole is held, then
    piped through the page endpoint and sent as the answer arrives
    """
    def wrap(%Plug.Conn{} = conn, options, next) when is_function(next, 1) do
      config = Config.load(options)

      cond do
        Pages.proxied?(config, conn.req_headers) ->
          conn
          |> Plug.Conn.register_before_send(&%{&1 | resp_headers: Pages.for_proxy(config, &1.resp_headers)})
          |> next.()

        conn.method == "HEAD" or Plug.Conn.get_req_header(conn, "upgrade") != [] ->
          next.(conn)

        true ->
          held(conn, config, next)
      end
    end

    # The app runs on an adapter of Mariner's in front of the server's (Mariner.Plug.Adapter), which holds the page
    defp held(conn, config, next) do
      {adapter, payload} = conn.adapter
      held = %Mariner.Plug.Adapter{adapter: adapter, payload: payload, method: conn.method}

      conn =
        try do
          next.(%{conn | adapter: {Mariner.Plug.Adapter, held}})
        catch
          kind, %Plug.Conn.WrapperError{conn: failed} = reason ->
            :erlang.raise(kind, %{reason | conn: unheld(failed)}, __STACKTRACE__)
        end

      case conn.adapter do
        {Mariner.Plug.Adapter, %{held: {_status, headers, body}}} -> conn |> unheld() |> sent(config, headers, body)
        _ -> unheld(conn)
      end
    end

    defp unheld(%Plug.Conn{adapter: {Mariner.Plug.Adapter, held}} = conn),
      do: %{conn | adapter: {held.adapter, held.payload}}

    defp unheld(conn), do: conn

    # The held page through the page endpoint, to the server's adapter
    defp sent(conn, config, headers, body) do
      page =
        Pages.pipe(
          config,
          IO.iodata_to_binary(body),
          headers,
          Plug.Conn.request_url(conn),
          conn.req_headers
        )

      conn = %{conn | status: page.status, state: :unset}

      if PipedPage.streamed?(page) do
        streamed(conn, page)
      else
        # Whole: a page that went to no call, or Mariner's buffered answer (it arrives whole), with its Content-Length
        case PipedPage.read_all(page) do
          {:ok, whole} ->
            {adapter, payload} = conn.adapter
            {:ok, sent, payload} = adapter.send_resp(payload, page.status, page.headers, whole)
            %{conn | adapter: {adapter, payload}, resp_headers: page.headers, resp_body: sent, state: :sent}

          {:broken, part} ->
            # What came goes out, then the response is aborted
            conn = chunked(conn, page)
            _ = Plug.Conn.chunk(conn, part)
            broke_off()
        end
      end
    end

    defp streamed(conn, page), do: conn |> chunked(page) |> copy(page)

    defp chunked(conn, page) do
      headers = Pages.delete(page.headers, "content-length")
      {adapter, payload} = conn.adapter
      {:ok, sent, payload} = adapter.send_chunked(payload, 200, headers)
      %{conn | adapter: {adapter, payload}, resp_headers: headers, resp_body: sent, state: :chunked}
    end

    # Each part as it comes; the visitor gone ends the call
    defp copy(conn, page) do
      case PipedPage.read(page) do
        {:ok, part, page} ->
          case Plug.Conn.chunk(conn, part) do
            {:ok, conn} ->
              copy(conn, page)

            {:error, _gone} ->
              PipedPage.close(page)
              conn
          end

        {:done, _page} ->
          conn

        {:error, _reason, _page} ->
          broke_off()
      end
    end

    # The warning was logged as it broke off
    defp broke_off do
      raise Mariner.PageEndpointError, "the page endpoint's answer broke off: the response is aborted"
    end

    @impl true
    def init(options), do: options

    @doc """
    `plug Mariner.Plug`: a `before_send` callback; a page's answer read whole before it goes out (see the module's doc)
    """
    @impl true
    def call(conn, options) do
      config = Config.load(options)
      method = conn.method

      if Pages.proxied?(config, conn.req_headers) do
        Plug.Conn.register_before_send(conn, fn conn ->
          %{conn | resp_headers: Pages.for_proxy(config, conn.resp_headers)}
        end)
      else
        Plug.Conn.register_before_send(conn, &whole(&1, config, method))
      end
    end

    defp whole(%Plug.Conn{state: :set, resp_body: body} = conn, config, method) when not is_nil(body) do
      body = IO.iodata_to_binary(body)

      if Pages.page?(method, conn.status, conn.resp_headers) and Pages.islands?(body) do
        page = Pages.pipe(config, body, conn.resp_headers, Plug.Conn.request_url(conn), conn.req_headers)

        case PipedPage.read_all(page) do
          {:ok, whole} ->
            headers =
              if PipedPage.piped?(page),
                do: Pages.put(page.headers, "content-length", Integer.to_string(byte_size(whole))),
                else: page.headers

            %{conn | status: page.status, resp_body: whole, resp_headers: headers}

          {:broken, _part} ->
            broke_off()
        end
      else
        conn
      end
    end

    defp whole(conn, _config, _method), do: conn
  end
end

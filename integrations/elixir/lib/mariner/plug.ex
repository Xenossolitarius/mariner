if Code.ensure_loaded?(Plug) do
  defmodule Mariner.Plug do
    @moduledoc """
    The plug: renders a page's `ssr` islands through Mariner's page endpoint.

    It registers a `before_send` callback. A `200` HTML response sent whole (`send_resp`) is sent to the endpoint and
    the answer goes to the browser; a chunked response (`send_chunked`), a file (`send_file`, `Accept-Ranges`) and
    `HEAD` pass as they are. In proxy mode it only adds `Mariner-Base`. In a Phoenix endpoint put it after
    `Plug.Static` and before `Plug.Head` (which makes `HEAD` a `GET`):

        plug Mariner.Plug

    The options are `Mariner.Config`'s fields (`base: "/shop"`), over `config :mariner_fe` and the environment, read on
    each request.
    """

    @behaviour Plug

    alias Mariner.{Config, Pages}

    @impl true
    def init(options), do: options

    @impl true
    def call(conn, options) do
      config = Config.load(options)
      method = conn.method

      if Pages.proxied?(config, conn.req_headers) do
        Plug.Conn.register_before_send(conn, fn conn ->
          %{conn | resp_headers: Pages.for_proxy(config, conn.resp_headers)}
        end)
      else
        Plug.Conn.register_before_send(conn, &rendered(&1, config, method))
      end
    end

    defp rendered(%Plug.Conn{state: :set, resp_body: body} = conn, config, method) when not is_nil(body) do
      if Pages.page?(method, conn.status, conn.resp_headers) do
        {page, headers} =
          Pages.render(
            config,
            IO.iodata_to_binary(body),
            conn.resp_headers,
            Plug.Conn.request_url(conn),
            conn.req_headers
          )

        %{conn | resp_body: page, resp_headers: headers}
      else
        conn
      end
    end

    defp rendered(conn, _config, _method), do: conn
  end
end

defmodule Mariner.Application do
  @moduledoc false
  # The page endpoint's connections: Finch's HTTP/1 pool (`Mariner.Finch`), one per Mariner origin, started on the first
  # call. A connection idle 4 s is not used again (Node, `sail serve` and `sail dev`, closes one after 5); IPv6 first,
  # then IPv4 (Node listens on `::1` alone for `localhost` on macOS and many Linux systems); `https` verified against
  # the system's certificates (Mint's default). At most 256 calls at once to one origin, the others waiting for a
  # connection within their timeout.
  #
  # Over a Unix domain socket (`MARINER_RENDER_SOCKET`): `Mariner.SocketFinch`, one pool per socket path (Finch keys it
  # `{:http, {:local, path}, 0, :default}`), started on its first call, the same size and idle time, without `inet6`
  # (`:gen_tcp` refuses it with a `{:local, path}` address): never a connection of a TCP origin's pool. Its connections'
  # receive and send buffers (`MARINER_RENDER_SOCKET_BUFFER`, `socket_buffer:`; 128 KiB by default) are raised where the
  # system's are smaller: Mint hands `transport_opts` to `:gen_tcp.connect`, which sets `recbuf`/`sndbuf` on the new
  # socket before it connects (a kept connection keeps them: nothing per call). Once connected, Mint sets gen_tcp's
  # user-level `buffer` to the largest of `buffer`, `recbuf` and `sndbuf`, so each read takes up to 128 KiB where it took
  # 9 KiB (gen_tcp's 9216 over macOS's 8 KiB). The setting is read here, once: the pools are started with it.

  use Application

  require Logger

  alias Mariner.Config

  # Set once a failure to read or raise the buffers was warned about: one warning per VM
  @buffers_warned {__MODULE__, :socket_buffers_warned}

  @impl true
  def start(_type, _args) do
    pool = [size: 256, conn_max_idle_time: 4_000]
    tcp = pool ++ [conn_opts: [transport_opts: [inet6: true]]]
    socket = pool ++ [conn_opts: [transport_opts: socket_options(socket_buffer())]]

    Supervisor.start_link(
      [
        {Finch, name: Mariner.Finch, pools: %{default: tcp}},
        {Finch, name: Mariner.SocketFinch, pools: %{default: socket}}
      ],
      strategy: :one_for_one,
      name: Mariner.Supervisor
    )
  end

  @doc false
  # The socket connections' buffer setting as the pools start: `MARINER_RENDER_SOCKET_BUFFER`, then
  # `config :mariner_fe, socket_buffer:` (an invalid one: one warning, the default)
  def socket_buffer do
    Config.from_env(%{"MARINER_RENDER_SOCKET_BUFFER" => System.get_env("MARINER_RENDER_SOCKET_BUFFER")})
    |> Config.merge(Keyword.take(Application.get_all_env(:mariner_fe), [:socket_buffer]))
    |> Map.fetch!(:socket_buffer)
  end

  @doc false
  # The socket pool's transport options for a buffer setting: `recbuf:` and `sndbuf:` at its size, each only where a
  # Unix stream socket's own is smaller (read from a probe socket, opened and closed here, on which the size is set to
  # check the system takes it: Linux's defaults, about 208 KiB, stay); none for `:off`. A buffer that cannot be read or
  # raised is left as the system has it, with one warning: a connection never fails for it.
  def socket_options(:off), do: []
  def socket_options(nil), do: socket_options(Config.default_socket_buffer())

  def socket_options(size) when is_integer(size) do
    {options, failures} = probed(size)
    if failures != [], do: buffers_warning(size, failures)
    options
  end

  defp probed(size) do
    case :socket.open(:local, :stream, :default) do
      {:ok, probe} ->
        try do
          for {option, name} <- [recbuf: :rcvbuf, sndbuf: :sndbuf], reduce: {[], []} do
            {options, failures} ->
              case raised(probe, name, size) do
                :raised -> {options ++ [{option, size}], failures}
                :kept -> {options, failures}
                {:error, reason} -> {options, failures ++ [{name, reason}]}
              end
          end
        after
          :socket.close(probe)
        end

      {:error, reason} ->
        {[], [{:socket, reason}]}
    end
  rescue
    error -> {[], [{:socket, error}]}
  catch
    kind, reason -> {[], [{:socket, {kind, reason}}]}
  end

  # SO_RCVBUF or SO_SNDBUF: left as it is when the system's is at least `size`, else set to it on the probe
  defp raised(probe, name, size) do
    with {:ok, system} when system < size <- :socket.getopt(probe, {:socket, name}),
         :ok <- :socket.setopt(probe, {:socket, name}, size) do
      :raised
    else
      {:ok, _system} -> :kept
      {:error, reason} -> {:error, reason}
    end
  end

  defp buffers_warning(size, failures) do
    unless :persistent_term.get(@buffers_warned, false) do
      :persistent_term.put(@buffers_warned, true)
      failed = Enum.map_join(failures, ", ", fn {name, reason} -> "#{name}: #{inspect(reason)}" end)

      Logger.warning(
        "Mariner: a Unix socket's buffers could not be read or raised to #{size} bytes " <>
          "(MARINER_RENDER_SOCKET_BUFFER; #{failed}): the socket connections keep the system's"
      )
    end
  end
end

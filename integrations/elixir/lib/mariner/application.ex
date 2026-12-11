defmodule Mariner.Application do
  @moduledoc false
  # The page endpoint's connections: Finch's HTTP/1 pool (`Mariner.Finch`), one per Mariner origin, started on the first
  # call. A connection idle 4 s is not used again (Node, `sail serve` and `sail dev`, closes one after 5); IPv6 first,
  # then IPv4 (Node listens on `::1` alone for `localhost` on macOS and many Linux systems); `https` verified against
  # the system's certificates (Mint's default). At most 256 calls at once to one origin, the others waiting for a
  # connection within their timeout.

  use Application

  @impl true
  def start(_type, _args) do
    pool = [size: 256, conn_max_idle_time: 4_000, conn_opts: [transport_opts: [inet6: true]]]

    Supervisor.start_link([{Finch, name: Mariner.Finch, pools: %{default: pool}}],
      strategy: :one_for_one,
      name: Mariner.Supervisor
    )
  end
end

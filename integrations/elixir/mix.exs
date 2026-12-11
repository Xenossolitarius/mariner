defmodule Mariner.MixProject do
  use Mix.Project

  @version "0.1.0"

  def project do
    [
      app: :mariner_fe,
      version: @version,
      elixir: "~> 1.18",
      start_permanent: Mix.env() == :prod,
      deps: deps(),
      description: "Server-rendered Mariner islands in Phoenix and Plug pages (experimental)",
      package: [
        licenses: ["MIT"],
        links: %{"Guide" => "https://xenossolitarius.github.io/mariner/guide/elixir"}
      ]
    ]
  end

  def application do
    [mod: {Mariner.Application, []}, extra_applications: [:logger, :ssl, :public_key]]
  end

  defp deps do
    [
      # The page endpoint's call: Finch's HTTP/1 pool (over Mint), its answer streamed to the caller as messages
      {:finch, "~> 0.25"},
      {:plug, "~> 1.16", optional: true},
      {:phoenix_live_view, "~> 1.0", optional: true},
      {:phoenix, "~> 1.7", optional: true}
    ]
  end
end

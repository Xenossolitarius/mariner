if Code.ensure_loaded?(Phoenix.Component) do
  defmodule Mariner.Components do
    @moduledoc """
    HEEx function components: `import Mariner.Components` (in your `html_helpers`), then

        <.mariner_cargo app="cart" data={@cart_cargo} nonce={@csp_nonce} />
        <.mariner_island name="cart" props={@cart} id="cart" loading="visible" class="wide">
          <p>Loading…</p>
        </.mariner_island>

    In a LiveView, give the island an `id` and `phx-update="ignore"`, and `ssr={not connected?(@socket)}` (the guide's
    "LiveView").
    """

    use Phoenix.Component

    @doc """
    `<mariner-island ssr name="…" props="…">`, the slot its fallback: `ssr` first (`ssr={false}`: a client-only
    island), the props (a map or a struct that encodes as a JSON object) as JSON in the attribute, HTML-escaped, then
    `id`, `src`, `loading`, `timeout` and the global attributes (`class`, `hidden`, `data-*`, `phx-update`, …)
    """
    attr :name, :string, required: true
    attr :props, :any, default: nil
    attr :id, :string, default: nil
    attr :src, :string, default: nil
    attr :loading, :string, default: nil
    attr :timeout, :integer, default: nil
    attr :ssr, :boolean, default: true
    attr :rest, :global
    slot :inner_block

    def mariner_island(assigns) do
      assigns = assign(assigns, :props_json, Mariner.Html.props_json(assigns.props))

      # One line: whitespace around the slot would be the island's content (no HEEx formatter in .formatter.exs)
      ~H"""
      <mariner-island ssr={@ssr} name={@name} props={@props_json} id={@id} src={@src} loading={@loading} timeout={@timeout} {@rest}>{render_slot(@inner_block)}</mariner-island>
      """
    end

    @doc "The app's cargo for this page view, `<script type=\"application/json\" data-mariner=\"cargo\">` (`Mariner.Html.cargo/3`)"
    attr :app, :string, required: true
    attr :data, :any, required: true
    attr :nonce, :string, default: nil

    def mariner_cargo(assigns) do
      ~H"""
      {Phoenix.HTML.raw(Mariner.Html.cargo(@app, @data, nonce: @nonce))}
      """
    end
  end
end

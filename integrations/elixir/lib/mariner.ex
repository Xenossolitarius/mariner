defmodule Mariner do
  @moduledoc """
  Server-rendered Mariner islands in Phoenix and Plug pages (experimental).

  `Mariner.Components` (HEEx: `<.mariner_island>`, `<.mariner_cargo>`) and `Mariner.Html` write the island tags and
  an app's cargo script; `Mariner.Plug` sends each page holding islands to Mariner's page endpoint
  (`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server. `Mariner.Pages` is the core,
  `Mariner.PageClient` the call, `Mariner.Config` the settings.
  """
end

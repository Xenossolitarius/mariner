defmodule Mariner do
  @moduledoc """
  Server-rendered Mariner islands in Phoenix and Plug pages (experimental).

  `Mariner.Components` (HEEx: `<.mariner_island>`, `<.mariner_cargo>`) and `Mariner.Html` write the island tags and
  an app's cargo script; `Mariner.Plug` (`use Mariner.Plug` in an endpoint or router) pipes each page holding islands
  through Mariner's page endpoint (`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server and
  answers with the page itself, sent to the browser as it arrives (whole, or streamed: `MARINER_STREAM`); or, with
  `MARINER_PAGE_FORM=json`, through the endpoint's JSON form (buffered only).
  `Mariner.Pages` is the core, `Mariner.PageClient` the call (over Finch, its pool `Mariner.Finch`),
  `Mariner.Config` the settings.
  """
end

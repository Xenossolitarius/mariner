# frozen_string_literal: true

require_relative "mariner/version"
require_relative "mariner/config"
require_relative "mariner/html"
require_relative "mariner/client"
require_relative "mariner/pages"
require_relative "mariner/middleware"
require_relative "mariner/helper"
require_relative "mariner/railtie" if defined?(Rails::Railtie)

# Mariner islands in Ruby pages: the island tag and the cargo script (`Mariner::Html`, the Rails view helper
# `mariner_island`/`mariner_cargo`), and a Rack middleware piping each page through Mariner's page endpoint
# (`POST /{rootBase}/_mariner/page`; or posting it in the endpoint's JSON form, `MARINER_PAGE_FORM=json`), which
# renders its `ssr` islands. Server rendering is experimental, and so is this gem.
module Mariner
end

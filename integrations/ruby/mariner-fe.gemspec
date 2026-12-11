# frozen_string_literal: true

require_relative "lib/mariner/version"

Gem::Specification.new do |spec|
  spec.name = "mariner-fe"
  spec.version = Mariner::VERSION
  spec.summary = "Mariner islands in Rails and Rack pages, rendered through Mariner's page endpoint (experimental)"
  spec.description = "A Rails view helper writing <mariner-island> tags and an app's cargo script, and a Rack " \
                     "middleware sending each page holding islands to Mariner's page endpoint, which renders " \
                     "its ssr islands on the server. Server rendering is experimental."
  spec.license = "MIT"
  spec.authors = ["Mariner contributors"]
  spec.homepage = "https://xenossolitarius.github.io/mariner/guide/ruby"
  spec.required_ruby_version = ">= 3.2"
  spec.files = Dir["lib/**/*.rb", "README.md"]
  spec.require_paths = ["lib"]
  spec.metadata["rubygems_mfa_required"] = "true"
end

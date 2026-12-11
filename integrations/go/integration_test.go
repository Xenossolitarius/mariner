package mariner

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// Against a real page endpoint (sail dev, sail serve --render): skipped unless MARINER_RENDER_URL is set.
// MARINER_TEST_APP names an ssr app it serves (default tides, the playground's). The pipe in each mode (the page
// rendered whole, in order and in any order) and the JSON form (buffered).
func TestThePageEndpointRendersAnIsland(t *testing.T) {
	if strings.TrimSpace(os.Getenv("MARINER_RENDER_URL")) == "" {
		t.Skip("MARINER_RENDER_URL is not set")
	}
	app := os.Getenv("MARINER_TEST_APP")
	if app == "" {
		app = "tides"
	}
	island, err := Island(app, map[string]any{}, IslandOptions{ID: "it-1", Fallback: "Loading"})
	if err != nil {
		t.Fatal(err)
	}
	page := "<!doctype html><html><head><title>t</title></head><body>" + string(island) + "</body></html>"
	cases := []struct{ name, form, mode string }{
		{StreamBuffered, FormPipe, StreamBuffered},
		{StreamInOrder, FormPipe, StreamInOrder},
		{StreamAnyOrder, FormPipe, StreamAnyOrder},
		{FormJSON, FormJSON, StreamBuffered},
	}
	for _, each := range cases {
		t.Run(each.name, func(t *testing.T) {
			config := ConfigFromEnv()
			config.Form = each.form
			config.Stream = each.mode
			if os.Getenv("MARINER_RENDER_TIMEOUT") == "" {
				// sail dev's first render of an app can take seconds
				config.Timeout = 5 * time.Second
			}
			kept := &warnings{}
			pages := NewPages(config)
			pages.Logger = slog.New(kept)
			header := http.Header{"Content-Type": {"text/html; charset=utf-8"}, "Cache-Control": {"private, max-age=60"}}
			html := string(pages.Render(context.Background(), []byte(page), header, "http://localhost/", http.Header{}))
			equal(t, kept.all(), []string(nil))
			contains(t, html, `name="`+app+`"`)
			contains(t, html, `id="it-1"`)
			contains(t, html, "</body></html>")
			switch each.mode {
			case StreamBuffered:
				contains(t, html, "<mariner-island ssr ")
				if strings.Contains(html, ">Loading</mariner-island>") {
					t.Fatal("the island kept its fallback: " + html)
				}
			case StreamInOrder:
				contains(t, html, "<mariner-swap hidden></mariner-swap>")
				equal(t, header.Get("Cache-Control"), "no-store, private")
			case StreamAnyOrder:
				contains(t, html, "<mariner-island stream ")
				contains(t, html, `<template data-mariner-result="`+app+`">`)
				equal(t, header.Get("Cache-Control"), "no-store, private")
			}
			if each.form == FormJSON {
				// The JSON form's answer as data: each island's result
				answer, err := NewPageClient(config).Post(context.Background(), PagePayload{
					HTML: page, Request: PageRequest{URL: "http://localhost/", Headers: map[string]string{}},
				})
				if err != nil {
					t.Fatal(err)
				}
				if len(answer.Islands) != 1 || answer.Islands[0].App != app || answer.Islands[0].Error != "" || !answer.Rendered {
					t.Fatalf("%+v", answer)
				}
			}
		})
	}
}

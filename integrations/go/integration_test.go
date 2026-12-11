package mariner

import (
	"context"
	"os"
	"strings"
	"testing"
)

// Against a real page endpoint (sail dev, sail serve --render): skipped unless MARINER_RENDER_URL is set.
// MARINER_TEST_APP names an ssr app it serves (default tides, the playground's).
func TestThePageEndpointRendersAnIsland(t *testing.T) {
	if strings.TrimSpace(os.Getenv("MARINER_RENDER_URL")) == "" {
		t.Skip("MARINER_RENDER_URL is not set")
	}
	app := os.Getenv("MARINER_TEST_APP")
	if app == "" {
		app = "tides"
	}
	island, err := Island(app, map[string]any{}, IslandOptions{ID: "it-1"})
	if err != nil {
		t.Fatal(err)
	}
	page := "<!doctype html><html><head><title>t</title></head><body>" + string(island) + "</body></html>"
	answer, err := NewPageClient(ConfigFromEnv()).Post(context.Background(), PagePayload{
		HTML: page, Request: PageRequest{URL: "http://localhost/", Headers: map[string]string{}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(answer.Islands) != 1 || answer.Islands[0].App != app || answer.Islands[0].Error != "" || !answer.Rendered {
		t.Fatalf("%+v", answer)
	}
	if !strings.Contains(answer.HTML, `name="`+app+`"`) {
		t.Fatal(answer.HTML)
	}
}

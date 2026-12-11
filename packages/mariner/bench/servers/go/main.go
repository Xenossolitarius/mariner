// The bench's Go backend (packages/mariner/bench, scenarios/backends.ts): a net/http app that writes the bench's pages
// with html/template and the Mariner Go module's helper (marinerIsland), its middleware rendering their ssr islands
// through Mariner's page endpoint. The module's own settings from the environment (MARINER_RENDER_URL,
// MARINER_RENDER_SECRET, MARINER_RENDER_TIMEOUT, MARINER_STREAM); the bench builds it against the module it measures
// (a go.mod of its own in the bench's temp dir, lib/backends.ts).
//
//	server -port 4981 -pages pages.json
//
// pages.json: the pages' parts around their islands and each page's islands (lib/pages.mjs PAGE_PARTS, THREE, HEAVY),
// so the page is the bench site's own, its islands written by the helper. Each page at /{name}.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"html/template"
	"log"
	"net"
	"net/http"
	"os"

	mariner "github.com/xenossolitarius/mariner/integrations/go"
)

type island struct {
	App      string         `json:"app"`
	ID       string         `json:"id"`
	Props    map[string]any `json:"props"`
	Fallback template.HTML  `json:"-"`
}

type page struct {
	Title   string   `json:"title"`
	Islands []island `json:"islands"`
}

type pages struct {
	Root       string          `json:"root"`
	Recorder   string          `json:"recorder"`
	Nav        string          `json:"nav"`
	Paragraphs string          `json:"paragraphs"`
	Style      string          `json:"style"`
	Pages      map[string]page `json:"pages"`
}

// What the template gets: the parts as HTML (the bench's own text)
type view struct {
	Title      string
	Root       string
	Recorder   template.HTML
	Nav        template.HTML
	Paragraphs template.HTML
	Style      template.CSS
	Islands    []island
}

// lib/pages.mjs pageHtml, with each island written by the module's helper
const layout = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
	`<title>{{.Title}}</title>{{.Recorder}}<script src="{{.Root}}/importmap.js"></script>` +
	`<script type="module" async src="{{.Root}}/mariner-island.js"></script>` +
	`<style>{{.Style}}</style></head>` +
	`<body><header><h1>{{.Title}}</h1>{{.Nav}}</header><main>` + "\n" +
	`{{range $i, $island := .Islands}}<section>{{marinerIsland $island.App $island.Props "id" $island.ID "fallback" $island.Fallback}}</section>` + "\n" +
	`{{if lt $i 2}}{{$.Paragraphs}}{{end}}` + "\n" +
	`{{end}}</main><footer><p>The site's footer.</p></footer></body></html>`

func main() {
	port := flag.Int("port", 4981, "the port, on 127.0.0.1 and ::1")
	file := flag.String("pages", "pages.json", "the pages' JSON")
	flag.Parse()

	text, err := os.ReadFile(*file)
	if err != nil {
		log.Fatal(err)
	}
	var site pages
	if err := json.Unmarshal(text, &site); err != nil {
		log.Fatal(err)
	}
	tmpl := template.Must(template.New("page").Funcs(mariner.FuncMap()).Parse(layout))

	mux := http.NewServeMux()
	for name, one := range site.Pages {
		data := view{
			Title:      one.Title,
			Root:       site.Root,
			Recorder:   template.HTML(site.Recorder),
			Nav:        template.HTML(site.Nav),
			Paragraphs: template.HTML(site.Paragraphs),
			Style:      template.CSS(site.Style),
		}
		for _, each := range one.Islands {
			each.Fallback = template.HTML(`<p class="fallback">Loading ` + template.HTMLEscapeString(each.App) + `…</p>`)
			data.Islands = append(data.Islands, each)
		}
		mux.HandleFunc("GET /"+name, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			if err := tmpl.Execute(w, data); err != nil {
				log.Print(err)
			}
		})
	}
	handler := mariner.New(mariner.ConfigFromEnv()).Handler(mux)

	// Both loopback addresses: k6 dials the one that answers, Node's clients either
	failed := make(chan error, 2)
	for _, host := range []string{"127.0.0.1", "::1"} {
		listener, err := net.Listen("tcp", net.JoinHostPort(host, fmt.Sprint(*port)))
		if err != nil {
			log.Fatal(err)
		}
		go func() { failed <- http.Serve(listener, handler) }()
	}
	fmt.Printf("bench Go backend on http://localhost:%d\n", *port)
	log.Fatal(<-failed)
}

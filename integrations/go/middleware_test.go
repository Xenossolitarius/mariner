package mariner

import (
	"bytes"
	"html/template"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	testIsland = `<mariner-island ssr name="cart"></mariner-island>`
	testPage   = "<!doctype html><html><head></head><body>" + testIsland + "</body></html>"
)

var pageTemplate = template.Must(template.New("page").Funcs(FuncMap()).Parse(`<!doctype html><html><head><title>Shop</title>` +
	`{{ marinerCargo "cart" .Cargo }}</head><body>{{ marinerIsland "cart" .Props "id" "cart-1" "fallback" "Loading" }}</body></html>`))

// testApp is a site's handler: a template page and the responses that are not pages
func testApp(t *testing.T) http.Handler {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "static-page.html"), []byte(testPage), 0o644); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/page", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		http.SetCookie(w, &http.Cookie{Name: "session", Value: "1", Path: "/"})
		err := pageTemplate.Execute(w, map[string]any{"Props": map[string]int{"count": 2}, "Cargo": map[string]string{"tip": "<b>"}})
		if err != nil {
			t.Error(err)
		}
	})
	mux.HandleFunc("/untyped", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Link", "</style.css>; rel=preload; as=style")
		w.WriteHeader(http.StatusEarlyHints)
		_, _ = io.WriteString(w, testPage)
	})
	mux.HandleFunc("/streamed", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, "<!doctype html><html><head></head><body>")
		w.(http.Flusher).Flush()
		_, _ = io.WriteString(w, testIsland+"</body></html>")
	})
	mux.HandleFunc("/controlled", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, testPage)
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Error(err)
		}
	})
	mux.HandleFunc("/missing", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, testIsland)
	})
	mux.HandleFunc("/data", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"html":"`+strings.ReplaceAll(testIsland, `"`, `\"`)+`"}`)
	})
	mux.HandleFunc("/served", func(w http.ResponseWriter, r *http.Request) {
		http.ServeContent(w, r, "page.html", time.Time{}, strings.NewReader(testPage))
	})
	mux.HandleFunc("/large", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, testPage)
		_, _ = w.Write(bytes.Repeat([]byte("<p>filler</p>\n"), MaxHeld/14+1))
	})
	// The fake's markers: its answer paused for 600 ms after the page's first part, or broken off there
	mux.HandleFunc("/paused", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, strings.Replace(testPage, "</body>", "<!-- fixture:pause=600 --></body>", 1))
	})
	mux.HandleFunc("/cut", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, strings.Replace(testPage, "</body>", "<!-- fixture:cut --></body>", 1))
	})
	mux.Handle("/static/", http.StripPrefix("/static/", http.FileServer(http.Dir(dir))))
	return mux
}

// serve runs the site behind the middleware; its warnings kept
func serve(t *testing.T, config Config, configure ...func(*Middleware)) (*httptest.Server, *warnings) {
	t.Helper()
	config.URL = renderURL(t)
	if config.Secret == "" {
		config.Secret = fixtureSecret
	}
	kept := &warnings{}
	middleware := New(config)
	middleware.Pages.Logger = slog.New(kept)
	for _, change := range configure {
		change(middleware)
	}
	server := httptest.NewServer(middleware.Handler(testApp(t)))
	t.Cleanup(server.Close)
	return server, kept
}

type answer struct {
	status int
	header http.Header
	body   string
}

func get(t *testing.T, server *httptest.Server, method, path string, header ...string) answer {
	t.Helper()
	request, err := http.NewRequest(method, server.URL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < len(header); i += 2 {
		request.Header.Set(header[i], header[i+1])
	}
	// Plain bytes: no compression asked for
	request.Header.Set("Accept-Encoding", "identity")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return answer{response.StatusCode, response.Header, string(body)}
}

func TestAPageIsRendered(t *testing.T) {
	server, kept := serve(t, Config{Base: "/shop"})
	page := get(t, server, "GET", "/page?x=1", "Cookie", "session=1", "Accept-Language", "hr")
	equal(t, page.status, 200)
	contains(t, page.body, `<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" src="/fixture/cart/navigator.js">`)
	contains(t, page.body, `<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>`)
	echo := echoOf(t, page.body)
	equal(t, echo["request"], map[string]any{"url": server.URL + "/page?x=1", "headers": map[string]any{
		"cookie": "session=1", "accept-language": "hr", "user-agent": "Go-http-client/1.1",
	}})
	equal(t, echo["base"], "/shop")
	equal(t, echo["cargo"], map[string]any{"cart": map[string]any{"tip": "<b>"}})
	equal(t, page.header.Get("Cache-Control"), "no-store, private")
	equal(t, page.header.Get("Vary"), "Cookie")
	equal(t, page.header.Values("Set-Cookie"), []string{"session=1; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"})
	equal(t, page.header.Get("Content-Length"), strconv.Itoa(len(page.body)))
	equal(t, kept.all(), []string(nil))
	// No type and an early hint first: Go sniffs the rendered page's
	untyped := get(t, server, "GET", "/untyped")
	contains(t, untyped.body, `<fixture-render app="cart">{}</fixture-render>`)
	equal(t, untyped.header.Get("Content-Type"), "text/html; charset=utf-8")
}

func TestTheVisitorsURLCanBeGiven(t *testing.T) {
	server, _ := serve(t, Config{}, func(m *Middleware) {
		m.RequestURL = func(r *http.Request) string { return "https://shop.example" + r.URL.RequestURI() }
	})
	equal(t, echoOf(t, get(t, server, "GET", "/page?x=1").body)["request"].(map[string]any)["url"], "https://shop.example/page?x=1")
}

func TestWhatIsNotAPagePasses(t *testing.T) {
	server, kept := serve(t, Config{})
	for _, path := range []string{"/streamed", "/controlled", "/static/static-page.html", "/served"} {
		passed := get(t, server, "GET", path)
		equal(t, passed.status, 200)
		contains(t, passed.body, testIsland)
	}
	missing := get(t, server, "GET", "/missing")
	equal(t, missing.status, 404)
	equal(t, missing.body, testIsland)
	contains(t, get(t, server, "GET", "/data").body, `<mariner-island ssr name=\"cart\"`)
	large := get(t, server, "GET", "/large")
	contains(t, large.body, testIsland)
	equal(t, len(large.body) > MaxHeld, true)
	head := get(t, server, "HEAD", "/page")
	equal(t, head.header.Values("Set-Cookie"), []string{"session=1; Path=/"})
	equal(t, kept.all(), []string(nil))
}

func TestProxyModeAddsTheBaseAndCallsNothing(t *testing.T) {
	server, kept := serve(t, Config{Base: "/shop", Secret: "wrong"})
	page := get(t, server, "GET", "/page", "Mariner-Proxy", "1")
	contains(t, page.body, `<mariner-island ssr name="cart"`)
	equal(t, page.header.Get("Mariner-Base"), "/shop")
	equal(t, page.header.Values("Set-Cookie"), []string{"session=1; Path=/"})
	equal(t, get(t, server, "GET", "/data", "Mariner-Proxy", "1").header.Get("Mariner-Base"), "")
	equal(t, get(t, server, "GET", "/streamed", "Mariner-Proxy", "1").header.Get("Mariner-Base"), "/shop")
	equal(t, kept.all(), []string(nil))
}

func TestAFailingEndpointLeavesThePageAsItWas(t *testing.T) {
	server, kept := serve(t, Config{Secret: "wrong"})
	page := get(t, server, "GET", "/page")
	equal(t, page.status, 200)
	contains(t, page.body, `<mariner-island name="cart" props="{&quot;count&quot;:2}" id="cart-1">Loading</mariner-island>`)
	equal(t, page.header.Get("Content-Length"), strconv.Itoa(len(page.body)))
	equal(t, page.header.Values("Set-Cookie"), []string{"session=1; Path=/"})
	lines := kept.all()
	equal(t, len(lines), 1)
	contains(t, lines[0], "the page endpoint answered 401")
}

func TestAStreamedAnswerGoesOutAsItArrives(t *testing.T) {
	server, kept := serve(t, Config{Stream: StreamAnyOrder})
	request, err := http.NewRequest("GET", server.URL+"/paused", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Accept-Encoding", "identity")
	started := time.Now()
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	first := make([]byte, 64)
	if _, err := io.ReadAtLeast(response.Body, first, 1); err != nil {
		t.Fatal(err)
	}
	// The page's first part before the fake's pause ended, the rest after it
	if elapsed := time.Since(started); elapsed > 450*time.Millisecond {
		t.Fatalf("the first part came after %s", elapsed)
	}
	rest, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(started); elapsed < 600*time.Millisecond {
		t.Fatalf("the page ended after %s", elapsed)
	}
	contains(t, string(first)+string(rest), `<fixture-render app="cart">{}</fixture-render>`)
	equal(t, response.ContentLength, int64(-1))
	equal(t, response.Header.Get("Cache-Control"), "no-store, private")
	equal(t, response.Header.Get("X-Accel-Buffering"), "no")
	equal(t, response.Header.Values("Set-Cookie"), []string{"mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"})
	equal(t, kept.all(), []string(nil))
}

func TestAnAnswerThatBreaksOffAbortsTheResponse(t *testing.T) {
	for _, mode := range []string{StreamBuffered, StreamInOrder} {
		t.Run(mode, func(t *testing.T) {
			server, kept := serve(t, Config{Stream: mode})
			request, err := http.NewRequest("GET", server.URL+"/cut", nil)
			if err != nil {
				t.Fatal(err)
			}
			request.Header.Set("Accept-Encoding", "identity")
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			body, err := io.ReadAll(response.Body)
			// Cut short, and the browser told so: the connection ends before the page does
			if err == nil {
				t.Fatalf("the response ended as a whole page: %s", body)
			}
			if !strings.HasPrefix(string(body), "<!doctype html>") || strings.Contains(string(body), "<mariner-island") {
				t.Fatal(string(body))
			}
			lines := kept.all()
			equal(t, len(lines), 1)
			contains(t, lines[0], "the page endpoint's answer broke off")
		})
	}
}

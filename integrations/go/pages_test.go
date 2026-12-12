package mariner

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

const pageURL = "https://shop.example/product/1?color=red"

func visitor() http.Header {
	return http.Header{
		"Cookie":          {"session=abc; mariner_release=cart@v2; theme=dark"},
		"Accept-Language": {"hr, en;q=0.8"},
		"User-Agent":      {"go test"},
		"Mariner-Release": {"cart@v2"},
		"X-Private":       {"not forwarded"},
	}
}

func responseHeader(page string) http.Header {
	return http.Header{
		"Content-Type":   {"text/html; charset=utf-8"},
		"Content-Length": {strconv.Itoa(len(page))},
		"Cache-Control":  {"private, max-age=60"},
		"Vary":           {"Accept-Encoding"},
		"Set-Cookie":     {"session=abc; Path=/"},
	}
}

// pagesFor is the core against the fake (url "" its render URL), its warnings kept
func pagesFor(t *testing.T, config Config) (*Pages, *warnings) {
	t.Helper()
	if config.URL == "" {
		config.URL = renderURL(t)
	} else if config.URL == "-" {
		config.URL = ""
	}
	if config.Secret == "" {
		config.Secret = fixtureSecret
	}
	kept := &warnings{}
	pages := NewPages(config)
	pages.Logger = slog.New(kept)
	return pages, kept
}

func render(pages *Pages, page string, header http.Header, request http.Header) string {
	return string(pages.Render(context.Background(), []byte(page), header, pageURL, request))
}

func equal(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %#v\nwant %#v", got, want)
	}
}

func contains(t *testing.T, text, part string) {
	t.Helper()
	if !strings.Contains(text, part) {
		t.Fatalf("%q is not in\n%s", part, text)
	}
}

func TestTheAnswerIsApplied(t *testing.T) {
	pages, kept := pagesFor(t, Config{})
	header := responseHeader(fixturePage)
	html := render(pages, fixturePage, header, visitor())
	contains(t, html, `<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/fixture/cart/navigator.js">`)
	contains(t, html, `<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>`)
	if strings.Index(html, `data-mariner-css="cart"`) > strings.Index(html, "</head>") {
		t.Fatal("the head part is not in the head")
	}
	// The request had no seed: the fake drew one
	equal(t, header.Get("Cache-Control"), "no-store, private")
	equal(t, header.Get("Vary"), "Accept-Encoding, Cookie")
	equal(t, header.Values("Set-Cookie"), []string{"session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"})
	equal(t, header.Get("Content-Length"), strconv.Itoa(len(html)))
	equal(t, header.Get("Content-Type"), "text/html; charset=utf-8")
	equal(t, kept.all(), []string(nil))
}

func TestWhatTheCallSends(t *testing.T) {
	pages, _ := pagesFor(t, Config{Base: "/shop"})
	header := responseHeader(fixturePage)
	header.Set("Content-Security-Policy", "script-src 'nonce-r4nd0m' 'strict-dynamic'")
	request := visitor()
	request.Set("Cookie", request.Get("Cookie")+"; mariner_seed=s1")
	html := render(pages, fixturePage, header, request)
	echo := echoOf(t, html)
	equal(t, echo["request"], map[string]any{"url": pageURL, "headers": map[string]any{
		"cookie":          "session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1",
		"mariner-release": "cart@v2", "accept-language": "hr, en;q=0.8", "user-agent": "go test",
	}})
	equal(t, echo["headers"], map[string]any{
		"cache-control":           "private, max-age=60",
		"content-security-policy": "script-src 'nonce-r4nd0m' 'strict-dynamic'",
		"vary":                    "Accept-Encoding",
	})
	equal(t, echo["base"], "/shop")
	equal(t, echo["authorization"], "Bearer "+fixtureSecret)
	contains(t, html, `id="fixture-echo" nonce="r4nd0m"`)
	// A returning visitor: no cookie drawn, the page's private kept
	equal(t, header.Get("Cache-Control"), "no-cache, private")
	equal(t, header.Values("Set-Cookie"), []string{"session=abc; Path=/"})
}

func TestForwardedHeadersAndCookiesAreConfigurable(t *testing.T) {
	pages, _ := pagesFor(t, Config{ForwardHeaders: []string{"Cookie", "X-Private"}, ForwardCookies: []string{"mariner_release", "mariner_seed"}})
	html := render(pages, fixturePage, responseHeader(fixturePage), visitor())
	equal(t, echoOf(t, html)["request"].(map[string]any)["headers"], map[string]any{"cookie": "mariner_release=cart@v2", "x-private": "not forwarded"})
	// Cookie headers in several fields (HTTP/2) are one
	split := http.Header{"Cookie": {"a=1", "mariner_seed=s"}}
	equal(t, Config{}.Forwarded(split), map[string]string{"cookie": "a=1; mariner_seed=s"})
}

func TestPropsAndCargoAreReadBackByTheEndpoint(t *testing.T) {
	pages, _ := pagesFor(t, Config{})
	cargo, _ := Cargo("cart", map[string]string{"tip": tricky}, "")
	island, _ := Island("cart", map[string]string{"title": tricky}, IslandOptions{Fallback: "Loading", ID: "cart-1"})
	page := "<!doctype html><html><head>" + string(cargo) + "</head><body>" + string(island) + "</body></html>"
	echo := echoOf(t, render(pages, page, responseHeader(page), visitor()))
	equal(t, echo["islands"], []any{map[string]any{"app": "cart", "id": "cart-1", "props": map[string]any{"title": tricky}}})
	equal(t, echo["cargo"], map[string]any{"cart": map[string]any{"tip": tricky}})
}

func TestTheIslandsLeftToTheBrowserAreLogged(t *testing.T) {
	pages, kept := pagesFor(t, Config{})
	broken, _ := Island("broken-cart", map[string]any{}, IslandOptions{Fallback: "fallback", ID: "b-1"})
	cart, _ := Island("cart", map[string]any{}, IslandOptions{})
	page := "<html><head></head><body>" + string(broken) + string(cart) + "</body></html>"
	html := render(pages, page, responseHeader(page), visitor())
	contains(t, html, `<mariner-island name="broken-cart"`)
	contains(t, html, `<fixture-render app="cart">`)
	equal(t, kept.all(), []string{"Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed"})
}

func TestNoCallWithoutAnIsland(t *testing.T) {
	// The URL would fail: no call is made
	pages, kept := pagesFor(t, Config{URL: "http://127.0.0.1:1/_mariner/render"})
	page := "<html><body><p>No islands</p></body></html>"
	header := responseHeader(page)
	equal(t, render(pages, page, header, visitor()), page)
	equal(t, header.Get("Cache-Control"), "private, max-age=60")
	equal(t, len(kept.all()), 0)
	// In any case
	upper := `<html><body><MARINER-ISLAND ssr name="cart"></MARINER-ISLAND></body></html>`
	render(pages, upper, responseHeader(upper), visitor())
	equal(t, len(kept.all()), 1)
}

func TestProxyMode(t *testing.T) {
	proxying := NewPages(Config{Base: "/shop"})
	equal(t, proxying.Proxied(visitor()), false)
	equal(t, proxying.Proxied(http.Header{"Mariner-Proxy": {"1"}}), true)
	equal(t, NewPages(Config{Proxy: true}).Proxied(visitor()), true)
	header := responseHeader(fixturePage)
	proxying.ForProxy(header)
	equal(t, header.Get("Mariner-Base"), "/shop")
	own := http.Header{"Content-Type": {"text/html"}, "Mariner-Base": {"/own"}}
	proxying.ForProxy(own)
	equal(t, own.Values("Mariner-Base"), []string{"/own"})
	data := http.Header{"Content-Type": {"application/json"}}
	proxying.ForProxy(data)
	equal(t, data.Get("Mariner-Base"), "")
	none := http.Header{"Content-Type": {"text/html"}}
	NewPages(Config{}).ForProxy(none)
	equal(t, none.Get("Mariner-Base"), "")
	equal(t, header.Values("Mariner-Island-Redirects"), []string(nil))
	redirecting := NewPages(Config{IslandRedirects: true})
	redirecting.ForProxy(none)
	equal(t, none.Get("Mariner-Island-Redirects"), "1")
	off := http.Header{"Mariner-Island-Redirects": {"0"}}
	redirecting.ForProxy(off)
	equal(t, off.Values("Mariner-Island-Redirects"), []string{"0"})
	data = http.Header{"Content-Type": {"application/json"}}
	redirecting.ForProxy(data)
	equal(t, data.Get("Mariner-Island-Redirects"), "")
}

func TestAnIslandsRedirectIsThePages(t *testing.T) {
	page := strings.Replace(fixturePage, "<body>", `<body><mariner-island ssr name="redirect-login" props="{&quot;to&quot;:&quot;/login?next=1&quot;}"></mariner-island>`, 1)
	write := func(config Config) (*httptest.ResponseRecorder, *warnings) {
		pages, kept := pagesFor(t, config)
		recorder := httptest.NewRecorder()
		for name, values := range responseHeader(page) {
			recorder.Header()[name] = values
		}
		recorder.Header().Set("ETag", `"page"`)
		if err := pages.Write(context.Background(), recorder, []byte(page), "http://shop.example/cart", visitor()); err != nil {
			t.Fatal(err)
		}
		return recorder, kept
	}
	for _, form := range []string{FormPipe, FormJSON} {
		recorder, kept := write(Config{Form: form, IslandRedirects: true})
		equal(t, recorder.Code, http.StatusFound)
		equal(t, recorder.Header().Get("Location"), "/login?next=1")
		equal(t, recorder.Header().Get("Cache-Control"), "no-store")
		equal(t, recorder.Header().Values("Set-Cookie"), []string{"session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"})
		for _, name := range []string{"Content-Type", "Content-Length", "ETag"} {
			equal(t, recorder.Header().Get(name), "")
		}
		equal(t, recorder.Body.Len(), 0)
		equal(t, kept.all(), []string(nil))
		// Not asked for: the page, the island left to the browser
		recorder, kept = write(Config{Form: form})
		equal(t, recorder.Code, http.StatusOK)
		equal(t, recorder.Header().Get("Location"), "")
		contains(t, recorder.Body.String(), `<mariner-island name="redirect-login"`)
		contains(t, strings.Join(kept.all(), "\n"), "redirect-login")
	}
	// Streamed: the status has left
	recorder, _ := write(Config{Stream: StreamInOrder, IslandRedirects: true})
	equal(t, recorder.Code, http.StatusOK)
	contains(t, recorder.Body.String(), `<mariner-island name="redirect-login"`)
	// Into memory there is no status: the page
	pages, _ := pagesFor(t, Config{IslandRedirects: true})
	header := responseHeader(page)
	contains(t, render(pages, page, header, visitor()), `<fixture-render app="cart">`)
	equal(t, header.Get("Location"), "")
}

func TestWhichResponsesArePages(t *testing.T) {
	page := func(method string, status int, header ...string) bool {
		h := http.Header{}
		for i := 0; i < len(header); i += 2 {
			h.Set(header[i], header[i+1])
		}
		return IsPage(method, status, h)
	}
	equal(t, page("GET", 200, "Content-Type", "text/html; charset=utf-8"), true)
	equal(t, page("POST", 200), true)
	equal(t, page("GET", 200, "Content-Type", "TEXT/HTML", "Content-Encoding", "identity", "Accept-Ranges", "none"), true)
	equal(t, page("HEAD", 200, "Content-Type", "text/html"), false)
	equal(t, page("GET", 404, "Content-Type", "text/html"), false)
	equal(t, page("GET", 200, "Content-Type", "application/json"), false)
	equal(t, page("GET", 200, "Content-Type", "text/html", "Content-Disposition", "attachment; filename=a.html"), false)
	equal(t, page("GET", 200, "Content-Type", "text/html", "Content-Encoding", "gzip"), false)
	equal(t, page("GET", 200, "Content-Type", "text/html", "Accept-Ranges", "bytes"), false)
}

func TestVaryIsMerged(t *testing.T) {
	equal(t, MergedVary("", "Cookie"), "Cookie")
	equal(t, MergedVary("Accept-Encoding", "Cookie"), "Accept-Encoding, Cookie")
	equal(t, MergedVary("cookie", "Cookie, Accept"), "cookie, Accept")
	equal(t, MergedVary("*", "Cookie"), "*")
}

func closedPort(t *testing.T) string {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := strconv.Itoa(listener.Addr().(*net.TCPAddr).Port)
	listener.Close()
	return port
}

func TestAFailureLeavesTheIslandsToTheBrowser(t *testing.T) {
	failures := []struct {
		name, marker, reason string
		config               func() Config
	}{
		{"no URL", "", "MARINER_RENDER_URL is not set", func() Config { return Config{URL: "-"} }},
		{"not /render", "", "MARINER_RENDER_URL does not end with /render", func() Config { return Config{URL: "http://127.0.0.1:1/_mariner/other"} }},
		{"a closed port", "", "the page endpoint did not answer (", func() Config {
			return Config{URL: "http://127.0.0.1:" + closedPort(t) + "/_mariner/render"}
		}},
		{"a 500", "<!-- fixture:status=500 -->", "the page endpoint answered 500: fixture: status 500", func() Config { return Config{} }},
		{"a streamed 500", "<!-- fixture:status=500 -->", "the page endpoint answered 500", func() Config { return Config{Stream: StreamInOrder} }},
		{"not a page", "", "the answer is not a page (Content-Type: application/json)", func() Config {
			return Config{URL: notAPage(t) + "/_mariner/render"}
		}},
		{"a wrong secret", "", "the page endpoint answered 401", func() Config { return Config{Secret: "wrong"} }},
		{"a bad base", "", "MARINER_BASE is not a path starting with /: //elsewhere", func() Config { return Config{Base: "//elsewhere"} }},
		{"a charset it cannot read", "", "the page's charset shift_jis is not one Mariner reads", func() Config { return Config{} }},
	}
	for _, failure := range failures {
		t.Run(failure.name, func(t *testing.T) {
			pages, kept := pagesFor(t, failure.config())
			page := strings.Replace(fixturePage, "</body>", failure.marker+"</body>", 1)
			header := responseHeader(page)
			if failure.name == "a charset it cannot read" {
				header.Set("Content-Type", "text/html; charset=Shift_JIS")
			}
			html := render(pages, page, header, visitor())
			contains(t, html, `<mariner-island name="cart" props=`)
			if strings.Contains(html, "ssr") {
				t.Fatalf("ssr is left in %s", html)
			}
			equal(t, header.Get("Content-Length"), strconv.Itoa(len(html)))
			equal(t, header.Get("Cache-Control"), "private, max-age=60")
			equal(t, header.Values("Set-Cookie"), []string{"session=abc; Path=/"})
			lines := kept.all()
			equal(t, len(lines), 1)
			if !strings.HasPrefix(lines[0], "Mariner: the page endpoint failed, the page's islands render in the browser: ") {
				t.Fatal(lines[0])
			}
			contains(t, lines[0], failure.reason)
		})
	}
}

func TestTheTimeout(t *testing.T) {
	pages, kept := pagesFor(t, Config{Timeout: 300 * time.Millisecond})
	page := strings.Replace(fixturePage, "</body>", "<!-- fixture:delay=1500 --></body>", 1)
	started := time.Now()
	html := render(pages, page, responseHeader(page), visitor())
	if elapsed := time.Since(started); elapsed > 1200*time.Millisecond {
		t.Fatalf("the call took %s", elapsed)
	}
	contains(t, html, `<mariner-island name="cart"`)
	contains(t, kept.all()[0], "the page endpoint did not answer within 0.3 s")
}

func TestAPageInAnotherCharset(t *testing.T) {
	pages, _ := pagesFor(t, Config{})
	island, _ := Island("cart", map[string]any{}, IslandOptions{})
	latin := []byte("<html><head></head><body><p>Caf\xe9</p>" + string(island) + "</body></html>")
	header := http.Header{"Content-Type": {"text/html; charset=iso-8859-1"}}
	body := pages.Render(context.Background(), latin, header, pageURL, visitor())
	if !strings.Contains(string(body), "<p>Caf\xe9</p>") {
		t.Fatalf("the page is not Latin-1: %q", body)
	}
	contains(t, string(body), `<fixture-render app="cart">`)
	equal(t, header.Get("Content-Length"), strconv.Itoa(len(body)))
	// A character Latin-1 lacks, from the answer, as a reference; one split between two parts of the answer whole
	var written bytes.Buffer
	writer := &charsetWriter{w: &written, limit: 0xff}
	answer := []byte("é 漢 ü")
	for _, part := range [][]byte{answer[:1], answer[1:5], answer[5:]} {
		if _, err := writer.Write(part); err != nil {
			t.Fatal(err)
		}
	}
	equal(t, written.String(), "\xe9 &#28450; \xfc")
	// An answer ending inside a character
	_, _ = writer.Write([]byte("a\xe6\xbc"))
	_ = writer.finish()
	equal(t, written.String(), "\xe9 &#28450; \xfca&#65533;")
}

func TestThePageURLAndTheEnvironment(t *testing.T) {
	equal(t, Config{URL: "http://localhost:4951/_mariner/render/"}.PageURL(), "http://localhost:4951/_mariner/page")
	equal(t, Config{URL: "http://localhost:4951/_mariner/renderer"}.PageURL(), "")
	equal(t, Config{}.PageURL(), "")
	t.Setenv("MARINER_RENDER_URL", " http://mariner/_mariner/render ")
	t.Setenv("MARINER_RENDER_SECRET", "s")
	t.Setenv("MARINER_RENDER_TIMEOUT", "2.5")
	t.Setenv("MARINER_BASE", "/shop")
	t.Setenv("MARINER_PROXY", "Yes")
	config := ConfigFromEnv()
	equal(t, []any{config.URL, config.Secret, config.Timeout, config.Base, config.Proxy},
		[]any{"http://mariner/_mariner/render", "s", 2500 * time.Millisecond, "/shop", true})
	equal(t, config.ForwardHeaders, []string{"cookie", "mariner-release", "accept-language", "user-agent"})
	equal(t, config.ForwardCookies, []string(nil))
	equal(t, Seconds("soon"), DefaultTimeout)
	equal(t, Seconds("-1"), DefaultTimeout)
	t.Setenv("MARINER_PROXY", "0")
	equal(t, ConfigFromEnv().Proxy, false)
	equal(t, config.IslandRedirects, false)
	t.Setenv("MARINER_ISLAND_REDIRECTS", "1")
	equal(t, ConfigFromEnv().IslandRedirects, true)
	// MARINER_STREAM, as the Laravel package reads it
	equal(t, config.Stream, StreamBuffered)
	for value, mode := range map[string]string{
		"": StreamBuffered, "false": StreamBuffered, "buffered": StreamBuffered, "0": StreamBuffered, "soon": StreamBuffered,
		"In-Order": StreamInOrder, " in-order ": StreamInOrder,
		"any-order": StreamAnyOrder, "stream": StreamAnyOrder, "true": StreamAnyOrder, "1": StreamAnyOrder, "on": StreamAnyOrder,
	} {
		t.Setenv("MARINER_STREAM", value)
		equal(t, ConfigFromEnv().Stream, mode)
	}
}

// notAPage is an endpoint answering every call 200 with JSON
func notAPage(t *testing.T) string {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"html":""}`)
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func TestTheTimeoutIsForTheFirstByte(t *testing.T) {
	// The page up to its first island at once, the rest 800 ms later: past the timeout, still the answer
	pages, kept := pagesFor(t, Config{Timeout: 300 * time.Millisecond})
	page := strings.Replace(fixturePage, "</body>", "<!-- fixture:pause=800 --></body>", 1)
	started := time.Now()
	html := render(pages, page, responseHeader(page), visitor())
	if elapsed := time.Since(started); elapsed < 800*time.Millisecond {
		t.Fatalf("the call took %s", elapsed)
	}
	contains(t, html, `<fixture-render app="cart">`)
	equal(t, kept.all(), []string(nil))
}

func TestAStreamedPage(t *testing.T) {
	for _, mode := range []string{StreamInOrder, StreamAnyOrder} {
		t.Run(mode, func(t *testing.T) {
			pages, kept := pagesFor(t, Config{Stream: mode})
			header := responseHeader(fixturePage)
			html := render(pages, fixturePage, header, visitor())
			contains(t, html, `<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>`)
			equal(t, echoOf(t, html)["stream"], mode)
			equal(t, header.Get("Cache-Control"), "no-store, private")
			equal(t, header.Get("X-Accel-Buffering"), "no")
			equal(t, header.Values("Set-Cookie"), []string{"session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"})
			equal(t, header.Get("Content-Length"), strconv.Itoa(len(html)))
			equal(t, kept.all(), []string(nil))
		})
	}
}

func TestAnAnswerThatBreaksOff(t *testing.T) {
	for _, mode := range []string{StreamBuffered, StreamInOrder} {
		t.Run(mode, func(t *testing.T) {
			pages, kept := pagesFor(t, Config{Stream: mode})
			page := strings.Replace(fixturePage, "</body>", "<!-- fixture:cut --></body>", 1)
			html := render(pages, page, responseHeader(page), visitor())
			// The page as far as it came: up to its first island
			if !strings.HasPrefix(html, "<!doctype html>") || strings.Contains(html, "<mariner-island") {
				t.Fatal(html)
			}
			lines := kept.all()
			equal(t, len(lines), 1)
			contains(t, lines[0], "Mariner: the page endpoint's answer broke off, the page is cut short: ")
		})
	}
}

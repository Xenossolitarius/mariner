package mariner

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// The JSON form (Config.Form FormJSON): the page endpoint's JSON call, its answer read whole. The tests of the pipe's
// that hold for it too, with the JSON form; the fake answers it as it did before the pipe.

// jsonPages is the core against the fake in the JSON form
func jsonPages(t *testing.T, config Config) (*Pages, *warnings) {
	t.Helper()
	config.Form = FormJSON
	return pagesFor(t, config)
}

// jsonCall says the fake read a JSON call: its echo of a pipe call names the stream mode
func jsonCall(t *testing.T, echo map[string]any) {
	t.Helper()
	if _, piped := echo["stream"]; piped {
		t.Fatalf("the call went through the pipe: %v", echo)
	}
}

func TestTheJSONAnswerIsApplied(t *testing.T) {
	pages, kept := jsonPages(t, Config{})
	header := responseHeader(fixturePage)
	html := render(pages, fixturePage, header, visitor())
	jsonCall(t, echoOf(t, html))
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

func TestWhatTheJSONCallSends(t *testing.T) {
	pages, _ := jsonPages(t, Config{Base: "/shop"})
	header := responseHeader(fixturePage)
	header.Set("Content-Security-Policy", "script-src 'nonce-r4nd0m' 'strict-dynamic'")
	request := visitor()
	request.Set("Cookie", request.Get("Cookie")+"; mariner_seed=s1")
	html := render(pages, fixturePage, header, request)
	echo := echoOf(t, html)
	jsonCall(t, echo)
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

	// The call itself: the payload as JSON, the page's < > & as they are
	var call *http.Request
	var sent []byte
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call = r
		sent, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"html":"<p>rendered</p>","headers":{},"cookies":[],"islands":[],"rendered":true}`)
	}))
	defer stub.Close()
	stubbed := NewPages(Config{URL: stub.URL + "/cdn/_mariner/render", Secret: "s", Base: "/shop", Form: FormJSON})
	equal(t, render(stubbed, fixturePage, responseHeader(fixturePage), visitor()), "<p>rendered</p>")
	equal(t, []string{call.Method, call.URL.Path}, []string{"POST", "/cdn/_mariner/page"})
	equal(t, []string{call.Header.Get("Content-Type"), call.Header.Get("Accept"), call.Header.Get("Authorization")},
		[]string{"application/json", "application/json", "Bearer s"})
	contains(t, string(sent), `"html":"<!doctype html>`)
	var payload map[string]any
	if err := json.Unmarshal(sent, &payload); err != nil {
		t.Fatal(err)
	}
	equal(t, payload["html"], fixturePage)
	equal(t, payload["base"], "/shop")
	equal(t, payload["request"].(map[string]any)["url"], pageURL)
}

func TestForwardedHeadersAndCookiesInTheJSONForm(t *testing.T) {
	pages, _ := jsonPages(t, Config{ForwardHeaders: []string{"Cookie", "X-Private"}, ForwardCookies: []string{"mariner_release", "mariner_seed"}})
	html := render(pages, fixturePage, responseHeader(fixturePage), visitor())
	equal(t, echoOf(t, html)["request"].(map[string]any)["headers"], map[string]any{"cookie": "mariner_release=cart@v2", "x-private": "not forwarded"})
}

func TestPropsAndCargoAreReadBackInTheJSONForm(t *testing.T) {
	pages, _ := jsonPages(t, Config{})
	cargo, _ := Cargo("cart", map[string]string{"tip": tricky}, "")
	island, _ := Island("cart", map[string]string{"title": tricky}, IslandOptions{Fallback: "Loading", ID: "cart-1"})
	page := "<!doctype html><html><head>" + string(cargo) + "</head><body>" + string(island) + "</body></html>"
	echo := echoOf(t, render(pages, page, responseHeader(page), visitor()))
	equal(t, echo["islands"], []any{map[string]any{"app": "cart", "id": "cart-1", "props": map[string]any{"title": tricky}}})
	equal(t, echo["cargo"], map[string]any{"cart": map[string]any{"tip": tricky}})
}

func TestTheIslandsLeftToTheBrowserAreLoggedInTheJSONForm(t *testing.T) {
	pages, kept := jsonPages(t, Config{})
	broken, _ := Island("broken-cart", map[string]any{}, IslandOptions{Fallback: "fallback", ID: "b-1"})
	cart, _ := Island("cart", map[string]any{}, IslandOptions{})
	page := "<html><head></head><body>" + string(broken) + string(cart) + "</body></html>"
	html := render(pages, page, responseHeader(page), visitor())
	contains(t, html, `<mariner-island name="broken-cart"`)
	contains(t, html, `<fixture-render app="cart">`)
	equal(t, kept.all(), []string{"Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed"})
}

func TestNoJSONCallWithoutAnIsland(t *testing.T) {
	// The URL would fail: no call is made
	pages, kept := jsonPages(t, Config{URL: "http://127.0.0.1:1/_mariner/render"})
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

func TestAFailureInTheJSONFormLeavesTheIslandsToTheBrowser(t *testing.T) {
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
		{"bad JSON", "<!-- fixture:bad-json -->", "the answer is not JSON", func() Config { return Config{} }},
		{"no html", "<!-- fixture:bad-answer -->", "the answer has no html", func() Config { return Config{} }},
		{"a wrong secret", "", "the page endpoint answered 401", func() Config { return Config{Secret: "wrong"} }},
		{"a bad base", "", "MARINER_BASE is not a path starting with /: //elsewhere", func() Config { return Config{Base: "//elsewhere"} }},
		{"a charset it cannot read", "", "the page's charset shift_jis is not one Mariner reads", func() Config { return Config{} }},
	}
	for _, failure := range failures {
		t.Run(failure.name, func(t *testing.T) {
			pages, kept := jsonPages(t, failure.config())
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

func TestTheJSONTimeout(t *testing.T) {
	pages, kept := jsonPages(t, Config{Timeout: 300 * time.Millisecond})
	page := strings.Replace(fixturePage, "</body>", "<!-- fixture:delay=1500 --></body>", 1)
	started := time.Now()
	html := render(pages, page, responseHeader(page), visitor())
	if elapsed := time.Since(started); elapsed > 1200*time.Millisecond {
		t.Fatalf("the call took %s", elapsed)
	}
	contains(t, html, `<mariner-island name="cart"`)
	contains(t, kept.all()[0], "the page endpoint did not answer within 0.3 s")
}

func TestAPageInAnotherCharsetInTheJSONForm(t *testing.T) {
	pages, _ := jsonPages(t, Config{})
	island, _ := Island("cart", map[string]any{}, IslandOptions{})
	latin := []byte("<html><head></head><body><p>Caf\xe9</p>" + string(island) + "</body></html>")
	header := http.Header{"Content-Type": {"text/html; charset=iso-8859-1"}}
	body := pages.Render(context.Background(), latin, header, pageURL, visitor())
	if !strings.Contains(string(body), "<p>Caf\xe9</p>") {
		t.Fatalf("the page is not Latin-1: %q", body)
	}
	contains(t, string(body), `<fixture-render app="cart">`)
	equal(t, header.Get("Content-Length"), strconv.Itoa(len(body)))
	// A character Latin-1 lacks, from the answer, as a reference
	equal(t, string(encoded("é 漢", "iso-8859-1")), "\xe9 &#28450;")
}

func TestThePageForm(t *testing.T) {
	kept := &warnings{}
	previous := slog.Default()
	slog.SetDefault(slog.New(kept))
	t.Cleanup(func() { slog.SetDefault(previous) })
	unknownForm = sync.Once{}
	t.Setenv("MARINER_PAGE_FORM", "")
	os.Unsetenv("MARINER_PAGE_FORM")
	equal(t, ConfigFromEnv().Form, FormPipe)
	for value, form := range map[string]string{"": FormPipe, "pipe": FormPipe, " Pipe ": FormPipe, "json": FormJSON, " JSON ": FormJSON} {
		t.Setenv("MARINER_PAGE_FORM", value)
		equal(t, ConfigFromEnv().Form, form)
	}
	equal(t, kept.all(), []string(nil))
	// Anything else: the pipe, warned once
	t.Setenv("MARINER_PAGE_FORM", "soap")
	equal(t, ConfigFromEnv().Form, FormPipe)
	t.Setenv("MARINER_PAGE_FORM", "xml")
	equal(t, ConfigFromEnv().Form, FormPipe)
	equal(t, kept.all(), []string{"Mariner: MARINER_PAGE_FORM=soap is not pipe or json; the page goes through the pipe"})
	equal(t, []string{PageForm("Json"), PageForm("pipe"), PageForm("soap")}, []string{FormJSON, FormPipe, FormPipe})
	// In the code, any value but FormJSON is the pipe
	pages, _ := pagesFor(t, Config{Form: "soap"})
	equal(t, echoOf(t, render(pages, fixturePage, responseHeader(fixturePage), visitor()))["stream"], StreamBuffered)
}

func TestTheJSONFormIsBufferedOnly(t *testing.T) {
	for _, mode := range []string{StreamInOrder, StreamAnyOrder} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("MARINER_PAGE_FORM", "json")
			t.Setenv("MARINER_STREAM", mode)
			// The fake's, whatever the environment says
			t.Setenv("MARINER_RENDER_SECRET", fixtureSecret)
			t.Setenv("MARINER_BASE", "")
			t.Setenv("MARINER_PROXY", "")
			t.Setenv("MARINER_RENDER_SOCKET", "")
			server, kept := serve(t, ConfigFromEnv())
			for range 2 {
				page := get(t, server, "GET", "/page")
				jsonCall(t, echoOf(t, page.body))
				contains(t, page.body, `<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>`)
				equal(t, page.header.Get("Content-Length"), strconv.Itoa(len(page.body)))
				equal(t, page.header.Get("X-Accel-Buffering"), "")
				equal(t, page.header.Get("Cache-Control"), "no-store, private")
			}
			equal(t, kept.all(), []string{"Mariner: the JSON form is buffered only; MARINER_STREAM=" + mode + " is ignored"})
		})
	}
}

func TestAPageIsRenderedInTheJSONForm(t *testing.T) {
	server, kept := serve(t, Config{Base: "/shop", Form: FormJSON})
	page := get(t, server, "GET", "/page?x=1", "Cookie", "session=1", "Accept-Language", "hr")
	equal(t, page.status, 200)
	contains(t, page.body, `<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" src="/fixture/cart/navigator.js">`)
	contains(t, page.body, `<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>`)
	echo := echoOf(t, page.body)
	jsonCall(t, echo)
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

func TestTheVisitorsURLCanBeGivenInTheJSONForm(t *testing.T) {
	server, _ := serve(t, Config{Form: FormJSON}, func(m *Middleware) {
		m.RequestURL = func(r *http.Request) string { return "https://shop.example" + r.URL.RequestURI() }
	})
	equal(t, echoOf(t, get(t, server, "GET", "/page?x=1").body)["request"].(map[string]any)["url"], "https://shop.example/page?x=1")
}

func TestAFailingJSONEndpointLeavesThePageAsItWas(t *testing.T) {
	server, kept := serve(t, Config{Secret: "wrong", Form: FormJSON})
	page := get(t, server, "GET", "/page")
	equal(t, page.status, 200)
	contains(t, page.body, `<mariner-island name="cart" props="{&quot;count&quot;:2}" id="cart-1">Loading</mariner-island>`)
	equal(t, page.header.Get("Content-Length"), strconv.Itoa(len(page.body)))
	equal(t, page.header.Values("Set-Cookie"), []string{"session=1; Path=/"})
	lines := kept.all()
	equal(t, len(lines), 1)
	contains(t, lines[0], "the page endpoint answered 401")
}

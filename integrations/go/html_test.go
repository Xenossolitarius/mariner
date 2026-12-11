package mariner

import (
	"encoding/json"
	"html"
	"html/template"
	"regexp"
	"strings"
	"testing"
)

const tricky = "Fish & \"Chips\" <b> 'x' </script> \u2028\u2029 é 漢字"

func mustHTML(t *testing.T) func(template.HTML, error) string {
	return func(value template.HTML, err error) string {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return string(value)
	}
}

func TestTheIslandTag(t *testing.T) {
	got := mustHTML(t)(Island("cart", map[string]any{"count": 2}, IslandOptions{Fallback: "<p>Loading</p>", ID: "cart-1", Loading: "visible", Timeout: 2000}))
	want := `<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" loading="visible" timeout="2000"><p>Loading</p></mariner-island>`
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	client := mustHTML(t)(Island("cart", nil, IslandOptions{ClientOnly: true, Src: "/x/cart/navigator.js"}))
	if client != `<mariner-island name="cart" src="/x/cart/navigator.js"></mariner-island>` {
		t.Fatal(client)
	}
}

var propsAttribute = regexp.MustCompile(`props="([^"]*)"`)

func TestPropsAreEscapedAndReadBack(t *testing.T) {
	tag := mustHTML(t)(Island("cart", map[string]string{"title": tricky}, IslandOptions{}))
	for _, raw := range []string{"<b>", "</script", "\u2028", "\u2029", `"Chips"`, "'x'", "& "} {
		if strings.Contains(tag, raw) {
			t.Errorf("%q is in the tag unescaped: %s", raw, tag)
		}
	}
	if !strings.Contains(tag, `\u2028\u2029`) {
		t.Errorf("U+2028 and U+2029 are not JSON escapes: %s", tag)
	}
	// What a browser reads from the attribute, then JSON.parse
	attribute := html.UnescapeString(propsAttribute.FindStringSubmatch(tag)[1])
	var props map[string]string
	if err := json.Unmarshal([]byte(attribute), &props); err != nil {
		t.Fatal(err)
	}
	if props["title"] != tricky {
		t.Fatalf("read back %q", props["title"])
	}
}

func TestTheCargoScript(t *testing.T) {
	got := mustHTML(t)(Cargo(`a"b`, map[string]string{"tip": tricky}, `n"1`))
	if !strings.HasPrefix(got, `<script type="application/json" data-mariner="cargo" data-app="a&quot;b" nonce="n&quot;1">`) {
		t.Fatal(got)
	}
	text := strings.TrimSuffix(strings.SplitN(got, ">", 2)[1], "</script>")
	for _, raw := range []string{"<", "\u2028", "\u2029"} {
		if strings.Contains(text, raw) {
			t.Errorf("%q is in the script unescaped: %s", raw, text)
		}
	}
	if !strings.Contains(text, `\u003c/script`) {
		t.Errorf("< is not a JSON escape: %s", text)
	}
	var data map[string]string
	if err := json.Unmarshal([]byte(text), &data); err != nil {
		t.Fatal(err)
	}
	if data["tip"] != tricky {
		t.Fatalf("read back %q", data["tip"])
	}
	if bare := mustHTML(t)(Cargo("cart", nil, "")); bare != `<script type="application/json" data-mariner="cargo" data-app="cart">null</script>` {
		t.Fatal(bare)
	}
}

func TestExtraAttributes(t *testing.T) {
	got := mustHTML(t)(Island("cart", nil, IslandOptions{Attributes: []Attribute{
		{"class", `wide "x"`}, {"hidden", true}, {"data-empty", ""}, {"data-off", false}, {"data-nil", nil},
		{"data-n", 3}, {"NAME", "ignored"}, {"ssr", true},
	}}))
	want := `<mariner-island ssr name="cart" class="wide &quot;x&quot;" hidden data-empty data-n="3"></mariner-island>`
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	if _, err := Island("cart", nil, IslandOptions{Attributes: []Attribute{{`on"x`, "1"}}}); err == nil {
		t.Fatal("a bad attribute name was written")
	}
}

func TestPropsAreAJSONObject(t *testing.T) {
	for _, props := range []any{[]int{1}, "text", 3} {
		if _, err := Island("cart", props, IslandOptions{}); err == nil {
			t.Errorf("props %v were taken", props)
		}
	}
	type cart struct {
		Count int `json:"count"`
	}
	if got := mustHTML(t)(IslandStart("cart", cart{2}, IslandOptions{})); got != `<mariner-island ssr name="cart" props="{&quot;count&quot;:2}">` {
		t.Fatal(got)
	}
	var none map[string]any
	if got := mustHTML(t)(IslandStart("cart", none, IslandOptions{})); got != `<mariner-island ssr name="cart">` {
		t.Fatal(got)
	}
	if got := mustHTML(t)(IslandStart("cart", json.RawMessage(`{"a": "<\u2028>"}`), IslandOptions{})); got != `<mariner-island ssr name="cart" props="{&quot;a&quot;:&quot;\u003c\u2028\u003e&quot;}">` {
		t.Fatal(got)
	}
}

func TestTheTemplateFunctions(t *testing.T) {
	page := template.Must(template.New("page").Funcs(FuncMap()).Parse(`<head>{{ marinerCargo "cart" .Cargo .Nonce }}</head>` +
		`<body>{{ marinerIsland "cart" .Props "id" "cart-1" "fallback" .Text "timeout" 500 "class" "wide" "hidden" true }}` +
		`{{ marinerIsland "menu" nil "ssr" false "fallback" .HTML "loading" "idle" }}` +
		`{{ marinerIslandStart "cart" .Props "src" "/m/cart/navigator.js" }}<p>{{ .Text }}</p></mariner-island></body>`))
	var out strings.Builder
	err := page.Execute(&out, map[string]any{
		"Cargo": map[string]string{"tip": "<b>"}, "Nonce": "r4nd0m", "Props": map[string]int{"count": 2},
		"Text": "<Loading>", "HTML": template.HTML("<p>Menu</p>"),
	})
	if err != nil {
		t.Fatal(err)
	}
	want := `<head><script type="application/json" data-mariner="cargo" data-app="cart" nonce="r4nd0m">{"tip":"\u003cb\u003e"}</script></head>` +
		`<body><mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" timeout="500" class="wide" hidden>&lt;Loading&gt;</mariner-island>` +
		`<mariner-island name="menu" loading="idle"><p>Menu</p></mariner-island>` +
		`<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/m/cart/navigator.js"><p>&lt;Loading&gt;</p></mariner-island></body>`
	if out.String() != want {
		t.Fatalf("got  %s\nwant %s", out.String(), want)
	}
	for _, bad := range []string{`{{ marinerIsland "cart" nil "id" }}`, `{{ marinerIsland "cart" nil "timeout" "soon" }}`, `{{ marinerIsland "cart" nil "ssr" "no" }}`, `{{ marinerIslandStart "cart" nil "fallback" "x" }}`} {
		var discard strings.Builder
		if err := template.Must(template.New("bad").Funcs(FuncMap()).Parse(bad)).Execute(&discard, nil); err == nil {
			t.Errorf("%s ran", bad)
		}
	}
}

func TestEscape(t *testing.T) {
	if got := Escape(`<a href="x">'&'</a>`); got != "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;" {
		t.Fatal(got)
	}
}

package mariner

import (
	"encoding/json"
	"fmt"
	"html/template"
	"regexp"
	"strconv"
	"strings"
)

// Attribute is an extra attribute of an island's tag: Value true or "" writes the name alone, false or nil nothing,
// anything else its text, attribute-escaped.
type Attribute struct {
	Name  string
	Value any
}

// IslandOptions are an island's options besides its name and props.
//
// Fallback is HTML the template made, written as it is (what the island shows until its app mounts). ClientOnly leaves
// out ssr: the island mounts in the browser only. Timeout is in milliseconds (0: none).
type IslandOptions struct {
	Fallback   template.HTML
	ID         string
	Src        string
	Loading    string
	Timeout    int
	ClientOnly bool
	Attributes []Attribute
}

var attributeName = regexp.MustCompile(`^[A-Za-z_:][A-Za-z0-9_:.-]*$`)

// The attributes the helper writes from its own options
var ownAttributes = map[string]bool{"ssr": true, "name": true, "props": true, "id": true, "src": true, "loading": true, "timeout": true}

var escaper = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;")

// Escape writes &, <, >, " and ' as character references: an attribute value or text.
func Escape(value string) string {
	return escaper.Replace(value)
}

// JSON as the render service writes it. Go's encoder already writes <, >, & and U+2028, U+2029 as JSON escapes.
func encodeJSON(value any) (string, error) {
	text, err := json.Marshal(value)
	if err != nil {
		return "", fmt.Errorf("mariner: %w", err)
	}
	return string(text), nil
}

// PropsJSON is an island's props as JSON text: a value that encodes to a JSON object (a map or a struct), else an
// error. nil (or a value encoding to null) is "": no props.
func PropsJSON(props any) (string, error) {
	if props == nil {
		return "", nil
	}
	text, err := encodeJSON(props)
	if err != nil || text == "null" {
		return "", err
	}
	if !strings.HasPrefix(text, "{") {
		return "", fmt.Errorf("mariner: an island's props are names and values (a JSON object), not %s", text)
	}
	return text, nil
}

// IslandStart writes an island's start tag, <mariner-island ssr name="…" props="…">: ssr first (ClientOnly: none),
// the props JSON in the attribute, HTML-escaped, then id, src, loading, timeout and the extra attributes (names
// checked, the helper's own names skipped). The template writes the fallback and </mariner-island> after it.
func IslandStart(name string, props any, options IslandOptions) (template.HTML, error) {
	var html strings.Builder
	html.WriteString("<mariner-island")
	if !options.ClientOnly {
		html.WriteString(" ssr")
	}
	html.WriteString(` name="` + Escape(name) + `"`)
	text, err := PropsJSON(props)
	if err != nil {
		return "", err
	}
	if text != "" {
		html.WriteString(` props="` + Escape(text) + `"`)
	}
	for _, attribute := range []Attribute{{"id", options.ID}, {"src", options.Src}, {"loading", options.Loading}} {
		if value := attribute.Value.(string); value != "" {
			html.WriteString(" " + attribute.Name + `="` + Escape(value) + `"`)
		}
	}
	if options.Timeout > 0 {
		html.WriteString(` timeout="` + strconv.Itoa(options.Timeout) + `"`)
	}
	for _, attribute := range options.Attributes {
		if !attributeName.MatchString(attribute.Name) {
			return "", fmt.Errorf("mariner: %q is no attribute name", attribute.Name)
		}
		if ownAttributes[strings.ToLower(attribute.Name)] {
			continue
		}
		switch value := attribute.Value.(type) {
		case nil:
		case bool:
			if value {
				html.WriteString(" " + attribute.Name)
			}
		case string:
			if value == "" {
				html.WriteString(" " + attribute.Name)
			} else {
				html.WriteString(" " + attribute.Name + `="` + Escape(value) + `"`)
			}
		default:
			html.WriteString(" " + attribute.Name + `="` + Escape(fmt.Sprint(value)) + `"`)
		}
	}
	html.WriteString(">")
	return template.HTML(html.String()), nil
}

// Island writes <mariner-island ssr name="…" props="…">fallback</mariner-island> (see IslandStart).
func Island(name string, props any, options IslandOptions) (template.HTML, error) {
	start, err := IslandStart(name, props, options)
	if err != nil {
		return "", err
	}
	return start + options.Fallback + "</mariner-island>", nil
}

// Cargo writes <script type="application/json" data-mariner="cargo" data-app="…">, the app's cargo for this page view,
// as Mariner's embeddedCargo writes it: the JSON not HTML-escaped (<, U+2028, U+2029 as JSON escapes), the app's
// name and the nonce attribute-escaped. An empty nonce writes none.
func Cargo(app string, data any, nonce string) (template.HTML, error) {
	text, err := encodeJSON(data)
	if err != nil {
		return "", err
	}
	nonceAttribute := ""
	if nonce != "" {
		nonceAttribute = ` nonce="` + Escape(nonce) + `"`
	}
	return template.HTML(`<script type="application/json" data-mariner="cargo" data-app="` + Escape(app) + `"` +
		nonceAttribute + ">" + text + "</script>"), nil
}

// FuncMap is the helpers for html/template (and text/template):
//
//	{{ marinerIsland "cart" .Props "id" "cart-1" "fallback" "Loading" "loading" "visible" "class" "wide" }}
//	{{ marinerIslandStart "cart" .Props }}<p>Loading</p></mariner-island>
//	{{ marinerCargo "cart" .Cargo .Nonce }}
//
// The options are names and values: fallback (a string is escaped, a template.HTML written as it is), id, src,
// loading, timeout, ssr (false: a client-only island), any other name an extra attribute, in order.
func FuncMap() template.FuncMap {
	return template.FuncMap{
		"marinerIsland": func(name string, props any, options ...any) (template.HTML, error) {
			parsed, err := islandOptions(options)
			if err != nil {
				return "", err
			}
			return Island(name, props, parsed)
		},
		"marinerIslandStart": func(name string, props any, options ...any) (template.HTML, error) {
			parsed, err := islandOptions(options)
			if err != nil {
				return "", err
			}
			if parsed.Fallback != "" {
				return "", fmt.Errorf("mariner: marinerIslandStart takes no fallback: write it after the tag")
			}
			return IslandStart(name, props, parsed)
		},
		"marinerCargo": func(app string, data any, nonce ...string) (template.HTML, error) {
			if len(nonce) > 1 {
				return "", fmt.Errorf("mariner: marinerCargo takes one nonce")
			}
			return Cargo(app, data, strings.Join(nonce, ""))
		},
	}
}

// The options of a template's call: names and values
func islandOptions(options []any) (IslandOptions, error) {
	var parsed IslandOptions
	if len(options)%2 != 0 {
		return parsed, fmt.Errorf("mariner: an island's options are names and values, an odd number given")
	}
	for i := 0; i < len(options); i += 2 {
		name, ok := options[i].(string)
		if !ok {
			return parsed, fmt.Errorf("mariner: an island's option name is a string, not %v", options[i])
		}
		value := options[i+1]
		var err error
		switch strings.ToLower(name) {
		case "fallback":
			switch fallback := value.(type) {
			case template.HTML:
				parsed.Fallback = fallback
			case nil:
			default:
				parsed.Fallback = template.HTML(Escape(fmt.Sprint(fallback)))
			}
		case "id":
			parsed.ID, err = stringOption(name, value)
		case "src":
			parsed.Src, err = stringOption(name, value)
		case "loading":
			parsed.Loading, err = stringOption(name, value)
		case "timeout":
			parsed.Timeout, err = milliseconds(value)
		case "ssr":
			ssr, ok := value.(bool)
			if !ok {
				err = fmt.Errorf("mariner: ssr is true or false, not %v", value)
			}
			parsed.ClientOnly = !ssr
		default:
			parsed.Attributes = append(parsed.Attributes, Attribute{Name: name, Value: value})
		}
		if err != nil {
			return parsed, err
		}
	}
	return parsed, nil
}

func stringOption(name string, value any) (string, error) {
	switch value := value.(type) {
	case nil:
		return "", nil
	case string:
		return value, nil
	case template.HTML, template.HTMLAttr, template.URL:
		return fmt.Sprint(value), nil
	}
	return "", fmt.Errorf("mariner: %s is a string, not %v", name, value)
}

func milliseconds(value any) (int, error) {
	switch value := value.(type) {
	case nil:
		return 0, nil
	case int:
		return value, nil
	case int64:
		return int(value), nil
	case string:
		if value == "" {
			return 0, nil
		}
		if number, err := strconv.Atoi(value); err == nil {
			return number, nil
		}
	}
	return 0, fmt.Errorf("mariner: timeout is a number of milliseconds, not %v", value)
}

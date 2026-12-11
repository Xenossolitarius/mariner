package mariner

import (
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// DefaultForwardHeaders are the request headers sent along with the page by default (Laravel's forward_headers).
var DefaultForwardHeaders = []string{"cookie", "mariner-release", "accept-language", "user-agent"}

// DefaultTimeout is how long the page endpoint has to answer by default.
const DefaultTimeout = 1500 * time.Millisecond

// How the page endpoint sends the page back (Config.Stream, MARINER_STREAM)
const (
	// StreamBuffered is the page rendered whole, then sent
	StreamBuffered = "buffered"
	// StreamInOrder is the page streamed top to bottom, each island in its place once its app's HTML came
	StreamInOrder = "in-order"
	// StreamAnyOrder is the page streamed with each island's fallback, then each app's HTML as its render finishes
	StreamAnyOrder = "any-order"
)

// How the page goes to the page endpoint (Config.Form, MARINER_PAGE_FORM)
const (
	// FormPipe is the pipe: the page's bytes as the call's body, the answer the page itself, copied as it arrives
	FormPipe = "pipe"
	// FormJSON is the JSON form: the page in a JSON payload, the answer JSON read whole (buffered only)
	FormJSON = "json"
)

// Config says where the render service is and what goes to it.
//
// URL is the render endpoint (…/_mariner/render, MARINER_RENDER_URL); the page endpoint is its sibling, the trailing
// /render replaced with /page. Empty: nothing is rendered on the server, the islands mount in the browser. Secret
// (MARINER_RENDER_SECRET) goes as Authorization: Bearer, Timeout (MARINER_RENDER_TIMEOUT, seconds) bounds the call
// until the answer's first byte (the JSON form: the whole answer), Base (MARINER_BASE) is the page base of the apps'
// routes, Stream (MARINER_STREAM) how the page comes back (StreamBuffered, StreamInOrder, StreamAnyOrder; "" buffered),
// Form (MARINER_PAGE_FORM) how it goes (FormPipe, FormJSON; any other value the pipe), Proxy (MARINER_PROXY) says
// Mariner is in front of every request (it renders the page itself). ForwardCookies: the cookies of the forwarded
// Cookie header (nil: all).
type Config struct {
	URL            string
	Secret         string
	Timeout        time.Duration
	Base           string
	Stream         string
	Form           string
	Proxy          bool
	ForwardHeaders []string
	ForwardCookies []string
}

// ConfigFromEnv gives the settings the environment gives, with the Laravel package's names. A MARINER_PAGE_FORM that
// is neither pipe nor json is warned about once (slog's default logger) and the pipe used.
func ConfigFromEnv() Config {
	form := os.Getenv("MARINER_PAGE_FORM")
	if text := strings.ToLower(strings.TrimSpace(form)); text != "" && text != FormPipe && text != FormJSON {
		unknownForm.Do(func() {
			slog.Warn("Mariner: MARINER_PAGE_FORM=" + strings.TrimSpace(form) + " is not pipe or json; the page goes through the pipe")
		})
	}
	return Config{
		URL:            strings.TrimSpace(os.Getenv("MARINER_RENDER_URL")),
		Secret:         strings.TrimSpace(os.Getenv("MARINER_RENDER_SECRET")),
		Timeout:        Seconds(os.Getenv("MARINER_RENDER_TIMEOUT")),
		Base:           strings.TrimSpace(os.Getenv("MARINER_BASE")),
		Stream:         StreamMode(os.Getenv("MARINER_STREAM")),
		Form:           PageForm(form),
		Proxy:          truthy(os.Getenv("MARINER_PROXY")),
		ForwardHeaders: append([]string(nil), DefaultForwardHeaders...),
	}
}

// A MARINER_PAGE_FORM the module does not know is warned about once in the process
var unknownForm sync.Once

// Seconds reads MARINER_RENDER_TIMEOUT's seconds; empty, not a number or not positive: DefaultTimeout.
func Seconds(value string) time.Duration {
	seconds, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
	if err != nil || seconds <= 0 || seconds > 1e6 {
		return DefaultTimeout
	}
	return time.Duration(seconds * float64(time.Second))
}

// StreamMode reads MARINER_STREAM as the Laravel package reads its stream setting: in-order is StreamInOrder;
// any-order, stream or a true value (1, true, on, yes) StreamAnyOrder; anything else StreamBuffered.
func StreamMode(value string) string {
	switch text := strings.ToLower(strings.TrimSpace(value)); {
	case text == StreamInOrder:
		return StreamInOrder
	case text == StreamAnyOrder || text == "stream" || truthy(text):
		return StreamAnyOrder
	}
	return StreamBuffered
}

// PageForm reads MARINER_PAGE_FORM: json (in any case) is FormJSON; pipe, nothing or anything else FormPipe.
func PageForm(value string) string {
	if strings.EqualFold(strings.TrimSpace(value), FormJSON) {
		return FormJSON
	}
	return FormPipe
}

func truthy(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "1", "true", "on", "yes":
		return true
	}
	return false
}

// PageURL is the page endpoint: URL's trailing /render replaced with /page; "" when URL is empty or ends otherwise
// (a failure: the islands mount in the browser).
func (c Config) PageURL() string {
	url := strings.TrimRight(strings.TrimSpace(c.URL), "/")
	if !strings.HasSuffix(url, "/render") {
		return ""
	}
	return strings.TrimSuffix(url, "render") + "page"
}

func (c Config) timeout() time.Duration {
	if c.Timeout <= 0 {
		return DefaultTimeout
	}
	return c.Timeout
}

func (c Config) forwardHeaders() []string {
	if c.ForwardHeaders == nil {
		return DefaultForwardHeaders
	}
	return c.ForwardHeaders
}

// Forwarded is the request headers that go with the page (names lower case): those ForwardHeaders lists (nil: the
// default ones), the Cookie header with only the cookies ForwardCookies names (nil: all); empty values left out.
func (c Config) Forwarded(request http.Header) map[string]string {
	forwarded := map[string]string{}
	for _, name := range c.forwardHeaders() {
		name = strings.ToLower(strings.TrimSpace(name))
		if name == "" {
			continue
		}
		separator := ", "
		if name == "cookie" {
			separator = "; "
		}
		value := strings.Join(request.Values(name), separator)
		if name == "cookie" && c.ForwardCookies != nil {
			var kept []string
			for _, pair := range strings.Split(value, ";") {
				pair = strings.TrimSpace(pair)
				cookie, _, _ := strings.Cut(pair, "=")
				for _, wanted := range c.ForwardCookies {
					if strings.TrimSpace(cookie) == wanted {
						kept = append(kept, pair)
						break
					}
				}
			}
			value = strings.Join(kept, "; ")
		}
		if value != "" {
			forwarded[name] = value
		}
	}
	return forwarded
}

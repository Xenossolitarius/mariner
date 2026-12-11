package mariner

import (
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// DefaultForwardHeaders are the request headers sent along with the page by default (Laravel's forward_headers).
var DefaultForwardHeaders = []string{"cookie", "mariner-release", "accept-language", "user-agent"}

// DefaultTimeout is how long the page endpoint has to answer by default.
const DefaultTimeout = 1500 * time.Millisecond

// Config says where the render service is and what goes to it.
//
// URL is the render endpoint (…/_mariner/render, MARINER_RENDER_URL); the page endpoint is its sibling, the trailing
// /render replaced with /page. Empty: nothing is rendered on the server, the islands mount in the browser. Secret
// (MARINER_RENDER_SECRET) goes as Authorization: Bearer, Timeout (MARINER_RENDER_TIMEOUT, seconds) bounds the whole
// call, Base (MARINER_BASE) is the page base of the apps' routes, Proxy (MARINER_PROXY) says Mariner is in front of
// every request (it renders the page itself). ForwardCookies: the cookies of the forwarded Cookie header (nil: all).
type Config struct {
	URL            string
	Secret         string
	Timeout        time.Duration
	Base           string
	Proxy          bool
	ForwardHeaders []string
	ForwardCookies []string
}

// ConfigFromEnv gives the settings the environment gives, with the Laravel package's names.
func ConfigFromEnv() Config {
	return Config{
		URL:            strings.TrimSpace(os.Getenv("MARINER_RENDER_URL")),
		Secret:         strings.TrimSpace(os.Getenv("MARINER_RENDER_SECRET")),
		Timeout:        Seconds(os.Getenv("MARINER_RENDER_TIMEOUT")),
		Base:           strings.TrimSpace(os.Getenv("MARINER_BASE")),
		Proxy:          truthy(os.Getenv("MARINER_PROXY")),
		ForwardHeaders: append([]string(nil), DefaultForwardHeaders...),
	}
}

// Seconds reads MARINER_RENDER_TIMEOUT's seconds; empty, not a number or not positive: DefaultTimeout.
func Seconds(value string) time.Duration {
	seconds, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
	if err != nil || seconds <= 0 || seconds > 1e6 {
		return DefaultTimeout
	}
	return time.Duration(seconds * float64(time.Second))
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

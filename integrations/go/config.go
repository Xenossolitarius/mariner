package mariner

import (
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"os"
	"regexp"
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
// Mariner is in front of every request (it renders the page itself). IslandRedirects (MARINER_ISLAND_REDIRECTS): a page
// whose island redirected while it rendered is a 302 to where it went, in place of the page (buffered pages only;
// false, the default: the page goes out and that island's app navigates in the browser). ForwardCookies: the cookies of the forwarded
// Cookie header (nil: all). Socket (MARINER_RENDER_SOCKET) is a Unix domain socket the calls connect to in place of
// URL's host and port (sail serve --render --socket <path>: Mariner on the same host); URL still names the path and
// the Host header, and the socket carries plain HTTP (an https URL is called as http). Empty: TCP, at URL.
// SocketBuffer (MARINER_RENDER_SOCKET_BUFFER) is the size, in bytes, each new socket connection's receive and send
// buffers are raised to before it connects (a larger one left alone): 0 is DefaultSocketBuffer, a negative value
// (SocketBufferOff) leaves the system's, a positive one is the size (at least 1024; a smaller one: one warning, then
// the default). macOS gives a Unix socket 8 KiB buffers; Linux's larger defaults are never lowered. TCP is untouched.
type Config struct {
	URL             string
	Socket          string
	SocketBuffer    int
	Secret          string
	Timeout         time.Duration
	Base            string
	Stream          string
	Form            string
	Proxy           bool
	IslandRedirects bool
	ForwardHeaders  []string
	ForwardCookies  []string
}

// DefaultSocketBuffer is the size a socket connection's buffers are raised to by default (Config.SocketBuffer 0):
// 128 KiB, TCP's on macOS.
const DefaultSocketBuffer = 128 << 10

// SocketBufferOff leaves a socket connection's buffers at the system's (Config.SocketBuffer; any negative value).
const SocketBufferOff = -1

// The smallest and largest sizes Config.SocketBuffer and MARINER_RENDER_SOCKET_BUFFER take (setsockopt's is a C int)
const (
	minSocketBuffer = 1024
	maxSocketBuffer = math.MaxInt32
)

// ConfigFromEnv gives the settings the environment gives, with the Laravel package's names. A MARINER_PAGE_FORM that
// is neither pipe nor json is warned about once (slog's default logger) and the pipe used; a
// MARINER_RENDER_SOCKET_BUFFER ParseSocketBuffer cannot read too, and the default used.
func ConfigFromEnv() Config {
	form := os.Getenv("MARINER_PAGE_FORM")
	if text := strings.ToLower(strings.TrimSpace(form)); text != "" && text != FormPipe && text != FormJSON {
		unknownForm.Do(func() {
			slog.Warn("Mariner: MARINER_PAGE_FORM=" + strings.TrimSpace(form) + " is not pipe or json; the page goes through the pipe")
		})
	}
	bufferSize := os.Getenv("MARINER_RENDER_SOCKET_BUFFER")
	buffer, err := ParseSocketBuffer(bufferSize)
	if err != nil {
		unknownBuffer.Do(func() {
			slog.Warn("Mariner: MARINER_RENDER_SOCKET_BUFFER=" + strings.TrimSpace(bufferSize) + " is not a size (bytes, or " +
				"a number with k or m, at least 1024) or off; the socket's buffers are raised to 128 KiB")
		})
	}
	return Config{
		URL:             strings.TrimSpace(os.Getenv("MARINER_RENDER_URL")),
		Socket:          strings.TrimSpace(os.Getenv("MARINER_RENDER_SOCKET")),
		SocketBuffer:    buffer,
		Secret:          strings.TrimSpace(os.Getenv("MARINER_RENDER_SECRET")),
		Timeout:         Seconds(os.Getenv("MARINER_RENDER_TIMEOUT")),
		Base:            strings.TrimSpace(os.Getenv("MARINER_BASE")),
		Stream:          StreamMode(os.Getenv("MARINER_STREAM")),
		Form:            PageForm(form),
		Proxy:           truthy(os.Getenv("MARINER_PROXY")),
		IslandRedirects: truthy(os.Getenv("MARINER_ISLAND_REDIRECTS")),
		ForwardHeaders:  append([]string(nil), DefaultForwardHeaders...),
	}
}

// A MARINER_PAGE_FORM the module does not know is warned about once in the process, and so is a socket buffer it
// cannot take (MARINER_RENDER_SOCKET_BUFFER, Config.SocketBuffer)
var unknownForm, unknownBuffer, smallBuffer sync.Once

// A socket buffer's size: a number (its fraction only with a unit), then k or m, with b or ib or alone
var bufferPattern = regexp.MustCompile(`^([0-9]+(\.[0-9]+)?)\s*(([km])(?:b|ib)?)?$`)

// ParseSocketBuffer reads MARINER_RENDER_SOCKET_BUFFER as a Config.SocketBuffer: empty is 0 (DefaultSocketBuffer);
// 0, off, none, false or no (any case) SocketBufferOff; a whole number of bytes, or a number with k or m (binary:
// 128k is 131072; kb, kib, mb and mib too), at least 1024, the size. Anything else: 0 and an error.
func ParseSocketBuffer(value string) (int, error) {
	text := strings.ToLower(strings.TrimSpace(value))
	switch text {
	case "":
		return 0, nil
	case "0", "off", "none", "false", "no":
		return SocketBufferOff, nil
	}
	size := -1.0
	if match := bufferPattern.FindStringSubmatch(text); match != nil {
		amount, _ := strconv.ParseFloat(match[1], 64)
		switch match[4] {
		case "":
			if match[2] == "" {
				size = amount
			}
		case "k":
			size = math.Floor(amount * (1 << 10))
		case "m":
			size = math.Floor(amount * (1 << 20))
		}
	}
	if size < minSocketBuffer || size > maxSocketBuffer {
		return 0, fmt.Errorf("%q is not a socket buffer size: bytes, or a number with k or m, at least 1024; or off",
			strings.TrimSpace(value))
	}
	return int(size), nil
}

// The size a socket connection's buffers are raised to; 0: the system's. A positive SocketBuffer below 1024 (or past
// a C int) is warned about once and the default used.
func (c Config) socketBuffer() int {
	switch {
	case c.SocketBuffer < 0:
		return 0
	case c.SocketBuffer == 0:
		return DefaultSocketBuffer
	case c.SocketBuffer < minSocketBuffer || c.SocketBuffer > maxSocketBuffer:
		smallBuffer.Do(func() {
			slog.Warn("Mariner: Config.SocketBuffer=" + strconv.Itoa(c.SocketBuffer) +
				" is not a size (at least 1024 bytes); the socket's buffers are raised to 128 KiB")
		})
		return DefaultSocketBuffer
	}
	return c.SocketBuffer
}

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

// The URL a call goes to: url, but http over a socket (it has no TLS), the host and path kept
func (c Config) callURL(url string) string {
	if strings.TrimSpace(c.Socket) != "" && len(url) > len("https://") && strings.EqualFold(url[:len("https://")], "https://") {
		return "http://" + url[len("https://"):]
	}
	return url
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

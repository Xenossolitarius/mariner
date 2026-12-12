package mariner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The page endpoint's own headers: the call's metadata, the answer's report
const (
	// URLHeader is the visitor's URL
	URLHeader = "Mariner-Url"
	// StreamHeader says how the page comes back (in-order, any-order; none: buffered)
	StreamHeader = "Mariner-Stream"
	// PageHeaderPrefix names the page's own response headers the answer depends on (Mariner-Page-Cache-Control,
	// Mariner-Page-Content-Security-Policy, Mariner-Page-Vary)
	PageHeaderPrefix = "Mariner-Page-"
	// IslandErrorsHeader is the answer's islands left to the browser, JSON: [{"app", "id", "error"}]
	IslandErrorsHeader = "Mariner-Island-Errors"
	// IslandRedirectHeader is where an island redirected while it rendered (a buffered answer's): Config.IslandRedirects
	IslandRedirectHeader = "Mariner-Island-Redirect"
)

// The call's own headers: a forwarded header of these names cannot go (Mariner would take it for the call's); every
// Mariner-* header but Mariner-Release is the call's too
var callHeaders = map[string]bool{
	"accept": true, "accept-encoding": true, "authorization": true, "connection": true, "content-length": true,
	"content-type": true, "expect": true, "host": true, "keep-alive": true, "proxy-authorization": true,
	"proxy-connection": true, "te": true, "trailer": true, "transfer-encoding": true, "upgrade": true,
}

func isCallHeader(name string) bool {
	name = strings.ToLower(name)
	return callHeaders[name] || strings.HasPrefix(name, "mariner-") && name != "mariner-release"
}

// PageEndpointError is a failed call: no URL, the network, the timeout, a status other than 200, an answer that is
// not a page (the pipe) or not one (the JSON form).
type PageEndpointError struct {
	Reason string
}

func (e *PageEndpointError) Error() string {
	return e.Reason
}

func failed(format string, values ...any) error {
	return &PageEndpointError{Reason: fmt.Sprintf(format, values...)}
}

// PageCall is one page for the page endpoint: its bytes go as the call's body, the rest as the call's headers.
type PageCall struct {
	// Page is the page's HTML in UTF-8
	Page []byte
	// URL is the visitor's URL
	URL string
	// Headers are the visitor's headers that go with it (names lower case: Config.Forwarded)
	Headers map[string]string
	// PageHeaders are the page's own response headers the answer depends on (cache-control,
	// content-security-policy, vary)
	PageHeaders map[string]string
	// Base is the page base of the apps' routes ("": none)
	Base string
	// Stream is how the page comes back: StreamBuffered (or ""), StreamInOrder, StreamAnyOrder
	Stream string
}

// IslandResult is what happened to one island, for the log (the JSON form).
type IslandResult struct {
	App    string
	ID     string
	Error  string
	Cached bool
}

// PageAnswer is what the page endpoint answered in the JSON form.
type PageAnswer struct {
	HTML string
	// CacheControl replaces the page's Cache-Control ("": the answer had none)
	CacheControl string
	// Vary's names are added to the page's Vary
	Vary string
	// Cookies are Set-Cookie values to append after the page's own
	Cookies  []string
	Islands  []IslandResult
	Rendered bool
	// Redirect is where an island redirected while it rendered, a path on the page's own origin or a URL ("": none
	// did); HTML is the page all the same, that island left to the browser
	Redirect string
}

// ParsePageAnswer reads the JSON form's answer, checked: html a string, headers an object of strings, cookies a list
// of strings, islands a list of objects.
func ParsePageAnswer(body []byte) (*PageAnswer, error) {
	var data any
	if err := json.Unmarshal(body, &data); err != nil {
		return nil, failed("the answer is not JSON (%v)", err)
	}
	object, _ := data.(map[string]any)
	html, ok := object["html"].(string)
	if !ok {
		return nil, failed("the answer has no html")
	}
	answer := &PageAnswer{HTML: html, Rendered: object["rendered"] != false}
	answer.Redirect, _ = object["redirect"].(string)
	if headers, present := object["headers"]; present && headers != nil {
		fields, ok := headers.(map[string]any)
		if !ok {
			return nil, failed("the answer's headers are not an object of strings")
		}
		for name, value := range fields {
			text, ok := value.(string)
			if !ok {
				return nil, failed("the answer's headers are not an object of strings")
			}
			switch name {
			case "cache-control":
				answer.CacheControl = text
			case "vary":
				answer.Vary = text
			}
		}
	}
	if cookies, present := object["cookies"]; present && cookies != nil {
		list, ok := cookies.([]any)
		if !ok {
			return nil, failed("the answer's cookies are not a list of strings")
		}
		for _, cookie := range list {
			text, ok := cookie.(string)
			if !ok {
				return nil, failed("the answer's cookies are not a list of strings")
			}
			answer.Cookies = append(answer.Cookies, text)
		}
	}
	if islands, present := object["islands"]; present && islands != nil {
		list, ok := islands.([]any)
		if !ok {
			return nil, failed("the answer's islands are not a list of objects")
		}
		for _, island := range list {
			fields, ok := island.(map[string]any)
			if !ok {
				return nil, failed("the answer's islands are not a list of objects")
			}
			result := IslandResult{}
			result.App, _ = fields["app"].(string)
			result.ID, _ = fields["id"].(string)
			result.Error, _ = fields["error"].(string)
			result.Cached, _ = fields["cached"].(bool)
			answer.Islands = append(answer.Islands, result)
		}
	}
	return answer, nil
}

// PagePayload is the JSON form's call (the page endpoint's JSON request).
type PagePayload struct {
	HTML    string            `json:"html"`
	Request PageRequest       `json:"request"`
	Headers map[string]string `json:"headers,omitempty"`
	Base    string            `json:"base,omitempty"`
}

// PageRequest is the visitor's request: its URL and the forwarded headers (names lower case).
type PageRequest struct {
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

// PageClient posts a page to Mariner's page endpoint (POST /{rootBase}/_mariner/page) with net/http: Pipe through the
// pipe, Post in the JSON form.
type PageClient struct {
	Config Config
	// HTTP is the client the calls go through (nil: one that follows no redirects)
	HTTP *http.Client
}

// NewPageClient is a client for config with its own http.Client, which follows no redirects: over
// http.DefaultTransport's connections, or with Config.Socket over that socket's (SocketTransport, its buffers by
// Config.SocketBuffer).
func NewPageClient(config Config) *PageClient {
	client := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	if socket := strings.TrimSpace(config.Socket); socket != "" {
		client.Transport = socketTransport(socket, config.socketBuffer())
	}
	return &PageClient{Config: config, HTTP: client}
}

// The transports by socket path and buffer size, one each for the process
var socketTransports sync.Map

type socketKey struct {
	path   string
	buffer int
}

// A socket connection whose buffers could not be read or raised is warned about once in the process (raiseBuffers)
var refusedBuffer sync.Once

// SocketTransport is the process's transport to the Unix domain socket at path: http.DefaultTransport's settings (its
// pool of kept connections, its timeouts), every connection dialed to the socket whatever the URL's host and port, its
// buffers raised to DefaultSocketBuffer, and no proxy (an environment's HTTP_PROXY is TCP's). One per path, so every
// client of it shares its kept connections (a Config.SocketBuffer of another size has a transport of its own).
func SocketTransport(path string) *http.Transport {
	return socketTransport(path, DefaultSocketBuffer)
}

// socketTransport is SocketTransport with each new connection's buffers raised to buffer before it connects (0: the
// system's); kept connections keep theirs, nothing is done per request
func socketTransport(path string, buffer int) *http.Transport {
	key := socketKey{path, buffer}
	if kept, ok := socketTransports.Load(key); ok {
		return kept.(*http.Transport)
	}
	transport := &http.Transport{}
	if standard, ok := http.DefaultTransport.(*http.Transport); ok {
		transport = standard.Clone()
	}
	transport.Proxy = nil
	dialer := &net.Dialer{Timeout: 30 * time.Second}
	if buffer > 0 {
		dialer.Control = raiseBuffers(buffer)
	}
	transport.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
		return dialer.DialContext(ctx, "unix", path)
	}
	kept, _ := socketTransports.LoadOrStore(key, transport)
	return kept.(*http.Transport)
}

// Pipe posts the page as it is and gives Mariner's answer once its headers came: a 200 HTML page whose body the
// caller reads as it arrives and closes. The timeout bounds the call until then (connecting, sending the page,
// Mariner's first byte); after it only ctx ends it (the visitor gone). Any failure is a PageEndpointError, the answer
// closed.
func (c *PageClient) Pipe(ctx context.Context, call PageCall) (*http.Response, error) {
	url := c.Config.PageURL()
	if url == "" {
		if strings.TrimSpace(c.Config.URL) == "" {
			return nil, failed("MARINER_RENDER_URL is not set")
		}
		return nil, failed("MARINER_RENDER_URL does not end with /render")
	}
	called, cancel := context.WithCancel(ctx)
	request, err := http.NewRequestWithContext(called, http.MethodPost, c.Config.callURL(url), bytes.NewReader(call.Page))
	if err != nil {
		cancel()
		return nil, failed("MARINER_RENDER_URL is not a URL (%v)", err)
	}
	header := request.Header
	for name, value := range call.Headers {
		if !isCallHeader(name) {
			header.Set(name, value)
		}
	}
	if _, given := header["User-Agent"]; !given {
		// None: Go's own would be taken for the visitor's
		header.Set("User-Agent", "")
	}
	for name, value := range call.PageHeaders {
		header.Set(PageHeaderPrefix+name, value)
	}
	header.Set("Content-Type", "text/html; charset=utf-8")
	header.Set(URLHeader, call.URL)
	if call.Base != "" {
		header.Set(BaseHeader, call.Base)
	}
	if stream := StreamMode(call.Stream); stream != StreamBuffered {
		header.Set(StreamHeader, stream)
	}
	if secret := strings.TrimSpace(c.Config.Secret); secret != "" {
		header.Set("Authorization", "Bearer "+secret)
	}
	client := c.HTTP
	if client == nil {
		client = NewPageClient(c.Config).HTTP
	}
	timeout := c.Config.timeout()
	late := time.AfterFunc(timeout, cancel)
	response, err := client.Do(request)
	timedOut := !late.Stop()
	if err == nil && timedOut {
		response.Body.Close()
		err = context.DeadlineExceeded
	}
	if err != nil {
		cancel()
		if timedOut && ctx.Err() == nil {
			return nil, failed("the page endpoint did not answer within %s s", strconv.FormatFloat(timeout.Seconds(), 'g', -1, 64))
		}
		return nil, failed("the page endpoint did not answer (%v)", unwrapped(err))
	}
	if response.StatusCode != http.StatusOK {
		answer, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
		response.Body.Close()
		cancel()
		return nil, failed("the page endpoint answered %d%s", response.StatusCode, errorOf(answer))
	}
	if kind := strings.ToLower(strings.TrimSpace(response.Header.Get("Content-Type"))); !strings.HasPrefix(kind, "text/html") {
		response.Body.Close()
		cancel()
		return nil, failed("the answer is not a page (Content-Type: %s)", kind)
	}
	response.Body = &answerBody{ReadCloser: response.Body, cancel: cancel}
	return response, nil
}

// Post makes one call in the JSON form (the page in the payload's html, Content-Type: application/json), the timeout
// bounding all of it (connecting, sending the page, the answer read whole); ctx ends it sooner (the visitor gone).
func (c *PageClient) Post(ctx context.Context, payload PagePayload) (*PageAnswer, error) {
	url := c.Config.PageURL()
	if url == "" {
		if strings.TrimSpace(c.Config.URL) == "" {
			return nil, failed("MARINER_RENDER_URL is not set")
		}
		return nil, failed("MARINER_RENDER_URL does not end with /render")
	}
	var body bytes.Buffer
	encoder := json.NewEncoder(&body)
	// The page as it is: Go's default writes every <, > and & as six bytes
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(payload); err != nil {
		return nil, failed("the page could not be sent (%v)", err)
	}
	timeout := c.Config.timeout()
	called, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(called, http.MethodPost, c.Config.callURL(url), &body)
	if err != nil {
		return nil, failed("MARINER_RENDER_URL is not a URL (%v)", err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	if secret := strings.TrimSpace(c.Config.Secret); secret != "" {
		request.Header.Set("Authorization", "Bearer "+secret)
	}
	client := c.HTTP
	if client == nil {
		client = NewPageClient(c.Config).HTTP
	}
	response, err := client.Do(request)
	var answer []byte
	if err == nil {
		answer, err = io.ReadAll(response.Body)
		response.Body.Close()
	}
	if err != nil {
		if errors.Is(called.Err(), context.DeadlineExceeded) && ctx.Err() == nil {
			return nil, failed("the page endpoint did not answer within %s s", strconv.FormatFloat(timeout.Seconds(), 'g', -1, 64))
		}
		return nil, failed("the page endpoint did not answer (%v)", unwrapped(err))
	}
	if response.StatusCode != http.StatusOK {
		return nil, failed("the page endpoint answered %d%s", response.StatusCode, errorOf(answer))
	}
	return ParsePageAnswer(answer)
}

// The answer's body, ending the call's context once closed
type answerBody struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (b *answerBody) Close() error {
	err := b.ReadCloser.Close()
	b.cancel()
	return err
}

// The error under net/http's "Post "…": " prefix
func unwrapped(err error) error {
	if inner := errors.Unwrap(err); inner != nil {
		return inner
	}
	return err
}

// The error of an error answer, ": …", or nothing
func errorOf(body []byte) string {
	var answer struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(body, &answer) != nil || answer.Error == "" {
		return ""
	}
	return ": " + answer.Error
}

package mariner

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"
)

const (
	// ProxyHeader is the request header Mariner in front sends (sail serve --proxy, sail dev --proxy)
	ProxyHeader = "Mariner-Proxy"
	// BaseHeader is the response header telling Mariner in front the page base
	BaseHeader = "Mariner-Base"
	// RedirectsHeader is the response header telling Mariner in front to answer an island's redirect as the page's
	RedirectsHeader = "Mariner-Island-Redirects"
)

// The page's headers a redirect in its place does not carry: they say what the body is
var bodyHeaders = []string{
	"Content-Disposition", "Content-Encoding", "Content-Language", "Content-Length", "Content-Type", "ETag", "Last-Modified",
}

// The page headers the answer depends on
var pageHeaders = []string{"cache-control", "content-security-policy", "vary"}

var (
	islandPattern = regexp.MustCompile(`(?i)<mariner-island`)
	charsetParam  = regexp.MustCompile(`(?i)charset\s*=\s*"?([^\s;"]+)`)
	// The island helper's exact form, which the failure path turns into a client-only island
	ssrForm    = []byte("<mariner-island ssr ")
	clientForm = []byte("<mariner-island ")
)

// Pages is the page endpoint's side in the backend: Write sends a page's bytes to the page endpoint and writes what
// it answers, the page with its ssr islands rendered, or the page as it was with those islands left to the browser.
// It never takes the page down. Config.Form chooses the call: the pipe (FormPipe, the default) or the JSON form
// (FormJSON, buffered only).
type Pages struct {
	Config Config
	Client *PageClient
	// Logger gets the warnings (nil: slog's default)
	Logger *slog.Logger
	// The JSON form with a streamed Config.Stream is warned about once
	bufferedOnly sync.Once
}

// NewPages is the core for config, with its own client.
func NewPages(config Config) *Pages {
	return &Pages{Config: config, Client: NewPageClient(config)}
}

func (p *Pages) warn(message string) {
	logger := p.Logger
	if logger == nil {
		logger = slog.Default()
	}
	logger.Warn(message)
}

// IsHTML says the response is an HTML page (or of no type), not a download.
func IsHTML(header http.Header) bool {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(header.Get("Content-Disposition"))), "attachment") {
		return false
	}
	kind := strings.ToLower(strings.TrimSpace(header.Get("Content-Type")))
	return kind == "" || strings.HasPrefix(kind, "text/html")
}

// IsPage says the middleware renders the response: a 200 HTML page to a request that is not HEAD, not compressed,
// not a file (a response with Accept-Ranges, which http.ServeContent and http.FileServer send).
func IsPage(method string, status int, header http.Header) bool {
	if strings.EqualFold(method, http.MethodHead) || status != http.StatusOK || !IsHTML(header) {
		return false
	}
	encoding := strings.ToLower(strings.TrimSpace(header.Get("Content-Encoding")))
	ranges := strings.ToLower(strings.TrimSpace(header.Get("Accept-Ranges")))
	return (encoding == "" || encoding == "identity") && (ranges == "" || ranges == "none")
}

// Proxied says Mariner is in front (the request's Mariner-Proxy header, or Config.Proxy): it renders the page.
func (p *Pages) Proxied(request http.Header) bool {
	return p.Config.Proxy || strings.TrimSpace(request.Get(ProxyHeader)) != ""
}

// ForProxy sets Mariner-Base on an HTML response, when a base is configured, and Mariner-Island-Redirects with
// Config.IslandRedirects, unless it has them.
func (p *Pages) ForProxy(header http.Header) {
	if !IsHTML(header) {
		return
	}
	if base := strings.TrimSpace(p.Config.Base); base != "" && header.Get(BaseHeader) == "" {
		header.Set(BaseHeader, base)
	}
	if p.Config.IslandRedirects && header.Get(RedirectsHeader) == "" {
		header.Set(RedirectsHeader, "1")
	}
}

// Write writes the page to w with its ssr islands rendered, as the page endpoint sends it back: the status (200),
// w.Header() (the page's response headers) with the answer's Cache-Control, its Vary names, its cookies and its
// Content-Length, then the answer's body as it arrives (flushed as it comes when Mariner streams it). Until Mariner's
// first byte any failure writes the page as it was, every <mariner-island ssr a client-only island, and logs one
// warning; a page without <mariner-island (in any case) goes out as it is, no call made. After that byte the answer is
// the page: one that breaks off leaves it cut short, logs one warning and returns the error (abort the response with
// panic(http.ErrAbortHandler), as the middleware does, so the browser and any cache see it incomplete). url is the
// visitor's URL, request their headers; ctx ends the call (the visitor gone).
//
// With Config.IslandRedirects, a page whose island redirected while it rendered is a 302 to where it went instead: no
// body, Cache-Control no-store, the page's other headers and cookies and the answer's cookies (buffered answers only).
//
// With Config.Form FormJSON the page goes in the JSON form instead (one call, its answer read whole within the
// timeout): the page written with its Content-Length, or as it was on any failure; it never returns an error. It is
// buffered only: a streamed Config.Stream is warned about once and ignored.
func (p *Pages) Write(ctx context.Context, w http.ResponseWriter, body []byte, url string, request http.Header) error {
	return p.write(ctx, w, body, url, request, p.Config.IslandRedirects)
}

func (p *Pages) write(ctx context.Context, w http.ResponseWriter, body []byte, url string, request http.Header, redirects bool) error {
	header := w.Header()
	if !islandPattern.Match(body) {
		writePage(w, body)
		return nil
	}
	if p.Config.Form == FormJSON {
		page, redirect := p.renderJSON(ctx, body, header, url, request, redirects)
		if redirect != "" {
			w.WriteHeader(http.StatusFound)
			return nil
		}
		writePage(w, page)
		return nil
	}
	answer, limit, err := p.call(ctx, body, header, url, request)
	if err != nil {
		p.warn("Mariner: the page endpoint failed, the page's islands render in the browser: " + err.Error())
		writePage(w, WithoutSSR(body, header))
		return nil
	}
	defer answer.Body.Close()
	if location := answer.Header.Get(IslandRedirectHeader); redirects && location != "" {
		// The page read to its end and left: the connection is kept for the next call
		_, _ = io.Copy(io.Discard, answer.Body)
		redirectTo(header, location, answer.Header.Values("Set-Cookie"))
		w.WriteHeader(http.StatusFound)
		return nil
	}
	buffer := copyBuffers.Get().(*[]byte)
	defer copyBuffers.Put(buffer)
	// Nothing is written before the answer's first part came: an answer that ends before it is a failure too
	n, readErr := answer.Body.Read(*buffer)
	if n == 0 && readErr != nil {
		reason := "the answer is empty"
		if readErr != io.EOF {
			reason = "the answer broke off before its first byte (" + readErr.Error() + ")"
		}
		p.warn("Mariner: the page endpoint failed, the page's islands render in the browser: " + reason)
		writePage(w, WithoutSSR(body, header))
		return nil
	}
	p.apply(answer, header, limit)
	w.WriteHeader(http.StatusOK)
	var out io.Writer = w
	var charset *charsetWriter
	if limit >= 0 {
		charset = &charsetWriter{w: w, limit: limit}
		out = charset
	}
	var controller *http.ResponseController
	if answer.ContentLength < 0 {
		// Streamed: each part goes out as it comes
		controller = http.NewResponseController(w)
	}
	for {
		if n > 0 {
			if _, err := out.Write((*buffer)[:n]); err != nil {
				// The visitor gone
				return nil
			}
			if controller != nil {
				_ = controller.Flush()
			}
		}
		if readErr == io.EOF {
			if charset != nil {
				_ = charset.finish()
			}
			return nil
		}
		if readErr != nil {
			if ctx.Err() != nil {
				return nil
			}
			p.warn("Mariner: the page endpoint's answer broke off, the page is cut short: " + readErr.Error())
			// What came goes out before the caller aborts the response
			_ = http.NewResponseController(w).Flush()
			return readErr
		}
		n, readErr = answer.Body.Read(*buffer)
	}
}

// Render is Write into memory, for a caller that needs the page's bytes (the answer read whole): header (changed in
// place) gets the answer's headers and the page's Content-Length. It never fails: an answer that broke off gives the
// page as far as it came. Either form (Config.Form). Config.IslandRedirects does not apply: it gives the page.
func (p *Pages) Render(ctx context.Context, body []byte, header http.Header, url string, request http.Header) []byte {
	page := &pageBuffer{header: header}
	_ = p.write(ctx, page, body, url, request, false)
	header.Set("Content-Length", strconv.Itoa(page.body.Len()))
	return page.body.Bytes()
}

// The call: the page in UTF-8 with its metadata; the limit of the page's charset for the answer (-1: UTF-8 itself)
func (p *Pages) call(ctx context.Context, body []byte, header http.Header, url string, request http.Header) (*http.Response, rune, error) {
	charset := "utf-8"
	if match := charsetParam.FindStringSubmatch(header.Get("Content-Type")); match != nil {
		charset = strings.ToLower(match[1])
	}
	page, limit, err := utf8Page(body, charset)
	if err != nil {
		return nil, 0, err
	}
	call := PageCall{Page: page, URL: url, Headers: p.Config.Forwarded(request), Stream: p.Config.Stream}
	for _, name := range pageHeaders {
		if value := joined(header, name); value != "" {
			if call.PageHeaders == nil {
				call.PageHeaders = map[string]string{}
			}
			call.PageHeaders[name] = value
		}
	}
	if base := strings.TrimSpace(p.Config.Base); base != "" {
		if !strings.HasPrefix(base, "/") || strings.HasPrefix(base, "//") {
			return nil, 0, failed("MARINER_BASE is not a path starting with /: %s", base)
		}
		call.Base = base
	}
	client := p.Client
	if client == nil {
		client = NewPageClient(p.Config)
	}
	answer, err := client.Pipe(ctx, call)
	return answer, limit, err
}

// The JSON form: the page with its ssr islands rendered, header (changed in place) with the answer's Cache-Control,
// its Vary names, its cookies and the new Content-Length; on any failure the page as it was with every
// <mariner-island ssr a client-only island, and one warning. With redirects, an island's redirect in place of the page:
// where to, header the redirect's
func (p *Pages) renderJSON(ctx context.Context, body []byte, header http.Header, url string, request http.Header, redirects bool) ([]byte, string) {
	p.bufferedOnly.Do(func() {
		if stream := StreamMode(p.Config.Stream); stream != StreamBuffered {
			p.warn("Mariner: the JSON form is buffered only; MARINER_STREAM=" + stream + " is ignored")
		}
	})
	rendered, redirect, err := p.post(ctx, body, header, url, request, redirects)
	if err != nil {
		p.warn("Mariner: the page endpoint failed, the page's islands render in the browser: " + err.Error())
		return WithoutSSR(body, header), ""
	}
	return rendered, redirect
}

// The JSON form's call: the page decoded with its charset, the payload, the answer applied to header and written
// back in the page's charset; the islands left to the browser one warning. With redirects, an island's redirect in
// place of the page: where to, header the redirect's
func (p *Pages) post(ctx context.Context, body []byte, header http.Header, url string, request http.Header, redirects bool) ([]byte, string, error) {
	charset := "utf-8"
	if match := charsetParam.FindStringSubmatch(header.Get("Content-Type")); match != nil {
		charset = strings.ToLower(match[1])
	}
	html, err := decoded(body, charset)
	if err != nil {
		return nil, "", err
	}
	payload := PagePayload{HTML: html, Request: PageRequest{URL: url, Headers: p.Config.Forwarded(request)}}
	for _, name := range pageHeaders {
		if value := joined(header, name); value != "" {
			if payload.Headers == nil {
				payload.Headers = map[string]string{}
			}
			payload.Headers[name] = value
		}
	}
	if base := strings.TrimSpace(p.Config.Base); base != "" {
		if !strings.HasPrefix(base, "/") || strings.HasPrefix(base, "//") {
			return nil, "", failed("MARINER_BASE is not a path starting with /: %s", base)
		}
		payload.Base = base
	}
	client := p.Client
	if client == nil {
		client = NewPageClient(p.Config)
	}
	answer, err := client.Post(ctx, payload)
	if err != nil {
		return nil, "", err
	}
	if redirects && answer.Redirect != "" {
		redirectTo(header, answer.Redirect, answer.Cookies)
		return nil, answer.Redirect, nil
	}
	page := encoded(answer.HTML, charset)
	if answer.CacheControl != "" {
		header.Set("Cache-Control", answer.CacheControl)
	}
	if answer.Vary != "" {
		if vary := MergedVary(joined(header, "vary"), answer.Vary); vary != "" {
			header.Set("Vary", vary)
		}
	}
	for _, cookie := range answer.Cookies {
		header.Add("Set-Cookie", cookie)
	}
	header.Set("Content-Length", strconv.Itoa(len(page)))
	var left []string
	for _, island := range answer.Islands {
		if island.Error == "" {
			continue
		}
		name := island.App
		if island.ID != "" {
			name += " (" + island.ID + ")"
		}
		left = append(left, name+": "+island.Error)
	}
	if len(left) > 0 {
		p.warn("Mariner: islands left to the browser: " + strings.Join(left, "; "))
	}
	return page, "", nil
}

// The page's headers made a redirect's in its place: where to, never stored, without what says what the body is
func redirectTo(header http.Header, location string, cookies []string) {
	for _, name := range bodyHeaders {
		header.Del(name)
	}
	header.Set("Location", location)
	header.Set("Cache-Control", "no-store")
	for _, cookie := range cookies {
		header.Add("Set-Cookie", cookie)
	}
}

// The answer's headers on the page's: Cache-Control replaced, Vary merged, Set-Cookie added, X-Accel-Buffering,
// Content-Length the answer's (none when it streams or the page is written in another charset); its islands left to
// the browser one warning
func (p *Pages) apply(answer *http.Response, header http.Header, limit rune) {
	if value := joined(answer.Header, "cache-control"); value != "" {
		header.Set("Cache-Control", value)
	}
	if value := joined(answer.Header, "vary"); value != "" {
		if vary := MergedVary(joined(header, "vary"), value); vary != "" {
			header.Set("Vary", vary)
		}
	}
	for _, cookie := range answer.Header.Values("Set-Cookie") {
		header.Add("Set-Cookie", cookie)
	}
	if value := answer.Header.Get("X-Accel-Buffering"); value != "" {
		header.Set("X-Accel-Buffering", value)
	}
	header.Del("Content-Length")
	if answer.ContentLength >= 0 && limit < 0 {
		header.Set("Content-Length", strconv.FormatInt(answer.ContentLength, 10))
	}
	if report := answer.Header.Get(IslandErrorsHeader); report != "" {
		p.warn("Mariner: islands left to the browser: " + islandErrors(report))
	}
}

// The islands of Mariner-Island-Errors, "app (id): error; …" (the header as it came when it is not that JSON)
func islandErrors(report string) string {
	var islands []struct {
		App   string `json:"app"`
		ID    string `json:"id"`
		Error string `json:"error"`
	}
	if json.Unmarshal([]byte(report), &islands) != nil {
		return report
	}
	left := make([]string, 0, len(islands))
	for _, island := range islands {
		name := island.App
		if island.ID != "" {
			name += " (" + island.ID + ")"
		}
		left = append(left, name+": "+island.Error)
	}
	return strings.Join(left, "; ")
}

// The page as it is, with its Content-Length
func writePage(w http.ResponseWriter, body []byte) {
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

var copyBuffers = sync.Pool{New: func() any {
	buffer := make([]byte, 32<<10)
	return &buffer
}}

// A ResponseWriter into memory (Render's)
type pageBuffer struct {
	header http.Header
	body   bytes.Buffer
}

func (b *pageBuffer) Header() http.Header            { return b.header }
func (b *pageBuffer) Write(data []byte) (int, error) { return b.body.Write(data) }
func (b *pageBuffer) WriteHeader(int)                {}

// WithoutSSR turns every <mariner-island ssr into <mariner-island : those islands mount in the browser. A
// Content-Length in header is updated.
func WithoutSSR(body []byte, header http.Header) []byte {
	if !bytes.Contains(body, ssrForm) {
		return body
	}
	body = bytes.ReplaceAll(body, ssrForm, clientForm)
	if header.Get("Content-Length") != "" {
		header.Set("Content-Length", strconv.Itoa(len(body)))
	}
	return body
}

// MergedVary is the page's Vary with the answer's names added (once each, in any case; * stays *).
func MergedVary(current, vary string) string {
	var names []string
	known := map[string]bool{}
	for _, name := range strings.Split(current, ",") {
		if name = strings.TrimSpace(name); name != "" {
			if name == "*" {
				return current
			}
			names = append(names, name)
			known[strings.ToLower(name)] = true
		}
	}
	added := false
	for _, name := range strings.Split(vary, ",") {
		if name = strings.TrimSpace(name); name != "" && !known[strings.ToLower(name)] {
			names = append(names, name)
			known[strings.ToLower(name)] = true
			added = true
		}
	}
	if !added {
		return current
	}
	return strings.Join(names, ", ")
}

// Every value of a header joined with ", " ("" when there is none)
func joined(header http.Header, name string) string {
	return strings.Join(header.Values(name), ", ")
}

// The page in UTF-8, as the page endpoint takes it, and the largest character of its charset (-1: UTF-8 itself): a
// UTF-8 page as it is, US-ASCII checked, ISO-8859-1 converted; the standard library reads no other charset
func utf8Page(body []byte, charset string) ([]byte, rune, error) {
	switch charset {
	case "utf-8", "utf8":
		return body, -1, nil
	case "us-ascii", "ascii":
		if !utf8.Valid(body) {
			return nil, 0, failed("the page is not %s text", charset)
		}
		return body, 0x7f, nil
	case "iso-8859-1", "latin1", "l1", "iso_8859-1":
		page := make([]byte, 0, len(body)+len(body)/8)
		for _, b := range body {
			page = utf8.AppendRune(page, rune(b))
		}
		return page, 0xff, nil
	}
	return nil, 0, failed("the page's charset %s is not one Mariner reads (UTF-8, ISO-8859-1)", charset)
}

// The page's text for the JSON form: UTF-8 (or US-ASCII) and ISO-8859-1, the charsets the standard library reads
func decoded(body []byte, charset string) (string, error) {
	switch charset {
	case "utf-8", "utf8", "us-ascii", "ascii":
		if !utf8.Valid(body) {
			return "", failed("the page is not %s text", charset)
		}
		return string(body), nil
	case "iso-8859-1", "latin1", "l1", "iso_8859-1":
		runes := make([]rune, len(body))
		for i, b := range body {
			runes[i] = rune(b)
		}
		return string(runes), nil
	}
	return "", failed("the page's charset %s is not one Mariner reads (UTF-8, ISO-8859-1)", charset)
}

// The JSON form's answer in the page's charset, the characters it lacks as character references
func encoded(html, charset string) []byte {
	limit := rune(-1)
	switch charset {
	case "us-ascii", "ascii":
		limit = 0x7f
	case "iso-8859-1", "latin1", "l1", "iso_8859-1":
		limit = 0xff
	}
	if limit < 0 {
		return []byte(html)
	}
	page := make([]byte, 0, len(html))
	for _, r := range html {
		if r <= limit {
			page = append(page, byte(r))
		} else {
			page = fmt.Appendf(page, "&#%d;", r)
		}
	}
	return page
}

// charsetWriter writes UTF-8 in a charset of one byte per character up to limit, a character it lacks as a character
// reference; a character split between two writes is kept for the next
type charsetWriter struct {
	w     io.Writer
	limit rune
	carry []byte
	out   []byte
}

func (c *charsetWriter) Write(data []byte) (int, error) {
	text := data
	if len(c.carry) > 0 {
		text = append(c.carry, data...)
		c.carry = nil
	}
	c.out = c.out[:0]
	for len(text) > 0 {
		if !utf8.FullRune(text) {
			c.carry = append([]byte(nil), text...)
			break
		}
		r, size := utf8.DecodeRune(text)
		text = text[size:]
		if r <= c.limit {
			c.out = append(c.out, byte(r))
		} else {
			c.out = fmt.Appendf(c.out, "&#%d;", r)
		}
	}
	if _, err := c.w.Write(c.out); err != nil {
		return 0, err
	}
	return len(data), nil
}

// finish writes a character the answer left unfinished (as U+FFFD's reference)
func (c *charsetWriter) finish() error {
	if len(c.carry) == 0 {
		return nil
	}
	c.carry = nil
	_, err := c.w.Write([]byte("&#65533;"))
	return err
}

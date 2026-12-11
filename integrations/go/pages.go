package mariner

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	// ProxyHeader is the request header Mariner in front sends (sail serve --proxy, sail dev --proxy)
	ProxyHeader = "Mariner-Proxy"
	// BaseHeader is the response header telling Mariner in front the page base
	BaseHeader = "Mariner-Base"
)

// The page headers the answer depends on
var pageHeaders = []string{"cache-control", "content-security-policy", "vary"}

var (
	islandPattern = regexp.MustCompile(`(?i)<mariner-island`)
	charsetParam  = regexp.MustCompile(`(?i)charset\s*=\s*"?([^\s;"]+)`)
	// The island helper's exact form, which the failure path turns into a client-only island
	ssrForm    = []byte("<mariner-island ssr ")
	clientForm = []byte("<mariner-island ")
)

// Pages is the page endpoint's side in the backend: Render takes a page's bytes and its response headers and gives
// them back, its ssr islands rendered, or as they were with those islands left to the browser. It never fails.
type Pages struct {
	Config Config
	Client *PageClient
	// Logger gets the warnings (nil: slog's default)
	Logger *slog.Logger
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

// ForProxy sets Mariner-Base on an HTML response, when a base is configured, unless it has one.
func (p *Pages) ForProxy(header http.Header) {
	base := strings.TrimSpace(p.Config.Base)
	if base != "" && IsHTML(header) && header.Get(BaseHeader) == "" {
		header.Set(BaseHeader, base)
	}
}

// Render gives the page with its ssr islands rendered: header (changed in place) gets the answer's Cache-Control,
// its Vary names, its cookies and the new Content-Length. On any failure: the page as it was with every
// <mariner-island ssr a client-only island, and one warning. url is the visitor's URL, request their headers; ctx
// ends the call sooner (the visitor gone).
func (p *Pages) Render(ctx context.Context, body []byte, header http.Header, url string, request http.Header) []byte {
	if !islandPattern.Match(body) {
		return body
	}
	rendered, err := p.render(ctx, body, header, url, request)
	if err != nil {
		p.warn("Mariner: the page endpoint failed, the page's islands render in the browser: " + err.Error())
		return WithoutSSR(body, header)
	}
	return rendered
}

func (p *Pages) render(ctx context.Context, body []byte, header http.Header, url string, request http.Header) ([]byte, error) {
	charset := "utf-8"
	if match := charsetParam.FindStringSubmatch(header.Get("Content-Type")); match != nil {
		charset = strings.ToLower(match[1])
	}
	html, err := decoded(body, charset)
	if err != nil {
		return nil, err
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
			return nil, failed("MARINER_BASE is not a path starting with /: %s", base)
		}
		payload.Base = base
	}
	client := p.Client
	if client == nil {
		client = NewPageClient(p.Config)
	}
	answer, err := client.Post(ctx, payload)
	if err != nil {
		return nil, err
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
	return page, nil
}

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

// The page's text: UTF-8 (or US-ASCII) and ISO-8859-1, the charsets the standard library reads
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

// The answer in the page's charset, the characters it lacks as character references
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

package mariner

import (
	"bytes"
	"io"
	"net/http"
)

// MaxHeld is the most of a page the middleware holds (the page endpoint's own limit): a larger body is sent as it
// came and streams on.
const MaxHeld = 8 << 20

// Middleware renders a page's ssr islands through Mariner's page endpoint.
//
// A 200 HTML response (see IsPage) that the handler wrote whole (it never called Flush) is held, sent to the endpoint
// and the answer goes to the browser as it arrives (Pages.Write: through the pipe, or in the JSON form with
// Config.Form FormJSON, the answer read whole); a streamed response (a Flush), a file (Accept-Ranges) or a response
// past MaxHeld passes as it is. In proxy mode it only adds Mariner-Base.
type Middleware struct {
	Pages *Pages
	// RequestURL gives the visitor's URL (nil: the scheme from r.TLS, r.Host and r.URL.RequestURI(); behind a proxy,
	// give the URL the visitor asked for)
	RequestURL func(*http.Request) string
}

// New is the middleware for config (ConfigFromEnv() for the environment's settings).
func New(config Config) *Middleware {
	return &Middleware{Pages: NewPages(config)}
}

// Handler wraps next: mux := http.NewServeMux(); http.ListenAndServe(addr, mariner.New(mariner.ConfigFromEnv()).Handler(mux)).
func (m *Middleware) Handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if m.Pages.Proxied(r.Header) {
			next.ServeHTTP(&proxyWriter{ResponseWriter: w, pages: m.Pages}, r)
			return
		}
		if r.Method == http.MethodHead {
			next.ServeHTTP(w, r)
			return
		}
		held := &heldWriter{ResponseWriter: w, request: r}
		next.ServeHTTP(held, r)
		if held.state != holding {
			return
		}
		if err := m.Pages.Write(r.Context(), w, held.body.Bytes(), m.url(r), r.Header); err != nil {
			// The answer broke off after its first byte: the response is aborted, as net/http's ReverseProxy aborts
			// one, so the browser and any cache see it incomplete
			panic(http.ErrAbortHandler)
		}
	})
}

func (m *Middleware) url(r *http.Request) string {
	if m.RequestURL != nil {
		return m.RequestURL(r)
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return scheme + "://" + r.Host + r.URL.RequestURI()
}

type writerState int

const (
	undecided writerState = iota
	holding
	passing
)

// heldWriter holds a page's writes until the handler returned; it decides at the first WriteHeader, Write or Flush
type heldWriter struct {
	http.ResponseWriter
	request *http.Request
	state   writerState
	status  int
	body    bytes.Buffer
}

func (h *heldWriter) WriteHeader(status int) {
	switch {
	case h.state == passing:
		h.ResponseWriter.WriteHeader(status)
	case h.state == holding:
		// A second status is superfluous, as net/http says
	case status >= 100 && status < 200 && status != http.StatusSwitchingProtocols:
		// An informational answer (103 Early Hints): the final one is still to come
		h.ResponseWriter.WriteHeader(status)
	default:
		h.status = status
		if IsPage(h.request.Method, status, h.Header()) {
			h.state = holding
		} else {
			h.state = passing
			h.ResponseWriter.WriteHeader(status)
		}
	}
}

func (h *heldWriter) Write(data []byte) (int, error) {
	if h.state == undecided {
		h.WriteHeader(http.StatusOK)
	}
	if h.state == passing {
		return h.ResponseWriter.Write(data)
	}
	h.body.Write(data)
	if h.body.Len() > MaxHeld {
		h.release()
	}
	return len(data), nil
}

// Flush is a streamed response: what is held goes out and the rest passes
func (h *heldWriter) Flush() {
	_ = h.FlushError()
}

func (h *heldWriter) FlushError() error {
	if h.state == undecided {
		h.WriteHeader(http.StatusOK)
	}
	if h.state == holding {
		h.release()
	}
	return http.NewResponseController(h.ResponseWriter).Flush()
}

// ReadFrom keeps net/http's sendfile for what passes
func (h *heldWriter) ReadFrom(reader io.Reader) (int64, error) {
	if h.state == undecided {
		h.WriteHeader(http.StatusOK)
	}
	if from, ok := h.ResponseWriter.(io.ReaderFrom); ok && h.state == passing {
		return from.ReadFrom(reader)
	}
	return io.Copy(writerOnly{h}, reader)
}

// Unwrap lets http.ResponseController reach the server's writer (deadlines, Hijack)
func (h *heldWriter) Unwrap() http.ResponseWriter {
	return h.ResponseWriter
}

// The held bytes sent as they came, the status first; the rest passes
func (h *heldWriter) release() {
	h.state = passing
	h.ResponseWriter.WriteHeader(h.status)
	_, _ = h.ResponseWriter.Write(h.body.Bytes())
	h.body = bytes.Buffer{}
}

type writerOnly struct {
	io.Writer
}

// proxyWriter adds Mariner-Base before the response's header goes out
type proxyWriter struct {
	http.ResponseWriter
	pages   *Pages
	started bool
}

func (p *proxyWriter) start() {
	if !p.started {
		p.started = true
		p.pages.ForProxy(p.Header())
	}
}

func (p *proxyWriter) WriteHeader(status int) {
	if status < 100 || status >= 200 {
		p.start()
	}
	p.ResponseWriter.WriteHeader(status)
}

func (p *proxyWriter) Write(data []byte) (int, error) {
	p.start()
	return p.ResponseWriter.Write(data)
}

func (p *proxyWriter) Flush() {
	_ = p.FlushError()
}

func (p *proxyWriter) FlushError() error {
	p.start()
	return http.NewResponseController(p.ResponseWriter).Flush()
}

func (p *proxyWriter) ReadFrom(reader io.Reader) (int64, error) {
	p.start()
	if from, ok := p.ResponseWriter.(io.ReaderFrom); ok {
		return from.ReadFrom(reader)
	}
	return io.Copy(writerOnly{p.ResponseWriter}, reader)
}

func (p *proxyWriter) Unwrap() http.ResponseWriter {
	return p.ResponseWriter
}

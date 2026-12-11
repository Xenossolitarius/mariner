package mariner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// PageEndpointError is a failed call: no URL, the network, the timeout, a status other than 200, an answer that is
// not one.
type PageEndpointError struct {
	Reason string
}

func (e *PageEndpointError) Error() string {
	return e.Reason
}

func failed(format string, values ...any) error {
	return &PageEndpointError{Reason: fmt.Sprintf(format, values...)}
}

// IslandResult is what happened to one island, for the log.
type IslandResult struct {
	App    string
	ID     string
	Error  string
	Cached bool
}

// PageAnswer is what the page endpoint answered.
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
}

// ParsePageAnswer reads the answer's JSON, checked: html a string, headers an object of strings, cookies a list of
// strings, islands a list of objects.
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

// PagePayload is the call's JSON (the page endpoint's request).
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

// PageClient posts a page to Mariner's page endpoint (POST /{rootBase}/_mariner/page) with net/http.
type PageClient struct {
	Config Config
	// HTTP is the client the calls go through (nil: one that follows no redirects)
	HTTP *http.Client
}

// NewPageClient is a client for config with its own http.Client, which follows no redirects.
func NewPageClient(config Config) *PageClient {
	return &PageClient{Config: config, HTTP: &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// Post makes one call, the timeout bounding all of it (connecting, sending the page, the answer read whole); ctx ends
// it sooner (the visitor gone).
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
	request, err := http.NewRequestWithContext(called, http.MethodPost, url, &body)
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

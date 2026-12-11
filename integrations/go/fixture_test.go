package mariner

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"testing"
)

// The fake page endpoint (integrations/fixtures/page-endpoint.mjs), started once for the test run with fixtureSecret;
// it exits when its stdin closes
const (
	fixtureSecret = "fixture-secret"
	fixtureScript = "../fixtures/page-endpoint.mjs"
	fixturePage   = `<!doctype html><html><head><title>Shop</title></head><body>` +
		`<mariner-island ssr name="cart" props="{&quot;count&quot;:2}">Loading…</mariner-island>` +
		`</body></html>`
)

var (
	fixtureURL   string
	fixtureStdin io.WriteCloser
	fixtureCmd   *exec.Cmd
	echoPattern  = regexp.MustCompile(`(?s)<script type="application/json" id="fixture-echo"[^>]*>(.*?)</script>`)
)

func TestMain(m *testing.M) {
	code := m.Run()
	if fixtureStdin != nil {
		fixtureStdin.Close()
		_ = fixtureCmd.Wait()
	}
	os.Exit(code)
}

var startFixture = sync.OnceValue(func() error {
	node := os.Getenv("NODE")
	if node == "" {
		found, err := exec.LookPath("node")
		if err != nil {
			return fmt.Errorf("node is not installed: the fake page endpoint needs it")
		}
		node = found
	}
	cmd := exec.Command(node, fixtureScript, "--secret", fixtureSecret)
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	line, _ := bufio.NewReader(stdout).ReadString('\n')
	if !strings.HasPrefix(line, "ready ") {
		return fmt.Errorf("the fake page endpoint did not start: %q", line)
	}
	fixtureStdin, fixtureCmd = stdin, cmd
	fixtureURL = strings.TrimSpace(strings.TrimPrefix(line, "ready "))
	return nil
})

// renderURL is the fake's render URL (its page endpoint is the sibling …/_mariner/page); the test is skipped without
// Node
func renderURL(t *testing.T) string {
	t.Helper()
	if err := startFixture(); err != nil {
		t.Skip(err.Error())
	}
	return fixtureURL
}

// echoOf is what the fake read from the call, from the echo script it put in the page's head
func echoOf(t *testing.T, html string) map[string]any {
	t.Helper()
	match := echoPattern.FindStringSubmatch(html)
	if match == nil {
		t.Fatalf("the page has no fixture echo: the fake did not render it\n%s", html)
	}
	var echo map[string]any
	if err := json.Unmarshal([]byte(match[1]), &echo); err != nil {
		t.Fatal(err)
	}
	return echo
}

// warnings is a slog handler keeping its messages
type warnings struct {
	mu    sync.Mutex
	lines []string
}

func (w *warnings) Enabled(context.Context, slog.Level) bool { return true }
func (w *warnings) WithAttrs([]slog.Attr) slog.Handler       { return w }
func (w *warnings) WithGroup(string) slog.Handler            { return w }
func (w *warnings) Handle(_ context.Context, record slog.Record) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.lines = append(w.lines, record.Message)
	return nil
}

func (w *warnings) all() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]string(nil), w.lines...)
}

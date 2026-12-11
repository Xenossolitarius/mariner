package mariner

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http/httptrace"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"testing"
)

// The fake page endpoint on a Unix domain socket (--socket), started once for the run in a temporary directory of its
// own; its echo adds socket: { host, connection } (the call's Host header, the number of the connection it came on)
var socketFixture struct {
	url, path, dir string
	stdin          io.WriteCloser
	cmd            *exec.Cmd
}

var startSocketFixture = sync.OnceValue(func() error {
	dir, err := os.MkdirTemp("", "mgo")
	if err != nil {
		return err
	}
	socketFixture.dir = dir
	path := filepath.Join(dir, "p.sock")
	url, stdin, cmd, err := startNodeFixture("--socket", path, "--secret", fixtureSecret)
	if err != nil {
		return err
	}
	socketFixture.url, socketFixture.path, socketFixture.stdin, socketFixture.cmd = url, path, stdin, cmd
	return nil
})

// socketConfig is a config for the fake on its socket (skipped without Node, or with a path too long for sun_path)
func socketConfig(t *testing.T) Config {
	t.Helper()
	if err := startSocketFixture(); err != nil {
		t.Skip(err.Error())
	}
	if len(socketFixture.path) > 100 {
		t.Skip("the socket's path is too long for sun_path: " + socketFixture.path)
	}
	return Config{URL: socketFixture.url, Socket: socketFixture.path, Secret: fixtureSecret}
}

func socketEcho(t *testing.T, html string) map[string]any {
	t.Helper()
	socket, ok := echoOf(t, html)["socket"].(map[string]any)
	if !ok {
		t.Fatalf("the call did not come over the socket: %s", html)
	}
	return socket
}

func TestTheSocketComesFromTheEnvironment(t *testing.T) {
	t.Setenv("MARINER_RENDER_SOCKET", " /run/mariner/mariner.sock ")
	equal(t, ConfigFromEnv().Socket, "/run/mariner/mariner.sock")
	t.Setenv("MARINER_RENDER_SOCKET", "")
	equal(t, ConfigFromEnv().Socket, "")
	// No socket: the default transport, as before
	if NewPageClient(Config{URL: "http://localhost/_mariner/render"}).HTTP.Transport != nil {
		t.Fatal("a client without a socket has a transport of its own")
	}
}

func TestEveryFormAndOrderGoesOverTheSocket(t *testing.T) {
	cases := []struct{ form, stream string }{
		{FormPipe, StreamBuffered},
		{FormPipe, StreamInOrder},
		{FormPipe, StreamAnyOrder},
		{FormJSON, StreamBuffered},
	}
	for _, each := range cases {
		t.Run(each.form+" "+each.stream, func(t *testing.T) {
			config := socketConfig(t)
			config.Form, config.Stream = each.form, each.stream
			pages, kept := pagesFor(t, config)
			html := render(pages, fixturePage, responseHeader(fixturePage), visitor())
			equal(t, kept.all(), []string(nil))
			contains(t, html, `<fixture-render app="cart">`)
			socket := socketEcho(t, html)
			// The URL's host, as over TCP
			equal(t, socket["host"], "localhost")
		})
	}
}

// Calls one after another reuse one kept connection, whichever client makes them: one transport per socket path
func TestTheSocketsConnectionsAreKept(t *testing.T) {
	config := socketConfig(t)
	var connections []any
	for range 3 {
		pages, kept := pagesFor(t, config)
		html := render(pages, fixturePage, responseHeader(fixturePage), visitor())
		equal(t, kept.all(), []string(nil))
		connections = append(connections, socketEcho(t, html)["connection"])
		// A TCP call between: its own connections
		tcp, _ := pagesFor(t, Config{})
		if _, over := echoOf(t, render(tcp, fixturePage, responseHeader(fixturePage), visitor()))["socket"]; over {
			t.Fatal("a TCP call went over the socket")
		}
	}
	equal(t, connections[1], connections[0])
	equal(t, connections[2], connections[0])
	if SocketTransport(config.Socket) != NewPageClient(config).HTTP.Transport {
		t.Fatal("two clients of one socket have two transports")
	}
}

// The environment's proxy is TCP's: the socket's transport has none, and the calls go through with one set
func TestTheEnvironmentsProxyDoesNotApply(t *testing.T) {
	for _, name := range []string{"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"} {
		t.Setenv(name, "http://127.0.0.1:9")
	}
	t.Setenv("NO_PROXY", "")
	t.Setenv("no_proxy", "")
	config := socketConfig(t)
	if SocketTransport(config.Socket).Proxy != nil {
		t.Fatal("the socket's transport has a proxy")
	}
	for _, form := range []string{FormPipe, FormJSON} {
		config.Form = form
		pages, kept := pagesFor(t, config)
		html := render(pages, fixturePage, responseHeader(fixturePage), visitor())
		equal(t, kept.all(), []string(nil))
		socketEcho(t, html)
	}
}

// An https URL is called as http over the socket, its host and path kept
func TestAnHTTPSURLOverTheSocket(t *testing.T) {
	config := socketConfig(t)
	config.URL = "https://" + strings.TrimPrefix(config.URL, "http://")
	pages, kept := pagesFor(t, config)
	html := render(pages, fixturePage, responseHeader(fixturePage), visitor())
	equal(t, kept.all(), []string(nil))
	equal(t, socketEcho(t, html)["host"], "localhost")
}

// A socket nothing listens on is a failed call: the page as it was minus ssr, one warning naming the socket
func TestAMissingSocketIsAFailedCall(t *testing.T) {
	for _, form := range []string{FormPipe, FormJSON} {
		t.Run(form, func(t *testing.T) {
			dir, err := os.MkdirTemp("", "mgo")
			if err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(dir)
			path := filepath.Join(dir, "none.sock")
			pages, kept := pagesFor(t, Config{URL: "http://localhost/mariner/_mariner/render", Socket: path, Form: form})
			header := responseHeader(fixturePage)
			html := render(pages, fixturePage, header, visitor())
			equal(t, html, strings.Replace(fixturePage, "<mariner-island ssr ", "<mariner-island ", 1))
			lines := kept.all()
			if len(lines) != 1 || !strings.Contains(lines[0], path) {
				t.Fatalf("one warning naming %s, not %q", path, lines)
			}
			equal(t, header.Get("Cache-Control"), "private, max-age=60")
		})
	}
}

// slog's default logger kept for the test, and the module's once-in-the-process warnings about buffers forgotten
func bufferWarnings(t *testing.T) *warnings {
	t.Helper()
	kept := &warnings{}
	previous := slog.Default()
	slog.SetDefault(slog.New(kept))
	t.Cleanup(func() { slog.SetDefault(previous) })
	unknownBuffer, smallBuffer, refusedBuffer = sync.Once{}, sync.Once{}, sync.Once{}
	return kept
}

func TestTheSocketBufferSetting(t *testing.T) {
	kept := bufferWarnings(t)
	t.Setenv("MARINER_RENDER_SOCKET_BUFFER", "")
	os.Unsetenv("MARINER_RENDER_SOCKET_BUFFER")
	equal(t, ConfigFromEnv().SocketBuffer, 0)
	// Unset: 128 KiB
	equal(t, ConfigFromEnv().socketBuffer(), 131072)
	values := []struct {
		value string
		size  int
	}{
		{"", 0}, {" ", 0},
		{"0", SocketBufferOff}, {"off", SocketBufferOff}, {" OFF ", SocketBufferOff}, {"none", SocketBufferOff},
		{"False", SocketBufferOff}, {"no", SocketBufferOff},
		{"131072", 131072}, {"1024", 1024}, {"128k", 131072}, {"128K", 131072}, {"128kb", 131072}, {"128 KiB", 131072},
		{"256kib", 262144}, {"1m", 1 << 20}, {"1MB", 1 << 20}, {"2MiB", 2 << 20}, {"1.5m", 1572864}, {"0.5m", 524288},
	}
	for _, each := range values {
		t.Setenv("MARINER_RENDER_SOCKET_BUFFER", each.value)
		equal(t, ConfigFromEnv().SocketBuffer, each.size)
	}
	equal(t, kept.all(), []string(nil))
	// Anything else: the default, warned once
	for _, value := range []string{"lots", "512", "1023", "0k", "-1", "12g", "1.5", "1e6", "k", "128 k b", "3000m"} {
		t.Setenv("MARINER_RENDER_SOCKET_BUFFER", value)
		equal(t, ConfigFromEnv().SocketBuffer, 0)
		if _, err := ParseSocketBuffer(value); err == nil {
			t.Fatalf("%q is a size", value)
		}
	}
	equal(t, kept.all(), []string{"Mariner: MARINER_RENDER_SOCKET_BUFFER=lots is not a size (bytes, or a number with k " +
		"or m, at least 1024) or off; the socket's buffers are raised to 128 KiB"})
	// In the code: 0 the default, negative off (0: the system's), a size; a positive one below 1024 the default,
	// warned once
	fields := []struct{ field, size int }{
		{0, 131072}, {SocketBufferOff, 0}, {-5, 0}, {4096, 4096}, {1 << 20, 1 << 20}, {512, 131072}, {1, 131072},
	}
	for _, each := range fields {
		equal(t, Config{SocketBuffer: each.field}.socketBuffer(), each.size)
	}
	equal(t, kept.all()[1:], []string{"Mariner: Config.SocketBuffer=512 is not a size (at least 1024 bytes); the " +
		"socket's buffers are raised to 128 KiB"})
}

// The environment alone, and the field over it: ConfigFromEnv reads the environment, the client takes the field; one
// transport per socket path and size
func TestTheSocketBufferChoosesTheTransport(t *testing.T) {
	bufferWarnings(t)
	path := "/run/mariner/buffer.sock"
	t.Setenv("MARINER_RENDER_SOCKET", path)
	t.Setenv("MARINER_RENDER_SOCKET_BUFFER", "off")
	config := ConfigFromEnv()
	equal(t, config.SocketBuffer, SocketBufferOff)
	off := NewPageClient(config).HTTP.Transport
	if off != socketTransport(path, 0) || off == SocketTransport(path) {
		t.Fatal("MARINER_RENDER_SOCKET_BUFFER=off does not choose the transport leaving the system's buffers")
	}
	if NewPages(config).Client.HTTP.Transport != off {
		t.Fatal("the core's client does not take MARINER_RENDER_SOCKET_BUFFER")
	}
	config.SocketBuffer = 256 << 10
	sized := NewPageClient(config).HTTP.Transport
	if sized != socketTransport(path, 256<<10) || sized == off || sized == SocketTransport(path) {
		t.Fatal("Config.SocketBuffer does not choose the transport")
	}
	// A config made in the code: the environment is not read, the default; SocketTransport's
	if NewPageClient(Config{Socket: path}).HTTP.Transport != SocketTransport(path) {
		t.Fatal("the default buffer is not SocketTransport's")
	}
	if NewPageClient(Config{Socket: path, SocketBuffer: DefaultSocketBuffer}).HTTP.Transport != SocketTransport(path) {
		t.Fatal("the default size has a transport of its own")
	}
	t.Setenv("MARINER_RENDER_SOCKET_BUFFER", "512k")
	if NewPageClient(ConfigFromEnv()).HTTP.Transport != socketTransport(path, 512<<10) {
		t.Fatal("MARINER_RENDER_SOCKET_BUFFER=512k does not choose the transport")
	}
}

// callsConnection makes one call with config's own client and gives the connection it went on (httptrace's GotConn)
func callsConnection(t *testing.T, config Config) net.Conn {
	t.Helper()
	var conn net.Conn
	ctx := httptrace.WithClientTrace(context.Background(), &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) { conn = info.Conn },
	})
	response, err := NewPageClient(config).Pipe(ctx, PageCall{Page: []byte(fixturePage), URL: pageURL})
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	contains(t, string(body), `<fixture-render app="cart">`)
	if conn == nil {
		t.Fatal("the call had no connection")
	}
	return conn
}

// The system's buffers for a socket connection: one dialed with nothing set
func systemBuffers(t *testing.T, path string) (receive, send int) {
	t.Helper()
	conn, err := net.Dial("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	return socketBuffers(t, conn)
}

// The client's own socket, read back after a call: raised by default (macOS: 8 KiB to 128 KiB), never lowered (Linux's
// ~208 KiB), the system's with off
func TestTheSocketsBuffersAreRaised(t *testing.T) {
	config := socketConfig(t)
	receive, send := systemBuffers(t, config.Socket)
	t.Logf("the system's buffers for a Unix socket: SO_RCVBUF %d, SO_SNDBUF %d", receive, send)
	cases := []struct {
		name   string
		buffer int
		at     int
	}{{"default", 0, 131072}, {"512k", 512 << 10, 512 << 10}, {"off", SocketBufferOff, 0}}
	for _, each := range cases {
		t.Run(each.name, func(t *testing.T) {
			bufferWarnings(t)
			config := socketConfig(t)
			config.SocketBuffer = each.buffer
			conn := callsConnection(t, config)
			if _, unix := conn.(*net.UnixConn); !unix {
				t.Fatalf("the call went on a %T", conn)
			}
			gotReceive, gotSend := socketBuffers(t, conn)
			t.Logf("SO_RCVBUF %d, SO_SNDBUF %d", gotReceive, gotSend)
			if each.at == 0 {
				equal(t, []int{gotReceive, gotSend}, []int{receive, send})
				return
			}
			if gotReceive < receive || gotSend < send {
				t.Fatalf("the buffers were lowered: %d and %d, the system's %d and %d", gotReceive, gotSend, receive, send)
			}
			if runtime.GOOS == "darwin" && (gotReceive < each.at || gotSend < each.at) {
				t.Fatalf("the buffers are %d and %d, not at least %d", gotReceive, gotSend, each.at)
			}
		})
	}
}

// TCP calls go through http.DefaultTransport as before, whatever the buffer setting: no buffer set on them
func TestTCPCallsKeepTheirBuffers(t *testing.T) {
	t.Setenv("MARINER_RENDER_SOCKET", "")
	t.Setenv("MARINER_RENDER_SOCKET_BUFFER", "8m")
	config := ConfigFromEnv()
	config.URL, config.Secret = renderURL(t), fixtureSecret
	equal(t, config.SocketBuffer, 8<<20)
	if NewPageClient(config).HTTP.Transport != nil {
		t.Fatal("a TCP client has a transport of its own")
	}
	conn := callsConnection(t, config)
	if _, tcp := conn.(*net.TCPConn); !tcp {
		t.Fatalf("the call went on a %T", conn)
	}
	receive, send := socketBuffers(t, conn)
	if receive >= 8<<20 || send >= 8<<20 {
		t.Fatalf("a TCP connection's buffers were set: %d and %d", receive, send)
	}
}

// A socket whose descriptor cannot be reached
type refusingConn struct{}

func (refusingConn) Control(func(uintptr)) error    { return errors.New("the descriptor is gone") }
func (refusingConn) Read(func(uintptr) bool) error  { return errors.New("the descriptor is gone") }
func (refusingConn) Write(func(uintptr) bool) error { return errors.New("the descriptor is gone") }

// A descriptor that is no socket (-1): reading its buffers fails
type badDescriptor struct{ refusingConn }

func (badDescriptor) Control(use func(uintptr)) error {
	use(^uintptr(0))
	return nil
}

var _, _ syscall.RawConn = refusingConn{}, badDescriptor{}

// Buffers that cannot be read or raised never fail the call: the connection keeps what it has, one warning in the
// process
func TestABufferTheSystemRefusesIsNoFailedCall(t *testing.T) {
	kept := bufferWarnings(t)
	control := raiseBuffers(DefaultSocketBuffer)
	if control == nil {
		t.Skip("the socket's buffers are raised on Unix systems only")
	}
	for _, raw := range []syscall.RawConn{refusingConn{}, badDescriptor{}, refusingConn{}} {
		if err := control("unix", "/run/mariner/mariner.sock", raw); err != nil {
			t.Fatal(err)
		}
	}
	equal(t, kept.all(), []string{"Mariner: the buffers of a connection to /run/mariner/mariner.sock could not be " +
		"raised to 131072 bytes (the descriptor is gone); it keeps the system's"})
	kept = bufferWarnings(t)
	if err := control("unix", "/run/mariner/mariner.sock", badDescriptor{}); err != nil {
		t.Fatal(err)
	}
	// The read's own error (EBADF)
	lines := kept.all()
	if len(lines) != 1 || !strings.HasPrefix(lines[0], "Mariner: the buffers of a connection to /run/mariner/mariner.sock "+
		"could not be raised to 131072 bytes (") || strings.Contains(lines[0], "the descriptor is gone") {
		t.Fatalf("one warning with the read's error, not %q", lines)
	}
	// Past what the system allows (macOS and Linux cap it at their maximum, 8 MiB on macOS): the call goes on, the
	// buffers never lowered, at most one warning
	kept = bufferWarnings(t)
	config := socketConfig(t)
	receive, send := systemBuffers(t, config.Socket)
	config.SocketBuffer = 1 << 30
	gotReceive, gotSend := socketBuffers(t, callsConnection(t, config))
	t.Logf("SO_RCVBUF %d, SO_SNDBUF %d", gotReceive, gotSend)
	if gotReceive < receive || gotSend < send {
		t.Fatalf("the buffers were lowered: %d and %d, the system's %d and %d", gotReceive, gotSend, receive, send)
	}
	if lines := kept.all(); len(lines) > 1 {
		t.Fatalf("more than one warning: %q", lines)
	}
}

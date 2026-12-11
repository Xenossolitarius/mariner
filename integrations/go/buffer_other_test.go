//go:build !unix

package mariner

import (
	"net"
	"testing"
)

// socketBuffers: the buffers are raised on Unix systems only
func socketBuffers(t *testing.T, _ net.Conn) (receive, send int) {
	t.Helper()
	t.Skip("the socket's buffers are raised on Unix systems only")
	return 0, 0
}

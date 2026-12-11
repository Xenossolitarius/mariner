//go:build unix

package mariner

import (
	"net"
	"syscall"
	"testing"
)

// socketBuffers reads a connection's SO_RCVBUF and SO_SNDBUF from its own socket
func socketBuffers(t *testing.T, conn net.Conn) (receive, send int) {
	t.Helper()
	raw, err := conn.(syscall.Conn).SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	var failure error
	if err := raw.Control(func(fd uintptr) {
		receive, failure = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_RCVBUF)
		if failure == nil {
			send, failure = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_SNDBUF)
		}
	}); err != nil {
		t.Fatal(err)
	}
	if failure != nil {
		t.Fatal(failure)
	}
	return receive, send
}

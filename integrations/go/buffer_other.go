//go:build !unix

package mariner

import "syscall"

// raiseBuffers is nil where the socket's buffers are not raised (not a Unix system): the system's are kept
func raiseBuffers(int) func(network, address string, raw syscall.RawConn) error {
	return nil
}

//go:build unix

package mariner

import (
	"log/slog"
	"strconv"
	"syscall"
)

// raiseBuffers is a net.Dialer's Control for a Unix socket, run once the socket is made and before it connects:
// SO_RCVBUF and SO_SNDBUF each raised to size when lower, a larger one left alone (Linux's defaults). A failure to read
// or set leaves the socket as it is and the dial goes on (one warning in the process, slog's default logger).
func raiseBuffers(size int) func(network, address string, raw syscall.RawConn) error {
	return func(_, address string, raw syscall.RawConn) error {
		var failure error
		err := raw.Control(func(fd uintptr) {
			for _, option := range [...]int{syscall.SO_RCVBUF, syscall.SO_SNDBUF} {
				current, err := syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, option)
				if err == nil && current < size {
					err = syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, option, size)
				}
				if err != nil && failure == nil {
					failure = err
				}
			}
		})
		if err == nil {
			err = failure
		}
		if err != nil {
			refusedBuffer.Do(func() {
				slog.Warn("Mariner: the buffers of a connection to " + address + " could not be raised to " +
					strconv.Itoa(size) + " bytes (" + err.Error() + "); it keeps the system's")
			})
		}
		return nil
	}
}

//! The calls over a Unix domain socket (`Config::socket`, `MARINER_RENDER_SOCKET`; Unix only)

use std::future::Future;
use std::io;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};
use std::time::Duration;

use http::Uri;
use hyper_util::rt::TokioIo;
use socket2::SockRef;
use tokio::net::{UnixSocket, UnixStream};

/// Connects every call to one Unix domain socket, whatever its URI's host and port (they still give the request its
/// `Host` header): the connector of hyper-util's legacy client, whose pool keeps and reuses the socket's connections
/// as it does TCP ones. The connect timeout is the TCP connector's (`Config::timeout`). Each new connection's buffers
/// are raised to `buffer` before it connects (`Config::socket_buffer`); a kept one keeps them.
#[derive(Clone, Debug)]
pub(crate) struct SocketConnector {
    path: Arc<Path>,
    timeout: Duration,
    buffer: Option<usize>,
}

impl SocketConnector {
    pub(crate) fn new(path: &Path, timeout: Duration, buffer: Option<usize>) -> Self {
        SocketConnector { path: Arc::from(path), timeout, buffer }
    }
}

impl tower::Service<Uri> for SocketConnector {
    type Response = TokioIo<UnixStream>;
    type Error = io::Error;
    type Future = Pin<Box<dyn Future<Output = io::Result<TokioIo<UnixStream>>> + Send>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, _: Uri) -> Self::Future {
        let (path, timeout, buffer) = (self.path.clone(), self.timeout, self.buffer);
        Box::pin(async move {
            let stream = match tokio::time::timeout(timeout, connect(&path, buffer)).await {
                Ok(stream) => stream,
                Err(_) => Err(io::Error::new(io::ErrorKind::TimedOut, "connect timed out")),
            };
            // The warning names the socket: "/run/mariner.sock: No such file or directory (os error 2)"
            let stream =
                stream.map_err(|error| io::Error::new(error.kind(), format!("{}: {error}", path.display())))?;
            Ok(TokioIo::new(stream))
        })
    }
}

// Once per process: the buffers could not be read or raised
static BUFFERS_WARNED: AtomicBool = AtomicBool::new(false);

// A new stream socket, its buffers raised to `buffer` (none: as the OS made them), connected to `path`. A failure to
// read or raise them is no failed connection: it goes on with the buffers it has (one warning per process).
async fn connect(path: &Path, buffer: Option<usize>) -> io::Result<UnixStream> {
    let socket = UnixSocket::new_stream()?;
    if let Some(size) = buffer
        && let Err(error) = raise_buffers(SockRef::from(&socket), size)
        && !BUFFERS_WARNED.swap(true, Ordering::Relaxed)
    {
        tracing::warn!(
            "Mariner: the socket's buffers could not be raised to {size} bytes (MARINER_RENDER_SOCKET_BUFFER), the \
             connection keeps the OS's: {error}"
        );
    }
    socket.connect(path).await
}

// The socket's receive and send buffers (`SO_RCVBUF`, `SO_SNDBUF`) raised to `size`, each only when it is lower (the
// OS's larger ones, Linux's, kept); the first error, after trying both
fn raise_buffers(socket: SockRef<'_>, size: usize) -> io::Result<()> {
    let size = size.min(i32::MAX as usize);
    let received = raised(socket.recv_buffer_size(), size, |size| socket.set_recv_buffer_size(size));
    let sent = raised(socket.send_buffer_size(), size, |size| socket.set_send_buffer_size(size));
    received.and(sent)
}

// One buffer (`now` its size as read) set to `size` when it is lower
fn raised(now: io::Result<usize>, size: usize, set: impl FnOnce(usize) -> io::Result<()>) -> io::Result<()> {
    if now? < size { set(size) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_descriptor_that_is_no_socket_is_an_error() {
        // A file: SO_RCVBUF cannot be read on it (ENOTSOCK), nothing is raised
        let file = std::fs::File::open(env!("CARGO_MANIFEST_DIR")).unwrap();
        assert!(raise_buffers(SockRef::from(&file), 128 << 10).is_err());
    }
}

use std::pin::Pin;
use std::task::{Context, Poll};

use bytes::Bytes;
use http_body::{Body, Frame, SizeHint};
use http_body_util::Full;
use pin_project_lite::pin_project;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

pin_project! {
    /// The layer's response body: the app's as it was, or the rendered page
    #[project = Projected]
    pub enum MarinerBody<B> {
        Passed { #[pin] body: B },
        Rendered { #[pin] body: Full<Bytes> },
        Failed { error: Option<BoxError> },
    }
}

impl<B> MarinerBody<B> {
    pub(crate) fn passed(body: B) -> Self {
        MarinerBody::Passed { body }
    }

    pub(crate) fn rendered(page: Bytes) -> Self {
        MarinerBody::Rendered { body: Full::new(page) }
    }

    pub(crate) fn failed(error: BoxError) -> Self {
        MarinerBody::Failed { error: Some(error) }
    }
}

impl<B> Body for MarinerBody<B>
where
    B: Body<Data = Bytes>,
    B::Error: Into<BoxError>,
{
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        match self.project() {
            Projected::Passed { body } => body.poll_frame(context).map_err(Into::into),
            Projected::Rendered { body } => body.poll_frame(context).map_err(|never| match never {}),
            Projected::Failed { error } => Poll::Ready(error.take().map(Err)),
        }
    }

    fn is_end_stream(&self) -> bool {
        match self {
            MarinerBody::Passed { body } => body.is_end_stream(),
            MarinerBody::Rendered { body } => body.is_end_stream(),
            MarinerBody::Failed { error } => error.is_none(),
        }
    }

    fn size_hint(&self) -> SizeHint {
        match self {
            MarinerBody::Passed { body } => body.size_hint(),
            MarinerBody::Rendered { body } => body.size_hint(),
            MarinerBody::Failed { .. } => SizeHint::default(),
        }
    }
}

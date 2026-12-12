use std::pin::Pin;
use std::task::{Context, Poll, ready};

use bytes::Bytes;
use http::StatusCode;
use http_body::{Body, Frame, SizeHint};
use hyper::body::Incoming;
use pin_project_lite::pin_project;

use crate::client::innermost;
use crate::pages::{Recoder, Warn};

type BoxError = Box<dyn std::error::Error + Send + Sync>;

pin_project! {
    /// The layer's response body: the app's as it was, or the page through the page endpoint
    #[project = Projected]
    pub enum MarinerBody<B> {
        Passed { #[pin] body: B },
        Rendered { #[pin] body: PipedPage },
        Failed { error: Option<BoxError> },
    }
}

impl<B> MarinerBody<B> {
    pub(crate) fn passed(body: B) -> Self {
        MarinerBody::Passed { body }
    }

    pub(crate) fn rendered(page: PipedPage) -> Self {
        MarinerBody::Rendered { body: page }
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
            Projected::Rendered { body } => body.poll_frame(context),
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

/// A page as it goes to the visitor ([`crate::Pages::pipe`]): Mariner's answer, its first part (already read) then the
/// rest as it arrives, in the page's charset; or, when the page went to no call (no island, a failure) or through the
/// JSON form (read whole), the page whole. An answer that breaks off after its first part: one warning, then an error frame (the server aborts the
/// response: the visitor sees no whole page). Dropping it ends the call. With `Config::island_redirects`, an island's
/// redirect in the page's place: its [`PipedPage::status`] `302`, the body empty.
pub struct PipedPage {
    status: StatusCode,
    first: Option<Bytes>,
    answer: Option<Answer>,
}

// The rest of Mariner's answer
struct Answer {
    body: Incoming,
    recoder: Option<Recoder>,
    warn: Warn,
}

impl PipedPage {
    pub(crate) fn whole(page: Bytes) -> Self {
        PipedPage { status: StatusCode::OK, first: Some(page), answer: None }
    }

    pub(crate) fn redirect() -> Self {
        PipedPage { status: StatusCode::FOUND, first: None, answer: None }
    }

    pub(crate) fn piped(first: Bytes, body: Incoming, mut recoder: Option<Recoder>, warn: Warn) -> Self {
        let first = match recoder.as_mut() {
            Some(recoder) => recoder.recode(&first),
            None => first,
        };
        PipedPage { status: StatusCode::OK, first: Some(first), answer: Some(Answer { body, recoder, warn }) }
    }

    /// The response's status: `200`, or `302` for an island's redirect (`Config::island_redirects`)
    pub fn status(&self) -> StatusCode {
        self.status
    }

    /// The page is Mariner's answer as it arrives (not the page as it was, nor the JSON form's page, whole)
    pub fn is_piped(&self) -> bool {
        self.answer.is_some()
    }

    // The page as it was (a page that went to no call)
    pub(crate) fn into_whole(self) -> Bytes {
        self.first.unwrap_or_default()
    }
}

impl Body for PipedPage {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        let this = &mut *self;
        if let Some(first) = this.first.take().filter(|first| !first.is_empty()) {
            return Poll::Ready(Some(Ok(Frame::data(first))));
        }
        loop {
            let Some(answer) = this.answer.as_mut() else {
                return Poll::Ready(None);
            };
            match ready!(Pin::new(&mut answer.body).poll_frame(context)) {
                Some(Ok(frame)) => {
                    // Trailers have no place in the page
                    let Ok(data) = frame.into_data() else { continue };
                    let data = match answer.recoder.as_mut() {
                        Some(recoder) => recoder.recode(&data),
                        None => data,
                    };
                    if !data.is_empty() {
                        return Poll::Ready(Some(Ok(Frame::data(data))));
                    }
                }
                Some(Err(error)) => {
                    (answer.warn)(&format!(
                        "Mariner: the page endpoint's answer broke off, the page is cut short: {}",
                        innermost(&error)
                    ));
                    this.answer = None;
                    return Poll::Ready(Some(Err(error.into())));
                }
                None => {
                    let rest = answer.recoder.as_mut().and_then(Recoder::finish);
                    this.answer = None;
                    return Poll::Ready(rest.map(|rest| Ok(Frame::data(rest))));
                }
            }
        }
    }

    fn is_end_stream(&self) -> bool {
        self.first.as_ref().is_none_or(Bytes::is_empty) && self.answer.is_none()
    }

    fn size_hint(&self) -> SizeHint {
        let first = self.first.as_ref().map_or(0, |first| first.len() as u64);
        match &self.answer {
            None => SizeHint::with_exact(first),
            // In UTF-8 the rest is as long as Mariner says; in another charset it is not known
            Some(answer) if answer.recoder.is_none() => {
                let rest = answer.body.size_hint();
                let mut hint = SizeHint::new();
                hint.set_lower(first + rest.lower());
                if let Some(upper) = rest.upper() {
                    hint.set_upper(first + upper);
                }
                hint
            }
            Some(_) => SizeHint::default(),
        }
    }
}

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use bytes::Bytes;
use http::{Request, Response};
use http_body::Body;
use http_body_util::BodyExt;
use tower::{Layer, Service};

use crate::body::MarinerBody;
use crate::config::Config;
use crate::pages::{MAX_HELD, Pages, is_page};

type BoxError = Box<dyn std::error::Error + Send + Sync>;
type RequestUrl = Arc<dyn Fn(&http::request::Parts) -> String + Send + Sync>;

/// The tower layer: renders a page's `ssr` islands through Mariner's page endpoint.
///
/// A `200` HTML response (see [`is_page`]) whose body is whole (its size known: `Html<String>`, a template's
/// `String`) is piped through the endpoint ([`Pages::pipe`]) and the answer goes to the browser as it arrives, part by
/// part (a buffered answer with its `Content-Length`, a streamed one chunked); a streamed body (`Body::from_stream`,
/// SSE), a file (`Accept-Ranges`), `HEAD` or a page past [`MAX_HELD`] passes as it is. An answer that breaks off
/// after its first part ends the body with an error: the server aborts the response. With the JSON form
/// (`Config::form`) the page is posted in a JSON object and the answer's page goes out whole, with its
/// `Content-Length` (buffered only). With `Config::island_redirects` a buffered page whose island redirected while it
/// rendered is a `302` to where it went. In proxy mode it only adds `Mariner-Base` (and `Mariner-Island-Redirects`).
/// `Router::new().route(…).layer(MarinerLayer::from_env())`.
#[derive(Clone)]
pub struct MarinerLayer {
    pages: Arc<Pages>,
    request_url: Option<RequestUrl>,
}

impl MarinerLayer {
    /// The layer for `config`
    pub fn new(config: Config) -> Self {
        Self::with_pages(Pages::new(config))
    }

    /// The layer for the environment's settings ([`Config::from_env`])
    pub fn from_env() -> Self {
        Self::new(Config::from_env())
    }

    /// The layer over a core of your own (its warnings, its config)
    pub fn with_pages(pages: Pages) -> Self {
        MarinerLayer { pages: Arc::new(pages), request_url: None }
    }

    /// The visitor's URL from the request (default: `http://`, the `Host` header and the path and query; behind a
    /// proxy that ends TLS, give the URL the visitor asked for)
    pub fn request_url(mut self, url: impl Fn(&http::request::Parts) -> String + Send + Sync + 'static) -> Self {
        self.request_url = Some(Arc::new(url));
        self
    }
}

impl<S> Layer<S> for MarinerLayer {
    type Service = MarinerService<S>;

    fn layer(&self, inner: S) -> Self::Service {
        MarinerService { inner, pages: self.pages.clone(), request_url: self.request_url.clone() }
    }
}

/// The service [`MarinerLayer`] makes
#[derive(Clone)]
pub struct MarinerService<S> {
    inner: S,
    pages: Arc<Pages>,
    request_url: Option<RequestUrl>,
}

fn default_url(parts: &http::request::Parts) -> String {
    let path = parts.uri.path_and_query().map(|path| path.as_str()).unwrap_or("/");
    let host = parts
        .headers
        .get(http::header::HOST)
        .and_then(|host| host.to_str().ok())
        .or_else(|| parts.uri.authority().map(|authority| authority.as_str()))
        .unwrap_or("localhost");
    let scheme = parts.uri.scheme_str().unwrap_or("http");
    format!("{scheme}://{host}{path}")
}

impl<S, RequestBody, ResponseBody> Service<Request<RequestBody>> for MarinerService<S>
where
    S: Service<Request<RequestBody>, Response = Response<ResponseBody>> + Clone + Send + 'static,
    S::Future: Send + 'static,
    RequestBody: Send + 'static,
    ResponseBody: Body<Data = Bytes> + Send + 'static,
    ResponseBody::Error: Into<BoxError>,
{
    type Response = Response<MarinerBody<ResponseBody>>;
    type Error = S::Error;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, S::Error>> + Send>>;

    fn poll_ready(&mut self, context: &mut Context<'_>) -> Poll<Result<(), S::Error>> {
        self.inner.poll_ready(context)
    }

    fn call(&mut self, request: Request<RequestBody>) -> Self::Future {
        // The service that was ready serves this request; a clone takes its place
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let pages = self.pages.clone();
        let (parts, body) = request.into_parts();
        let proxied = pages.proxied(&parts.headers);
        let url = match &self.request_url {
            Some(url) => url(&parts),
            None => default_url(&parts),
        };
        let method = parts.method.clone();
        let request_headers = parts.headers.clone();
        let request = Request::from_parts(parts, body);
        Box::pin(async move {
            let response = inner.call(request).await?;
            let (mut parts, body) = response.into_parts();
            if proxied {
                pages.for_proxy(&mut parts.headers);
                return Ok(Response::from_parts(parts, MarinerBody::passed(body)));
            }
            let whole = matches!(body.size_hint().exact(), Some(size) if size <= MAX_HELD);
            if !whole || !is_page(&method, parts.status, &parts.headers) {
                return Ok(Response::from_parts(parts, MarinerBody::passed(body)));
            }
            let page = match body.collect().await {
                Ok(collected) => collected.to_bytes(),
                // The app's body failed: so does the response
                Err(error) => return Ok(Response::from_parts(parts, MarinerBody::failed(error.into()))),
            };
            let page = pages.pipe(page, &mut parts.headers, &url, &request_headers).await;
            parts.status = page.status();
            Ok(Response::from_parts(parts, MarinerBody::rendered(page)))
        })
    }
}

use axum::{
    body::Body,
    extract::Request,
    http::{StatusCode, Uri},
    response::Response,
};
use hyper::upgrade;
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::{TokioExecutor, TokioIo},
};
use tokio::io::copy_bidirectional;

/// Each Vite process owns its upstream address and connection pool.
#[derive(Clone)]
pub struct ViteProxy {
    client: Client<HttpConnector, Body>,
    authority: String,
}

impl ViteProxy {
    pub fn new(port: u16) -> Self {
        Self {
            client: Client::builder(TokioExecutor::new()).build_http(),
            authority: format!("127.0.0.1:{port}"),
        }
    }

    pub async fn forward(&self, mut request: Request) -> anyhow::Result<Response> {
        // Preserve the browser's Host, path and query (including Vite's HMR token).
        *request.uri_mut() = Uri::builder()
            .scheme("http")
            .authority(self.authority.as_str())
            .path_and_query(
                request
                    .uri()
                    .path_and_query()
                    .map_or("/", |path| path.as_str()),
            )
            .build()?;
        let browser = upgrade::on(&mut request);
        let mut response = self.client.request(request).await?;
        if response.status() == StatusCode::SWITCHING_PROTOCOLS {
            // The browser upgrade completes only after we return the 101 response.
            let vite = upgrade::on(&mut response);
            tokio::spawn(async move {
                if let Ok((browser, vite)) = tokio::try_join!(browser, vite) {
                    let _ = copy_bidirectional(&mut TokioIo::new(browser), &mut TokioIo::new(vite))
                        .await;
                }
            });
        }
        Ok(response.map(Body::new))
    }
}

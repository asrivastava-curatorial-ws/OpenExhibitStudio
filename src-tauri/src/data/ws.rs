//! WebSocket sources: a live feed another system keeps sending (a sensor hub, a scoreboard, a
//! dashboard's stream). Each message comes in as the source's data; a message can be sent when the
//! connection opens (to subscribe), and rules can send more ("Send on a WebSocket"). The connection
//! comes back by itself after a break.

use super::{parse, with_secrets, Data};
use crate::core::CoreRef;
use crate::session::Event;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

/// Opens the connection (ws:// or wss://) with the source's headers.
async fn connect(core: &CoreRef, src: &Value) -> Result<tokio_tungstenite::WebSocketStream<Box<dyn Io>>> {
    let url = super::oauth::expand(core, &with_secrets(core, s(src, "url"))).await?;
    let mut req = url.as_str().into_client_request().map_err(|e| anyhow!("{url}: {e}"))?;
    for h in util::arr(src, "headers") {
        let (Some(k), Some(v)) = (h.get(0).and_then(Value::as_str), h.get(1).and_then(Value::as_str)) else { continue };
        if k.trim().is_empty() {
            continue;
        }
        let v = super::oauth::expand(core, &with_secrets(core, v)).await?;
        let name = axum::http::HeaderName::from_bytes(k.trim().as_bytes()).map_err(|_| anyhow!("bad header name {k}"))?;
        req.headers_mut().insert(name, v.parse().map_err(|_| anyhow!("bad value for header {k}"))?);
    }
    let uri = req.uri().clone();
    let host = uri.host().ok_or_else(|| anyhow!("{url}: no host"))?.trim_matches(['[', ']']).to_string();
    let secure = match uri.scheme_str() {
        Some("wss") => true,
        Some("ws") => false,
        _ => bail!("WebSocket addresses start with ws:// or wss://"),
    };
    let port = uri.port_u16().unwrap_or(if secure { 443 } else { 80 });
    let tcp = tokio::time::timeout(Duration::from_secs(10), tokio::net::TcpStream::connect((host.as_str(), port))).await.map_err(|_| anyhow!("{host}:{port} does not answer"))??;
    let _ = tcp.set_nodelay(true);
    let io: Box<dyn Io> = if secure {
        super::tls_provider();
        use rustls_platform_verifier::ConfigVerifierExt;
        let cfg = rustls::ClientConfig::with_platform_verifier().map_err(|e| anyhow!("TLS: {e}"))?;
        let name = rustls::pki_types::ServerName::try_from(host.clone()).map_err(|_| anyhow!("bad host name {host}"))?;
        Box::new(tokio_rustls::TlsConnector::from(std::sync::Arc::new(cfg)).connect(name, tcp).await.map_err(|e| anyhow!("{host}: {e}"))?)
    } else {
        Box::new(tcp)
    };
    let (ws, _) = tokio::time::timeout(Duration::from_secs(10), tokio_tungstenite::client_async(req, io)).await.map_err(|_| anyhow!("{url}: no answer"))?.map_err(|e| anyhow!("{url}: {e}"))?;
    Ok(ws)
}

/// Keeps a WebSocket source connected while its exhibit runs (generation `gen`).
pub async fn run(core: CoreRef, src: Value, gen: u64) {
    let id = s(&src, "id").to_string();
    let format = if s(&src, "format").is_empty() { "json".to_string() } else { s(&src, "format").to_string() };
    let mut wait = 1u64;
    while core.data.generation.load(Ordering::SeqCst) == gen {
        match connect(&core, &src).await {
            Ok(ws) => {
                wait = 1;
                let (mut tx, mut rx) = ws.split();
                let (out_tx, mut out_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
                core.data.ws.lock().insert(id.clone(), out_tx);
                let hello = core.interpolate(&with_secrets(&core, s(&src, "hello")), &Event::new("data", &id, "", Value::Null));
                if !hello.trim().is_empty() {
                    let _ = tx.send(Message::Text(hello.into())).await;
                }
                core.data.connected(&id);
                let why = loop {
                    tokio::select! {
                        m = rx.next() => match m {
                            Some(Ok(Message::Text(t))) => {
                                let data = parse(&format, t.as_bytes()).unwrap_or_else(|_| Value::String(t.to_string()));
                                Data::deliver(&core, &src, data, "data");
                            }
                            Some(Ok(Message::Binary(b))) => {
                                let data = parse(&format, &b).unwrap_or_else(|_| json!(format!("({} bytes)", b.len())));
                                Data::deliver(&core, &src, data, "data");
                            }
                            Some(Ok(Message::Ping(p))) => { let _ = tx.send(Message::Pong(p)).await; }
                            Some(Ok(Message::Close(_))) | None => break anyhow!("the server closed the connection"),
                            Some(Ok(_)) => {}
                            Some(Err(e)) => break anyhow!("{e}"),
                        },
                        out = out_rx.recv() => if let Some(text) = out {
                            if let Err(e) = tx.send(Message::Text(text.into())).await {
                                break anyhow!("{e}");
                            }
                        },
                        _ = tokio::time::sleep(Duration::from_secs(1)) => {
                            if core.data.generation.load(Ordering::SeqCst) != gen {
                                let _ = tx.send(Message::Close(None)).await;
                                break anyhow!("stopped");
                            }
                        }
                    }
                };
                core.data.ws.lock().remove(&id);
                if core.data.generation.load(Ordering::SeqCst) != gen {
                    return;
                }
                Data::failed(&core, &src, &why);
            }
            Err(e) => Data::failed(&core, &src, &e),
        }
        // Back off: 1, 2, 4 … 30 seconds.
        for _ in 0..wait {
            if core.data.generation.load(Ordering::SeqCst) != gen {
                return;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        wait = (wait * 2).min(30);
    }
}

/// Sends text on a WebSocket source's connection (a rule's action).
pub fn send(core: &CoreRef, source: &str, text: String) -> Result<()> {
    let tx = core.data.ws.lock().get(source).cloned().ok_or_else(|| anyhow!("that WebSocket is not connected"))?;
    tx.send(text).map_err(|_| anyhow!("that WebSocket closed"))
}

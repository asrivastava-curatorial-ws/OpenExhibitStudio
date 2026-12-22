//! Bridges for node networks: operators send OSC, MIDI and UDP messages through the core, and read
//! and write serial ports, TCP connections and UDP ports over a websocket each. Pages cannot open
//! sockets or ports themselves; the core does it for them (admin pages only).
//!
//! * `POST /api/io/osc` `{host, port, messages: [{address, args}]}`: numbers go as floats, `{"int": n}`
//!   as ints, text as strings, true and false as booleans.
//! * `GET /api/io/midi`: MIDI output ports. `POST /api/io/midi` `{port, messages: [[status, d1, d2]…]}`
//!   sends to the first output whose name contains `port` (any but "Midi Through" when empty).
//! * `POST /api/io/udp` `{host, port, data, encoding: "text" | "hex"}`: one datagram.
//! * When the message cannot go (no such computer or MIDI output), they answer `{ok: false, error}`.
//! * `/ws/io/serial?port=&baud=` and `/ws/io/tcp?host=&port=`: text from the page is written as it
//!   is (the page adds line endings); lines read come back as `{t:"line", text}`.
//!   `/ws/io/udp?port=`: datagrams received on a port, as `{t:"packet", from, text}`.
//!   Every socket first says `{t:"open", label}` or `{t:"error", text}`.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::Query;
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::{mpsc as std_mpsc, Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/io/osc", post(osc_send))
        .route("/api/io/midi", get(midi_ports).post(midi_send))
        .route("/api/io/udp", post(udp_send))
        .route("/ws/io/serial", get(ws_serial))
        .route("/ws/io/tcp", get(ws_tcp))
        .route("/ws/io/udp", get(ws_udp))
}

// ---------------------------------------------------------------- UDP out (OSC and raw)

fn udp_socket() -> Result<Arc<UdpSocket>> {
    static SOCK: OnceLock<Mutex<Option<Arc<UdpSocket>>>> = OnceLock::new();
    let cell = SOCK.get_or_init(|| Mutex::new(None));
    let mut g = cell.lock();
    if let Some(s) = g.as_ref() {
        return Ok(s.clone());
    }
    let sock = UdpSocket::bind(("0.0.0.0", 0))?;
    let _ = sock.set_broadcast(true);
    let sock = Arc::new(sock);
    *g = Some(sock.clone());
    Ok(sock)
}

/// `host` and `port` as an address (names are looked up off the async runtime).
async fn resolve(host: &str, port: u16) -> Result<SocketAddr> {
    let host = if host.trim().is_empty() { "127.0.0.1".to_string() } else { host.trim().to_string() };
    if port == 0 {
        bail!("no port");
    }
    let h = host.clone();
    tokio::task::spawn_blocking(move || (h.as_str(), port).to_socket_addrs().ok().and_then(|mut a| a.find(|x| x.is_ipv4()).or_else(|| (h.as_str(), port).to_socket_addrs().ok()?.next())))
        .await?
        .ok_or_else(|| anyhow!("cannot find {host}"))
}

fn port_of(b: &Value) -> u16 {
    util::num(b.get("port").unwrap_or(&Value::Null)).unwrap_or(0.0).clamp(0.0, 65535.0) as u16
}

/// One OSC argument from its JSON form.
pub fn osc_arg(v: &Value) -> Option<rosc::OscType> {
    use rosc::OscType;
    Some(match v {
        Value::Bool(b) => OscType::Bool(*b),
        Value::Number(n) => OscType::Float(n.as_f64()? as f32),
        Value::String(t) => OscType::String(t.clone()),
        Value::Object(o) => match o.get("int").and_then(Value::as_f64) {
            Some(i) => OscType::Int(i.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32),
            None => return None,
        },
        _ => return None,
    })
}

/// The packets for a list of `{address, args}` (one message each).
pub fn osc_packets(messages: &[Value]) -> Result<Vec<Vec<u8>>> {
    let mut out = Vec::new();
    for m in messages.iter().take(512) {
        let addr = s(m, "address");
        if !addr.starts_with('/') {
            bail!("OSC addresses start with / (not {addr:?})");
        }
        let args = util::arr(m, "args").iter().filter_map(osc_arg).collect();
        let msg = rosc::OscPacket::Message(rosc::OscMessage { addr: addr.to_string(), args });
        out.push(rosc::encoder::encode(&msg).map_err(|e| anyhow!("{e:?}"))?);
    }
    Ok(out)
}

/// Sends datagrams to `host:port` (show control: OSC and UDP cues). Errors come back as text.
pub async fn udp_out(host: &str, port: u16, packets: Vec<Vec<u8>>) -> Result<()> {
    let to = resolve(host, port).await?;
    let sock = udp_socket()?;
    for p in packets {
        sock.send_to(&p, to)?;
    }
    Ok(())
}

/// Sends MIDI messages to the first output whose name contains `port` (show control: MIDI cues).
pub async fn midi_out(port: &str, msgs: Vec<Vec<u8>>) -> Result<String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    midi_thread().lock().send((port.to_string(), msgs, tx)).map_err(|_| anyhow!("MIDI output stopped"))?;
    match tokio::time::timeout(Duration::from_secs(5), rx).await {
        Ok(Ok(Ok(name))) => Ok(name),
        Ok(Ok(Err(e))) => bail!(e),
        _ => bail!("the MIDI output does not answer"),
    }
}

/// Problems of the place things go (a name not found, no device, a refused port) are answers,
/// not failed requests: `{ok: false, error}`, which the operator shows.
fn not_sent(e: impl std::fmt::Display) -> Json<Value> {
    Json(json!({ "ok": false, "error": e.to_string() }))
}

async fn osc_send(Json(b): Json<Value>) -> ApiResult {
    let packets = osc_packets(util::arr(&b, "messages"))?;
    let to = match resolve(s(&b, "host"), port_of(&b)).await {
        Ok(t) => t,
        Err(e) => return Ok(not_sent(e)),
    };
    let sock = udp_socket()?;
    for p in &packets {
        if let Err(e) = sock.send_to(p, to) {
            return Ok(not_sent(format!("cannot send to {to}: {e}")));
        }
    }
    Ok(Json(json!({ "ok": true, "sent": packets.len() })))
}

/// Text, or bytes written as hex ("01 ff 7e" or "01ff7e").
pub fn payload(data: &str, encoding: &str) -> Result<Vec<u8>> {
    if encoding != "hex" {
        return Ok(data.as_bytes().to_vec());
    }
    let digits: String = data.chars().filter(|c| !c.is_whitespace() && *c != ',' && *c != ':').collect();
    let digits = digits.trim_start_matches("0x");
    if digits.len() % 2 != 0 {
        bail!("hex needs two digits per byte");
    }
    (0..digits.len()).step_by(2).map(|i| u8::from_str_radix(&digits[i..i + 2], 16).map_err(|_| anyhow!("not hex: {}", &digits[i..i + 2]))).collect()
}

async fn udp_send(Json(b): Json<Value>) -> ApiResult {
    let data = payload(s(&b, "data"), s(&b, "encoding"))?;
    if data.len() > 65000 {
        return Err(anyhow!("a datagram holds at most 65000 bytes").into());
    }
    let to = match resolve(s(&b, "host"), port_of(&b)).await {
        Ok(t) => t,
        Err(e) => return Ok(not_sent(e)),
    };
    if let Err(e) = udp_socket()?.send_to(&data, to) {
        return Ok(not_sent(format!("cannot send to {to}: {e}")));
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- MIDI out

type MidiJob = (String, Vec<Vec<u8>>, tokio::sync::oneshot::Sender<Result<String, String>>);

/// MIDI outputs live on their own thread: connections are opened there and never move.
fn midi_thread() -> &'static Mutex<std_mpsc::Sender<MidiJob>> {
    static TX: OnceLock<Mutex<std_mpsc::Sender<MidiJob>>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = std_mpsc::channel::<MidiJob>();
        std::thread::Builder::new()
            .name("midi-out".into())
            .spawn(move || {
                let mut conns: HashMap<String, (String, midir::MidiOutputConnection)> = HashMap::new();
                while let Ok((want, msgs, reply)) = rx.recv() {
                    let key = want.to_lowercase();
                    if !conns.contains_key(&key) {
                        match open_midi(&key) {
                            Ok(c) => {
                                conns.insert(key.clone(), c);
                            }
                            Err(e) => {
                                let _ = reply.send(Err(e.to_string()));
                                continue;
                            }
                        }
                    }
                    let (name, conn) = conns.get_mut(&key).unwrap();
                    let mut err = None;
                    for m in &msgs {
                        if let Err(e) = conn.send(m) {
                            err = Some(format!("{name}: {e}"));
                            break;
                        }
                    }
                    let name = name.clone();
                    if let Some(e) = err {
                        conns.remove(&key);
                        let _ = reply.send(Err(e));
                    } else {
                        let _ = reply.send(Ok(name));
                    }
                }
            })
            .expect("midi thread");
        Mutex::new(tx)
    })
}

fn midi_output_names() -> Result<Vec<String>> {
    let out = midir::MidiOutput::new("OpenExhibit nodes").map_err(|e| anyhow!("MIDI is not available: {e}"))?;
    Ok(out.ports().iter().filter_map(|p| out.port_name(p).ok()).collect())
}

fn open_midi(want: &str) -> Result<(String, midir::MidiOutputConnection)> {
    let out = midir::MidiOutput::new("OpenExhibit nodes").map_err(|e| anyhow!("MIDI is not available: {e}"))?;
    let ports = out.ports();
    let named: Vec<(String, &midir::MidiOutputPort)> = ports.iter().filter_map(|p| out.port_name(p).ok().map(|n| (n, p))).collect();
    let pick = named.iter().find(|(n, _)| {
        let l = n.to_lowercase();
        if want.is_empty() { !l.contains("through") && !l.contains("openexhibit") } else { l.contains(want) }
    });
    let Some((name, port)) = pick else {
        bail!(if want.is_empty() { "no MIDI output is connected".to_string() } else { format!("no MIDI output matching “{want}”") })
    };
    let name = name.clone();
    let conn = out.connect(port, "OpenExhibit nodes").map_err(|e| anyhow!("cannot open {name}: {e}"))?;
    Ok((name, conn))
}

/// Status and data bytes, checked: a status byte first, data bytes below 128.
pub fn midi_message(v: &Value) -> Option<Vec<u8>> {
    let a = v.as_array()?;
    let bytes: Vec<u8> = a.iter().take(3).filter_map(|x| x.as_f64()).map(|x| x.clamp(0.0, 255.0) as u8).collect();
    if bytes.is_empty() || bytes[0] < 0x80 || bytes[1..].iter().any(|b| *b > 127) {
        return None;
    }
    Some(bytes)
}

async fn midi_ports() -> ApiResult {
    let names = tokio::task::spawn_blocking(midi_output_names).await.map_err(|e| anyhow!("{e}"))?;
    match names {
        Ok(n) => Ok(Json(json!({ "outputs": n }))),
        Err(e) => Ok(Json(json!({ "outputs": [], "error": e.to_string() }))),
    }
}

async fn midi_send(Json(b): Json<Value>) -> ApiResult {
    let msgs: Vec<Vec<u8>> = util::arr(&b, "messages").iter().take(1024).filter_map(midi_message).collect();
    if msgs.is_empty() {
        return Ok(Json(json!({ "ok": true, "sent": 0 })));
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let n = msgs.len();
    midi_thread().lock().send((s(&b, "port").to_string(), msgs, tx)).map_err(|_| anyhow!("MIDI output stopped"))?;
    match tokio::time::timeout(Duration::from_secs(5), rx).await {
        Ok(Ok(Ok(name))) => Ok(Json(json!({ "ok": true, "sent": n, "port": name }))),
        Ok(Ok(Err(e))) => Ok(not_sent(e)),
        _ => Ok(not_sent("the MIDI output does not answer")),
    }
}

// ---------------------------------------------------------------- serial, TCP and UDP sockets

async fn say(ws: &mut WebSocket, v: Value) -> bool {
    ws.send(Message::Text(v.to_string().into())).await.is_ok()
}

/// Splits bytes into lines (\n, \r\n or a lone \r) as they arrive, keeping a partial line for
/// later. A line that never ends (a device without line endings) is passed on at 4 KiB.
#[derive(Default)]
pub struct Lines {
    buf: Vec<u8>,
    skip_lf: bool,
}

impl Lines {
    pub fn push(&mut self, data: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        for &c in data {
            if std::mem::take(&mut self.skip_lf) && c == b'\n' {
                continue;
            }
            match c {
                b'\n' => out.push(self.take()),
                b'\r' => {
                    out.push(self.take());
                    self.skip_lf = true;
                }
                _ => {
                    self.buf.push(c);
                    if self.buf.len() >= 4096 {
                        out.push(self.take());
                    }
                }
            }
        }
        out
    }

    fn take(&mut self) -> String {
        let s = String::from_utf8_lossy(&self.buf).into_owned();
        self.buf.clear();
        s
    }
}

/// Relays a byte stream and a page: lines to the page, the page's text to the stream.
async fn relay<S: AsyncRead + AsyncWrite + Unpin>(mut ws: WebSocket, stream: S, label: String) {
    let (mut r, mut w) = tokio::io::split(stream);
    if !say(&mut ws, json!({ "t": "open", "label": label })).await {
        return;
    }
    let mut lines = Lines::default();
    let mut chunk = vec![0u8; 4096];
    loop {
        tokio::select! {
            n = r.read(&mut chunk) => match n {
                Ok(0) => { let _ = say(&mut ws, json!({ "t": "error", "text": format!("{label} closed") })).await; break; }
                Ok(n) => {
                    for line in lines.push(&chunk[..n]) {
                        if !say(&mut ws, json!({ "t": "line", "text": line })).await { return; }
                    }
                }
                Err(e) => { let _ = say(&mut ws, json!({ "t": "error", "text": format!("{label}: {e}") })).await; break; }
            },
            m = ws.recv() => match m {
                Some(Ok(Message::Text(t))) => { if w.write_all(t.as_bytes()).await.is_err() || w.flush().await.is_err() { break; } }
                Some(Ok(Message::Binary(b))) => { if w.write_all(&b).await.is_err() || w.flush().await.is_err() { break; } }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
    let _ = ws.send(Message::Close(None)).await;
}

async fn ws_serial(Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade) -> Response {
    let port = q.get("port").cloned().unwrap_or_default();
    let baud: u32 = q.get("baud").and_then(|b| b.parse().ok()).unwrap_or(9600);
    ws.on_upgrade(move |mut socket| async move {
        if port.trim().is_empty() {
            let _ = say(&mut socket, json!({ "t": "error", "text": "choose a serial port" })).await;
            return;
        }
        use tokio_serial::SerialPortBuilderExt;
        match tokio_serial::new(&port, baud).timeout(Duration::from_millis(50)).open_native_async() {
            Ok(stream) => relay(socket, stream, format!("{port} at {baud} baud")).await,
            Err(e) => {
                let _ = say(&mut socket, json!({ "t": "error", "text": format!("cannot open {port}: {e}") })).await;
            }
        }
    })
}

async fn ws_tcp(Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade) -> Response {
    let host = q.get("host").cloned().unwrap_or_default();
    let port: u16 = q.get("port").and_then(|b| b.parse().ok()).unwrap_or(0);
    ws.on_upgrade(move |mut socket| async move {
        let to = match resolve(&host, port).await {
            Ok(a) => a,
            Err(e) => {
                let _ = say(&mut socket, json!({ "t": "error", "text": e.to_string() })).await;
                return;
            }
        };
        match tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect(to)).await {
            Ok(Ok(stream)) => {
                let _ = stream.set_nodelay(true);
                relay(socket, stream, format!("{host}:{port}")).await
            }
            Ok(Err(e)) => {
                let _ = say(&mut socket, json!({ "t": "error", "text": format!("cannot connect to {host}:{port}: {e}") })).await;
            }
            Err(_) => {
                let _ = say(&mut socket, json!({ "t": "error", "text": format!("{host}:{port} does not answer") })).await;
            }
        }
    })
}

async fn ws_udp(Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade) -> Response {
    let port: u16 = q.get("port").and_then(|b| b.parse().ok()).unwrap_or(0);
    ws.on_upgrade(move |mut socket| async move {
        if port == 0 {
            let _ = say(&mut socket, json!({ "t": "error", "text": "choose a port to listen on" })).await;
            return;
        }
        let sock = match tokio::net::UdpSocket::bind(("0.0.0.0", port)).await {
            Ok(s) => s,
            Err(e) => {
                let _ = say(&mut socket, json!({ "t": "error", "text": format!("cannot listen on UDP {port}: {e}") })).await;
                return;
            }
        };
        if !say(&mut socket, json!({ "t": "open", "label": format!("UDP {port}") })).await {
            return;
        }
        let mut buf = vec![0u8; 65536];
        loop {
            tokio::select! {
                r = sock.recv_from(&mut buf) => match r {
                    Ok((n, from)) => {
                        let text = String::from_utf8_lossy(&buf[..n]).into_owned();
                        let hex: String = buf[..n.min(256)].iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" ");
                        if !say(&mut socket, json!({ "t": "packet", "from": from.to_string(), "text": text, "hex": hex, "size": n })).await { break; }
                    }
                    Err(e) => { let _ = say(&mut socket, json!({ "t": "error", "text": e.to_string() })).await; break; }
                },
                m = socket.recv() => match m {
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                },
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_split_on_any_ending() {
        let mut l = Lines::default();
        assert_eq!(l.push(b"one\r\ntwo\nthree\rfour"), vec!["one", "two", "three"]);
        assert_eq!(l.push(b"\n"), vec!["four"]);
        // \r\n split across two reads is one line ending, not two.
        assert_eq!(l.push(b"a\r"), vec!["a"]);
        assert_eq!(l.push(b"\nb\n\n"), vec!["b", ""]);
        assert_eq!(l.push(&[b'x'; 5000]).len(), 1);
    }

    #[test]
    fn osc_and_midi_and_hex() {
        let p = osc_packets(&[json!({ "address": "/a/b", "args": [0.5, { "int": 3 }, "x", true] })]).unwrap();
        let (_, back) = rosc::decoder::decode_udp(&p[0]).unwrap();
        match back {
            rosc::OscPacket::Message(m) => {
                assert_eq!(m.addr, "/a/b");
                assert_eq!(m.args, vec![rosc::OscType::Float(0.5), rosc::OscType::Int(3), rosc::OscType::String("x".into()), rosc::OscType::Bool(true)]);
            }
            _ => panic!("message"),
        }
        assert!(osc_packets(&[json!({ "address": "a" })]).is_err());
        assert_eq!(midi_message(&json!([176, 7, 100])), Some(vec![176, 7, 100]));
        assert_eq!(midi_message(&json!([7, 7])), None);
        assert_eq!(midi_message(&json!([144, 200, 1])), None);
        assert_eq!(payload("01 ff:7E", "hex").unwrap(), vec![1, 255, 126]);
        assert!(payload("123", "hex").is_err());
        assert_eq!(payload("hi", "text").unwrap(), b"hi".to_vec());
    }
}

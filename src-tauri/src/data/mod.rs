//! Outside data for exhibits. Sources bring values into variables: web addresses (polled), GraphQL
//! APIs, databases (SQL), data files in the exhibit, MQTT topics, WebSocket feeds and webhooks other
//! systems call. Rules notify other systems: web requests, MQTT messages, WebSocket messages, e-mails
//! and database writes. Connections (mail server, MQTT broker, databases, OAuth 2 accounts), secrets
//! and the webhook key belong to the computer (connections.json in its data folder, readable only by
//! its user), never to the exhibit file or the site profile that pages and other computers receive.

pub mod oauth;
pub mod sql;
pub mod ws;

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::session::Event;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

#[derive(Default)]
pub struct Data {
    generation: AtomicU64,
    /// The sources now running (and their JSON, so that edits elsewhere do not restart them).
    running: Mutex<(String, Vec<Value>)>,
    /// Last result of each source: raw (shortened) and the values given to variables.
    last: Mutex<HashMap<String, Value>>,
    /// The MQTT client for outgoing messages: broker, client, and whether its loop should run.
    mqtt: Mutex<Option<(String, rumqttc::AsyncClient, Arc<std::sync::atomic::AtomicBool>)>>,
    /// Open WebSocket sources: where their outgoing messages go.
    ws: Mutex<HashMap<String, tokio::sync::mpsc::UnboundedSender<String>>>,
}

/// TLS uses *ring*: it builds on every platform without extra tools (aws-lc-rs, the provider
/// with post-quantum key exchange, needs CMake and NASM on Windows).
#[allow(deprecated)]
pub fn tls_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        tls_provider();
        reqwest::Client::builder().timeout(Duration::from_secs(20)).user_agent(concat!("OpenExhibit/", env!("CARGO_PKG_VERSION"))).build().expect("http client")
    })
}

/// `{secret:name}` in headers and bodies: values kept in this computer's settings.
pub(crate) fn with_secrets(core: &CoreRef, text: &str) -> String {
    if !text.contains("{secret:") {
        return text.to_string();
    }
    let secrets = connection(core, "secrets");
    let mut out = String::new();
    let mut rest = text;
    while let Some(i) = rest.find("{secret:") {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 8..];
        match tail.find('}') {
            Some(j) => {
                out.push_str(secrets.get(&tail[..j]).and_then(Value::as_str).unwrap_or(""));
                rest = &tail[j + 1..];
            }
            None => {
                out.push_str(&rest[i..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

pub async fn http(core: &CoreRef, method: &str, url: &str, headers: &[(String, String)], body: Option<String>) -> Result<(u16, String, Vec<u8>)> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        bail!("web addresses start with http:// or https://");
    }
    let m = reqwest::Method::from_bytes(method.to_ascii_uppercase().as_bytes()).unwrap_or(reqwest::Method::GET);
    let mut req = client().request(m, oauth::expand(core, &with_secrets(core, url)).await?);
    for (k, v) in headers {
        if !k.trim().is_empty() {
            req = req.header(k.trim(), oauth::expand(core, &with_secrets(core, v)).await?);
        }
    }
    if let Some(b) = body {
        req = req.body(with_secrets(core, &b));
    }
    let r = req.send().await.map_err(|e| anyhow!("{url}: {e}"))?;
    let status = r.status().as_u16();
    let ct = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let bytes = r.bytes().await.map_err(|e| anyhow!("{url}: {e}"))?;
    if bytes.len() > 20 * 1024 * 1024 {
        bail!("{url}: more than 20 MB");
    }
    Ok((status, ct, bytes.to_vec()))
}

// ---------------------------------------------------------------- formats and paths

fn number_or_text(s: &str) -> Value {
    let t = s.trim();
    if !t.is_empty() {
        if let Ok(n) = t.parse::<f64>() {
            if n.is_finite() {
                return util::json_num(n);
            }
        }
    }
    Value::String(s.to_string())
}

/// CSV with a header row: `{ rows: [ {column: value} ] }` (numbers stay numbers).
pub fn parse_csv(text: &str) -> Value {
    let mut lines: Vec<Vec<String>> = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let sep = if text.lines().next().map(|l| l.matches(';').count() > l.matches(',').count()).unwrap_or(false) { ';' } else { ',' };
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                field.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            c if c == sep && !quoted => row.push(std::mem::take(&mut field)),
            '\r' if !quoted => {}
            '\n' if !quoted => {
                row.push(std::mem::take(&mut field));
                lines.push(std::mem::take(&mut row));
            }
            c => field.push(c),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        lines.push(row);
    }
    lines.retain(|r| r.iter().any(|f| !f.trim().is_empty()));
    let Some(header) = lines.first().cloned() else { return json!({ "rows": [] }) };
    let rows: Vec<Value> = lines[1..].iter().map(|r| Value::Object(header.iter().enumerate().map(|(i, h)| (h.trim().to_string(), number_or_text(r.get(i).map(String::as_str).unwrap_or("")))).collect())).collect();
    json!({ "rows": rows })
}

/// XML (RSS, Atom, sensor feeds) as JSON: children by name (repeated ones become lists),
/// attributes as `@name`, text as the value (or `#text` beside children).
pub fn parse_xml(text: &str) -> Result<Value> {
    use quick_xml::events::Event as X;
    let mut reader = quick_xml::Reader::from_str(text);
    reader.config_mut().trim_text(true);
    let mut stack: Vec<(String, Map<String, Value>, String)> = vec![("".into(), Map::new(), String::new())];
    loop {
        match reader.read_event()? {
            X::Start(e) => {
                let mut m = Map::new();
                for a in e.attributes().flatten() {
                    m.insert(format!("@{}", String::from_utf8_lossy(a.key.local_name().as_ref())), number_or_text(&a.unescape_value().unwrap_or_default()));
                }
                stack.push((String::from_utf8_lossy(e.local_name().as_ref()).to_string(), m, String::new()));
            }
            X::Empty(e) => {
                let mut m = Map::new();
                for a in e.attributes().flatten() {
                    m.insert(format!("@{}", String::from_utf8_lossy(a.key.local_name().as_ref())), number_or_text(&a.unescape_value().unwrap_or_default()));
                }
                let name = String::from_utf8_lossy(e.local_name().as_ref()).to_string();
                let v = if m.is_empty() { Value::String(String::new()) } else { Value::Object(m) };
                add_child(&mut stack.last_mut().unwrap().1, name, v);
            }
            X::Text(t) => stack.last_mut().unwrap().2.push_str(&t.unescape().map(|c| c.to_string()).unwrap_or_default()),
            X::CData(t) => stack.last_mut().unwrap().2.push_str(&String::from_utf8_lossy(&t)),
            X::End(_) => {
                let (name, mut m, text) = stack.pop().unwrap();
                let v = if m.is_empty() {
                    number_or_text(&text)
                } else {
                    if !text.trim().is_empty() {
                        m.insert("#text".into(), number_or_text(&text));
                    }
                    Value::Object(m)
                };
                add_child(&mut stack.last_mut().ok_or_else(|| anyhow!("bad XML"))?.1, name, v);
            }
            X::Eof => break,
            _ => {}
        }
    }
    Ok(Value::Object(stack.pop().map(|s| s.1).unwrap_or_default()))
}

fn add_child(m: &mut Map<String, Value>, name: String, v: Value) {
    match m.get_mut(&name) {
        Some(Value::Array(a)) => a.push(v),
        Some(existing) => {
            let first = existing.take();
            *existing = Value::Array(vec![first, v]);
        }
        None => {
            m.insert(name, v);
        }
    }
}

pub fn parse(format: &str, bytes: &[u8]) -> Result<Value> {
    let text = String::from_utf8_lossy(bytes);
    Ok(match format {
        "json" => serde_json::from_str(&text).map_err(|e| anyhow!("not JSON: {e}"))?,
        "csv" => parse_csv(&text),
        "xml" | "rss" => parse_xml(&text)?,
        "sparql" => parse_sparql(&text)?,
        _ => Value::String(text.trim().to_string()),
    })
}

/// SPARQL results (JSON) as `{ vars, rows }`: one row per answer, each variable its plain value
/// (numbers and true/false as such). An ASK query gives `{ answer }`.
pub fn parse_sparql(text: &str) -> Result<Value> {
    let v: Value = serde_json::from_str(text).map_err(|e| anyhow!("not SPARQL results (JSON): {e}"))?;
    if let Some(b) = v.get("boolean") {
        return Ok(json!({ "answer": b }));
    }
    let typed = |x: &Value| -> Value {
        let val = s(x, "value");
        let dt = s(x, "datatype").rsplit(['#', '/']).next().unwrap_or("");
        match dt {
            "integer" | "int" | "long" | "short" | "decimal" | "double" | "float" | "nonNegativeInteger" | "positiveInteger" | "negativeInteger" | "nonPositiveInteger" | "unsignedInt" | "unsignedLong" => number_or_text(val),
            "boolean" => json!(val == "true" || val == "1"),
            _ => json!(val),
        }
    };
    let rows: Vec<Value> = util::arr(&v["results"], "bindings").iter().map(|b| Value::Object(b.as_object().map(|o| o.iter().map(|(k, x)| (k.clone(), typed(x))).collect()).unwrap_or_default())).collect();
    Ok(json!({ "vars": v["head"]["vars"], "rows": rows }))
}

/// Values for SQL parameters: a value that is just `{name}` keeps its kind (a number stays a number);
/// any other text is filled in as text.
pub fn param_values(core: &CoreRef, x: &Value, ev: &Event) -> Vec<Value> {
    util::arr(x, "params")
        .iter()
        .map(|p| {
            let t = p.as_str().unwrap_or("").trim();
            let whole = t.strip_prefix('{').and_then(|r| r.strip_suffix('}')).filter(|k| !k.is_empty() && !k.contains(['{', '}', ':']));
            match whole.and_then(|k| core.raw_value(k, ev)) {
                Some(v) => match v {
                    Value::Object(_) | Value::Array(_) => json!(v.to_string()),
                    v => v,
                },
                None => json!(core.interpolate(p.as_str().unwrap_or(""), ev)),
            }
        })
        .collect()
}

/// `main.temp`, `items[0].title`, `rows[2].price`, `[0]`; a single item list counts as its item
/// for a name (handy with XML).
pub fn at<'a>(v: &'a Value, path: &str) -> Option<&'a Value> {
    let mut cur = v;
    for part in path.split('.').filter(|p| !p.is_empty()) {
        let (name, rest) = match part.find('[') {
            Some(i) => (&part[..i], &part[i..]),
            None => (part, ""),
        };
        if !name.is_empty() {
            cur = match cur {
                Value::Object(m) => m.get(name)?,
                Value::Array(a) if a.len() == 1 => a[0].get(name)?,
                _ => return None,
            };
        }
        for idx in rest.split('[').filter(|x| !x.is_empty()) {
            let i: i64 = idx.trim_end_matches(']').trim().parse().ok()?;
            let a = cur.as_array()?;
            let i = if i < 0 { a.len() as i64 + i } else { i };
            cur = a.get(i as usize)?;
        }
    }
    Some(cur)
}

/// Text for `{name.path}`, `{list[0].title}` and `{list[].title}` (every item, one per line).
pub fn path_text(root: &Value, rest: &str) -> String {
    if let Some(sub) = rest.strip_prefix("[]") {
        let sub = sub.trim_start_matches('.');
        return root.as_array().map(|a| a.iter().map(|it| at(it, sub).map(util::display).unwrap_or_default()).collect::<Vec<_>>().join("\n")).unwrap_or_default();
    }
    at(root, rest.trim_start_matches('.')).map(util::display).unwrap_or_default()
}

/// Values for variables from a source's result: `{var: value}`.
pub fn mapped(source: &Value, data: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    for m in util::arr(source, "maps") {
        let var = s(m, "var");
        if var.is_empty() {
            continue;
        }
        if let Some(v) = at(data, s(m, "path")) {
            out.insert(var.to_string(), v.clone());
        }
    }
    if let Some(l) = source.get("list").filter(|l| !s(l, "var").is_empty()) {
        let items = at(data, s(l, "path")).and_then(Value::as_array).cloned().unwrap_or_default();
        let max = l.get("max").and_then(Value::as_u64).unwrap_or(50) as usize;
        let fields: Vec<String> = util::arr(l, "fields").iter().filter_map(|f| f.as_str().map(str::to_string)).collect();
        let list: Vec<Value> = items
            .into_iter()
            .take(max)
            .map(|it| if fields.is_empty() { it } else { Value::Object(fields.iter().map(|f| (f.clone(), at(&it, f).cloned().unwrap_or(Value::Null))).collect()) })
            .collect();
        out.insert(s(l, "var").to_string(), Value::Array(list));
    }
    out
}

fn short(v: &Value) -> Value {
    let text = v.to_string();
    if text.len() <= 64 * 1024 {
        return v.clone();
    }
    Value::String(format!("{}…", &text[..text.char_indices().nth(64 * 1024).map(|(i, _)| i).unwrap_or(text.len())]))
}

// ---------------------------------------------------------------- sources

impl Data {
    pub fn values(&self) -> Value {
        Value::Object(self.last.lock().iter().map(|(k, v)| (k.clone(), v.clone())).collect())
    }

    /// Reads a source once: its data, or an error.
    pub async fn read(core: &CoreRef, src: &Value) -> Result<Value> {
        let format = if s(src, "format").is_empty() { "json" } else { s(src, "format") };
        match s(src, "kind") {
            "http" => {
                let headers: Vec<(String, String)> = util::arr(src, "headers").iter().filter_map(|h| Some((h.get(0)?.as_str()?.to_string(), h.get(1)?.as_str()?.to_string()))).collect();
                let method = if s(src, "method").is_empty() { "GET" } else { s(src, "method") };
                let body = if method == "POST" { Some(s(src, "body").to_string()) } else { None };
                let (status, _, bytes) = http(core, method, s(src, "url"), &headers, body).await?;
                if status >= 400 {
                    bail!("the server answered {status}");
                }
                parse(format, &bytes)
            }
            "file" => {
                let dir = core.exhibit.read().as_ref().map(|l| l.dir.clone()).ok_or_else(|| anyhow!("no exhibit"))?;
                let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone()).unwrap_or(Value::Null);
                let asset = doc.get("assets").and_then(|a| a.get(s(src, "asset"))).cloned().ok_or_else(|| anyhow!("choose the data file"))?;
                let path = util::safe_join(&dir, s(&asset, "path")).ok_or_else(|| anyhow!("bad file path"))?;
                parse(format, &tokio::fs::read(&path).await?)
            }
            "graphql" => {
                let vars: Value = match s(src, "variables").trim() {
                    "" => json!({}),
                    t => serde_json::from_str(t).map_err(|e| anyhow!("the variables are not JSON: {e}"))?,
                };
                let mut headers: Vec<(String, String)> = util::arr(src, "headers").iter().filter_map(|h| Some((h.get(0)?.as_str()?.to_string(), h.get(1)?.as_str()?.to_string()))).collect();
                if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("content-type")) {
                    headers.push(("content-type".into(), "application/json".into()));
                }
                headers.push(("accept".into(), "application/json".into()));
                let body = json!({ "query": s(src, "query"), "variables": vars }).to_string();
                let (status, _, bytes) = http(core, "POST", s(src, "url"), &headers, Some(body)).await?;
                let v: Value = serde_json::from_slice(&bytes).map_err(|_| anyhow!("the server answered {status}, not with JSON"))?;
                let data = v.get("data").cloned().unwrap_or(Value::Null);
                if let Some(errors) = v.get("errors").and_then(Value::as_array).filter(|e| !e.is_empty()) {
                    let msg = errors.iter().filter_map(|e| e.get("message").and_then(Value::as_str)).collect::<Vec<_>>().join("; ");
                    if data.is_null() {
                        bail!("GraphQL: {msg}");
                    }
                    core.note("warn", format!("Data {}: GraphQL: {msg}", s(src, "name")));
                }
                if status >= 400 && data.is_null() {
                    bail!("the server answered {status}");
                }
                Ok(data)
            }
            "sql" => {
                let db = sql::target(core, src)?;
                let params = param_values(core, src, &Event::new("data", s(src, "id"), "", Value::Null));
                sql::run(&db, s(src, "sql"), params, false).await
            }
            other => bail!("{other} sources are pushed, not read"),
        }
    }

    /// A pushed source (a WebSocket) is connected: no error now.
    pub fn connected(&self, id: &str) {
        let mut last = self.last.lock();
        let entry = last.entry(id.to_string()).or_insert_with(|| json!({ "values": {} }));
        entry["error"] = Value::Null;
        entry["connected"] = json!(util::unix_ms());
    }

    /// Gives a source's new data to the exhibit: variables, then its "data arrives" rules.
    pub fn deliver(core: &CoreRef, src: &Value, data: Value, kind: &str) {
        let values = mapped(src, &data);
        let was_failing = core.data.last.lock().insert(s(src, "id").to_string(), json!({ "at": util::unix_ms(), "data": short(&data), "values": values, "error": null })).is_some_and(|old| !old["error"].is_null());
        if was_failing {
            core.note("info", format!("Data {}: works again", s(src, "name")));
        }
        core.broadcast(json!({ "t": "data", "source": s(src, "id"), "values": &values }));
        // Variables first, so that the "data arrives" rules see the new values.
        if !values.is_empty() {
            core.set_vars(values);
        }
        let ev_source = if kind == "hook" { s(src, "hook").to_string() } else { s(src, "id").to_string() };
        core.dispatch(Event::new(if kind == "hook" { "hook" } else { "data" }, &ev_source, "", short(&data)));
    }

    /// Records a failed read; tells the operator once (not at every retry).
    fn failed(core: &CoreRef, src: &Value, e: &anyhow::Error) {
        let text = e.to_string();
        let first = {
            let mut last = core.data.last.lock();
            let entry = last.entry(s(src, "id").to_string()).or_insert_with(|| json!({ "values": {} }));
            let first = entry["error"].as_str() != Some(text.as_str());
            entry["error"] = json!(text);
            entry["failedAt"] = json!(util::unix_ms());
            first
        };
        if first {
            core.note("warn", format!("Data {}: {text}", s(src, "name")));
        }
    }

    /// An exhibit was loaded, or edited in Studio (`keep`): (re)start its sources. Not on follower
    /// computers, which get the variables from the main computer.
    pub fn load(&self, core: &CoreRef, doc: &Value, keep: bool) {
        let sources: Vec<Value> = doc.get("data").map(|d| util::arr(d, "sources").to_vec()).unwrap_or_default();
        self.start(core, sources, keep);
    }

    /// Runs these sources (Studio sends the ones being edited, `keep`).
    pub fn start(&self, core: &CoreRef, sources: Vec<Value>, keep: bool) {
        {
            let text = serde_json::to_string(&sources).unwrap_or_default();
            let mut running = self.running.lock();
            if keep && running.0 == text {
                return;
            }
            *running = (text, sources.clone());
        }
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        {
            let mut last = self.last.lock();
            if keep {
                last.retain(|id, _| sources.iter().any(|x| s(x, "id") == id));
            } else {
                last.clear();
            }
        }
        if core.cluster.is_follower() {
            return;
        }
        // After an edit, wait for typing to settle before reading.
        let settle = Duration::from_millis(if keep { 1500 } else { 0 });
        for src in sources {
            let core = core.clone();
            match s(&src, "kind") {
                "ws" => {
                    tokio::spawn(async move {
                        tokio::time::sleep(settle).await;
                        if core.data.generation.load(Ordering::SeqCst) == gen {
                            ws::run(core, src, gen).await;
                        }
                    });
                }
                "http" | "file" | "graphql" | "sql" => {
                    tokio::spawn(async move {
                        tokio::time::sleep(settle).await;
                        let every = Duration::from_secs_f64(src.get("interval").and_then(Value::as_f64).unwrap_or(60.0).max(1.0));
                        while core.data.generation.load(Ordering::SeqCst) == gen {
                            match Data::read(&core, &src).await {
                                Ok(d) => {
                                    if core.data.generation.load(Ordering::SeqCst) != gen {
                                        break;
                                    }
                                    Data::deliver(&core, &src, d, "data");
                                }
                                Err(e) => Data::failed(&core, &src, &e),
                            }
                            tokio::time::sleep(every).await;
                        }
                    });
                }
                "mqtt" => {
                    tokio::spawn(async move {
                        tokio::time::sleep(settle).await;
                        if core.data.generation.load(Ordering::SeqCst) != gen {
                            return;
                        }
                        if let Err(e) = subscribe(&core, &src, gen).await {
                            Data::failed(&core, &src, &e);
                        }
                    });
                }
                _ => {}
            }
        }
    }

    // ------------------------------------------------------------ outgoing

    pub async fn mqtt_publish(core: &CoreRef, topic: &str, payload: &str, retain: bool) -> Result<()> {
        let conn = connection(core, "mqtt");
        let host = s(&conn, "host").to_string();
        if host.is_empty() {
            bail!("set up the MQTT broker in Data → Connections");
        }
        let key = format!("{host}:{}", s(&conn, "port"));
        let existing = core.data.mqtt.lock().as_ref().filter(|(k, _, _)| *k == key).map(|(_, c, _)| c.clone());
        let client = match existing {
            Some(c) => c,
            None => {
                let (c, mut ev) = rumqttc::AsyncClient::new(mqtt_options(&conn, "out"), 32);
                let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
                let running = alive.clone();
                tokio::spawn(async move {
                    // Keeps (re)connecting until the connection settings change.
                    while running.load(Ordering::SeqCst) {
                        if ev.poll().await.is_err() {
                            tokio::time::sleep(Duration::from_secs(2)).await;
                        }
                    }
                });
                if let Some((_, _, old)) = core.data.mqtt.lock().replace((key, c.clone(), alive)) {
                    old.store(false, Ordering::SeqCst);
                }
                c
            }
        };
        client.publish(topic, rumqttc::QoS::AtLeastOnce, retain, payload.as_bytes().to_vec()).await.map_err(|e| anyhow!("MQTT: {e}"))
    }
}

fn connections_path(core: &CoreRef) -> std::path::PathBuf {
    core.site.read().data_dir.join("connections.json")
}

/// This computer's connections: `{ smtp, mqtt, secrets, hookKey }`.
pub fn connections(core: &CoreRef) -> Value {
    util::read_json(&connections_path(core)).ok().filter(Value::is_object).unwrap_or_else(|| json!({}))
}

/// Changes this computer's connections, one change at a time (tokens refresh while Studio saves).
pub(crate) fn update_connections<T>(core: &CoreRef, f: impl FnOnce(&mut Value) -> Result<T>) -> Result<T> {
    let _one = CONNECTIONS.lock();
    let mut c = connections(core);
    let out = f(&mut c)?;
    save_connections(core, &c)?;
    Ok(out)
}

static CONNECTIONS: Mutex<()> = Mutex::new(());

pub(crate) fn save_connections(core: &CoreRef, v: &Value) -> Result<()> {
    let path = connections_path(core);
    util::write_json(&path, v, false)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn connection(core: &CoreRef, which: &str) -> Value {
    connections(core).get(which).cloned().unwrap_or(json!({}))
}

fn mqtt_options(conn: &Value, role: &str) -> rumqttc::MqttOptions {
    let port = conn.get("port").and_then(|p| p.as_u64().or_else(|| p.as_str().and_then(|x| x.parse().ok()))).unwrap_or(1883) as u16;
    let mut o = rumqttc::MqttOptions::new(format!("openexhibit-{role}-{}", util::random_secret(6)), s(conn, "host"), port);
    o.set_keep_alive(Duration::from_secs(20));
    if !s(conn, "user").is_empty() {
        o.set_credentials(s(conn, "user"), s(conn, "password"));
    }
    o
}

async fn subscribe(core: &CoreRef, src: &Value, gen: u64) -> Result<()> {
    let conn = connection(core, "mqtt");
    if s(&conn, "host").is_empty() {
        bail!("set up the MQTT broker in Data → Connections");
    }
    let topic = s(src, "topic").to_string();
    let format = if s(src, "format").is_empty() { "json".to_string() } else { s(src, "format").to_string() };
    let (client, mut ev) = rumqttc::AsyncClient::new(mqtt_options(&conn, "in"), 32);
    client.subscribe(&topic, rumqttc::QoS::AtMostOnce).await?;
    while core.data.generation.load(Ordering::SeqCst) == gen {
        match tokio::time::timeout(Duration::from_secs(1), ev.poll()).await {
            Ok(Ok(rumqttc::Event::Incoming(rumqttc::Packet::Publish(p)))) => {
                let data = parse(&format, &p.payload).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&p.payload).to_string()));
                Data::deliver(core, src, json!({ "topic": p.topic, "value": data }), "data");
            }
            Ok(Ok(rumqttc::Event::Incoming(rumqttc::Packet::ConnAck(_)))) => {
                // (Re)subscribe after reconnecting.
                let _ = client.subscribe(&topic, rumqttc::QoS::AtMostOnce).await;
            }
            Ok(Err(e)) => {
                Data::failed(core, src, &anyhow!("MQTT: {e}"));
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
            _ => {}
        }
    }
    let _ = client.disconnect().await;
    Ok(())
}

// ---------------------------------------------------------------- e-mail (SMTP)

trait Stream: Read + Write + Send {}
impl<T: Read + Write + Send> Stream for T {}

fn smtp_tls(host: &str, tcp: std::net::TcpStream) -> Result<Box<dyn Stream>> {
    use rustls_platform_verifier::ConfigVerifierExt;
    tls_provider();
    let config = rustls::ClientConfig::with_platform_verifier()?;
    let name = rustls::pki_types::ServerName::try_from(host.to_string()).map_err(|_| anyhow!("bad server name {host}"))?;
    let conn = rustls::ClientConnection::new(Arc::new(config), name)?;
    Ok(Box::new(rustls::StreamOwned::new(conn, tcp)))
}

fn smtp_reply(r: &mut BufReader<Box<dyn Stream>>) -> Result<(u16, String)> {
    let mut all = String::new();
    loop {
        let mut line = String::new();
        if r.read_line(&mut line)? == 0 {
            bail!("the mail server closed the connection");
        }
        all.push_str(&line);
        if line.len() < 4 || line.as_bytes()[3] != b'-' {
            let code = line.get(..3).and_then(|c| c.parse().ok()).unwrap_or(0);
            return Ok((code, all));
        }
    }
}

fn smtp_cmd(r: &mut BufReader<Box<dyn Stream>>, cmd: &str, ok: u16) -> Result<String> {
    r.get_mut().write_all(format!("{cmd}\r\n").as_bytes())?;
    let (code, text) = smtp_reply(r)?;
    if code / 100 != ok / 100 {
        let shown = if cmd.starts_with("AUTH") { "AUTH" } else { cmd };
        bail!("the mail server refused {shown}: {}", text.trim());
    }
    Ok(text)
}

fn header_word(s: &str) -> String {
    use base64::Engine;
    if s.is_ascii() {
        s.to_string()
    } else {
        format!("=?UTF-8?B?{}?=", base64::engine::general_purpose::STANDARD.encode(s))
    }
}

/// Sends a plain-text e-mail through the computer's SMTP server (STARTTLS on 587, TLS on 465).
pub fn send_mail(conn: &Value, to: &[String], subject: &str, body: &str) -> Result<()> {
    use base64::Engine;
    let host = s(conn, "host");
    if host.is_empty() {
        bail!("set up e-mail in Data → Connections");
    }
    let port = conn.get("port").and_then(|p| p.as_u64().or_else(|| p.as_str().and_then(|x| x.parse().ok()))).unwrap_or(587) as u16;
    let security = s(conn, "security");
    let from = if s(conn, "from").is_empty() { s(conn, "user") } else { s(conn, "from") };
    let addr = std::net::ToSocketAddrs::to_socket_addrs(&(host, port))?.next().ok_or_else(|| anyhow!("cannot find {host}"))?;
    let tcp = std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(10))?;
    tcp.set_read_timeout(Some(Duration::from_secs(20)))?;
    let implicit = security == "tls" || (security.is_empty() && port == 465);
    let stream: Box<dyn Stream> = if implicit { smtp_tls(host, tcp.try_clone()?)? } else { Box::new(tcp.try_clone()?) };
    let mut r = BufReader::new(stream);
    let (code, greet) = smtp_reply(&mut r)?;
    if code != 220 {
        bail!("the mail server said {}", greet.trim());
    }
    let mut ehlo = smtp_cmd(&mut r, "EHLO openexhibit.local", 250)?;
    if !implicit && security != "none" && ehlo.contains("STARTTLS") {
        smtp_cmd(&mut r, "STARTTLS", 220)?;
        r = BufReader::new(smtp_tls(host, tcp)?);
        ehlo = smtp_cmd(&mut r, "EHLO openexhibit.local", 250)?;
    } else if !implicit && security == "starttls" {
        bail!("the mail server does not offer STARTTLS");
    }
    let user = s(conn, "user");
    if !user.is_empty() {
        let token = base64::engine::general_purpose::STANDARD.encode(format!("\0{user}\0{}", s(conn, "password")));
        if ehlo.contains("PLAIN") || !ehlo.contains("LOGIN") {
            smtp_cmd(&mut r, &format!("AUTH PLAIN {token}"), 235)?;
        } else {
            smtp_cmd(&mut r, "AUTH LOGIN", 334)?;
            smtp_cmd(&mut r, &base64::engine::general_purpose::STANDARD.encode(user), 334)?;
            smtp_cmd(&mut r, &base64::engine::general_purpose::STANDARD.encode(s(conn, "password")), 235)?;
        }
    }
    smtp_cmd(&mut r, &format!("MAIL FROM:<{from}>"), 250)?;
    for t in to {
        smtp_cmd(&mut r, &format!("RCPT TO:<{t}>"), 250)?;
    }
    smtp_cmd(&mut r, "DATA", 354)?;
    let date = httpdate();
    let mut msg = format!(
        "From: {from}\r\nTo: {}\r\nSubject: {}\r\nDate: {date}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n",
        to.join(", "),
        header_word(subject)
    );
    for line in body.replace("\r\n", "\n").split('\n') {
        if line.starts_with('.') {
            msg.push('.');
        }
        msg.push_str(line);
        msg.push_str("\r\n");
    }
    msg.push_str(".\r\n");
    r.get_mut().write_all(msg.as_bytes())?;
    let (code, text) = smtp_reply(&mut r)?;
    if code != 250 {
        bail!("the mail server did not take the message: {}", text.trim());
    }
    let _ = smtp_cmd(&mut r, "QUIT", 221);
    Ok(())
}

fn httpdate() -> String {
    // RFC 5322 date in UTC.
    let secs = util::unix_ms() / 1000;
    let days = secs / 86400;
    let (h, m, s) = ((secs % 86400) / 3600, (secs % 3600) / 60, secs % 60);
    let wd = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][(days % 7) as usize];
    // Civil date from days since 1970-01-01.
    let z = days as i64 + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(mo <= 2);
    let month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][(mo - 1) as usize];
    format!("{wd}, {d:02} {month} {y} {h:02}:{m:02}:{s:02} +0000")
}

// ---------------------------------------------------------------- actions (from rules)

pub fn act(core: &CoreRef, a: &Value, ev: &Event) {
    let core = core.clone();
    let a = a.clone();
    let text = |k: &str| core.interpolate(s(&a, k), ev);
    match s(&a, "type") {
        "webhook" => {
            let (url, body) = (text("url"), text("body"));
            let method = if s(&a, "method").is_empty() { "POST".to_string() } else { s(&a, "method").to_string() };
            let headers: Vec<(String, String)> = util::arr(&a, "headers").iter().filter_map(|h| Some((h.get(0)?.as_str()?.to_string(), core.interpolate(h.get(1)?.as_str()?, ev)))).collect();
            tokio::spawn(async move {
                let has_body = method != "GET" && !body.is_empty();
                let mut headers = headers;
                if has_body && !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("content-type")) {
                    let ct = if body.trim_start().starts_with(['{', '[']) { "application/json" } else { "text/plain; charset=utf-8" };
                    headers.push(("content-type".into(), ct.into()));
                }
                match http(&core, &method, &url, &headers, if has_body { Some(body) } else { None }).await {
                    Ok((st, _, _)) if st < 400 => {}
                    Ok((st, _, b)) => core.note("warn", format!("Web request to {url}: {st} {}", String::from_utf8_lossy(&b[..b.len().min(200)]))),
                    Err(e) => core.note("warn", format!("Web request: {e}")),
                }
            });
        }
        "sql" => {
            let params = param_values(&core, &a, ev);
            let db = sql::target(&core, &a);
            tokio::spawn(async move {
                let r = match db {
                    Ok(db) => sql::run(&db, s(&a, "sql"), params, true).await,
                    Err(e) => Err(e),
                };
                if let Err(e) = r {
                    core.note("warn", format!("Database: {e}"));
                }
            });
        }
        "ws" => {
            if let Err(e) = ws::send(&core, s(&a, "source"), text("message")) {
                core.note("warn", format!("WebSocket message: {e}"));
            }
        }
        "mqtt" => {
            let (topic, payload) = (text("topic"), text("payload"));
            let retain = a.get("retain").and_then(Value::as_bool).unwrap_or(false);
            tokio::spawn(async move {
                if let Err(e) = Data::mqtt_publish(&core, &topic, &payload, retain).await {
                    core.note("warn", format!("MQTT message: {e}"));
                }
            });
        }
        "email" => {
            static SENT: OnceLock<Mutex<HashMap<String, std::time::Instant>>> = OnceLock::new();
            let id = a.to_string();
            {
                let mut sent = SENT.get_or_init(Default::default).lock();
                if sent.get(&id).is_some_and(|t| t.elapsed() < Duration::from_secs(60)) {
                    core.note("info", "E-mail skipped: this action sent one less than a minute ago");
                    return;
                }
                sent.insert(id, std::time::Instant::now());
            }
            let to: Vec<String> = text("to").split([',', ';']).map(|t| t.trim().to_string()).filter(|t| t.contains('@')).collect();
            let (subject, body) = (text("subject"), text("body"));
            let conn = connection(&core, "smtp");
            tokio::spawn(async move {
                if to.is_empty() {
                    core.note("warn", "E-mail: no address to send to");
                    return;
                }
                let r = tokio::task::spawn_blocking(move || send_mail(&conn, &to, &subject, &body)).await;
                match r {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => core.note("warn", format!("E-mail: {e}")),
                    Err(e) => core.note("warn", format!("E-mail: {e}")),
                }
            });
        }
        _ => {}
    }
}

// ---------------------------------------------------------------- API

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/data/values", get(values_api))
        .route("/api/data/sources", post(sources_api))
        .route("/api/data/test", post(test_api))
        .route("/api/data/fetch", get(fetch_get).post(fetch_post))
        .route("/api/data/connections", get(connections_get).post(connections_post))
        .route("/api/data/send-test", post(send_test))
        .route("/api/data/oauth/start", post(oauth::start_api))
        .route("/api/data/oauth/token", post(oauth::token_api))
        .route("/api/data/oauth/forget", post(oauth::forget_api))
}

/// Webhooks other systems call: POST /hook/<name>?key=<the exhibit's hook key>.
pub fn public_routes() -> Router<CoreRef> {
    Router::new().route("/hook/{name}", post(hook).get(hook_get)).route("/oauth/callback", get(oauth::callback))
}

async fn values_api(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(core.data.values()))
}

async fn sources_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.data.start(&core, util::arr(&b, "sources").to_vec(), true);
    Ok(Json(json!({ "ok": true })))
}

async fn test_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let src = b.get("source").cloned().unwrap_or(Value::Null);
    // A source that cannot be read is an answer, not a failed request.
    match Data::read(&core, &src).await {
        Ok(data) => Ok(Json(json!({ "data": short(&data), "values": mapped(&src, &data) }))),
        Err(e) => Ok(Json(json!({ "error": format!("{e:#}") }))),
    }
}

async fn fetch_get(State(core): State<CoreRef>, Query(q): Query<HashMap<String, String>>) -> Result<Response, crate::server::ApiError> {
    let url = q.get("url").cloned().unwrap_or_default();
    let (status, ct, bytes) = http(&core, "GET", &url, &[], None).await?;
    Ok((StatusCode::from_u16(status).unwrap_or(StatusCode::OK), [("content-type", if ct.is_empty() { "text/plain".to_string() } else { ct })], bytes).into_response())
}

async fn fetch_post(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let headers: Vec<(String, String)> = util::arr(&b, "headers").iter().filter_map(|h| Some((h.get(0)?.as_str()?.to_string(), h.get(1)?.as_str()?.to_string()))).collect();
    let method = if s(&b, "method").is_empty() { "GET" } else { s(&b, "method") };
    let body = b.get("body").and_then(Value::as_str).map(str::to_string);
    let (status, ct, bytes) = http(&core, method, s(&b, "url"), &headers, body).await?;
    Ok(Json(json!({ "status": status, "type": ct, "text": String::from_utf8_lossy(&bytes) })))
}

const SECRET_FIELDS: [&str; 1] = ["password"];
const MASK: &str = "••••••";

async fn connections_get(State(core): State<CoreRef>) -> ApiResult {
    hook_key(&core);
    let mut c = connections(&core);
    // Passwords and secrets never leave the computer: show only that they are set.
    for k in ["smtp", "mqtt"] {
        if let Some(o) = c.get_mut(k).and_then(Value::as_object_mut) {
            for f in SECRET_FIELDS {
                if o.get(f).and_then(Value::as_str).is_some_and(|p| !p.is_empty()) {
                    o.insert(f.into(), json!(MASK));
                }
            }
        }
    }
    if let Some(o) = c.get_mut("secrets").and_then(Value::as_object_mut) {
        for v in o.values_mut() {
            *v = json!(MASK);
        }
    }
    if let Some(o) = c.get_mut("oauth").and_then(Value::as_object_mut) {
        for v in o.values_mut() {
            *v = oauth::public(v);
        }
    }
    if let Some(o) = c.get_mut("databases").and_then(Value::as_object_mut) {
        for v in o.values_mut() {
            if v.get("password").and_then(Value::as_str).is_some_and(|p| !p.is_empty()) {
                v["password"] = json!(MASK);
            }
        }
    }
    c["redirect"] = json!(oauth::redirect_uri(&core));
    Ok(Json(c))
}

/// Databases as Studio sends them back: a masked password keeps the stored one.
fn merge_databases(new: &Value, old: &Value) -> Value {
    let mut out = Map::new();
    if let Some(o) = new.as_object() {
        for (name, db) in o {
            let name = name.trim();
            if name.is_empty() || !db.is_object() {
                continue;
            }
            let mut d = json!({});
            for k in ["engine", "path", "host", "database", "user", "password"] {
                d[k] = json!(s(db, k).trim());
            }
            d["port"] = db.get("port").cloned().unwrap_or(Value::Null);
            d["tls"] = json!(db.get("tls").and_then(Value::as_bool).unwrap_or(false));
            if s(&d, "password") == MASK {
                d["password"] = json!(old.get(name).map(|o| s(o, "password")).unwrap_or(""));
            }
            out.insert(name.to_string(), d);
        }
    }
    Value::Object(out)
}

async fn connections_post(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    update_connections(&core, |c| {
        let next = next_connections(c, &b);
        *c = next;
        Ok(())
    })?;
    if let Some((_, _, alive)) = core.data.mqtt.lock().take() {
        alive.store(false, Ordering::SeqCst);
    }
    connections_get(State(core)).await
}

/// The connections Studio sends, with what it cannot see (masked passwords, tokens) kept.
fn next_connections(old: &Value, b: &Value) -> Value {
    let mut next = json!({ "smtp": b.get("smtp").cloned().unwrap_or(json!({})), "mqtt": b.get("mqtt").cloned().unwrap_or(json!({})), "secrets": b.get("secrets").cloned().unwrap_or(json!({})) });
    // Parts a sender leaves out stay as they were.
    next["oauth"] = match b.get("oauth") {
        Some(o) => oauth::merge(o, old.get("oauth").unwrap_or(&json!({}))),
        None => old.get("oauth").cloned().unwrap_or(json!({})),
    };
    next["databases"] = match b.get("databases") {
        Some(d) => merge_databases(d, old.get("databases").unwrap_or(&json!({}))),
        None => old.get("databases").cloned().unwrap_or(json!({})),
    };
    // Masked values that come back unchanged keep what was stored.
    for k in ["smtp", "mqtt"] {
        for f in SECRET_FIELDS {
            if next[k].get(f).and_then(Value::as_str) == Some(MASK) {
                next[k][f] = old.get(k).and_then(|o| o.get(f)).cloned().unwrap_or(json!(""));
            }
        }
    }
    if let Some(o) = next["secrets"].as_object_mut() {
        o.retain(|k, _| !k.trim().is_empty());
        for (k, v) in o.iter_mut() {
            if v.as_str() == Some(MASK) {
                *v = old.get("secrets").and_then(|s| s.get(k)).cloned().unwrap_or(json!(""));
            }
        }
    }
    // The webhook key changes only when asked ("new key").
    let new_key = b.get("newHookKey").and_then(Value::as_bool).unwrap_or(false);
    next["hookKey"] = json!(if new_key || s(old, "hookKey").is_empty() { util::random_secret(12) } else { s(old, "hookKey").to_string() });
    next
}

async fn send_test(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    match s(&b, "kind") {
        "email" => {
            let conn = connection(&core, "smtp");
            let to = vec![s(&b, "to").to_string()];
            tokio::task::spawn_blocking(move || send_mail(&conn, &to, "OpenExhibit test", "This message shows that e-mail from the exhibit works.")).await.map_err(|e| anyhow!("{e}"))??;
        }
        "mqtt" => Data::mqtt_publish(&core, if s(&b, "topic").is_empty() { "openexhibit/test" } else { s(&b, "topic") }, "hello from OpenExhibit", false).await?,
        _ => return Err(anyhow!("test what?").into()),
    }
    Ok(Json(json!({ "ok": true })))
}

/// The key other systems give when they call this computer's webhooks (made on first use).
pub fn hook_key(core: &CoreRef) -> String {
    let r = update_connections(core, |c| {
        let existing = s(c, "hookKey").to_string();
        if !existing.is_empty() {
            return Ok(existing);
        }
        let key = util::random_secret(12);
        c["hookKey"] = json!(key);
        Ok(key)
    });
    r.unwrap_or_else(|e| {
        core.note("warn", format!("Could not save the webhook key: {e}"));
        String::new()
    })
}

async fn hook_get(State(core): State<CoreRef>, Path(name): Path<String>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap) -> Result<Json<Value>, (StatusCode, String)> {
    let key = q.get("key").cloned().or_else(|| headers.get("x-hook-key").and_then(|v| v.to_str().ok()).map(str::to_string));
    let body = Value::Object(q.into_iter().filter(|(k, _)| k != "key").map(|(k, v)| (k, number_or_text(&v))).collect());
    hook_run(core, name, body, Some(key.unwrap_or_default())).await
}

async fn hook(State(core): State<CoreRef>, Path(name): Path<String>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap, raw: String) -> Result<Json<Value>, (StatusCode, String)> {
    let key = q.get("key").cloned().or_else(|| headers.get("x-hook-key").and_then(|v| v.to_str().ok()).map(str::to_string));
    let body = serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| if raw.trim().is_empty() { json!({}) } else { number_or_text(&raw) });
    hook_run(core, name, body, Some(key.unwrap_or_default())).await
}

async fn hook_run(core: CoreRef, name: String, body: Value, key: Option<String>) -> Result<Json<Value>, (StatusCode, String)> {
    let expected = hook_key(&core);
    let given = key.unwrap_or_default();
    if expected.is_empty() || !util::same_secret(&expected, &given) {
        return Err((StatusCode::FORBIDDEN, "wrong or missing key".into()));
    }
    let sources: Vec<Value> = core.data.running.lock().1.iter().filter(|x| s(x, "kind") == "hook" && s(x, "hook") == name).cloned().collect();
    if sources.is_empty() {
        // No source maps it: still a "another system calls the webhook" event.
        core.dispatch(Event::new("hook", &name, "", body));
        return Ok(Json(json!({ "ok": true })));
    }
    for src in sources {
        Data::deliver(&core, &src, body.clone(), "hook");
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_and_paths() {
        let csv = parse("csv", b"name,price\nTea,12.5\n\"Coffee, black\",20\n").unwrap();
        assert_eq!(at(&csv, "rows[1].name"), Some(&json!("Coffee, black")));
        assert_eq!(at(&csv, "rows[0].price"), Some(&json!(12.5)));
        let rss = parse("rss", b"<rss version=\"2.0\"><channel><title>News</title><item><title>One</title></item><item><title>Two</title></item></channel></rss>").unwrap();
        assert_eq!(at(&rss, "rss.channel.item[1].title"), Some(&json!("Two")));
        assert_eq!(at(&rss, "rss.@version"), Some(&json!(2)));
        let j = json!({ "main": { "temp": 24.5 }, "list": [ { "t": "a", "v": 1 }, { "t": "b", "v": 2 } ] });
        assert_eq!(at(&j, "list[-1].t"), Some(&json!("b")));
        let src = json!({ "maps": [ { "var": "temp", "path": "main.temp" } ], "list": { "var": "items", "path": "list", "fields": ["t"], "max": 1 } });
        let m = mapped(&src, &j);
        assert_eq!(m["temp"], json!(24.5));
        assert_eq!(m["items"], json!([{ "t": "a" }]));
        assert!(httpdate().ends_with("+0000"));
        let sp = parse("sparql", br#"{"head":{"vars":["m","mLabel","n"]},"results":{"bindings":[{"m":{"type":"uri","value":"http://www.wikidata.org/entity/Q1"},"mLabel":{"type":"literal","xml:lang":"en","value":"Science hall"},"n":{"type":"literal","datatype":"http://www.w3.org/2001/XMLSchema#integer","value":"42"}}]}}"#).unwrap();
        assert_eq!(at(&sp, "rows[0].mLabel"), Some(&json!("Science hall")));
        assert_eq!(at(&sp, "rows[0].n"), Some(&json!(42)));
        assert_eq!(parse("sparql", br#"{"head":{},"boolean":true}"#).unwrap(), json!({ "answer": true }));
    }

    #[test]
    fn sends_mail_to_a_plain_server() {
        use std::net::TcpListener;
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut r = BufReader::new(s.try_clone().unwrap());
            let (mut log, mut body, mut in_data) = (Vec::new(), String::new(), false);
            s.write_all(b"220 test ESMTP\r\n").unwrap();
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap() == 0 {
                    break;
                }
                if in_data {
                    if line == ".\r\n" {
                        in_data = false;
                        s.write_all(b"250 queued\r\n").unwrap();
                    } else {
                        body.push_str(&line);
                    }
                    continue;
                }
                log.push(line.trim_end().to_string());
                let reply: &[u8] = match line.split_whitespace().next().unwrap_or("") {
                    "EHLO" => b"250-test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n",
                    "AUTH" => b"235 ok\r\n",
                    "MAIL" | "RCPT" => b"250 ok\r\n",
                    "DATA" => {
                        in_data = true;
                        b"354 go on\r\n"
                    }
                    "QUIT" => {
                        s.write_all(b"221 bye\r\n").unwrap();
                        break;
                    }
                    _ => b"500 what\r\n",
                };
                s.write_all(reply).unwrap();
            }
            (log, body)
        });
        let conn = json!({ "host": "127.0.0.1", "port": port, "security": "none", "user": "kiosk@example.org", "password": "pw", "from": "kiosk@example.org" });
        send_mail(&conn, &["a@example.org".into(), "b@example.org".into()], "Tank low — ₹", "Line 1\n.dot line\nend").unwrap();
        let (log, body) = server.join().unwrap();
        assert_eq!(log[0], "EHLO openexhibit.local");
        assert!(log[1].starts_with("AUTH PLAIN "));
        assert_eq!(&log[2..5], ["MAIL FROM:<kiosk@example.org>", "RCPT TO:<a@example.org>", "RCPT TO:<b@example.org>"]);
        assert!(body.contains("Subject: =?UTF-8?B?"), "{body}");
        assert!(body.contains("\r\n..dot line\r\n"), "{body}");
        assert_eq!(log.last().map(String::as_str), Some("QUIT"));
    }
}

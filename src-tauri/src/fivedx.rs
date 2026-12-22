//! 5Dx theatres: show control of a 4D theatre (motion seats, VR headsets, effects) through the Control Server of
//! 5Dx Editor (protocol 5dx/1, its REST API v1): play a programme by its code, pause, resume, stop, restart, sync
//! all, black screens; and the show's state read back as exhibit inputs. Used by hardware devices of transport
//! "5dx", by the "theatre" exhibit action and by 4D-theatre cues.

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::time::Duration;

/// Commands a theatre takes (also the addresses of a theatre device's output channels).
pub const COMMANDS: [&str; 7] = ["play", "pause", "resume", "stop", "restart", "sync", "black"];

pub struct Theatre {
    base: String,
    user: String,
    password: String,
    token: Option<String>,
    http: reqwest::Client,
}

impl Theatre {
    pub fn new(url: &str, user: &str, password: &str) -> Self {
        let mut base = url.trim().trim_end_matches('/').to_string();
        if !base.contains("://") {
            base = format!("http://{base}");
        }
        // A bare host: the Control Server's default port.
        if base.matches(':').count() == 1 {
            base.push_str(":8080");
        }
        crate::data::tls_provider();
        let http = reqwest::Client::builder().timeout(Duration::from_secs(5)).user_agent(concat!("OpenExhibit/", env!("CARGO_PKG_VERSION"))).build().expect("http client");
        Theatre { base, user: user.to_string(), password: password.to_string(), token: None, http }
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    /// The server's health (no sign-in needed): product, version, protocol, devices connected.
    pub async fn health(&self) -> Result<Value> {
        let r = self.http.get(format!("{}/api/v1/health", self.base)).send().await.map_err(|e| anyhow!("cannot reach the 5Dx Control Server at {}: {e}", self.base))?;
        if !r.status().is_success() {
            bail!("{} answered {}", self.base, r.status());
        }
        Ok(serde_json::from_slice(&r.bytes().await?)?)
    }

    async fn login(&mut self) -> Result<()> {
        let r = with_json(self.http.post(format!("{}/api/v1/auth/login", self.base)), &json!({ "username": self.user, "password": self.password })).send().await?;
        let status = r.status();
        let body: Value = serde_json::from_slice(&r.bytes().await.unwrap_or_default()).unwrap_or(Value::Null);
        if !status.is_success() {
            bail!("the 5Dx Control Server refused the sign-in of “{}”: {}", self.user, detail(&body, status.as_u16()));
        }
        self.token = Some(body.get("token").and_then(Value::as_str).ok_or_else(|| anyhow!("no session token in the answer"))?.to_string());
        Ok(())
    }

    /// One API call, signing in (again) when needed.
    async fn call(&mut self, post: bool, path: &str, body: Option<Value>) -> Result<Value> {
        for attempt in 0..2 {
            if self.token.is_none() {
                self.login().await?;
            }
            let url = format!("{}{path}", self.base);
            let mut rq = if post { self.http.post(&url) } else { self.http.get(&url) };
            rq = rq.bearer_auth(self.token.as_deref().unwrap_or(""));
            if let Some(b) = &body {
                rq = with_json(rq, b);
            } else if post {
                rq = with_json(rq, &json!({}));
            }
            let r = rq.send().await?;
            let status = r.status().as_u16();
            let v: Value = serde_json::from_slice(&r.bytes().await.unwrap_or_default()).unwrap_or(Value::Null);
            match status {
                200..=299 => return Ok(v),
                401 if attempt == 0 => {
                    self.token = None;
                    continue;
                }
                403 => bail!("the user “{}” may not do that (needs the operator role)", self.user),
                409 => bail!("the theatre refused: {}", detail(&v, status)),
                _ => bail!("{}", detail(&v, status)),
            }
        }
        bail!("not signed in")
    }

    /// play (value = the programme's code), pause, resume, stop, restart, sync, black (value ≥ 0.5: on; < 0: toggle).
    pub async fn command(&mut self, command: &str, value: f64) -> Result<Value> {
        match command {
            "play" => {
                let code = value.round() as i64;
                if !(1..=9999).contains(&code) {
                    bail!("a programme's code is 1 … 9999 (not {value})");
                }
                self.call(true, "/api/v1/playback/play", Some(json!({ "programme_id": code }))).await
            }
            "pause" | "resume" | "stop" | "restart" | "sync" => self.call(true, &format!("/api/v1/playback/{command}"), None).await,
            "black" => {
                let body = if value < 0.0 { json!({}) } else { json!({ "enabled": value >= 0.5 }) };
                self.call(true, "/api/v1/playback/black_screen", Some(body)).await
            }
            other => bail!("unknown 5Dx command “{other}” (play, pause, resume, stop, restart, sync or black)"),
        }
    }

    pub async fn state(&mut self) -> Result<Value> {
        self.call(false, "/api/v1/playback/state", None).await
    }

    pub async fn programmes(&mut self) -> Result<Value> {
        self.call(false, "/api/v1/programmes?published=true", None).await
    }

    pub async fn devices(&mut self) -> Result<Value> {
        self.call(false, "/api/v1/devices", None).await
    }
}

fn with_json(rq: reqwest::RequestBuilder, body: &Value) -> reqwest::RequestBuilder {
    rq.header("content-type", "application/json").body(body.to_string())
}

fn detail(v: &Value, status: u16) -> String {
    match v.get("detail") {
        Some(Value::String(t)) => t.clone(),
        Some(Value::Object(o)) => o.get("detail").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| Value::Object(o.clone()).to_string()),
        Some(other) => other.to_string(),
        None => format!("HTTP {status}"),
    }
}

/// What a show snapshot says, by input address: state (IDLE, PREPARING, PLAYING, PAUSED, STOPPED), programme (its
/// code, 0 = none), title, position and duration (s), black (1/0), transition (1/0), loops; and devices (connected
/// headsets and platforms) when the device list is given.
pub fn readings(state: &Value, devices: Option<&Value>) -> Vec<(&'static str, Value)> {
    let t = state.get("timeline").cloned().unwrap_or(Value::Null);
    let flag = |v: Option<&Value>| json!(if v.and_then(Value::as_bool).unwrap_or(false) { 1 } else { 0 });
    let num = |v: Option<&Value>| v.and_then(Value::as_f64).map(|x| json!((x * 100.0).round() / 100.0)).unwrap_or(json!(0));
    let mut out = vec![
        ("state", json!(t.get("state").and_then(Value::as_str).unwrap_or("IDLE"))),
        ("programme", t.get("programme_id").and_then(Value::as_i64).map(|x| json!(x)).unwrap_or(json!(0))),
        ("title", json!(state.get("programme_name").and_then(Value::as_str).unwrap_or(""))),
        ("position", num(state.get("position_s"))),
        ("duration", num(t.get("duration_s"))),
        ("black", flag(state.get("black_screen"))),
        ("transition", flag(state.get("transition_active"))),
        ("loops", state.get("loop_count").and_then(Value::as_i64).map(|x| json!(x)).unwrap_or(json!(0))),
    ];
    if let Some(d) = devices {
        let count = |key: &str| -> usize {
            d.get(key).and_then(Value::as_array).map(|list| {
                list.iter().filter(|x| ["connected", "online"].iter().any(|k| x.get(*k).and_then(Value::as_bool) == Some(true)) || x.get("state").and_then(Value::as_str).map(|st| st != "offline" && st != "OFFLINE").unwrap_or(false)).count()
            }).unwrap_or(0)
        };
        out.push(("devices", json!(count("vr_players") + count("motion_platforms"))));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::State, http::HeaderMap, routing::{get, post}, Json, Router};
    use parking_lot::Mutex;
    use std::sync::Arc;

    #[derive(Default)]
    struct Fake {
        log: Vec<String>,
        tokens: u32,
        playing: Option<i64>,
        black: bool,
    }
    type S = Arc<Mutex<Fake>>;

    fn authed(h: &HeaderMap, s: &S) -> bool {
        let t = h.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
        t == format!("Bearer t{}", s.lock().tokens)
    }

    async fn serve() -> (String, S) {
        let st: S = Arc::default();
        let app = Router::new()
            .route("/api/v1/health", get(|| async { Json(json!({ "status": "ok", "product": "5Dx Control Server", "version": "1.0.0", "protocol": "5dx/1", "devices_connected": 2 })) }))
            .route("/api/v1/auth/login", post(|State(s): State<S>, Json(b): Json<Value>| async move {
                if b["password"] != "right" {
                    return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({ "detail": "bad credentials" })));
                }
                let mut f = s.lock();
                f.tokens += 1;
                f.log.push("login".into());
                (axum::http::StatusCode::OK, Json(json!({ "token": format!("t{}", f.tokens), "username": b["username"], "role": "OPERATOR" })))
            }))
            .route("/api/v1/playback/play", post(|State(s): State<S>, h: HeaderMap, Json(b): Json<Value>| async move {
                if !authed(&h, &s) {
                    return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({ "detail": "not signed in" })));
                }
                let code = b["programme_id"].as_i64().unwrap_or(0);
                if code == 404 {
                    return (axum::http::StatusCode::CONFLICT, Json(json!({ "detail": "programme 404 is not published", "result": "rejected" })));
                }
                let mut f = s.lock();
                f.playing = Some(code);
                f.log.push(format!("play {code}"));
                (axum::http::StatusCode::OK, Json(json!({ "result": "accepted", "action": "PLAY", "programme_id": code })))
            }))
            .route("/api/v1/playback/black_screen", post(|State(s): State<S>, h: HeaderMap, Json(b): Json<Value>| async move {
                if !authed(&h, &s) {
                    return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({})));
                }
                let mut f = s.lock();
                f.black = b.get("enabled").and_then(Value::as_bool).unwrap_or(!f.black);
                let line = format!("black {}", f.black);
                f.log.push(line);
                (axum::http::StatusCode::OK, Json(json!({ "result": "ok" })))
            }))
            .route("/api/v1/playback/stop", post(|State(s): State<S>, h: HeaderMap| async move {
                if !authed(&h, &s) {
                    return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({})));
                }
                let mut f = s.lock();
                f.playing = None;
                f.log.push("stop".into());
                (axum::http::StatusCode::OK, Json(json!({ "result": "accepted" })))
            }))
            .route("/api/v1/playback/state", get(|State(s): State<S>, h: HeaderMap| async move {
                if !authed(&h, &s) {
                    return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({})));
                }
                let f = s.lock();
                (axum::http::StatusCode::OK, Json(json!({
                    "server_time": 1793640216.07, "programme_name": if f.playing.is_some() { "Rollercoaster" } else { "" }, "position_s": 12.4812,
                    "loop_count": 0, "black_screen": f.black, "transition_active": false,
                    "timeline": { "timeline_id": 7, "state": if f.playing.is_some() { "PLAYING" } else { "IDLE" }, "programme_id": f.playing, "duration_s": 182.4, "loop": true },
                })))
            }))
            .with_state(st.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{addr}"), st)
    }

    #[tokio::test]
    async fn signs_in_commands_and_reads_the_show() {
        let (url, st) = serve().await;
        let mut t = Theatre::new(&url, "op", "right");
        assert_eq!(t.health().await.unwrap()["protocol"], "5dx/1");
        t.command("play", 3.0).await.unwrap();
        let s = t.state().await.unwrap();
        let r: std::collections::HashMap<_, _> = readings(&s, Some(&json!({ "vr_players": [{ "connected": true }, { "connected": false }], "motion_platforms": [{ "state": "PLAYING" }] }))).into_iter().collect();
        assert_eq!(r["state"], "PLAYING");
        assert_eq!(r["programme"], 3);
        assert_eq!(r["title"], "Rollercoaster");
        assert_eq!(r["position"], 12.48);
        assert_eq!(r["devices"], 2);
        t.command("black", 1.0).await.unwrap();
        t.command("black", -1.0).await.unwrap();
        assert!(!st.lock().black);
        // A refused command says why; a lost session signs in again.
        let e = t.command("play", 404.0).await.unwrap_err().to_string();
        assert!(e.contains("not published"), "{e}");
        st.lock().tokens += 1; // the server forgets the session
        t.command("stop", 0.0).await.unwrap();
        assert_eq!(st.lock().log, vec!["login", "play 3", "black true", "black false", "login", "stop"]);
        assert!(t.command("dance", 0.0).await.is_err());
        assert!(t.command("play", 0.0).await.is_err());
        // Wrong password.
        let mut bad = Theatre::new(&url, "op", "wrong");
        assert!(bad.state().await.unwrap_err().to_string().contains("refused the sign-in"));
        // A bare host gets the default port.
        assert_eq!(Theatre::new("192.168.10.2", "a", "b").base(), "http://192.168.10.2:8080");
    }
}

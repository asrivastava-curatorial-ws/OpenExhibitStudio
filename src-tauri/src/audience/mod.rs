//! Live audience sessions (AhaSlides-style) on visitors' phones over the local network.
//! Phones, the presenter console and boards get pushed updates over WebSockets; the whole
//! session is saved to SQLite after every change, so it resumes after a power cut.

pub mod ai;
pub mod room;
pub mod words;

use crate::core::{Core, CoreRef};
use crate::server::{ApiResult, Q};
use crate::session::Event;
use crate::util::{self, s};
use anyhow::{anyhow, bail};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxPath, Request, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use room::{Answer, Idea, Participant, Phase, Question, Room};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;
use tokio::sync::{watch, Notify};

pub struct Manager {
    dir: PathBuf,
    room: Mutex<Option<Room>>,
    db: Mutex<Option<(PathBuf, rusqlite::Connection)>>,
    rev: watch::Sender<u64>,
    dirty: Notify,
    join_base: Mutex<String>,
}

impl Manager {
    pub fn new(dir: PathBuf) -> Manager {
        let _ = std::fs::create_dir_all(&dir);
        Manager { dir, room: Mutex::new(None), db: Mutex::new(None), rev: watch::channel(0).0, dirty: Notify::new(), join_base: Mutex::new(String::new()) }
    }

    fn join_url(&self, code: &str) -> String {
        format!("{}/j/{code}", self.join_base.lock())
    }

    /// What boards show (also sent to every live page as `{t:"aud"}`).
    pub fn public_state(&self) -> Value {
        match self.room.lock().as_ref() {
            Some(r) => r.board(&self.join_url(&r.code)),
            None => json!({ "active": false }),
        }
    }

    fn changed(&self) {
        self.dirty.notify_one();
    }
}

/// Starts the ticker (timers) and the broadcaster (boards, presenter, phones, database).
pub fn start(core: &CoreRef) {
    let c = core.clone();
    tokio::spawn(async move {
        loop {
            c.audience.dirty.notified().await;
            tokio::time::sleep(Duration::from_millis(30)).await;
            let rev = c.audience.room.lock().as_ref().map(|r| r.rev).unwrap_or(0);
            let _ = c.audience.rev.send(rev);
            c.broadcast(json!({ "t": "aud", "aud": c.audience.public_state() }));
            save(&c);
        }
    });
    let c = core.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(200));
        loop {
            tick.tick().await;
            let now = c.now();
            let closed = c.audience.room.lock().as_mut().map(|r| r.tick(now)).unwrap_or(false);
            if closed {
                c.audience.changed();
            }
        }
    });
}

// ---------------------------------------------------------------- persistence

fn save(core: &Core) {
    let snapshot = match core.audience.room.lock().as_ref() {
        Some(r) => to_json(r),
        None => return,
    };
    let mut db = core.audience.db.lock();
    if let Some((_, conn)) = db.as_mut() {
        let res = conn.execute("INSERT OR REPLACE INTO state (id, saved, data) VALUES (1, ?1, ?2)", rusqlite::params![util::unix_ms() as i64, snapshot.to_string()]);
        if let Err(e) = res {
            eprintln!("audience save failed: {e}");
        }
    }
}

fn open_db(path: &PathBuf) -> anyhow::Result<rusqlite::Connection> {
    let conn = rusqlite::Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, saved INTEGER, data TEXT NOT NULL);")?;
    Ok(conn)
}

fn to_json(r: &Room) -> Value {
    json!({
        "code": r.code, "deck": r.deck, "index": r.index, "phase": r.phase.name(), "locked": r.locked, "started": r.started,
        "participants": r.participants.iter().map(|p| json!({ "id": p.id, "key": p.key, "name": p.name, "team": p.team, "avatar": p.avatar, "joined": p.joined, "score": p.score, "index": p.index, "fields": p.fields, "streak": p.streak })).collect::<Vec<_>>(),
        "answers": r.answers.iter().map(|a| json!({ "pid": a.pid, "slide": a.slide, "payload": a.payload, "correct": a.correct, "points": a.points, "ms": a.ms, "partial": a.partial, "bonus": a.bonus })).collect::<Vec<_>>(),
        "ideas": r.ideas.iter().map(|i| json!({ "id": i.id, "slide": i.slide, "pid": i.pid, "text": i.text, "votes": i.votes, "hidden": i.hidden })).collect::<Vec<_>>(),
        "questions": r.questions.iter().map(|q| json!({ "id": q.id, "pid": q.pid, "name": q.name, "text": q.text, "votes": q.votes, "approved": q.approved, "answered": q.answered, "hidden": q.hidden, "at": q.at })).collect::<Vec<_>>(),
        "spins": r.spins, "remaining": if r.deadline > 0.0 { Some(r.deadline - r.opened) } else { r.paused_left },
    })
}

fn from_json(v: &Value, assets: HashMap<String, String>) -> Room {
    let mut r = Room::new(s(v, "code").to_string(), v["deck"].clone(), assets);
    r.index = v["index"].as_u64().unwrap_or(0) as usize;
    r.phase = Phase::parse(s(v, "phase"));
    r.locked = v["locked"].as_bool().unwrap_or(false);
    r.started = v["started"].as_u64().unwrap_or(0);
    let strs = |x: &Value| x.as_array().map(|a| a.iter().filter_map(|y| y.as_str().map(str::to_string)).collect()).unwrap_or_default();
    r.participants = util::arr(v, "participants").iter().map(|p| Participant {
        id: s(p, "id").into(), key: s(p, "key").into(), name: s(p, "name").into(), team: s(p, "team").into(), avatar: s(p, "avatar").into(),
        joined: p["joined"].as_u64().unwrap_or(0), score: p["score"].as_f64().unwrap_or(0.0), index: p["index"].as_u64().unwrap_or(0) as usize,
        last_react: 0.0, opened: 0.0, online: false,
        fields: serde_json::from_value(p["fields"].clone()).unwrap_or_default(), streak: p["streak"].as_u64().unwrap_or(0) as u32,
    }).collect();
    r.answers = util::arr(v, "answers").iter().map(|a| Answer { pid: s(a, "pid").into(), slide: s(a, "slide").into(), payload: a["payload"].clone(), correct: a["correct"].as_bool(), points: a["points"].as_f64().unwrap_or(0.0), ms: a["ms"].as_f64().unwrap_or(0.0), partial: a["partial"].as_f64(), bonus: a["bonus"].as_f64().unwrap_or(0.0) }).collect();
    r.ideas = util::arr(v, "ideas").iter().map(|i| Idea { id: s(i, "id").into(), slide: s(i, "slide").into(), pid: s(i, "pid").into(), text: s(i, "text").into(), votes: strs(&i["votes"]), hidden: i["hidden"].as_bool().unwrap_or(false) }).collect();
    r.questions = util::arr(v, "questions").iter().map(|q| Question { id: s(q, "id").into(), pid: s(q, "pid").into(), name: s(q, "name").into(), text: s(q, "text").into(), votes: strs(&q["votes"]), approved: q["approved"].as_bool().unwrap_or(false), answered: q["answered"].as_bool().unwrap_or(false), hidden: q["hidden"].as_bool().unwrap_or(false), at: q["at"].as_u64().unwrap_or(0) }).collect();
    r.spins = serde_json::from_value(v["spins"].clone()).unwrap_or_default();
    // An open question resumes paused with the time it had left.
    if r.phase == Phase::Open {
        r.paused_left = v["remaining"].as_f64();
    }
    r
}

/// Asset id → path for the media a deck uses (slide pictures, image-choice options).
fn deck_assets(core: &Core, deck: &Value) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let ex = core.exhibit.read();
    let Some(l) = ex.as_ref() else { return out };
    let assets = l.doc.get("assets").cloned().unwrap_or_default();
    let mut want = Vec::new();
    if let Some(m) = deck.get("settings").and_then(|x| x.get("music")) {
        for k in ["lobby", "questions", "leaderboard"] {
            want.push(s(m, k).to_string());
        }
    }
    for sl in util::arr(deck, "slides") {
        want.push(s(sl, "image").to_string());
        want.push(s(sl, "video").to_string());
        if let Some(d) = sl.get("design") {
            want.push(s(d, "image").to_string());
        }
        for o in util::arr(sl, "options") {
            want.push(s(o, "image").to_string());
        }
    }
    for id in want.into_iter().filter(|i| !i.is_empty()) {
        if let Some(a) = assets.get(&id) {
            if let Some(p) = util::safe_join(&l.dir, s(a, "path")) {
                out.insert(id, p.to_string_lossy().to_string());
            }
        }
    }
    out
}

// ---------------------------------------------------------------- commands

impl Core {
    /// Presenter commands, also used by rules ("audience" action) and hardware clickers.
    pub fn audience_command(self: &CoreRef, cmd: &str) {
        let _ = host_command(self, &json!({ "cmd": cmd }));
    }
}

fn host_command(core: &CoreRef, b: &Value) -> anyhow::Result<Value> {
    let now = core.now();
    let cmd = s(b, "cmd");
    let mut guard = core.audience.room.lock();
    let r = guard.as_mut().ok_or_else(|| anyhow!("No live session is running"))?;
    let before = (r.index, r.phase.clone());
    let mut result = json!({ "ok": true });
    match cmd {
        "next" | "start" => result["step"] = json!(r.next(now)),
        "previous" | "back" => r.back(now),
        "goto" => r.open(b["index"].as_u64().unwrap_or(0) as usize, now),
        "reveal" => r.reveal(),
        "close" => r.close(),
        "leaderboard" => {
            r.phase = Phase::Leaderboard;
            r.touch();
        }
        "end" => {
            r.phase = Phase::End;
            r.touch();
        }
        "pause" => r.pause(now),
        "extend" => r.extend(b["seconds"].as_f64().unwrap_or(10.0), now),
        "lock" => {
            r.locked = !r.locked;
            r.touch();
        }
        "spin" => result["winner"] = json!(r.spin(now)),
        "qa" => {
            let id = s(b, "id");
            if let Some(q) = r.questions.iter_mut().find(|q| q.id == id) {
                match s(b, "action") {
                    "approve" => q.approved = true,
                    "hide" => q.hidden = true,
                    "show" => q.hidden = false,
                    "answered" => q.answered = !q.answered,
                    _ => {}
                }
            }
            r.touch();
        }
        "idea" => {
            let id = s(b, "id");
            if let Some(i) = r.ideas.iter_mut().find(|i| i.id == id) {
                i.hidden = s(b, "action") == "hide";
            }
            r.touch();
        }
        "kick" => {
            let id = s(b, "id").to_string();
            r.participants.retain(|p| p.id != id);
            r.answers.retain(|a| a.pid != id);
            r.touch();
        }
        "reset-slide" => {
            if let Some(sl) = r.slide().cloned() {
                let sid = s(&sl, "id").to_string();
                let mut refund: HashMap<String, f64> = HashMap::new();
                for a in r.answers.iter().filter(|a| a.slide == sid) {
                    *refund.entry(a.pid.clone()).or_default() += a.points;
                }
                for p in r.participants.iter_mut() {
                    p.score -= refund.get(&p.id).copied().unwrap_or(0.0);
                }
                r.answers.retain(|a| a.slide != sid);
                r.ideas.retain(|i| i.slide != sid);
                r.open(r.index, now);
            }
        }
        "stop" => {
            drop(guard);
            stop(core);
            return Ok(result);
        }
        other => bail!("unknown command {other}"),
    }
    let after = (r.index, r.phase.clone());
    let ended = r.phase == Phase::End;
    drop(guard);
    core.audience.changed();
    if before != after {
        core.dispatch(Event::new("audience", if ended { "end" } else { "slide" }, "", json!({ "index": after.0, "phase": after.1.name() })));
    }
    Ok(result)
}

fn stop(core: &CoreRef) {
    save(core);
    *core.audience.room.lock() = None;
    *core.audience.db.lock() = None;
    let _ = core.audience.rev.send(u64::MAX);
    core.broadcast(json!({ "t": "aud", "aud": { "active": false } }));
}

// ---------------------------------------------------------------- routes

pub fn admin_routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/aud/start", post(start_session))
        .route("/api/aud/sessions", get(sessions))
        .route("/api/aud/cmd", post(command))
        .route("/api/aud/host", get(host_view))
        .route("/api/aud/report", get(report_view))
        .route("/api/aud/export/{kind}", get(export))
        .route("/api/aud/export-file", post(export_file))
        .route("/api/aud/ai/models", get(ai_models))
        .route("/api/aud/ai/generate", post(ai_generate))
        .route("/ws/aud/host", get(ws_host))
}

pub fn public_routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/aud/info", get(info))
        .route("/api/aud/board", get(board))
        .route("/ws/aud", get(ws_player))
        .route("/ws/aud/board", get(ws_board))
        .route("/aud/asset/{id}", get(asset))
}

async fn start_session(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let address = s(&b, "address").to_string();
    let ip = if address.is_empty() { util::lan_addresses().first().cloned().unwrap_or_else(|| "127.0.0.1".into()) } else { address };
    *core.audience.join_base.lock() = format!("http://{}:{}", ip, core.port());
    let resume = s(&b, "resume").to_string();
    let (room, path) = if !resume.is_empty() {
        let path = util::safe_join(&core.audience.dir, &resume).ok_or_else(|| anyhow!("bad session file"))?;
        let conn = open_db(&path)?;
        let data: String = conn.query_row("SELECT data FROM state WHERE id = 1", [], |row| row.get(0))?;
        let v: Value = serde_json::from_str(&data)?;
        let assets = deck_assets(&core, &v["deck"]);
        (from_json(&v, assets), path)
    } else {
        let deck = b.get("deck").cloned().ok_or_else(|| anyhow!("no slides"))?;
        if util::arr(&deck, "slides").is_empty() {
            fail!("Add at least one slide first");
        }
        let code = util::random_digits(6);
        let stamp = util::utc_stamp(util::unix_ms()).replace([' ', ':'], "-");
        let name = format!("{stamp} {}.sqlite", util::safe_file_name(s(&deck, "title")));
        let assets = deck_assets(&core, &deck);
        (Room::new(code, deck, assets), core.audience.dir.join(name))
    };
    let conn = open_db(&path)?;
    let code = room.code.clone();
    *core.audience.room.lock() = Some(room);
    *core.audience.db.lock() = Some((path.clone(), conn));
    core.audience.changed();
    let join = core.audience.join_url(&code);
    core.note("info", format!("Live session {code} started — phones join at {join}"));
    Ok(Json(json!({ "code": code, "join": join, "file": path.file_name().map(|f| f.to_string_lossy().to_string()), "addresses": util::lan_addresses() })))
}

async fn sessions(State(core): State<CoreRef>) -> ApiResult {
    let mut list = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&core.audience.dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.ends_with(".sqlite") {
                list.push(json!({ "file": name, "size": e.metadata().map(|m| m.len()).unwrap_or(0) }));
            }
        }
    }
    list.sort_by(|a, b| s(b, "file").cmp(s(a, "file")));
    let active = core.audience.room.lock().as_ref().map(|r| r.code.clone());
    Ok(Json(json!({ "sessions": list, "active": active, "folder": core.audience.dir })))
}

async fn command(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    Ok(Json(host_command(&core, &b)?))
}

async fn host_view(State(core): State<CoreRef>) -> ApiResult {
    let g = core.audience.room.lock();
    Ok(Json(match g.as_ref() {
        Some(r) => r.host(&core.audience.join_url(&r.code)),
        None => json!({ "active": false }),
    }))
}

async fn report_view(State(core): State<CoreRef>) -> ApiResult {
    let g = core.audience.room.lock();
    match g.as_ref() {
        Some(r) => Ok(Json(r.report())),
        None => Err(anyhow::anyhow!("No live session to report on").into()),
    }
}

async fn info(State(core): State<CoreRef>) -> Json<Value> {
    let g = core.audience.room.lock();
    Json(match g.as_ref() {
        Some(r) => json!({ "active": true, "code": r.code, "title": s(&r.deck, "title"), "theme": s(&r.settings, "theme"), "teams": r.settings.get("teams"), "anonymous": util::b(&r.settings, "anonymous", false), "locked": r.locked, "form": r.settings.get("joinForm").cloned().unwrap_or(json!([])) }),
        None => json!({ "active": false }),
    })
}

async fn board(State(core): State<CoreRef>) -> Json<Value> {
    Json(core.audience.public_state())
}

async fn asset(State(core): State<CoreRef>, AxPath(id): AxPath<String>, req: Request) -> Response {
    let path = core.audience.room.lock().as_ref().and_then(|r| r.assets.get(&id).cloned());
    match path {
        Some(p) => crate::server::serve_path(PathBuf::from(p), req).await,
        None => (StatusCode::NOT_FOUND, "not part of the live session").into_response(),
    }
}

/// Studio: the local language models (Ollama) that can write questions.
async fn ai_models() -> ApiResult {
    match ai::models().await {
        Ok(list) => Ok(Json(json!({ "models": list }))),
        Err(e) => Ok(Json(json!({ "models": [], "error": e }))),
    }
}

/// Studio: questions about a topic written by a local language model.
async fn ai_generate(Json(b): Json<Value>) -> ApiResult {
    ai::generate(&b).await.map(Json).map_err(|e| anyhow::anyhow!(e).into())
}

async fn export(State(core): State<CoreRef>, AxPath(kind): AxPath<String>) -> Response {
    let Some((file, out)) = export_csv(&core, &kind) else { return (StatusCode::NOT_FOUND, "no session").into_response() };
    ([(header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()), (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{file}\""))], out).into_response()
}

/// Inside the app, exports are written where the presenter chose in a save dialog.
async fn export_file(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let Some((_, out)) = export_csv(&core, s(&b, "kind")) else { return Err(anyhow::anyhow!("No live session to export").into()) };
    let path = s(&b, "path");
    if path.is_empty() {
        return Err(anyhow::anyhow!("Choose where to save the file").into());
    }
    std::fs::write(path, out)?;
    Ok(Json(json!({ "ok": true, "path": path })))
}

/// The answers or summary of the current session as CSV (with a byte-order mark for Excel).
fn export_csv(core: &CoreRef, kind: &str) -> Option<(String, String)> {
    let g = core.audience.room.lock();
    let r = g.as_ref()?;
    let mut out = String::from("\u{feff}");
    if kind.starts_with("answers") {
        let form: Vec<(String, String)> = util::arr(&r.settings, "joinForm").iter().map(|x| (s(x, "id").to_string(), s(x, "label").to_string())).filter(|(id, _)| !id.is_empty()).collect();
        out.push_str(&format!("Participant,Team,{}Slide,Question,Type,Answer,Correct,Points,Seconds\n", form.iter().map(|(_, l)| format!("{},", room::cell(l))).collect::<String>()));
        for a in &r.answers {
            let p = r.participants.iter().find(|p| p.id == a.pid);
            let extra: String = form.iter().map(|(id, _)| format!("{},", room::cell(&p.and_then(|p| p.fields.get(id).cloned()).unwrap_or_default()))).collect();
            let (i, sl) = r.slides.iter().enumerate().find(|(_, sl)| s(sl, "id") == a.slide).map(|(i, sl)| (i + 1, sl.clone())).unwrap_or((0, json!({})));
            let row = [
                p.map(|p| p.name.clone()).unwrap_or_default(), p.map(|p| p.team.clone()).unwrap_or_default(), i.to_string(), s(&sl, "title").to_string(),
                s(&sl, "type").to_string(), room::describe(&sl, &a.payload), a.correct.map(|c| if c { "yes" } else { "no" }.to_string()).unwrap_or_default(),
                a.points.to_string(), format!("{:.1}", a.ms / 1000.0),
            ];
            let cells: Vec<String> = row.iter().map(|c| room::cell(c)).collect();
            out.push_str(&format!("{},{},{}{}", cells[0], cells[1], extra, cells[2..].join(",")));
            out.push('\n');
        }
    } else {
        out.push_str("Slide,Question,Type,Item,Value\n");
        let mut line = |cols: [String; 5]| {
            out.push_str(&cols.iter().map(|c| room::cell(c)).collect::<Vec<_>>().join(","));
            out.push('\n');
        };
        for (i, sl) in r.slides.iter().enumerate() {
            let res = r.results(sl, true);
            let (n, title, ty) = ((i + 1).to_string(), s(sl, "title").to_string(), s(sl, "type").to_string());
            let opts: Vec<String> = util::arr(sl, "options").iter().map(|o| s(o, "text").to_string()).collect();
            for key in ["counts", "scores"] {
                for (j, c) in util::arr(&res, key).iter().enumerate() {
                    line([n.clone(), title.clone(), ty.clone(), opts.get(j).cloned().unwrap_or_default(), c.to_string()]);
                }
            }
            for w in util::arr(&res, "words") {
                line([n.clone(), title.clone(), ty.clone(), w[0].as_str().unwrap_or("").into(), w[1].to_string()]);
            }
            for (j, avg) in util::arr(&res, "averages").iter().enumerate() {
                let st = util::arr(sl, "statements").get(j).and_then(Value::as_str).unwrap_or("").to_string();
                line([n.clone(), title.clone(), ty.clone(), st, avg.to_string()]);
            }
            for idea in util::arr(&res, "ideas") {
                line([n.clone(), title.clone(), ty.clone(), s(idea, "text").into(), idea["votes"].to_string()]);
            }
            if let Some(won) = r.spins.get(s(sl, "id")) {
                for w in won {
                    line([n.clone(), title.clone(), ty.clone(), "winner".into(), w.clone()]);
                }
            }
            if let Some(cc) = res.get("correctCount") {
                line([n.clone(), title.clone(), ty.clone(), "answered correctly".into(), cc.to_string()]);
            }
        }
        for q in &r.questions {
            line(["Q&A".into(), q.text.clone(), "question".into(), q.name.clone(), q.votes.len().to_string()]);
        }
    }
    let file = format!("live-session-{}-{}.csv", r.code, if kind.starts_with("answers") { "answers" } else { "summary" });
    Some((file, out))
}

// ---------------------------------------------------------------- sockets

async fn ws_host(State(core): State<CoreRef>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| async move {
        let (mut tx, mut rx) = socket.split();
        let mut rev = core.audience.rev.subscribe();
        let mut resend = true;
        loop {
            if resend {
                let view = {
                    let g = core.audience.room.lock();
                    match g.as_ref() {
                        Some(r) => r.host(&core.audience.join_url(&r.code)),
                        None => json!({ "active": false }),
                    }
                };
                if tx.send(Message::Text(json!({ "t": "host", "view": view, "now": core.now() }).to_string().into())).await.is_err() {
                    return;
                }
            }
            resend = false;
            tokio::select! {
                r = rev.changed() => { if r.is_err() { return } resend = true; }
                m = rx.next() => match m {
                    Some(Ok(Message::Text(t))) => {
                        let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
                        let reply = if s(&v, "t") == "ping" {
                            json!({ "t": "pong", "t0": v["t0"], "ts": core.now() })
                        } else {
                            match host_command(&core, &v) {
                                Ok(r) => json!({ "t": "result", "result": r }),
                                Err(e) => json!({ "t": "error", "error": e.to_string() }),
                            }
                        };
                        if tx.send(Message::Text(reply.to_string().into())).await.is_err() {
                            return;
                        }
                    }
                    Some(Ok(_)) => {}
                    _ => return,
                }
            }
        }
    })
}

async fn ws_board(State(core): State<CoreRef>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| async move {
        let (mut tx, mut rx) = socket.split();
        let mut rev = core.audience.rev.subscribe();
        let mut resend = true;
        loop {
            if resend {
                let msg = json!({ "t": "aud", "aud": core.audience.public_state(), "now": core.now() });
                if tx.send(Message::Text(msg.to_string().into())).await.is_err() {
                    return;
                }
            }
            resend = false;
            tokio::select! {
                r = rev.changed() => { if r.is_err() { return } resend = true; }
                m = rx.next() => match m {
                    Some(Ok(Message::Text(t))) => {
                        // Boards sync their clock for timers.
                        if let Ok(v) = serde_json::from_str::<Value>(&t) {
                            if s(&v, "t") == "ping" {
                                let _ = tx.send(Message::Text(json!({ "t": "pong", "t0": v["t0"], "ts": core.now() }).to_string().into())).await;
                            }
                        }
                    }
                    Some(Ok(_)) => {}
                    _ => return,
                }
            }
        }
    })
}

/// A phone. First message: `{t:"join", name, team, avatar}` or `{t:"resume", pid, key}`.
async fn ws_player(State(core): State<CoreRef>, q: Q, ws: WebSocketUpgrade) -> Response {
    let code = q.get("code").cloned().unwrap_or_default();
    ws.on_upgrade(move |socket| player(core, socket, code))
}

async fn player(core: CoreRef, socket: WebSocket, code: String) {
    let (mut tx, mut rx) = socket.split();
    let mut rev = core.audience.rev.subscribe();
    let mut pid = String::new();
    let send = |v: Value| Message::Text(v.to_string().into());
    let ok = core.audience.room.lock().as_ref().map(|r| r.code == code).unwrap_or(false);
    if !ok {
        let _ = tx.send(send(json!({ "t": "gone", "error": "This session has ended or the code is wrong." }))).await;
        return;
    }
    let mut resend = true;
    loop {
        if !pid.is_empty() && resend {
            let view = {
                let g = core.audience.room.lock();
                match g.as_ref() {
                    Some(r) if r.code == code => Some(r.player(&pid, &core.audience.join_url(&r.code))),
                    _ => None,
                }
            };
            let msg = match view {
                Some(v) => json!({ "t": "view", "view": v, "now": core.now() }),
                None => json!({ "t": "gone", "error": "The session has ended. Thank you for taking part!" }),
            };
            if tx.send(send(msg)).await.is_err() {
                break;
            }
        }
        resend = false;
        tokio::select! {
            r = rev.changed() => { if r.is_err() { break } resend = true; }
            m = rx.next() => {
                let Some(Ok(Message::Text(t))) = m else {
                    if matches!(m, Some(Ok(Message::Ping(_)) | Ok(Message::Pong(_)))) { continue; }
                    break;
                };
                let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
                let now = core.now();
                if s(&v, "t") == "ping" {
                    if tx.send(send(json!({ "t": "pong", "t0": v["t0"], "ts": now }))).await.is_err() { break; }
                    continue;
                }
                resend = true;
                let reply = {
                    let mut g = core.audience.room.lock();
                    let Some(r) = g.as_mut().filter(|r| r.code == code) else { break };
                    match s(&v, "t") {
                        "join" => match r.join(s(&v, "name"), s(&v, "team"), s(&v, "avatar"), v.get("fields").unwrap_or(&Value::Null)) {
                            Ok(p) => {
                                pid = p.id.clone();
                                let name = p.name.clone();
                                drop(g);
                                core.dispatch(Event::new("audience", "join", "", json!(name)));
                                Some(json!({ "t": "joined", "pid": p.id, "key": p.key }))
                            }
                            Err(e) => Some(json!({ "t": "error", "error": e })),
                        },
                        "resume" => match r.participant(s(&v, "pid"), s(&v, "key")).map(|p| p.id.clone()) {
                            Some(id) => {
                                pid = id;
                                if let Some(p) = r.participants.iter_mut().find(|p| p.id == pid) { p.online = true; }
                                r.touch();
                                Some(json!({ "t": "joined", "pid": pid, "key": s(&v, "key") }))
                            }
                            None => Some(json!({ "t": "rejoin" })),
                        },
                        _ if pid.is_empty() => Some(json!({ "t": "error", "error": "Join first" })),
                        "answer" => match r.answer(&pid, &v["payload"], now) {
                            Ok(()) => {
                                drop(g);
                                core.dispatch(Event::new("audience", "answer", "", v["payload"].clone()));
                                None
                            }
                            Err(e) => Some(json!({ "t": "error", "error": e })),
                        },
                        "vote" => r.vote_idea(&pid, s(&v, "idea")).err().map(|e| json!({ "t": "error", "error": e })),
                        "ask" => r.ask(&pid, s(&v, "text")).err().map(|e| json!({ "t": "error", "error": e })).or(Some(json!({ "t": "asked" }))),
                        "upvote" => r.upvote(&pid, s(&v, "id")).err().map(|e| json!({ "t": "error", "error": e })),
                        "react" => {
                            if r.react(&pid, s(&v, "emoji"), now) { r.touch(); }
                            None
                        }
                        "next" if r.self_paced() => { r.advance(&pid, now); None }
                        _ => None,
                    }
                };
                core.audience.changed();
                if let Some(reply) = reply {
                    if tx.send(send(reply)).await.is_err() { break; }
                }
            }
        }
    }
    if !pid.is_empty() {
        if let Some(r) = core.audience.room.lock().as_mut() {
            if let Some(p) = r.participants.iter_mut().find(|p| p.id == pid) {
                p.online = false;
            }
            r.touch();
        }
        core.audience.changed();
    }
}

//! Visitor passports: a printed card with a QR code, an NFC card or a phone page carries a code (never a name);
//! check-in stations stamp it, exhibits add points and data (quiz scores, photos), badges come by rules, and a
//! take-home page shows the visit. Kept per exhibit in the data folder (`passports/<exhibit id>.json`).
//!
//! Stations scan through the session (event `passport-scan`, so followers send scans to the main computer); phones
//! check in by opening a station's own QR address, signed so it cannot be made up.

use crate::core::{Core, CoreRef};
use crate::server::ApiResult;
use crate::session::Event;
use crate::util::{self, s};
use axum::extract::{Path as AxPath, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

const ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";

#[derive(Default)]
pub struct Passports {
    inner: Mutex<Store>,
}

#[derive(Default)]
struct Store {
    /// Exhibit id the loaded book belongs to.
    exhibit: String,
    path: PathBuf,
    /// { secret, passports: { code: passport } }
    book: Value,
    /// Phone passports made in the last minute (abuse limit).
    recent: Vec<u64>,
}

impl Store {
    fn list(&mut self) -> &mut Map<String, Value> {
        if !self.book.get("passports").map(Value::is_object).unwrap_or(false) {
            self.book["passports"] = json!({});
        }
        self.book["passports"].as_object_mut().unwrap()
    }

    fn save(&self) {
        if self.path.as_os_str().is_empty() {
            return;
        }
        if let Err(e) = util::write_json(&self.path, &self.book, false) {
            eprintln!("passports: {e}");
        }
    }
}

fn new_code() -> String {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    (0..8).map(|_| ALPHABET[rng.gen_range(0..ALPHABET.len())] as char).collect()
}

/// A friendly name for a code (no personal data): "Teal Falcon 27".
pub fn nickname(code: &str) -> String {
    const A: [&str; 16] = ["Teal", "Amber", "Coral", "Indigo", "Jade", "Ruby", "Saffron", "Silver", "Cobalt", "Olive", "Crimson", "Ivory", "Topaz", "Lilac", "Copper", "Azure"];
    const B: [&str; 16] = ["Falcon", "Otter", "Comet", "Banyan", "Peacock", "Tiger", "Lotus", "Kestrel", "Dolphin", "Nebula", "Gecko", "Mango", "Rocket", "Heron", "Panda", "Quasar"];
    let h = Sha256::digest(code.as_bytes());
    format!("{} {} {}", A[(h[0] % 16) as usize], B[(h[1] % 16) as usize], 10 + (h[2] as usize % 90))
}

/// Codes from scanners: a QR card holds an address ending in the code; NFC readers type the card's number.
pub fn normalise(raw: &str) -> String {
    let t = raw.trim();
    let last = t.rsplit(['/', '=', '?', '#']).find(|x| !x.is_empty()).unwrap_or(t);
    last.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_uppercase()
}

fn station_key(secret: &str, station: &str) -> String {
    let mut h = Sha256::new();
    h.update(secret.as_bytes());
    h.update(b":");
    h.update(station.as_bytes());
    hex::encode(&h.finalize()[..6])
}

/// Badges earned by a passport under the exhibit's rules.
fn earned(cfg: &Value, p: &Value) -> Vec<String> {
    let stations: Vec<String> = util::arr(p, "stamps").iter().map(|x| s(x, "s").to_string()).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
    let points = p.get("points").and_then(Value::as_f64).unwrap_or(0.0);
    util::arr(cfg, "badges").iter().filter(|b| {
        let rule = b.get("rule").cloned().unwrap_or_default();
        match s(&rule, "kind") {
            "stamps" => stations.len() as f64 >= util::f(&rule, "count", 1.0),
            "stations" => {
                let need = util::arr(&rule, "stations");
                !need.is_empty() && need.iter().all(|x| stations.iter().any(|y| y == x.as_str().unwrap_or("")))
            }
            "points" => points >= util::f(&rule, "points", 1.0),
            "field" => {
                let v = p.get("data").and_then(|d| d.get(s(&rule, "field"))).cloned().unwrap_or(Value::Null);
                let x = v.as_f64().or_else(|| v.as_array().map(|a| a.len() as f64)).or_else(|| v.as_str().map(|t| if t.is_empty() { 0.0 } else { 1.0 })).unwrap_or(0.0);
                x >= util::f(&rule, "atLeast", 1.0)
            }
            _ => false,
        }
    }).map(|b| s(b, "id").to_string()).collect()
}

fn summary(cfg: &Value, p: &Value) -> Value {
    let stamps = util::arr(p, "stamps");
    let distinct: std::collections::BTreeSet<&str> = stamps.iter().map(|x| s(x, "s")).collect();
    json!({
        "code": s(p, "code"), "nick": s(p, "nick"), "points": p.get("points").cloned().unwrap_or(json!(0)),
        "stamps": distinct.len(), "visits": stamps.len(), "badges": util::arr(p, "badges").len(),
        "stations": util::arr(cfg, "stations").len(),
    })
}

/// The visit as the take-home page shows it (names from the exhibit, no codes of other people).
fn public_view(cfg: &Value, p: &Value) -> Value {
    let stations: Vec<Value> = util::arr(cfg, "stations").iter().map(|st| {
        let id = s(st, "id");
        let first = util::arr(p, "stamps").iter().find(|x| s(x, "s") == id).map(|x| x["at"].clone());
        json!({ "id": id, "name": s(st, "name"), "icon": s(st, "icon"), "image": st.get("image"), "stamped": first.is_some(), "at": first })
    }).collect();
    let badges: Vec<Value> = util::arr(cfg, "badges").iter().map(|b| {
        json!({ "id": s(b, "id"), "name": s(b, "name"), "icon": s(b, "icon"), "about": s(b, "about"), "earned": util::arr(p, "badges").iter().any(|x| x.as_str() == Some(s(b, "id"))) })
    }).collect();
    let fields: Vec<Value> = util::arr(cfg, "fields").iter().map(|f| {
        json!({ "name": s(f, "name"), "label": s(f, "label"), "kind": s(f, "kind"), "value": p.get("data").and_then(|d| d.get(s(f, "name"))).cloned().unwrap_or(Value::Null) })
    }).collect();
    json!({
        "code": s(p, "code"), "nick": s(p, "nick"), "points": p.get("points").cloned().unwrap_or(json!(0)), "created": p.get("created"),
        "stations": stations, "badges": badges, "fields": fields, "photos": p.get("photos").cloned().unwrap_or(json!([])),
        "title": s(cfg, "name"), "takeHome": cfg.get("takeHome").cloned().unwrap_or(json!({})),
    })
}

impl Core {
    fn passport_cfg(&self) -> (String, Value) {
        let ex = self.exhibit.read();
        let doc = ex.as_ref().map(|l| l.doc.clone()).unwrap_or_default();
        (s(&doc, "id").to_string(), doc.get("passport").cloned().unwrap_or_default())
    }

    /// The book of the open exhibit, loaded when the exhibit changed.
    fn passports<R>(&self, f: impl FnOnce(&mut Store, &Value) -> R) -> R {
        let (exhibit, cfg) = self.passport_cfg();
        let mut st = self.passports.inner.lock();
        if st.exhibit != exhibit || st.path.as_os_str().is_empty() {
            let name: String = exhibit.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
            let path = self.data_dir.join("passports").join(format!("{}.json", if name.is_empty() { "exhibit" } else { &name }));
            let book = util::read_json(&path).unwrap_or_else(|_| json!({ "secret": util::random_secret(16), "passports": {} }));
            *st = Store { exhibit, path, book, recent: vec![] };
            if st.book.get("secret").and_then(Value::as_str).unwrap_or("").is_empty() {
                st.book["secret"] = json!(util::random_secret(16));
                st.save();
            }
        }
        f(&mut st, &cfg)
    }

    fn new_passport(st: &mut Store, kind: &str, code: Option<String>) -> Value {
        let code = code.unwrap_or_else(|| {
            loop {
                let c = new_code();
                if !st.list().contains_key(&c) {
                    break c;
                }
            }
        });
        let p = json!({ "code": code, "kind": kind, "nick": nickname(&code), "created": util::unix_ms(), "stamps": [], "points": 0, "badges": [], "data": {}, "photos": [] });
        st.list().insert(code, p.clone());
        p
    }

    /// A stamp at a station. Unknown NFC numbers become passports when the exhibit allows any card.
    fn passport_stamp(&self, raw: &str, station: &str) -> Option<(Value, bool, Vec<String>)> {
        let code = normalise(raw);
        if code.len() < 4 {
            return None;
        }
        self.passports(|st, cfg| {
            if !util::arr(cfg, "stations").iter().any(|x| s(x, "id") == station) {
                return None;
            }
            if !st.list().contains_key(&code) {
                if !util::b(cfg, "anyCard", true) {
                    return None;
                }
                Self::new_passport(st, "nfc", Some(code.clone()));
            }
            let points = util::arr(cfg, "stations").iter().find(|x| s(x, "id") == station).map(|x| util::f(x, "points", 0.0)).unwrap_or(0.0);
            let p = st.list().get_mut(&code)?;
            let first = !util::arr(p, "stamps").iter().any(|x| s(x, "s") == station);
            if let Some(a) = p["stamps"].as_array_mut() {
                a.push(json!({ "s": station, "at": util::unix_ms() }));
                let excess = a.len().saturating_sub(2000);
                a.drain(0..excess);
            }
            if first {
                p["points"] = util::json_num(p["points"].as_f64().unwrap_or(0.0) + points);
            }
            let fresh = Self::rebadge(cfg, p);
            let out = p.clone();
            st.save();
            Some((out, first, fresh))
        })
    }

    /// Badges after a change: the new ones.
    fn rebadge(cfg: &Value, p: &mut Value) -> Vec<String> {
        let now = earned(cfg, p);
        let had: Vec<String> = util::arr(p, "badges").iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
        let fresh: Vec<String> = now.iter().filter(|b| !had.contains(b)).cloned().collect();
        if !fresh.is_empty() {
            let mut all = had;
            all.extend(fresh.iter().cloned());
            p["badges"] = json!(all);
        }
        fresh
    }

    /// A scan at a station (from a station layer, a QR camera, an NFC reader): stamps, sets the passport variables and
    /// lets rules react (When: a passport checks in / earns a badge).
    pub fn passport_scan(self: &CoreRef, ev: &Event, depth: usize, steps: &mut usize) {
        let station = ev.source.clone();
        let raw = util::display(&ev.value);
        let Some((p, first, fresh)) = self.passport_stamp(&raw, &station) else {
            self.note("warn", format!("Passport {raw} not accepted at {station}"));
            return;
        };
        let (_, cfg) = self.passport_cfg();
        let sum = summary(&cfg, &p);
        let badge_name = fresh.first().and_then(|b| util::arr(&cfg, "badges").iter().find(|x| s(x, "id") == b)).map(|b| s(b, "name").to_string()).unwrap_or_default();
        let vars = [
            ("passport.code", json!(s(&p, "code"))), ("passport.nick", json!(s(&p, "nick"))), ("passport.points", sum["points"].clone()),
            ("passport.stamps", sum["stamps"].clone()), ("passport.badges", sum["badges"].clone()), ("passport.newBadge", json!(badge_name)),
            ("passport.first", json!(first)), ("passport.station", json!(station)), ("passport.time", util::json_num(self.now())),
        ];
        for (k, v) in vars {
            self.set_var(k, v, depth, steps);
        }
        self.handle(Event::new("passport", &format!("checkin:{station}"), &ev.screen, json!(s(&p, "code"))), depth + 1, steps);
        for b in fresh {
            self.handle(Event::new("passport", &format!("badge:{b}"), &ev.screen, json!(s(&p, "code"))), depth + 1, steps);
        }
    }

    /// Exhibit actions on the passport scanned last (or one named by code): points, data, badges, stamps.
    pub fn passport_action(self: &CoreRef, a: &Value, value: Value) {
        let code = if s(a, "code").is_empty() { util::display(&self.session.var("passport.code")) } else { s(a, "code").to_string() };
        let code = normalise(&code);
        if code.is_empty() {
            return;
        }
        let op = s(a, "op").to_string();
        let field = s(a, "field").to_string();
        let badge = s(a, "badge").to_string();
        self.passports(|st, cfg| {
            let Some(p) = st.list().get_mut(&code) else { return };
            match op.as_str() {
                "points" => p["points"] = util::json_num(p["points"].as_f64().unwrap_or(0.0) + value.as_f64().unwrap_or(0.0)),
                "set" if !field.is_empty() => p["data"][&field] = value.clone(),
                "add" if !field.is_empty() => {
                    let cur = p["data"][&field].clone();
                    p["data"][&field] = match (cur, &value) {
                        (Value::Array(mut l), v) => {
                            l.push(v.clone());
                            Value::Array(l)
                        }
                        (Value::Null, v) if !v.is_number() => json!([v]),
                        (c, v) => util::json_num(c.as_f64().unwrap_or(0.0) + v.as_f64().unwrap_or(0.0)),
                    }
                }
                "best" if !field.is_empty() => {
                    if value.as_f64().unwrap_or(f64::MIN) > p["data"][&field].as_f64().unwrap_or(f64::MIN) {
                        p["data"][&field] = value.clone();
                    }
                }
                "photo" => {
                    if let Some(l) = p["photos"].as_array_mut() {
                        l.push(value.clone());
                    }
                }
                "award" if !badge.is_empty() => {
                    if let Some(l) = p["badges"].as_array_mut() {
                        if !l.iter().any(|x| x.as_str() == Some(&badge)) {
                            l.push(json!(badge));
                        }
                    }
                }
                _ => {}
            }
            Self::rebadge(cfg, p);
            st.save();
        });
        // Variables follow the passport scanned last.
        if util::display(&self.session.var("passport.code")) == code {
            if let Some(p) = self.passports(|st, _| st.list().get(&code).cloned()) {
                let (_, cfg) = self.passport_cfg();
                let sum = summary(&cfg, &p);
                let mut v = Map::new();
                v.insert("passport.points".into(), sum["points"].clone());
                v.insert("passport.badges".into(), sum["badges"].clone());
                self.set_vars(v);
            }
        }
    }
}

pub fn public_routes() -> Router<CoreRef> {
    Router::new()
        .route("/passport", get(|uri: axum::http::Uri| async move { page(uri.query().unwrap_or("")) }))
        .route("/p/{code}", get(|AxPath(code): AxPath<String>| async move { page(&format!("p={}", normalise(&code))) }))
        .route("/api/passport/view/{code}", get(view))
        .route("/api/passport/new", post(new_phone))
        .route("/api/passport/station", post(phone_checkin))
        .route("/api/passport/leaders", get(leaders))
}

pub fn admin_routes() -> Router<CoreRef> {
    Router::new().route("/api/passport/admin", get(admin_list).post(admin_op)).route("/api/passport/admin.csv", get(admin_csv))
}

fn page(query: &str) -> Response {
    let q = if query.is_empty() { String::new() } else { format!("?{query}") };
    axum::response::Redirect::temporary(&format!("/passport.html{q}")).into_response()
}

async fn view(State(core): State<CoreRef>, AxPath(code): AxPath<String>) -> Response {
    let code = normalise(&code);
    match core.passports(|st, cfg| st.list().get(&code).map(|p| public_view(cfg, p))) {
        Some(v) => ([(header::CACHE_CONTROL, "no-cache")], Json(v)).into_response(),
        None => (StatusCode::NOT_FOUND, "no such passport").into_response(),
    }
}

/// A phone makes its own passport (the page keeps the code).
async fn new_phone(State(core): State<CoreRef>) -> Response {
    let (_, cfg) = core.passport_cfg();
    if !util::b(&cfg, "enabled", false) || !util::b(&cfg.get("carriers").cloned().unwrap_or_default(), "phone", true) {
        return (StatusCode::FORBIDDEN, "phone passports are off").into_response();
    }
    let now = util::unix_ms();
    let made = core.passports(|st, cfg| {
        st.recent.retain(|t| now - t < 60_000);
        if st.recent.len() >= 60 {
            return None;
        }
        st.recent.push(now);
        let p = Core::new_passport(st, "phone", None);
        st.save();
        Some(public_view(cfg, &p))
    });
    match made {
        Some(v) => Json(v).into_response(),
        None => (StatusCode::TOO_MANY_REQUESTS, "try again in a minute").into_response(),
    }
}

/// A phone at a station's QR code: the code it keeps, the station and the station's key from the QR address.
async fn phone_checkin(State(core): State<CoreRef>, Json(b): Json<Value>) -> Response {
    let station = s(&b, "station").to_string();
    let key = s(&b, "key").to_string();
    let secret = core.passports(|st, _| s(&st.book, "secret").to_string());
    if key.is_empty() || station_key(&secret, &station) != key {
        return (StatusCode::FORBIDDEN, "this station code is not valid").into_response();
    }
    let code = normalise(s(&b, "code"));
    if !core.passports(|st, _| st.list().contains_key(&code)) {
        return (StatusCode::NOT_FOUND, "no such passport").into_response();
    }
    // Through the session (rules, variables), as a station would.
    core.dispatch(Event::new("passport-scan", &station, "", json!(code)));
    match core.passports(|st, cfg| st.list().get(&code).map(|p| public_view(cfg, p))) {
        Some(v) => Json(v).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn leaders(State(core): State<CoreRef>) -> Json<Value> {
    let (_, cfg) = core.passport_cfg();
    let n = util::f(&cfg.get("leaderboard").cloned().unwrap_or_default(), "size", 10.0).clamp(1.0, 100.0) as usize;
    let mut list: Vec<Value> = core.passports(|st, cfg| st.list().values().map(|p| summary(cfg, p)).collect());
    list.sort_by(|a, b| b["points"].as_f64().unwrap_or(0.0).total_cmp(&a["points"].as_f64().unwrap_or(0.0)).then(b["stamps"].as_u64().cmp(&a["stamps"].as_u64())));
    list.truncate(n);
    for x in &mut list {
        // Names only on the public board.
        if let Some(o) = x.as_object_mut() {
            o.remove("code");
        }
    }
    Json(json!({ "leaders": list }))
}

async fn admin_list(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(core.passports(|st, cfg| {
        let secret = s(&st.book, "secret").to_string();
        let keys: Map<String, Value> = util::arr(cfg, "stations").iter().map(|x| (s(x, "id").to_string(), json!(station_key(&secret, s(x, "id"))))).collect();
        let mut list: Vec<Value> = st.list().values().cloned().collect();
        list.sort_by_key(|p| std::cmp::Reverse(p["created"].as_u64().unwrap_or(0)));
        let mut per = Map::new();
        for p in &list {
            for x in util::arr(p, "stamps") {
                let k = s(x, "s").to_string();
                let n = per.get(&k).and_then(Value::as_u64).unwrap_or(0);
                per.insert(k, json!(n + 1));
            }
        }
        json!({ "passports": list, "stationKeys": keys, "checkins": per })
    })))
}

async fn admin_op(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let op = s(&b, "op").to_string();
    let out = core.passports(|st, cfg| match op.as_str() {
        "issue" => {
            let n = util::f(&b, "count", 1.0).clamp(1.0, 1000.0) as usize;
            let codes: Vec<Value> = (0..n).map(|_| {
                let p = Core::new_passport(st, "card", None);
                json!({ "code": s(&p, "code"), "nick": s(&p, "nick") })
            }).collect();
            st.save();
            json!({ "issued": codes })
        }
        "delete" => {
            let code = normalise(s(&b, "code"));
            st.list().remove(&code);
            st.save();
            json!({ "ok": true })
        }
        "reset" => {
            st.list().clear();
            st.save();
            json!({ "ok": true })
        }
        "clear-visits" => {
            for p in st.list().values_mut() {
                p["stamps"] = json!([]);
                p["points"] = json!(0);
                p["badges"] = json!([]);
                p["data"] = json!({});
                p["photos"] = json!([]);
            }
            st.save();
            json!({ "ok": true })
        }
        _ => {
            let _ = cfg;
            json!({ "ok": false })
        }
    });
    if op == "checkin" {
        core.dispatch(Event::new("passport-scan", s(&b, "station"), "", json!(s(&b, "code"))));
        return Ok(Json(json!({ "ok": true })));
    }
    Ok(Json(out))
}

async fn admin_csv(State(core): State<CoreRef>) -> Response {
    let csv = core.passports(|st, cfg| {
        let stations: Vec<(String, String)> = util::arr(cfg, "stations").iter().map(|x| (s(x, "id").to_string(), s(x, "name").to_string())).collect();
        let fields: Vec<String> = util::arr(cfg, "fields").iter().map(|x| s(x, "name").to_string()).collect();
        let q = |t: &str| format!("\"{}\"", t.replace('"', "\"\""));
        let mut out = String::from("code,nickname,kind,created,points,stamps,badges");
        for (_, n) in &stations {
            out += &format!(",{}", q(n));
        }
        for f in &fields {
            out += &format!(",{}", q(f));
        }
        out.push('\n');
        let mut list: Vec<&Value> = st.list().values().collect();
        list.sort_by_key(|p| p["created"].as_u64().unwrap_or(0));
        let rows: Vec<String> = list.iter().map(|p| {
            let stamps = util::arr(p, "stamps");
            let mut row = format!("{},{},{},{},{},{},{}", s(p, "code"), q(s(p, "nick")), s(p, "kind"), p["created"].as_u64().unwrap_or(0), util::display(&p["points"]), stamps.len(), q(&util::arr(p, "badges").iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")));
            for (id, _) in &stations {
                row += &format!(",{}", stamps.iter().filter(|x| s(x, "s") == id).count());
            }
            for f in &fields {
                row += &format!(",{}", q(&util::display(&p["data"][f])));
            }
            row
        }).collect();
        out + &rows.join("\n") + "\n"
    });
    ([(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CONTENT_DISPOSITION, "attachment; filename=\"passports.csv\"")], csv).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_codes_from_qr_addresses_and_nfc_numbers() {
        assert_eq!(normalise("http://10.0.0.5:7420/p/ab3c-d4ef"), "AB3CD4EF");
        assert_eq!(normalise("https://x/passport?p=K7M2P9QR"), "K7M2P9QR");
        assert_eq!(normalise(" 04a1b2c3d4e5f6 \n"), "04A1B2C3D4E5F6");
        assert_eq!(nickname("K7M2P9QR"), nickname("K7M2P9QR"));
        assert_ne!(station_key("s", "a"), station_key("s", "b"));
    }

    #[test]
    fn earns_badges_by_rules() {
        let cfg = json!({ "badges": [
            { "id": "b1", "rule": { "kind": "stamps", "count": 2 } },
            { "id": "b2", "rule": { "kind": "stations", "stations": ["s1", "s3"] } },
            { "id": "b3", "rule": { "kind": "points", "points": 50 } },
            { "id": "b4", "rule": { "kind": "field", "field": "quiz", "atLeast": 8 } },
        ] });
        let mut p = json!({ "stamps": [{ "s": "s1" }, { "s": "s1" }], "points": 40, "badges": [], "data": { "quiz": 9 } });
        assert_eq!(earned(&cfg, &p), vec!["b4".to_string()]);
        p["stamps"].as_array_mut().unwrap().push(json!({ "s": "s3" }));
        p["points"] = json!(60);
        assert_eq!(Core::rebadge(&cfg, &mut p), vec!["b1".to_string(), "b2".to_string(), "b3".to_string(), "b4".to_string()]);
        assert!(Core::rebadge(&cfg, &mut p).is_empty());
    }
}

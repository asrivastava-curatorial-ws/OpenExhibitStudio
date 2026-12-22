//! Staff accounts. Museum staff sign in on a phone or tablet (the staff page, /staff) with their name
//! and PIN, and do what their role allows:
//!
//! - viewer: sees what is on and off, reports issues (with photos), counts visitors and fills in
//!   visitor forms;
//! - operator: also switches things on and off and runs the lights;
//! - technician: also changes issues and keeps the maintenance notes;
//! - lights: a lighting panel only (a tablet on a wall), signed in for a year.
//!
//! An account can be limited to some groups (galleries, floors): it then sees and runs only those.
//! Studio, on the hub computer, manages the accounts and can do everything.

use super::{change, components, count_now, lights, load, maint_note, now_ms, records, run_act, save_issue};
use crate::core::CoreRef;
use crate::server::{forbidden, ApiError, ApiResult};
use crate::util::{self, s};
use anyhow::{anyhow, bail};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashSet;

pub const ROLES: &[&str] = &["viewer", "operator", "technician", "lights"];
/// PBKDF2 rounds for new PINs (each account keeps the count it was made with).
const ITERATIONS: u32 = 60_000;
/// The header a staff page sends its sign-in token in.
pub const HEADER: &str = "x-oex-staff";
/// Wrong PINs allowed for one name, and for everyone, in five minutes.
const FAILS_PER_NAME: usize = 5;
const FAILS_ALL: usize = 30;

/// What a role may do: see, report, count (visitors and forms), act (power), lights, maintain.
pub fn may(role: &str, what: &str) -> bool {
    match what {
        "see" | "report" | "count" => matches!(role, "viewer" | "operator" | "technician"),
        "act" => matches!(role, "operator" | "technician"),
        "lights" => matches!(role, "operator" | "technician" | "lights"),
        "maintain" => role == "technician",
        _ => false,
    }
}

pub fn derive(pin: &str, salt: &str, iterations: u32) -> String {
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<sha2::Sha256>(pin.as_bytes(), salt.as_bytes(), iterations.max(1), &mut out);
    hex::encode(out)
}

fn same_name(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// An account as Studio and the staff page see it (no PIN).
pub fn public_user(u: &Value) -> Value {
    json!({ "id": s(u, "id"), "name": s(u, "name"), "role": s(u, "role"), "groups": u.get("groups").cloned().unwrap_or(json!([])), "pin": !s(u, "hash").is_empty() })
}

/// A component's group ("Museum" when it has none).
pub fn group_of(c: &Value) -> &str {
    match s(c, "group") {
        "" => "Museum",
        g => g,
    }
}

/// Whether an account sees a component: accounts limited to groups see only those.
pub fn sees(u: &Value, c: &Value) -> bool {
    let groups = util::arr(u, "groups");
    groups.is_empty() || groups.iter().any(|g| g.as_str() == Some(group_of(c)))
}

// ---------------------------------------------------------------- Studio: the accounts

pub fn admin_routes() -> Router<CoreRef> {
    Router::new().route("/api/hub/users", post(put_user)).route("/api/hub/users/{id}", delete(del_user))
}

/// `{ id?, name, role, groups, pin? }`: a new account needs a PIN; an empty one keeps the old PIN. A new
/// PIN or role signs the account out everywhere.
async fn put_user(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let name = s(&b, "name").trim().to_string();
    if name.is_empty() {
        return Err(anyhow!("give a name").into());
    }
    let role = s(&b, "role").to_string();
    if !ROLES.contains(&role.as_str()) {
        return Err(anyhow!("unknown role {role}").into());
    }
    let pin = s(&b, "pin").to_string();
    if !pin.is_empty() && !(4..=64).contains(&pin.chars().count()) {
        return Err(anyhow!("a PIN has 4 to 64 characters").into());
    }
    let groups: Vec<String> = util::arr(&b, "groups").iter().filter_map(Value::as_str).map(str::to_string).collect();
    let id = if s(&b, "id").is_empty() { format!("U{}", util::random_id(6)) } else { s(&b, "id").to_string() };
    let salt = util::random_secret(16);
    let hash = if pin.is_empty() { String::new() } else { derive(&pin, &salt, ITERATIONS) };
    change(&core, |v| {
        let list = v["users"].as_array_mut().unwrap();
        if list.iter().any(|u| s(u, "id") != id && same_name(s(u, "name"), &name)) {
            bail!("someone is already called {name}");
        }
        let k = list.iter().position(|u| s(u, "id") == id);
        let mut u = k.map(|k| list[k].clone()).unwrap_or_else(|| json!({ "id": id }));
        let signed_out = !hash.is_empty() || (k.is_some() && s(&u, "role") != role);
        u["name"] = json!(name);
        u["role"] = json!(role);
        u["groups"] = json!(groups);
        if !hash.is_empty() {
            u["hash"] = json!(hash);
            u["salt"] = json!(salt);
            u["iter"] = json!(ITERATIONS);
        }
        if s(&u, "hash").is_empty() {
            bail!("give a PIN");
        }
        match k {
            Some(k) => list[k] = u,
            None => list.push(u),
        }
        if signed_out {
            v["sessions"].as_array_mut().unwrap().retain(|x| s(x, "user") != id);
        }
        Ok(())
    })?;
    Ok(Json(json!({ "id": id })))
}

async fn del_user(State(core): State<CoreRef>, Path(id): Path<String>) -> ApiResult {
    change(&core, |v| {
        v["users"].as_array_mut().unwrap().retain(|u| s(u, "id") != id);
        v["sessions"].as_array_mut().unwrap().retain(|x| s(x, "user") != id);
        Ok(())
    })?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- the staff page

pub fn public_routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/staff/login", post(login))
        .route("/api/staff/logout", post(logout))
        .route("/api/staff/state", get(state))
        .route("/api/staff/act", post(act))
        .route("/api/staff/issues", post(issue))
        .route("/api/staff/issues/{id}/files", post(upload).layer(DefaultBodyLimit::max(records::MAX_FILE + 4096)))
        .route("/api/staff/issues/{id}/files/{name}", get(download))
        .route("/api/staff/count", post(count))
        .route("/api/staff/entries", post(entry))
        .route("/api/staff/light", post(light))
        .route("/api/staff/maintenance", post(maintenance))
}

fn denied(text: &str) -> ApiError {
    ApiError(anyhow!(text.to_string()), StatusCode::UNAUTHORIZED)
}

/// The account a request signed in as (by its token), if the sign-in is still good.
pub fn who(core: &CoreRef, headers: &HeaderMap) -> Option<Value> {
    let token = headers.get(HEADER)?.to_str().ok()?.trim();
    if token.is_empty() {
        return None;
    }
    let hash = util::sha256_bytes(token.as_bytes());
    let v = load(core);
    let now = now_ms();
    let session = util::arr(&v, "sessions").iter().find(|x| util::same_secret(s(x, "hash"), &hash) && x["until"].as_u64().unwrap_or(0) > now)?;
    util::arr(&v, "users").iter().find(|u| s(u, "id") == s(session, "user")).cloned()
}

/// The signed-in account, if its role may do `what` ("" for anything).
fn need(core: &CoreRef, headers: &HeaderMap, what: &str) -> Result<Value, ApiError> {
    let me = who(core, headers).ok_or_else(|| denied("sign in again"))?;
    if !what.is_empty() && !may(s(&me, "role"), what) {
        return Err(forbidden("your account cannot do that"));
    }
    Ok(me)
}

/// `{ name, pin }` → `{ token, user, until }`.
async fn login(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let name = s(&b, "name").trim().to_lowercase();
    let now = now_ms();
    {
        let mut fails = core.museum.fails.lock();
        for list in fails.values_mut() {
            list.retain(|t| now.saturating_sub(*t) < 300_000);
        }
        fails.retain(|_, l| !l.is_empty());
        let all: usize = fails.values().map(Vec::len).sum();
        if fails.get(&name).map_or(0, Vec::len) >= FAILS_PER_NAME || all >= FAILS_ALL {
            return Err(ApiError(anyhow!("too many wrong PINs: try again in a few minutes"), StatusCode::TOO_MANY_REQUESTS));
        }
    }
    let v = load(&core);
    let user = util::arr(&v, "users").iter().find(|u| same_name(s(u, "name"), &name)).cloned();
    let pin = s(&b, "pin").to_string();
    let ok = match &user {
        Some(u) => {
            let iter = u.get("iter").and_then(Value::as_u64).unwrap_or(ITERATIONS as u64) as u32;
            util::same_secret(&derive(&pin, s(u, "salt"), iter), s(u, "hash"))
        }
        // The same work either way, so a wrong name takes as long as a wrong PIN.
        None => {
            let _ = derive(&pin, "no such account", ITERATIONS);
            false
        }
    };
    let Some(u) = user.filter(|_| ok) else {
        core.museum.fails.lock().entry(name).or_default().push(now);
        return Err(denied("wrong name or PIN"));
    };
    core.museum.fails.lock().remove(&name);
    let token = util::random_secret(24);
    let hours: u64 = if s(&u, "role") == "lights" { 24 * 365 } else { 12 };
    let until = now + hours * 3_600_000;
    change(&core, |v| {
        let list = v["sessions"].as_array_mut().unwrap();
        list.retain(|x| x["until"].as_u64().unwrap_or(0) > now);
        list.push(json!({ "hash": util::sha256_bytes(token.as_bytes()), "user": s(&u, "id"), "until": until }));
        Ok(())
    })?;
    core.note("info", format!("Hub: {} signed in on the staff page", s(&u, "name")));
    Ok(Json(json!({ "token": token, "user": public_user(&u), "until": until })))
}

async fn logout(State(core): State<CoreRef>, headers: HeaderMap) -> ApiResult {
    if let Some(token) = headers.get(HEADER).and_then(|h| h.to_str().ok()) {
        let hash = util::sha256_bytes(token.trim().as_bytes());
        change(&core, |v| {
            v["sessions"].as_array_mut().unwrap().retain(|x| s(x, "hash") != hash);
            Ok(())
        })?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// Everything the staff page shows, as far as the account may see it.
async fn state(State(core): State<CoreRef>, headers: HeaderMap) -> ApiResult {
    let me = need(&core, &headers, "")?;
    let role = s(&me, "role").to_string();
    let v = load(&core);
    let status = core.museum.snapshot();
    let see = may(&role, "see");
    let maintain = may(&role, "maintain");
    let comps: Vec<Value> = if see { components(&v).into_iter().filter(|c| sees(&me, c)).collect() } else { vec![] };
    let ids: HashSet<String> = comps.iter().map(|c| s(c, "id").to_string()).collect();
    let comps: Vec<Value> = comps
        .iter()
        .map(|c| {
            let id = s(c, "id");
            let st = &status[id];
            let m = &v["maintenance"][id];
            let mut x = json!({
                "id": id, "name": s(c, "name"), "group": group_of(c), "kind": s(c, "kind"),
                "online": st.get("online").cloned().unwrap_or(Value::Null), "power": st["power"], "exhibit": st["exhibit"],
                "error": st["error"], "problems": st.get("problems").cloned().unwrap_or(json!([])), "lampHours": st["lampHours"],
                "displays": st["displays"], "at": st["at"], "maintenance": m.get("status").cloned().unwrap_or(json!("working")),
            });
            if maintain {
                let log = util::arr(m, "log");
                x["log"] = json!(log[log.len().saturating_sub(15)..].to_vec());
            }
            x
        })
        .collect();
    let week_ago = now_ms().saturating_sub(7 * 86_400_000);
    let issues: Vec<Value> = if see {
        util::arr(&v, "issues")
            .iter()
            .filter(|i| s(i, "status") != "done" || i["closedAt"].as_u64().unwrap_or(0) > week_ago)
            .filter(|i| {
                let on = util::arr(i, "components");
                on.is_empty() || on.iter().any(|c| c.as_str().is_some_and(|c| ids.contains(c)))
            })
            .cloned()
            .collect()
    } else {
        vec![]
    };
    let count = may(&role, "count");
    let today = super::counted_today(&v);
    let counters: Vec<Value> = if count { util::arr(&v, "counters").iter().map(|c| json!({ "id": s(c, "id"), "name": s(c, "name"), "today": today.get(s(c, "id")).cloned().unwrap_or(json!(0)) })).collect() } else { vec![] };
    let trackers = if count { v["trackers"].clone() } else { json!([]) };
    let lighting = if may(&role, "lights") { lights::panel(&v["lighting"]) } else { Value::Null };
    Ok(Json(json!({
        "me": public_user(&me),
        "may": { "see": see, "act": may(&role, "act"), "count": count, "lights": may(&role, "lights"), "maintain": maintain, "report": may(&role, "report") },
        "components": comps, "issues": issues, "counters": counters, "trackers": trackers, "lighting": lighting,
    })))
}

/// The components an account names: one id or "group:<name>", of those it sees.
fn named(v: &Value, me: &Value, target: &str) -> Vec<Value> {
    components(v)
        .into_iter()
        .filter(|c| sees(me, c))
        .filter(|c| match target.strip_prefix("group:") {
            Some(g) => group_of(c) == g,
            None => s(c, "id") == target,
        })
        .collect()
}

const STAFF_ACTIONS: [&str; 10] = ["on", "off", "wake", "restart", "displays-on", "displays-off", "mute", "unmute", "shutdown", "reboot"];

/// `{ target, action }`
async fn act(State(core): State<CoreRef>, headers: HeaderMap, Json(b): Json<Value>) -> ApiResult {
    let me = need(&core, &headers, "act")?;
    let action = s(&b, "action");
    if !STAFF_ACTIONS.contains(&action) {
        return Err(anyhow!("unknown action {action}").into());
    }
    let list = named(&load(&core), &me, s(&b, "target"));
    let names: Vec<String> = list.iter().map(|c| s(c, "name").to_string()).collect();
    let (done, errors) = run_act(&core, list, action).await?;
    core.note("info", format!("Hub: {} ({}) → {action}: {}", s(&me, "name"), s(&me, "role"), names.join(", ")));
    Ok(Json(json!({ "done": done, "errors": errors })))
}

/// Whether an account sees an issue (one about components it sees, or about none).
fn sees_issue(v: &Value, me: &Value, id: &str) -> bool {
    let Some(i) = util::arr(v, "issues").iter().find(|i| s(i, "id") == id) else { return false };
    let on = util::arr(i, "components");
    let comps = components(v);
    on.is_empty() || on.iter().any(|c| comps.iter().any(|x| Some(s(x, "id")) == c.as_str() && sees(me, x)))
}

/// `{ id?, title, details, priority, components, status?, note? }`
async fn issue(State(core): State<CoreRef>, headers: HeaderMap, Json(mut b): Json<Value>) -> ApiResult {
    let me = need(&core, &headers, "report")?;
    let v = load(&core);
    if !s(&b, "id").is_empty() && !sees_issue(&v, &me, s(&b, "id")) {
        return Err(forbidden("not an issue you can see"));
    }
    let comps = components(&v);
    if b.get("components").is_none() {
        let id = save_issue(&core, &b, s(&me, "name"), may(s(&me, "role"), "maintain"))?;
        return Ok(Json(json!({ "id": id })));
    }
    let mut keep: Vec<Value> = util::arr(&b, "components").iter().filter(|c| comps.iter().any(|x| Some(s(x, "id")) == c.as_str() && sees(&me, x))).cloned().collect();
    // An issue also about components the account does not see keeps them.
    if let Some(old) = util::arr(&v, "issues").iter().find(|i| s(i, "id") == s(&b, "id")) {
        keep.extend(util::arr(old, "components").iter().filter(|c| !comps.iter().any(|x| Some(s(x, "id")) == c.as_str() && sees(&me, x))).cloned());
    }
    b["components"] = json!(keep);
    let id = save_issue(&core, &b, s(&me, "name"), may(s(&me, "role"), "maintain"))?;
    Ok(Json(json!({ "id": id })))
}

/// A photo or other file for an issue: the body, named by the `x-file-name` header (URL-encoded).
async fn upload(State(core): State<CoreRef>, headers: HeaderMap, Path(id): Path<String>, body: Bytes) -> ApiResult {
    let me = need(&core, &headers, "report")?;
    if !sees_issue(&load(&core), &me, &id) {
        return Err(forbidden("not an issue you can see"));
    }
    let name = records::header_name(&headers);
    Ok(Json(records::add_file(&core, &id, &name, &body, s(&me, "name"))?))
}

async fn download(State(core): State<CoreRef>, headers: HeaderMap, Path((id, name)): Path<(String, String)>) -> Response {
    let Ok(me) = need(&core, &headers, "see") else { return StatusCode::UNAUTHORIZED.into_response() };
    if !sees_issue(&load(&core), &me, &id) {
        return StatusCode::FORBIDDEN.into_response();
    }
    records::file_response(&core, &id, &name)
}

/// `{ counter, n }`
async fn count(State(core): State<CoreRef>, headers: HeaderMap, Json(b): Json<Value>) -> ApiResult {
    let me = need(&core, &headers, "count")?;
    let today = count_now(&core, s(&b, "counter"), b.get("n").and_then(Value::as_i64).unwrap_or(1), s(&me, "name"))?;
    Ok(Json(json!({ "today": today })))
}

/// `{ tracker, values }`
async fn entry(State(core): State<CoreRef>, headers: HeaderMap, Json(b): Json<Value>) -> ApiResult {
    let me = need(&core, &headers, "count")?;
    Ok(Json(records::add_entry(&core, s(&b, "tracker"), &b["values"], s(&me, "name"))?))
}

/// `{ preset }`, `{ fader, value }` or `{ off: true }`
async fn light(State(core): State<CoreRef>, headers: HeaderMap, Json(b): Json<Value>) -> ApiResult {
    need(&core, &headers, "lights")?;
    lights::run(&core, &b)?;
    Ok(Json(json!({ "ok": true })))
}

/// `{ component, status?, note? }`
async fn maintenance(State(core): State<CoreRef>, headers: HeaderMap, Json(b): Json<Value>) -> ApiResult {
    let me = need(&core, &headers, "maintain")?;
    let v = load(&core);
    if named(&v, &me, s(&b, "component")).is_empty() {
        return Err(forbidden("not something you can see"));
    }
    maint_note(&core, s(&b, "component"), s(&b, "status"), s(&b, "note"), s(&me, "name"))?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roles_and_groups() {
        assert!(may("viewer", "report") && !may("viewer", "act") && !may("viewer", "lights"));
        assert!(may("operator", "act") && may("operator", "lights") && !may("operator", "maintain"));
        assert!(may("technician", "maintain") && may("technician", "act"));
        assert!(may("lights", "lights") && !may("lights", "see") && !may("lights", "count"));
        let gallery = json!({ "name": "Asha", "groups": ["Gallery 1"] });
        let all = json!({ "name": "Ravi", "groups": [] });
        let c1 = json!({ "id": "a", "group": "Gallery 1" });
        let c2 = json!({ "id": "b", "group": "" });
        assert!(sees(&gallery, &c1) && !sees(&gallery, &c2));
        assert!(sees(&all, &c1) && sees(&all, &c2));
        assert_eq!(group_of(&c2), "Museum");
        let v = json!({ "components": [c1, c2] });
        assert_eq!(named(&v, &gallery, "group:Gallery 1").len(), 1);
        assert_eq!(named(&v, &gallery, "b").len(), 0);
        assert_eq!(named(&v, &all, "group:Museum").len(), 1);
    }

    #[test]
    fn pins_are_salted_and_slow() {
        let a = derive("2468", "salt-one", 1000);
        let b = derive("2468", "salt-two", 1000);
        assert_ne!(a, b);
        assert_eq!(a, derive("2468", "salt-one", 1000));
        assert_eq!(a.len(), 64);
        assert!(same_name(" Asha ", "asha"));
        let u = json!({ "id": "U1", "name": "Asha", "role": "viewer", "hash": a, "salt": "salt-one" });
        let p = public_user(&u);
        assert!(p.get("hash").is_none() && p.get("salt").is_none() && p["pin"] == json!(true));
    }
}

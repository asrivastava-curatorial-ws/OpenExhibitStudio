//! OAuth 2 accounts for web APIs that need one, kept with this computer's connections:
//!
//! - *client credentials*: a program's own account (client id and secret);
//! - *sign-in*: a person's account, signed in once in the browser (authorization code with PKCE),
//!   coming back to this computer at `/oauth/callback`.
//!
//! Tokens are refreshed when they run out (with the refresh token, or a new client-credentials
//! token). `{oauth:name}` in a source's or action's address or headers becomes the current access
//! token, so `Authorization: Bearer {oauth:name}` is all a request needs.

use super::{client, connections, update_connections};
use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::{Query, State};
use axum::response::{Html, IntoResponse, Response};
use axum::Json;
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// Sign-ins under way: state → (account, PKCE verifier, when it started).
fn pending() -> &'static parking_lot::Mutex<HashMap<String, (String, String, Instant)>> {
    static P: OnceLock<parking_lot::Mutex<HashMap<String, (String, String, Instant)>>> = OnceLock::new();
    P.get_or_init(Default::default)
}

/// One token request at a time per account (two sources refreshing at once would waste a refresh token).
fn account_lock(name: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    static L: OnceLock<parking_lot::Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    L.get_or_init(Default::default).lock().entry(name.to_string()).or_default().clone()
}

/// The PKCE challenge of a verifier (S256: base64url of its SHA-256, no padding).
pub fn challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn enc(t: &str) -> String {
    crate::hub::records::pct(t)
}

/// Where the provider sends the person back after signing in.
pub fn redirect_uri(core: &CoreRef) -> String {
    format!("http://127.0.0.1:{}/oauth/callback", core.port())
}

fn account(core: &CoreRef, name: &str) -> Result<Value> {
    connections(core).get("oauth").and_then(|o| o.get(name)).cloned().filter(Value::is_object).ok_or_else(|| anyhow!("no OAuth account “{name}”: add it in Data → Connections"))
}

/// Asks the token endpoint for a token: `form` is the grant. The client authenticates with HTTP Basic
/// (or in the body when the account says so; a client without a secret sends only its id).
async fn request(acc: &Value, mut form: Vec<(String, String)>) -> Result<Value> {
    let url = s(acc, "tokenUrl");
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        bail!("give the account its token address");
    }
    let (id, secret) = (s(acc, "clientId"), s(acc, "clientSecret"));
    let mut req = client().post(url).header("accept", "application/json");
    if secret.is_empty() || s(acc, "auth") == "body" {
        form.push(("client_id".into(), id.into()));
        if !secret.is_empty() {
            form.push(("client_secret".into(), secret.into()));
        }
    } else {
        req = req.basic_auth(enc(id), Some(enc(secret)));
    }
    let r = req.form(&form).send().await.map_err(|e| anyhow!("{url}: {e}"))?;
    let status = r.status();
    let bytes = r.bytes().await?;
    let v: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        // Some old servers answer as a form.
        Value::Object(url_form(&String::from_utf8_lossy(&bytes)).into_iter().map(|(k, v)| (k, json!(v))).collect())
    });
    if !status.is_success() || v.get("access_token").and_then(Value::as_str).is_none() {
        let why = [s(&v, "error"), s(&v, "error_description")].iter().filter(|x| !x.is_empty()).copied().collect::<Vec<_>>().join(": ");
        bail!("the token server said {}", if why.is_empty() { status.to_string() } else { why });
    }
    Ok(v)
}

fn url_form(t: &str) -> Vec<(String, String)> {
    t.split('&').filter_map(|kv| kv.split_once('=')).map(|(k, v)| (k.to_string(), v.replace('+', " "))).collect()
}

/// Keeps a token answer as the account's token (a refresh token the answer leaves out is kept).
fn store(core: &CoreRef, name: &str, v: &Value) -> Result<String> {
    let access = s(v, "access_token").to_string();
    let expires = util::unix_ms() + v.get("expires_in").and_then(|e| e.as_u64().or_else(|| e.as_str().and_then(|x| x.parse().ok()))).unwrap_or(3600) * 1000;
    let refresh = s(v, "refresh_token").to_string();
    update_connections(core, |c| {
        let acc = c.get_mut("oauth").and_then(|o| o.get_mut(name)).ok_or_else(|| anyhow!("the account “{name}” went"))?;
        let old_refresh = acc.get("token").map(|t| s(t, "refresh").to_string()).unwrap_or_default();
        acc["token"] = json!({ "access": access, "refresh": if refresh.is_empty() { old_refresh } else { refresh.clone() }, "expires": expires, "type": s(v, "token_type"), "scope": s(v, "scope"), "at": util::unix_ms() });
        Ok(())
    })?;
    Ok(access)
}

/// The account's access token now: kept, refreshed, or new (client credentials).
pub async fn token(core: &CoreRef, name: &str) -> Result<String> {
    let lock = account_lock(name);
    let _one = lock.lock().await;
    let acc = account(core, name)?;
    let t = acc.get("token").cloned().unwrap_or(json!({}));
    if !s(&t, "access").is_empty() && t["expires"].as_u64().unwrap_or(0) > util::unix_ms() + 60_000 {
        return Ok(s(&t, "access").to_string());
    }
    let mut form: Vec<(String, String)> = vec![];
    if !s(&t, "refresh").is_empty() {
        form.push(("grant_type".into(), "refresh_token".into()));
        form.push(("refresh_token".into(), s(&t, "refresh").into()));
    } else if s(&acc, "flow") == "client" {
        form.push(("grant_type".into(), "client_credentials".into()));
        if !s(&acc, "scope").is_empty() {
            form.push(("scope".into(), s(&acc, "scope").into()));
        }
        for (k, v) in url_form(s(&acc, "extra")) {
            form.push((k, v));
        }
    } else {
        bail!("sign in to “{name}” (Data → Connections)");
    }
    match request(&acc, form).await {
        Ok(v) => store(core, name, &v),
        Err(e) if !s(&t, "refresh").is_empty() && s(&acc, "flow") == "client" => {
            // A refused refresh: a client can simply ask again.
            let _ = e;
            let mut form = vec![("grant_type".to_string(), "client_credentials".to_string())];
            if !s(&acc, "scope").is_empty() {
                form.push(("scope".into(), s(&acc, "scope").into()));
            }
            let v = request(&acc, form).await?;
            store(core, name, &v)
        }
        Err(e) => Err(anyhow!("{name}: {e}")),
    }
}

/// Text with `{oauth:name}` replaced by the accounts' current tokens.
pub async fn expand(core: &CoreRef, text: &str) -> Result<String> {
    if !text.contains("{oauth:") {
        return Ok(text.to_string());
    }
    let mut out = String::new();
    let mut rest = text;
    while let Some(i) = rest.find("{oauth:") {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 7..];
        let Some(j) = tail.find('}') else {
            out.push_str(&rest[i..]);
            rest = "";
            break;
        };
        out.push_str(&token(core, &tail[..j]).await?);
        rest = &tail[j + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

/// What Studio may see of an account: everything but its secret and tokens, and how its token stands.
pub fn public(acc: &Value) -> Value {
    let mut a = acc.clone();
    if let Some(o) = a.as_object_mut() {
        let t = o.remove("token").unwrap_or(json!({}));
        if o.get("clientSecret").and_then(Value::as_str).is_some_and(|x| !x.is_empty()) {
            o.insert("clientSecret".into(), json!(super::MASK));
        }
        o.insert("status".into(), json!({
            "token": !s(&t, "access").is_empty(), "expires": t.get("expires").cloned().unwrap_or(Value::Null),
            "refresh": !s(&t, "refresh").is_empty(), "at": t.get("at").cloned().unwrap_or(Value::Null),
        }));
    }
    a
}

/// Accounts as Studio sends them back: masked secrets and tokens keep what was stored.
pub fn merge(new: &Value, old: &Value) -> Value {
    let mut out = serde_json::Map::new();
    if let Some(o) = new.as_object() {
        for (name, acc) in o {
            let name = name.trim();
            if name.is_empty() || !acc.is_object() {
                continue;
            }
            let prev = old.get(name).cloned().unwrap_or(json!({}));
            let mut a = json!({});
            for k in ["flow", "tokenUrl", "authUrl", "clientId", "clientSecret", "scope", "auth", "extra"] {
                a[k] = json!(s(acc, k).trim());
            }
            if s(&a, "clientSecret") == super::MASK {
                a["clientSecret"] = json!(s(&prev, "clientSecret"));
            }
            // The token stays with the account while it signs in to the same place as the same client.
            if s(&prev, "tokenUrl") == s(&a, "tokenUrl") && s(&prev, "clientId") == s(&a, "clientId") {
                if let Some(t) = prev.get("token") {
                    a["token"] = t.clone();
                }
            }
            out.insert(name.to_string(), a);
        }
    }
    Value::Object(out)
}

// ---------------------------------------------------------------- API

/// `{ name }` → `{ url }`: the address to sign in at (Studio opens it in the browser).
pub async fn start_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let name = s(&b, "name").to_string();
    let acc = account(&core, &name)?;
    let auth = s(&acc, "authUrl");
    if !(auth.starts_with("https://") || auth.starts_with("http://")) {
        return Err(anyhow!("give the account its sign-in address").into());
    }
    let verifier = util::random_secret(32);
    let state = util::random_secret(16);
    {
        let mut p = pending().lock();
        p.retain(|_, (_, _, at)| at.elapsed() < Duration::from_secs(900));
        p.insert(state.clone(), (name, verifier.clone(), Instant::now()));
    }
    let mut url = format!(
        "{auth}{}response_type=code&client_id={}&redirect_uri={}&state={state}&code_challenge={}&code_challenge_method=S256",
        if auth.contains('?') { "&" } else { "?" },
        enc(s(&acc, "clientId")),
        enc(&redirect_uri(&core)),
        challenge(&verifier)
    );
    if !s(&acc, "scope").is_empty() {
        url.push_str(&format!("&scope={}", enc(s(&acc, "scope"))));
    }
    for (k, v) in url_form(s(&acc, "extra")) {
        url.push_str(&format!("&{}={}", enc(&k), enc(&v)));
    }
    Ok(Json(json!({ "url": url, "redirect": redirect_uri(&core) })))
}

fn page(title: &str, text: &str) -> Response {
    let esc = |t: &str| t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    Html(format!(
        "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>{}</title><body style='background:#0d1117;color:#e6edf3;font:15px ui-monospace,monospace;padding:40px'><h2>{}</h2><p>{}</p>",
        esc(title), esc(title), esc(text)
    ))
    .into_response()
}

/// Where the provider sends the person back: `?code=…&state=…` (or `?error=…`).
pub async fn callback(State(core): State<CoreRef>, Query(q): Query<HashMap<String, String>>) -> Response {
    let state = q.get("state").cloned().unwrap_or_default();
    let Some((name, verifier, _)) = pending().lock().remove(&state) else {
        return page("Sign-in not recognised", "Start the sign-in again from OpenExhibit Studio (Data → Connections).");
    };
    if let Some(e) = q.get("error") {
        return page("Not signed in", &format!("{name}: {e} {}", q.get("error_description").cloned().unwrap_or_default()));
    }
    let code = q.get("code").cloned().unwrap_or_default();
    let acc = match account(&core, &name) {
        Ok(a) => a,
        Err(e) => return page("Not signed in", &e.to_string()),
    };
    let form = vec![
        ("grant_type".to_string(), "authorization_code".to_string()),
        ("code".to_string(), code),
        ("redirect_uri".to_string(), redirect_uri(&core)),
        ("code_verifier".to_string(), verifier),
    ];
    match request(&acc, form).await.and_then(|v| store(&core, &name, &v)) {
        Ok(_) => {
            core.note("info", format!("Data: signed in to {name}"));
            core.broadcast(json!({ "t": "oauth", "name": name }));
            page("Signed in", &format!("{name} is ready. You can close this window."))
        }
        Err(e) => page("Not signed in", &e.to_string()),
    }
}

/// `{ name }`: gets (or refreshes) a token now, to check the account.
pub async fn token_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let name = s(&b, "name");
    token(&core, name).await?;
    let acc = account(&core, name)?;
    Ok(Json(public(&acc)))
}

/// `{ name }`: forgets the account's tokens (signs out).
pub async fn forget_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let name = s(&b, "name").to_string();
    update_connections(&core, |c| {
        if let Some(a) = c.get_mut("oauth").and_then(|o| o.get_mut(&name)).and_then(Value::as_object_mut) {
            a.remove("token");
        }
        Ok(())
    })?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_and_accounts() {
        // RFC 7636, appendix B.
        assert_eq!(challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        let old = json!({ "museum": { "tokenUrl": "https://id.example/token", "clientId": "kiosk", "clientSecret": "s3", "token": { "access": "a", "refresh": "r" } } });
        let kept = merge(&json!({ "museum": { "flow": "code", "tokenUrl": "https://id.example/token", "clientId": "kiosk", "clientSecret": super::super::MASK } }), &old);
        assert_eq!(kept["museum"]["clientSecret"], json!("s3"));
        assert_eq!(kept["museum"]["token"]["refresh"], json!("r"));
        let moved = merge(&json!({ "museum": { "tokenUrl": "https://other.example/token", "clientId": "kiosk" } }), &old);
        assert!(moved["museum"].get("token").is_none());
        let p = public(&old["museum"]);
        assert!(p.get("token").is_none() && p["clientSecret"] == json!(super::super::MASK) && p["status"]["refresh"] == json!(true));
        assert_eq!(url_form("access_token=x&token_type=bearer&scope=a+b"), vec![("access_token".into(), "x".into()), ("token_type".into(), "bearer".into()), ("scope".into(), "a b".into())]);
    }
}

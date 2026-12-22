//! The museum's lights, run from the hub over Art-Net or sACN: lights patched to DMX addresses, looks
//! (presets) recorded from them, and faders over groups of lights. Staff run the looks and faders from
//! the staff page (a lighting panel on a wall tablet); Studio patches the lights, records looks and sets
//! levels live.
//!
//! What goes out: the running look (or Studio's live levels while someone sets them), then level faders
//! (their lights follow the fader instead of the look), then master faders (they dim their lights).

use super::{change, load};
use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::time::Duration;

/// Channels of a light, in wire order: d dimmer, i intensity (a light of one colour), r g b w a u (red,
/// green, blue, white, amber, UV), c m y (colour mixing), f always full, x always 0.
pub const LETTERS: &str = "dirgbwaucmyfx";
/// Channels a dimmer or master acts on, and the colours a level fader lights.
const BRIGHTNESS: &str = "di";
const COLOURS: &str = "rgbwau";

pub fn admin_routes() -> Router<CoreRef> {
    Router::new().route("/api/hub/lighting", post(save_lighting)).route("/api/hub/light", post(light_api))
}

/// One light's channel values (0–255) after the faders.
fn light_values(l: &Value, light: &Value, base: Option<&Value>) -> Vec<u8> {
    let id = s(light, "id");
    let chans: Vec<char> = s(light, "channels").chars().collect();
    let mut vals: Vec<f64> = (0..chans.len()).map(|k| base.and_then(|b| b.get(id)).and_then(|a| a.get(k)).and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 255.0)).collect();
    let has_dimmer = chans.iter().any(|c| BRIGHTNESS.contains(*c));
    let mine = |f: &&Value| util::arr(f, "lights").iter().any(|x| x.as_str() == Some(id));
    let faders = util::arr(l, "faders");
    for f in faders.iter().filter(mine).filter(|f| s(f, "mode") == "level") {
        let v = f.get("value").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 1.0) * 255.0;
        if has_dimmer {
            let dark = chans.iter().zip(&vals).filter(|(c, _)| COLOURS.contains(**c)).all(|(_, x)| *x == 0.0);
            for (k, c) in chans.iter().enumerate() {
                if BRIGHTNESS.contains(*c) {
                    vals[k] = v;
                } else if dark && "rgbw".contains(*c) {
                    // A colour light that the look leaves dark comes up white.
                    vals[k] = 255.0;
                }
            }
        } else {
            for (k, c) in chans.iter().enumerate() {
                if "rgbw".contains(*c) {
                    vals[k] = v;
                }
            }
        }
    }
    for f in faders.iter().filter(mine).filter(|f| s(f, "mode") != "level") {
        let m = f.get("value").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0);
        for (k, c) in chans.iter().enumerate() {
            if (has_dimmer && BRIGHTNESS.contains(*c)) || (!has_dimmer && COLOURS.contains(*c)) {
                vals[k] *= m;
            }
        }
    }
    chans.iter().zip(vals).map(|(c, v)| match c { 'f' => 255, 'x' => 0, _ => v.round() as u8 }).collect()
}

/// The DMX levels of the hub's lights, by universe. `live`: Studio's levels instead of the running look.
pub fn levels(l: &Value, live: Option<&Value>) -> HashMap<u16, [u8; 512]> {
    let active = util::arr(l, "presets").iter().find(|p| s(p, "id") == s(l, "active")).and_then(|p| p.get("values"));
    let base = live.or(active);
    let mut out: HashMap<u16, [u8; 512]> = HashMap::new();
    for light in util::arr(l, "lights") {
        let universe = light.get("universe").and_then(Value::as_u64).unwrap_or(0) as usize;
        let address = light.get("address").and_then(Value::as_u64).unwrap_or(1).clamp(1, 512) as usize;
        for (k, v) in light_values(l, light, base).into_iter().enumerate() {
            let at = address - 1 + k;
            let u = (universe + at / 512).min(u16::MAX as usize) as u16;
            out.entry(u).or_insert([0u8; 512])[at % 512] = v;
        }
    }
    out
}

/// Levels part way from `a` to `b` (t from 0 to 1).
fn blend(a: &HashMap<u16, [u8; 512]>, b: &HashMap<u16, [u8; 512]>, t: f64) -> HashMap<u16, [u8; 512]> {
    let zero = [0u8; 512];
    let mut out = HashMap::new();
    for u in a.keys().chain(b.keys()) {
        let (x, y) = (a.get(u).unwrap_or(&zero), b.get(u).unwrap_or(&zero));
        let mut d = [0u8; 512];
        for k in 0..512 {
            d[k] = (x[k] as f64 + (y[k] as f64 - x[k] as f64) * t).round() as u8;
        }
        out.insert(*u, d);
    }
    out
}

fn send(core: &CoreRef, levels: HashMap<u16, [u8; 512]>, artnet: bool, host: &str) {
    *core.museum.light.lock() = levels.clone();
    core.lighting.source_levels("hub", levels, artnet, host);
}

/// Sends what the lights should show now, fading over `fade` seconds from what they show.
pub fn apply(core: &CoreRef, fade: f64) {
    let l = load(core)["lighting"].clone();
    let live = core.museum.live.lock().clone();
    let target = levels(&l, live.as_ref());
    let artnet = s(&l, "protocol") != "sacn";
    let host = s(&l, "host").to_string();
    let rev = core.museum.light_rev.fetch_add(1, Ordering::SeqCst) + 1;
    if fade <= 0.0 || tokio::runtime::Handle::try_current().is_err() {
        send(core, target, artnet, &host);
        return;
    }
    let from = core.museum.light.lock().clone();
    let core = core.clone();
    tokio::spawn(async move {
        let steps = (fade.min(60.0) * 30.0).ceil().max(1.0) as usize;
        for k in 1..=steps {
            if core.museum.light_rev.load(Ordering::SeqCst) != rev {
                return;
            }
            send(&core, blend(&from, &target, k as f64 / steps as f64), artnet, &host);
            tokio::time::sleep(Duration::from_millis(33)).await;
        }
    });
}

/// Brings the lights back as they were (the hub starting).
pub fn restore(core: &CoreRef) {
    if !util::arr(&load(core)["lighting"], "lights").is_empty() {
        apply(core, 0.0);
    }
}

/// What a lighting panel shows: the looks and faders.
pub fn panel(l: &Value) -> Value {
    json!({
        "presets": util::arr(l, "presets").iter().map(|p| json!({ "id": s(p, "id"), "name": s(p, "name"), "color": s(p, "color") })).collect::<Vec<_>>(),
        "faders": util::arr(l, "faders").iter().map(|f| json!({ "id": s(f, "id"), "name": s(f, "name"), "value": f.get("value").cloned().unwrap_or(json!(1.0)), "mode": s(f, "mode") })).collect::<Vec<_>>(),
        "active": s(l, "active"),
    })
}

/// `{ preset }` runs a look (with its fade); `{ fader, value }` moves a fader (0–1); `{ off: true, fade? }`
/// darkens everything.
pub fn run(core: &CoreRef, b: &Value) -> Result<()> {
    let mut fade = 0.0;
    if !s(b, "preset").is_empty() {
        let id = s(b, "preset");
        fade = change(core, |v| {
            let p = util::arr(&v["lighting"], "presets").iter().find(|p| s(p, "id") == id).cloned().ok_or_else(|| anyhow!("no such look"))?;
            v["lighting"]["active"] = json!(id);
            Ok(p.get("fade").and_then(Value::as_f64).unwrap_or(0.0))
        })?;
        *core.museum.live.lock() = None;
    } else if !s(b, "fader").is_empty() {
        let value = b.get("value").and_then(Value::as_f64).ok_or_else(|| anyhow!("give the fader a value"))?.clamp(0.0, 1.0);
        let id = s(b, "fader");
        change(core, |v| {
            let f = v["lighting"]["faders"].as_array_mut().unwrap().iter_mut().find(|f| s(f, "id") == id).ok_or_else(|| anyhow!("no such fader"))?;
            f["value"] = json!((value * 1000.0).round() / 1000.0);
            Ok(())
        })?;
    } else if b.get("off").and_then(Value::as_bool) == Some(true) {
        change(core, |v| {
            v["lighting"]["active"] = json!("");
            Ok(())
        })?;
        *core.museum.live.lock() = None;
        fade = b.get("fade").and_then(Value::as_f64).unwrap_or(2.0);
    } else {
        bail!("say what to do with the lights");
    }
    apply(core, fade);
    Ok(())
}

/// Lights, looks and faders as saved.
fn clean(l: &Value, old: &Value) -> Result<Value> {
    let lights = util::arr(l, "lights")
        .iter()
        .map(|x| {
            let chans: String = s(x, "channels").chars().filter(|c| LETTERS.contains(*c)).take(32).collect();
            if chans.is_empty() {
                bail!("give {} its channels", s(x, "name"));
            }
            Ok(json!({
                "id": if s(x, "id").is_empty() { format!("L{}", util::random_id(5)) } else { s(x, "id").to_string() },
                "name": s(x, "name").trim(), "channels": chans,
                "universe": x.get("universe").and_then(Value::as_u64).unwrap_or(0).min(63999),
                "address": x.get("address").and_then(Value::as_u64).unwrap_or(1).clamp(1, 512),
            }))
        })
        .collect::<Result<Vec<_>>>()?;
    let ids: Vec<&str> = lights.iter().map(|x| s(x, "id")).collect();
    let presets: Vec<Value> = util::arr(l, "presets")
        .iter()
        .map(|p| {
            let values: serde_json::Map<String, Value> = p.get("values").and_then(Value::as_object).map(|m| m.iter().filter(|(k, _)| ids.contains(&k.as_str())).map(|(k, a)| (k.clone(), json!(a.as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0).clamp(0.0, 255.0).round() as u8).collect::<Vec<_>>()).unwrap_or_default()))).collect()).unwrap_or_default();
            json!({
                "id": if s(p, "id").is_empty() { format!("P{}", util::random_id(5)) } else { s(p, "id").to_string() },
                "name": s(p, "name").trim(), "color": s(p, "color"),
                "fade": p.get("fade").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 60.0), "values": values,
            })
        })
        .collect();
    let faders: Vec<Value> = util::arr(l, "faders")
        .iter()
        .map(|f| {
            json!({
                "id": if s(f, "id").is_empty() { format!("F{}", util::random_id(5)) } else { s(f, "id").to_string() },
                "name": s(f, "name").trim(), "mode": if s(f, "mode") == "level" { "level" } else { "master" },
                "lights": util::arr(f, "lights").iter().filter_map(Value::as_str).filter(|x| ids.contains(x)).collect::<Vec<_>>(),
                "value": f.get("value").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0),
            })
        })
        .collect();
    let active = if presets.iter().any(|p| s(p, "id") == s(old, "active")) { s(old, "active") } else { "" };
    Ok(json!({
        "protocol": if s(l, "protocol") == "sacn" { "sacn" } else { "artnet" }, "host": s(l, "host").trim(),
        "lights": lights, "presets": presets, "faders": faders, "active": active,
    }))
}

/// `{ lighting }`: the lights, looks and faders.
async fn save_lighting(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    change(&core, |v| {
        v["lighting"] = clean(&b["lighting"], &v["lighting"])?;
        Ok(())
    })?;
    apply(&core, 0.0);
    Ok(Json(json!({ "ok": true })))
}

/// Studio: as the staff page, and `{ live: { light: [values] } | null }` to set levels live.
async fn light_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    if let Some(live) = b.get("live") {
        *core.museum.live.lock() = live.is_object().then(|| live.clone());
        apply(&core, 0.0);
    } else {
        run(&core, &b)?;
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looks_faders_and_addresses() {
        let l = json!({
            "lights": [
                { "id": "wash", "channels": "drgb", "universe": 0, "address": 1 },
                { "id": "spot", "channels": "i", "universe": 0, "address": 10 },
                { "id": "strip", "channels": "rgbxf", "universe": 1, "address": 510 },
            ],
            "presets": [{ "id": "open", "values": { "wash": [200, 255, 128, 0], "spot": [100], "strip": [10, 20, 30, 40, 50] } }],
            "faders": [
                { "id": "m", "mode": "master", "lights": ["wash", "strip"], "value": 0.5 },
                { "id": "work", "mode": "level", "lights": ["spot"], "value": 1.0 },
            ],
            "active": "open",
        });
        let d = levels(&l, None);
        // The master halves the wash's dimmer only, and the strip's colours (it has no dimmer).
        assert_eq!(&d[&0][0..4], &[100, 255, 128, 0]);
        // The level fader takes the spot to full.
        assert_eq!(d[&0][9], 255);
        // The strip runs from universe 1 channel 510 into universe 2: r g b at 510–512, x and f at 1–2.
        assert_eq!(&d[&1][509..512], &[5, 10, 15]);
        assert_eq!(&d[&2][0..2], &[0, 255]);
        // Live levels show instead of the look.
        let live = json!({ "wash": [255, 0, 0, 255] });
        assert_eq!(&levels(&l, Some(&live))[&0][0..4], &[128, 0, 0, 255]);
        // No look: dark, except the level fader, which brings a dark colour light up white.
        let mut l2 = l.clone();
        l2["active"] = json!("");
        l2["faders"][1]["lights"] = json!(["wash"]);
        assert_eq!(&levels(&l2, None)[&0][0..4], &[128, 255, 255, 255]);
        let half = blend(&HashMap::new(), &d, 0.5);
        assert_eq!(half[&0][0], 50);
    }

    #[test]
    fn saving_cleans_up() {
        let c = clean(&json!({
            "protocol": "sacn",
            "lights": [{ "id": "a", "name": "Lobby", "channels": "rgbq", "universe": 1, "address": 600 }],
            "presets": [{ "id": "p", "name": "Open", "values": { "a": [300, -5, 7.6], "gone": [1] } }],
            "faders": [{ "name": "All", "lights": ["a", "gone"], "value": 3 }],
        }), &json!({ "active": "p" })).unwrap();
        assert_eq!(c["lights"][0]["channels"], json!("rgb"));
        assert_eq!(c["lights"][0]["address"], json!(512));
        assert_eq!(c["presets"][0]["values"], json!({ "a": [255, 0, 8] }));
        assert_eq!(c["faders"][0]["lights"], json!(["a"]));
        assert_eq!(c["faders"][0]["value"], json!(1.0));
        assert_eq!(c["faders"][0]["mode"], json!("master"));
        assert_eq!(c["active"], json!("p"));
        assert!(clean(&json!({ "lights": [{ "name": "x", "channels": "zz" }] }), &json!({})).is_err());
    }
}

//! What belongs to the place rather than to the content: which installation node this computer
//! plays, its calibration (display bindings, warps, blends, colour, masks), device ports, camera
//! choices and the operator password. Content updates never overwrite site calibration.

use crate::util;
use anyhow::Result;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub struct SiteState {
    pub data_dir: PathBuf,
    pub node: Value,
    /// Site profile of the current exhibit: { exhibit, outputs: {id: partial output}, devices: {id: settings}, cameras: {layer: label} }.
    pub profile: Value,
}

impl SiteState {
    pub fn load(data_dir: &Path, node_override: Option<String>) -> Result<SiteState> {
        let path = data_dir.join("node.json");
        let mut node = util::read_json(&path).unwrap_or_else(|_| json!({}));
        let defaults = json!({
            "machine": util::random_id(10), "name": util::host_name(), "node": "pc1",
            "role": "auto", "leader": "", "clusterKey": "",
        });
        for (k, v) in defaults.as_object().unwrap() {
            if node.get(k).is_none() {
                node[k] = v.clone();
            }
        }
        if let Some(n) = node_override {
            node["node"] = json!(n);
        }
        util::write_json(&path, &node, false)?;
        Ok(SiteState { data_dir: data_dir.to_path_buf(), node, profile: json!({}) })
    }

    pub fn save_node(&self) -> Result<()> {
        util::write_json(&self.data_dir.join("node.json"), &self.node, false)
    }

    pub fn node_id(&self) -> String {
        util::s(&self.node, "node").to_string()
    }
    pub fn machine(&self) -> String {
        util::s(&self.node, "machine").to_string()
    }
    pub fn cluster_key(&self) -> String {
        util::s(&self.node, "clusterKey").to_string()
    }

    fn profile_path(&self, exhibit: &str) -> PathBuf {
        self.data_dir.join("sites").join(format!("{}.json", util::safe_file_name(exhibit)))
    }

    /// Loads the site profile for an exhibit (empty when none was saved yet).
    pub fn load_profile(&mut self, exhibit: &str) {
        self.profile = util::read_json(&self.profile_path(exhibit)).unwrap_or_else(|_| json!({}));
        self.profile["exhibit"] = json!(exhibit);
        for key in ["outputs", "devices", "cameras"] {
            if !self.profile.get(key).map(Value::is_object).unwrap_or(false) {
                self.profile[key] = json!({});
            }
        }
    }

    pub fn save_profile(&self) -> Result<()> {
        let id = util::s(&self.profile, "exhibit").to_string();
        if id.is_empty() {
            return Ok(());
        }
        util::write_json(&self.profile_path(&id), &self.profile, true)
    }

    /// Replaces the whole profile (from the leader or from Studio).
    pub fn set_profile(&mut self, profile: Value) {
        let id = util::s(&self.profile, "exhibit").to_string();
        self.profile = profile;
        if util::s(&self.profile, "exhibit").is_empty() {
            self.profile["exhibit"] = json!(id);
        }
    }

    /// Changes one output's site settings (shallow: each key given replaces that key).
    pub fn patch_output(&mut self, output: &str, patch: &Value) {
        let outputs = self.profile["outputs"].as_object_mut().unwrap();
        let entry = outputs.entry(output.to_string()).or_insert_with(|| json!({}));
        if let (Some(e), Some(p)) = (entry.as_object_mut(), patch.as_object()) {
            for (k, v) in p {
                if v.is_null() {
                    e.remove(k);
                } else {
                    e.insert(k.clone(), v.clone());
                }
            }
        }
    }
}

/// The installation as it runs here: the exhibit's installation with the site's overrides.
pub fn effective_installation(doc: &Value, profile: &Value) -> Value {
    let mut inst = doc.get("installation").cloned().unwrap_or_else(|| json!({}));
    let overrides = profile.get("outputs").and_then(Value::as_object).cloned().unwrap_or_default();
    if let Some(outputs) = inst.get_mut("outputs").and_then(Value::as_array_mut) {
        for o in outputs.iter_mut() {
            let id = util::s(o, "id").to_string();
            if let (Some(ov), Some(obj)) = (overrides.get(&id).and_then(Value::as_object), o.as_object_mut()) {
                for (k, v) in ov {
                    obj.insert(k.clone(), v.clone());
                }
            }
        }
    }
    inst
}

/// Outputs this computer plays.
pub fn outputs_for_node(inst: &Value, node: &str) -> Vec<Value> {
    let nodes = util::arr(inst, "nodes");
    let fallback = nodes.first().map(|n| util::s(n, "id").to_string()).unwrap_or_default();
    // A computer whose node id is not in the installation plays the first node's outputs.
    let node = if nodes.iter().any(|n| util::s(n, "id") == node) { node.to_string() } else { fallback };
    util::arr(inst, "outputs").iter().filter(|o| util::s(o, "node") == node || util::s(o, "node").is_empty()).cloned().collect()
}

// ---------------------------------------------------------------- operator password

const ITERATIONS: u32 = 120_000;

fn operator_path(data_dir: &Path) -> PathBuf {
    data_dir.join("operator.json")
}

pub fn operator_password_set(data_dir: &Path) -> bool {
    std::env::var("OPENEXHIBIT_OPERATOR_KEY").map(|k| !k.is_empty()).unwrap_or(false) || operator_path(data_dir).exists()
}

pub fn set_operator_password(data_dir: &Path, password: &str) -> Result<()> {
    anyhow::ensure!(password.chars().count() >= 6, "Use at least 6 characters");
    let salt = util::random_secret(16);
    let hash = derive(password, &salt, ITERATIONS);
    util::write_json(&operator_path(data_dir), &json!({ "salt": salt, "hash": hash, "iterations": ITERATIONS }), false)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(operator_path(data_dir), std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn check_operator_password(data_dir: &Path, password: &str) -> bool {
    if let Ok(key) = std::env::var("OPENEXHIBIT_OPERATOR_KEY") {
        if !key.is_empty() {
            return util::same_secret(&key, password);
        }
    }
    match util::read_json(&operator_path(data_dir)) {
        Ok(v) => {
            let iterations = v.get("iterations").and_then(Value::as_u64).unwrap_or(ITERATIONS as u64) as u32;
            util::same_secret(&derive(password, util::s(&v, "salt"), iterations), util::s(&v, "hash"))
        }
        Err(_) => false,
    }
}

fn derive(password: &str, salt: &str, iterations: u32) -> String {
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<sha2::Sha256>(password.as_bytes(), salt.as_bytes(), iterations, &mut out);
    hex::encode(out)
}

/// Shallow merge helper used by API handlers.
pub fn merge(into: &mut Map<String, Value>, from: &Value) {
    if let Some(obj) = from.as_object() {
        for (k, v) in obj {
            into.insert(k.clone(), v.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overrides_replace_output_fields() {
        let doc = json!({ "installation": { "nodes": [{"id": "pc1"}], "outputs": [{ "id": "o1", "node": "pc1", "warp": "exhibit", "name": "A" }] } });
        let profile = json!({ "outputs": { "o1": { "warp": "site" } } });
        let inst = effective_installation(&doc, &profile);
        assert_eq!(inst["outputs"][0]["warp"], "site");
        assert_eq!(inst["outputs"][0]["name"], "A");
        assert_eq!(outputs_for_node(&inst, "unknown-node").len(), 1);
    }

    #[test]
    fn operator_password_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(!operator_password_set(tmp.path()));
        set_operator_password(tmp.path(), "museum-key").unwrap();
        assert!(check_operator_password(tmp.path(), "museum-key"));
        assert!(!check_operator_password(tmp.path(), "wrong"));
    }
}

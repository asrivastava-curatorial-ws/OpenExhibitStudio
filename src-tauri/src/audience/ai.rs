//! Questions written by a local language model: Ollama (ollama.com), if it is installed and running on this
//! computer. Nothing leaves the computer. The model is asked for JSON; whatever comes back is checked and
//! turned into slides (only well-formed questions are kept). OEX_OLLAMA_URL points elsewhere (tests).

use crate::util::{arr, s};
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;

fn base() -> String {
    std::env::var("OEX_OLLAMA_URL").ok().filter(|u| u.starts_with("http://127.0.0.1") || u.starts_with("http://localhost")).unwrap_or_else(|| "http://127.0.0.1:11434".into())
}

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(3)).timeout(Duration::from_secs(300)).build().expect("http client"))
}

/// The models Ollama has, or an explanation when it cannot be reached.
pub async fn models() -> Result<Vec<String>, String> {
    let r = client().get(format!("{}/api/tags", base())).send().await.map_err(|_| "Ollama is not running on this computer. Install it from ollama.com, run “ollama pull llama3.2” once, and try again.".to_string())?;
    let v: Value = serde_json::from_slice(&r.bytes().await.map_err(|e| format!("Ollama answered oddly: {e}"))?).map_err(|e| format!("Ollama answered oddly: {e}"))?;
    let list: Vec<String> = arr(&v, "models").iter().filter_map(|m| m.get("name").and_then(Value::as_str).map(str::to_string)).collect();
    if list.is_empty() {
        return Err("Ollama has no models yet: run “ollama pull llama3.2” (or another model) once.".into());
    }
    Ok(list)
}

/// What the model is asked.
pub fn prompt(topic: &str, count: usize, kinds: &[String], level: &str, language: &str) -> String {
    let kinds = if kinds.is_empty() { vec!["choice".to_string()] } else { kinds.to_vec() };
    format!(
        "Write {count} quiz questions about: {topic}\n\
         Audience: {level}. Language: {language}.\n\
         Use these question types, mixed: {}.\n\
         Answer with JSON only, in this form:\n\
         {{\"questions\": [\n\
         {{\"type\": \"choice\", \"question\": \"…\", \"options\": [\"…\", \"…\", \"…\", \"…\"], \"answer\": 1, \"explanation\": \"…\"}},\n\
         {{\"type\": \"multi\", \"question\": \"…\", \"options\": [\"…\", \"…\", \"…\", \"…\"], \"answers\": [0, 2], \"explanation\": \"…\"}},\n\
         {{\"type\": \"type\", \"question\": \"…\", \"accepted\": [\"…\", \"…\"], \"explanation\": \"…\"}},\n\
         {{\"type\": \"number\", \"question\": \"…\", \"answer\": 42, \"tolerance\": 0, \"explanation\": \"…\"}},\n\
         {{\"type\": \"truefalse\", \"question\": \"…\", \"answer\": true, \"explanation\": \"…\"}}\n\
         ]}}\n\
         \"answer\" counts options from 0. Keep questions short and factual, options under 60 characters, \
         explanations one sentence. Do not number the questions.",
        kinds.join(", ")
    )
}

/// The first JSON object or array in a reply (models sometimes wrap it in prose or code fences).
pub fn first_json(text: &str) -> Option<Value> {
    if let Ok(v) = serde_json::from_str::<Value>(text.trim()) {
        return Some(v);
    }
    let bytes: Vec<char> = text.chars().collect();
    for (i, &c) in bytes.iter().enumerate() {
        if c != '{' && c != '[' {
            continue;
        }
        let (open, close) = if c == '{' { ('{', '}') } else { ('[', ']') };
        let (mut depth, mut in_str, mut esc) = (0i32, false, false);
        for (j, &d) in bytes.iter().enumerate().skip(i) {
            if in_str {
                if esc { esc = false } else if d == '\\' { esc = true } else if d == '"' { in_str = false }
                continue;
            }
            if d == '"' { in_str = true } else if d == open { depth += 1 } else if d == close {
                depth -= 1;
                if depth == 0 {
                    let chunk: String = bytes[i..=j].iter().collect();
                    if let Ok(v) = serde_json::from_str::<Value>(&chunk) {
                        return Some(v);
                    }
                    break;
                }
            }
        }
    }
    None
}

/// Slides from the model's questions (badly formed ones are left out).
pub fn to_slides(v: &Value, seconds: f64) -> Vec<Value> {
    let list = if v.is_array() { v.as_array().cloned().unwrap_or_default() } else { arr(v, "questions").to_vec() };
    let text = |x: &Value| x.as_str().map(|t| t.trim().chars().take(200).collect::<String>()).filter(|t| !t.is_empty());
    let mut out = vec![];
    for (i, q) in list.iter().enumerate() {
        let Some(title) = q.get("question").or_else(|| q.get("title")).and_then(text) else { continue };
        let explanation = q.get("explanation").and_then(text).unwrap_or_default();
        let id = format!("ai{}{}", crate::util::random_id(4), i);
        let options: Vec<String> = arr(q, "options").iter().filter_map(text).take(6).collect();
        let base = |kind: &str| json!({ "id": id, "type": kind, "title": title, "seconds": seconds, "points": 1000, "explanation": explanation });
        let slide = match s(q, "type") {
            "multi" if options.len() >= 2 => {
                let right: Vec<usize> = arr(q, "answers").iter().filter_map(|a| a.as_u64().map(|x| x as usize)).filter(|&a| a < options.len()).collect();
                if right.is_empty() { continue }
                let mut sl = base("multi");
                sl["options"] = json!(options.iter().enumerate().map(|(j, o)| json!({ "text": o, "correct": right.contains(&j) })).collect::<Vec<_>>());
                sl
            }
            "type" => {
                let accepted: Vec<String> = arr(q, "accepted").iter().filter_map(text).take(6).collect();
                if accepted.is_empty() { continue }
                let mut sl = base("type");
                sl["accepted"] = json!(accepted);
                sl
            }
            "number" => {
                let Some(answer) = q.get("answer").and_then(Value::as_f64) else { continue };
                let mut sl = base("number");
                sl["answer"] = json!(answer);
                sl["tolerance"] = json!(q.get("tolerance").and_then(Value::as_f64).unwrap_or(0.0).abs());
                sl
            }
            "truefalse" | "true-false" | "boolean" => {
                let Some(answer) = q.get("answer").and_then(|a| a.as_bool().or_else(|| a.as_str().map(|t| t.eq_ignore_ascii_case("true")))) else { continue };
                let mut sl = base("choice");
                sl["options"] = json!([{ "text": "True", "correct": answer }, { "text": "False", "correct": !answer }]);
                sl
            }
            _ if options.len() >= 2 => {
                let Some(answer) = q.get("answer").and_then(Value::as_u64).map(|a| a as usize).filter(|&a| a < options.len()) else { continue };
                let mut sl = base("choice");
                sl["options"] = json!(options.iter().enumerate().map(|(j, o)| json!({ "text": o, "correct": j == answer })).collect::<Vec<_>>());
                sl
            }
            _ => continue,
        };
        out.push(slide);
    }
    out
}

/// Asks the model for questions about a topic; slides, or why not.
pub async fn generate(b: &Value) -> Result<Value, String> {
    let topic: String = s(b, "topic").trim().chars().take(400).collect();
    if topic.len() < 3 {
        return Err("Say what the questions are about".into());
    }
    let count = b.get("count").and_then(Value::as_u64).unwrap_or(5).clamp(1, 20) as usize;
    let kinds: Vec<String> = arr(b, "kinds").iter().filter_map(Value::as_str).map(str::to_string).collect();
    let models = models().await?;
    let model = Some(s(b, "model").to_string()).filter(|m| models.contains(m)).unwrap_or_else(|| models[0].clone());
    let body = json!({ "model": model, "prompt": prompt(&topic, count, &kinds, s(b, "level").trim().is_empty().then_some("visitors of a science museum, aged 12 and up").unwrap_or(s(b, "level")), Some(s(b, "language")).filter(|l| !l.is_empty()).unwrap_or("English")), "stream": false, "format": "json", "options": { "temperature": 0.4 } });
    let r = client().post(format!("{}/api/generate", base())).header("content-type", "application/json").body(body.to_string()).send().await.map_err(|e| format!("Ollama did not answer: {e}"))?;
    if !r.status().is_success() {
        return Err(format!("Ollama said {}", r.status()));
    }
    let v: Value = serde_json::from_slice(&r.bytes().await.map_err(|e| format!("Ollama answered oddly: {e}"))?).map_err(|e| format!("Ollama answered oddly: {e}"))?;
    let reply = s(&v, "response");
    let parsed = first_json(reply).ok_or("The model's answer had no questions in it; try again or try another model")?;
    let slides = to_slides(&parsed, b.get("seconds").and_then(Value::as_f64).unwrap_or(20.0));
    if slides.is_empty() {
        return Err("The model's questions could not be used; try again or try another model".into());
    }
    Ok(json!({ "model": model, "slides": slides }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_questions_from_a_chatty_reply() {
        let reply = "Sure! Here they are:\n```json\n{\"questions\": [\n{\"type\": \"choice\", \"question\": \"Which planet is largest?\", \"options\": [\"Mars\", \"Jupiter\", \"Venus\"], \"answer\": 1, \"explanation\": \"Jupiter is the largest.\"},\n{\"type\": \"truefalse\", \"question\": \"Water boils at 100 °C at sea level.\", \"answer\": \"true\"},\n{\"type\": \"multi\", \"question\": \"Which are metals?\", \"options\": [\"Iron\", \"Glass\", \"Copper\"], \"answers\": [0, 2]},\n{\"type\": \"number\", \"question\": \"Legs on a spider?\", \"answer\": 8},\n{\"type\": \"type\", \"question\": \"Gas we breathe out?\", \"accepted\": [\"carbon dioxide\", \"CO2\"]},\n{\"type\": \"choice\", \"question\": \"Broken\", \"options\": [\"a\"], \"answer\": 3}\n]}\n```\nEnjoy!";
        let v = first_json(reply).unwrap();
        let slides = to_slides(&v, 15.0);
        assert_eq!(slides.len(), 5);
        assert_eq!(slides[0]["type"], "choice");
        assert_eq!(slides[0]["options"][1]["correct"], true);
        assert_eq!(slides[0]["seconds"], 15.0);
        assert_eq!(slides[1]["options"][0]["text"], "True");
        assert_eq!(slides[1]["options"][0]["correct"], true);
        assert_eq!(slides[2]["options"][2]["correct"], true);
        assert_eq!(slides[3]["answer"], 8.0);
        assert_eq!(slides[4]["accepted"][1], "CO2");
        assert!(prompt("volcanoes", 5, &[], "children", "Hindi").contains("Language: Hindi"));
    }
}

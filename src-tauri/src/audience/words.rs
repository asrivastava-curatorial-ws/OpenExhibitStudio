//! Keeping a live session friendly: names, words, ideas and questions with offensive words are masked
//! (“f***”) or refused, as the deck's settings say ("profanity": "off" | "mask" | "hide"; mask by
//! default). The built-in list covers common English and Hindi (in Latin letters) swear words and slurs;
//! a deck adds its own ("blocked"). Words are compared after lower-casing, undoing look-alike letters
//! (0→o, 1→i, 3→e, 4→a, 5→s, 7→t, @→a, $→s, !→i) and squeezing repeated letters, whole words only (so
//! place names and everyday words that contain one are left alone), except a few roots that are never
//! innocent inside a word.

use crate::util::{arr, s};
use serde_json::Value;

/// The list, ROT13-encoded so the source does not spell the words out.
const LIST: &[&str] = &[
    "shpx", "fuvg", "phag", "ovgpu", "onfgneq", "qvpx", "pbpx", "chffl", "nffubyr", "nefrubyr", "jnaxre", "gjng", "obyybpxf", "fyhg", "juber", "cvff",
    "cevpx", "qbhpur", "qvpxurnq", "wrexbss", "avttre", "avttn", "snttbg", "snt", "ergneq", "fcnfgvp", "puvax", "cnxv", "xvxr", "fcvp", "genaal", "qlxr",
    "puhgvln", "znqnepubq", "orurapubq", "ourapubq", "oubfqvxr", "oubfqv", "tnnaqh", "tnaqh", "enaqv", "unenzv", "xnzvan", "ynhqn", "yniqn", "yhaq",
];

/// Roots that count wherever they appear in a word.
const ROOTS: &[&str] = &["shpx", "avttre", "znqnepubq", "orurapubq", "ourapubq"];

fn rot13(w: &str) -> String {
    w.chars()
        .map(|c| match c {
            'a'..='m' | 'A'..='M' => (c as u8 + 13) as char,
            'n'..='z' | 'N'..='Z' => (c as u8 - 13) as char,
            _ => c,
        })
        .collect()
}

/// Lower case, look-alike letters undone, repeated letters squeezed ("fuuuck" → "fuck"); letters only.
pub fn squeeze(w: &str) -> String {
    let mut out = String::new();
    let mut last = '\0';
    for c in w.chars().flat_map(char::to_lowercase) {
        let c = match c {
            '0' => 'o',
            '1' | '!' | '|' => 'i',
            '3' => 'e',
            '4' | '@' => 'a',
            '5' | '$' => 's',
            '7' => 't',
            _ => c,
        };
        if !c.is_alphabetic() || c == last {
            continue;
        }
        last = c;
        out.push(c);
    }
    out
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mode {
    Off,
    Mask,
    Hide,
}

pub fn mode(settings: &Value) -> Mode {
    match s(settings, "profanity") {
        "off" => Mode::Off,
        "hide" => Mode::Hide,
        _ => Mode::Mask,
    }
}

/// Whether a word (as typed) is offensive, with the deck's own blocked words.
pub fn bad_word(word: &str, extra: &[String]) -> bool {
    let w = squeeze(word);
    if w.len() < 3 {
        return false;
    }
    let list = || LIST.iter().map(|x| squeeze(&rot13(x)));
    list().any(|b| b == w)
        || ROOTS.iter().map(|x| squeeze(&rot13(x))).any(|b| w.contains(&b))
        || extra.iter().map(|x| squeeze(x)).any(|b| !b.is_empty() && b == w)
}

fn extra_words(settings: &Value) -> Vec<String> {
    arr(settings, "blocked").iter().filter_map(Value::as_str).map(str::to_string).collect()
}

/// Splits text into words and the bits between them (kept as they are). Look-alike signs count as letters
/// inside a word, not at its end ("sh!t" is a word, "wow!" a word and a mark).
fn pieces(text: &str) -> Vec<(bool, String)> {
    let cs: Vec<char> = text.chars().collect();
    let mut out: Vec<(bool, String)> = vec![];
    for (i, &c) in cs.iter().enumerate() {
        let sign = matches!(c, '@' | '$' | '!' | '|' | '*');
        let inside = cs.get(i + 1).is_some_and(|n| n.is_alphanumeric() || matches!(n, '@' | '$' | '!' | '|' | '*') && cs.get(i + 2).is_some_and(|m| m.is_alphanumeric()));
        let word = c.is_alphanumeric() || (sign && inside);
        match out.last_mut() {
            Some((w, s)) if *w == word => s.push(c),
            _ => out.push((word, c.to_string())),
        }
    }
    out
}

/// Whether text has an offensive word in it.
pub fn offensive(settings: &Value, text: &str) -> bool {
    let extra = extra_words(settings);
    pieces(text).iter().any(|(w, p)| *w && bad_word(p, &extra))
}

/// Text as the deck allows it: unchanged, with offensive words masked, or refused.
pub fn screen(settings: &Value, text: &str) -> Result<String, String> {
    let m = mode(settings);
    if m == Mode::Off {
        return Ok(text.to_string());
    }
    let extra = extra_words(settings);
    let mut found = false;
    let out: String = pieces(text)
        .into_iter()
        .map(|(w, p)| {
            if w && bad_word(&p, &extra) {
                found = true;
                let mut cs = p.chars();
                let first = cs.next().unwrap_or('*');
                format!("{first}{}", "*".repeat(cs.count()))
            } else {
                p
            }
        })
        .collect();
    if found && m == Mode::Hide {
        return Err("Please keep it friendly".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn masks_hides_and_leaves_ordinary_words_alone() {
        let mask = json!({});
        let hide = json!({ "profanity": "hide" });
        let off = json!({ "profanity": "off" });
        let bad = rot13("fuvg");
        assert_eq!(screen(&mask, &format!("what a {bad} day")).unwrap(), format!("what a {} day", "s***"));
        assert!(screen(&hide, &format!("what a {bad} day")).is_err());
        assert_eq!(screen(&off, &format!("what a {bad} day")).unwrap(), format!("what a {bad} day"));
        // Look-alike letters and stretched words are caught; words that only contain one are not.
        assert!(offensive(&mask, &rot13("SHHHPXvat")));
        assert!(offensive(&mask, "5h1t"));
        assert!(!offensive(&mask, "Scunthorpe"));
        assert!(!offensive(&mask, "shiitake mushrooms"));
        assert!(!offensive(&mask, "assessment class"));
        assert!(offensive(&mask, &format!("{}!!", rot13("fu!g"))));
        // A deck's own words.
        let own = json!({ "blocked": ["Broccoli"] });
        assert!(offensive(&own, "I hate BROCCOLI"));
        assert_eq!(screen(&own, "broccoli!").unwrap(), "b*******!");
    }
}

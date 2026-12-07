//! One live audience session: slides, participants, answers, scoring and the three views
//! (presenter, board, phone). Everything here is plain state; mod.rs adds I/O and timing.

use crate::util::{self, arr, f, s};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};

#[derive(Clone, Debug, PartialEq)]
pub enum Phase {
    Lobby,
    Open,
    Closed,
    Reveal,
    Leaderboard,
    End,
}

impl Phase {
    pub fn name(&self) -> &'static str {
        match self {
            Phase::Lobby => "lobby",
            Phase::Open => "open",
            Phase::Closed => "closed",
            Phase::Reveal => "reveal",
            Phase::Leaderboard => "leaderboard",
            Phase::End => "end",
        }
    }
    pub fn parse(s: &str) -> Phase {
        match s {
            "open" => Phase::Open,
            "closed" => Phase::Closed,
            "reveal" => Phase::Reveal,
            "leaderboard" => Phase::Leaderboard,
            "end" => Phase::End,
            _ => Phase::Lobby,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Participant {
    pub id: String,
    pub key: String,
    pub name: String,
    pub team: String,
    pub avatar: String,
    pub joined: u64,
    pub score: f64,
    /// Self-paced: own slide index.
    pub index: usize,
    pub last_react: f64,
    /// Self-paced: show-clock ms when this person's current question opened.
    pub opened: f64,
    pub online: bool,
}

#[derive(Clone, Debug)]
pub struct Answer {
    pub pid: String,
    pub slide: String,
    pub payload: Value,
    pub correct: Option<bool>,
    pub points: f64,
    /// Milliseconds after the question opened.
    pub ms: f64,
}

#[derive(Clone, Debug)]
pub struct Idea {
    pub id: String,
    pub slide: String,
    pub pid: String,
    pub text: String,
    pub votes: Vec<String>,
    pub hidden: bool,
}

#[derive(Clone, Debug)]
pub struct Question {
    pub id: String,
    pub pid: String,
    pub name: String,
    pub text: String,
    pub votes: Vec<String>,
    pub approved: bool,
    pub answered: bool,
    pub hidden: bool,
    pub at: u64,
}

pub struct Room {
    pub code: String,
    pub deck: Value,
    pub slides: Vec<Value>,
    pub settings: Value,
    pub index: usize,
    pub phase: Phase,
    /// Show-clock ms when the current question opened; deadline (0 = untimed).
    pub opened: f64,
    pub deadline: f64,
    pub paused_left: Option<f64>,
    pub locked: bool,
    pub participants: Vec<Participant>,
    pub answers: Vec<Answer>,
    pub ideas: Vec<Idea>,
    pub questions: Vec<Question>,
    /// Spinner results by slide id, and the current spin (show-clock ms, winner).
    pub spins: BTreeMap<String, Vec<String>>,
    pub spin: Option<(f64, String)>,
    pub reactions: Vec<(f64, String)>,
    pub rev: u64,
    pub started: u64,
    /// Score before the current question, to show rank changes.
    pub prev_scores: HashMap<String, f64>,
    pub assets: HashMap<String, String>,
}

pub const AVATARS: &[&str] = &["🦁", "🐯", "🐼", "🦊", "🐨", "🐸", "🐙", "🦉", "🐝", "🦋", "🐢", "🐬", "🦜", "🐘", "🦒", "🐧", "🦀", "🐳", "🐞", "🦚"];

impl Room {
    pub fn new(code: String, deck: Value, assets: HashMap<String, String>) -> Room {
        let slides = arr(&deck, "slides").to_vec();
        let settings = deck.get("settings").cloned().unwrap_or_else(|| json!({}));
        Room {
            code, deck, slides, settings, index: 0, phase: Phase::Lobby, opened: 0.0, deadline: 0.0, paused_left: None,
            locked: false, participants: vec![], answers: vec![], ideas: vec![], questions: vec![], spins: BTreeMap::new(),
            spin: None, reactions: vec![], rev: 1, started: util::unix_ms(), prev_scores: HashMap::new(), assets,
        }
    }

    pub fn self_paced(&self) -> bool {
        util::b(&self.settings, "selfPaced", false)
    }

    pub fn slide(&self) -> Option<&Value> {
        self.slides.get(self.index)
    }

    pub fn kind(slide: &Value) -> &str {
        s(slide, "type")
    }

    /// Questions with a right answer.
    pub fn scored(slide: &Value) -> bool {
        matches!(Room::kind(slide), "choice" | "multi" | "image-choice" | "type" | "number" | "order" | "match" | "categorise" | "pin")
    }

    /// Slides that collect anything from phones.
    pub fn interactive(slide: &Value) -> bool {
        Room::scored(slide) || matches!(Room::kind(slide), "poll" | "wordcloud" | "scale" | "ranking" | "ideas" | "qa")
    }

    pub fn touch(&mut self) {
        self.rev += 1;
    }

    // ------------------------------------------------------------ participants

    pub fn join(&mut self, name: &str, team: &str, avatar: &str) -> Result<Participant, String> {
        if self.locked {
            return Err("Joining is closed for this session.".into());
        }
        let anonymous = util::b(&self.settings, "anonymous", false);
        let mut name: String = name.trim().chars().filter(|c| !c.is_control()).take(24).collect();
        if anonymous || name.is_empty() {
            name = format!("Guest {}", self.participants.len() + 1);
        }
        if self.participants.iter().any(|p| p.name.eq_ignore_ascii_case(&name)) {
            name = format!("{} {}", name, self.participants.len() + 1);
        }
        let teams: Vec<String> = arr(&self.settings, "teams").iter().filter_map(|t| t.as_str().map(str::to_string)).collect();
        let team = if teams.is_empty() {
            String::new()
        } else if teams.iter().any(|t| t == team) {
            team.to_string()
        } else {
            // Fill the smallest team.
            teams.iter().min_by_key(|t| self.participants.iter().filter(|p| &p.team == *t).count()).cloned().unwrap_or_default()
        };
        let avatar = if AVATARS.contains(&avatar) { avatar.to_string() } else { AVATARS[self.participants.len() % AVATARS.len()].to_string() };
        let p = Participant { id: util::random_id(10), key: util::random_secret(12), name, team, avatar, joined: util::unix_ms(), score: 0.0, index: 0, last_react: 0.0, opened: 0.0, online: true };
        self.participants.push(p.clone());
        self.touch();
        Ok(p)
    }

    pub fn participant(&self, id: &str, key: &str) -> Option<&Participant> {
        self.participants.iter().find(|p| p.id == id && util::same_secret(&p.key, key))
    }

    // ------------------------------------------------------------ flow

    /// Opens slide `i` at show time `now`.
    pub fn open(&mut self, i: usize, now: f64) {
        self.index = i.min(self.slides.len().saturating_sub(1));
        self.phase = Phase::Open;
        self.opened = now;
        self.paused_left = None;
        self.spin = None;
        self.prev_scores = self.participants.iter().map(|p| (p.id.clone(), p.score)).collect();
        let secs = self.slide().map(|sl| f(sl, "seconds", 0.0)).unwrap_or(0.0);
        self.deadline = if secs > 0.0 { now + secs * 1000.0 } else { 0.0 };
        self.touch();
    }

    /// The presenter's single "next" button: does the next sensible step.
    pub fn next(&mut self, now: f64) -> &'static str {
        if self.slides.is_empty() {
            return "empty";
        }
        let Some(slide) = self.slide().cloned() else { return "empty" };
        let leaderboard_each = s(&self.settings, "leaderboard") == "each";
        let any_scored = self.slides.iter().any(Room::scored);
        match self.phase {
            Phase::Lobby => {
                self.open(0, now);
                "open"
            }
            Phase::Open | Phase::Closed if Room::interactive(&slide) && !matches!(Room::kind(&slide), "qa") => {
                self.reveal();
                "reveal"
            }
            Phase::Reveal if Room::scored(&slide) && leaderboard_each => {
                self.phase = Phase::Leaderboard;
                self.touch();
                "leaderboard"
            }
            _ => {
                if self.index + 1 < self.slides.len() {
                    self.open(self.index + 1, now);
                    "open"
                } else {
                    let _ = any_scored;
                    self.phase = Phase::End;
                    self.deadline = 0.0;
                    self.touch();
                    "end"
                }
            }
        }
    }

    pub fn back(&mut self, now: f64) {
        if self.phase == Phase::End {
            self.phase = Phase::Reveal;
        } else if self.index > 0 {
            self.index -= 1;
            // Earlier slides are shown with their results, not reopened.
            self.phase = if Room::interactive(&self.slides[self.index]) { Phase::Reveal } else { Phase::Open };
            self.opened = now;
            self.deadline = 0.0;
        }
        self.touch();
    }

    pub fn close(&mut self) {
        if self.phase == Phase::Open {
            self.phase = Phase::Closed;
            self.deadline = 0.0;
            self.paused_left = None;
            self.touch();
        }
    }

    pub fn reveal(&mut self) {
        self.phase = Phase::Reveal;
        self.deadline = 0.0;
        self.paused_left = None;
        self.touch();
    }

    pub fn pause(&mut self, now: f64) {
        match self.paused_left {
            Some(left) => {
                self.deadline = now + left;
                self.paused_left = None;
            }
            None if self.deadline > 0.0 => {
                self.paused_left = Some((self.deadline - now).max(0.0));
                self.deadline = 0.0;
            }
            None => {}
        }
        self.touch();
    }

    pub fn extend(&mut self, secs: f64, now: f64) {
        if let Some(left) = self.paused_left.as_mut() {
            *left += secs * 1000.0;
        } else if self.deadline > 0.0 {
            self.deadline += secs * 1000.0;
        } else if self.phase == Phase::Open {
            self.deadline = now + secs * 1000.0;
        }
        self.touch();
    }

    /// Closes timed questions whose time is up, or when everyone has answered.
    pub fn tick(&mut self, now: f64) -> bool {
        if self.self_paced() || self.phase != Phase::Open {
            return false;
        }
        let Some(slide) = self.slide() else { return false };
        // Timed polls, clouds and brainstorms close when time is up; quizzes also when everyone answered.
        if !Room::interactive(slide) || Room::kind(slide) == "qa" {
            return false;
        }
        let time_up = self.deadline > 0.0 && now >= self.deadline;
        let id = s(slide, "id").to_string();
        let online: Vec<&Participant> = self.participants.iter().filter(|p| p.online).collect();
        let all = Room::scored(slide) && !online.is_empty() && online.iter().all(|p| self.answers.iter().any(|a| a.pid == p.id && a.slide == id));
        if time_up || all {
            self.close();
            return true;
        }
        false
    }

    // ------------------------------------------------------------ answers

    /// Records an answer; returns an error message for the phone when refused.
    pub fn answer(&mut self, pid: &str, payload: &Value, now: f64) -> Result<(), String> {
        let pindex = self.participants.iter().position(|p| p.id == pid).ok_or("Join first")?;
        let slide_index = if self.self_paced() { self.participants[pindex].index } else { self.index };
        let slide = self.slides.get(slide_index).cloned().ok_or("No question")?;
        let sid = s(&slide, "id").to_string();
        if !self.self_paced() && self.phase != Phase::Open {
            return Err("This question is closed.".into());
        }
        let kind = Room::kind(&slide).to_string();
        match kind.as_str() {
            "wordcloud" => {
                let limit = f(&slide, "limit", 3.0).max(1.0) as usize;
                let word: String = s(payload, "text").trim().chars().take(40).collect();
                if word.is_empty() {
                    return Err("Type a word".into());
                }
                let mine = self.answers.iter().filter(|a| a.pid == pid && a.slide == sid).count();
                if mine >= limit {
                    return Err(format!("You can send {limit} words"));
                }
                self.answers.push(Answer { pid: pid.into(), slide: sid, payload: json!({ "text": word }), correct: None, points: 0.0, ms: now - self.opened });
            }
            "ideas" => {
                let limit = f(&slide, "limit", 3.0).max(1.0) as usize;
                let text: String = s(payload, "text").trim().chars().take(280).collect();
                if text.is_empty() {
                    return Err("Write your idea".into());
                }
                if self.ideas.iter().filter(|i| i.pid == pid && i.slide == sid).count() >= limit {
                    return Err(format!("You can share {limit} ideas"));
                }
                self.ideas.push(Idea { id: util::random_id(8), slide: sid, pid: pid.into(), text, votes: vec![], hidden: false });
            }
            "content" | "spinner" | "qa" => return Err("Nothing to answer here".into()),
            _ => {
                if self.answers.iter().any(|a| a.pid == pid && a.slide == sid) {
                    return Err("You already answered".into());
                }
                let opened = if self.self_paced() { self.participants[pindex].opened.max(self.opened) } else { self.opened };
                let ms = (now - opened).max(0.0);
                let correct = if Room::scored(&slide) { Some(check(&slide, payload)) } else { None };
                let mut points = 0.0;
                if correct == Some(true) {
                    let full = f(&slide, "points", 1000.0);
                    let secs = f(&slide, "seconds", 0.0);
                    points = if util::b(&self.settings, "speedBonus", true) && secs > 0.0 { (full * (1.0 - 0.5 * (ms / (secs * 1000.0)).clamp(0.0, 1.0))).round() } else { full };
                }
                self.participants[pindex].score += points;
                self.answers.push(Answer { pid: pid.into(), slide: sid, payload: payload.clone(), correct, points, ms });
            }
        }
        self.touch();
        Ok(())
    }

    /// Self-paced: move a participant to their next slide.
    pub fn advance(&mut self, pid: &str, now: f64) {
        if let Some(p) = self.participants.iter_mut().find(|p| p.id == pid) {
            if p.index + 1 <= self.slides.len() {
                p.index += 1;
            }
            p.opened = now;
        }
        self.touch();
    }

    pub fn vote_idea(&mut self, pid: &str, idea: &str) -> Result<(), String> {
        let i = self.ideas.iter_mut().find(|i| i.id == idea && !i.hidden).ok_or("Idea not found")?;
        if i.pid == pid {
            return Err("You cannot vote for your own idea".into());
        }
        if let Some(pos) = i.votes.iter().position(|v| v == pid) {
            i.votes.remove(pos);
        } else {
            i.votes.push(pid.into());
        }
        self.touch();
        Ok(())
    }

    pub fn ask(&mut self, pid: &str, text: &str) -> Result<(), String> {
        if !util::b(&self.settings, "qa", true) {
            return Err("Questions are switched off".into());
        }
        let text: String = text.trim().chars().take(280).collect();
        if text.len() < 2 {
            return Err("Write your question".into());
        }
        let name = self.participants.iter().find(|p| p.id == pid).map(|p| p.name.clone()).unwrap_or_default();
        if self.questions.iter().filter(|q| q.pid == pid && util::unix_ms() - q.at < 20_000).count() >= 3 {
            return Err("Please wait a moment before asking again".into());
        }
        // Questions appear on the board once the presenter approves them (unless moderation is off).
        let approved = !util::b(&self.settings, "moderate", true);
        self.questions.push(Question { id: util::random_id(8), pid: pid.into(), name, text, votes: vec![], approved, answered: false, hidden: false, at: util::unix_ms() });
        self.touch();
        Ok(())
    }

    pub fn upvote(&mut self, pid: &str, qid: &str) -> Result<(), String> {
        let q = self.questions.iter_mut().find(|q| q.id == qid && q.approved && !q.hidden).ok_or("Question not found")?;
        if let Some(pos) = q.votes.iter().position(|v| v == pid) {
            q.votes.remove(pos);
        } else {
            q.votes.push(pid.into());
        }
        self.touch();
        Ok(())
    }

    pub fn react(&mut self, pid: &str, emoji: &str, now: f64) -> bool {
        const ALLOWED: &[&str] = &["👍", "❤️", "😂", "😮", "👏", "🎉", "🤔", "🔥"];
        if !util::b(&self.settings, "reactions", true) || !ALLOWED.contains(&emoji) {
            return false;
        }
        let Some(p) = self.participants.iter_mut().find(|p| p.id == pid) else { return false };
        if now - p.last_react < 400.0 {
            return false;
        }
        p.last_react = now;
        self.reactions.push((now, emoji.into()));
        let excess = self.reactions.len().saturating_sub(60);
        self.reactions.drain(0..excess);
        true
    }

    pub fn spin(&mut self, now: f64) -> Option<String> {
        let slide = self.slide()?.clone();
        let sid = s(&slide, "id").to_string();
        let mut entries: Vec<String> = arr(&slide, "entries").iter().filter_map(|e| e.as_str().map(str::to_string)).filter(|e| !e.trim().is_empty()).collect();
        if entries.is_empty() {
            entries = self.participants.iter().map(|p| p.name.clone()).collect();
        }
        if util::b(&slide, "removeWinner", false) {
            let won = self.spins.get(&sid).cloned().unwrap_or_default();
            entries.retain(|e| !won.contains(e));
        }
        if entries.is_empty() {
            return None;
        }
        use rand::Rng;
        let winner = entries[rand::thread_rng().gen_range(0..entries.len())].clone();
        self.spin = Some((now, winner.clone()));
        self.spins.entry(sid).or_default().push(winner.clone());
        self.touch();
        Some(winner)
    }

    // ------------------------------------------------------------ results

    pub fn ranked(&self) -> Vec<(usize, &Participant)> {
        let mut list: Vec<&Participant> = self.participants.iter().collect();
        list.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.joined.cmp(&b.joined)));
        let mut out = Vec::new();
        let mut rank = 0;
        let mut last = f64::NAN;
        for (i, p) in list.into_iter().enumerate() {
            if p.score != last {
                rank = i + 1;
                last = p.score;
            }
            out.push((rank, p));
        }
        out
    }

    pub fn leaderboard(&self, limit: usize) -> Value {
        let rows: Vec<Value> = self
            .ranked()
            .into_iter()
            .take(limit)
            .map(|(rank, p)| json!({ "rank": rank, "name": p.name, "team": p.team, "avatar": p.avatar, "score": p.score, "gain": p.score - self.prev_scores.get(&p.id).copied().unwrap_or(p.score) }))
            .collect();
        let mut teams: BTreeMap<String, (f64, usize)> = BTreeMap::new();
        for p in &self.participants {
            if !p.team.is_empty() {
                let e = teams.entry(p.team.clone()).or_default();
                e.0 += p.score;
                e.1 += 1;
            }
        }
        let average = s(&self.settings, "teamScore") == "average";
        let mut team_rows: Vec<(String, f64, usize)> = teams.into_iter().map(|(t, (sum, n))| (t, if average && n > 0 { (sum / n as f64).round() } else { sum }, n)).collect();
        team_rows.sort_by(|a, b| b.1.total_cmp(&a.1));
        json!({ "people": rows, "teams": team_rows.iter().map(|(t, sc, n)| json!({ "team": t, "score": sc, "members": n })).collect::<Vec<_>>() })
    }

    /// Aggregated results of one slide (what the board shows).
    pub fn results(&self, slide: &Value, with_answer: bool) -> Value {
        let sid = s(slide, "id");
        let answers: Vec<&Answer> = self.answers.iter().filter(|a| a.slide == sid).collect();
        let n_options = arr(slide, "options").len();
        let mut r = json!({ "answered": answers.iter().map(|a| a.pid.as_str()).collect::<std::collections::HashSet<_>>().len(), "participants": self.participants.len() });
        match Room::kind(slide) {
            "choice" | "image-choice" | "poll" => {
                let mut counts = vec![0u32; n_options];
                for a in &answers {
                    if let Some(i) = a.payload.get("option").and_then(Value::as_u64) {
                        if let Some(c) = counts.get_mut(i as usize) {
                            *c += 1;
                        }
                    }
                }
                r["counts"] = json!(counts);
            }
            "multi" => {
                let mut counts = vec![0u32; n_options];
                for a in &answers {
                    for i in arr(&a.payload, "options").iter().filter_map(Value::as_u64) {
                        if let Some(c) = counts.get_mut(i as usize) {
                            *c += 1;
                        }
                    }
                }
                r["counts"] = json!(counts);
            }
            "wordcloud" | "type" => {
                let mut words: HashMap<String, (String, u32)> = HashMap::new();
                for a in &answers {
                    let t = s(&a.payload, "text").trim().to_string();
                    if t.is_empty() {
                        continue;
                    }
                    let e = words.entry(normalise(&t)).or_insert((t.clone(), 0));
                    e.1 += 1;
                }
                let mut list: Vec<(String, u32)> = words.into_values().collect();
                list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
                list.truncate(80);
                r["words"] = json!(list);
            }
            "number" => {
                let values: Vec<f64> = answers.iter().filter_map(|a| a.payload.get("value").and_then(Value::as_f64)).collect();
                r["values"] = json!(values);
                if !values.is_empty() {
                    r["average"] = json!(values.iter().sum::<f64>() / values.len() as f64);
                }
            }
            "scale" => {
                let statements = arr(slide, "statements").len().max(1);
                let max = f(slide, "max", 5.0).max(2.0) as usize;
                let mut hist = vec![vec![0u32; max]; statements];
                let mut sums = vec![(0.0, 0u32); statements];
                for a in &answers {
                    for (i, v) in arr(&a.payload, "ratings").iter().enumerate().take(statements) {
                        if let Some(x) = v.as_u64() {
                            if x >= 1 && (x as usize) <= max {
                                hist[i][x as usize - 1] += 1;
                                sums[i].0 += x as f64;
                                sums[i].1 += 1;
                            }
                        }
                    }
                }
                r["hist"] = json!(hist);
                r["averages"] = json!(sums.iter().map(|(sum, n)| if *n > 0 { (sum / *n as f64 * 10.0).round() / 10.0 } else { 0.0 }).collect::<Vec<_>>());
            }
            "ranking" => {
                // Borda count: first place gets n-1 points.
                let mut scores = vec![0u32; n_options];
                for a in &answers {
                    let order: Vec<usize> = arr(&a.payload, "order").iter().filter_map(|v| v.as_u64().map(|x| x as usize)).collect();
                    for (pos, &opt) in order.iter().enumerate() {
                        if opt < n_options {
                            scores[opt] += (n_options - 1 - pos.min(n_options - 1)) as u32;
                        }
                    }
                }
                r["scores"] = json!(scores);
            }
            "order" | "match" | "categorise" => {
                r["correctCount"] = json!(answers.iter().filter(|a| a.correct == Some(true)).count());
            }
            "pin" => {
                r["pins"] = json!(answers.iter().filter_map(|a| Some(json!([a.payload.get("x")?.as_f64()?, a.payload.get("y")?.as_f64()?]))).take(500).collect::<Vec<_>>());
            }
            "ideas" => {
                let mut ideas: Vec<&Idea> = self.ideas.iter().filter(|i| i.slide == sid && !i.hidden).collect();
                ideas.sort_by(|a, b| b.votes.len().cmp(&a.votes.len()));
                r["ideas"] = json!(ideas.iter().take(60).map(|i| json!({ "id": i.id, "text": i.text, "votes": i.votes.len() })).collect::<Vec<_>>());
                r["answered"] = json!(self.ideas.iter().filter(|i| i.slide == sid).map(|i| i.pid.as_str()).collect::<std::collections::HashSet<_>>().len());
            }
            _ => {}
        }
        if with_answer && Room::scored(slide) {
            r["correct"] = correct_answer(slide);
            r["correctCount"] = json!(answers.iter().filter(|a| a.correct == Some(true)).count());
        }
        r
    }

    pub fn qa(&self, all: bool) -> Value {
        let mut list: Vec<&Question> = self.questions.iter().filter(|q| all || (q.approved && !q.hidden)).collect();
        list.sort_by(|a, b| a.answered.cmp(&b.answered).then(b.votes.len().cmp(&a.votes.len())).then(a.at.cmp(&b.at)));
        Value::Array(list.iter().take(if all { 500 } else { 30 }).map(|q| json!({ "id": q.id, "text": q.text, "name": q.name, "votes": q.votes.len(), "approved": q.approved, "answered": q.answered, "hidden": q.hidden })).collect())
    }

    // ------------------------------------------------------------ views

    /// A slide as phones and the board see it: no correct answers, media as URLs.
    pub fn public_slide(&self, slide: &Value) -> Value {
        let mut v = json!({});
        for key in ["id", "type", "title", "body", "seconds", "points", "max", "labels", "statements", "limit", "voting", "layout", "live"] {
            if let Some(x) = slide.get(key) {
                v[key] = x.clone();
            }
        }
        if let Some(img) = slide.get("image").and_then(Value::as_str).filter(|i| !i.is_empty()) {
            v["image"] = json!(format!("/aud/asset/{img}"));
        }
        v["options"] = Value::Array(arr(slide, "options").iter().map(|o| {
            let mut x = json!({ "text": s(o, "text") });
            if let Some(img) = o.get("image").and_then(Value::as_str).filter(|i| !i.is_empty()) {
                x["image"] = json!(format!("/aud/asset/{img}"));
            }
            x
        }).collect());
        match Room::kind(slide) {
            "match" => {
                v["left"] = json!(arr(slide, "pairs").iter().map(|p| p.get(0).cloned().unwrap_or_default()).collect::<Vec<_>>());
                v["right"] = json!(arr(slide, "pairs").iter().map(|p| p.get(1).cloned().unwrap_or_default()).collect::<Vec<_>>());
            }
            "categorise" => {
                v["groups"] = json!(arr(slide, "groups").iter().map(|g| s(g, "name")).collect::<Vec<_>>());
                v["items"] = json!(arr(slide, "groups").iter().flat_map(|g| arr(g, "items").to_vec()).collect::<Vec<_>>());
            }
            "spinner" => {
                let mut entries: Vec<String> = arr(slide, "entries").iter().filter_map(|e| e.as_str().map(str::to_string)).filter(|e| !e.trim().is_empty()).collect();
                if entries.is_empty() {
                    entries = self.participants.iter().map(|p| p.name.clone()).collect();
                }
                v["entries"] = json!(entries);
                v["winners"] = json!(self.spins.get(s(slide, "id")).cloned().unwrap_or_default());
            }
            _ => {}
        }
        v
    }

    /// What the board (projector) shows.
    pub fn board(&self, join_url: &str) -> Value {
        let slide = self.slide().cloned();
        let reveal = matches!(self.phase, Phase::Reveal | Phase::Leaderboard | Phase::End);
        let live = slide.as_ref().map(|sl| util::b(sl, "live", true)).unwrap_or(false);
        let show_results = slide.as_ref().map(|sl| reveal || (!Room::scored(sl) && live) || matches!(Room::kind(sl), "ideas")).unwrap_or(false);
        json!({
            "active": true, "code": self.code, "join": join_url, "title": s(&self.deck, "title"),
            "theme": s(&self.settings, "theme"), "phase": self.phase.name(), "index": self.index, "total": self.slides.len(),
            "count": self.participants.len(), "teams": self.settings.get("teams"), "locked": self.locked, "selfPaced": self.self_paced(),
            "slide": slide.as_ref().map(|sl| self.public_slide(sl)),
            "deadline": self.deadline, "paused": self.paused_left, "opened": self.opened,
            "results": match (&slide, show_results) { (Some(sl), true) => self.results(sl, reveal), (Some(sl), false) => json!({ "answered": self.results(sl, false)["answered"] }), _ => Value::Null },
            "leaderboard": if matches!(self.phase, Phase::Leaderboard | Phase::End) || self.self_paced() { self.leaderboard(10) } else { Value::Null },
            "qa": self.qa(false),
            "spin": self.spin.as_ref().map(|(at, w)| json!({ "at": at, "winner": w })),
            "reactions": self.reactions.iter().rev().take(20).map(|(at, e)| json!([at, e])).collect::<Vec<_>>(),
            "people": self.participants.iter().rev().take(40).map(|p| json!({ "name": p.name, "avatar": p.avatar, "team": p.team })).collect::<Vec<_>>(),
        })
    }

    /// The presenter console: the board plus private details.
    pub fn host(&self, join_url: &str) -> Value {
        let mut v = self.board(join_url);
        let slide = self.slide().cloned();
        v["deck"] = self.deck.clone();
        v["answer"] = slide.as_ref().map(|sl| correct_answer(sl)).unwrap_or(Value::Null);
        v["results"] = slide.as_ref().map(|sl| self.results(sl, true)).unwrap_or(Value::Null);
        v["leaderboard"] = self.leaderboard(50);
        v["qa"] = self.qa(true);
        v["ideas"] = json!(self.ideas.iter().map(|i| json!({ "id": i.id, "slide": i.slide, "text": i.text, "votes": i.votes.len(), "hidden": i.hidden })).collect::<Vec<_>>());
        v["participants"] = json!(self.participants.iter().map(|p| {
            let answered = slide.as_ref().map(|sl| self.answers.iter().any(|a| a.pid == p.id && a.slide == s(sl, "id"))).unwrap_or(false);
            json!({ "id": p.id, "name": p.name, "team": p.team, "avatar": p.avatar, "score": p.score, "online": p.online, "answered": answered, "index": p.index })
        }).collect::<Vec<_>>());
        v
    }

    /// What one phone shows.
    pub fn player(&self, pid: &str, join_url: &str) -> Value {
        let Some(me) = self.participants.iter().find(|p| p.id == pid) else { return json!({ "error": "unknown participant" }) };
        let index = if self.self_paced() { me.index } else { self.index };
        let finished = self.self_paced() && index >= self.slides.len();
        let slide = if finished { None } else { self.slides.get(index).cloned() };
        let phase = if self.self_paced() { if finished { Phase::End } else { Phase::Open } } else { self.phase.clone() };
        let reveal = matches!(phase, Phase::Reveal | Phase::Leaderboard | Phase::End);
        let mut v = json!({
            "code": self.code, "join": join_url, "title": s(&self.deck, "title"), "theme": s(&self.settings, "theme"), "phase": phase.name(), "index": index, "total": self.slides.len(),
            "selfPaced": self.self_paced(), "deadline": if self.self_paced() { 0.0 } else { self.deadline }, "paused": self.paused_left,
            "reactions": util::b(&self.settings, "reactions", true), "qaOn": util::b(&self.settings, "qa", true),
            "me": { "id": me.id, "name": me.name, "team": me.team, "avatar": me.avatar, "score": me.score },
        });
        if let Some(sl) = &slide {
            let sid = s(sl, "id");
            let mut public = self.public_slide(sl);
            shuffle_for(&mut public, sl, pid);
            v["slide"] = public;
            let mine: Vec<&Answer> = self.answers.iter().filter(|a| a.pid == pid && a.slide == sid).collect();
            v["mine"] = json!(mine.iter().map(|a| a.payload.clone()).collect::<Vec<_>>());
            if Room::scored(sl) && (reveal || (self.self_paced() && !mine.is_empty())) {
                if let Some(a) = mine.first() {
                    v["result"] = json!({ "correct": a.correct, "points": a.points });
                }
                v["answer"] = correct_answer(sl);
                if let Some(e) = sl.get("explanation") {
                    v["explanation"] = e.clone();
                }
            }
            let live = util::b(sl, "live", true);
            if reveal || (!Room::scored(sl) && live) || matches!(Room::kind(sl), "ideas") {
                v["results"] = self.results(sl, reveal);
            }
            if Room::kind(sl) == "ideas" {
                v["myIdeas"] = json!(self.ideas.iter().filter(|i| i.slide == sid && i.pid == pid).count());
                v["voted"] = json!(self.ideas.iter().filter(|i| i.votes.iter().any(|x| x == pid)).map(|i| i.id.clone()).collect::<Vec<_>>());
            }
        }
        if matches!(phase, Phase::Leaderboard | Phase::End) || self.self_paced() {
            let ranked = self.ranked();
            v["rank"] = json!(ranked.iter().find(|(_, p)| p.id == pid).map(|(r, _)| *r));
            v["leaderboard"] = self.leaderboard(5);
        }
        v["qa"] = self.qa(false);
        v["myVotes"] = json!(self.questions.iter().filter(|q| q.votes.iter().any(|x| x == pid)).map(|q| q.id.clone()).collect::<Vec<_>>());
        v
    }
}

/// Order and match options appear shuffled on each phone (the same way every time for one person).
fn shuffle_for(public: &mut Value, slide: &Value, pid: &str) {
    let seed = util::sha256_bytes(format!("{pid}:{}", s(slide, "id")).as_bytes());
    let mut state = u64::from_str_radix(&seed[..16], 16).unwrap_or(1) | 1;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let mut perm = |n: usize| -> Vec<usize> {
        let mut p: Vec<usize> = (0..n).collect();
        for i in (1..n).rev() {
            let j = (next() % (i as u64 + 1)) as usize;
            p.swap(i, j);
        }
        p
    };
    match Room::kind(slide) {
        "order" => {
            let n = arr(slide, "options").len();
            public["shuffle"] = json!(perm(n));
        }
        "match" => {
            let n = arr(slide, "pairs").len();
            public["shuffle"] = json!(perm(n));
        }
        "categorise" => {
            let n = public["items"].as_array().map(Vec::len).unwrap_or(0);
            public["shuffle"] = json!(perm(n));
        }
        _ => {}
    }
}

pub fn normalise(t: &str) -> String {
    t.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

fn levenshtein(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut cur = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + if a[i - 1] == b[j - 1] { 0 } else { 1 });
        }
        prev = cur;
    }
    prev[b.len()]
}

/// Whether a payload answers a scored slide correctly.
pub fn check(slide: &Value, payload: &Value) -> bool {
    let options = arr(slide, "options");
    let correct_set: Vec<usize> = options.iter().enumerate().filter(|(_, o)| util::b(o, "correct", false)).map(|(i, _)| i).collect();
    match Room::kind(slide) {
        "choice" | "image-choice" => payload.get("option").and_then(Value::as_u64).map(|i| correct_set.contains(&(i as usize))).unwrap_or(false),
        "multi" => {
            let mut chosen: Vec<usize> = arr(payload, "options").iter().filter_map(|v| v.as_u64().map(|x| x as usize)).collect();
            chosen.sort();
            chosen.dedup();
            !chosen.is_empty() && chosen == correct_set
        }
        "type" => {
            let given = normalise(s(payload, "text"));
            !given.is_empty() && arr(slide, "accepted").iter().filter_map(Value::as_str).map(normalise).any(|acc| acc == given || (acc.chars().count() >= 5 && levenshtein(&acc, &given) <= 1))
        }
        "number" => {
            let answer = f(slide, "answer", 0.0);
            let tol = f(slide, "tolerance", 0.0).abs();
            payload.get("value").and_then(Value::as_f64).map(|v| (v - answer).abs() <= tol + 1e-9).unwrap_or(false)
        }
        "order" => {
            let order: Vec<u64> = arr(payload, "order").iter().filter_map(Value::as_u64).collect();
            order.len() == options.len() && order.iter().enumerate().all(|(i, &v)| v as usize == i)
        }
        "match" => {
            let m: Vec<u64> = arr(payload, "pairs").iter().filter_map(Value::as_u64).collect();
            let n = arr(slide, "pairs").len();
            m.len() == n && m.iter().enumerate().all(|(i, &v)| v as usize == i)
        }
        "categorise" => {
            let groups = arr(slide, "groups");
            let mut idx = 0usize;
            let given = arr(payload, "groups");
            let mut ok = !groups.is_empty();
            for (g, grp) in groups.iter().enumerate() {
                for _ in arr(grp, "items") {
                    ok &= given.get(idx).and_then(Value::as_u64) == Some(g as u64);
                    idx += 1;
                }
            }
            ok && given.len() == idx
        }
        "pin" => {
            let t = arr(slide, "target");
            let (tx, ty, tr) = (t.first().and_then(Value::as_f64).unwrap_or(0.5), t.get(1).and_then(Value::as_f64).unwrap_or(0.5), t.get(2).and_then(Value::as_f64).unwrap_or(0.05));
            match (payload.get("x").and_then(Value::as_f64), payload.get("y").and_then(Value::as_f64)) {
                (Some(x), Some(y)) => ((x - tx).powi(2) + (y - ty).powi(2)).sqrt() <= tr,
                _ => false,
            }
        }
        _ => false,
    }
}

/// The right answer in a form the board and phones can show.
pub fn correct_answer(slide: &Value) -> Value {
    let options = arr(slide, "options");
    match Room::kind(slide) {
        "choice" | "image-choice" | "multi" => json!(options.iter().enumerate().filter(|(_, o)| util::b(o, "correct", false)).map(|(i, _)| i).collect::<Vec<_>>()),
        "type" => json!(arr(slide, "accepted").first().cloned().unwrap_or_default()),
        "number" => json!({ "answer": f(slide, "answer", 0.0), "tolerance": f(slide, "tolerance", 0.0) }),
        "order" => json!(options.iter().map(|o| s(o, "text")).collect::<Vec<_>>()),
        "match" => json!(arr(slide, "pairs")),
        "categorise" => json!(arr(slide, "groups")),
        "pin" => json!(arr(slide, "target")),
        _ => Value::Null,
    }
}

/// Spreadsheet-safe CSV cell (no formula injection).
pub fn cell(v: &str) -> String {
    let v = if v.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{v}") } else { v.to_string() };
    if v.contains([',', '"', '\n']) { format!("\"{}\"", v.replace('"', "\"\"")) } else { v }
}

/// Human-readable answer for exports.
pub fn describe(slide: &Value, payload: &Value) -> String {
    let opt = |i: u64| arr(slide, "options").get(i as usize).map(|o| s(o, "text").to_string()).unwrap_or_default();
    match Room::kind(slide) {
        "choice" | "image-choice" | "poll" => payload.get("option").and_then(Value::as_u64).map(opt).unwrap_or_default(),
        "multi" => arr(payload, "options").iter().filter_map(Value::as_u64).map(opt).collect::<Vec<_>>().join("; "),
        "type" | "wordcloud" => s(payload, "text").to_string(),
        "number" => payload.get("value").map(|v| v.to_string()).unwrap_or_default(),
        "order" | "ranking" => arr(payload, "order").iter().filter_map(Value::as_u64).map(opt).collect::<Vec<_>>().join(" > "),
        "match" => {
            let pairs = arr(slide, "pairs");
            arr(payload, "pairs").iter().enumerate().map(|(i, r)| format!("{} = {}", pairs.get(i).and_then(|p| p.get(0)).and_then(Value::as_str).unwrap_or(""), r.as_u64().and_then(|r| pairs.get(r as usize)).and_then(|p| p.get(1)).and_then(Value::as_str).unwrap_or(""))).collect::<Vec<_>>().join("; ")
        }
        "scale" => arr(payload, "ratings").iter().map(|v| v.to_string()).collect::<Vec<_>>().join("; "),
        "pin" => format!("{:.3}, {:.3}", f(payload, "x", 0.0), f(payload, "y", 0.0)),
        _ => payload.to_string(),
    }
}

pub fn map_of(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn deck() -> Value {
        json!({ "title": "T", "settings": { "speedBonus": true, "leaderboard": "each", "teams": ["Red", "Blue"] }, "slides": [
            { "id": "a", "type": "choice", "title": "2+2?", "options": [{ "text": "3" }, { "text": "4", "correct": true }], "seconds": 10, "points": 1000 },
            { "id": "b", "type": "poll", "title": "Pick", "options": [{ "text": "x" }, { "text": "y" }] },
            { "id": "c", "type": "type", "title": "Gas?", "accepted": ["Carbon dioxide", "CO2"], "seconds": 0, "points": 500 },
        ]})
    }

    #[test]
    fn scoring_flow_and_views() {
        let mut r = Room::new("123456".into(), deck(), HashMap::new());
        let a = r.join("Asha", "", "").unwrap();
        let b = r.join("Ravi", "Blue", "").unwrap();
        assert_eq!(a.team, "Red"); // smallest team filled first
        assert_eq!(r.next(0.0), "open");
        r.answer(&a.id, &json!({ "option": 1 }), 0.0).unwrap();
        r.answer(&b.id, &json!({ "option": 0 }), 5000.0).unwrap();
        assert!(r.answer(&b.id, &json!({ "option": 1 }), 5000.0).is_err());
        assert!(r.tick(5001.0)); // everyone answered → closed
        assert_eq!(r.participants[0].score, 1000.0);
        assert_eq!(r.participants[1].score, 0.0);
        // Phones do not see the answer before reveal.
        assert!(r.player(&a.id, "").get("answer").is_none());
        assert_eq!(r.next(6000.0), "reveal");
        assert_eq!(r.player(&a.id, "")["result"]["correct"], true);
        assert_eq!(r.next(7000.0), "leaderboard");
        assert_eq!(r.leaderboard(5)["people"][0]["name"], "Asha");
        assert_eq!(r.next(8000.0), "open");
        r.answer(&a.id, &json!({ "option": 1 }), 8000.0).unwrap();
        assert_eq!(r.results(&r.slides[1].clone(), false)["counts"], json!([0, 1]));
        assert_eq!(r.next(9000.0), "reveal");
        assert_eq!(r.next(9000.0), "open");
        r.answer(&b.id, &json!({ "text": "carbon  dioxid" }), 9000.0).unwrap(); // one typo accepted
        assert_eq!(r.participants[1].score, 500.0);
        r.next(9500.0);
        r.next(9500.0);
        assert_eq!(r.next(9500.0), "end");
    }

    #[test]
    fn checks_every_scored_type() {
        assert!(check(&json!({ "type": "multi", "options": [{"correct": true}, {}, {"correct": true}] }), &json!({ "options": [2, 0] })));
        assert!(!check(&json!({ "type": "multi", "options": [{"correct": true}, {}, {"correct": true}] }), &json!({ "options": [0] })));
        assert!(check(&json!({ "type": "number", "answer": 2023, "tolerance": 1 }), &json!({ "value": 2024 })));
        assert!(check(&json!({ "type": "order", "options": [{}, {}, {}] }), &json!({ "order": [0, 1, 2] })));
        assert!(check(&json!({ "type": "match", "pairs": [["a", "b"], ["c", "d"]] }), &json!({ "pairs": [0, 1] })));
        assert!(check(&json!({ "type": "categorise", "groups": [{ "items": ["x", "y"] }, { "items": ["z"] }] }), &json!({ "groups": [0, 0, 1] })));
        assert!(check(&json!({ "type": "pin", "target": [0.5, 0.5, 0.1] }), &json!({ "x": 0.55, "y": 0.52 })));
        assert!(!check(&json!({ "type": "pin", "target": [0.5, 0.5, 0.1] }), &json!({ "x": 0.8, "y": 0.5 })));
        // Typed answers: case, accents and one typo in longer words are forgiven.
        let typed = json!({ "type": "type", "accepted": ["Jupiter", "Ice"] });
        assert!(check(&typed, &json!({ "text": "  jupiter " })));
        assert!(check(&typed, &json!({ "text": "Jupitr" })));
        assert!(!check(&typed, &json!({ "text": "Jptr" })));
        assert!(!check(&typed, &json!({ "text": "Ive" })), "short words must be exact");
        assert!(check(&json!({ "type": "choice", "options": [{}, {"correct": true}] }), &json!({ "option": 1 })));
        assert!(!check(&json!({ "type": "choice", "options": [{}, {"correct": true}] }), &json!({ "option": 0 })));
    }

    #[test]
    fn csv_cells_are_safe() {
        assert_eq!(cell("=SUM(A1)"), "'=SUM(A1)");
        assert_eq!(cell("a,b"), "\"a,b\"");
    }
}

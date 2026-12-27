use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use super::note::{read_public_note, MAX_NOTE_BYTES};
use super::types::NoteContent;
use super::vault::list_notes;

pub const DEFAULT_SEARCH_LIMIT: usize = 50;
pub const MAX_SEARCH_LIMIT: usize = 100;
pub const MAX_QUERY_CHARS: usize = 200;
pub const MAX_QUERY_TERMS: usize = 8;
const MAX_VOCAB_CANDIDATES: usize = 2_000;
const MAX_VARIANTS_PER_TERM: usize = 64;
const MAX_POSTINGS_PER_TERM: usize = 5_000;
const MAX_CANDIDATE_NOTES: usize = 5_000;
const SNIPPET_CHARS: usize = 240;
const SNIPPET_SCAN_CHARS: usize = 100_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnippetSegment {
    pub text: String,
    #[serde(rename = "match")]
    pub matched: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub relative_path: String,
    pub title: String,
    pub score: i32,
    pub matched_term_count: usize,
    pub total_term_count: usize,
    pub snippet: Vec<SnippetSegment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub results: Vec<SearchResult>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReindexStatus {
    pub notes_indexed: usize,
    pub indexed_at: String,
}

pub struct SearchIndex {
    conn: Connection,
    dirty: bool,
}

#[derive(Clone, Copy)]
struct TermMatch {
    distance: usize,
    in_title: bool,
}

struct Candidate {
    relative_path: String,
    title: String,
    score: i32,
    matched: usize,
    total: usize,
    complete: bool,
}

pub fn normalize_text(text: &str) -> String {
    let mut normalized = String::with_capacity(text.len());
    let mut pending_space = false;
    for character in text
        .nfkd()
        .flat_map(char::to_lowercase)
        .nfkd()
        .filter(|character| !is_combining_mark(*character))
    {
        if character.is_whitespace() {
            pending_space = !normalized.is_empty();
        } else {
            if pending_space {
                normalized.push(' ');
                pending_space = false;
            }
            normalized.push(character);
        }
    }
    normalized
}

pub fn tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for character in normalize_text(text).chars() {
        if character.is_alphanumeric() {
            current.push(character);
        } else if !current.is_empty() {
            tokens.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

pub fn max_distance_for_term(term: &str) -> usize {
    match normalize_text(term).chars().count() {
        0..=3 => 0,
        4..=7 => 1,
        _ => 2,
    }
}

/// Distance Damerau-Levenshtein (OSA), bornée par `max_distance` et en mémoire O(n).
pub fn osa_distance_within(a: &str, b: &str, max_distance: usize) -> Option<usize> {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    if a.len().abs_diff(b.len()) > max_distance {
        return None;
    }
    if a.is_empty() {
        return (b.len() <= max_distance).then_some(b.len());
    }
    if b.is_empty() {
        return (a.len() <= max_distance).then_some(a.len());
    }

    let mut previous_previous: Option<Vec<usize>> = None;
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut current = vec![0; b.len() + 1];
        current[0] = i;
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut value = (previous[j] + 1)
                .min(current[j - 1] + 1)
                .min(previous[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                if let Some(row) = &previous_previous {
                    value = value.min(row[j - 2] + 1);
                }
            }
            current[j] = value;
        }
        previous_previous = Some(previous);
        previous = current;
    }
    let distance = previous[b.len()];
    (distance <= max_distance).then_some(distance)
}

pub fn parse_query(query: &str) -> Result<Vec<String>, String> {
    let length = query.chars().count();
    if !(1..=MAX_QUERY_CHARS).contains(&length) {
        return Err(format!(
            "invalid_query: 1..{MAX_QUERY_CHARS} characters required"
        ));
    }
    let terms = tokenize(query);
    if terms.is_empty() || terms.len() > MAX_QUERY_TERMS {
        return Err(format!(
            "invalid_query: 1..{MAX_QUERY_TERMS} alphanumeric terms required"
        ));
    }
    Ok(terms)
}

pub fn validate_limit(limit: Option<u32>) -> Result<usize, String> {
    match limit {
        None => Ok(DEFAULT_SEARCH_LIMIT),
        Some(value) if value > 0 && value as usize <= MAX_SEARCH_LIMIT => Ok(value as usize),
        Some(_) => Err(format!("invalid_limit: 1..{MAX_SEARCH_LIMIT} required")),
    }
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn status(count: usize) -> ReindexStatus {
    ReindexStatus {
        notes_indexed: count,
        indexed_at: now(),
    }
}

fn note_title(relative_path: &str) -> String {
    Path::new(relative_path)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(relative_path)
        .to_string()
}

fn ensure_index_location(path: &Path, root: &Path) -> Result<(), String> {
    let root = dunce::canonicalize(root).map_err(|error| error.to_string())?;
    let parent = path
        .parent()
        .ok_or_else(|| "invalid_index_path".to_string())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let parent = dunce::canonicalize(parent).map_err(|error| error.to_string())?;
    if parent.starts_with(&root) {
        return Err("index_outside_vault_required".into());
    }
    Ok(())
}

fn quarantine_index(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("index.sqlite3");
    let target = path.with_file_name(format!("{name}.corrupt-{}", Utc::now().timestamp_millis()));
    fs::rename(path, target).map_err(|error| error.to_string())?;
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{}{}", path.display(), suffix));
        if sidecar.exists() {
            let _ = fs::remove_file(sidecar);
        }
    }
    Ok(())
}

impl SearchIndex {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let conn = Connection::open(path).map_err(|error| error.to_string())?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|error| error.to_string())?;
        let check: String = conn
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        if check != "ok" {
            return Err("invalid_search_index".into());
        }
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY,
                relative_path TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                modified_at TEXT NOT NULL
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
                title_norm,
                content_norm,
                note_id UNINDEXED
            );
            CREATE TABLE IF NOT EXISTS terms (
                term TEXT NOT NULL,
                note_id INTEGER NOT NULL,
                in_title INTEGER NOT NULL,
                PRIMARY KEY(term, note_id, in_title)
            );
            CREATE INDEX IF NOT EXISTS terms_note_idx ON terms(note_id);
            CREATE INDEX IF NOT EXISTS terms_length_idx ON terms(length(term));",
        )
        .map_err(|error| error.to_string())?;
        Ok(Self { conn, dirty: false })
    }

    pub fn open_or_reconcile(path: &Path, root: &Path) -> Result<(Self, ReindexStatus), String> {
        ensure_index_location(path, root)?;
        match Self::open(path) {
            Ok(mut index) => {
                if let Ok(status) = index.reconcile(root) {
                    return Ok((index, status));
                }
            }
            Err(_) => {}
        }
        // Le fichier est dérivé : le conserver en quarantaine puis reconstruire ne touche jamais aux sources.
        quarantine_index(path)?;
        let mut index = Self::open(path)?;
        let status = index.rebuild(root)?;
        Ok((index, status))
    }

    pub fn index_path_for_vault(data_dir: &Path, root: &Path) -> Result<PathBuf, String> {
        let root = dunce::canonicalize(root).map_err(|error| error.to_string())?;
        let digest = Sha256::digest(root.to_string_lossy().as_bytes());
        let hash = digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        Ok(data_dir
            .join("search-indexes")
            .join(format!("{hash}.sqlite3")))
    }

    pub fn mark_dirty(&mut self) {
        self.dirty = true;
    }

    pub fn rebuild(&mut self, root: &Path) -> Result<ReindexStatus, String> {
        let notes = list_notes(root)?;
        let result = (|| {
            let tx = self.conn.transaction().map_err(|error| error.to_string())?;
            tx.execute_batch("DELETE FROM terms; DELETE FROM notes_fts; DELETE FROM notes;")
                .map_err(|error| error.to_string())?;
            for meta in &notes {
                if let Ok(Some(note)) = read_public_note(root, &meta.relative_path, MAX_NOTE_BYTES)
                {
                    upsert_tx(&tx, &note)?;
                }
            }
            tx.commit().map_err(|error| error.to_string())?;
            Ok(())
        })();
        match result {
            Ok(()) => {
                self.dirty = false;
                Ok(status(notes.len()))
            }
            Err(error) => {
                self.dirty = true;
                Err(error)
            }
        }
    }

    pub fn reconcile(&mut self, root: &Path) -> Result<ReindexStatus, String> {
        let notes = list_notes(root)?;
        let mut existing = HashMap::new();
        {
            let mut statement = self
                .conn
                .prepare("SELECT id, relative_path, modified_at FROM notes")
                .map_err(|error| error.to_string())?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })
                .map_err(|error| error.to_string())?;
            for row in rows {
                let (id, path, modified) = row.map_err(|error| error.to_string())?;
                existing.insert(path, (id, modified));
            }
        }
        let current: HashSet<String> = notes
            .iter()
            .map(|note| note.relative_path.clone())
            .collect();
        let missing: Vec<String> = existing
            .keys()
            .filter(|path| !current.contains(*path))
            .cloned()
            .collect();
        for path in missing {
            self.remove_note(&path)?;
        }
        for meta in &notes {
            let unchanged = existing
                .get(&meta.relative_path)
                .map(|(_, modified)| modified == &meta.modified_at)
                .unwrap_or(false);
            if !unchanged {
                match read_public_note(root, &meta.relative_path, MAX_NOTE_BYTES) {
                    Ok(Some(note)) => self.upsert_note(&note)?,
                    _ => self.remove_note(&meta.relative_path)?,
                }
            }
        }
        self.dirty = false;
        Ok(status(notes.len()))
    }

    pub fn upsert_note(&mut self, note: &NoteContent) -> Result<(), String> {
        let result = (|| {
            let tx = self.conn.transaction().map_err(|error| error.to_string())?;
            upsert_tx(&tx, note)?;
            tx.commit().map_err(|error| error.to_string())?;
            Ok(())
        })();
        if result.is_err() {
            self.dirty = true;
        }
        result
    }

    pub fn remove_note(&mut self, relative_path: &str) -> Result<(), String> {
        let result = (|| {
            let tx = self.conn.transaction().map_err(|error| error.to_string())?;
            remove_tx(&tx, relative_path)?;
            tx.commit().map_err(|error| error.to_string())?;
            Ok(())
        })();
        if result.is_err() {
            self.dirty = true;
        }
        result
    }

    pub fn search(
        &mut self,
        root: &Path,
        query: &str,
        limit: Option<u32>,
    ) -> Result<SearchResponse, String> {
        if self.dirty {
            self.reconcile(root)?;
        }
        let terms = parse_query(query)?;
        let limit = validate_limit(limit)?;
        let mut truncated = false;
        let mut matches: HashMap<i64, Vec<Option<TermMatch>>> = HashMap::new();

        for (term_index, term) in terms.iter().enumerate() {
            let threshold = max_distance_for_term(term);
            let term_length = term.chars().count();
            let mut variants = vec![(term.clone(), 0usize)];
            if threshold > 0 {
                let mut accepted = Vec::new();
                let mut statement = self
                    .conn
                    .prepare("SELECT DISTINCT term FROM terms WHERE length(term) BETWEEN ?1 AND ?2")
                    .map_err(|error| error.to_string())?;
                let rows = statement
                    .query_map(
                        [
                            term_length.saturating_sub(threshold),
                            term_length + threshold,
                        ],
                        |row| row.get::<_, String>(0),
                    )
                    .map_err(|error| error.to_string())?;
                let mut examined = 0;
                for row in rows {
                    examined += 1;
                    if examined > MAX_VOCAB_CANDIDATES {
                        truncated = true;
                        break;
                    }
                    let candidate = row.map_err(|error| error.to_string())?;
                    if candidate == *term {
                        continue;
                    }
                    if let Some(distance) = osa_distance_within(term, &candidate, threshold) {
                        accepted.push((candidate, distance));
                    }
                }
                accepted.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
                if accepted.len() > MAX_VARIANTS_PER_TERM {
                    truncated = true;
                    accepted.truncate(MAX_VARIANTS_PER_TERM);
                }
                variants.extend(accepted);
            }

            let mut postings = 0;
            'variants: for (variant, distance) in variants {
                let mut statement = self
                    .conn
                    .prepare("SELECT note_id, in_title FROM terms WHERE term = ?1")
                    .map_err(|error| error.to_string())?;
                let rows = statement
                    .query_map([variant], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, i32>(1)? != 0))
                    })
                    .map_err(|error| error.to_string())?;
                for row in rows {
                    postings += 1;
                    if postings > MAX_POSTINGS_PER_TERM {
                        truncated = true;
                        break 'variants;
                    }
                    let (id, in_title) = row.map_err(|error| error.to_string())?;
                    if !matches.contains_key(&id) && matches.len() >= MAX_CANDIDATE_NOTES {
                        truncated = true;
                        continue;
                    }
                    let entry = matches.entry(id).or_insert_with(|| vec![None; terms.len()]);
                    let replace = entry[term_index]
                        .map(|old| {
                            distance < old.distance
                                || (distance == old.distance && in_title && !old.in_title)
                        })
                        .unwrap_or(true);
                    if replace {
                        entry[term_index] = Some(TermMatch { distance, in_title });
                    }
                }
            }
        }

        let phrase = terms.join(" ");
        let title_phrases = self.phrase_matches(&phrase, "title_norm")?;
        let content_phrases = self.phrase_matches(&phrase, "content_norm")?;
        let mut candidates = Vec::new();
        for (id, found) in &matches {
            let matched = found.iter().filter(|value| value.is_some()).count();
            let complete = matched == terms.len();
            let exact = found
                .iter()
                .filter_map(|value| *value)
                .filter(|value| value.distance == 0)
                .count() as i32;
            let in_title = found
                .iter()
                .filter_map(|value| *value)
                .filter(|value| value.in_title)
                .count() as i32;
            let distance = found
                .iter()
                .filter_map(|value| *value)
                .map(|value| value.distance as i32)
                .sum::<i32>();
            let mut score = matched as i32 * 1_000 + exact * 100 + in_title * 40 - distance * 10;
            if title_phrases.contains(id) {
                score += 500;
            }
            if content_phrases.contains(id) {
                score += 200;
            }
            let (relative_path, title) = self
                .conn
                .query_row(
                    "SELECT relative_path, title FROM notes WHERE id = ?1",
                    [id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )
                .map_err(|error| error.to_string())?;
            candidates.push(Candidate {
                relative_path,
                title,
                score,
                matched,
                total: terms.len(),
                complete,
            });
        }
        if candidates.iter().any(|candidate| candidate.complete) {
            candidates.retain(|candidate| candidate.complete);
        }
        candidates.sort_by(|a, b| {
            b.complete
                .cmp(&a.complete)
                .then_with(|| b.score.cmp(&a.score))
                .then_with(|| a.relative_path.cmp(&b.relative_path))
        });
        truncated |= candidates.len() > limit;
        candidates.truncate(limit);

        let mut results = Vec::new();
        for candidate in candidates {
            let Ok(Some(note)) = read_public_note(root, &candidate.relative_path, MAX_NOTE_BYTES)
            else {
                continue;
            };
            let mut snippet = build_snippet(&note.content, &terms, SNIPPET_CHARS);
            if snippet.iter().all(|segment| !segment.matched) {
                snippet = build_snippet(&candidate.title, &terms, SNIPPET_CHARS);
            }
            results.push(SearchResult {
                relative_path: candidate.relative_path,
                title: candidate.title,
                score: candidate.score,
                matched_term_count: candidate.matched,
                total_term_count: candidate.total,
                snippet,
            });
        }
        Ok(SearchResponse { results, truncated })
    }

    fn phrase_matches(&self, phrase: &str, column: &str) -> Result<HashSet<i64>, String> {
        let escaped = phrase.replace('"', "\"\"");
        let match_query = format!("{column} : \"{escaped}\"");
        let mut statement = self
            .conn
            .prepare("SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?1")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([match_query], |row| row.get::<_, i64>(0))
            .map_err(|error| error.to_string())?;
        let mut ids = HashSet::new();
        for row in rows {
            ids.insert(row.map_err(|error| error.to_string())?);
        }
        Ok(ids)
    }
}

fn upsert_tx(tx: &Transaction, note: &NoteContent) -> Result<(), String> {
    let title = note_title(&note.relative_path);
    let title_norm = normalize_text(&title);
    let content_norm = normalize_text(&note.content);
    let existing = tx
        .query_row(
            "SELECT id FROM notes WHERE relative_path = ?1",
            [&note.relative_path],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let id = if let Some(id) = existing {
        tx.execute("DELETE FROM terms WHERE note_id = ?1", [id])
            .map_err(|error| error.to_string())?;
        tx.execute("DELETE FROM notes_fts WHERE rowid = ?1", [id])
            .map_err(|error| error.to_string())?;
        tx.execute(
            "UPDATE notes SET title = ?1, modified_at = ?2 WHERE id = ?3",
            rusqlite::params![title, note.modified_at, id],
        )
        .map_err(|error| error.to_string())?;
        id
    } else {
        tx.execute(
            "INSERT INTO notes(relative_path, title, modified_at) VALUES(?1, ?2, ?3)",
            rusqlite::params![note.relative_path, title, note.modified_at],
        )
        .map_err(|error| error.to_string())?;
        tx.last_insert_rowid()
    };
    tx.execute(
        "INSERT INTO notes_fts(rowid, title_norm, content_norm, note_id) VALUES(?1, ?2, ?3, ?4)",
        rusqlite::params![id, title_norm, content_norm, id],
    )
    .map_err(|error| error.to_string())?;

    let mut terms = HashSet::new();
    for term in tokenize(&title_norm) {
        terms.insert((term, true));
    }
    for term in tokenize(&content_norm) {
        terms.insert((term, false));
    }
    for (term, in_title) in terms {
        tx.execute(
            "INSERT OR REPLACE INTO terms(term, note_id, in_title) VALUES(?1, ?2, ?3)",
            rusqlite::params![term, id, in_title],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn remove_tx(tx: &Transaction, relative_path: &str) -> Result<(), String> {
    let id = tx
        .query_row(
            "SELECT id FROM notes WHERE relative_path = ?1",
            [relative_path],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if let Some(id) = id {
        tx.execute("DELETE FROM terms WHERE note_id = ?1", [id])
            .map_err(|error| error.to_string())?;
        tx.execute("DELETE FROM notes_fts WHERE rowid = ?1", [id])
            .map_err(|error| error.to_string())?;
        tx.execute("DELETE FROM notes WHERE id = ?1", [id])
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn token_character(character: char) -> bool {
    character.is_alphanumeric() || is_combining_mark(character)
}

/// Extrait borné en segments texte/match. Aucun HTML n'est produit ni interprété.
pub fn build_snippet(text: &str, terms: &[String], max_chars: usize) -> Vec<SnippetSegment> {
    let chars: Vec<char> = text.chars().collect();
    let scan_length = chars.len().min(SNIPPET_SCAN_CHARS);
    let mut spans = Vec::new();
    let mut index = 0;
    while index < scan_length {
        if !token_character(chars[index]) {
            index += 1;
            continue;
        }
        let start = index;
        while index < scan_length && token_character(chars[index]) {
            index += 1;
        }
        let original: String = chars[start..index].iter().collect();
        let normalized = normalize_text(&original);
        let matched = terms.iter().any(|term| {
            let threshold = max_distance_for_term(term);
            normalized == *term
                || (threshold > 0 && osa_distance_within(term, &normalized, threshold).is_some())
        });
        spans.push((start, index, matched));
    }
    let first_match = spans.iter().find(|span| span.2).map(|span| span.0);
    let start = first_match
        .map(|position| position.saturating_sub(80))
        .unwrap_or(0);
    let end = (start + max_chars.max(1)).min(scan_length);
    if start >= end {
        return Vec::new();
    }
    let mut marks = vec![false; end - start];
    for (span_start, span_end, matched) in spans {
        if !matched || span_end <= start || span_start >= end {
            continue;
        }
        for position in span_start.max(start)..span_end.min(end) {
            marks[position - start] = true;
        }
    }
    let mut segments: Vec<SnippetSegment> = Vec::new();
    let mut segment_start = start;
    let mut current_match = marks[0];
    for offset in 1..=marks.len() {
        if offset == marks.len() || marks[offset] != current_match {
            let value: String = chars[segment_start..start + offset].iter().collect();
            if let Some(last) = segments.last_mut() {
                if last.matched == current_match {
                    last.text.push_str(&value);
                } else {
                    segments.push(SnippetSegment {
                        text: value,
                        matched: current_match,
                    });
                }
            } else {
                segments.push(SnippetSegment {
                    text: value,
                    matched: current_match,
                });
            }
            segment_start = start + offset;
            if offset < marks.len() {
                current_match = marks[offset];
            }
        }
    }
    segments
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::note::{create_note, save_note};
    use std::sync::atomic::{AtomicUsize, Ordering};

    static FIXTURE_ID: AtomicUsize = AtomicUsize::new(0);

    fn fixture(tag: &str) -> (PathBuf, PathBuf) {
        let id = FIXTURE_ID.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "lgo-sidian-search-{tag}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        let vault = base.join("vault");
        let data = base.join("data");
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&data).unwrap();
        (base, vault)
    }

    fn write_note(root: &Path, relative: &str, content: &str) {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn open_index(root: &Path) -> SearchIndex {
        let path = root.parent().unwrap().join("data/index.sqlite3");
        SearchIndex::open_or_reconcile(&path, root).unwrap().0
    }

    #[test]
    fn normalizes_and_bounds_distances_and_queries() {
        assert_eq!(normalize_text("  Été\tCRÈME\n"), "ete creme");
        assert_eq!(tokenize("déjà-vu 42"), ["deja", "vu", "42"]);
        assert_eq!(max_distance_for_term("abc"), 0);
        assert_eq!(max_distance_for_term("abcd"), 1);
        assert_eq!(max_distance_for_term("abcdefgh"), 2);
        assert_eq!(osa_distance_within("ab", "ba", 1), Some(1));
        assert_eq!(osa_distance_within("chat", "chats", 1), Some(1));
        assert_eq!(osa_distance_within("kitten", "sitting", 2), None);
        assert_eq!(osa_distance_within("voiture", "automobile", 2), None);
        assert!(parse_query("").is_err());
        assert!(parse_query("\"*():-").is_err());
        assert!(parse_query(&"é".repeat(MAX_QUERY_CHARS + 1)).is_err());
        assert!(parse_query("un deux trois quatre cinq six sept huit neuf").is_err());
        assert_eq!(validate_limit(None), Ok(50));
        assert!(validate_limit(Some(0)).is_err());
        assert!(validate_limit(Some(101)).is_err());
    }

    #[test]
    fn searches_accents_typos_multiple_terms_and_ranking() {
        let (base, root) = fixture("ranking");
        write_note(&root, "Creme brulee.md", "Dessert gourmand");
        write_note(&root, "phrase.md", "La creme brulee est un dessert");
        write_note(
            &root,
            "dispersed.md",
            "Creme au chocolat. Une brulee plus loin.",
        );
        write_note(&root, "voiture.md", "Une voiture rouge");
        let mut index = open_index(&root);

        let exact = index.search(&root, "CRÈME BRÛLÉE", None).unwrap();
        assert!(!exact.results.is_empty());
        assert_eq!(exact.results[0].relative_path, "Creme brulee.md");
        assert!(exact
            .results
            .iter()
            .any(|result| result.relative_path == "phrase.md"));

        let typo = index.search(&root, "creme brulle", None).unwrap();
        assert!(!typo.results.is_empty());
        let multiple = index.search(&root, "creme gourmand", None).unwrap();
        assert_eq!(multiple.results.len(), 1);
        assert_eq!(multiple.results[0].relative_path, "Creme brulee.md");
        assert_eq!(multiple.results[0].matched_term_count, 2);

        let partial = index.search(&root, "creme inexistant", None).unwrap();
        assert!(!partial.results.is_empty());
        assert!(partial
            .results
            .iter()
            .all(|result| result.matched_term_count == 1));
        assert!(index
            .search(&root, "automobile", None)
            .unwrap()
            .results
            .is_empty());

        let limited = index.search(&root, "creme", Some(1)).unwrap();
        assert_eq!(limited.results.len(), 1);
        assert!(limited.truncated);
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn synchronizes_and_rebuilds_without_touching_sources() {
        let (base, root) = fixture("lifecycle");
        let note = create_note(&root, None, "Note").unwrap();
        let index_path = base.join("data/index.sqlite3");
        let mut index = SearchIndex::open_or_reconcile(&index_path, &root)
            .unwrap()
            .0;
        let initial = save_note(&root, &note.relative_path, "alpha unique", None).unwrap();
        index.upsert_note(&initial).unwrap();
        assert_eq!(index.search(&root, "alpha", None).unwrap().results.len(), 1);

        let saved = save_note(&root, &note.relative_path, "beta unique", None).unwrap();
        index.upsert_note(&saved).unwrap();
        assert!(index
            .search(&root, "alpha", None)
            .unwrap()
            .results
            .is_empty());
        assert_eq!(index.search(&root, "beta", None).unwrap().results.len(), 1);

        index.remove_note(&note.relative_path).unwrap();
        assert!(index
            .search(&root, "beta", None)
            .unwrap()
            .results
            .is_empty());
        assert!(root.join(&note.relative_path).exists());
        index.rebuild(&root).unwrap();
        assert_eq!(index.search(&root, "beta", None).unwrap().results.len(), 1);

        write_note(&root, "external.md", "gamma externe");
        index.reconcile(&root).unwrap();
        assert_eq!(index.search(&root, "gamma", None).unwrap().results.len(), 1);

        let original = fs::read_to_string(root.join(&note.relative_path)).unwrap();
        drop(index);
        fs::write(&index_path, "not a sqlite database").unwrap();
        let mut rebuilt = SearchIndex::open_or_reconcile(&index_path, &root)
            .unwrap()
            .0;
        assert_eq!(
            rebuilt.search(&root, "beta", None).unwrap().results.len(),
            1
        );
        assert_eq!(
            fs::read_to_string(root.join(&note.relative_path)).unwrap(),
            original
        );
        assert!(SearchIndex::open_or_reconcile(&root.join("inside.sqlite3"), &root).is_err());
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn snippets_are_structured_and_keep_hostile_html_as_text() {
        let terms = vec!["creme".to_string(), "brulee".to_string()];
        let segments = build_snippet(
            "<script>alert(1)</script> Crème BRÛLÉE <img src=x onerror=alert(1)>",
            &terms,
            SNIPPET_CHARS,
        );
        let text = segments
            .iter()
            .map(|segment| segment.text.as_str())
            .collect::<String>();
        assert!(text.contains("<script>alert(1)</script>"));
        assert!(text.contains("Crème BRÛLÉE"));
        assert!(segments.iter().any(|segment| segment.matched));
        assert!(!segments
            .iter()
            .any(|segment| segment.text.contains("<mark>")));
    }

    #[test]
    fn vault_index_paths_are_hashed_and_distinct() {
        let (first_base, first) = fixture("path-a");
        let (second_base, second) = fixture("path-b");
        let data = first_base.join("data");
        let first_path = SearchIndex::index_path_for_vault(&data, &first).unwrap();
        let second_path = SearchIndex::index_path_for_vault(&data, &second).unwrap();
        assert_ne!(first_path, second_path);
        let name = first_path.file_name().unwrap().to_string_lossy();
        assert_eq!(name.len(), 64 + ".sqlite3".len());
        assert!(!name.contains("path-a"));
        let _ = fs::remove_dir_all(first_base);
        let _ = fs::remove_dir_all(second_base);
    }
}

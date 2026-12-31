use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, TryRecvError};
use std::time::Duration;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use super::attachment_text::{self, Job, Outcome};
use super::note::{read_public_note, MAX_NOTE_BYTES};
use super::types::{NoteContent, NoteMeta};
use super::vault::{is_public_note_name, list_searchable_files};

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
    pub kind: SearchKind,
    pub score: i32,
    pub matched_term_count: usize,
    pub total_term_count: usize,
    pub snippet: Vec<SnippetSegment>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchKind {
    Markdown,
    Pdf,
    Image,
}

impl SearchKind {
    fn for_extension(extension: &str) -> Self {
        match extension {
            "md" => Self::Markdown,
            "pdf" => Self::Pdf,
            _ => Self::Image,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub results: Vec<SearchResult>,
    pub truncated: bool,
    pub ocr_pending: usize,
    pub ocr_failed: usize,
    pub ocr_unavailable: bool,
    pub pdf_pending: usize,
    pub pdf_failed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReindexStatus {
    pub notes_indexed: usize,
    pub attachments_indexed: usize,
    pub indexed_at: String,
}

pub struct SearchIndex {
    conn: Connection,
    dirty: bool,
    attachment_worker: Option<Receiver<Outcome>>,
    ocr_unavailable: bool,
}

#[derive(Clone, Copy)]
struct TermMatch {
    distance: usize,
    in_title: bool,
}

struct Candidate {
    id: i64,
    relative_path: String,
    title: String,
    kind: SearchKind,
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

struct SearchQuery {
    terms: Vec<String>,
    extensions: HashSet<String>,
}

fn parse_query(query: &str) -> Result<SearchQuery, String> {
    let length = query.chars().count();
    if !(1..=MAX_QUERY_CHARS).contains(&length) {
        return Err(format!(
            "invalid_query: 1..{MAX_QUERY_CHARS} characters required"
        ));
    }
    let mut terms = Vec::new();
    let mut extensions = HashSet::new();
    for word in normalize_text(query).split_whitespace() {
        if let Some(ext) = word.strip_prefix('.').filter(|ext| {
            *ext == "md"
                || super::attachments::attachment_mime(&format!("file.{ext}")).is_some()
                    && ext.chars().all(|c| c.is_ascii_alphanumeric())
        }) {
            extensions.insert(ext.to_owned());
        } else {
            terms.extend(tokenize(word));
        }
    }
    if !(1..=MAX_QUERY_TERMS).contains(&(terms.len() + extensions.len())) {
        return Err(format!(
            "invalid_query: 1..{MAX_QUERY_TERMS} alphanumeric terms required"
        ));
    }
    Ok(SearchQuery { terms, extensions })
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

fn status(files: &[NoteMeta]) -> ReindexStatus {
    let notes_indexed = files
        .iter()
        .filter(|file| is_public_note_name(&file.relative_path))
        .count();
    ReindexStatus {
        notes_indexed,
        attachments_indexed: files.len() - notes_indexed,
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
        let version: u32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        if version == 0 {
            conn.execute_batch(
                "BEGIN;
                ALTER TABLE notes ADD COLUMN extension TEXT NOT NULL DEFAULT 'md';
                ALTER TABLE notes ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE notes ADD COLUMN ocr_text TEXT;
                ALTER TABLE notes ADD COLUMN ocr_failed INTEGER NOT NULL DEFAULT 0;
                CREATE INDEX notes_extension_idx ON notes(extension);
                PRAGMA user_version = 1;
                COMMIT;",
            )
            .map_err(|error| error.to_string())?;
        }
        if version <= 1 {
            conn.execute_batch(
                "BEGIN;
                ALTER TABLE notes RENAME COLUMN ocr_text TO attachment_text;
                ALTER TABLE notes RENAME COLUMN ocr_failed TO attachment_failed;
                PRAGMA user_version = 2;
                COMMIT;",
            )
            .map_err(|error| error.to_string())?;
        } else if version != 2 {
            return Err("unsupported_search_index_version".into());
        }
        Ok(Self {
            conn,
            dirty: false,
            attachment_worker: None,
            ocr_unavailable: false,
        })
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
        let files = list_searchable_files(root)?;
        self.attachment_worker = None;
        self.ocr_unavailable = false;
        let result = (|| {
            let tx = self.conn.transaction().map_err(|error| error.to_string())?;
            tx.execute_batch("DELETE FROM terms; DELETE FROM notes_fts; DELETE FROM notes;")
                .map_err(|error| error.to_string())?;
            for meta in &files {
                if !is_public_note_name(&meta.relative_path) {
                    upsert_attachment_tx(&tx, meta)?;
                } else if let Ok(Some(note)) =
                    read_public_note(root, &meta.relative_path, MAX_NOTE_BYTES)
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
                self.poll_attachment_text(root)?;
                Ok(status(&files))
            }
            Err(error) => {
                self.dirty = true;
                Err(error)
            }
        }
    }

    pub fn reconcile(&mut self, root: &Path) -> Result<ReindexStatus, String> {
        let files = list_searchable_files(root)?;
        let mut existing = HashMap::new();
        {
            let mut statement = self
                .conn
                .prepare("SELECT relative_path, modified_at, size_bytes FROM notes")
                .map_err(|error| error.to_string())?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, u64>(2)?,
                    ))
                })
                .map_err(|error| error.to_string())?;
            for row in rows {
                let (path, modified, size) = row.map_err(|error| error.to_string())?;
                existing.insert(path, (modified, size));
            }
        }
        let current: HashSet<String> = files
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
        for meta in &files {
            let note = is_public_note_name(&meta.relative_path);
            let unchanged = existing
                .get(&meta.relative_path)
                .map(|(modified, size)| {
                    modified == &meta.modified_at && (note || *size == meta.size_bytes)
                })
                .unwrap_or(false);
            if !unchanged {
                if !note {
                    self.upsert_attachment(meta)?;
                } else {
                    match read_public_note(root, &meta.relative_path, MAX_NOTE_BYTES) {
                        Ok(Some(note)) => self.upsert_note(&note)?,
                        _ => self.remove_note(&meta.relative_path)?,
                    }
                }
            }
        }
        self.dirty = false;
        self.poll_attachment_text(root)?;
        Ok(status(&files))
    }

    pub fn upsert_attachment(&mut self, meta: &NoteMeta) -> Result<(), String> {
        let tx = self.conn.transaction().map_err(|error| error.to_string())?;
        upsert_attachment_tx(&tx, meta)?;
        tx.commit().map_err(|error| error.to_string())
    }

    pub fn poll_attachment_text(&mut self, root: &Path) -> Result<(), String> {
        while let Some(worker) = &self.attachment_worker {
            match worker.try_recv() {
                Ok(Outcome::Text(job, result)) => self.store_attachment_text(job, result)?,
                Ok(Outcome::OcrUnavailable) => {
                    self.ocr_unavailable = true;
                    eprintln!("Image OCR unavailable: no local OCR engine or language installed");
                }
                Err(TryRecvError::Disconnected) => self.attachment_worker = None,
                Err(TryRecvError::Empty) => return Ok(()),
            }
        }
        let mut statement = self
            .conn
            .prepare(
                "SELECT id, relative_path, modified_at, size_bytes FROM notes
             WHERE extension != 'md' AND attachment_text IS NULL AND (extension IN ('pdf', 'svg') OR NOT ?1)
             ORDER BY id LIMIT ?2",
            )
            .map_err(|error| error.to_string())?;
        let jobs = statement
            .query_map(
                rusqlite::params![self.ocr_unavailable, attachment_text::BATCH_SIZE],
                |row| {
                    Ok(Job {
                        id: row.get(0)?,
                        path: row.get(1)?,
                        modified_at: row.get(2)?,
                        size: row.get(3)?,
                    })
                },
            )
            .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
            .map_err(|error| error.to_string())?;
        if !jobs.is_empty() {
            self.attachment_worker = Some(attachment_text::start(root.to_path_buf(), jobs)?);
        }
        Ok(())
    }

    fn store_attachment_text(
        &mut self,
        job: Job,
        result: Result<String, &'static str>,
    ) -> Result<(), String> {
        let tx = self.conn.transaction().map_err(|error| error.to_string())?;
        let (text, failed) = match result {
            Ok(text) => (text, false),
            Err(code) => {
                eprintln!("Could not index attachment text: {code}");
                (String::new(), true)
            }
        };
        let updated = tx.execute(
            "UPDATE notes SET attachment_text = ?1, attachment_failed = ?2
             WHERE id = ?3 AND relative_path = ?4 AND modified_at = ?5 AND size_bytes = ?6 AND attachment_text IS NULL",
            rusqlite::params![text, failed, job.id, job.path, job.modified_at, job.size],
        ).map_err(|error| error.to_string())?;
        if updated != 0 && !text.is_empty() {
            index_content(&tx, job.id, &text)?;
        }
        tx.commit().map_err(|error| error.to_string())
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
        let SearchQuery { terms, extensions } = parse_query(query)?;
        let limit = validate_limit(limit)?;
        if self.dirty {
            self.reconcile(root)?;
        }
        self.poll_attachment_text(root)?;
        if extensions.len() > 1 {
            return Ok(SearchResponse {
                results: Vec::new(),
                truncated: false,
                ocr_pending: 0,
                ocr_failed: 0,
                ocr_unavailable: false,
                pdf_pending: 0,
                pdf_failed: 0,
            });
        }
        let extension = extensions.iter().next().map(String::as_str);
        let mut truncated = false;
        let mut matches: HashMap<i64, Vec<Option<TermMatch>>> = HashMap::new();

        for (term_index, term) in terms.iter().enumerate() {
            let threshold = if extension.is_some() && term.bytes().all(|byte| byte.is_ascii_digit())
            {
                0
            } else {
                max_distance_for_term(term)
            };
            let term_length = term.chars().count();
            let mut variants = vec![(term.clone(), 0usize)];
            if threshold > 0 {
                let mut accepted = Vec::new();
                let mut statement = self
                    .conn
                    .prepare("SELECT DISTINCT term FROM terms WHERE length(term) BETWEEN ?1 AND ?2
                              AND (?3 IS NULL OR note_id IN (SELECT id FROM notes WHERE extension = ?3))")
                    .map_err(|error| error.to_string())?;
                let rows = statement
                    .query_map(
                        rusqlite::params![
                            term_length.saturating_sub(threshold),
                            term_length + threshold,
                            extension,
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
                    .prepare("SELECT note_id, in_title FROM terms WHERE term = ?1
                              AND (?2 IS NULL OR note_id IN (SELECT id FROM notes WHERE extension = ?2))")
                    .map_err(|error| error.to_string())?;
                let rows = statement
                    .query_map(rusqlite::params![variant, extension], |row| {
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
            // Asset filenames often contain dates or identifiers without word boundaries.
            if extension != Some("md") {
                let mut statement = self.conn.prepare(
                    "SELECT notes.id FROM notes_fts JOIN notes ON notes.id = notes_fts.rowid
                     WHERE extension != 'md' AND (?2 IS NULL OR extension = ?2) AND instr(title_norm, ?1) > 0
                     LIMIT ?3",
                ).map_err(|error| error.to_string())?;
                let ids = statement
                    .query_map(
                        rusqlite::params![term, extension, MAX_CANDIDATE_NOTES + 1],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(|error| error.to_string())?;
                for id in ids {
                    let id = id.map_err(|error| error.to_string())?;
                    if !matches.contains_key(&id) && matches.len() >= MAX_CANDIDATE_NOTES {
                        truncated = true;
                        continue;
                    }
                    matches.entry(id).or_insert_with(|| vec![None; terms.len()])[term_index] =
                        Some(TermMatch {
                            distance: 0,
                            in_title: true,
                        });
                }
            }
        }

        if terms.is_empty() {
            let mut statement = self
                .conn
                .prepare(
                    "SELECT id FROM notes WHERE extension = ?1 ORDER BY relative_path LIMIT ?2",
                )
                .map_err(|error| error.to_string())?;
            let ids = statement
                .query_map(rusqlite::params![extension, limit + 1], |row| {
                    row.get::<_, i64>(0)
                })
                .map_err(|error| error.to_string())?;
            for id in ids {
                matches.insert(id.map_err(|error| error.to_string())?, Vec::new());
            }
        }
        let phrase = terms.join(" ");
        let (title_phrases, content_phrases) = if terms.is_empty() {
            (HashSet::new(), HashSet::new())
        } else {
            (
                self.phrase_matches(&phrase, "title_norm")?,
                self.phrase_matches(&phrase, "content_norm")?,
            )
        };
        let mut candidates = Vec::new();
        for (id, found) in &matches {
            let matched = found.iter().filter(|value| value.is_some()).count();
            let complete = matched == terms.len();
            if extension.is_some() && !complete {
                continue;
            }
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
            let (relative_path, title, ext) = self
                .conn
                .query_row(
                    "SELECT relative_path, title, extension FROM notes WHERE id = ?1",
                    [id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    },
                )
                .map_err(|error| error.to_string())?;
            candidates.push(Candidate {
                id: *id,
                relative_path,
                title,
                kind: SearchKind::for_extension(&ext),
                score,
                matched: matched + extensions.len(),
                total: terms.len() + extensions.len(),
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
            let content = match candidate.kind {
                SearchKind::Markdown => {
                    let Ok(Some(note)) =
                        read_public_note(root, &candidate.relative_path, MAX_NOTE_BYTES)
                    else {
                        continue;
                    };
                    note.content
                }
                SearchKind::Image | SearchKind::Pdf => self
                    .conn
                    .query_row(
                        "SELECT coalesce(attachment_text, '') FROM notes WHERE id = ?1",
                        [candidate.id],
                        |row| row.get(0),
                    )
                    .map_err(|error| error.to_string())?,
            };
            let mut snippet = build_snippet(&content, &terms, SNIPPET_CHARS);
            if snippet.iter().all(|segment| !segment.matched) {
                snippet = build_snippet(&candidate.title, &terms, SNIPPET_CHARS);
            }
            results.push(SearchResult {
                relative_path: candidate.relative_path,
                title: candidate.title,
                kind: candidate.kind,
                score: candidate.score,
                matched_term_count: candidate.matched,
                total_term_count: candidate.total,
                snippet,
            });
        }
        let (ocr_pending, ocr_failed, pdf_pending, pdf_failed) = self
            .conn
            .query_row(
                "SELECT count(*) FILTER (WHERE extension != 'pdf' AND attachment_text IS NULL),
                    count(*) FILTER (WHERE extension != 'pdf' AND attachment_failed),
                    count(*) FILTER (WHERE extension = 'pdf' AND attachment_text IS NULL),
                    count(*) FILTER (WHERE extension = 'pdf' AND attachment_failed)
             FROM notes WHERE extension != 'md' AND (?1 IS NULL OR extension = ?1)",
                [extension],
                |row| {
                    Ok((
                        row.get::<_, usize>(0)?,
                        row.get::<_, usize>(1)?,
                        row.get(2)?,
                        row.get(3)?,
                    ))
                },
            )
            .map_err(|error| error.to_string())?;
        Ok(SearchResponse {
            results,
            truncated,
            ocr_pending,
            ocr_failed,
            ocr_unavailable: self.ocr_unavailable && ocr_pending > 0,
            pdf_pending,
            pdf_failed,
        })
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
    upsert_document(
        tx,
        &note.relative_path,
        &title,
        &note.modified_at,
        "md",
        0,
        &note.content,
    )
}

fn upsert_attachment_tx(tx: &Transaction, file: &NoteMeta) -> Result<(), String> {
    let ext = file
        .name
        .rsplit_once('.')
        .ok_or("invalid_attachment")?
        .1
        .to_ascii_lowercase();
    upsert_document(
        tx,
        &file.relative_path,
        &file.name,
        &file.modified_at,
        &ext,
        file.size_bytes,
        "",
    )
}

fn upsert_document(
    tx: &Transaction,
    path: &str,
    title: &str,
    modified_at: &str,
    ext: &str,
    size: u64,
    content: &str,
) -> Result<(), String> {
    let title_norm = normalize_text(title);
    let id = tx.query_row(
        "INSERT INTO notes(relative_path, title, modified_at, extension, size_bytes) VALUES(?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(relative_path) DO UPDATE SET title = excluded.title, modified_at = excluded.modified_at,
         extension = excluded.extension, size_bytes = excluded.size_bytes, attachment_text = NULL, attachment_failed = 0 RETURNING id",
        rusqlite::params![path, title, modified_at, ext, size], |row| row.get::<_, i64>(0),
    ).map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM terms WHERE note_id = ?1", [id])
        .map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM notes_fts WHERE rowid = ?1", [id])
        .map_err(|error| error.to_string())?;
    tx.execute(
        "INSERT INTO notes_fts(rowid, title_norm, content_norm, note_id) VALUES(?1, ?2, '', ?1)",
        rusqlite::params![id, title_norm],
    )
    .map_err(|error| error.to_string())?;
    index_terms(tx, id, &title_norm, true)?;
    if !content.is_empty() {
        index_content(tx, id, content)?;
    }
    Ok(())
}

fn index_content(tx: &Transaction, id: i64, content: &str) -> Result<(), String> {
    let normalized = normalize_text(content);
    tx.execute(
        "UPDATE notes_fts SET content_norm = ?1 WHERE rowid = ?2",
        rusqlite::params![normalized, id],
    )
    .map_err(|error| error.to_string())?;
    index_terms(tx, id, &normalized, false)
}

fn index_terms(tx: &Transaction, id: i64, text: &str, in_title: bool) -> Result<(), String> {
    for term in tokenize(text).into_iter().collect::<HashSet<_>>() {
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

    fn write_pdf(root: &Path, path: &str, text: &str) {
        use lopdf::{dictionary, Document, Object, Stream};

        let mut document = Document::with_version("1.7");
        let pages = document.new_object_id();
        let font = document.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let mut content = Stream::new(
            dictionary! {},
            format!("BT /F1 14 Tf 50 100 Td ({text}) Tj ET").into_bytes(),
        );
        content.compress().unwrap();
        let contents = document.add_object(content);
        let page = document.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages, "Contents" => contents,
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
            "MediaBox" => vec![0.into(), 0.into(), 300.into(), 200.into()],
        });
        document.objects.insert(
            pages,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 },
            ),
        );
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
        document.trailer.set("Root", catalog);
        document.save(root.join(path)).unwrap();
    }

    fn search_indexed_pdf(index: &mut SearchIndex, root: &Path, query: &str) -> SearchResponse {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let response = index.search(root, query, None).unwrap();
            if response.pdf_pending == 0 {
                return response;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "PDF text indexing timed out"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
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
    fn limits_extension_query_to_real_extensions_and_matching_filenames() {
        let (base, root) = fixture("extensions");
        write_note(&root, "Pièces/Bilan202601.PDF", "%PDF-1.7\n");
        write_note(&root, "Pièces/Bilan 2025.pdf", "%PDF-1.7\n");
        write_note(&root, "faux.pdf.md", "bilan 2026 .pdf");
        write_note(&root, ".obsidian/bilan-2026.pdf", "%PDF-1.7\n");
        let mut index = open_index(&root);

        let found = index.search(&root, ".PDF 2026", None).unwrap().results;
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].relative_path, "Pièces/Bilan202601.PDF");
        assert_eq!(found[0].kind, SearchKind::Pdf);
        assert_eq!(index.search(&root, ".pdf", None).unwrap().results.len(), 2);
        assert!(index
            .search(&root, ".pdf 2027", None)
            .unwrap()
            .results
            .is_empty());
        assert!(index
            .search(&root, ".pdf .md", None)
            .unwrap()
            .results
            .is_empty());
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn backfills_cached_pdf_text_without_ocr_and_reindexes_replacements() {
        let (base, root) = fixture("pdf-text");
        let index_path = base.join("data/index.sqlite3");
        let path = "Facture.pdf";
        write_pdf(&root, path, "Orchid invoice");
        write_note(&root, "scan.png", "fixture");
        write_note(&root, "Incomplet.pdf", "%PDF-1.7\n");
        let mut index = SearchIndex::open(&index_path).unwrap();
        for file in list_searchable_files(&root).unwrap() {
            index.upsert_attachment(&file).unwrap();
        }
        index
            .conn
            .execute_batch(
                "ALTER TABLE notes RENAME COLUMN attachment_text TO ocr_text;
             ALTER TABLE notes RENAME COLUMN attachment_failed TO ocr_failed;
             PRAGMA user_version = 1;",
            )
            .unwrap();
        drop(index);

        let mut index = SearchIndex::open(&index_path).unwrap();
        index.ocr_unavailable = true;
        let found = search_indexed_pdf(&mut index, &root, "orchid");
        assert!(found.ocr_unavailable);
        assert_eq!(found.pdf_failed, 1);
        assert_eq!(found.results.len(), 1);
        assert_eq!(found.results[0].relative_path, path);
        assert_eq!(found.results[0].kind, SearchKind::Pdf);
        assert!(found.results[0]
            .snippet
            .iter()
            .any(|segment| segment.matched && segment.text == "Orchid"));
        assert_eq!(
            index
                .search(&root, ".pdf orchid", None)
                .unwrap()
                .results
                .len(),
            1
        );
        assert_eq!(
            index
                .search(&root, ".pdf incomplet", None)
                .unwrap()
                .results
                .len(),
            1
        );

        write_pdf(
            &root,
            path,
            "Semaphore replacement invoice with different bytes",
        );
        index.reconcile(&root).unwrap();
        let updated = search_indexed_pdf(&mut index, &root, ".pdf semaphore");
        assert_eq!(updated.results[0].relative_path, path);
        assert!(index
            .search(&root, ".pdf orchid", None)
            .unwrap()
            .results
            .is_empty());
        fs::remove_file(root.join(path)).unwrap();
        index.reconcile(&root).unwrap();
        assert!(index
            .search(&root, ".pdf semaphore", None)
            .unwrap()
            .results
            .is_empty());
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn persists_image_text_and_discards_results_from_an_older_revision() {
        let (base, root) = fixture("image-text");
        let path = "scan.png";
        write_note(&root, path, "fixture");
        let mut index = open_index(&root);
        index.attachment_worker = None;
        index.ocr_unavailable = true;
        let job = |index: &SearchIndex| {
            index.conn.query_row(
            "SELECT id, relative_path, modified_at, size_bytes FROM notes WHERE relative_path = ?1",
            [path],
            |row| Ok(Job { id: row.get(0)?, path: row.get(1)?, modified_at: row.get(2)?, size: row.get(3)? }),
        ).unwrap()
        };
        let initial_job = job(&index);
        index
            .store_attachment_text(job(&index), Ok("Récépissé turquoise".into()))
            .unwrap();
        drop(index);
        let mut index = open_index(&root);
        let result = index.search(&root, ".png recepisse", None).unwrap();
        assert_eq!(result.results[0].kind, SearchKind::Image);
        assert!(result.results[0]
            .snippet
            .iter()
            .any(|segment| segment.matched && segment.text == "Récépissé"));

        write_note(&root, path, "replacement with a different size");
        index.ocr_unavailable = true;
        index.reconcile(&root).unwrap();
        index
            .store_attachment_text(initial_job, Ok("Récépissé turquoise".into()))
            .unwrap();
        assert!(index
            .search(&root, ".png recepisse", None)
            .unwrap()
            .results
            .is_empty());
        index
            .store_attachment_text(job(&index), Ok("Montgolfière".into()))
            .unwrap();
        assert_eq!(
            index.search(&root, "montgolfiere", None).unwrap().results[0].relative_path,
            path
        );
        drop(index);
        fs::remove_dir_all(base).unwrap();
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

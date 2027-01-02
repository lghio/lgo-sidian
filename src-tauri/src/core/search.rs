use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError};
use std::sync::Arc;
use std::time::{Duration, Instant};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use super::attachment_text::{
    self, Extracted, Job, Outcome, Page, OCR_MISSING_ENGINE, OCR_MISSING_TOO_LARGE,
};
use super::note::{read_public_note, MAX_NOTE_BYTES};
use super::ocr::OcrConfig;
use super::types::{NoteContent, NoteMeta};
use super::vault::{is_public_component, is_public_note_name, list_searchable_files};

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
const RECENT_FILE_LIMIT: usize = 10;
const MAX_RECENT_PATH_BYTES: usize = 4096;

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
    /// 1-based PDF page holding the snippet (absent for notes, images and name matches).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    /// The snippet comes from local OCR (image or scanned PDF page).
    #[serde(default)]
    pub ocr: bool,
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

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum IndexStatus {
    Unavailable,
    Ready {
        markdown: u64,
        pdf: PdfIndexStatus,
        images: ImageIndexStatus,
        #[serde(rename = "recentFiles")]
        recent_files: Vec<String>,
    },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfIndexStatus {
    pub indexed: u64,
    pub completed: u64,
    pub pending: u64,
    pub failed: u64,
    pub ocr_unavailable: u64,
    pub ocr_limited: u64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageIndexStatus {
    pub indexed: u64,
    pub completed: u64,
    pub pending: u64,
    pub failed: u64,
    pub unavailable: u64,
    pub not_applicable: u64,
}

pub struct SearchIndex {
    conn: Connection,
    dirty: bool,
    attachment_worker: Option<Receiver<Outcome>>,
    ocr_unavailable: bool,
    /// Raised to stop the running worker (rebuild, vault change, exit).
    cancel: Arc<AtomicBool>,
    ocr: OcrConfig,
}

/// Cached extraction usable without running the worker again.
const MAX_CACHED_PER_POLL: usize = 512;

impl Drop for SearchIndex {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}

#[derive(Clone, Copy)]
struct TermMatch {
    distance: usize,
    in_title: bool,
    ocr: bool,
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
        let mut conn = Connection::open(path).map_err(|error| error.to_string())?;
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
        }
        if version <= 2 {
            // v3: PDF text page by page, OCR flags and an extraction cache keyed by
            // path + mtime + size that survives « Reconstruire l'index ».
            conn.execute_batch(
                "BEGIN;
                ALTER TABLE notes ADD COLUMN attachment_ocr_missing INTEGER NOT NULL DEFAULT 0;
                CREATE TABLE attachment_pages (
                    note_id INTEGER NOT NULL,
                    page INTEGER NOT NULL,
                    ocr INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    PRIMARY KEY(note_id, page)
                );
                CREATE TABLE attachment_cache (
                    relative_path TEXT PRIMARY KEY,
                    modified_at TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    failed INTEGER NOT NULL,
                    ocr_missing INTEGER NOT NULL,
                    pages TEXT NOT NULL
                );
                UPDATE notes SET attachment_text = NULL, attachment_failed = 0 WHERE extension = 'pdf';
                PRAGMA user_version = 3;
                COMMIT;",
            )
            .map_err(|error| error.to_string())?;
        } else if version > 5 {
            return Err("unsupported_search_index_version".into());
        }
        if version <= 3 {
            // v4 keeps native PDF text and OCR text separate. Existing v3 cache
            // entries are re-extracted so they cannot be misclassified as native.
            conn.execute_batch(
                "BEGIN;
                ALTER TABLE attachment_pages ADD COLUMN native_text TEXT NOT NULL DEFAULT '';
                ALTER TABLE attachment_pages ADD COLUMN ocr_text TEXT NOT NULL DEFAULT '';
                ALTER TABLE attachment_pages ADD COLUMN source_type TEXT NOT NULL DEFAULT 'pdf_text';
                ALTER TABLE attachment_pages ADD COLUMN confidence REAL;
                ALTER TABLE attachment_pages ADD COLUMN bbox TEXT;
                CREATE TABLE ocr_terms (
                    term TEXT NOT NULL,
                    note_id INTEGER NOT NULL,
                    PRIMARY KEY(term, note_id)
                );
                CREATE INDEX ocr_terms_length_idx ON ocr_terms(length(term));
                CREATE VIRTUAL TABLE ocr_fts USING fts5(content_norm, note_id UNINDEXED);
                UPDATE notes SET attachment_text = NULL, attachment_failed = 0;
                DELETE FROM attachment_cache;
                PRAGMA user_version = 4;
                COMMIT;",
            )
            .map_err(|error| error.to_string())?;
        }
        if version <= 4 {
            migrate_indexing_order(&mut conn).map_err(|error| error.to_string())?;
        }
        // Pages skipped for lack of an OCR engine are retried once per session.
        conn.execute(
            "UPDATE notes SET attachment_text = NULL, attachment_failed = 0
             WHERE attachment_ocr_missing = ?1",
            [OCR_MISSING_ENGINE],
        )
        .map_err(|error| error.to_string())?;
        Ok(Self {
            conn,
            dirty: false,
            attachment_worker: None,
            ocr_unavailable: false,
            cancel: Arc::new(AtomicBool::new(false)),
            ocr: OcrConfig::default(),
        })
    }

    pub fn open_or_reconcile(path: &Path, root: &Path) -> Result<(Self, ReindexStatus), String> {
        Self::open_or_reconcile_with(path, root, OcrConfig::default())
    }

    pub fn open_or_reconcile_with(
        path: &Path,
        root: &Path,
        ocr: OcrConfig,
    ) -> Result<(Self, ReindexStatus), String> {
        ensure_index_location(path, root)?;
        match Self::open(path) {
            Ok(mut index) => {
                index.ocr = ocr.clone();
                if let Ok(status) = index.reconcile(root) {
                    return Ok((index, status));
                }
            }
            Err(_) => {}
        }
        // Le fichier est dérivé : le conserver en quarantaine puis reconstruire ne touche jamais aux sources.
        quarantine_index(path)?;
        let mut index = Self::open(path)?;
        index.ocr = ocr;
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

    pub(super) fn index_status(&self) -> IndexStatus {
        if self.dirty || !self.conn.is_autocommit() {
            return IndexStatus::Unavailable;
        }
        self.read_index_status().unwrap_or(IndexStatus::Unavailable)
    }

    fn read_index_status(&self) -> rusqlite::Result<IndexStatus> {
        // Keep counts and paths on the same committed SQLite snapshot.
        let tx = self.conn.unchecked_transaction()?;
        let recent_files = recent_indexed_paths(&tx)?;
        // Only NULL means extraction is outstanding; a successful empty result
        // has non-NULL text. PDF OCR flags may also survive a reset to pending.
        let status = tx
            .query_row(
                "WITH entries AS (
                    SELECT extension, attachment_ocr_missing,
                        CASE WHEN extension = 'svg' THEN 'not_applicable'
                             WHEN attachment_failed THEN 'failed'
                             WHEN attachment_text IS NULL THEN 'pending'
                             ELSE 'completed' END AS processing
                    FROM notes
                 )
                 SELECT count(*) FILTER (WHERE extension = 'md'),
                        count(*) FILTER (WHERE extension = 'pdf'),
                        count(*) FILTER (WHERE extension = 'pdf' AND processing = 'completed'),
                        count(*) FILTER (WHERE extension = 'pdf' AND processing = 'pending'),
                        count(*) FILTER (WHERE extension = 'pdf' AND processing = 'failed'),
                        count(*) FILTER (WHERE extension = 'pdf' AND processing = 'completed'
                                         AND attachment_ocr_missing = ?1),
                        count(*) FILTER (WHERE extension = 'pdf' AND processing = 'completed'
                                         AND attachment_ocr_missing = ?2),
                        count(*) FILTER (WHERE extension NOT IN ('md', 'pdf')),
                        count(*) FILTER (WHERE extension NOT IN ('md', 'pdf') AND processing = 'completed'),
                        count(*) FILTER (WHERE extension NOT IN ('md', 'pdf') AND processing = 'pending'),
                        count(*) FILTER (WHERE extension NOT IN ('md', 'pdf') AND processing = 'failed'),
                        count(*) FILTER (WHERE extension = 'svg')
                 FROM entries",
                [OCR_MISSING_ENGINE, OCR_MISSING_TOO_LARGE],
                |row| {
                    let waiting = row.get(9)?;
                    Ok(IndexStatus::Ready {
                        markdown: row.get(0)?,
                        pdf: PdfIndexStatus {
                            indexed: row.get(1)?,
                            completed: row.get(2)?,
                            pending: row.get(3)?,
                            failed: row.get(4)?,
                            ocr_unavailable: row.get(5)?,
                            ocr_limited: row.get(6)?,
                        },
                        images: ImageIndexStatus {
                            indexed: row.get(7)?,
                            completed: row.get(8)?,
                            pending: if self.ocr_unavailable { 0 } else { waiting },
                            failed: row.get(10)?,
                            unavailable: if self.ocr_unavailable { waiting } else { 0 },
                            not_applicable: row.get(11)?,
                        },
                        recent_files,
                    })
                },
            )?;
        tx.commit()?;
        Ok(status)
    }

    pub fn rebuild(&mut self, root: &Path) -> Result<ReindexStatus, String> {
        let files = list_searchable_files(root)?;
        self.stop_worker();
        self.ocr_unavailable = false;
        let result = (|| {
            let tx = self.conn.transaction().map_err(|error| error.to_string())?;
            tx.execute_batch("DELETE FROM terms; DELETE FROM ocr_terms; DELETE FROM ocr_fts; DELETE FROM notes_fts; DELETE FROM attachment_pages; DELETE FROM notes;")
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
                self.prune_cache()?;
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
        self.prune_cache()?;
        self.poll_attachment_text(root)?;
        Ok(status(&files))
    }

    /// Drops cache entries of files that left the vault (bounded growth).
    fn prune_cache(&mut self) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM attachment_cache WHERE relative_path NOT IN (SELECT relative_path FROM notes)",
                [],
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    /// Stops the background worker and waits briefly for its OCR child to be killed.
    pub fn stop_worker(&mut self) {
        self.cancel.store(true, Ordering::Release);
        if let Some(worker) = self.attachment_worker.take() {
            let deadline = Instant::now() + Duration::from_secs(2);
            while let Some(left) = deadline.checked_duration_since(Instant::now()) {
                match worker.recv_timeout(left) {
                    Ok(_) => {}
                    Err(RecvTimeoutError::Disconnected | RecvTimeoutError::Timeout) => break,
                }
            }
        }
        self.cancel = Arc::new(AtomicBool::new(false));
    }

    pub fn upsert_attachment(&mut self, meta: &NoteMeta) -> Result<(), String> {
        let tx = self.conn.transaction().map_err(|error| error.to_string())?;
        upsert_attachment_tx(&tx, meta)?;
        tx.commit().map_err(|error| error.to_string())
    }

    pub fn poll_attachment_text(&mut self, root: &Path) -> Result<(), String> {
        while let Some(worker) = &self.attachment_worker {
            match worker.try_recv() {
                Ok(Outcome::Text(job, result)) => self.store_attachment_text(root, job, result)?,
                Ok(Outcome::OcrUnavailable) => {
                    self.ocr_unavailable = true;
                    eprintln!("Image OCR unavailable: no local OCR engine or language installed");
                }
                Err(TryRecvError::Disconnected) => self.attachment_worker = None,
                Err(TryRecvError::Empty) => return Ok(()),
            }
        }
        // Cache hits (same path + mtime + size) never run extraction/OCR again, even
        // after « Reconstruire l'index ». Entries that lacked an OCR engine are reused
        // only once the engine is known to be still missing this session.
        let cached = {
            let mut statement = self
                .conn
                .prepare(
                    "SELECT notes.id, notes.relative_path, notes.modified_at, notes.size_bytes,
                            cache.failed, cache.ocr_missing, cache.pages
                     FROM notes JOIN attachment_cache AS cache
                       ON cache.relative_path = notes.relative_path
                      AND cache.modified_at = notes.modified_at
                      AND cache.size_bytes = notes.size_bytes
                     WHERE notes.extension != 'md' AND notes.attachment_text IS NULL
                       AND (cache.ocr_missing != ?1 OR ?2)
                     ORDER BY notes.id LIMIT ?3",
                )
                .map_err(|error| error.to_string())?;
            let rows = statement
                .query_map(
                    rusqlite::params![
                        OCR_MISSING_ENGINE,
                        self.ocr_unavailable,
                        MAX_CACHED_PER_POLL
                    ],
                    |row| {
                        let job = Job {
                            id: row.get(0)?,
                            path: row.get(1)?,
                            modified_at: row.get(2)?,
                            size: row.get(3)?,
                        };
                        let failed: bool = row.get(4)?;
                        let ocr_missing: u8 = row.get(5)?;
                        let pages: String = row.get(6)?;
                        Ok((job, failed, ocr_missing, pages))
                    },
                )
                .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
                .map_err(|error| error.to_string())?;
            rows
        };
        let cached_count = cached.len();
        if cached_count != 0 {
            let tx = self.conn.transaction().map_err(|error| error.to_string())?;
            for (job, failed, ocr_missing, pages) in cached {
                let result = if failed {
                    Err("cached_failure")
                } else {
                    serde_json::from_str::<Vec<Page>>(&pages)
                        .map(|pages| Extracted { pages, ocr_missing })
                        .map_err(|_| "cached_failure")
                };
                store_extraction(&tx, &job, &result)?;
            }
            tx.commit().map_err(|error| error.to_string())?;
            if cached_count == MAX_CACHED_PER_POLL {
                return Ok(());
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
        drop(statement);
        if !jobs.is_empty() {
            self.cancel = Arc::new(AtomicBool::new(false));
            self.attachment_worker = Some(attachment_text::start(
                root.to_path_buf(),
                jobs,
                self.ocr.clone(),
                Arc::clone(&self.cancel),
            )?);
        }
        Ok(())
    }

    fn store_attachment_text(
        &mut self,
        root: &Path,
        job: Job,
        result: Result<Extracted, &'static str>,
    ) -> Result<(), String> {
        // OCR can outlive a file replacement or rename; verify the public path and
        // current mtime/size again before applying either the index or its cache.
        if !super::attachments::attachment_revision(root, &job.path)
            .is_ok_and(|(modified, size)| modified == job.modified_at && size == job.size)
        {
            return Ok(());
        }
        if let Err(code) = &result {
            eprintln!("Could not index attachment text: {code}");
        }
        let tx = self.conn.transaction().map_err(|error| error.to_string())?;
        if store_extraction(&tx, &job, &result)? {
            let (failed, ocr_missing, pages) = match &result {
                Ok(extracted) => (
                    false,
                    extracted.ocr_missing,
                    serde_json::to_string(&extracted.pages).map_err(|error| error.to_string())?,
                ),
                Err(_) => (true, 0, "[]".to_owned()),
            };
            tx.execute(
                "INSERT OR REPLACE INTO attachment_cache(relative_path, modified_at, size_bytes, failed, ocr_missing, pages)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![job.path, job.modified_at, job.size, failed, ocr_missing, pages],
            )
            .map_err(|error| error.to_string())?;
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
                    .prepare(
                        "SELECT term FROM (
                        SELECT term, note_id FROM terms
                        UNION SELECT term, note_id FROM ocr_terms
                     ) WHERE length(term) BETWEEN ?1 AND ?2
                      AND (?3 IS NULL OR note_id IN (SELECT id FROM notes WHERE extension = ?3))",
                    )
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
                    .prepare("SELECT note_id, in_title, is_ocr FROM (
                                SELECT note_id, in_title, 0 AS is_ocr FROM terms WHERE term = ?1
                                UNION ALL
                                SELECT note_id, 0 AS in_title, 1 AS is_ocr FROM ocr_terms WHERE term = ?1
                              ) WHERE (?2 IS NULL OR note_id IN (SELECT id FROM notes WHERE extension = ?2))")
                    .map_err(|error| error.to_string())?;
                let rows = statement
                    .query_map(rusqlite::params![variant, extension], |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, i32>(1)? != 0,
                            row.get::<_, bool>(2)?,
                        ))
                    })
                    .map_err(|error| error.to_string())?;
                for row in rows {
                    postings += 1;
                    if postings > MAX_POSTINGS_PER_TERM {
                        truncated = true;
                        break 'variants;
                    }
                    let (id, in_title, ocr) = row.map_err(|error| error.to_string())?;
                    if !matches.contains_key(&id) && matches.len() >= MAX_CANDIDATE_NOTES {
                        truncated = true;
                        continue;
                    }
                    let entry = matches.entry(id).or_insert_with(|| vec![None; terms.len()]);
                    let replace = entry[term_index]
                        .map(|old| {
                            (!ocr && old.ocr)
                                || (ocr == old.ocr
                                    && (distance < old.distance
                                        || (distance == old.distance && in_title && !old.in_title)))
                        })
                        .unwrap_or(true);
                    if replace {
                        entry[term_index] = Some(TermMatch {
                            distance,
                            in_title,
                            ocr,
                        });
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
                            ocr: false,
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
        let (title_phrases, content_phrases, ocr_phrases) = if terms.is_empty() {
            (HashSet::new(), HashSet::new(), HashSet::new())
        } else {
            (
                self.phrase_matches(&phrase, "title_norm")?,
                self.phrase_matches(&phrase, "content_norm")?,
                self.phrase_matches_ocr(&phrase)?,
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
            let native_matched = found
                .iter()
                .filter_map(|value| *value)
                .filter(|value| !value.ocr)
                .count() as i32;
            let ocr_matched = matched as i32 - native_matched;
            let mut score =
                native_matched * 1_000 + ocr_matched * 600 + exact * 100 + in_title * 40
                    - distance * 10;
            if title_phrases.contains(id) {
                score += 500;
            }
            if content_phrases.contains(id) {
                score += 200;
            }
            if ocr_phrases.contains(id) {
                score += 100;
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
            let mut page = None;
            let mut ocr = false;
            let mut snippet = Vec::new();
            match candidate.kind {
                SearchKind::Markdown => {
                    let Ok(Some(note)) =
                        read_public_note(root, &candidate.relative_path, MAX_NOTE_BYTES)
                    else {
                        continue;
                    };
                    snippet = build_snippet(&note.content, &terms, SNIPPET_CHARS);
                }
                SearchKind::Image | SearchKind::Pdf => {
                    let mut statement = self
                        .conn
                        .prepare_cached(
                            "SELECT page, native_text, ocr_text FROM attachment_pages
                             WHERE note_id = ?1 ORDER BY ocr, page",
                        )
                        .map_err(|error| error.to_string())?;
                    let pages = statement
                        .query_map([candidate.id], |row| {
                            Ok((
                                row.get::<_, u32>(0)?,
                                row.get::<_, String>(1)?,
                                row.get::<_, String>(2)?,
                            ))
                        })
                        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
                        .map_err(|error| error.to_string())?;
                    for (number, native_text, ocr_text) in pages {
                        let native_segments = build_snippet(&native_text, &terms, SNIPPET_CHARS);
                        if native_segments.iter().any(|segment| segment.matched) {
                            page = (number > 0).then_some(number);
                            ocr = false;
                            snippet = native_segments;
                            break;
                        }
                        let ocr_segments = build_snippet(&ocr_text, &terms, SNIPPET_CHARS);
                        if ocr_segments.iter().any(|segment| segment.matched) {
                            page = (number > 0).then_some(number);
                            ocr = true;
                            snippet = ocr_segments;
                            break;
                        }
                    }
                }
            }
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
                page,
                ocr,
            });
        }
        let (ocr_pending, ocr_failed, pdf_pending, pdf_failed, pdf_ocr_missing) = self
            .conn
            .query_row(
                "SELECT count(*) FILTER (WHERE extension != 'pdf' AND attachment_text IS NULL),
                    count(*) FILTER (WHERE extension != 'pdf' AND attachment_failed),
                    count(*) FILTER (WHERE extension = 'pdf' AND attachment_text IS NULL),
                    count(*) FILTER (WHERE extension = 'pdf' AND attachment_failed),
                    count(*) FILTER (WHERE extension = 'pdf' AND attachment_ocr_missing = ?2)
             FROM notes WHERE extension != 'md' AND (?1 IS NULL OR extension = ?1)",
                rusqlite::params![extension, OCR_MISSING_ENGINE],
                |row| {
                    Ok((
                        row.get::<_, usize>(0)?,
                        row.get::<_, usize>(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get::<_, usize>(4)?,
                    ))
                },
            )
            .map_err(|error| error.to_string())?;
        Ok(SearchResponse {
            results,
            truncated,
            ocr_pending,
            ocr_failed,
            ocr_unavailable: self.ocr_unavailable && (ocr_pending > 0 || pdf_ocr_missing > 0),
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

    fn phrase_matches_ocr(&self, phrase: &str) -> Result<HashSet<i64>, String> {
        let escaped = phrase.replace('"', "\"\"");
        let match_query = format!("content_norm : \"{escaped}\"");
        let mut statement = self
            .conn
            .prepare("SELECT rowid FROM ocr_fts WHERE ocr_fts MATCH ?1")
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

/// Writes an extraction result if the row still describes the same file revision.
/// Returns whether it was applied (stale results from an older revision are dropped).
fn store_extraction(
    tx: &Transaction,
    job: &Job,
    result: &Result<Extracted, &'static str>,
) -> Result<bool, String> {
    let (pages, ocr_missing, failed): (&[Page], u8, bool) = match result {
        Ok(extracted) => (&extracted.pages, extracted.ocr_missing, false),
        Err(_) => (&[], 0, true),
    };
    let text = pages
        .iter()
        .map(|page| page.text.as_str())
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let native_text = pages
        .iter()
        .map(|page| page.native_text.as_str())
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let ocr_text = pages
        .iter()
        .map(|page| page.ocr_text.as_str())
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let updated = tx
        .execute(
            "UPDATE notes SET attachment_text = ?1, attachment_failed = ?2, attachment_ocr_missing = ?3
             WHERE id = ?4 AND relative_path = ?5 AND modified_at = ?6 AND size_bytes = ?7 AND attachment_text IS NULL",
            rusqlite::params![text, failed, ocr_missing, job.id, job.path, job.modified_at, job.size],
        )
        .map_err(|error| error.to_string())?;
    if updated == 0 {
        return Ok(false);
    }
    tx.execute("DELETE FROM attachment_pages WHERE note_id = ?1", [job.id])
        .map_err(|error| error.to_string())?;
    for page in pages.iter().filter(|page| !page.text.is_empty()) {
        tx.execute(
            "INSERT OR REPLACE INTO attachment_pages(
                note_id, page, ocr, text, native_text, ocr_text, source_type, confidence, bbox
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                job.id,
                page.number,
                page.ocr,
                page.text,
                page.native_text,
                page.ocr_text,
                page.source_type,
                page.confidence,
                page.bbox
                    .map(|bbox| serde_json::to_string(&bbox))
                    .transpose()
                    .map_err(|error| error.to_string())?,
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    index_attachment_content(tx, job.id, &native_text, &ocr_text)?;
    Ok(true)
}

fn migrate_indexing_order(conn: &mut Connection) -> rusqlite::Result<()> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    // Recheck after taking the writer lock: another connection may have just migrated v4.
    let version: u32 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version == 4 {
        // Existing rows have no known indexing order; leave them NULL.
        tx.execute_batch(
            "ALTER TABLE notes ADD COLUMN indexed_order INTEGER;
             CREATE UNIQUE INDEX notes_indexed_order_idx ON notes(indexed_order)
                 WHERE indexed_order IS NOT NULL;
             PRAGMA user_version = 5;",
        )?;
    }
    tx.commit()
}

fn recent_indexed_paths(tx: &Transaction) -> rusqlite::Result<Vec<String>> {
    let mut statement = tx.prepare(
        "SELECT relative_path FROM notes
         WHERE indexed_order IS NOT NULL AND length(CAST(relative_path AS BLOB)) <= ?1
         ORDER BY indexed_order DESC",
    )?;
    let mut rows = statement.query([MAX_RECENT_PATH_BYTES])?;
    let mut paths = Vec::with_capacity(RECENT_FILE_LIMIT);
    while paths.len() < RECENT_FILE_LIMIT {
        let Some(row) = rows.next()? else { break };
        let path: String = row.get(0)?;
        let name = path.rsplit('/').next().unwrap_or("");
        if path.split('/').all(is_public_component)
            && (is_public_note_name(name) || super::attachments::attachment_mime(name).is_some())
        {
            paths.push(path);
        }
    }
    Ok(paths)
}

fn record_indexing(tx: &Transaction, id: i64) -> Result<(), String> {
    // The FTS write holds the writer lock. Only extant rows determine the next order.
    tx.execute(
        "UPDATE notes SET indexed_order = (
            SELECT coalesce(max(indexed_order), 0) + 1 FROM notes WHERE indexed_order IS NOT NULL
         ) WHERE id = ?1",
        [id],
    )
    .map(|_| ())
    .map_err(|error| error.to_string())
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
         extension = excluded.extension, size_bytes = excluded.size_bytes, attachment_text = NULL, attachment_failed = 0,
         attachment_ocr_missing = 0 RETURNING id",
        rusqlite::params![path, title, modified_at, ext, size], |row| row.get::<_, i64>(0),
    ).map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM terms WHERE note_id = ?1", [id])
        .map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM ocr_terms WHERE note_id = ?1", [id])
        .map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM ocr_fts WHERE rowid = ?1", [id])
        .map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM attachment_pages WHERE note_id = ?1", [id])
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
    record_indexing(tx, id)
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

fn index_attachment_content(
    tx: &Transaction,
    id: i64,
    native_text: &str,
    ocr_text: &str,
) -> Result<(), String> {
    let native = normalize_text(native_text);
    let ocr = normalize_text(ocr_text);
    // An OCR retry can reapply unchanged native text. Only a searchable change
    // in a text channel advances the order, not an empty or failed extraction.
    let adds_text = tx
        .query_row(
            "SELECT (?2 AND EXISTS(
                        SELECT 1 FROM notes_fts WHERE rowid = ?1 AND content_norm IS NOT ?3
                    )) OR (?4 AND NOT EXISTS(
                        SELECT 1 FROM ocr_fts WHERE rowid = ?1 AND content_norm IS ?5
                    ))",
            rusqlite::params![
                id,
                native.chars().any(char::is_alphanumeric),
                native,
                ocr.chars().any(char::is_alphanumeric),
                ocr,
            ],
            |row| row.get::<_, bool>(0),
        )
        .map_err(|error| error.to_string())?;
    tx.execute(
        "DELETE FROM terms WHERE note_id = ?1 AND in_title = 0",
        [id],
    )
    .map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM ocr_terms WHERE note_id = ?1", [id])
        .map_err(|error| error.to_string())?;
    tx.execute("DELETE FROM ocr_fts WHERE rowid = ?1", [id])
        .map_err(|error| error.to_string())?;
    tx.execute(
        "UPDATE notes_fts SET content_norm = ?1 WHERE rowid = ?2",
        rusqlite::params![native, id],
    )
    .map_err(|error| error.to_string())?;
    index_terms(tx, id, &native, false)?;
    if !ocr.is_empty() {
        for term in tokenize(&ocr).into_iter().collect::<HashSet<_>>() {
            tx.execute(
                "INSERT OR REPLACE INTO ocr_terms(term, note_id) VALUES(?1, ?2)",
                rusqlite::params![term, id],
            )
            .map_err(|error| error.to_string())?;
        }
        tx.execute(
            "INSERT INTO ocr_fts(rowid, content_norm, note_id) VALUES(?1, ?2, ?1)",
            rusqlite::params![id, ocr],
        )
        .map_err(|error| error.to_string())?;
    }
    if adds_text {
        record_indexing(tx, id)?;
    }
    Ok(())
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
        tx.execute("DELETE FROM ocr_terms WHERE note_id = ?1", [id])
            .map_err(|error| error.to_string())?;
        tx.execute("DELETE FROM ocr_fts WHERE rowid = ?1", [id])
            .map_err(|error| error.to_string())?;
        tx.execute("DELETE FROM notes_fts WHERE rowid = ?1", [id])
            .map_err(|error| error.to_string())?;
        tx.execute("DELETE FROM attachment_pages WHERE note_id = ?1", [id])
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

    fn recent_files(index: &SearchIndex) -> Vec<String> {
        let IndexStatus::Ready { recent_files, .. } = index.index_status() else {
            panic!("expected a readable snapshot");
        };
        recent_files
    }

    fn note_at(path: &str, mtime: &str) -> NoteContent {
        NoteContent {
            relative_path: path.into(),
            content: "fixture text".into(),
            modified_at: mtime.into(),
            revision: String::new(),
        }
    }

    #[test]
    fn index_status_reads_committed_snapshot_without_writes_or_polling() {
        let fixture = tempfile::tempdir().unwrap();
        let path = fixture.path().join("index.sqlite3");
        let mut index = SearchIndex::open(&path).unwrap();
        index.conn.execute_batch("PRAGMA query_only = ON").unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        assert!(sender.send(Outcome::OcrUnavailable).is_ok());
        index.attachment_worker = Some(receiver);

        let mut writer = Connection::open(&path).unwrap();
        let tx = writer.transaction().unwrap();
        upsert_tx(&tx, &note_at("Committed.md", "")).unwrap();
        tx.execute_batch(
            "INSERT INTO notes(relative_path, title, modified_at, extension)
             VALUES ('Waiting.png', '', '', 'png');",
        )
        .unwrap();
        let waiting = || match index.index_status() {
            IndexStatus::Ready {
                markdown,
                images,
                recent_files,
                ..
            } => (markdown, images.pending, images.unavailable, recent_files),
            _ => panic!("expected a readable snapshot"),
        };
        assert_eq!(waiting(), (0, 0, 0, vec![]));
        tx.commit().unwrap();
        assert_eq!(waiting(), (1, 1, 0, vec!["Committed.md".to_string()]));
        let read_tx = index.conn.unchecked_transaction().unwrap();
        assert_eq!(index.index_status(), IndexStatus::Unavailable);
        read_tx.rollback().unwrap();
        assert!(matches!(
            index.attachment_worker.as_ref().unwrap().try_recv(),
            Ok(Outcome::OcrUnavailable)
        ));
    }

    #[test]
    fn index_status_v4_upgrade_preserves_search_without_backfilling_order() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("vault");
        let path = fixture.path().join("index.sqlite3");
        write_note(&root, "Legacy.md", "searchable legacy fixture");
        let (index, _) = SearchIndex::open_or_reconcile(&path, &root).unwrap();
        index
            .conn
            .execute_batch(
                "DROP INDEX notes_indexed_order_idx;
                 ALTER TABLE notes DROP COLUMN indexed_order;
                 PRAGMA user_version = 4;",
            )
            .unwrap();
        drop(index);

        let (mut index, _) = SearchIndex::open_or_reconcile(&path, &root).unwrap();
        let version: u32 = index
            .conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 5);
        assert!(recent_files(&index).is_empty());
        assert_eq!(
            index.search(&root, "legacy", None).unwrap().results[0].relative_path,
            "Legacy.md"
        );
        index.upsert_note(&note_at("Legacy.md", "older")).unwrap();
        assert_eq!(recent_files(&index), ["Legacy.md"]);
    }

    #[test]
    fn index_status_recent_order_persists_and_excludes_unsafe_or_rolled_back_paths() {
        let fixture = tempfile::tempdir().unwrap();
        let path = fixture.path().join("index.sqlite3");
        let mut index = SearchIndex::open(&path).unwrap();
        for id in 0..12 {
            index
                .upsert_note(&note_at(
                    &format!("Folder/{id}.md"),
                    &format!("2026-01-{:02}T00:00:00Z", 12 - id),
                ))
                .unwrap();
        }
        index.upsert_note(&note_at("Folder/5.md", "2000")).unwrap();
        let mut expected = ["5", "11", "10", "9", "8", "7", "6", "4", "3", "2"]
            .map(|id| format!("Folder/{id}.md"))
            .to_vec();
        let long_path = format!("{}overflow.md", "é/".repeat(MAX_RECENT_PATH_BYTES / 3));
        assert!(long_path.chars().count() < MAX_RECENT_PATH_BYTES);
        for invalid in [
            "../Private.md",
            ".obsidian/Private.md",
            "/Absolute.md",
            "C:/Absolute.md",
            "Folder\\Unnormalized.md",
            "Draft.tmp.md",
            &long_path,
        ] {
            index.upsert_note(&note_at(invalid, "")).unwrap();
        }
        let tx = index.conn.transaction().unwrap();
        upsert_tx(&tx, &note_at("Rolled back.md", "")).unwrap();
        upsert_tx(&tx, &note_at("Folder/2.md", "2001")).unwrap();
        tx.rollback().unwrap();
        assert_eq!(recent_files(&index), expected);
        drop(index);

        let mut index = SearchIndex::open(&path).unwrap();
        assert_eq!(recent_files(&index), expected);
        index.remove_note("Folder/5.md").unwrap();
        expected.remove(0);
        expected.push("Folder/1.md".into());
        assert_eq!(recent_files(&index), expected);

        let root = fixture.path().join("vault");
        write_note(&root, "Rebuilt.md", "fixture only");
        index.rebuild(&root).unwrap();
        assert_eq!(recent_files(&index), ["Rebuilt.md"]);
    }

    #[test]
    fn index_status_attachment_recency_requires_new_searchable_text() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("vault");
        let mut index = SearchIndex::open(&fixture.path().join("index.sqlite3")).unwrap();
        for path in ["Text.png", "Empty.png", "Failed.png", "Stale.png"] {
            write_note(&root, path, "fixture only");
        }
        for file in list_searchable_files(&root).unwrap() {
            index.upsert_attachment(&file).unwrap();
        }
        let job = |index: &SearchIndex, path: &str| {
            index
                .conn
                .query_row(
                    "SELECT id, relative_path, modified_at, size_bytes FROM notes WHERE relative_path = ?1",
                    [path],
                    |row| {
                        Ok(Job {
                            id: row.get(0)?,
                            path: row.get(1)?,
                            modified_at: row.get(2)?,
                            size: row.get(3)?,
                        })
                    },
                )
                .unwrap()
        };
        index.upsert_note(&note_at("Marker.md", "")).unwrap();
        let initial = recent_files(&index);
        assert_eq!(
            initial,
            ["Marker.md", "Text.png", "Stale.png", "Failed.png", "Empty.png"]
        );

        let stale = job(&index, "Stale.png");
        write_note(&root, "Stale.png", "changed fixture size");
        for (job, result) in [
            (job(&index, "Empty.png"), Ok(Extracted::image(" \n!? "))),
            (job(&index, "Failed.png"), Err("fixture_failure")),
            (stale, Ok(Extracted::image("stale text"))),
        ] {
            index.store_attachment_text(&root, job, result).unwrap();
            assert_eq!(recent_files(&index), initial);
        }

        let extracted = Extracted::image("searchable text");
        index
            .store_attachment_text(&root, job(&index, "Text.png"), Ok(extracted.clone()))
            .unwrap();
        assert_eq!(recent_files(&index)[..2], ["Text.png", "Marker.md"]);

        // Model a pending retry with the previous FTS text still present.
        index.upsert_note(&note_at("Marker.md", "")).unwrap();
        index
            .conn
            .execute(
                "UPDATE notes SET attachment_text = NULL WHERE relative_path = 'Text.png'",
                [],
            )
            .unwrap();
        index
            .store_attachment_text(&root, job(&index, "Text.png"), Ok(extracted))
            .unwrap();
        assert_eq!(recent_files(&index), initial);
    }

    #[test]
    fn index_status_does_not_repair_a_dirty_or_unreadable_index() {
        let fixture = tempfile::tempdir().unwrap();
        let mut index = SearchIndex::open(&fixture.path().join("index.sqlite3")).unwrap();
        index.mark_dirty();
        assert_eq!(index.index_status(), IndexStatus::Unavailable);
        assert!(index.dirty);
        index.dirty = false;
        index.conn.execute_batch("DROP TABLE notes").unwrap();
        assert_eq!(index.index_status(), IndexStatus::Unavailable);
        assert!(index.conn.prepare("SELECT * FROM notes").is_err());
    }

    #[test]
    fn index_status_partitions_attachments_and_keeps_pdf_ocr_subsets() {
        let fixture = tempfile::tempdir().unwrap();
        let mut index = SearchIndex::open(&fixture.path().join("index.sqlite3")).unwrap();
        let tx = index.conn.transaction().unwrap();
        for (id, (extension, text, failed, missing)) in [
            ("md", None, false, 0),
            ("pdf", Some("native"), false, 0),
            ("pdf", Some(""), false, 0),
            ("pdf", Some(""), false, OCR_MISSING_ENGINE),
            ("pdf", Some("native only"), false, OCR_MISSING_TOO_LARGE),
            ("pdf", None, false, 0),
            ("pdf", None, false, OCR_MISSING_ENGINE), // Retained flag during a retry.
            ("pdf", Some(""), true, 0),
            ("png", Some("recognized"), false, 0),
            ("jpg", Some(""), false, 0),
            ("webp", None, false, 0),
            ("bmp", Some(""), true, 0),
            ("gif", Some(""), true, 0), // Same failure flag for an oversized raster.
            ("svg", None, false, 0),
            ("svg", Some(""), false, 0),
        ]
        .into_iter()
        .enumerate()
        {
            tx.execute(
                "INSERT INTO notes(relative_path, title, modified_at, extension, attachment_text,
                                   attachment_failed, attachment_ocr_missing)
                 VALUES (?1, '', '', ?2, ?3, ?4, ?5)",
                rusqlite::params![format!("{id}.{extension}"), extension, text, failed, missing],
            )
            .unwrap();
        }
        tx.commit().unwrap();

        for (ocr_unavailable, pending, unavailable) in [(false, 1, 0), (true, 0, 1)] {
            index.ocr_unavailable = ocr_unavailable;
            let IndexStatus::Ready {
                markdown,
                pdf,
                images,
                recent_files,
            } = index.index_status()
            else {
                panic!("expected aggregated counts");
            };
            assert_eq!(markdown, 1);
            assert!(recent_files.is_empty());
            assert_eq!(
                pdf,
                PdfIndexStatus {
                    indexed: 7,
                    completed: 4,
                    pending: 2,
                    failed: 1,
                    ocr_unavailable: 1,
                    ocr_limited: 1,
                }
            );
            assert_eq!(
                images,
                ImageIndexStatus {
                    indexed: 7,
                    completed: 2,
                    pending,
                    failed: 2,
                    unavailable,
                    not_applicable: 2,
                }
            );
            assert_eq!(pdf.indexed, pdf.completed + pdf.pending + pdf.failed);
            assert!(pdf.ocr_unavailable + pdf.ocr_limited <= pdf.completed);
            assert_eq!(
                images.indexed,
                images.completed + images.pending + images.failed + images.unavailable
                    + images.not_applicable
            );
        }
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
             ALTER TABLE notes DROP COLUMN attachment_ocr_missing;
             DROP INDEX notes_indexed_order_idx;
             ALTER TABLE notes DROP COLUMN indexed_order;
             DROP TABLE attachment_pages;
             DROP TABLE attachment_cache;
             DROP TABLE ocr_terms;
             DROP TABLE ocr_fts;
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
        write_png(&root, path, &tdwi_image(12));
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
            .store_attachment_text(
                &root,
                job(&index),
                Ok(Extracted::image("Récépissé turquoise")),
            )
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
            .store_attachment_text(
                &root,
                initial_job,
                Ok(Extracted::image("Récépissé turquoise")),
            )
            .unwrap();
        assert!(index
            .search(&root, ".png recepisse", None)
            .unwrap()
            .results
            .is_empty());
        index
            .store_attachment_text(&root, job(&index), Ok(Extracted::image("Montgolfière")))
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

    // ---- PDF pages and OCR (fixtures generated in a temp dir, never a real vault) ----

    /// 5×7 block glyphs for « TDWI », dark on white (scanned-page fixture).
    fn tdwi_image(scale: u32) -> image::GrayImage {
        const GLYPHS: [[&str; 7]; 4] = [
            [
                "11111", "00100", "00100", "00100", "00100", "00100", "00100",
            ],
            [
                "11100", "10010", "10001", "10001", "10001", "10010", "11100",
            ],
            [
                "10001", "10001", "10001", "10101", "10101", "10101", "01010",
            ],
            [
                "01110", "00100", "00100", "00100", "00100", "00100", "01110",
            ],
        ];
        let margin = 4 * scale;
        let width = (GLYPHS.len() as u32 * 6 - 1) * scale + 2 * margin;
        let height = 7 * scale + 2 * margin;
        image::GrayImage::from_fn(width, height, |x, y| {
            let ink = x >= margin && y >= margin && {
                let (col, row) = ((x - margin) / scale, (y - margin) / scale);
                let (glyph, column) = ((col / 6) as usize, (col % 6) as usize);
                row < 7
                    && glyph < GLYPHS.len()
                    && column < 5
                    && GLYPHS[glyph][row as usize].as_bytes()[column] == b'1'
            };
            image::Luma([if ink { 0 } else { 255 }])
        })
    }

    fn write_png(root: &Path, path: &str, image: &image::GrayImage) {
        image
            .save_with_format(root.join(path), image::ImageFormat::Png)
            .unwrap();
    }

    /// Pages are either text (`Some`) or a scanned page holding `scan` as a Flate image.
    fn write_pdf_pages(root: &Path, path: &str, pages: &[Option<&str>], scan: &image::GrayImage) {
        use lopdf::{dictionary, Document, Object, Stream};

        let mut document = Document::with_version("1.7");
        let parent = document.new_object_id();
        let font = document.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let mut kids = Vec::new();
        for page in pages {
            let (content, resources) = match page {
                Some(text) => (
                    format!("BT /F1 14 Tf 50 100 Td ({text}) Tj ET"),
                    dictionary! { "Font" => dictionary! { "F1" => font } },
                ),
                None => {
                    let mut image = Stream::new(
                        dictionary! {
                            "Type" => "XObject", "Subtype" => "Image",
                            "Width" => scan.width() as i64, "Height" => scan.height() as i64,
                            "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8,
                        },
                        scan.as_raw().clone(),
                    );
                    image.compress().unwrap();
                    let image = document.add_object(image);
                    (
                        format!("q {} 0 0 {} 0 0 cm /Im1 Do Q", scan.width(), scan.height()),
                        dictionary! { "XObject" => dictionary! { "Im1" => image } },
                    )
                }
            };
            let mut content = Stream::new(dictionary! {}, content.into_bytes());
            content.compress().unwrap();
            let contents = document.add_object(content);
            kids.push(Object::from(document.add_object(dictionary! {
                "Type" => "Page", "Parent" => parent, "Contents" => contents,
                "Resources" => resources,
                "MediaBox" => vec![0.into(), 0.into(), 400.into(), 300.into()],
            })));
        }
        let count = kids.len() as i64;
        document.objects.insert(
            parent,
            Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }),
        );
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => parent });
        document.trailer.set("Root", catalog);
        document.save(root.join(path)).unwrap();
    }

    fn fake_ocr(calls: &Arc<AtomicUsize>, delay: Duration) -> OcrConfig {
        let calls = Arc::clone(calls);
        OcrConfig {
            max_file_bytes: 25 * 1024 * 1024,
            system_engine: false,
            models_dir: None,
            mock_provider: Some(Arc::new(move |input, _cancel, _deadline| {
                assert!(input.image.width() >= 200 || input.image.height() >= 100);
                assert!(matches!(input.source_type, "image" | "pdf_image"));
                assert_eq!(
                    input.page.is_some(),
                    input.source_type == "pdf_image",
                    "provider receives page metadata only for PDF image XObjects"
                );
                calls.fetch_add(1, Ordering::SeqCst);
                std::thread::sleep(delay);
                Ok(crate::core::ocr::OcrResult {
                    blocks: vec![crate::core::ocr::OcrBlock {
                        text: "Rapport TDWI trimestriel".to_owned(),
                        confidence: Some(0.42),
                        bbox: None,
                    }],
                })
            })),
        }
    }

    /// No OCR engine at all (Linux/Docker behaviour, whatever the test host).
    fn no_ocr_engine() -> OcrConfig {
        OcrConfig {
            max_file_bytes: 25 * 1024 * 1024,
            system_engine: false,
            models_dir: None,
            mock_provider: None,
        }
    }

    fn search_settled(index: &mut SearchIndex, root: &Path, query: &str) -> SearchResponse {
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        loop {
            let response = index.search(root, query, None).unwrap();
            let images_done = response.ocr_pending == 0 || response.ocr_unavailable;
            if response.pdf_pending == 0 && images_done && index.attachment_worker.is_none() {
                return response;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "attachment indexing timed out"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn open_with(root: &Path, config: OcrConfig) -> SearchIndex {
        let path = root.parent().unwrap().join("data/index.sqlite3");
        SearchIndex::open_or_reconcile_with(&path, root, config)
            .unwrap()
            .0
    }

    #[test]
    fn finds_pdf_text_on_the_matching_page() {
        let (base, root) = fixture("pdf-pages");
        let scan = tdwi_image(12);
        write_pdf_pages(
            &root,
            "Rapport.pdf",
            &[
                Some("Introduction generale"),
                Some("Conference TDWI Munich"),
                Some("Annexes"),
            ],
            &scan,
        );
        write_pdf_pages(&root, "Autre.pdf", &[Some("Budget annuel")], &scan);
        write_note(&root, "Note.md", "# Note\n\nSans rapport.");
        // Native text needs no OCR engine (default build, Linux/Docker included).
        let mut index = open_with(&root, no_ocr_engine());
        let found = search_settled(&mut index, &root, "TDWI");
        assert_eq!(found.results.len(), 1, "{:?}", found.results);
        let result = &found.results[0];
        assert_eq!(result.relative_path, "Rapport.pdf");
        assert_eq!(result.kind, SearchKind::Pdf);
        assert_eq!(result.page, Some(2));
        assert!(!result.ocr);
        assert!(!found.ocr_unavailable, "no scanned page: OCR is not needed");
        assert_eq!((found.pdf_pending, found.pdf_failed), (0, 0));
        assert!(result
            .snippet
            .iter()
            .any(|segment| segment.matched && segment.text == "TDWI"));
        let json = serde_json::to_value(result).unwrap();
        assert_eq!(json["page"], 2);
        assert_eq!(json["ocr"], false);
        assert_eq!(json["kind"], "pdf");
        assert_eq!(
            index.search(&root, "annexes", None).unwrap().results[0].page,
            Some(3)
        );
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn text_pdf_pages_are_never_sent_to_ocr() {
        let (base, root) = fixture("pdf-no-ocr");
        let scan = tdwi_image(12);
        write_pdf_pages(
            &root,
            "Rapport.pdf",
            &[Some("Conference TDWI Munich")],
            &scan,
        );
        let calls = Arc::new(AtomicUsize::new(0));
        let mut index = open_with(&root, fake_ocr(&calls, Duration::ZERO));
        assert_eq!(
            search_settled(&mut index, &root, "tdwi").results[0].page,
            Some(1)
        );
        assert_eq!(
            calls.load(Ordering::SeqCst),
            0,
            "text pages are never OCR'd"
        );
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn ocrs_scanned_pdf_pages_and_images_once_thanks_to_the_cache() {
        let (base, root) = fixture("ocr-cache");
        let scan = tdwi_image(12);
        write_pdf_pages(
            &root,
            "Scan.pdf",
            &[Some("Couverture du dossier"), None],
            &scan,
        );
        write_pdf(&root, "Native.pdf", "Rapport TDWI trimestriel");
        write_png(&root, "photo.png", &scan);
        let calls = Arc::new(AtomicUsize::new(0));
        let config = fake_ocr(&calls, Duration::ZERO);
        let mut index = open_with(&root, config.clone());
        let found = search_settled(&mut index, &root, "tdwi");
        assert_eq!(found.results.len(), 3, "{:?}", found.results);
        assert_eq!(
            found.results[0].relative_path, "Native.pdf",
            "native PDF text should rank above an OCR-only match"
        );
        let pdf = found
            .results
            .iter()
            .find(|r| r.relative_path == "Scan.pdf")
            .unwrap();
        assert_eq!((pdf.page, pdf.ocr), (Some(2), true));
        let image = found
            .results
            .iter()
            .find(|r| r.kind == SearchKind::Image)
            .unwrap();
        assert_eq!((image.page, image.ocr), (None, true));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        let ocr_terms: i64 = index
            .conn
            .query_row(
                "SELECT count(*) FROM ocr_terms WHERE term = 'tdwi'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            ocr_terms, 2,
            "OCR text is stored in its own lower-weight index"
        );
        let native_terms: i64 = index
            .conn
            .query_row(
                "SELECT count(*) FROM terms WHERE term = 'tdwi' AND in_title = 0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            native_terms, 1,
            "native PDF text remains separately indexed"
        );
        let (source_type, confidence): (String, Option<f32>) = index
            .conn
            .query_row(
                "SELECT source_type, confidence FROM attachment_pages
                 WHERE note_id = (SELECT id FROM notes WHERE relative_path = 'Scan.pdf')
                   AND page = 2",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(source_type, "pdf_image");
        assert_eq!(confidence, Some(0.42));

        // « Reconstruire l'index » and reopening reuse the path + mtime + size cache.
        index.rebuild(&root).unwrap();
        assert_eq!(search_settled(&mut index, &root, "tdwi").results.len(), 3);
        drop(index);
        let mut index = open_with(&root, config);
        assert_eq!(search_settled(&mut index, &root, "tdwi").results.len(), 3);
        assert_eq!(
            calls.load(Ordering::SeqCst),
            2,
            "no OCR while the cache is valid"
        );

        // A modified file (size/mtime) is OCR'd again.
        write_png(&root, "photo.png", &tdwi_image(14));
        index.reconcile(&root).unwrap();
        assert_eq!(search_settled(&mut index, &root, "tdwi").results.len(), 3);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        let cached: i64 = index
            .conn
            .query_row("SELECT count(*) FROM attachment_cache", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(cached, 3);
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn mock_ocr_pipeline_returns_a_nonempty_search_snippet_without_failures() {
        // Mock only: this proves extraction/index/search plumbing, not ONNX inference.
        let (base, root) = fixture("ocr-mock-pipeline");
        let image = image::GrayImage::from_pixel(240, 160, image::Luma([255]));
        write_png(&root, "mock.png", &image);
        let calls = Arc::new(AtomicUsize::new(0));
        let mut index = open_with(&root, fake_ocr(&calls, Duration::ZERO));

        let found = search_settled(&mut index, &root, ".png trimestriel");
        assert_eq!(found.results.len(), 1, "{:?}", found.results);
        let result = &found.results[0];
        assert_eq!(result.relative_path, "mock.png");
        assert!(result.ocr);
        assert!(!result.snippet.is_empty());
        assert!(result
            .snippet
            .iter()
            .any(|segment| segment.matched && !segment.text.trim().is_empty()));
        assert_eq!(
            (
                found.ocr_pending,
                found.ocr_failed,
                found.pdf_pending,
                found.pdf_failed
            ),
            (0, 0, 0, 0)
        );
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn repeated_pdf_images_are_ocr_ed_once_but_indexed_on_each_page() {
        let (base, root) = fixture("ocr-image-dedup");
        let scan = tdwi_image(12);
        write_pdf_pages(&root, "Repeated.pdf", &[None, None], &scan);
        let calls = Arc::new(AtomicUsize::new(0));
        let mut index = open_with(&root, fake_ocr(&calls, Duration::ZERO));

        let found = search_settled(&mut index, &root, "tdwi");
        assert_eq!(found.results.len(), 1);
        assert_eq!(found.results[0].relative_path, "Repeated.pdf");
        assert!(found.results[0].ocr);
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "identical pixels are recognized once"
        );

        let pages: i64 = index
            .conn
            .query_row(
                "SELECT count(*) FROM attachment_pages
             WHERE note_id = (SELECT id FROM notes WHERE relative_path = 'Repeated.pdf')
               AND ocr = 1 AND ocr_text LIKE '%TDWI%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            pages, 2,
            "cached recognition is associated with both PDF pages"
        );
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn respects_the_max_ocr_file_size() {
        let (base, root) = fixture("ocr-size");
        let scan = tdwi_image(12);
        write_pdf_pages(
            &root,
            "Scan.pdf",
            &[Some("Couverture du dossier"), None],
            &scan,
        );
        write_png(&root, "photo.png", &scan);
        let calls = Arc::new(AtomicUsize::new(0));
        let mut config = fake_ocr(&calls, Duration::ZERO);
        config.max_file_bytes = 64;
        let mut index = open_with(&root, config);
        let found = search_settled(&mut index, &root, "tdwi");
        assert!(found.results.is_empty());
        assert_eq!(found.ocr_failed, 1, "the image is skipped as too large");
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        // The text layer of a large PDF stays searchable.
        let cover = index.search(&root, "couverture", None).unwrap();
        assert_eq!(cover.results[0].page, Some(1));
        let missing: u8 = index
            .conn
            .query_row(
                "SELECT attachment_ocr_missing FROM notes WHERE relative_path = 'Scan.pdf'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(missing, attachment_text::OCR_MISSING_TOO_LARGE);
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn reports_a_missing_engine_then_retries_at_the_next_session() {
        let (base, root) = fixture("ocr-missing");
        let scan = tdwi_image(12);
        write_pdf_pages(&root, "Scan.pdf", &[None], &scan);
        let mut index = open_with(&root, no_ocr_engine());
        let found = search_settled(&mut index, &root, "tdwi");
        assert!(found.results.is_empty());
        assert!(found.ocr_unavailable, "visible status, not an error");
        assert_eq!(found.pdf_failed, 0);
        drop(index);

        let calls = Arc::new(AtomicUsize::new(0));
        let mut index = open_with(&root, fake_ocr(&calls, Duration::ZERO));
        let found = search_settled(&mut index, &root, "tdwi");
        assert_eq!(found.results.len(), 1);
        assert_eq!(found.results[0].page, Some(1));
        assert!(!found.ocr_unavailable);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        drop(index);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn background_ocr_is_cancellable() {
        let (base, root) = fixture("ocr-cancel");
        let scan = tdwi_image(12);
        for number in 0..8 {
            write_png(&root, &format!("scan-{number}.png"), &scan);
        }
        let calls = Arc::new(AtomicUsize::new(0));
        let mut index = open_with(&root, fake_ocr(&calls, Duration::from_millis(300)));
        assert!(index.attachment_worker.is_some());
        std::thread::sleep(Duration::from_millis(100));
        let started = std::time::Instant::now();
        index.stop_worker();
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(index.attachment_worker.is_none());
        std::thread::sleep(Duration::from_millis(700));
        let after_stop = calls.load(Ordering::SeqCst);
        assert!(after_stop <= 1, "{after_stop} OCR calls after cancellation");
        let pending = index.search(&root, ".png", None).unwrap();
        assert_eq!(
            pending.ocr_failed, 0,
            "cancelled work is not recorded as failed"
        );

        // Dropping the index (vault switch, exit) cancels as well.
        drop(index);
        let calls = Arc::new(AtomicUsize::new(0));
        let index = open_with(&root, fake_ocr(&calls, Duration::from_millis(300)));
        std::thread::sleep(Duration::from_millis(100));
        drop(index);
        std::thread::sleep(Duration::from_millis(900));
        assert!(calls.load(Ordering::SeqCst) <= 1);
        fs::remove_dir_all(base).unwrap();
    }
}

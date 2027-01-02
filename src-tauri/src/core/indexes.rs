//! The derived indexes share one serialization point per active vault. Both
//! shells hold it across file mutations, lazy builds, reindexing and watcher updates.
use std::path::{Path, PathBuf};

use super::ocr::OcrConfig;
use super::search::{IndexStatus, ReindexStatus, SearchIndex};
use super::tags::TagIndex;
use super::tasks::TaskIndex;
use super::types::{NoteContent, NoteMeta};
use super::vault::{display_path, normalize_public_note, public_note_path};

/// Compare the root identifier issued to the client without resolving a path on disk.
pub fn ensure_index_root(root: &Path, expected_root: &str) -> Result<(), String> {
    if expected_root.trim().is_empty() {
        return Err("invalid_expected_root".into());
    }
    if expected_root != display_path(root) {
        return Err("VAULT_CHANGED: L'opération appartient à un autre vault.".into());
    }
    Ok(())
}

#[derive(Default)]
pub struct VaultIndexes {
    path: Option<PathBuf>,
    search: Option<SearchIndex>,
    tasks: Option<TaskIndex>,
    tags: Option<TagIndex>,
    rebuild_search: bool,
    ocr: OcrConfig,
}

impl VaultIndexes {
    pub fn new(path: Option<PathBuf>) -> Self {
        Self {
            path,
            ..Self::default()
        }
    }

    pub fn search(&mut self, root: &Path) -> Result<&mut SearchIndex, String> {
        if self.search.is_none() {
            let path = self.path.as_deref().ok_or("search_unavailable")?;
            let (mut index, _) = SearchIndex::open_or_reconcile_with(path, root, self.ocr.clone())?;
            if self.rebuild_search {
                index.rebuild(root)?;
            }
            self.search = Some(index);
            self.rebuild_search = false;
        }
        Ok(self.search.as_mut().unwrap())
    }

    /// A status read must never use the lazy `search` accessor.
    pub fn index_status(&self) -> IndexStatus {
        match &self.search {
            Some(index) if !self.rebuild_search => index.index_status(),
            _ => IndexStatus::Unavailable,
        }
    }

    /// OCR limits for attachment extraction (`LGO_SIDIAN_OCR_MAX_FILE_MB`, both shells).
    pub fn with_ocr(mut self, ocr: OcrConfig) -> Self {
        self.ocr = ocr;
        self
    }

    /// Stops background extraction/OCR (vault switch, application exit).
    pub fn cancel_background(&mut self) {
        if let Some(index) = self.search.as_mut() {
            index.stop_worker();
        }
    }

    pub fn tasks(&mut self, root: &Path) -> Result<&TaskIndex, String> {
        if self.tasks.is_none() {
            self.tasks = Some(TaskIndex::build(root)?);
        }
        Ok(self.tasks.as_ref().unwrap())
    }

    pub fn tags(&mut self, root: &Path) -> Result<&TagIndex, String> {
        if self.tags.is_none() {
            self.tags = Some(TagIndex::build(root)?);
        }
        Ok(self.tags.as_ref().unwrap())
    }

    pub fn reindex(&mut self, root: &Path) -> Result<ReindexStatus, String> {
        let result = self.search(root).and_then(|index| index.rebuild(root));
        if result.is_err() {
            self.invalidate_search();
        }
        self.tasks = TaskIndex::build(root).ok();
        self.tags = TagIndex::build(root).ok();
        result
    }

    pub fn invalidate_search(&mut self) {
        self.search = None;
        self.rebuild_search = true;
    }

    /// CRUD returns the input spelling of a path. Only index public files, using
    /// the on-disk capitalization so watcher updates address the same cache key.
    pub fn record_write(&mut self, root: &Path, note: &NoteContent) {
        let Ok(Some(path)) = public_note_path(root, &note.relative_path) else {
            return;
        };
        let Ok(canonical_root) = std::fs::canonicalize(root) else {
            return;
        };
        let Ok(relative) = path.strip_prefix(canonical_root) else {
            return;
        };
        let relative = display_path(relative);
        if relative == note.relative_path {
            self.upsert(note);
        } else {
            self.upsert(&NoteContent {
                relative_path: relative,
                ..note.clone()
            });
        }
    }

    pub fn upsert(&mut self, note: &NoteContent) {
        if normalize_public_note(&note.relative_path).is_err() {
            return;
        }
        if !self
            .search
            .as_mut()
            .is_some_and(|index| index.upsert_note(note).is_ok())
        {
            self.invalidate_search();
        }
        if let Some(tasks) = self.tasks.as_mut() {
            tasks.upsert_note(&note.relative_path, &note.content);
        }
        if let Some(tags) = self.tags.as_mut() {
            tags.upsert_note(&note.relative_path, &note.content);
        }
    }

    pub fn remove(&mut self, path: &str) {
        self.remove_search_entry(path);
        if let Some(tasks) = self.tasks.as_mut() {
            tasks.remove_note(path);
        }
        if let Some(tags) = self.tags.as_mut() {
            tags.remove_note(path);
        }
    }

    pub fn remove_search_entry(&mut self, path: &str) {
        if !self
            .search
            .as_mut()
            .is_some_and(|index| index.remove_note(path).is_ok())
        {
            self.invalidate_search();
        }
    }

    pub fn upsert_attachment(&mut self, attachment: &NoteMeta) -> Result<(), String> {
        if let Some(index) = self.search.as_mut() {
            index.upsert_attachment(attachment)?;
        }
        Ok(())
    }

    pub fn poll_attachment_text(&mut self, root: &Path) -> Result<(), String> {
        if let Some(index) = self.search.as_mut() {
            index.poll_attachment_text(root)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_status_distinguishes_absent_invalidated_and_open_empty_index() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("vault");
        std::fs::create_dir(&root).unwrap();
        let path = fixture.path().join("index.sqlite3");
        let mut indexes = VaultIndexes::new(Some(path.clone()));
        assert_eq!(
            VaultIndexes::default().index_status(),
            IndexStatus::Unavailable
        );
        assert_eq!(indexes.index_status(), IndexStatus::Unavailable);
        assert!(!path.exists());

        indexes.search(&root).unwrap();
        let zero = serde_json::json!({
            "state": "ready", "markdown": 0,
            "recentFiles": [],
            "pdf": {"indexed": 0, "completed": 0, "pending": 0, "failed": 0,
                    "ocrUnavailable": 0, "ocrLimited": 0},
            "images": {"indexed": 0, "completed": 0, "pending": 0, "failed": 0,
                       "unavailable": 0, "notApplicable": 0},
        });
        assert_eq!(serde_json::to_value(indexes.index_status()).unwrap(), zero);
        std::fs::write(root.join("Unreconciled.md"), "test only").unwrap();
        assert_eq!(serde_json::to_value(indexes.index_status()).unwrap(), zero);

        indexes.invalidate_search();
        assert!(path.exists());
        assert_eq!(indexes.index_status(), IndexStatus::Unavailable);
        assert!(indexes.search.is_none());
    }
}

//! Cœur métier partagé, indépendant des enveloppes desktop et HTTP.
mod attachment_text;
pub mod attachments;
pub mod bookmarks;
pub mod dashboard;
pub mod diagram_catalog;
pub mod diagrams;
pub mod file_styles;
pub mod indexes;
pub mod links;
pub mod mentions;
pub mod move_note;
pub mod note;
pub mod ocr;
pub mod preferences;
pub mod render;
pub mod search;
pub mod tags;
pub mod tasks;
pub mod types;
pub mod vault;
#[cfg(any(feature = "desktop", feature = "server"))]
pub mod watch;

use std::{
    path::Path,
    sync::{Mutex, RwLock},
};

use self::vault::ensure_expected_root;
#[cfg(any(feature = "desktop", feature = "server"))]
use self::watch::VaultWatcher;
use self::{indexes::VaultIndexes, types::VaultInfo};

pub struct VaultSession {
    pub root: std::path::PathBuf,
    pub indexes: Mutex<VaultIndexes>,
    #[cfg(any(feature = "desktop", feature = "server"))]
    pub watcher: Option<VaultWatcher>,
}

#[derive(Default)]
pub struct AppState(RwLock<Option<VaultSession>>);

impl AppState {
    /// Prepare and install under the same lock as CRUD, indexes and watcher
    /// callbacks. On failure the previous session (including its watcher) stays.
    pub fn switch_vault(
        &self,
        prepare: impl FnOnce() -> Result<(VaultSession, VaultInfo), String>,
    ) -> Result<VaultInfo, String> {
        let mut session = self
            .0
            .write()
            .map_err(|_| "vault_unavailable".to_string())?;
        let (next, info) = prepare()?;
        *session = Some(next);
        Ok(info)
    }

    pub fn with_vault<T>(
        &self,
        expected_root: Option<&str>,
        operation: impl FnOnce(&Path, &mut VaultIndexes) -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_session(expected_root, |session| {
            let mut indexes = session
                .indexes
                .lock()
                .map_err(|_| "vault_unavailable".to_string())?;
            operation(&session.root, &mut indexes)
        })
    }

    pub fn with_root<T>(
        &self,
        expected_root: Option<&str>,
        operation: impl FnOnce(&Path) -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_session(expected_root, |session| operation(&session.root))
    }

    fn with_session<T>(
        &self,
        expected_root: Option<&str>,
        operation: impl FnOnce(&VaultSession) -> Result<T, String>,
    ) -> Result<T, String> {
        let guard = self.0.read().map_err(|_| "vault_unavailable".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "Aucun vault ouvert.".to_string())?;
        ensure_expected_root(&session.root, expected_root)?;
        operation(session)
    }

    #[cfg(any(feature = "desktop", feature = "server"))]
    pub fn stop_watcher(&self) {
        if let Ok(mut current) = self.0.write() {
            if let Some(session) = current.as_mut() {
                session.watcher = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::vault::{display_path, validate_root};

    fn switch(state: &AppState, root: &Path) {
        state
            .switch_vault(|| {
                Ok((
                    VaultSession {
                        root: root.to_owned(),
                        indexes: Mutex::new(VaultIndexes::default()),
                        #[cfg(any(feature = "desktop", feature = "server"))]
                        watcher: None,
                    },
                    VaultInfo {
                        root_path: display_path(root),
                        notes: Vec::new(),
                    },
                ))
            })
            .unwrap();
    }

    #[test]
    fn root_guard_follows_successful_switches_only() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let first = validate_root(&display_path(first.path())).unwrap();
        let second = validate_root(&display_path(second.path())).unwrap();
        let state = AppState::default();
        switch(&state, &first);
        assert!(state.switch_vault(|| Err("failure".into())).is_err());
        assert_eq!(
            state
                .with_root(Some(&display_path(&first)), |root| Ok(root.to_owned()))
                .unwrap(),
            first
        );
        switch(&state, &second);
        let error = state
            .with_vault(Some(&display_path(&first)), |_, _| -> Result<(), String> {
                panic!("must not run for a stale root")
            })
            .unwrap_err();
        assert!(error.starts_with("VAULT_CHANGED:"));
    }
}

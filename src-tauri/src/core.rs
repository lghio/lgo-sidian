//! Cœur métier indépendant de Tauri : réutilisable par le desktop et par un futur serveur HTTP.
pub mod bookmarks;
pub mod note;
pub mod preferences;
pub mod render;
pub mod search;
pub mod tasks;
pub mod types;
pub mod vault;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use self::search::SearchIndex;
use self::tasks::TaskIndex;
use self::vault::ensure_expected_root;

#[derive(Default)]
pub struct AppState {
    vault_root: RwLock<Option<PathBuf>>,
    search_index: RwLock<Option<Arc<Mutex<SearchIndex>>>>,
    /// Cache des tâches extraites du vault (requêtes `tasks`). Même cycle de
    /// vie et ordre de verrous que l'index de recherche.
    task_index: RwLock<Option<Arc<Mutex<TaskIndex>>>>,
}

impl AppState {
    pub fn root(&self) -> Option<PathBuf> {
        self.vault_root.read().ok().and_then(|g| g.clone())
    }

    /// Exécute une opération en conservant le verrou de lecture de la racine.
    /// set_root ne peut donc pas changer de vault pendant la lecture ou l'écriture.
    pub fn with_root<T>(
        &self,
        expected_root: Option<&str>,
        operation: impl FnOnce(&Path) -> Result<T, String>,
    ) -> Result<T, String> {
        let guard = self
            .vault_root
            .read()
            .map_err(|_| "Verrou du vault indisponible.".to_string())?;
        let root = guard
            .as_deref()
            .ok_or_else(|| "Aucun vault ouvert.".to_string())?;
        ensure_expected_root(root, expected_root)?;
        operation(root)
    }

    pub fn set_root(&self, root: PathBuf) {
        if let Ok(mut g) = self.vault_root.write() {
            *g = Some(root);
        }
    }

    /// Change la racine et invalide les index dans le même ordre de verrous
    /// que with_root (racine puis index), sans fenêtre vers l'ancien index.
    pub fn replace_root(&self, root: PathBuf) {
        if let Ok(mut root_guard) = self.vault_root.write() {
            if let Ok(mut search_guard) = self.search_index.write() {
                if let Ok(mut task_guard) = self.task_index.write() {
                    *root_guard = Some(root);
                    *search_guard = None;
                    *task_guard = None;
                }
            }
        }
    }

    pub fn search_handle(&self) -> Option<Arc<Mutex<SearchIndex>>> {
        self.search_index
            .read()
            .ok()
            .and_then(|guard| guard.clone())
    }

    /// Installe un index seulement si la racine n'a pas changé pendant sa construction.
    /// Le verrou racine→index est le même que replace_root, donc pas de course TOCTOU.
    pub fn install_search_if_root(
        &self,
        expected_root: &Path,
        handle: Arc<Mutex<SearchIndex>>,
    ) -> bool {
        let Ok(root_guard) = self.vault_root.read() else {
            return false;
        };
        if root_guard.as_deref() != Some(expected_root) {
            return false;
        }
        let Ok(mut search_guard) = self.search_index.write() else {
            return false;
        };
        *search_guard = Some(handle);
        true
    }

    pub fn clear_search(&self) {
        if let Ok(mut guard) = self.search_index.write() {
            *guard = None;
        }
    }

    pub fn task_handle(&self) -> Option<Arc<Mutex<TaskIndex>>> {
        self.task_index
            .read()
            .ok()
            .and_then(|guard| guard.clone())
    }

    /// Installe un index de tâches seulement si la racine n'a pas changé
    /// pendant sa construction (même discipline que `install_search_if_root`).
    pub fn install_task_index_if_root(
        &self,
        expected_root: &Path,
        handle: Arc<Mutex<TaskIndex>>,
    ) -> bool {
        let Ok(root_guard) = self.vault_root.read() else {
            return false;
        };
        if root_guard.as_deref() != Some(expected_root) {
            return false;
        }
        let Ok(mut task_guard) = self.task_index.write() else {
            return false;
        };
        *task_guard = Some(handle);
        true
    }

    pub fn clear_tasks(&self) {
        if let Ok(mut guard) = self.task_index.write() {
            *guard = None;
        }
    }

    #[allow(dead_code)]
    pub fn clear_root(&self) {
        if let Ok(mut g) = self.vault_root.write() {
            *g = None;
        }
        self.clear_search();
        self.clear_tasks();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_root_rejects_a_stale_vault_before_running_the_operation() {
        let base = std::env::temp_dir().join(format!("lgo-sidian-with-root-{}", std::process::id()));
        let first = base.join("first");
        let second = base.join("second");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let first = dunce::canonicalize(&first).unwrap();
        let second = dunce::canonicalize(&second).unwrap();
        let state = AppState::default();
        state.set_root(first.clone());
        let mut called = false;

        let error = state
            .with_root(Some(&second.to_string_lossy()), |_| {
                called = true;
                Ok(())
            })
            .unwrap_err();
        assert!(error.starts_with("VAULT_CHANGED:"));
        assert!(!called);

        let root = state
            .with_root(Some(&first.to_string_lossy()), |root| Ok(root.to_path_buf()))
            .unwrap();
        assert_eq!(root, first);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stale_search_handle_cannot_be_installed_after_root_change() {
        let base = std::env::temp_dir().join(format!("lgo-sidian-search-root-{}", std::process::id()));
        let first = base.join("first");
        let second = base.join("second");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let first = dunce::canonicalize(&first).unwrap();
        let second = dunce::canonicalize(&second).unwrap();
        let state = AppState::default();
        state.set_root(first.clone());

        let (first_index, _) = SearchIndex::open_or_reconcile(&base.join("first.sqlite3"), &first).unwrap();
        assert!(state.install_search_if_root(&first, Arc::new(Mutex::new(first_index))));
        assert!(state.search_handle().is_some());

        state.replace_root(second.clone());
        assert!(state.search_handle().is_none());
        let (stale_index, _) = SearchIndex::open_or_reconcile(&base.join("stale.sqlite3"), &first).unwrap();
        assert!(!state.install_search_if_root(&first, Arc::new(Mutex::new(stale_index))));
        assert!(state.search_handle().is_none());

        let (second_index, _) = SearchIndex::open_or_reconcile(&base.join("second.sqlite3"), &second).unwrap();
        assert!(state.install_search_if_root(&second, Arc::new(Mutex::new(second_index))));
        assert!(state.search_handle().is_some());
        let _ = std::fs::remove_dir_all(&base);
    }
}

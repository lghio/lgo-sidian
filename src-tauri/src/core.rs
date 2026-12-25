//! Cœur métier indépendant de Tauri : réutilisable par le desktop et par un futur serveur HTTP.
pub mod note;
pub mod render;
pub mod types;
pub mod vault;

use std::path::PathBuf;
use std::sync::RwLock;

#[derive(Debug, Default)]
pub struct AppState {
    vault_root: RwLock<Option<PathBuf>>,
}

impl AppState {
    pub fn root(&self) -> Option<PathBuf> {
        self.vault_root.read().ok().and_then(|g| g.clone())
    }

    pub fn set_root(&self, root: PathBuf) {
        if let Ok(mut g) = self.vault_root.write() {
            *g = Some(root);
        }
    }

    #[allow(dead_code)]
    pub fn clear_root(&self) {
        if let Ok(mut g) = self.vault_root.write() {
            *g = None;
        }
    }
}

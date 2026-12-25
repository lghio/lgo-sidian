pub mod core;
#[cfg(feature = "desktop")]
mod logger;

pub use core::AppState;

#[cfg(feature = "desktop")]
mod desktop {
    use std::fs;
    use std::path::PathBuf;

    use tauri::{AppHandle, State};

    use crate::core::note::{create_note, delete_note, read_note, save_note};
    use crate::core::render::render_markdown;
    use crate::core::types::{AppInfo, NoteContent, NoteMeta, VaultInfo};
    use crate::core::vault::{default_vault_path, display_path, list_notes, validate_root};
    use crate::core::AppState;

    fn require_root(state: &State<AppState>) -> Result<PathBuf, String> {
        state.root().ok_or_else(|| "Aucun vault ouvert.".to_string())
    }

    fn vault_info(root: &PathBuf) -> Result<VaultInfo, String> {
        Ok(VaultInfo {
            root_path: display_path(root),
            notes: list_notes(root)?,
        })
    }

    #[tauri::command]
    fn get_app_info() -> AppInfo {
        AppInfo {
            version: env!("CARGO_PKG_VERSION").to_string(),
            default_vault: display_path(&default_vault_path()),
        }
    }

    #[tauri::command]
    fn create_default_vault(state: State<AppState>) -> Result<VaultInfo, String> {
        let root = default_vault_path();
        if !root.exists() {
            fs::create_dir_all(&root).map_err(|e| format!("Création du vault impossible : {}", e))?;
        }
        let root = validate_root(&display_path(&root))?;
        let welcome = root.join("Bienvenue.md");
        if !welcome.exists() {
            let content = concat!(
                "# Bienvenue dans LGO Sidian\n\n",
                "Vos notes sont des fichiers **Markdown** simples, stockés dans ce dossier.\n\n",
                "- Passez en **Mode edit** pour écrire le texte brut.\n",
                "- Passez en **Mode edit-preview** pour voir le rendu en direct à côté.\n",
                "- Passez en **Mode view** pour lire sans distraction.\n\n",
                "Essayez un lien interne : [[Ma première note]].\n"
            );
            let _ = fs::write(&welcome, content);
        }
        state.set_root(root.clone());
        vault_info(&root)
    }

    #[tauri::command]
    fn open_vault(path: String, state: State<AppState>, app: AppHandle) -> Result<VaultInfo, String> {
        let root = validate_root(&path)?;
        state.set_root(root.clone());
        let info = vault_info(&root)?;
        crate::logger::log(&app, "INFO", &format!("Vault ouvert : {}", info.root_path));
        Ok(info)
    }

    #[tauri::command]
    fn list_notes_cmd(state: State<AppState>) -> Result<Vec<NoteMeta>, String> {
        list_notes(&require_root(&state)?)
    }

    #[tauri::command]
    fn read_note_cmd(relative_path: String, state: State<AppState>) -> Result<NoteContent, String> {
        read_note(&require_root(&state)?, &relative_path)
    }

    #[tauri::command]
    fn create_note_cmd(
        folder: Option<String>,
        title: String,
        state: State<AppState>,
    ) -> Result<NoteContent, String> {
        create_note(&require_root(&state)?, folder.as_deref(), &title)
    }

    #[tauri::command]
    fn save_note_cmd(
        relative_path: String,
        content: String,
        expected_modified_at: Option<String>,
        state: State<AppState>,
    ) -> Result<NoteContent, String> {
        save_note(
            &require_root(&state)?,
            &relative_path,
            &content,
            expected_modified_at.as_deref(),
        )
    }

    #[tauri::command]
    fn delete_note_cmd(relative_path: String, state: State<AppState>) -> Result<(), String> {
        delete_note(&require_root(&state)?, &relative_path)
    }

    #[tauri::command]
    fn render_markdown_cmd(content: String) -> String {
        render_markdown(&content)
    }

    #[cfg_attr(mobile, tauri::mobile_entry_point)]
    pub fn run() {
        tauri::Builder::default()
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_opener::init())
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(AppState::default())
            .invoke_handler(tauri::generate_handler![
                get_app_info,
                create_default_vault,
                open_vault,
                list_notes_cmd,
                read_note_cmd,
                create_note_cmd,
                save_note_cmd,
                delete_note_cmd,
                render_markdown_cmd
            ])
            .run(tauri::generate_context!())
            .expect("error while running tauri application");
    }
}

#[cfg(feature = "desktop")]
pub fn run() {
    desktop::run()
}

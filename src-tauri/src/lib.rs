pub mod core;
#[cfg(feature = "desktop")]
mod logger;

pub use core::AppState;

#[cfg(feature = "desktop")]
mod desktop {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    use tauri::{AppHandle, Manager, State};

    use crate::core::bookmarks::{
        delete_note_and_bookmark, load_bookmarks, toggle_bookmark,
    };
    use crate::core::note::{create_note, read_note, save_note};
    use crate::core::preferences::{
        load_preferences as load_preferences_file, save_preferences as save_preferences_file,
        Preferences,
    };
    use crate::core::render::render_markdown;
    use crate::core::search::{ReindexStatus, SearchIndex, SearchResponse};
    use crate::core::tasks::{today_local, query_tasks, TaskIndex, TaskQueryResult};
    use crate::core::types::{AppInfo, BookmarkList, NoteContent, NoteMeta, VaultInfo};
    use crate::core::vault::{
        default_vault_path, display_path, ensure_expected_root, list_notes, validate_root,
    };
    use crate::core::AppState;

    fn require_root(
        state: &State<AppState>,
        expected_root: Option<&str>,
    ) -> Result<PathBuf, String> {
        let root = state
            .root()
            .ok_or_else(|| "Aucun vault ouvert.".to_string())?;
        ensure_expected_root(&root, expected_root)?;
        Ok(root)
    }

    fn vault_info(root: &PathBuf) -> Result<VaultInfo, String> {
        Ok(VaultInfo {
            root_path: display_path(root),
            notes: list_notes(root)?,
        })
    }

    fn search_index_path(app: &AppHandle, root: &Path) -> Result<PathBuf, String> {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("Répertoire de données indisponible : {error}"))?;
        SearchIndex::index_path_for_vault(&data_dir, root)
    }

    fn initialize_search(app: &AppHandle, state: &State<AppState>, root: &Path) {
        let initialized = search_index_path(app, root)
            .and_then(|path| SearchIndex::open_or_reconcile(&path, root).map(|(index, _)| index));
        if let Ok(index) = initialized {
            state.install_search_if_root(&root, Arc::new(Mutex::new(index)));
        }
    }

    fn update_search_note(state: &State<AppState>, note: &NoteContent) {
        if let Some(handle) = state.search_handle() {
            if let Ok(mut index) = handle.lock() {
                let _ = index.upsert_note(note);
            }
        }
    }

    fn update_search_delete(state: &State<AppState>, relative_path: &str) {
        if let Some(handle) = state.search_handle() {
            if let Ok(mut index) = handle.lock() {
                let _ = index.remove_note(relative_path);
            }
        }
    }

    fn update_task_note(state: &State<AppState>, note: &NoteContent) {
        if let Some(handle) = state.task_handle() {
            if let Ok(mut index) = handle.lock() {
                index.upsert_note(&note.relative_path, &note.content);
            }
        }
    }

    fn update_task_delete(state: &State<AppState>, relative_path: &str) {
        if let Some(handle) = state.task_handle() {
            if let Ok(mut index) = handle.lock() {
                index.remove_note(relative_path);
            }
        }
    }

    #[tauri::command]
    fn get_app_info() -> AppInfo {
        AppInfo {
            version: env!("CARGO_PKG_VERSION").to_string(),
            default_vault: display_path(&default_vault_path()),
        }
    }

    #[tauri::command]
    fn create_default_vault(state: State<AppState>, app: AppHandle) -> Result<VaultInfo, String> {
        let root = default_vault_path();
        if !root.exists() {
            fs::create_dir_all(&root)
                .map_err(|e| format!("Création du vault impossible : {}", e))?;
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
        let info = vault_info(&root)?;
        state.replace_root(root.clone());
        initialize_search(&app, &state, &root);
        Ok(info)
    }

    #[tauri::command]
    fn open_vault(
        path: String,
        state: State<AppState>,
        app: AppHandle,
    ) -> Result<VaultInfo, String> {
        let root = validate_root(&path)?;
        // Ne changer de vault qu'après une lecture réussie : en cas d'erreur, l'ancien
        // contexte reste actif et une note ne peut pas être enregistrée au mauvais endroit.
        let info = vault_info(&root)?;
        state.replace_root(root.clone());
        initialize_search(&app, &state, &root);
        crate::logger::log(&app, "INFO", &format!("Vault ouvert : {}", info.root_path));
        Ok(info)
    }

    #[tauri::command]
    fn list_notes_cmd(
        expected_root: Option<String>,
        state: State<AppState>,
    ) -> Result<Vec<NoteMeta>, String> {
        state.with_root(expected_root.as_deref(), |root| list_notes(root))
    }

    #[tauri::command]
    fn read_note_cmd(
        relative_path: String,
        expected_root: Option<String>,
        state: State<AppState>,
    ) -> Result<NoteContent, String> {
        state.with_root(expected_root.as_deref(), |root| read_note(root, &relative_path))
    }

    #[tauri::command]
    fn create_note_cmd(
        folder: Option<String>,
        title: String,
        expected_root: Option<String>,
        state: State<AppState>,
    ) -> Result<NoteContent, String> {
        let note = state.with_root(expected_root.as_deref(), |root| {
            let note = create_note(root, folder.as_deref(), &title)?;
            update_search_note(&state, &note);
            update_task_note(&state, &note);
            Ok(note)
        })?;
        Ok(note)
    }

    #[tauri::command]
    fn save_note_cmd(
        relative_path: String,
        content: String,
        expected_modified_at: Option<String>,
        expected_root: Option<String>,
        state: State<AppState>,
    ) -> Result<NoteContent, String> {
        let note = state.with_root(expected_root.as_deref(), |root| {
            let note = save_note(
                root,
                &relative_path,
                &content,
                expected_modified_at.as_deref(),
            )?;
            update_search_note(&state, &note);
            update_task_note(&state, &note);
            Ok(note)
        })?;
        Ok(note)
    }

    #[tauri::command]
    fn delete_note_cmd(
        relative_path: String,
        expected_root: Option<String>,
        state: State<AppState>,
    ) -> Result<(), String> {
        state.with_root(expected_root.as_deref(), |root| {
            delete_note_and_bookmark(root, &relative_path)?;
            update_search_delete(&state, &relative_path);
            update_task_delete(&state, &relative_path);
            Ok(())
        })?;
        Ok(())
    }

    #[tauri::command]
    fn list_bookmarks_cmd(
        expected_root: Option<String>,
        state: State<AppState>,
    ) -> Result<BookmarkList, String> {
        state.with_root(expected_root.as_deref(), |root| {
            Ok(BookmarkList {
                bookmarks: load_bookmarks(root)?,
            })
        })
    }

    #[tauri::command]
    fn toggle_bookmark_cmd(
        relative_path: String,
        expected_root: Option<String>,
        state: State<AppState>,
    ) -> Result<BookmarkList, String> {
        state.with_root(expected_root.as_deref(), |root| {
            Ok(BookmarkList {
                bookmarks: toggle_bookmark(root, &relative_path)?,
            })
        })
    }

    #[tauri::command]
    fn render_markdown_cmd(content: String) -> String {
        render_markdown(&content)
    }

    #[tauri::command]
    async fn search_notes_cmd(
        query: String,
        limit: Option<u32>,
        expected_root: Option<String>,
        state: State<'_, AppState>,
    ) -> Result<SearchResponse, String> {
        let root = require_root(&state, expected_root.as_deref())?;
        let handle = state
            .search_handle()
            .ok_or_else(|| "search_unavailable".to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            let mut index = handle
                .lock()
                .map_err(|_| "search_unavailable".to_string())?;
            index.search(&root, &query, limit)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    #[tauri::command]
    async fn query_tasks_cmd(
        query: String,
        expected_root: Option<String>,
        state: State<'_, AppState>,
    ) -> Result<TaskQueryResult, String> {
        let root = require_root(&state, expected_root.as_deref())?;
        let handle = match state.task_handle() {
            Some(handle) => handle,
            None => {
                // Construction paresseuse au premier usage (ouverture de vault).
                let root_at_start = root.clone();
                let built = tauri::async_runtime::spawn_blocking(move || TaskIndex::build(&root))
                    .await
                    .map_err(|error| error.to_string())??;
                let handle = Arc::new(Mutex::new(built));
                if !state.install_task_index_if_root(&root_at_start, handle.clone()) {
                    // Le vault a changé pendant la construction : on interroge
                    // quand même l'index fraîchement construit pour ce vault.
                    return Err("VAULT_CHANGED: l'opération appartient à un autre vault.".into());
                }
                handle
            }
        };
        let today = today_local();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let index = handle
                .lock()
                .map_err(|_| "tasks_unavailable".to_string())?;
            query_tasks(&index, &query, today)
        })
        .await
        .map_err(|error| error.to_string())?;
        result.map_err(|error| error.display())
    }

    #[tauri::command]
    async fn reindex_vault_cmd(
        app: AppHandle,
        expected_root: Option<String>,
        state: State<'_, AppState>,
    ) -> Result<ReindexStatus, String> {
        let root = require_root(&state, expected_root.as_deref())?;
        let root_at_start = root.clone();
        let path = search_index_path(&app, &root)?;
        // Toujours construire un NOUVEL handle : un handle installé entre-temps pour
        // un autre vault ne peut jamais être réutilisé ni muté par cette réindexation.
        let (handle, status) = tauri::async_runtime::spawn_blocking(move || {
            let (index, _) = SearchIndex::open_or_reconcile(&path, &root)?;
            let handle = Arc::new(Mutex::new(index));
            let status = {
                let mut index = handle
                    .lock()
                    .map_err(|_| "search_unavailable".to_string())?;
                index.rebuild(&root)?
            };
            Ok::<_, String>((handle, status))
        })
        .await
        .map_err(|error| error.to_string())??;
        state.install_search_if_root(&root_at_start, handle);

        // Réindexation des tâches : nouvel index complet, installé seulement si
        // la racine n'a pas changé (même discipline que la recherche).
        let tasks_root = root_at_start.clone();
        let rebuilt = tauri::async_runtime::spawn_blocking(move || TaskIndex::build(&tasks_root))
            .await
            .map_err(|error| error.to_string());
        match rebuilt {
            Ok(Ok(index)) => {
                state.install_task_index_if_root(&root_at_start, Arc::new(Mutex::new(index)));
            }
            _ => state.clear_tasks(),
        }
        Ok(status)
    }

    fn preferences_file(app: &AppHandle) -> Result<PathBuf, String> {
        let dir = app
            .path()
            .app_config_dir()
            .map_err(|error| format!("Répertoire de configuration indisponible : {error}"))?;
        Ok(dir.join("preferences.json"))
    }

    #[tauri::command]
    fn load_preferences_cmd(app: AppHandle) -> Result<Preferences, String> {
        load_preferences_file(&preferences_file(&app)?)
    }

    #[tauri::command]
    fn save_preferences_cmd(
        app: AppHandle,
        preferences: Preferences,
    ) -> Result<Preferences, String> {
        save_preferences_file(&preferences_file(&app)?, &preferences)?;
        Ok(preferences)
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
                list_bookmarks_cmd,
                toggle_bookmark_cmd,
                render_markdown_cmd,
                load_preferences_cmd,
                save_preferences_cmd,
                search_notes_cmd,
                query_tasks_cmd,
                reindex_vault_cmd
            ])
            .run(tauri::generate_context!())
            .expect("error while running tauri application");
    }
}

#[cfg(feature = "desktop")]
pub fn run() {
    desktop::run()
}

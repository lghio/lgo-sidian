pub mod core;
#[cfg(feature = "desktop")]
mod logger;
#[cfg(all(feature = "desktop", windows))]
mod native_menu;

pub use core::AppState;

#[cfg(feature = "desktop")]
mod desktop {
    use std::fs;
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::sync::{atomic::Ordering, Arc, Mutex};

    use tauri::{AppHandle, Emitter, Manager, State};

    use crate::core::attachments::{
        export_drawing, list_folder_images, read_attachment, save_attachment, GalleryImage,
        SavedAttachment, MAX_UPLOAD_BYTES,
    };
    use crate::core::bookmarks::{delete_note_and_bookmark, load_bookmarks, toggle_bookmark};
    use crate::core::dashboard::{list_dashboard, DashboardCatalog};
    use crate::core::diagram_catalog::list_diagram_catalog;
    use crate::core::diagrams::{
        create_diagram, delete_diagram, diagram_file_path, read_diagram, save_diagram,
        DiagramContent, DiagramEntry,
    };
    use crate::core::file_styles::{
        file_styles_from_value, load_file_styles, save_file_styles, FileStyles,
    };
    use crate::core::indexes::{ensure_index_root, VaultIndexes};
    use crate::core::links::{backlinks, Backlink};
    use crate::core::mentions::{
        link_mention, outgoing_links, unlinked_mentions, LinkMentionRequest, OutgoingLink,
        UnlinkedMentions,
    };
    use crate::core::move_note::{
        apply_link_updates, move_image, move_note, plan_link_updates, rename_attachment,
        rename_folder, LinkUpdate, LinkUpdateRequest, MoveImageRequest, MoveRequest, MovedImage,
        MovedNote, RenameAttachmentRequest, RenameFolderRequest, RenamedAttachment, RenamedFolder,
    };
    use crate::core::note::{create_note, read_note, resolve_note_path, save_note_revised};
    use crate::core::ocr::{ocr_status, OcrConfig, OcrStatus};
    use crate::core::preferences::{
        load_preferences as load_preferences_file, save_preferences as save_preferences_file,
        Preferences,
    };
    use crate::core::render::{render_markdown, render_note_markdown};
    use crate::core::search::{IndexStatus, ReindexStatus, SearchIndex, SearchResponse};
    use crate::core::tags::{
        load_tag_tree, save_tag_tree, tag_tree_from_value, ResolvedTagTree, TagCount,
    };
    use crate::core::tasks::{query_tasks, today_local, TaskQueryResult};
    use crate::core::types::{AppInfo, BookmarkList, NoteContent, NoteMeta, VaultInfo};
    use crate::core::vault::{
        create_folder, default_vault_path, display_path, list_attachments, list_folders,
        list_notes, validate_root,
    };
    use crate::core::watch::VaultWatcher;
    use crate::core::{AppState, VaultSession};
    use percent_encoding::percent_decode_str;

    async fn blocking<T: Send + 'static>(
        operation: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        tauri::async_runtime::spawn_blocking(operation)
            .await
            .map_err(|_| "vault_unavailable".to_string())?
    }

    async fn vault_operation<T: Send + 'static>(
        state: &State<'_, Arc<AppState>>,
        expected_root: Option<String>,
        operation: impl FnOnce(&Path, &mut VaultIndexes) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let state = state.inner().clone();
        blocking(move || state.with_vault(expected_root.as_deref(), operation)).await
    }

    async fn vault_read<T: Send + 'static>(
        state: &State<'_, Arc<AppState>>,
        expected_root: Option<String>,
        operation: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let state = state.inner().clone();
        blocking(move || state.with_root(expected_root.as_deref(), operation)).await
    }

    fn activate_vault(
        app: &AppHandle,
        state: &Arc<AppState>,
        root: PathBuf,
    ) -> Result<VaultInfo, String> {
        state.switch_vault(|| {
            let root_path = display_path(&root);
            let active = Arc::downgrade(state);
            let event_app = app.clone();
            let (watcher, notes) =
                match VaultWatcher::start(root.clone(), move |cancelled, scan| {
                    let Some(state) = active.upgrade() else {
                        return Ok(());
                    };
                    state.with_vault(None, |_, indexes| {
                        // Check under the session lock, even when reopening the same
                        // path: a retired watcher must not mutate the new session.
                        if !cancelled.load(Ordering::Acquire) {
                            for event in scan.apply(indexes)?.events {
                                let _ = event_app.emit_to("main", "vault://event", event);
                            }
                        }
                        Ok(())
                    })
                }) {
                    Ok((watcher, notes)) => (Some(watcher), notes),
                    Err(_) => (None, list_notes(&root)?),
                };
            let index_path = app
                .path()
                .app_data_dir()
                .ok()
                .and_then(|dir| SearchIndex::index_path_for_vault(&dir, &root).ok());
            let mut indexes = VaultIndexes::new(index_path).with_ocr(OcrConfig::from_env());
            let _ = indexes.search(&root);
            Ok((
                VaultSession {
                    root,
                    indexes: Mutex::new(indexes),
                    watcher,
                },
                VaultInfo { root_path, notes },
            ))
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
    async fn create_default_vault(
        state: State<'_, Arc<AppState>>,
        app: AppHandle,
    ) -> Result<VaultInfo, String> {
        let state = state.inner().clone();
        blocking(move || {
            let root = default_vault_path();
            if !root.exists() {
                fs::create_dir_all(&root)
                    .map_err(|e| format!("Création du vault impossible : {e}"))?;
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
                if let Ok(mut file) = fs::OpenOptions::new().write(true).create_new(true).open(&welcome) {
                    let _ = file.write_all(content.as_bytes());
                }
            }
            activate_vault(&app, &state, root)
        }).await
    }

    #[tauri::command]
    async fn open_vault(
        path: String,
        state: State<'_, Arc<AppState>>,
        app: AppHandle,
    ) -> Result<VaultInfo, String> {
        let state = state.inner().clone();
        blocking(move || {
            let root = validate_root(&path)?;
            let info = activate_vault(&app, &state, root)?;
            crate::logger::log(&app, "INFO", "Vault ouvert.");
            Ok(info)
        })
        .await
    }

    #[tauri::command]
    async fn list_notes_cmd(
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<Vec<NoteMeta>, String> {
        vault_read(&state, expected_root, list_notes).await
    }

    #[tauri::command]
    async fn list_attachments_cmd(
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<Vec<NoteMeta>, String> {
        vault_read(&state, Some(expected_root), list_attachments).await
    }

    #[tauri::command]
    async fn read_attachment_cmd(
        relative_path: String,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<tauri::ipc::Response, String> {
        vault_read(&state, Some(expected_root), move |root| {
            read_attachment(root, &relative_path)
                .map(|(_, bytes)| tauri::ipc::Response::new(bytes))
                .map_err(str::to_owned)
        })
        .await
    }

    #[tauri::command]
    async fn list_gallery_images_cmd(
        folder: String,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<Vec<GalleryImage>, String> {
        vault_read(&state, Some(expected_root), move |root| {
            list_folder_images(root, &folder).map_err(str::to_owned)
        })
        .await
    }

    #[tauri::command]
    async fn list_diagrams_cmd(
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<Vec<DiagramEntry>, String> {
        vault_read(&state, Some(expected_root), |root| {
            list_diagram_catalog(root).map_err(|error| error.to_string())
        })
        .await
    }

    /// Recycle Bin only (`trash`); `.excalidraw`, `.drawio`, `.drawio.svg`, `.drawio.png`.
    #[tauri::command]
    async fn delete_diagram_cmd(
        relative_path: String,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<(), String> {
        vault_operation(&state, Some(expected_root), move |root, indexes| {
            delete_diagram(root, &relative_path).map_err(|error| error.to_string())?;
            // `.drawio.svg|png` are also searchable image attachments.
            if crate::core::attachments::attachment_mime(&relative_path).is_some() {
                indexes.remove_search_entry(&relative_path.replace('\\', "/"));
            }
            Ok(())
        })
        .await
    }

    /// Desktop only: selects the diagram file in the OS file manager.
    #[tauri::command]
    async fn reveal_diagram_cmd(
        relative_path: String,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<(), String> {
        vault_read(&state, Some(expected_root), move |root| {
            let path =
                diagram_file_path(root, &relative_path).map_err(|error| error.to_string())?;
            tauri_plugin_opener::reveal_item_in_dir(&path)
                .map_err(|e| format!("Ouverture de l’explorateur impossible : {e}"))
        })
        .await
    }

    #[tauri::command]
    async fn read_diagram_cmd(
        relative_path: String,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<DiagramContent, String> {
        vault_read(&state, Some(expected_root), move |root| {
            read_diagram(root, &relative_path).map_err(|error| error.to_string())
        })
        .await
    }

    #[tauri::command]
    async fn create_diagram_cmd(
        relative_path: String,
        content: String,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<DiagramContent, String> {
        vault_read(&state, Some(expected_root), move |root| {
            create_diagram(root, &relative_path, content).map_err(|error| error.to_string())
        })
        .await
    }

    #[tauri::command]
    async fn save_diagram_cmd(
        relative_path: String,
        content: String,
        expected_revision: String,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<DiagramContent, String> {
        vault_read(&state, Some(expected_root), move |root| {
            save_diagram(root, &relative_path, content, &expected_revision)
                .map_err(|error| error.to_string())
        })
        .await
    }

    #[tauri::command]
    async fn read_note_cmd(
        relative_path: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<NoteContent, String> {
        vault_read(&state, expected_root, move |root| {
            read_note(root, &relative_path)
        })
        .await
    }

    /// Desktop only: selects the note in the OS file manager (Explorer on Windows).
    #[tauri::command]
    async fn reveal_note_cmd(
        relative_path: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<(), String> {
        vault_read(&state, expected_root, move |root| {
            let path = resolve_note_path(root, &relative_path)?;
            if !path.is_file() {
                return Err("Note introuvable.".into());
            }
            tauri_plugin_opener::reveal_item_in_dir(&path)
                .map_err(|e| format!("Ouverture de l’explorateur impossible : {e}"))
        })
        .await
    }

    #[tauri::command]
    async fn create_note_cmd(
        folder: Option<String>,
        title: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<NoteContent, String> {
        vault_operation(&state, expected_root, move |root, indexes| {
            let note = create_note(root, folder.as_deref(), &title)?;
            indexes.record_write(root, &note);
            Ok(note)
        })
        .await
    }

    #[tauri::command]
    async fn save_note_cmd(
        relative_path: String,
        content: String,
        expected_modified_at: Option<String>,
        expected_revision: Option<String>,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<NoteContent, String> {
        vault_operation(&state, expected_root, move |root, indexes| {
            let note = save_note_revised(
                root,
                &relative_path,
                &content,
                expected_modified_at.as_deref(),
                expected_revision.as_deref(),
            )?;
            indexes.record_write(root, &note);
            Ok(note)
        })
        .await
    }

    #[tauri::command]
    async fn list_folders_cmd(
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<Vec<String>, String> {
        vault_read(&state, Some(expected_root), list_folders).await
    }

    #[tauri::command]
    async fn create_folder_cmd(
        parent: String,
        name: String,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<String, String> {
        vault_operation(&state, None, move |root, _| {
            create_folder(root, &parent, &name, &expected_root).map_err(str::to_owned)
        })
        .await
    }

    /// Pasted/dropped image: raw bytes as the invoke body (no JSON number array),
    /// metadata in percent-encoded `x-lgo-*` headers.
    #[tauri::command]
    async fn save_attachment_cmd(
        request: tauri::ipc::Request<'_>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<SavedAttachment, String> {
        let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
            return Err("invalid_attachment_request".into());
        };
        if bytes.len() > MAX_UPLOAD_BYTES {
            return Err("attachment_too_large".into());
        }
        let header = |key: &str| {
            request
                .headers()
                .get(key)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| percent_decode_str(value).decode_utf8().ok())
                .map(|value| value.into_owned())
                .ok_or_else(|| "invalid_attachment_request".to_string())
        };
        let (folder, name, expected_root) = (
            header("x-lgo-folder")?,
            header("x-lgo-name")?,
            header("x-lgo-expected-root")?,
        );
        let bytes = bytes.clone();
        vault_operation(&state, None, move |root, _| {
            save_attachment(root, &folder, &name, &bytes, &expected_root).map_err(str::to_owned)
        })
        .await
    }

    /// Automatic PNG/SVG export of an Excalidraw note (raw body, `x-lgo-*` headers).
    #[tauri::command]
    async fn export_drawing_cmd(
        request: tauri::ipc::Request<'_>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<String, String> {
        let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
            return Err("invalid_drawing_export".into());
        };
        if bytes.len() > MAX_UPLOAD_BYTES {
            return Err("attachment_too_large".into());
        }
        let header = |key: &str| {
            request
                .headers()
                .get(key)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| percent_decode_str(value).decode_utf8().ok())
                .map(|value| value.into_owned())
                .ok_or_else(|| "invalid_drawing_export".to_string())
        };
        let (note_path, format, expected_root) = (
            header("x-lgo-note")?,
            header("x-lgo-format")?,
            header("x-lgo-expected-root")?,
        );
        let bytes = bytes.clone();
        vault_operation(&state, None, move |root, _| {
            export_drawing(root, &note_path, &format, &bytes, &expected_root).map_err(str::to_owned)
        })
        .await
    }

    #[tauri::command]
    async fn list_dashboard_cmd(
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<DashboardCatalog, String> {
        vault_read(&state, Some(expected_root), |root| {
            list_dashboard(root).map_err(str::to_owned)
        })
        .await
    }

    #[tauri::command]
    async fn move_note_cmd(
        request: MoveRequest,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<MovedNote, String> {
        vault_operation(&state, Some(expected_root), move |root, indexes| {
            move_note(root, indexes, request)
        })
        .await
    }

    #[tauri::command]
    async fn move_image_cmd(
        request: MoveImageRequest,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<MovedImage, String> {
        vault_operation(&state, Some(expected_root), move |root, indexes| {
            move_image(root, indexes, request)
        })
        .await
    }

    #[tauri::command]
    async fn rename_folder_cmd(
        request: RenameFolderRequest,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<RenamedFolder, String> {
        vault_operation(&state, Some(expected_root), move |root, indexes| {
            rename_folder(root, indexes, request)
        })
        .await
    }

    #[tauri::command]
    async fn rename_attachment_cmd(
        request: RenameAttachmentRequest,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<RenamedAttachment, String> {
        vault_operation(&state, Some(expected_root), move |root, indexes| {
            rename_attachment(root, indexes, request)
        })
        .await
    }

    #[tauri::command]
    async fn update_links_cmd(
        request: LinkUpdateRequest,
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<LinkUpdate, String> {
        // Read and compute without the vault lock so saves are not blocked.
        let plan = vault_read(&state, Some(expected_root.clone()), move |root| {
            plan_link_updates(root, &request)
        })
        .await?;
        vault_operation(&state, Some(expected_root), move |root, indexes| {
            Ok(apply_link_updates(root, indexes, plan))
        })
        .await
    }

    #[tauri::command]
    async fn delete_note_cmd(
        relative_path: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<(), String> {
        vault_operation(&state, expected_root, move |root, indexes| {
            delete_note_and_bookmark(root, &relative_path)?;
            indexes.remove(&relative_path.replace('\\', "/"));
            Ok(())
        })
        .await
    }

    #[tauri::command]
    async fn list_bookmarks_cmd(
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<BookmarkList, String> {
        vault_read(&state, expected_root, |root| {
            Ok(BookmarkList {
                bookmarks: load_bookmarks(root)?,
            })
        })
        .await
    }

    #[tauri::command]
    async fn toggle_bookmark_cmd(
        relative_path: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<BookmarkList, String> {
        vault_operation(&state, expected_root, move |root, _| {
            Ok(BookmarkList {
                bookmarks: toggle_bookmark(root, &relative_path)?,
            })
        })
        .await
    }

    #[tauri::command]
    async fn get_file_styles_cmd(
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<FileStyles, String> {
        vault_read(&state, expected_root, |root| load_file_styles(root)).await
    }

    #[tauri::command]
    async fn save_file_styles_cmd(
        styles: serde_json::Value,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<FileStyles, String> {
        vault_operation(&state, expected_root, move |root, _| {
            save_file_styles(root, file_styles_from_value(styles)?)
        })
        .await
    }

    #[tauri::command]
    async fn list_tags_cmd(
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<Vec<TagCount>, String> {
        vault_operation(&state, expected_root, |root, indexes| {
            Ok(indexes.tags(root)?.tags())
        })
        .await
    }

    #[tauri::command]
    async fn get_tag_tree_cmd(
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<ResolvedTagTree, String> {
        vault_operation(&state, expected_root, |root, indexes| {
            let tree = load_tag_tree(root)?;
            Ok(indexes.tags(root)?.resolve(&tree))
        })
        .await
    }

    #[tauri::command]
    async fn save_tag_tree_cmd(
        tree: serde_json::Value,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<ResolvedTagTree, String> {
        vault_operation(&state, expected_root, move |root, indexes| {
            let tree = save_tag_tree(root, tag_tree_from_value(tree)?)?;
            Ok(indexes.tags(root)?.resolve(&tree))
        })
        .await
    }

    #[tauri::command]
    async fn get_backlinks_cmd(
        target: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<Vec<Backlink>, String> {
        vault_read(&state, expected_root, move |root| {
            backlinks(root, &target).map_err(str::to_owned)
        })
        .await
    }

    #[tauri::command]
    async fn get_outgoing_links_cmd(
        source: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<Vec<OutgoingLink>, String> {
        vault_read(&state, expected_root, move |root| {
            outgoing_links(root, &source).map_err(str::to_owned)
        })
        .await
    }

    #[tauri::command]
    async fn get_unlinked_mentions_cmd(
        target: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<UnlinkedMentions, String> {
        vault_read(&state, expected_root, move |root| {
            unlinked_mentions(root, &target).map_err(str::to_owned)
        })
        .await
    }

    #[tauri::command]
    async fn link_mention_cmd(
        request: LinkMentionRequest,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<NoteContent, String> {
        vault_operation(&state, expected_root, move |root, indexes| {
            let note = link_mention(root, &request)?;
            indexes.record_write(root, &note);
            Ok(note)
        })
        .await
    }

    #[tauri::command]
    async fn render_markdown_cmd(
        content: String,
        source_path: Option<String>,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<String, String> {
        match source_path {
            Some(source) => {
                vault_read(&state, expected_root, move |root| {
                    render_note_markdown(root, &content, &source).map_err(str::to_owned)
                })
                .await
            }
            None if expected_root.is_some() => {
                vault_read(&state, expected_root, move |_| {
                    Ok(render_markdown(&content))
                })
                .await
            }
            None => blocking(move || Ok(render_markdown(&content))).await,
        }
    }

    #[tauri::command]
    async fn search_notes_cmd(
        query: String,
        limit: Option<u32>,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<SearchResponse, String> {
        vault_operation(&state, expected_root, move |root, indexes| {
            indexes.search(root)?.search(root, &query, limit)
        })
        .await
    }

    #[tauri::command]
    async fn query_tasks_cmd(
        query: String,
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<TaskQueryResult, String> {
        vault_operation(&state, expected_root, move |root, indexes| {
            query_tasks(indexes.tasks(root)?, &query, today_local())
                .map_err(|error| error.display())
        })
        .await
    }

    #[tauri::command]
    async fn reindex_vault_cmd(
        expected_root: Option<String>,
        state: State<'_, Arc<AppState>>,
    ) -> Result<ReindexStatus, String> {
        vault_operation(&state, expected_root, |root, indexes| indexes.reindex(root)).await
    }

    #[tauri::command]
    async fn get_index_status_cmd(
        expected_root: String,
        state: State<'_, Arc<AppState>>,
    ) -> Result<IndexStatus, String> {
        vault_operation(&state, None, move |root, indexes| {
            ensure_index_root(root, &expected_root)?;
            Ok(indexes.index_status())
        })
        .await
    }

    /// Read-only OCR status (same payload as `GET /api/ocr/status`).
    #[tauri::command]
    async fn get_ocr_status_cmd() -> Result<OcrStatus, String> {
        blocking(|| Ok(ocr_status(&OcrConfig::from_env()))).await
    }

    /// Advances PDF/OCR extraction in the background without waiting for a search.
    fn spawn_attachment_pump(state: &Arc<AppState>) {
        let state = Arc::downgrade(state);
        let _ = std::thread::Builder::new()
            .name("attachment-pump".into())
            .spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let Some(state) = state.upgrade() else {
                    return;
                };
                let _ = state.with_vault(None, |root, indexes| indexes.poll_attachment_text(root));
            });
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

    #[tauri::command]
    fn set_menu_state_cmd(app: AppHandle, language: String, mode: String) -> Result<(), String> {
        #[cfg(windows)]
        return crate::native_menu::set_state(&app, &language, &mode);
        #[cfg(not(windows))]
        {
            let _ = (app, language, mode);
            Ok(())
        }
    }

    #[tauri::command]
    fn quit_app_cmd(app: AppHandle) {
        app.exit(0);
    }

    #[cfg_attr(mobile, tauri::mobile_entry_point)]
    pub fn run() {
        let builder = tauri::Builder::default()
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_opener::init())
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(Arc::new(AppState::default()));
        #[cfg(windows)]
        let builder = builder
            .menu(|app| crate::native_menu::build(app, false, "edit"))
            .on_menu_event(crate::native_menu::on_action);
        builder
            .invoke_handler(tauri::generate_handler![
                get_app_info,
                create_default_vault,
                open_vault,
                list_notes_cmd,
                list_attachments_cmd,
                read_attachment_cmd,
                list_gallery_images_cmd,
                read_note_cmd,
                create_note_cmd,
                save_note_cmd,
                list_folders_cmd,
                create_folder_cmd,
                save_attachment_cmd,
                export_drawing_cmd,
                list_dashboard_cmd,
                move_note_cmd,
                move_image_cmd,
                rename_folder_cmd,
                rename_attachment_cmd,
                update_links_cmd,
                delete_note_cmd,
                reveal_note_cmd,
                list_diagrams_cmd,
                delete_diagram_cmd,
                reveal_diagram_cmd,
                read_diagram_cmd,
                create_diagram_cmd,
                save_diagram_cmd,
                list_bookmarks_cmd,
                toggle_bookmark_cmd,
                get_file_styles_cmd,
                save_file_styles_cmd,
                list_tags_cmd,
                get_tag_tree_cmd,
                save_tag_tree_cmd,
                get_backlinks_cmd,
                get_outgoing_links_cmd,
                get_unlinked_mentions_cmd,
                link_mention_cmd,
                render_markdown_cmd,
                load_preferences_cmd,
                save_preferences_cmd,
                search_notes_cmd,
                query_tasks_cmd,
                reindex_vault_cmd,
                get_index_status_cmd,
                get_ocr_status_cmd,
                set_menu_state_cmd,
                quit_app_cmd
            ])
            .build(tauri::generate_context!())
            .expect("error while building tauri application")
            .run(|app, event| {
                if matches!(event, tauri::RunEvent::Ready) {
                    spawn_attachment_pump(app.state::<Arc<AppState>>().inner());
                }
                if matches!(event, tauri::RunEvent::Exit) {
                    // Kill a running OCR child before the process ends.
                    let _ = app.state::<Arc<AppState>>().with_vault(None, |_, indexes| {
                        indexes.cancel_background();
                        Ok(())
                    });
                    app.state::<Arc<AppState>>().stop_watcher();
                }
            });
    }
}

#[cfg(feature = "desktop")]
pub fn run() {
    desktop::run()
}

//! Serveur HTTP optionnel (mode serveur / Docker local & NAS) : réutilise le cœur Rust
//! de LGO Sidian sans Tauri, pour éditer le vault depuis un navigateur (Android, Tailscale,
//! nginx reverse proxy derrière Cloudflare) sans Syncthing ni copie des fichiers.

use axum::{
    extract::{
        rejection::{JsonRejection, PathRejection, QueryRejection},
        DefaultBodyLimit, Extension, Path, Query, Request, State,
    },
    http::{
        header::{self, AUTHORIZATION},
        StatusCode,
    },
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use lgo_sidian_lib::core::attachments::{
    attachment_mime, export_drawing, list_folder_images, read_attachment, save_attachment,
    MAX_UPLOAD_BYTES,
};
use lgo_sidian_lib::core::bookmarks::{delete_note_and_bookmark, load_bookmarks, toggle_bookmark};
use lgo_sidian_lib::core::dashboard::{list_dashboard, DASHBOARD_UNAVAILABLE};
use lgo_sidian_lib::core::diagram_catalog::list_diagram_catalog;
use lgo_sidian_lib::core::diagrams::{
    create_diagram, delete_diagram, read_diagram, save_diagram, DiagramError, MAX_DIAGRAM_BYTES,
    MAX_DIAGRAM_PATH_BYTES,
};
use lgo_sidian_lib::core::file_styles::{
    file_styles_from_value, load_file_styles, save_file_styles, FILE_STYLES_CORRUPT,
    FILE_STYLES_UNAVAILABLE, INVALID_FILE_STYLES,
};
use lgo_sidian_lib::core::indexes::{ensure_index_root, VaultIndexes};
use lgo_sidian_lib::core::links::backlinks;
use lgo_sidian_lib::core::mentions::{
    link_mention, outgoing_links, unlinked_mentions, LinkMentionRequest,
};
use lgo_sidian_lib::core::move_note::{
    apply_link_updates, move_image, move_note, plan_link_updates, rename_attachment, rename_folder,
    LinkUpdateRequest, MoveImageRequest, MoveRequest, RenameAttachmentRequest, RenameFolderRequest,
};
use lgo_sidian_lib::core::note::{create_note, read_note, save_note_revised};
use lgo_sidian_lib::core::ocr::{ocr_status, OcrConfig};
use lgo_sidian_lib::core::preferences::{
    ensure_config_dir, load_preferences, save_preferences, PreferenceIdentity, Preferences,
};
use lgo_sidian_lib::core::render::{render_markdown, render_note_markdown};
use lgo_sidian_lib::core::search::IndexStatus;
use lgo_sidian_lib::core::tags::{
    load_tag_tree, save_tag_tree, tag_tree_from_value, INVALID_TAG_TREE, TAG_TREE_CORRUPT,
    TAG_TREE_UNAVAILABLE,
};
use lgo_sidian_lib::core::tasks::{query_tasks, today_local};
use lgo_sidian_lib::core::types::{AppInfo, BookmarkList, VaultInfo};
use lgo_sidian_lib::core::vault::{
    create_folder, display_path, list_attachments, list_folders, list_notes, validate_root,
};
use lgo_sidian_lib::core::watch::{EventPage, EventStream, VaultWatcher};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{atomic::Ordering, Arc, Mutex};
use std::time::Duration;

struct ServerState {
    root: PathBuf,
    config_dir: PathBuf,
    indexes: Mutex<VaultIndexes>,
    events: EventStream,
    // Uniquement des empreintes SHA-256 et les identités dérivées, jamais les tokens bruts.
    identities: HashMap<String, PreferenceIdentity>,
}

fn api_error(err: String) -> Response {
    let status = match err.split_once(':').map(|(code, _)| code) {
        Some("CONFLICT" | "MOVE_EXISTS" | "VAULT_CHANGED") => StatusCode::CONFLICT,
        Some("MOVE_LIMIT" | "LINKS_LIMIT") => StatusCode::PAYLOAD_TOO_LARGE,
        Some("MOVE_FAILED" | "MOVE_PARTIAL") => StatusCode::INTERNAL_SERVER_ERROR,
        _ if err.contains("introuvable") => StatusCode::NOT_FOUND,
        _ => StatusCode::BAD_REQUEST,
    };
    (status, Json(serde_json::json!({ "error": err }))).into_response()
}

fn identity_required() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(serde_json::json!({ "error": "identity_required" })),
    )
        .into_response()
}

fn preferences_error(status: StatusCode, code: &str) -> Response {
    (status, Json(serde_json::json!({ "error": code }))).into_response()
}

fn search_error(error: String) -> Response {
    if error.starts_with("invalid_query") {
        return preferences_error(StatusCode::BAD_REQUEST, "invalid_query");
    }
    if error.starts_with("invalid_limit") {
        return preferences_error(StatusCode::BAD_REQUEST, "invalid_limit");
    }
    preferences_error(StatusCode::INTERNAL_SERVER_ERROR, "search_unavailable")
}

fn with_indexes<R>(
    st: &ServerState,
    operation: impl FnOnce(&mut VaultIndexes, &FsPath) -> Result<R, String>,
) -> Result<R, String> {
    let mut guard = st
        .indexes
        .lock()
        .map_err(|_| "vault_unavailable".to_string())?;
    operation(&mut guard, &st.root)
}

fn start_watcher(st: &Arc<ServerState>, poll: Option<Duration>) -> Result<VaultWatcher, String> {
    let active = Arc::downgrade(st);
    VaultWatcher::start_with_poll(st.root.clone(), poll, move |cancelled, scan| {
        let Some(st) = active.upgrade() else {
            return Ok(());
        };
        with_indexes(&st, |indexes, _| {
            if !cancelled.load(Ordering::Acquire) {
                st.events.publish(scan.apply(indexes)?);
            }
            Ok(())
        })
    })
    .map(|(watcher, _)| watcher)
}

async fn indexed_mutation<T: Send + 'static>(
    st: Arc<ServerState>,
    operation: impl FnOnce(&mut VaultIndexes, &FsPath) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(move || with_indexes(&st, operation))
        .await
        .map_err(|_| "vault_unavailable".to_string())?
}

fn link_error(code: &'static str) -> Response {
    let status = match code {
        "note_not_found" => StatusCode::NOT_FOUND,
        "invalid_link_target" => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (
        status,
        Json(serde_json::json!({ "error": code, "code": code })),
    )
        .into_response()
}

#[derive(Deserialize)]
struct BacklinkQuery {
    target: String,
}

async fn get_backlinks(
    State(st): State<Arc<ServerState>>,
    query: Result<Query<BacklinkQuery>, axum::extract::rejection::QueryRejection>,
) -> Response {
    let Ok(Query(query)) = query else {
        return link_error("invalid_link_target");
    };
    match tokio::task::spawn_blocking(move || backlinks(&st.root, &query.target)).await {
        Ok(Ok(links)) => Json(links).into_response(),
        Ok(Err(code)) => link_error(code),
        Err(_) => link_error("vault_unavailable"),
    }
}

#[derive(Deserialize)]
struct OutgoingQuery {
    source: String,
}

async fn get_outgoing_links(
    State(st): State<Arc<ServerState>>,
    query: Result<Query<OutgoingQuery>, QueryRejection>,
) -> Response {
    let Ok(Query(query)) = query else {
        return link_error("invalid_link_target");
    };
    match tokio::task::spawn_blocking(move || outgoing_links(&st.root, &query.source)).await {
        Ok(Ok(links)) => Json(links).into_response(),
        Ok(Err(code)) => link_error(code),
        Err(_) => link_error("vault_unavailable"),
    }
}

async fn get_unlinked_mentions(
    State(st): State<Arc<ServerState>>,
    query: Result<Query<BacklinkQuery>, QueryRejection>,
) -> Response {
    let Ok(Query(query)) = query else {
        return link_error("invalid_link_target");
    };
    match tokio::task::spawn_blocking(move || unlinked_mentions(&st.root, &query.target)).await {
        Ok(Ok(mentions)) => Json(mentions).into_response(),
        Ok(Err(code)) => link_error(code),
        Err(_) => link_error("vault_unavailable"),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkMentionBody {
    #[serde(flatten)]
    request: LinkMentionRequest,
    expected_root: Option<String>,
}

/// Stable codes; core messages (I/O, size) are never echoed as a code.
fn mention_error(error: String) -> Response {
    match error.as_str() {
        "mention_conflict" => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": error, "code": error })),
        )
            .into_response(),
        "note_not_found" => link_error("note_not_found"),
        "invalid_link_target" => link_error("invalid_link_target"),
        _ if error.starts_with("VAULT_CHANGED") => api_error(error),
        _ => link_error("mention_unavailable"),
    }
}

async fn post_link_mention(
    State(st): State<Arc<ServerState>>,
    body: Result<Json<LinkMentionBody>, JsonRejection>,
) -> Response {
    let Ok(Json(body)) = body else {
        return link_error("invalid_link_target");
    };
    match indexed_mutation(st, move |indexes, root| {
        if let Some(expected_root) = body.expected_root.as_deref() {
            check_root(root, expected_root)?;
        }
        let note = link_mention(root, &body.request)?;
        indexes.record_write(root, &note);
        Ok(note)
    })
    .await
    {
        Ok(note) => Json(note).into_response(),
        Err(error) => mention_error(error),
    }
}

#[derive(Deserialize)]
struct EventsQuery {
    since: Option<u64>,
}

async fn get_events(
    State(st): State<Arc<ServerState>>,
    Query(query): Query<EventsQuery>,
) -> Json<EventPage> {
    Json(st.events.poll(query.since).await)
}

fn prepare_index_path(
    directory: &FsPath,
    root: &FsPath,
    config_dir: &FsPath,
) -> Result<PathBuf, String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let directory = dunce::canonicalize(directory).map_err(|error| error.to_string())?;
    let root = dunce::canonicalize(root).map_err(|error| error.to_string())?;
    let config = dunce::canonicalize(config_dir).map_err(|error| error.to_string())?;
    if directory.starts_with(&root) || directory.starts_with(&config) {
        return Err("index_directory_outside_vault_and_config_required".into());
    }
    Ok(directory.join("index.sqlite3"))
}

fn parse_identities(
    legacy_token: Option<&str>,
    multiple_tokens: Option<&str>,
) -> Result<HashMap<String, PreferenceIdentity>, String> {
    let mut tokens = Vec::new();
    if let Some(token) = legacy_token
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        tokens.push(token);
    }
    if let Some(value) = multiple_tokens
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        for token in value.split(',') {
            let token = token.trim();
            if token.is_empty() {
                return Err("LGO_SIDIAN_TOKENS contient une entrée vide.".into());
            }
            tokens.push(token);
        }
    }

    let mut identities = HashMap::new();
    for token in tokens {
        let identity = PreferenceIdentity::from_token(token);
        if identities
            .insert(identity.as_hex().to_string(), identity)
            .is_some()
        {
            return Err("Chaque token configuré doit être distinct.".into());
        }
    }
    Ok(identities)
}

fn is_auth_required(value: Option<&str>) -> bool {
    value
        .map(|value| value.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

/// Optional periodic rescan, in whole seconds (1–60).
fn parse_watch_poll(value: Option<&str>) -> Result<Option<Duration>, &'static str> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    match value.parse::<u64>() {
        Ok(seconds @ 1..=60) => Ok(Some(Duration::from_secs(seconds))),
        _ => Err("LGO_SIDIAN_WATCH_POLL_SECONDS doit être un entier entre 1 et 60"),
    }
}

fn validate_auth_configuration(
    identities: &HashMap<String, PreferenceIdentity>,
    require_auth: bool,
) -> Result<(), &'static str> {
    if require_auth && identities.is_empty() {
        return Err("au moins une identité doit être configurée");
    }
    Ok(())
}

async fn auth(State(st): State<Arc<ServerState>>, mut req: Request, next: Next) -> Response {
    if req.uri().path() == "/api/health" {
        return next.run(req).await;
    }

    if !st.identities.is_empty() {
        let provided = req
            .headers()
            .get(AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .unwrap_or("");
        if provided.is_empty() {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "Token d'accès requis ou invalide" })),
            )
                .into_response();
        }
        let presented = PreferenceIdentity::from_token(provided);
        let Some(identity) = st.identities.get(presented.as_hex()).cloned() else {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "Token d'accès requis ou invalide" })),
            )
                .into_response();
        };
        req.extensions_mut().insert(identity);
    }

    // Sans identité configurée, les autres API restent ouvertes mais aucune préférence
    // anonyme commune n'est lue ou créée.
    if req.uri().path() == "/api/preferences"
        && req.extensions().get::<PreferenceIdentity>().is_none()
    {
        return identity_required();
    }
    next.run(req).await
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "status": "ok",
        "service": "lgo-sidian",
        "version": env!("CARGO_PKG_VERSION")
    }))
}

async fn info(State(st): State<Arc<ServerState>>) -> Json<AppInfo> {
    Json(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        default_vault: display_path(&st.root),
    })
}

async fn get_notes(State(st): State<Arc<ServerState>>) -> Response {
    match list_notes(&st.root) {
        Ok(notes) => Json(VaultInfo {
            root_path: display_path(&st.root),
            notes,
        })
        .into_response(),
        Err(e) => api_error(e),
    }
}

async fn get_note(
    State(st): State<Arc<ServerState>>,
    Path(relative_path): Path<String>,
) -> Response {
    match read_note(&st.root, &relative_path) {
        Ok(note) => Json(note).into_response(),
        Err(e) => api_error(e),
    }
}

#[derive(Deserialize)]
struct CreateBody {
    title: String,
    folder: Option<String>,
}

async fn post_note(State(st): State<Arc<ServerState>>, Json(body): Json<CreateBody>) -> Response {
    match indexed_mutation(st, move |indexes, root| {
        let note = create_note(root, body.folder.as_deref(), &body.title)?;
        indexes.record_write(root, &note);
        Ok(note)
    })
    .await
    {
        Ok(note) => (StatusCode::CREATED, Json(note)).into_response(),
        Err(e) => api_error(e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveBody {
    content: String,
    expected_modified_at: Option<String>,
    expected_revision: Option<String>,
    expected_root: Option<String>,
}

async fn put_note(
    State(st): State<Arc<ServerState>>,
    Path(relative_path): Path<String>,
    Json(body): Json<SaveBody>,
) -> Response {
    match indexed_mutation(st, move |indexes, root| {
        if let Some(expected_root) = body.expected_root.as_deref() {
            check_root(root, expected_root)?;
        }
        let note = save_note_revised(
            root,
            &relative_path,
            &body.content,
            body.expected_modified_at.as_deref(),
            body.expected_revision.as_deref(),
        )?;
        indexes.record_write(root, &note);
        Ok(note)
    })
    .await
    {
        Ok(note) => Json(note).into_response(),
        Err(e) => api_error(e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpectedVault {
    expected_root: String,
}

fn check_root(root: &FsPath, expected: &str) -> Result<(), String> {
    if display_path(root) != expected {
        return Err("VAULT_CHANGED: L'opération appartient à un autre vault.".into());
    }
    Ok(())
}

async fn get_folders(
    State(st): State<Arc<ServerState>>,
    Query(query): Query<ExpectedVault>,
) -> Response {
    match tokio::task::spawn_blocking(move || {
        check_root(&st.root, &query.expected_root)?;
        list_folders(&st.root)
    })
    .await
    {
        Ok(Ok(folders)) => Json(folders).into_response(),
        Ok(Err(e)) => api_error(e),
        Err(_) => api_error("vault_unavailable".into()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateFolderBody {
    parent: String,
    name: String,
}

fn folder_error(status: StatusCode, code: &str) -> Response {
    (
        status,
        Json(serde_json::json!({ "error": code, "code": code })),
    )
        .into_response()
}

async fn post_folder(
    State(st): State<Arc<ServerState>>,
    query: Result<Query<ExpectedVault>, QueryRejection>,
    body: Result<Json<CreateFolderBody>, JsonRejection>,
) -> Response {
    let response = match (query, body) {
        (Err(_), _) => folder_error(StatusCode::BAD_REQUEST, "invalid_folder_request"),
        (_, Err(error)) => {
            let status = match error.status() {
                status @ (StatusCode::PAYLOAD_TOO_LARGE | StatusCode::UNSUPPORTED_MEDIA_TYPE) => {
                    status
                }
                _ => StatusCode::BAD_REQUEST,
            };
            folder_error(status, "invalid_folder_request")
        }
        (Ok(Query(query)), Ok(Json(body))) => {
            match indexed_mutation(st, move |_, root| {
                create_folder(root, &body.parent, &body.name, &query.expected_root)
                    .map_err(str::to_owned)
            })
            .await
            {
                Ok(relative) => (StatusCode::CREATED, Json(relative)).into_response(),
                Err(code) => {
                    let (status, code) = match code.as_str() {
                        code @ ("invalid_folder_request"
                        | "invalid_folder_name"
                        | "invalid_folder_parent") => (StatusCode::BAD_REQUEST, code),
                        code @ "folder_parent_not_found" => (StatusCode::NOT_FOUND, code),
                        code @ ("folder_exists" | "VAULT_CHANGED") => (StatusCode::CONFLICT, code),
                        _ => (StatusCode::INTERNAL_SERVER_ERROR, "folder_unavailable"),
                    };
                    folder_error(status, code)
                }
            }
        }
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SaveAttachmentQuery {
    expected_root: String,
    folder: String,
    name: String,
}

/// Raw image bytes (`application/octet-stream`), metadata in the query string.
async fn post_attachment(
    State(st): State<Arc<ServerState>>,
    query: Result<Query<SaveAttachmentQuery>, QueryRejection>,
    body: Result<axum::body::Bytes, axum::extract::rejection::BytesRejection>,
) -> Response {
    let response = match (query, body) {
        (Err(_), _) => folder_error(StatusCode::BAD_REQUEST, "invalid_attachment_request"),
        (_, Err(error)) => {
            if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
                folder_error(StatusCode::PAYLOAD_TOO_LARGE, "attachment_too_large")
            } else {
                folder_error(StatusCode::BAD_REQUEST, "invalid_attachment_request")
            }
        }
        (Ok(Query(query)), Ok(bytes)) => {
            match indexed_mutation(st, move |_, root| {
                save_attachment(
                    root,
                    &query.folder,
                    &query.name,
                    &bytes,
                    &query.expected_root,
                )
                .map_err(str::to_owned)
            })
            .await
            {
                Ok(saved) => (StatusCode::CREATED, Json(saved)).into_response(),
                Err(code) => {
                    let (status, code) = match code.as_str() {
                        code @ ("invalid_attachment_request"
                        | "invalid_attachment_name"
                        | "invalid_attachment_folder") => (StatusCode::BAD_REQUEST, code),
                        code @ ("unsupported_attachment_type" | "invalid_attachment_format") => {
                            (StatusCode::UNSUPPORTED_MEDIA_TYPE, code)
                        }
                        code @ "attachment_too_large" => (StatusCode::PAYLOAD_TOO_LARGE, code),
                        code @ ("VAULT_CHANGED" | "attachment_name_exhausted") => {
                            (StatusCode::CONFLICT, code)
                        }
                        _ => (StatusCode::INTERNAL_SERVER_ERROR, "attachment_unavailable"),
                    };
                    folder_error(status, code)
                }
            }
        }
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DrawingExportQuery {
    expected_root: String,
    note_path: String,
    format: String,
}

/// Automatic PNG/SVG export of an Excalidraw note, written next to it.
async fn put_drawing_export(
    State(st): State<Arc<ServerState>>,
    query: Result<Query<DrawingExportQuery>, QueryRejection>,
    body: Result<axum::body::Bytes, axum::extract::rejection::BytesRejection>,
) -> Response {
    let response = match (query, body) {
        (Err(_), _) => folder_error(StatusCode::BAD_REQUEST, "invalid_drawing_export"),
        (_, Err(error)) => {
            if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
                folder_error(StatusCode::PAYLOAD_TOO_LARGE, "attachment_too_large")
            } else {
                folder_error(StatusCode::BAD_REQUEST, "invalid_drawing_export")
            }
        }
        (Ok(Query(query)), Ok(bytes)) => {
            match indexed_mutation(st, move |_, root| {
                export_drawing(
                    root,
                    &query.note_path,
                    &query.format,
                    &bytes,
                    &query.expected_root,
                )
                .map_err(str::to_owned)
            })
            .await
            {
                Ok(relative_path) => {
                    Json(serde_json::json!({ "relativePath": relative_path })).into_response()
                }
                Err(code) => {
                    let (status, code) = match code.as_str() {
                        code @ "invalid_drawing_export" => (StatusCode::BAD_REQUEST, code),
                        code @ "invalid_attachment_format" => {
                            (StatusCode::UNSUPPORTED_MEDIA_TYPE, code)
                        }
                        code @ "attachment_too_large" => (StatusCode::PAYLOAD_TOO_LARGE, code),
                        code @ "VAULT_CHANGED" => (StatusCode::CONFLICT, code),
                        _ => (StatusCode::INTERNAL_SERVER_ERROR, "attachment_unavailable"),
                    };
                    folder_error(status, code)
                }
            }
        }
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

async fn get_dashboard(
    State(st): State<Arc<ServerState>>,
    Query(query): Query<ExpectedVault>,
) -> Response {
    if let Err(error) = check_root(&st.root, &query.expected_root) {
        return api_error(error);
    }
    match tokio::task::spawn_blocking(move || list_dashboard(&st.root)).await {
        Ok(Ok(catalog)) => ([(header::CACHE_CONTROL, "no-store")], Json(catalog)).into_response(),
        _ => preferences_error(StatusCode::INTERNAL_SERVER_ERROR, DASHBOARD_UNAVAILABLE),
    }
}

async fn post_move_note(
    State(st): State<Arc<ServerState>>,
    Query(query): Query<ExpectedVault>,
    Json(request): Json<MoveRequest>,
) -> Response {
    match indexed_mutation(st, move |indexes, root| {
        check_root(root, &query.expected_root)?;
        move_note(root, indexes, request)
    })
    .await
    {
        Ok(moved) => Json(moved).into_response(),
        Err(e) => api_error(e),
    }
}

async fn post_move_image(
    State(st): State<Arc<ServerState>>,
    Query(query): Query<ExpectedVault>,
    Json(request): Json<MoveImageRequest>,
) -> Response {
    match indexed_mutation(st, move |indexes, root| {
        check_root(root, &query.expected_root)?;
        move_image(root, indexes, request)
    })
    .await
    {
        Ok(moved) => Json(moved).into_response(),
        Err(e) => api_error(e),
    }
}

async fn post_rename_folder(
    State(st): State<Arc<ServerState>>,
    Query(query): Query<ExpectedVault>,
    Json(request): Json<RenameFolderRequest>,
) -> Response {
    match indexed_mutation(st, move |indexes, root| {
        check_root(root, &query.expected_root)?;
        rename_folder(root, indexes, request)
    })
    .await
    {
        Ok(renamed) => Json(renamed).into_response(),
        Err(e) => api_error(e),
    }
}

async fn post_update_links(
    State(st): State<Arc<ServerState>>,
    Query(query): Query<ExpectedVault>,
    Json(request): Json<LinkUpdateRequest>,
) -> Response {
    // Plan without the index lock (reads only), then apply revision-checked writes.
    let planner = st.clone();
    let planned = tokio::task::spawn_blocking(move || {
        check_root(&planner.root, &query.expected_root)?;
        plan_link_updates(&planner.root, &request)
    })
    .await
    .map_err(|_| "vault_unavailable".to_string())
    .and_then(|result| result);
    let plan = match planned {
        Ok(plan) => plan,
        Err(e) => return api_error(e),
    };
    match indexed_mutation(st, move |indexes, root| {
        Ok(apply_link_updates(root, indexes, plan))
    })
    .await
    {
        Ok(links) => Json(links).into_response(),
        Err(e) => api_error(e),
    }
}

async fn post_rename_attachment(
    State(st): State<Arc<ServerState>>,
    Query(query): Query<ExpectedVault>,
    Json(request): Json<RenameAttachmentRequest>,
) -> Response {
    match indexed_mutation(st, move |indexes, root| {
        check_root(root, &query.expected_root)?;
        rename_attachment(root, indexes, request)
    })
    .await
    {
        Ok(renamed) => Json(renamed).into_response(),
        Err(e) => api_error(e),
    }
}

async fn remove_note(
    State(st): State<Arc<ServerState>>,
    Path(relative_path): Path<String>,
) -> Response {
    match indexed_mutation(st, move |indexes, root| {
        delete_note_and_bookmark(root, &relative_path)?;
        indexes.remove(&relative_path.replace('\\', "/"));
        Ok(())
    })
    .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => api_error(e),
    }
}

// JSON may encode each UTF-8 input byte as a six-byte escape, plus the path
// and a small envelope. The core still enforces the decoded 2 MiB limit.
const DIAGRAM_BODY_LIMIT: usize = 6 * (MAX_DIAGRAM_BYTES + MAX_DIAGRAM_PATH_BYTES) + 1024;

fn diagram_error(error: DiagramError) -> Response {
    let status = match error {
        DiagramError::InvalidPath => StatusCode::BAD_REQUEST,
        DiagramError::MissingFolder | DiagramError::NotFound => StatusCode::NOT_FOUND,
        DiagramError::InvalidContent => StatusCode::UNPROCESSABLE_ENTITY,
        DiagramError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
        DiagramError::AlreadyExists | DiagramError::RevisionConflict => StatusCode::CONFLICT,
        DiagramError::Unavailable => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (
        status,
        Json(serde_json::json!({ "error": error.to_string(), "code": error.code() })),
    )
        .into_response()
}

fn diagram_json_error(rejection: JsonRejection) -> Response {
    let status = rejection.status();
    let code = if status == StatusCode::PAYLOAD_TOO_LARGE {
        "diagram_body_too_large"
    } else {
        "invalid_diagram_request"
    };
    (
        status,
        Json(serde_json::json!({ "error": code, "code": code })),
    )
        .into_response()
}

async fn diagram_operation<T: serde::Serialize + Send + 'static>(
    st: Arc<ServerState>,
    success: StatusCode,
    operation: impl FnOnce(&FsPath) -> Result<T, DiagramError> + Send + 'static,
) -> Response {
    match tokio::task::spawn_blocking(move || operation(&st.root)).await {
        Ok(Ok(result)) => (success, Json(result)).into_response(),
        Ok(Err(error)) => diagram_error(error),
        Err(_) => diagram_error(DiagramError::Unavailable),
    }
}

async fn get_diagrams(State(st): State<Arc<ServerState>>) -> Response {
    diagram_operation(st, StatusCode::OK, list_diagram_catalog).await
}

/// Recycle Bin only (`trash`). `?expectedRoot=` is mandatory like every mutation.
async fn delete_diagram_route(
    State(st): State<Arc<ServerState>>,
    path: Result<Path<String>, PathRejection>,
    query: Result<Query<ExpectedVault>, axum::extract::rejection::QueryRejection>,
) -> Response {
    let Ok(Path(relative_path)) = path else {
        return diagram_error(DiagramError::InvalidPath);
    };
    let Ok(Query(query)) = query else {
        return diagram_error(DiagramError::InvalidPath);
    };
    let result = tokio::task::spawn_blocking(move || {
        check_root(&st.root, &query.expected_root).map_err(|_| None)?;
        // Same serialization as `indexed_mutation`: hold the index lock while mutating.
        let mut indexes = st
            .indexes
            .lock()
            .map_err(|_| Some(DiagramError::Unavailable))?;
        delete_diagram(&st.root, &relative_path).map_err(Some)?;
        if attachment_mime(&relative_path).is_some() {
            indexes.remove_search_entry(&relative_path.replace('\\', "/"));
        }
        Ok::<(), Option<DiagramError>>(())
    })
    .await;
    match result {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(None)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "error": "VAULT_CHANGED: L'opération appartient à un autre vault.",
                "code": "VAULT_CHANGED",
            })),
        )
            .into_response(),
        Ok(Err(Some(error))) => diagram_error(error),
        Err(_) => diagram_error(DiagramError::Unavailable),
    }
}

async fn get_attachments(State(st): State<Arc<ServerState>>) -> Response {
    match tokio::task::spawn_blocking(move || list_attachments(&st.root)).await {
        Ok(Ok(files)) => Json(files).into_response(),
        _ => preferences_error(StatusCode::INTERNAL_SERVER_ERROR, "attachment_unavailable"),
    }
}

async fn get_attachment(
    State(st): State<Arc<ServerState>>,
    path: Result<Path<String>, PathRejection>,
) -> Response {
    let Ok(Path(relative_path)) = path else {
        return preferences_error(StatusCode::BAD_REQUEST, "invalid_attachment");
    };
    match tokio::task::spawn_blocking(move || read_attachment(&st.root, &relative_path)).await {
        Ok(Ok((mime, bytes))) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CONTENT_DISPOSITION, "attachment"),
                (header::CACHE_CONTROL, "no-store"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                // SVG attachments: never run scripts even if opened directly.
                (
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                ),
            ],
            bytes,
        )
            .into_response(),
        Ok(Err(code)) => {
            let status = match code {
                "attachment_not_found" => StatusCode::NOT_FOUND,
                "attachment_too_large" => StatusCode::PAYLOAD_TOO_LARGE,
                "attachment_unavailable" => StatusCode::INTERNAL_SERVER_ERROR,
                _ => StatusCode::BAD_REQUEST,
            };
            preferences_error(status, code)
        }
        Err(_) => preferences_error(StatusCode::INTERNAL_SERVER_ERROR, "attachment_unavailable"),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GalleryQuery {
    folder: String,
    expected_root: Option<String>,
}

fn gallery_error(code: &str) -> Response {
    let status = match code {
        "gallery_folder_not_found" => StatusCode::NOT_FOUND,
        "invalid_gallery_folder" => StatusCode::BAD_REQUEST,
        "VAULT_CHANGED" => StatusCode::CONFLICT,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    preferences_error(status, code)
}

async fn get_gallery(
    State(st): State<Arc<ServerState>>,
    query: Result<Query<GalleryQuery>, axum::extract::rejection::QueryRejection>,
) -> Response {
    let Ok(Query(query)) = query else {
        return gallery_error("invalid_gallery_folder");
    };
    match tokio::task::spawn_blocking(move || {
        if let Some(expected) = query.expected_root.as_deref() {
            if check_root(&st.root, expected).is_err() {
                return Err("VAULT_CHANGED");
            }
        }
        list_folder_images(&st.root, &query.folder)
    })
    .await
    {
        Ok(Ok(images)) => Json(images).into_response(),
        Ok(Err(code)) => gallery_error(code),
        Err(_) => gallery_error("gallery_unavailable"),
    }
}

async fn get_diagram(
    State(st): State<Arc<ServerState>>,
    path: Result<Path<String>, PathRejection>,
) -> Response {
    let Ok(Path(relative_path)) = path else {
        return diagram_error(DiagramError::InvalidPath);
    };
    diagram_operation(st, StatusCode::OK, move |root| {
        read_diagram(root, &relative_path)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateDiagramBody {
    relative_path: String,
    content: String,
}

async fn post_diagram(
    State(st): State<Arc<ServerState>>,
    payload: Result<Json<CreateDiagramBody>, JsonRejection>,
) -> Response {
    let Json(body) = match payload {
        Ok(payload) => payload,
        Err(rejection) => return diagram_json_error(rejection),
    };
    diagram_operation(st, StatusCode::CREATED, move |root| {
        create_diagram(root, &body.relative_path, body.content)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SaveDiagramBody {
    content: String,
    expected_revision: String,
}

async fn put_diagram(
    State(st): State<Arc<ServerState>>,
    path: Result<Path<String>, PathRejection>,
    payload: Result<Json<SaveDiagramBody>, JsonRejection>,
) -> Response {
    let Ok(Path(relative_path)) = path else {
        return diagram_error(DiagramError::InvalidPath);
    };
    let Json(body) = match payload {
        Ok(payload) => payload,
        Err(rejection) => return diagram_json_error(rejection),
    };
    diagram_operation(st, StatusCode::OK, move |root| {
        save_diagram(root, &relative_path, body.content, &body.expected_revision)
    })
    .await
}

async fn get_bookmarks(State(st): State<Arc<ServerState>>) -> Response {
    match load_bookmarks(&st.root) {
        Ok(bookmarks) => Json(BookmarkList { bookmarks }).into_response(),
        Err(e) => api_error(e),
    }
}

#[derive(Deserialize)]
struct BookmarkToggleBody {
    #[serde(rename = "relativePath")]
    relative_path: String,
}

async fn post_bookmark_toggle(
    State(st): State<Arc<ServerState>>,
    Json(body): Json<BookmarkToggleBody>,
) -> Response {
    match toggle_bookmark(&st.root, &body.relative_path) {
        Ok(bookmarks) => Json(BookmarkList { bookmarks }).into_response(),
        Err(e) => api_error(e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenderBody {
    content: String,
    source_path: Option<String>,
}

async fn render(State(st): State<Arc<ServerState>>, Json(body): Json<RenderBody>) -> Response {
    let rendered = tokio::task::spawn_blocking(move || match body.source_path {
        Some(source) => render_note_markdown(&st.root, &body.content, &source),
        None => Ok(render_markdown(&body.content)),
    })
    .await;
    match rendered {
        Ok(Ok(html)) => Json(serde_json::json!({ "html": html })).into_response(),
        Ok(Err(code)) => link_error(code),
        Err(_) => link_error("vault_unavailable"),
    }
}

async fn get_preferences(
    State(st): State<Arc<ServerState>>,
    Extension(identity): Extension<PreferenceIdentity>,
) -> Response {
    let path = identity.preferences_path(&st.config_dir);
    match load_preferences(&path) {
        Ok(preferences) => Json(preferences).into_response(),
        Err(_) => preferences_error(StatusCode::INTERNAL_SERVER_ERROR, "preferences_unavailable"),
    }
}

async fn put_preferences(
    State(st): State<Arc<ServerState>>,
    Extension(identity): Extension<PreferenceIdentity>,
    payload: Result<Json<Preferences>, JsonRejection>,
) -> Response {
    let Json(preferences) = match payload {
        Ok(payload) => payload,
        Err(_) => {
            return preferences_error(StatusCode::BAD_REQUEST, "invalid_preferences");
        }
    };
    if preferences.validate().is_err() {
        return preferences_error(StatusCode::BAD_REQUEST, "invalid_preferences");
    }
    let path = identity.preferences_path(&st.config_dir);
    match save_preferences(&path, &preferences) {
        Ok(()) => Json(preferences).into_response(),
        Err(_) => preferences_error(StatusCode::INTERNAL_SERVER_ERROR, "preferences_unavailable"),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchBody {
    query: String,
    limit: Option<u32>,
}

async fn search(
    State(st): State<Arc<ServerState>>,
    payload: Result<Json<SearchBody>, JsonRejection>,
) -> Response {
    let Json(body) = match payload {
        Ok(body) => body,
        Err(_) => return preferences_error(StatusCode::BAD_REQUEST, "invalid_query"),
    };
    match indexed_mutation(st, move |indexes, root| {
        indexes.search(root)?.search(root, &body.query, body.limit)
    })
    .await
    {
        Ok(response) => Json(response).into_response(),
        Err(error) => search_error(error),
    }
}

fn index_root_error(error: &str) -> Response {
    if error.starts_with("VAULT_CHANGED:") {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "VAULT_CHANGED", "code": "VAULT_CHANGED" })),
        )
            .into_response();
    }
    preferences_error(StatusCode::BAD_REQUEST, "invalid_expected_root")
}

async fn get_index_status(
    State(st): State<Arc<ServerState>>,
    query: Result<Query<ExpectedVault>, QueryRejection>,
) -> Response {
    let Ok(Query(query)) = query else {
        return index_root_error("invalid_expected_root");
    };
    if let Err(error) = ensure_index_root(&st.root, &query.expected_root) {
        return index_root_error(&error);
    }
    let status = tokio::task::spawn_blocking(move || {
        st.indexes
            .lock()
            .map_or(IndexStatus::Unavailable, |indexes| indexes.index_status())
    })
    .await
    .unwrap_or(IndexStatus::Unavailable);
    Json(status).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReindexBody {
    expected_root: Option<String>,
}

async fn reindex(
    State(st): State<Arc<ServerState>>,
    payload: Result<Option<Json<ReindexBody>>, JsonRejection>,
) -> Response {
    let expected_root = match payload {
        Ok(Some(Json(body))) => body.expected_root,
        Ok(None) => None,
        Err(_) => return preferences_error(StatusCode::BAD_REQUEST, "invalid_reindex_request"),
    };
    if let Some(expected_root) = expected_root.as_deref() {
        if let Err(error) = ensure_index_root(&st.root, expected_root) {
            return index_root_error(&error);
        }
    }
    match indexed_mutation(st, |indexes, root| indexes.reindex(root)).await {
        Ok(status) => Json(status).into_response(),
        Err(error) => search_error(error),
    }
}

/// Read-only OCR status (same payload as `get_ocr_status_cmd`). ONNX is available
/// only in explicit `ocr-onnx` builds with verified local models and a runtime;
/// the size limit comes from `LGO_SIDIAN_OCR_MAX_FILE_MB`, never from HTTP.
async fn get_ocr_status() -> Response {
    match tokio::task::spawn_blocking(|| ocr_status(&OcrConfig::from_env())).await {
        Ok(status) => Json(status).into_response(),
        Err(_) => search_error("ocr_status_unavailable".into()),
    }
}

/// Advances PDF/OCR extraction in the background without waiting for a search.
fn spawn_attachment_pump(st: Arc<ServerState>) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
        loop {
            interval.tick().await;
            let _ = indexed_mutation(st.clone(), |indexes, root| {
                indexes.poll_attachment_text(root)
            })
            .await;
        }
    });
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TasksQueryBody {
    query: String,
}

fn tasks_query_error(error: lgo_sidian_lib::core::tasks::QueryError) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({
            "error": error.display(),
            "code": "invalid_task_query",
            "line": error.line,
        })),
    )
        .into_response()
}

/// Exécute une requête `tasks` sur l'index en cache (construit au premier appel).
async fn tasks_query(
    State(st): State<Arc<ServerState>>,
    payload: Result<Json<TasksQueryBody>, JsonRejection>,
) -> Response {
    let Json(body) = match payload {
        Ok(payload) => payload,
        Err(_) => return preferences_error(StatusCode::BAD_REQUEST, "invalid_task_query"),
    };
    if body.query.trim().is_empty() {
        return preferences_error(StatusCode::BAD_REQUEST, "invalid_task_query");
    }
    let result = indexed_mutation(st, move |indexes, root| {
        Ok(query_tasks(
            indexes.tasks(root)?,
            &body.query,
            today_local(),
        ))
    })
    .await;
    match result {
        Ok(Ok(query_result)) => Json(query_result).into_response(),
        Ok(Err(query_error)) => tasks_query_error(query_error),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": error, "code": "tasks_unavailable" })),
        )
            .into_response(),
    }
}

fn tag_tree_error(error: String) -> Response {
    let (status, code) = match error.as_str() {
        TAG_TREE_CORRUPT => (StatusCode::CONFLICT, TAG_TREE_CORRUPT),
        INVALID_TAG_TREE => (StatusCode::BAD_REQUEST, INVALID_TAG_TREE),
        TAG_TREE_UNAVAILABLE => (StatusCode::INTERNAL_SERVER_ERROR, TAG_TREE_UNAVAILABLE),
        _ => (StatusCode::INTERNAL_SERVER_ERROR, "tags_unavailable"),
    };
    (
        status,
        Json(serde_json::json!({ "error": code, "code": code })),
    )
        .into_response()
}

/// Tags du vault avec leur nombre de notes (autocomplétion de l'arbre).
async fn get_tags(State(st): State<Arc<ServerState>>) -> Response {
    match indexed_mutation(st, |indexes, root| Ok(indexes.tags(root)?.tags())).await {
        Ok(tags) => Json(tags).into_response(),
        Err(error) => tag_tree_error(error),
    }
}

/// Arbre de tags résolu (nœuds + notes à plat). Un fichier corrompu → 409.
async fn get_tag_tree(State(st): State<Arc<ServerState>>) -> Response {
    match indexed_mutation(st, |indexes, root| {
        let tree = load_tag_tree(root)?;
        Ok(indexes.tags(root)?.resolve(&tree))
    })
    .await
    {
        Ok(tree) => Json(tree).into_response(),
        Err(error) => tag_tree_error(error),
    }
}

/// Enregistre l'arbre (validation stricte, écriture atomique) et le renvoie résolu.
async fn put_tag_tree(
    State(st): State<Arc<ServerState>>,
    payload: Result<Json<serde_json::Value>, JsonRejection>,
) -> Response {
    let Ok(Json(value)) = payload else {
        return tag_tree_error(INVALID_TAG_TREE.to_string());
    };
    match indexed_mutation(st, move |indexes, root| {
        let tree = save_tag_tree(root, tag_tree_from_value(value)?)?;
        Ok(indexes.tags(root)?.resolve(&tree))
    })
    .await
    {
        Ok(tree) => Json(tree).into_response(),
        Err(error) => tag_tree_error(error),
    }
}

fn file_styles_error(error: String) -> Response {
    let (status, code) = match error.as_str() {
        FILE_STYLES_CORRUPT => (StatusCode::CONFLICT, FILE_STYLES_CORRUPT),
        INVALID_FILE_STYLES => (StatusCode::BAD_REQUEST, INVALID_FILE_STYLES),
        _ => (StatusCode::INTERNAL_SERVER_ERROR, FILE_STYLES_UNAVAILABLE),
    };
    (
        status,
        Json(serde_json::json!({ "error": code, "code": code })),
    )
        .into_response()
}

/// Apparence des fichiers et dossiers (`.lgo-sidian/file-styles.json`).
async fn get_file_styles(State(st): State<Arc<ServerState>>) -> Response {
    match indexed_mutation(st, |_, root| load_file_styles(root)).await {
        Ok(styles) => Json(styles).into_response(),
        Err(error) => file_styles_error(error),
    }
}

async fn put_file_styles(
    State(st): State<Arc<ServerState>>,
    payload: Result<Json<serde_json::Value>, JsonRejection>,
) -> Response {
    let value = match payload {
        Ok(Json(value)) => value,
        Err(rejection) if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            return rejection.into_response()
        }
        Err(_) => return file_styles_error(INVALID_FILE_STYLES.to_string()),
    };
    match indexed_mutation(st, move |_, root| {
        save_file_styles(root, file_styles_from_value(value)?)
    })
    .await
    {
        Ok(styles) => Json(styles).into_response(),
        Err(error) => file_styles_error(error),
    }
}

fn build_app(st: Arc<ServerState>) -> Router {
    let auth_layer = middleware::from_fn_with_state(st.clone(), auth);
    // Keep even auth and query errors on this route out of HTTP caches.
    let index_status = Router::new()
        .route("/api/index/status", get(get_index_status))
        .route_layer(auth_layer.clone())
        .route_layer(middleware::map_response(|response: Response| async {
            ([(header::CACHE_CONTROL, "no-store")], response).into_response()
        }));
    Router::new()
        .route("/api/health", get(health))
        .route("/api/info", get(info))
        .route("/api/notes", get(get_notes).post(post_note))
        .route(
            "/api/attachments",
            get(get_attachments)
                .post(post_attachment)
                .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES)),
        )
        .route("/api/attachments/{*path}", get(get_attachment))
        .route("/api/dashboard", get(get_dashboard))
        .route("/api/gallery", get(get_gallery))
        .route(
            "/api/notes/{*path}",
            get(get_note).put(put_note).delete(remove_note),
        )
        .route(
            "/api/diagrams",
            get(get_diagrams)
                .post(post_diagram)
                .layer(DefaultBodyLimit::max(DIAGRAM_BODY_LIMIT)),
        )
        .route(
            "/api/diagrams/{*path}",
            get(get_diagram)
                .put(put_diagram)
                .delete(delete_diagram_route)
                .layer(DefaultBodyLimit::max(DIAGRAM_BODY_LIMIT)),
        )
        .route("/api/bookmarks", get(get_bookmarks))
        .route("/api/bookmarks/toggle", post(post_bookmark_toggle))
        .route("/api/tags", get(get_tags))
        .route("/api/tag-tree", get(get_tag_tree).put(put_tag_tree))
        .route(
            "/api/file-styles",
            get(get_file_styles).put(put_file_styles),
        )
        .route(
            "/api/drawings/export",
            put(put_drawing_export).layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES)),
        )
        .route("/api/links/backlinks", get(get_backlinks))
        .route("/api/links/outgoing", get(get_outgoing_links))
        .route("/api/links/mentions", get(get_unlinked_mentions))
        .route("/api/links/mentions/link", post(post_link_mention))
        .route("/api/vault/events", get(get_events))
        .route("/api/vault/folders", get(get_folders).post(post_folder))
        .route("/api/vault/move-note", post(post_move_note))
        .route("/api/vault/move-image", post(post_move_image))
        .route("/api/vault/rename-folder", post(post_rename_folder))
        .route("/api/vault/rename-attachment", post(post_rename_attachment))
        .route("/api/links/update", post(post_update_links))
        .route("/api/render", post(render))
        .route("/api/search", post(search))
        .route("/api/tasks/query", post(tasks_query))
        .route("/api/reindex", post(reindex))
        .route("/api/ocr/status", get(get_ocr_status))
        .route(
            "/api/preferences",
            get(get_preferences).put(put_preferences),
        )
        .layer(auth_layer)
        .merge(index_status)
        .with_state(st)
}

#[tokio::main]
async fn main() {
    let vault_raw = std::env::var("LGO_SIDIAN_VAULT").unwrap_or_else(|_| "/app/vault".to_string());
    if !PathBuf::from(&vault_raw).exists() {
        fs::create_dir_all(&vault_raw).expect("Impossible de créer le dossier du vault");
    }
    let root = validate_root(&vault_raw).expect("Dossier de vault invalide");
    let config_raw =
        std::env::var("LGO_SIDIAN_CONFIG_DIR").unwrap_or_else(|_| "/app/config".to_string());
    let config_dir =
        ensure_config_dir(PathBuf::from(&config_raw).as_path(), &root).unwrap_or_else(|error| {
            eprintln!("Configuration invalide : {error}");
            std::process::exit(2);
        });
    let legacy_token = std::env::var("LGO_SIDIAN_TOKEN").ok();
    let multiple_tokens = std::env::var("LGO_SIDIAN_TOKENS").ok();
    let identities = parse_identities(legacy_token.as_deref(), multiple_tokens.as_deref())
        .unwrap_or_else(|error| {
            eprintln!("Configuration d'authentification invalide : {error}");
            std::process::exit(2);
        });
    let require_auth = is_auth_required(std::env::var("LGO_SIDIAN_REQUIRE_AUTH").ok().as_deref());
    validate_auth_configuration(&identities, require_auth).unwrap_or_else(|error| {
        eprintln!("Configuration d'authentification invalide : {error}");
        std::process::exit(2);
    });
    let index_raw =
        std::env::var("LGO_SIDIAN_INDEX_DIR").unwrap_or_else(|_| "/app/index".to_string());
    let index_path =
        prepare_index_path(PathBuf::from(&index_raw).as_path(), &root, &config_dir).ok();
    let bind = std::env::var("LGO_SIDIAN_BIND").unwrap_or_else(|_| "127.0.0.1:8000".to_string());
    let watch_poll = parse_watch_poll(
        std::env::var("LGO_SIDIAN_WATCH_POLL_SECONDS")
            .ok()
            .as_deref(),
    )
    .unwrap_or_else(|error| {
        eprintln!("Configuration du watcher invalide : {error}");
        std::process::exit(2);
    });

    let auth_on = !identities.is_empty();
    let st = Arc::new(ServerState {
        root,
        config_dir,
        indexes: Mutex::new(VaultIndexes::new(index_path).with_ocr(OcrConfig::from_env())),
        events: EventStream::default(),
        identities,
    });
    let _watcher = start_watcher(&st, watch_poll)
        .map_err(|_| {
            eprintln!("Watcher du vault indisponible ; édition des notes conservée");
        })
        .ok();
    let app = build_app(st.clone());

    println!(
        "LGO Sidian server listening on {} (auth: {})",
        bind,
        if auth_on { "on" } else { "off" }
    );
    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .expect("Port indisponible");
    let index_state = st.clone();
    tokio::spawn(async move {
        let result = indexed_mutation(index_state, |indexes, root| {
            indexes.search(root).map(|_| ())
        })
        .await;
        if result.is_err() {
            eprintln!("Index de recherche indisponible ; édition des notes conservée");
        }
    });
    spawn_attachment_pump(st.clone());
    axum::serve(listener, app).await.expect("Erreur du serveur");
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{to_bytes, Body},
        http::Method,
    };
    use tower::ServiceExt;

    fn test_state(identities: HashMap<String, PreferenceIdentity>) -> Arc<ServerState> {
        Arc::new(ServerState {
            root: PathBuf::from("/lgo-sidian-test-unused"),
            config_dir: PathBuf::from("/lgo-sidian-test-unused"),
            indexes: Mutex::new(VaultIndexes::default()),
            events: EventStream::default(),
            identities,
        })
    }

    async fn send(app: Router, method: Method, uri: &str, token: Option<&str>) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        app.oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    #[test]
    fn legacy_and_multiple_tokens_form_a_distinct_hashed_union() {
        let legacy = "test-legacy-token";
        let individual = "test-individual-token";
        let identities = parse_identities(Some(legacy), Some(individual)).unwrap();
        assert_eq!(identities.len(), 2);
        assert!(identities.contains_key(PreferenceIdentity::from_token(legacy).as_hex()));
        assert!(identities.contains_key(PreferenceIdentity::from_token(individual).as_hex()));
        assert!(!identities.keys().any(|key| key.contains(legacy)));
        assert!(!identities.keys().any(|key| key.contains(individual)));
    }

    #[test]
    fn required_auth_rejects_no_identity_but_allows_individual_tokens_only() {
        let empty = HashMap::new();
        assert!(validate_auth_configuration(&empty, false).is_ok());
        assert!(validate_auth_configuration(&empty, true).is_err());
        assert!(is_auth_required(Some(" true ")));
        assert!(!is_auth_required(Some("false")));
        assert!(!is_auth_required(None));

        let individual = parse_identities(None, Some("test-individual-only")).unwrap();
        assert_eq!(individual.len(), 1);
        assert!(validate_auth_configuration(&individual, true).is_ok());
    }

    #[test]
    fn watch_poll_accepts_only_bounded_whole_seconds() {
        assert_eq!(parse_watch_poll(None), Ok(None));
        assert_eq!(parse_watch_poll(Some(" ")), Ok(None));
        assert_eq!(
            parse_watch_poll(Some(" 2 ")),
            Ok(Some(Duration::from_secs(2)))
        );
        assert_eq!(
            parse_watch_poll(Some("60")),
            Ok(Some(Duration::from_secs(60)))
        );
        for invalid in ["0", "61", "-1", "1.5", "deux"] {
            assert!(parse_watch_poll(Some(invalid)).is_err(), "{invalid}");
        }
    }

    #[tokio::test]
    async fn both_configured_token_types_authenticate() {
        let legacy = "test-legacy-http-token";
        let individual = "test-individual-http-token";
        let identities = parse_identities(Some(legacy), Some(individual)).unwrap();
        let app = build_app(test_state(identities));

        for token in [legacy, individual] {
            let response = send(app.clone(), Method::GET, "/api/info", Some(token)).await;
            assert_eq!(response.status(), StatusCode::OK);
        }
        let anonymous = send(app, Method::GET, "/api/info", None).await;
        assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn anonymous_local_preferences_remain_forbidden() {
        let app = build_app(test_state(HashMap::new()));
        for method in [Method::GET, Method::PUT] {
            let response = send(app.clone(), method, "/api/preferences", None).await;
            assert_eq!(response.status(), StatusCode::FORBIDDEN);
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(payload["error"], "identity_required");
        }
    }

    async fn send_json(
        app: Router,
        method: Method,
        uri: &str,
        token: Option<&str>,
        payload: serde_json::Value,
    ) -> Response {
        let mut builder = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json");
        if let Some(token) = token {
            builder = builder.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        app.oneshot(builder.body(Body::from(payload.to_string())).unwrap())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn move_image_http_uses_shared_core_and_expected_root_guard() {
        use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};

        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().join("vault");
        fs::create_dir_all(root.join("Images")).unwrap();
        fs::create_dir_all(root.join("Archive")).unwrap();
        fs::write(root.join("Images/pic.png"), b"original bytes").unwrap();
        let root = validate_root(&display_path(&root)).unwrap();
        let expected_root = display_path(&root);
        let state = Arc::new(ServerState {
            root: root.clone(),
            config_dir: fixture.path().join("config"),
            indexes: Mutex::new(VaultIndexes::default()),
            events: EventStream::default(),
            identities: HashMap::new(),
        });
        let app = build_app(state);
        let uri = format!(
            "/api/vault/move-image?expectedRoot={}",
            utf8_percent_encode(&expected_root, NON_ALPHANUMERIC)
        );
        let response = send_json(
            app.clone(),
            Method::POST,
            &uri,
            None,
            serde_json::json!({"relativePath":"Images/pic.png","folder":"Archive"}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(json_body(response).await["relativePath"], "Archive/pic.png");
        assert_eq!(
            fs::read(root.join("Archive/pic.png")).unwrap(),
            b"original bytes"
        );
        assert!(!root.join("Images/pic.png").exists());

        let stale = uri.replace(
            &utf8_percent_encode(&expected_root, NON_ALPHANUMERIC).to_string(),
            "stale",
        );
        let response = send_json(
            app,
            Method::POST,
            &stale,
            None,
            serde_json::json!({"relativePath":"Archive/pic.png","folder":"Images"}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert!(root.join("Archive/pic.png").is_file());
    }

    async fn json_body(response: Response) -> serde_json::Value {
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    fn diagram_fixture(identity: &str) -> (tempfile::TempDir, Router) {
        let directory = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(directory.path()).unwrap();
        let mut state = test_state(parse_identities(Some(identity), None).unwrap());
        Arc::get_mut(&mut state).unwrap().root = root;
        (directory, build_app(state))
    }

    #[tokio::test]
    async fn update_links_http_rewrites_in_background_and_guards_root() {
        const IDENTITY: &str = "test-links-http-identity";
        let (directory, app) = diagram_fixture(IDENTITY);
        let root = fs::canonicalize(directory.path()).unwrap();
        fs::write(root.join("Nouveau.md"), "x").unwrap();
        fs::write(root.join("Source.md"), "[[Ancien]] et [m](Ancien.md)").unwrap();
        let expected = urlencoding_component(&display_path(&root));
        let body = serde_json::json!({"moves": [{"from": "Ancien.md", "to": "Nouveau.md"}]});

        let stale = send_json(
            app.clone(),
            Method::POST,
            "/api/links/update?expectedRoot=old",
            Some(IDENTITY),
            body.clone(),
        )
        .await;
        assert_eq!(stale.status(), StatusCode::CONFLICT);
        assert_eq!(
            fs::read_to_string(root.join("Source.md")).unwrap(),
            "[[Ancien]] et [m](Ancien.md)"
        );

        let uri = format!("/api/links/update?expectedRoot={expected}");
        let response = send_json(app, Method::POST, &uri, Some(IDENTITY), body).await;
        assert_eq!(response.status(), StatusCode::OK);
        let payload = json_body(response).await;
        assert_eq!(payload["updated"], serde_json::json!(["Source.md"]));
        assert_eq!(payload["failed"], serde_json::json!([]));
        assert_eq!(
            fs::read_to_string(root.join("Source.md")).unwrap(),
            "[[Nouveau]] et [m](Nouveau.md)"
        );
    }

    #[tokio::test]
    async fn create_folder_http_contract_guards_auth_and_active_root() {
        const IDENTITY: &str = "test-folder-http-identity";
        const ROUTE: &str = "/api/vault/folders";
        let (directory, app) = diagram_fixture(IDENTITY);
        let root = fs::canonicalize(directory.path()).unwrap();
        let expected = urlencoding_component(&display_path(&root));
        let uri = format!("{ROUTE}?expectedRoot={expected}");
        let body = serde_json::json!({"parent": "", "name": "Projet été"});

        for token in [None, Some("wrong-identity")] {
            let response = send_json(app.clone(), Method::POST, &uri, token, body.clone()).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        for (uri, payload, status, code) in [
            (
                ROUTE,
                body.clone(),
                StatusCode::BAD_REQUEST,
                "invalid_folder_request",
            ),
            (
                "/api/vault/folders?expectedRoot=",
                body.clone(),
                StatusCode::BAD_REQUEST,
                "invalid_folder_request",
            ),
            (
                "/api/vault/folders?expectedRoot=old",
                body.clone(),
                StatusCode::CONFLICT,
                "VAULT_CHANGED",
            ),
            (
                &uri,
                serde_json::json!({"name": "Missing parent field"}),
                StatusCode::BAD_REQUEST,
                "invalid_folder_request",
            ),
            (
                &uri,
                serde_json::json!({"parent": "", "name": "con.txt"}),
                StatusCode::BAD_REQUEST,
                "invalid_folder_name",
            ),
            (
                &uri,
                serde_json::json!({"parent": "../Private", "name": "Child"}),
                StatusCode::BAD_REQUEST,
                "invalid_folder_parent",
            ),
            (
                &uri,
                serde_json::json!({"parent": "Absent", "name": "Child"}),
                StatusCode::NOT_FOUND,
                "folder_parent_not_found",
            ),
        ] {
            let response = send_json(app.clone(), Method::POST, uri, Some(IDENTITY), payload).await;
            assert_eq!(response.status(), status, "{uri}");
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            assert_eq!(
                json_body(response).await,
                serde_json::json!({"code": code, "error": code})
            );
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);

        let response = send_json(
            app.clone(),
            Method::POST,
            &uri,
            Some(IDENTITY),
            body.clone(),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(json_body(response).await, serde_json::json!("Projet été"));
        let conflict = send_json(app.clone(), Method::POST, &uri, Some(IDENTITY), body).await;
        assert_eq!(conflict.status(), StatusCode::CONFLICT);
        assert_eq!(json_body(conflict).await["code"], "folder_exists");
        let listed = send(app, Method::GET, &uri, Some(IDENTITY)).await;
        assert_eq!(
            json_body(listed).await,
            serde_json::json!(["", "Projet été"])
        );
        assert_eq!(fs::read_dir(root.join("Projet été")).unwrap().count(), 0);
    }

    async fn send_bytes(app: Router, uri: &str, token: Option<&str>, bytes: Vec<u8>) -> Response {
        let mut builder = Request::builder()
            .method(Method::POST)
            .uri(uri)
            .header("content-type", "application/octet-stream");
        if let Some(token) = token {
            builder = builder.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        app.oneshot(builder.body(Body::from(bytes)).unwrap())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn drawing_export_http_overwrites_sibling_png_only_with_auth() {
        const IDENTITY: &str = "test-drawing-export-http-identity";
        let (directory, app) = diagram_fixture(IDENTITY);
        let root = fs::canonicalize(directory.path()).unwrap();
        let mut png = Vec::new();
        image::RgbaImage::new(1, 1)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let expected = urlencoding_component(&display_path(&root));
        let uri = |note: &str, format: &str| {
            format!(
                "/api/drawings/export?expectedRoot={expected}&notePath={}&format={format}",
                urlencoding_component(note)
            )
        };
        let put = |uri: String, token: Option<&'static str>, bytes: Vec<u8>| {
            let mut builder = Request::builder()
                .method(Method::PUT)
                .uri(uri)
                .header("content-type", "application/octet-stream");
            if let Some(token) = token {
                builder = builder.header(AUTHORIZATION, format!("Bearer {token}"));
            }
            app.clone()
                .oneshot(builder.body(Body::from(bytes)).unwrap())
        };
        let response = put(uri("Map.excalidraw.md", "png"), None, png.clone())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        fs::write(root.join("Map.excalidraw.png"), b"old").unwrap();
        let response = put(uri("Map.excalidraw.md", "png"), Some(IDENTITY), png.clone())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(fs::read(root.join("Map.excalidraw.png")).unwrap(), png);
        let response = put(uri("Map.md", "png"), Some(IDENTITY), png.clone())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let response = put(
            uri("Map.excalidraw.md", "svg"),
            Some(IDENTITY),
            b"<svg><script/></svg>".to_vec(),
        )
        .await
        .unwrap();
        assert_eq!(response.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }

    #[tokio::test]
    async fn save_attachment_http_contract_guards_auth_root_type_and_size() {
        const IDENTITY: &str = "test-attachment-http-identity";
        let (directory, app) = diagram_fixture(IDENTITY);
        let root = fs::canonicalize(directory.path()).unwrap();
        let mut png = Vec::new();
        image::RgbaImage::new(1, 1)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        fs::write(root.join("Pasted image.png"), b"keep").unwrap();
        let expected = urlencoding_component(&display_path(&root));
        let uri = |folder: &str, name: &str| {
            format!(
                "/api/attachments?expectedRoot={expected}&folder={}&name={}",
                urlencoding_component(folder),
                urlencoding_component(name)
            )
        };

        for token in [None, Some("wrong-identity")] {
            let response = send_bytes(app.clone(), &uri("", "a.png"), token, png.clone()).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        let mut large = png.clone();
        large.resize(MAX_UPLOAD_BYTES + 1, 0);
        for (uri, bytes, status, code) in [
            (
                "/api/attachments?folder=&name=a.png".to_owned(),
                png.clone(),
                StatusCode::BAD_REQUEST,
                "invalid_attachment_request",
            ),
            (
                "/api/attachments?expectedRoot=old&folder=&name=a.png".to_owned(),
                png.clone(),
                StatusCode::CONFLICT,
                "VAULT_CHANGED",
            ),
            (
                uri("../x", "a.png"),
                png.clone(),
                StatusCode::BAD_REQUEST,
                "invalid_attachment_folder",
            ),
            (
                uri("", "../a.png"),
                png.clone(),
                StatusCode::BAD_REQUEST,
                "invalid_attachment_name",
            ),
            (
                uri("", "a.svg"),
                png.clone(),
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "unsupported_attachment_type",
            ),
            (
                uri("", "a.png"),
                b"text".to_vec(),
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "invalid_attachment_format",
            ),
            (
                uri("", "a.png"),
                large,
                StatusCode::PAYLOAD_TOO_LARGE,
                "attachment_too_large",
            ),
        ] {
            let response = send_bytes(app.clone(), &uri, Some(IDENTITY), bytes).await;
            assert_eq!(response.status(), status, "{uri}");
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            assert_eq!(json_body(response).await["code"], code, "{uri}");
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);

        let response = send_bytes(
            app.clone(),
            &uri("Notes/img", "Pasted image.png"),
            Some(IDENTITY),
            png.clone(),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(
            json_body(response).await,
            serde_json::json!({"relativePath": "Notes/img/Pasted image.png", "name": "Pasted image.png"})
        );
        let response = send_bytes(
            app.clone(),
            &uri("", "Pasted image.png"),
            Some(IDENTITY),
            png.clone(),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(
            json_body(response).await["relativePath"],
            "Pasted image 1.png"
        );
        assert_eq!(fs::read(root.join("Pasted image.png")).unwrap(), b"keep");
        assert_eq!(fs::read(root.join("Pasted image 1.png")).unwrap(), png);
        let listed = send(app, Method::GET, "/api/attachments", Some(IDENTITY)).await;
        assert_eq!(json_body(listed).await.as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn dashboard_http_contract_guards_auth_and_active_root() {
        const IDENTITY: &str = "test-dashboard-http-identity";
        let (directory, app) = diagram_fixture(IDENTITY);
        let root = fs::canonicalize(directory.path()).unwrap();
        fs::create_dir(root.join("Empty")).unwrap();
        fs::write(root.join("A.md"), "---\nrank: 3\ntags: [Topic]\n---\n[[A]]").unwrap();
        fs::write(root.join("Data.csv"), b"x").unwrap();
        let expected = urlencoding_component(&display_path(&root));
        let uri = format!("/api/dashboard?expectedRoot={expected}");

        for token in [None, Some("wrong-identity")] {
            let response = send(app.clone(), Method::GET, &uri, token).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        let missing = send(app.clone(), Method::GET, "/api/dashboard", Some(IDENTITY)).await;
        assert_eq!(missing.status(), StatusCode::BAD_REQUEST);
        let stale = send(
            app.clone(),
            Method::GET,
            "/api/dashboard?expectedRoot=old",
            Some(IDENTITY),
        )
        .await;
        assert_eq!(stale.status(), StatusCode::CONFLICT);
        assert!(json_body(stale).await["error"]
            .as_str()
            .unwrap()
            .starts_with("VAULT_CHANGED:"));

        let response = send(app, Method::GET, &uri, Some(IDENTITY)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let payload = json_body(response).await;
        assert_eq!(payload["folders"], serde_json::json!(["", "Empty"]));
        let files = payload["files"].as_array().unwrap();
        assert_eq!(files.len(), 2);
        let note = &files[0];
        assert_eq!(note.as_object().unwrap().len(), 10);
        assert_eq!(note["relativePath"], "A.md");
        assert_eq!(note["name"], "A.md");
        assert!(note["modifiedAt"].is_string());
        assert!(note.as_object().unwrap().contains_key("createdAt"));
        assert!(note["createdAt"].is_string() || note["createdAt"].is_null());
        assert!(note["sizeBytes"].is_u64());
        assert_eq!(note["kind"], "note");
        assert_eq!(note["tags"], serde_json::json!(["topic"]));
        assert_eq!(
            note["properties"],
            serde_json::json!({"rank": 3, "tags": ["Topic"]})
        );
        assert_eq!(note["incoming"], 1);
        assert_eq!(note["outgoing"], 1);
        assert_eq!(files[1]["kind"], "other");
        assert_eq!(files[1]["properties"], serde_json::json!({}));
    }

    #[tokio::test]
    async fn gallery_http_contract_and_bearer_auth() {
        const IDENTITY: &str = "test-gallery-http-identity";
        let (directory, app) = diagram_fixture(IDENTITY);
        let root = fs::canonicalize(directory.path()).unwrap();
        fs::create_dir_all(root.join("Images FR").join("sub")).unwrap();
        fs::write(root.join("Images FR").join("b.png"), b"x").unwrap();
        fs::write(root.join("Images FR").join("a.jpg"), b"x").unwrap();
        fs::write(root.join("Images FR").join("a.jpg.sidecar.md"), b"x").unwrap();
        fs::write(root.join("Images FR").join("sub").join("c.png"), b"x").unwrap();
        let expected = urlencoding_component(&display_path(&root));
        let uri = format!("/api/gallery?folder=Images%20FR&expectedRoot={expected}");

        let anonymous = send(app.clone(), Method::GET, &uri, None).await;
        assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);

        let response = send(app.clone(), Method::GET, &uri, Some(IDENTITY)).await;
        assert_eq!(response.status(), StatusCode::OK);
        let payload = json_body(response).await;
        let paths: Vec<_> = payload
            .as_array()
            .unwrap()
            .iter()
            .map(|image| image["relativePath"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(paths, ["Images FR/a.jpg", "Images FR/b.png"]);
        assert!(payload[0]["createdAt"].is_string());
        assert!(payload[0]["sizeBytes"].is_u64());

        for (uri, status, code) in [
            (
                "/api/gallery?folder=..".to_owned(),
                StatusCode::BAD_REQUEST,
                "invalid_gallery_folder",
            ),
            (
                "/api/gallery".to_owned(),
                StatusCode::BAD_REQUEST,
                "invalid_gallery_folder",
            ),
            (
                "/api/gallery?folder=Missing".to_owned(),
                StatusCode::NOT_FOUND,
                "gallery_folder_not_found",
            ),
            (
                "/api/gallery?folder=Images%20FR&expectedRoot=other".to_owned(),
                StatusCode::CONFLICT,
                "VAULT_CHANGED",
            ),
        ] {
            let response = send(app.clone(), Method::GET, &uri, Some(IDENTITY)).await;
            assert_eq!(response.status(), status, "{uri}");
            assert_eq!(json_body(response).await["error"], code, "{uri}");
        }
    }

    fn urlencoding_component(value: &str) -> String {
        value
            .bytes()
            .map(|byte| match byte {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    (byte as char).to_string()
                }
                _ => format!("%{byte:02X}"),
            })
            .collect()
    }

    #[tokio::test]
    async fn diagrams_http_contract_and_bearer_auth() {
        const IDENTITY: &str = "test-diagram-http-identity";
        const ROUTE: &str = "/api/diagrams";
        const FILE: &str = "/api/diagrams/Notes%20FR/Sch%C3%A9ma.drawio";
        let (directory, app) = diagram_fixture(IDENTITY);
        fs::create_dir(directory.path().join("Notes FR")).unwrap();
        assert_eq!(
            send(app.clone(), Method::GET, ROUTE, None).await.status(),
            StatusCode::UNAUTHORIZED
        );
        let read = |uri| send(app.clone(), Method::GET, uri, Some(IDENTITY));
        assert_eq!(json_body(read(ROUTE).await).await, serde_json::json!([]));
        let create = || {
            send_json(
                app.clone(),
                Method::POST,
                ROUTE,
                Some(IDENTITY),
                serde_json::json!({
                    "relativePath": "Notes FR/Schéma.drawio",
                    "content": "<mxfile/>",
                }),
            )
        };
        let response = create().await;
        assert_eq!(response.status(), StatusCode::CREATED);
        let created = json_body(response).await;
        assert_eq!(created["relativePath"], "Notes FR/Schéma.drawio");
        assert_eq!(created["content"], "<mxfile/>");
        assert_eq!(json_body(read(FILE).await).await, created);
        let listed = json_body(read(ROUTE).await).await;
        assert_eq!(listed.as_array().unwrap().len(), 1);
        assert_eq!(listed[0]["relativePath"], "Notes FR/Schéma.drawio");
        assert_eq!(listed[0]["kind"], "drawio");
        assert_eq!(listed[0]["referenceCount"], 0);
        assert!(listed[0]["modifiedAt"].as_str().unwrap().ends_with('Z'));
        assert_eq!(create().await.status(), StatusCode::CONFLICT);
        let save = || {
            send_json(
                app.clone(),
                Method::PUT,
                FILE,
                Some(IDENTITY),
                serde_json::json!({
                    "content": "<mxGraphModel/>",
                    "expectedRevision": created["revision"],
                }),
            )
        };
        let response = save().await;
        assert_eq!(response.status(), StatusCode::OK);
        let saved = json_body(response).await;
        assert_eq!(saved["content"], "<mxGraphModel/>");
        assert_ne!(created["revision"], saved["revision"]);
        let conflict = save().await;
        assert_eq!(conflict.status(), StatusCode::CONFLICT);
        let error = json_body(conflict).await;
        assert_eq!(error["code"], "conflict");
        assert!(error["error"].as_str().unwrap().starts_with("CONFLICT:"));
        for (path, status) in [
            ("/api/diagrams/gone.drawio", StatusCode::NOT_FOUND),
            (
                "/api/diagrams/%2e%2e%2fsecret.drawio",
                StatusCode::BAD_REQUEST,
            ),
            ("/api/diagrams/%FF.drawio", StatusCode::BAD_REQUEST),
        ] {
            assert_eq!(read(path).await.status(), status, "{path}");
        }
        let missing_revision = send_json(
            app,
            Method::PUT,
            FILE,
            Some(IDENTITY),
            serde_json::json!({"content": "<mxfile/>"}),
        )
        .await;
        assert_eq!(missing_revision.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            json_body(missing_revision).await["code"],
            "invalid_diagram_request"
        );
    }

    #[tokio::test]
    async fn diagram_delete_requires_auth_expected_root_and_valid_path() {
        const IDENTITY: &str = "test-diagram-delete-identity";
        let (directory, app) = diagram_fixture(IDENTITY);
        let root = &fs::canonicalize(directory.path()).unwrap();
        fs::create_dir(root.join("Plans")).unwrap();
        fs::write(root.join("Plans/Net.drawio"), "<mxfile/>").unwrap();
        fs::write(root.join("Note.md"), "x").unwrap();
        let expected = urlencoding_component(&display_path(root));
        let uri =
            |path: &str, expected: &str| format!("/api/diagrams/{path}?expectedRoot={expected}");
        let delete = |uri: String, token: Option<&'static str>| {
            let app = app.clone();
            async move { send(app, Method::DELETE, &uri, token).await }
        };
        assert_eq!(
            delete(uri("Plans/Net.drawio", &expected), None)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            delete(uri("Plans/Net.drawio", "elsewhere"), Some(IDENTITY))
                .await
                .status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            delete("/api/diagrams/Plans/Net.drawio".into(), Some(IDENTITY))
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
        for (path, status) in [
            ("%2e%2e%2fsecret.drawio", StatusCode::BAD_REQUEST),
            ("Note.md", StatusCode::BAD_REQUEST),
            ("Plans/Gone.drawio", StatusCode::NOT_FOUND),
        ] {
            assert_eq!(
                delete(uri(path, &expected), Some(IDENTITY)).await.status(),
                status,
                "{path}"
            );
        }
        assert!(root.join("Plans/Net.drawio").is_file());
        // The real Recycle Bin is not exercised here: core tests cover `trash`.
    }

    #[tokio::test]
    async fn diagrams_http_bounds_decoded_content_and_escaped_json_body() {
        const IDENTITY: &str = "test-diagram-bounds-identity";
        let (_directory, app) = diagram_fixture(IDENTITY);
        let send_raw = |body: String| {
            app.clone().oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/diagrams")
                    .header(AUTHORIZATION, format!("Bearer {IDENTITY}"))
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
        };
        // Legal UTF-8 reaches the content cap using six JSON bytes per space.
        let padded = format!(
            r#"{{"relativePath":"bounds.drawio","content":"<mxfile/>{}"}}"#,
            r"\u0020".repeat(MAX_DIAGRAM_BYTES - "<mxfile/>".len())
        );
        assert_eq!(
            send_raw(padded).await.unwrap().status(),
            StatusCode::CREATED
        );
        let oversize = send_json(
            app.clone(),
            Method::POST,
            "/api/diagrams",
            Some(IDENTITY),
            serde_json::json!({
                "relativePath": "oversize.drawio",
                "content": " ".repeat(MAX_DIAGRAM_BYTES + 1),
            }),
        )
        .await;
        assert_eq!(oversize.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(json_body(oversize).await["code"], "diagram_too_large");
        let body = send_raw(" ".repeat(DIAGRAM_BODY_LIMIT + 1)).await.unwrap();
        assert_eq!(body.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(json_body(body).await["code"], "diagram_body_too_large");
    }

    #[tokio::test]
    async fn backlinks_and_scoped_render_http_contract() {
        let token = "test-links-http-token";
        let (state, app, base) = search_fixture(token);
        fs::create_dir(state.root.join("Sub")).unwrap();
        fs::write(
            state.root.join("Sub/Source.md"),
            "---\nignored: [[Alpha]]\n---\n\n[[Alpha#Heading|Alias]]\n`[[Alpha]]`\n![[Alpha]]\n",
        )
        .unwrap();
        fs::write(state.root.join("Empty.md"), "# Empty").unwrap();
        let route = "/api/links/backlinks?target=Alpha.md";
        assert_eq!(
            send(app.clone(), Method::GET, route, None).await.status(),
            StatusCode::UNAUTHORIZED
        );
        let response = send(app.clone(), Method::GET, route, Some(token)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            json_body(response).await,
            serde_json::json!([
                {"source": "Sub/Source.md", "line": 5, "alias": "Alias"},
                {"source": "Sub/Source.md", "line": 7},
            ])
        );
        let response = send(
            app.clone(),
            Method::GET,
            "/api/links/backlinks?target=Empty.md",
            Some(token),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(json_body(response).await, serde_json::json!([]));
        for (query, status, code) in [
            (
                "?target=Gone%2FNote.md",
                StatusCode::NOT_FOUND,
                "note_not_found",
            ),
            (
                "?target=..%2FAlpha.md",
                StatusCode::BAD_REQUEST,
                "invalid_link_target",
            ),
            (
                "?target=.obsidian%2FA.md",
                StatusCode::BAD_REQUEST,
                "invalid_link_target",
            ),
            ("", StatusCode::BAD_REQUEST, "invalid_link_target"),
        ] {
            let response = send(
                app.clone(),
                Method::GET,
                &format!("/api/links/backlinks{query}"),
                Some(token),
            )
            .await;
            assert_eq!(response.status(), status);
            assert_eq!(json_body(response).await["code"], code);
        }
        for (body, expected) in [
            (
                serde_json::json!({"content":"![[Alpha]]"}),
                "<a href=\"vault-note:Alpha\"",
            ),
            (
                serde_json::json!({"content":"![[Alpha]]", "sourcePath":"Sub/Source.md"}),
                "href=\"vault-note:Alpha.md\"",
            ),
            (
                serde_json::json!({"content":"![[../Alpha]]", "sourcePath":"Sub/Source.md"}),
                "data-embed-error=\"invalid\"",
            ),
        ] {
            let response =
                send_json(app.clone(), Method::POST, "/api/render", Some(token), body).await;
            assert_eq!(response.status(), StatusCode::OK);
            let json = json_body(response).await;
            assert!(json["html"].as_str().unwrap().contains(expected), "{json}");
        }
        let invalid = send_json(
            app.clone(),
            Method::POST,
            "/api/render",
            Some(token),
            serde_json::json!({"content":"![[Alpha]]", "sourcePath":"../outside.md"}),
        )
        .await;
        assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
        assert_eq!(json_body(invalid).await["code"], "invalid_link_target");
        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn outgoing_links_and_unlinked_mentions_http_contract() {
        let token = "test-mentions-http-token";
        let (state, app, base) = search_fixture(token);
        fs::write(
            state.root.join("Source.md"),
            "[[Alpha]] ![[pic.png]] [[Missing]]\r\nalpha encore, `Alpha` non.\r\n",
        )
        .unwrap();
        let route = "/api/links/outgoing?source=Source.md";
        assert_eq!(
            send(app.clone(), Method::GET, route, None).await.status(),
            StatusCode::UNAUTHORIZED
        );
        let response = send(app.clone(), Method::GET, route, Some(token)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            json_body(response).await,
            serde_json::json!([
                {"target": "Alpha", "path": "Alpha.md", "kind": "note", "line": 1, "count": 1},
                {"target": "pic.png", "kind": "attachment", "line": 1, "count": 1},
                {"target": "Missing", "kind": "note", "line": 1, "count": 1},
            ])
        );
        let response = send(
            app.clone(),
            Method::GET,
            "/api/links/mentions?target=Alpha.md",
            Some(token),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let found = json_body(response).await;
        assert_eq!(found["truncated"], false);
        let mention = &found["mentions"][0];
        assert_eq!(found["mentions"].as_array().unwrap().len(), 1, "{found}");
        assert_eq!(mention["source"], "Source.md");
        assert_eq!(mention["line"], 2);
        assert_eq!(mention["column"], 0);
        assert_eq!(mention["text"], "alpha");
        assert_eq!(mention["replacement"], "[[Alpha|alpha]]");
        assert_eq!(mention["snippetStart"], 0);
        let body = |revision: &serde_json::Value, root: &str| {
            serde_json::json!({
                "source": "Source.md", "target": "Alpha.md", "line": 2, "column": 0,
                "text": "alpha", "expectedRevision": revision, "expectedRoot": root,
            })
        };
        let root = display_path(&state.root);
        let link = "/api/links/mentions/link";
        let wrong_root = send_json(
            app.clone(),
            Method::POST,
            link,
            Some(token),
            body(&mention["revision"], "elsewhere"),
        )
        .await;
        assert_eq!(wrong_root.status(), StatusCode::CONFLICT);
        let stale = send_json(
            app.clone(),
            Method::POST,
            link,
            Some(token),
            body(&"0".into(), &root),
        )
        .await;
        assert_eq!(stale.status(), StatusCode::CONFLICT);
        assert_eq!(json_body(stale).await["code"], "mention_conflict");
        let saved = send_json(
            app.clone(),
            Method::POST,
            link,
            Some(token),
            body(&mention["revision"], &root),
        )
        .await;
        assert_eq!(saved.status(), StatusCode::OK);
        let saved = json_body(saved).await;
        let expected =
            "[[Alpha]] ![[pic.png]] [[Missing]]\r\n[[Alpha|alpha]] encore, `Alpha` non.\r\n";
        assert_eq!(saved["content"], expected);
        assert_eq!(
            fs::read_to_string(state.root.join("Source.md")).unwrap(),
            expected
        );
        let again = send_json(
            app.clone(),
            Method::POST,
            link,
            Some(token),
            body(&saved["revision"], &root),
        )
        .await;
        assert_eq!(again.status(), StatusCode::CONFLICT);
        for route in [
            "/api/links/outgoing?source=..%2FAlpha.md",
            "/api/links/outgoing",
            "/api/links/mentions?target=Gone.md",
        ] {
            let response = send(app.clone(), Method::GET, route, Some(token)).await;
            assert_ne!(response.status(), StatusCode::OK, "{route}");
            assert!(json_body(response).await["code"].is_string(), "{route}");
        }
        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    async fn poll_for_event(
        app: &Router,
        token: &str,
        cursor: &mut u64,
        kind: &str,
        path: &str,
    ) -> serde_json::Value {
        tokio::time::timeout(std::time::Duration::from_secs(8), async {
            loop {
                let response = send(
                    app.clone(),
                    Method::GET,
                    &format!("/api/vault/events?since={cursor}"),
                    Some(token),
                )
                .await;
                assert_eq!(response.status(), StatusCode::OK);
                let page = json_body(response).await;
                assert_eq!(page["resync"], false, "{page}");
                let next = page["cursor"].as_u64().unwrap();
                assert!(next >= *cursor);
                *cursor = next;
                if page["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|event| event["kind"] == kind && event["path"] == path)
                {
                    return page;
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("watcher did not report {kind}: {path}"))
    }

    #[tokio::test]
    async fn watcher_http_reports_external_changes_after_both_indexes_are_current() {
        let token = "test-events-http-token";
        let (state, app, base) = search_fixture(token);
        let root = &state.root;
        fs::create_dir(root.join("Old")).unwrap();
        let file = root.join("Old/Tasks.md");
        fs::write(&file, "- [ ] banana").unwrap();

        let watcher = start_watcher(&state, None).unwrap();
        let anonymous = send(app.clone(), Method::GET, "/api/vault/events?since=0", None).await;
        assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);
        let init =
            json_body(send(app.clone(), Method::GET, "/api/vault/events", Some(token)).await).await;
        assert_eq!(init["resync"], true);
        assert_eq!(init["events"], serde_json::json!([]));
        let mut cursor = init["cursor"].as_u64().unwrap();

        // Initialize both caches before editing outside the application.
        let tasks = |query| {
            send_json(
                app.clone(),
                Method::POST,
                "/api/tasks/query",
                Some(token),
                serde_json::json!({"query": query}),
            )
        };
        let search = |query| {
            send_json(
                app.clone(),
                Method::POST,
                "/api/search",
                Some(token),
                serde_json::json!({"query": query}),
            )
        };
        assert_eq!(
            json_body(tasks("description includes banana").await).await["total"],
            1
        );
        assert_eq!(
            json_body(search("banana").await).await["results"][0]["relativePath"],
            "Old/Tasks.md"
        );

        // Coarse metadata alone cannot detect this edit: the size and mtime are
        // unchanged. A native hint must make both caches re-read the file.
        let stamp = fs::metadata(&file).unwrap().modified().unwrap();
        let temporary = root.join("Old/Tasks.tmp.md");
        let mut atomic = fs::File::create(&temporary).unwrap();
        std::io::Write::write_all(&mut atomic, b"- [ ] orchid").unwrap();
        atomic.set_modified(stamp).unwrap();
        drop(atomic);
        fs::rename(temporary, &file).unwrap();
        let page = poll_for_event(&app, token, &mut cursor, "update", "Old/Tasks.md").await;
        assert!(
            page["events"].as_array().unwrap().iter().all(|event| {
                event["path"] != "Old/Tasks.tmp.md" && event["rootPath"] == display_path(root)
            }),
            "{page}"
        );
        assert_eq!(
            json_body(tasks("description includes orchid").await).await["total"],
            1
        );
        assert_eq!(
            json_body(tasks("description includes banana").await).await["total"],
            0
        );
        assert_eq!(
            json_body(search("orchid").await).await["results"][0]["relativePath"],
            "Old/Tasks.md"
        );
        assert_eq!(
            json_body(search("banana").await).await["results"],
            serde_json::json!([])
        );

        with_indexes(&state, |indexes, root| {
            fs::rename(root.join("Old"), root.join("New")).unwrap();
            // Ensure a native batch arriving during reindex isn't lost or
            // applied to a replaced cache.
            indexes.reindex(root).map(|_| ())
        })
        .unwrap();
        let page = poll_for_event(&app, token, &mut cursor, "create", "New/Tasks.md").await;
        assert!(
            page["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|event| { event["kind"] == "delete" && event["path"] == "Old/Tasks.md" }),
            "{page}"
        );
        assert_eq!(
            json_body(search("orchid").await).await["results"][0]["relativePath"],
            "New/Tasks.md"
        );
        assert_eq!(
            json_body(tasks("description includes orchid").await).await["total"],
            1
        );

        fs::remove_dir_all(root.join("New")).unwrap(); // isolated fixture only
        poll_for_event(&app, token, &mut cursor, "delete", "New/Tasks.md").await;
        assert_eq!(
            json_body(tasks("description includes orchid").await).await["total"],
            0
        );
        assert_eq!(
            json_body(search("orchid").await).await["results"],
            serde_json::json!([])
        );
        drop(watcher);
        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    fn search_fixture(token: &str) -> (Arc<ServerState>, Router, PathBuf) {
        let base = tempfile::Builder::new()
            .prefix("lgo-sidian-search-http-")
            .tempdir()
            .unwrap()
            .keep();
        let root = base.join("vault");
        let config_dir = base.join("config");
        let index_dir = base.join("index");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&config_dir).unwrap();
        fs::write(root.join("Alpha.md"), "# Alpha\ncontenu unique").unwrap();
        let index_path = prepare_index_path(&index_dir, &root, &config_dir).unwrap();
        let identities = parse_identities(None, Some(token)).unwrap();
        let state = Arc::new(ServerState {
            root: validate_root(&display_path(&root)).unwrap(),
            config_dir,
            indexes: Mutex::new(VaultIndexes::new(Some(index_path))),
            events: EventStream::default(),
            identities,
        });
        let app = build_app(state.clone());
        (state, app, base)
    }

    fn index_status_uri(root: &FsPath) -> String {
        use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};

        format!(
            "/api/index/status?expectedRoot={}",
            utf8_percent_encode(&display_path(root), NON_ALPHANUMERIC)
        )
    }

    #[tokio::test]
    async fn index_status_http_authenticates_and_guards_the_root_without_opening_index() {
        let token = "test-index-status-http-token";
        let (state, app, base) = search_fixture(token);
        for bearer in [None, Some("wrong-test-token")] {
            let response = send(app.clone(), Method::GET, "/api/index/status", bearer).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
        for invalid in [
            "/api/index/status",
            "/api/index/status?expectedRoot=%20",
            "/api/index/status?expectedRoot=first&expectedRoot=second",
        ] {
            let response = send(app.clone(), Method::GET, invalid, Some(token)).await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            assert_eq!(
                json_body(response).await,
                serde_json::json!({"error": "invalid_expected_root"})
            );
        }
        let stale = index_status_uri(&base.join("retired vault"));
        let response = send(app.clone(), Method::GET, &stale, Some(token)).await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            json_body(response).await,
            serde_json::json!({"error": "VAULT_CHANGED", "code": "VAULT_CHANGED"})
        );

        let uri = index_status_uri(&state.root);
        let response = send(app, Method::GET, &uri, Some(token)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            json_body(response).await,
            serde_json::json!({"state": "unavailable"})
        );
        assert!(!base.join("index/index.sqlite3").exists());
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn index_status_http_matches_core_and_fixture_aggregates() {
        let token = "test-index-aggregates-http-token";
        let (state, app, base) = search_fixture(token);
        with_indexes(&state, |indexes, root| indexes.search(root).map(|_| ())).unwrap();
        // Seed committed results deterministically, without an OCR provider or pump.
        let conn = rusqlite::Connection::open(base.join("index/index.sqlite3")).unwrap();
        conn.execute_batch(
            "BEGIN;
             INSERT INTO notes(relative_path, title, modified_at, extension, attachment_text,
                               attachment_failed, attachment_ocr_missing)
             VALUES ('Native.pdf', '', '', 'pdf', 'test', 0, 0),
                    ('Engine.pdf', '', '', 'pdf', '', 0, 1),
                    ('Limit.pdf', '', '', 'pdf', '', 0, 2),
                    ('Pending.pdf', '', '', 'pdf', NULL, 0, 1),
                    ('Failure.pdf', '', '', 'pdf', '', 1, 0),
                    ('Empty.png', '', '', 'png', '', 0, 0),
                    ('Pending.jpg', '', '', 'jpg', NULL, 0, 0),
                    ('Failure.bmp', '', '', 'bmp', '', 1, 0),
                    ('Vector.svg', '', '', 'svg', NULL, 0, 0);
             COMMIT;",
        )
        .unwrap();
        drop(conn);
        fs::write(base.join("vault/Not indexed.md"), "test only").unwrap();

        let uri = index_status_uri(&state.root);
        let response = send(app, Method::GET, &uri, Some(token)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let body = json_body(response).await;
        let core = state.indexes.lock().unwrap().index_status();
        assert_eq!(body, serde_json::to_value(core).unwrap());
        assert_eq!(
            body,
            serde_json::json!({
                "state": "ready", "markdown": 1,
                "recentFiles": ["Alpha.md"],
                "pdf": {"indexed": 5, "completed": 3, "pending": 1, "failed": 1,
                        "ocrUnavailable": 1, "ocrLimited": 1},
                "images": {"indexed": 4, "completed": 1, "pending": 1, "failed": 1,
                           "unavailable": 0, "notApplicable": 1},
            })
        );
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn index_status_http_reindex_guard_is_optional_but_rejects_stale_roots() {
        let token = "test-index-reindex-http-token";
        let (state, app, base) = search_fixture(token);
        assert!(!base.join("index/index.sqlite3").exists());
        let response = send_json(
            app.clone(),
            Method::POST,
            "/api/reindex",
            Some(token),
            serde_json::json!({"expectedRoot": display_path(&base.join("retired vault"))}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(json_body(response).await["code"], "VAULT_CHANGED");
        assert!(!base.join("index/index.sqlite3").exists());

        for payload in [
            serde_json::json!({}),
            serde_json::json!({"expectedRoot": display_path(&state.root)}),
        ] {
            let response =
                send_json(app.clone(), Method::POST, "/api/reindex", Some(token), payload).await;
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(json_body(response).await["notesIndexed"], 1);
        }
        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn search_http_auth_validation_crud_and_reindex() {
        let token = "test-search-http-token";
        let (state, app, base) = search_fixture(token);

        let anonymous = send_json(
            app.clone(),
            Method::POST,
            "/api/search",
            None,
            serde_json::json!({"query": "alpha"}),
        )
        .await;
        assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);

        for (payload, expected) in [
            (serde_json::json!({"query": ""}), "invalid_query"),
            (
                serde_json::json!({"query": "alpha", "limit": 0}),
                "invalid_limit",
            ),
            (
                serde_json::json!({"query": "alpha", "unknown": true}),
                "invalid_query",
            ),
        ] {
            let response = send_json(
                app.clone(),
                Method::POST,
                "/api/search",
                Some(token),
                payload,
            )
            .await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            assert_eq!(json_body(response).await["error"], expected);
        }

        let response = send_json(
            app.clone(),
            Method::POST,
            "/api/search",
            Some(token),
            serde_json::json!({"query": "alpha"}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let raw = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(!raw.contains(token));
        let payload: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(payload["results"][0]["relativePath"], "Alpha.md");

        let created = send_json(
            app.clone(),
            Method::POST,
            "/api/notes",
            Some(token),
            serde_json::json!({"title": "Beta", "folder": null}),
        )
        .await;
        assert_eq!(created.status(), StatusCode::CREATED);
        let created = json_body(created).await;
        let relative = created["relativePath"].as_str().unwrap().to_string();

        let found = send_json(
            app.clone(),
            Method::POST,
            "/api/search",
            Some(token),
            serde_json::json!({"query": "beta"}),
        )
        .await;
        assert_eq!(
            json_body(found).await["results"].as_array().unwrap().len(),
            1
        );

        let saved = send_json(
            app.clone(),
            Method::PUT,
            &format!("/api/notes/{relative}"),
            Some(token),
            serde_json::json!({"content": "gamma unique"}),
        )
        .await;
        assert_eq!(saved.status(), StatusCode::OK);
        let found = send_json(
            app.clone(),
            Method::POST,
            "/api/search",
            Some(token),
            serde_json::json!({"query": "gamma"}),
        )
        .await;
        assert_eq!(
            json_body(found).await["results"].as_array().unwrap().len(),
            1
        );

        let deleted = send_json(
            app.clone(),
            Method::DELETE,
            &format!("/api/notes/{relative}"),
            Some(token),
            serde_json::json!({}),
        )
        .await;
        assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
        let found = send_json(
            app.clone(),
            Method::POST,
            "/api/search",
            Some(token),
            serde_json::json!({"query": "gamma"}),
        )
        .await;
        assert_eq!(
            json_body(found).await["results"].as_array().unwrap().len(),
            0
        );

        let forbidden = send_json(
            app.clone(),
            Method::POST,
            "/api/reindex",
            None,
            serde_json::json!({}),
        )
        .await;
        assert_eq!(forbidden.status(), StatusCode::UNAUTHORIZED);
        let rebuilt = send_json(
            app.clone(),
            Method::POST,
            "/api/reindex",
            Some(token),
            serde_json::json!({}),
        )
        .await;
        assert_eq!(rebuilt.status(), StatusCode::OK);
        assert!(json_body(rebuilt).await["notesIndexed"].as_u64().unwrap() >= 1);

        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    fn write_two_page_pdf(path: &FsPath, first: &str, second: &str) {
        use lopdf::{dictionary, Document, Object, Stream};
        let mut document = Document::with_version("1.7");
        let parent = document.new_object_id();
        let font = document.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let mut kids = Vec::new();
        for text in [first, second] {
            let contents = document.add_object(Stream::new(
                dictionary! {},
                format!("BT /F1 14 Tf 50 100 Td ({text}) Tj ET").into_bytes(),
            ));
            kids.push(Object::from(document.add_object(dictionary! {
                "Type" => "Page", "Parent" => parent, "Contents" => contents,
                "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
                "MediaBox" => vec![0.into(), 0.into(), 300.into(), 200.into()],
            })));
        }
        document.objects.insert(
            parent,
            Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => 2 }),
        );
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => parent });
        document.trailer.set("Root", catalog);
        document.save(path).unwrap();
    }

    #[tokio::test]
    async fn search_http_finds_pdf_pages_and_ocr_status_requires_auth() {
        let token = "test-search-pdf-token";
        let (state, app, base) = search_fixture(token);
        write_two_page_pdf(
            &base.join("vault/Conference.pdf"),
            "Programme general",
            "Keynote TDWI Munich",
        );
        let rebuilt = send_json(
            app.clone(),
            Method::POST,
            "/api/reindex",
            Some(token),
            serde_json::json!({}),
        )
        .await;
        assert_eq!(rebuilt.status(), StatusCode::OK);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        let payload = loop {
            let response = send_json(
                app.clone(),
                Method::POST,
                "/api/search",
                Some(token),
                serde_json::json!({"query": "TDWI"}),
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK);
            let payload = json_body(response).await;
            if payload["pdfPending"] == 0 {
                break payload;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "PDF indexing timed out"
            );
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        };
        let result = &payload["results"][0];
        assert_eq!(result["relativePath"], "Conference.pdf");
        assert_eq!(result["kind"], "pdf");
        assert_eq!(result["page"], 2);
        assert_eq!(result["ocr"], false);

        let anonymous = send(app.clone(), Method::GET, "/api/ocr/status", None).await;
        assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);
        let status = send(app.clone(), Method::GET, "/api/ocr/status", Some(token)).await;
        assert_eq!(status.status(), StatusCode::OK);
        let status = json_body(status).await;
        assert!(matches!(
            status["engine"].as_str(),
            Some("onnx" | "windows" | "none")
        ));
        if status["engine"] == "none" {
            assert!(matches!(
                status["reason"].as_str(),
                Some(
                    "ocr_unsupported_platform"
                        | "ocr_engine_unavailable"
                        | "ocr_models_missing"
                        | "ocr_models_invalid"
                        | "ocr_runtime_missing"
                )
            ));
        }
        if !cfg!(windows) && status["engine"] != "onnx" {
            assert_eq!(status["engine"], "none", "no configured ONNX engine");
        }
        assert!(status.get("configurable").is_none());
        assert!(status.get("modelsDir").is_none(), "model paths are private");
        assert!(status["maxFileMb"].as_u64().unwrap() >= 1);

        let anonymous = send_json(
            app.clone(),
            Method::POST,
            "/api/search",
            None,
            serde_json::json!({"query": "TDWI"}),
        )
        .await;
        assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);

        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn duplicate_tokens_are_rejected() {
        assert!(parse_identities(Some("same-test-token"), Some("same-test-token")).is_err());
        assert!(parse_identities(None, Some("first-test-token,,second-test-token")).is_err());
    }

    fn tasks_fixture(token: &str) -> (Arc<ServerState>, Router, PathBuf) {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!(
            "lgo-sidian-tasks-http-{}-{unique}",
            std::process::id()
        ));
        let root = base.join("vault");
        let config_dir = base.join("config");
        let index_dir = base.join("index");
        fs::create_dir_all(root.join("Work")).unwrap();
        fs::create_dir_all(&config_dir).unwrap();
        fs::write(
            root.join("Work/Alpha.md"),
            "# Alpha\n- [ ] Écrire la doc #lgo #P1\n- [x] Terminé ✅ 2026-01-01\n",
        )
        .unwrap();
        let index_path = prepare_index_path(&index_dir, &root, &config_dir).unwrap();
        let identities = parse_identities(None, Some(token)).unwrap();
        let state = Arc::new(ServerState {
            root: validate_root(&display_path(&root)).unwrap(),
            config_dir,
            indexes: Mutex::new(VaultIndexes::new(Some(index_path))),
            events: EventStream::default(),
            identities,
        });
        let app = build_app(state.clone());
        (state, app, base)
    }

    #[tokio::test]
    async fn tasks_query_http_auth_validation_and_crud() {
        let token = "test-tasks-http-token";
        let (state, app, base) = tasks_fixture(token);

        // Authentification requise comme pour les autres API.
        let anonymous = send_json(
            app.clone(),
            Method::POST,
            "/api/tasks/query",
            None,
            serde_json::json!({"query": "not done"}),
        )
        .await;
        assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);

        // Requêtes invalides : 400 + code (ou erreur lisible), sans résultat partiel.
        for (payload, expects_query_error) in [
            (serde_json::json!({"query": ""}), false),
            (
                serde_json::json!({"query": "not done", "unknown": 1}),
                false,
            ),
            (serde_json::json!({}), false),
            (
                serde_json::json!({"query": "not done\nn'importe quoi"}),
                true,
            ),
        ] {
            let response = send_json(
                app.clone(),
                Method::POST,
                "/api/tasks/query",
                Some(token),
                payload,
            )
            .await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            let body = json_body(response).await;
            if expects_query_error {
                assert_eq!(body["code"], "invalid_task_query", "corps : {body}");
                assert_eq!(body["line"], 2, "ligne fautive signalée : {body}");
            } else {
                assert_eq!(body["error"], "invalid_task_query", "corps : {body}");
            }
        }

        // Requête de référence : filtres, tri, groupement.
        let response = send_json(
            app.clone(),
            Method::POST,
            "/api/tasks/query",
            Some(token),
            serde_json::json!({"query": "group by path\nnot done\ntags include #lgo\ntags include #p1\nsort by created"}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let result = json_body(response).await;
        assert_eq!(result["total"], 1);
        assert_eq!(result["groups"][0]["label"], "Work/Alpha");
        let task = &result["tasks"][0];
        assert_eq!(task["description"], "Écrire la doc #lgo #P1");
        assert_eq!(task["statusType"], "TODO");
        assert_eq!(task["priority"], "none");
        assert_eq!(task["relativePath"], "Work/Alpha.md");
        assert_eq!(task["line"], 2);

        // `explain` renvoie l'explication sans changer les résultats.
        let response = send_json(
            app.clone(),
            Method::POST,
            "/api/tasks/query",
            Some(token),
            serde_json::json!({"query": "explain\nnot done"}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let explained = json_body(response).await;
        assert!(explained["explanation"]
            .as_str()
            .unwrap()
            .starts_with("Explanation of this Tasks code block query:"));

        // Le CRUD met à jour le cache des tâches.
        let saved = send_json(
            app.clone(),
            Method::PUT,
            "/api/notes/Work/Alpha.md",
            Some(token),
            serde_json::json!({"content": "# Alpha\n- [ ] Nouvelle tâche #lgo #p1\n"}),
        )
        .await;
        assert_eq!(saved.status(), StatusCode::OK);
        let response = send_json(
            app.clone(),
            Method::POST,
            "/api/tasks/query",
            Some(token),
            serde_json::json!({"query": "not done"}),
        )
        .await;
        let after_save = json_body(response).await;
        assert_eq!(after_save["total"], 1);
        assert_eq!(
            after_save["tasks"][0]["description"],
            "Nouvelle tâche #lgo #p1"
        );

        let deleted = send_json(
            app.clone(),
            Method::DELETE,
            "/api/notes/Work/Alpha.md",
            Some(token),
            serde_json::json!({}),
        )
        .await;
        assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
        let response = send_json(
            app.clone(),
            Method::POST,
            "/api/tasks/query",
            Some(token),
            serde_json::json!({"query": "not done"}),
        )
        .await;
        let after_delete = json_body(response).await;
        assert_eq!(after_delete["total"], 0);

        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn tag_tree_http_auth_validation_crud_and_corrupt_file() {
        use lgo_sidian_lib::core::tags::tag_tree_path;
        let token = "test-tag-tree-http-token";
        let (state, app, base) = tasks_fixture(token);
        fs::write(
            state.root.join("Work/Beta.md"),
            "---\ntags: [Orga/Codir]\n---\n# Beta #orga\n",
        )
        .unwrap();

        for (method, uri) in [
            (Method::GET, "/api/tags"),
            (Method::GET, "/api/tag-tree"),
            (Method::PUT, "/api/tag-tree"),
        ] {
            let response = send_json(app.clone(), method, uri, None, serde_json::json!({})).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{uri}");
        }

        // Fichier absent → arbre vide ; tags du vault avec leurs comptes.
        let response = send(app.clone(), Method::GET, "/api/tag-tree", Some(token)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            json_body(response).await,
            serde_json::json!({"version": 1, "nodes": []})
        );
        let response = send(app.clone(), Method::GET, "/api/tags", Some(token)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            json_body(response).await,
            serde_json::json!([
                {"tag": "lgo", "count": 1},
                {"tag": "orga", "count": 1},
                {"tag": "orga/codir", "count": 1},
                {"tag": "p1", "count": 1},
            ])
        );

        let tree = serde_json::json!({"version": 1, "nodes": [
            {
                "id": "orga", "label": " Orga ", "tag": "#Orga",
                "children": [{"id": "codir", "label": "Codir", "tag": "orga/codir", "children": []}]
            },
            {"id": "both", "label": "Intersection", "tag": "#Orga, #Orga/Codir"}
        ]});
        let response =
            send_json(app.clone(), Method::PUT, "/api/tag-tree", Some(token), tree).await;
        assert_eq!(response.status(), StatusCode::OK);
        let resolved = json_body(response).await;
        assert_eq!(resolved["nodes"][0]["label"], "Orga");
        assert_eq!(resolved["nodes"][0]["tag"], "orga");
        assert_eq!(resolved["nodes"][0]["count"], 1);
        assert_eq!(
            resolved["nodes"][0]["notes"][0],
            serde_json::json!({"relativePath": "Work/Beta.md", "name": "Beta"})
        );
        assert_eq!(resolved["nodes"][0]["children"][0]["count"], 1);
        assert_eq!(resolved["nodes"][1]["tag"], "orga,orga/codir");
        assert_eq!(resolved["nodes"][1]["notes"], resolved["nodes"][0]["notes"]);
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(tag_tree_path(&state.root)).unwrap()).unwrap();
        assert_eq!(saved["nodes"][0]["children"][0]["id"], "codir");
        assert!(
            saved["nodes"][0].get("count").is_none(),
            "seule la config est écrite"
        );

        // Le CRUD de note met à jour l'arbre résolu.
        let response = send_json(
            app.clone(),
            Method::PUT,
            "/api/notes/Work/Alpha.md",
            Some(token),
            serde_json::json!({"content": "# Alpha #ORGA\n"}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let response = send(app.clone(), Method::GET, "/api/tag-tree", Some(token)).await;
        let resolved = json_body(response).await;
        assert_eq!(resolved["nodes"][0]["count"], 2);
        assert_eq!(resolved["nodes"][1]["count"], 1);
        assert_eq!(
            resolved["nodes"][1]["notes"][0]["relativePath"],
            "Work/Beta.md"
        );
        assert_eq!(
            resolved["nodes"][0]["notes"][0]["relativePath"],
            "Work/Alpha.md"
        );

        // Entrées invalides → 400 sans toucher au fichier.
        let before = fs::read(tag_tree_path(&state.root)).unwrap();
        for payload in [
            serde_json::json!({"version": 2, "nodes": []}),
            serde_json::json!({"version": 1, "nodes": [{"id": "a", "label": "", "tag": "x"}]}),
            serde_json::json!({"version": 1, "nodes": [{"id": "a", "label": "A", "tag": "a b"}]}),
            serde_json::json!({"version": 1, "nodes": [{"id": "a", "label": "A", "tag": "orga,"}]}),
            serde_json::json!({"version": 1, "nodes": [], "extra": true}),
            serde_json::json!("pas un arbre"),
        ] {
            let response = send_json(
                app.clone(),
                Method::PUT,
                "/api/tag-tree",
                Some(token),
                payload,
            )
            .await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            assert_eq!(json_body(response).await["code"], "invalid_tag_tree");
        }
        assert_eq!(fs::read(tag_tree_path(&state.root)).unwrap(), before);

        // Fichier corrompu → 409 en lecture et refus d'écrasement.
        fs::write(tag_tree_path(&state.root), "{ corrompu").unwrap();
        let response = send(app.clone(), Method::GET, "/api/tag-tree", Some(token)).await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(json_body(response).await["code"], "tag_tree_corrupt");
        let response = send_json(
            app.clone(),
            Method::PUT,
            "/api/tag-tree",
            Some(token),
            serde_json::json!({"version": 1, "nodes": []}),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(
            fs::read_to_string(tag_tree_path(&state.root)).unwrap(),
            "{ corrompu"
        );

        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn file_styles_http_auth_validation_and_round_trip() {
        use lgo_sidian_lib::core::file_styles::file_styles_path;
        let token = "test-file-styles-http-token";
        let (state, app, base) = tasks_fixture(token);

        let response = send(app.clone(), Method::GET, "/api/file-styles", None).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let response = send(app.clone(), Method::GET, "/api/file-styles", Some(token)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(json_body(response).await["version"], 1);

        let styles = serde_json::json!({
            "version": 1,
            "items": { "Work": { "icon": "lucide:briefcase", "color": "blue" } },
            "folderLevelColors": true
        });
        let response = send_json(
            app.clone(),
            Method::PUT,
            "/api/file-styles",
            Some(token),
            styles,
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(json_body(response).await["items"]["Work"]["color"], "blue");
        assert!(file_styles_path(&state.root).is_file());

        let response = send_json(
            app.clone(),
            Method::PUT,
            "/api/file-styles",
            Some(token),
            serde_json::json!({ "version": 1, "items": { "../x": { "color": "red" } } }),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(json_body(response).await["code"], "invalid_file_styles");

        drop(app);
        drop(state);
        let _ = fs::remove_dir_all(base);
    }
}

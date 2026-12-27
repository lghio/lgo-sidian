//! Serveur HTTP optionnel (mode serveur / Docker local & NAS) : réutilise le cœur Rust
//! de LGO Sidian sans Tauri, pour éditer le vault depuis un navigateur (Android, Tailscale,
//! nginx reverse proxy derrière Cloudflare) sans Syncthing ni copie des fichiers.

use axum::{
    extract::{rejection::JsonRejection, Extension, Path, Request, State},
    http::{header::AUTHORIZATION, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use lgo_sidian_lib::core::bookmarks::{
    delete_note_and_bookmark, load_bookmarks, toggle_bookmark,
};
use lgo_sidian_lib::core::note::{create_note, read_note, save_note};
use lgo_sidian_lib::core::preferences::{
    ensure_config_dir, load_preferences, save_preferences, PreferenceIdentity, Preferences,
};
use lgo_sidian_lib::core::render::render_markdown;
use lgo_sidian_lib::core::search::SearchIndex;
use lgo_sidian_lib::core::tasks::{query_tasks, today_local, TaskIndex};
use lgo_sidian_lib::core::types::{AppInfo, BookmarkList, NoteContent, VaultInfo};
use lgo_sidian_lib::core::vault::{display_path, list_notes, validate_root};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex};

struct ServerState {
    root: PathBuf,
    config_dir: PathBuf,
    index_path: Option<PathBuf>,
    search: Mutex<Option<SearchIndex>>,
    /// Cache des tâches pour `POST /api/tasks/query` (construction paresseuse).
    tasks: Mutex<Option<TaskIndex>>,
    // Uniquement des empreintes SHA-256 et les identités dérivées, jamais les tokens bruts.
    identities: HashMap<String, PreferenceIdentity>,
}

fn api_error(err: String) -> Response {
    let status = if err.starts_with("CONFLICT:") {
        StatusCode::CONFLICT
    } else if err.contains("introuvable") {
        StatusCode::NOT_FOUND
    } else {
        StatusCode::BAD_REQUEST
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

fn with_search<R>(
    st: &Arc<ServerState>,
    operation: impl FnOnce(&mut SearchIndex, &FsPath) -> Result<R, String>,
) -> Result<R, String> {
    let path = st
        .index_path
        .clone()
        .ok_or_else(|| "search_unavailable".to_string())?;
    let mut guard = st
        .search
        .lock()
        .map_err(|_| "search_unavailable".to_string())?;
    if guard.is_none() {
        let (index, _) = SearchIndex::open_or_reconcile(&path, &st.root)?;
        *guard = Some(index);
    }
    operation(guard.as_mut().expect("index initialized"), &st.root)
}

fn update_search_note(st: &Arc<ServerState>, note: &NoteContent) {
    if let Ok(mut guard) = st.search.lock() {
        if let Some(index) = guard.as_mut() {
            let _ = index.upsert_note(note);
        }
    }
}

fn update_search_delete(st: &Arc<ServerState>, relative_path: &str) {
    if let Ok(mut guard) = st.search.lock() {
        if let Some(index) = guard.as_mut() {
            let _ = index.remove_note(relative_path);
        }
    }
}

fn update_tasks_note(st: &Arc<ServerState>, note: &NoteContent) {
    if let Ok(mut guard) = st.tasks.lock() {
        if let Some(index) = guard.as_mut() {
            index.upsert_note(&note.relative_path, &note.content);
        }
    }
}

fn update_tasks_delete(st: &Arc<ServerState>, relative_path: &str) {
    if let Ok(mut guard) = st.tasks.lock() {
        if let Some(index) = guard.as_mut() {
            index.remove_note(relative_path);
        }
    }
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
    match create_note(&st.root, body.folder.as_deref(), &body.title) {
        Ok(note) => {
            update_search_note(&st, &note);
            update_tasks_note(&st, &note);
            (StatusCode::CREATED, Json(note)).into_response()
        }
        Err(e) => api_error(e),
    }
}

#[derive(Deserialize)]
struct SaveBody {
    content: String,
    #[serde(rename = "expectedModifiedAt")]
    expected_modified_at: Option<String>,
}

async fn put_note(
    State(st): State<Arc<ServerState>>,
    Path(relative_path): Path<String>,
    Json(body): Json<SaveBody>,
) -> Response {
    match save_note(
        &st.root,
        &relative_path,
        &body.content,
        body.expected_modified_at.as_deref(),
    ) {
        Ok(note) => {
            update_search_note(&st, &note);
            update_tasks_note(&st, &note);
            Json(note).into_response()
        }
        Err(e) => api_error(e),
    }
}

async fn remove_note(
    State(st): State<Arc<ServerState>>,
    Path(relative_path): Path<String>,
) -> Response {
    match delete_note_and_bookmark(&st.root, &relative_path) {
        Ok(()) => {
            update_search_delete(&st, &relative_path);
            update_tasks_delete(&st, &relative_path);
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => api_error(e),
    }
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
struct RenderBody {
    content: String,
}

async fn render(Json(body): Json<RenderBody>) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "html": render_markdown(&body.content) }))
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
    let task = tokio::task::spawn_blocking(move || {
        with_search(&st, |index, root| {
            index.search(root, &body.query, body.limit)
        })
    })
    .await;
    match task {
        Ok(Ok(response)) => Json(response).into_response(),
        Ok(Err(error)) => search_error(error),
        Err(_) => preferences_error(StatusCode::INTERNAL_SERVER_ERROR, "search_unavailable"),
    }
}

async fn reindex(State(st): State<Arc<ServerState>>) -> Response {
    let search_state = st.clone();
    let task = tokio::task::spawn_blocking(move || {
        with_search(&search_state, |index, root| index.rebuild(root))
    })
    .await;
    let response = match task {
        Ok(Ok(status)) => Json(status).into_response(),
        Ok(Err(error)) => search_error(error),
        Err(_) => preferences_error(StatusCode::INTERNAL_SERVER_ERROR, "search_unavailable"),
    };
    // Réindexation des tâches : la réponse attend l'index pour rester
    // déterministe dans les tests ; en cas d'échec le cache est vidé.
    let tasks_state = st.clone();
    let _ = tokio::task::spawn_blocking(move || {
        if let Ok(mut guard) = tasks_state.tasks.lock() {
            match TaskIndex::build(&tasks_state.root) {
                Ok(index) => *guard = Some(index),
                Err(_) => *guard = None,
            }
        }
    })
    .await;
    response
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
    let result = tokio::task::spawn_blocking(move || {
        let mut guard = st
            .tasks
            .lock()
            .map_err(|_| "tasks_unavailable".to_string())?;
        if guard.is_none() {
            *guard = Some(TaskIndex::build(&st.root)?);
        }
        let index = guard.as_ref().expect("index de tâches initialisé");
        Ok::<_, String>(query_tasks(index, &body.query, today_local()))
    })
    .await;
    match result {
        Ok(Ok(Ok(query_result))) => Json(query_result).into_response(),
        Ok(Ok(Err(query_error))) => tasks_query_error(query_error),
        Ok(Err(error)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": error, "code": "tasks_unavailable" })),
        )
            .into_response(),
        Err(_) => preferences_error(StatusCode::INTERNAL_SERVER_ERROR, "tasks_unavailable"),
    }
}

fn build_app(st: Arc<ServerState>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/info", get(info))
        .route("/api/notes", get(get_notes).post(post_note))
        .route(
            "/api/notes/{*path}",
            get(get_note).put(put_note).delete(remove_note),
        )
        .route("/api/bookmarks", get(get_bookmarks))
        .route("/api/bookmarks/toggle", post(post_bookmark_toggle))
        .route("/api/render", post(render))
        .route("/api/search", post(search))
        .route("/api/tasks/query", post(tasks_query))
        .route("/api/reindex", post(reindex))
        .route(
            "/api/preferences",
            get(get_preferences).put(put_preferences),
        )
        .layer(middleware::from_fn_with_state(st.clone(), auth))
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

    let auth_on = !identities.is_empty();
    let st = Arc::new(ServerState {
        root,
        config_dir,
        index_path,
        search: Mutex::new(None),
        tasks: Mutex::new(None),
        identities,
    });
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
        let result = tokio::task::spawn_blocking(move || {
            with_search(&index_state, |index, root| index.reconcile(root))
        })
        .await;
        if !matches!(result, Ok(Ok(_))) {
            eprintln!("Index de recherche indisponible ; édition des notes conservée");
        }
    });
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
            index_path: None,
            search: Mutex::new(None),
            tasks: Mutex::new(None),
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

    async fn json_body(response: Response) -> serde_json::Value {
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    fn search_fixture(token: &str) -> (Arc<ServerState>, Router, PathBuf) {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!(
            "lgo-sidian-search-http-{}-{unique}",
            std::process::id()
        ));
        let root = base.join("vault");
        let config_dir = base.join("config");
        let index_dir = base.join("index");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&config_dir).unwrap();
        fs::write(root.join("Alpha.md"), "# Alpha\ncontenu unique").unwrap();
        let index_path = prepare_index_path(&index_dir, &root, &config_dir).unwrap();
        let (index, _) = SearchIndex::open_or_reconcile(&index_path, &root).unwrap();
        let identities = parse_identities(None, Some(token)).unwrap();
        let state = Arc::new(ServerState {
            root,
            config_dir,
            index_path: Some(index_path),
            search: Mutex::new(Some(index)),
            tasks: Mutex::new(None),
            identities,
        });
        let app = build_app(state.clone());
        (state, app, base)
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
        let (index, _) = SearchIndex::open_or_reconcile(&index_path, &root).unwrap();
        let identities = parse_identities(None, Some(token)).unwrap();
        let state = Arc::new(ServerState {
            root,
            config_dir,
            index_path: Some(index_path),
            search: Mutex::new(Some(index)),
            tasks: Mutex::new(None),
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
            (serde_json::json!({"query": "not done", "unknown": 1}), false),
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
        assert_eq!(after_save["tasks"][0]["description"], "Nouvelle tâche #lgo #p1");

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
}

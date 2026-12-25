//! Serveur HTTP optionnel (mode serveur / Docker local & NAS) : réutilise le cœur Rust
//! de LGO Sidian sans Tauri, pour éditer le vault depuis un navigateur (Android, Tailscale,
//! nginx reverse proxy derrière Cloudflare) sans Syncthing ni copie des fichiers.

use axum::{
    extract::{Path, Request, State},
    http::{header::AUTHORIZATION, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use lgo_sidian_lib::core::note::{create_note, delete_note, read_note, save_note};
use lgo_sidian_lib::core::render::render_markdown;
use lgo_sidian_lib::core::types::{AppInfo, VaultInfo};
use lgo_sidian_lib::core::vault::{display_path, list_notes, validate_root};
use serde::Deserialize;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

struct ServerState {
    root: PathBuf,
    token: Option<String>,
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

async fn auth(State(st): State<Arc<ServerState>>, req: Request, next: Next) -> Response {
    if req.uri().path() == "/api/health" {
        return next.run(req).await;
    }
    if let Some(expected) = &st.token {
        let provided = req
            .headers()
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if provided != format!("Bearer {}", expected) {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "Token d'accès requis ou invalide" })),
            )
                .into_response();
        }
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

async fn post_note(
    State(st): State<Arc<ServerState>>,
    Json(body): Json<CreateBody>,
) -> Response {
    match create_note(&st.root, body.folder.as_deref(), &body.title) {
        Ok(note) => (StatusCode::CREATED, Json(note)).into_response(),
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
        Ok(note) => Json(note).into_response(),
        Err(e) => api_error(e),
    }
}

async fn remove_note(
    State(st): State<Arc<ServerState>>,
    Path(relative_path): Path<String>,
) -> Response {
    match delete_note(&st.root, &relative_path) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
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

#[tokio::main]
async fn main() {
    let vault_raw = std::env::var("LGO_SIDIAN_VAULT").unwrap_or_else(|_| "/app/vault".to_string());
    if !PathBuf::from(&vault_raw).exists() {
        fs::create_dir_all(&vault_raw).expect("Impossible de créer le dossier du vault");
    }
    let root = validate_root(&vault_raw).expect("Dossier de vault invalide");
    let token = std::env::var("LGO_SIDIAN_TOKEN")
        .ok()
        .filter(|t| !t.trim().is_empty());
    let bind = std::env::var("LGO_SIDIAN_BIND").unwrap_or_else(|_| "0.0.0.0:8000".to_string());

    let auth_on = token.is_some();
    let st = Arc::new(ServerState { root, token });
    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/info", get(info))
        .route("/api/notes", get(get_notes).post(post_note))
        .route(
            "/api/notes/{*path}",
            get(get_note).put(put_note).delete(remove_note),
        )
        .route("/api/render", post(render))
        .layer(middleware::from_fn_with_state(st.clone(), auth))
        .with_state(st);

    println!("LGO Sidian server listening on {} (auth: {})", bind, if auth_on { "on" } else { "off" });
    let listener = tokio::net::TcpListener::bind(&bind).await.expect("Port indisponible");
    axum::serve(listener, app).await.expect("Erreur du serveur");
}

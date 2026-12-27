//! Mécanisme de requêtes de tâches compatible Obsidian Tasks (sous-ensemble
//! documenté). Portage Rust ciblé — aucune dépendance Tauri, utilisable par le
//! desktop et le serveur HTTP.
//!
//! Sémantique et regex reprises d'Obsidian Tasks (MIT) :
//! Copyright 2021 Clare Macrae, Ilyas Landikov, Martin Schenck
//! https://github.com/obsidian-tasks-group/obsidian-tasks — voir
//! `THIRD_PARTY_NOTICES.md` à la racine du dépôt.

pub mod engine;
pub mod extract;
pub mod index;
pub mod model;
pub mod parse;
pub mod status;

pub use extract::today_local;
pub use index::TaskIndex;
pub use model::{QueryError, TaskQueryResult};

use chrono::NaiveDate;

/// Exécute une requête `tasks` sur l'index du vault.
///
/// `today` est injecté (et non lu de l'horloge) pour des tests déterministes ;
/// les appelants de production passent [`today_local`].
pub fn query_tasks(
    index: &TaskIndex,
    query_text: &str,
    today: NaiveDate,
) -> Result<TaskQueryResult, QueryError> {
    if query_text.trim().is_empty() {
        return Err(QueryError::new(
            "Requête vide : le bloc tasks doit contenir au moins une instruction.",
            None,
        ));
    }
    let parsed = parse::parse_query(query_text, today)?;
    let notes: Vec<&model::NoteTasks> = index.notes().collect();
    Ok(engine::run_query(&notes, &parsed, today))
}

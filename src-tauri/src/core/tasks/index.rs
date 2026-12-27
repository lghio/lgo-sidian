//! Index des tâches du vault : cache dérivé en mémoire, sans base de données
//! en V1. Construction complète à l'ouverture/réindexation, mise à jour
//! incrémentale note par note sur les CRUD.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use super::extract::extract_note;
use super::model::NoteTasks;
use crate::core::vault::list_notes;

#[derive(Debug, Clone, Default)]
pub struct TaskIndex {
    /// Trié par chemin relatif : ordre de parcours déterministe pour les requêtes.
    notes: BTreeMap<String, NoteTasks>,
}

impl TaskIndex {
    /// Construit l'index complet du vault (fichiers `.md` listés par
    /// `vault::list_notes`, dossiers ignorés exclus).
    pub fn build(root: &Path) -> Result<TaskIndex, String> {
        let metas = list_notes(root)?;
        let mut notes = BTreeMap::new();
        for meta in metas {
            let path = root.join(&meta.relative_path);
            // Octets puis conversion lossy : une note en encodage invalide ne
            // doit jamais faire échouer l'index entier.
            let content = fs::read(&path)
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default();
            notes.insert(
                meta.relative_path.clone(),
                extract_note(&meta.relative_path, &content),
            );
        }
        Ok(TaskIndex { notes })
    }

    /// Remplace les tâches d'une note (après création/sauvegarde).
    pub fn upsert_note(&mut self, relative_path: &str, content: &str) {
        let note = extract_note(relative_path, content);
        self.notes.insert(relative_path.to_string(), note);
    }

    /// Retire les tâches d'une note (après suppression ou renommage).
    pub fn remove_note(&mut self, relative_path: &str) {
        self.notes.remove(relative_path);
    }

    /// Nombre total de tâches indexées.
    pub fn task_count(&self) -> usize {
        self.notes.values().map(|note| note.tasks.len()).sum()
    }

    /// Notes en ordre de chemin, pour l'exécution des requêtes.
    pub fn notes(&self) -> impl Iterator<Item = &NoteTasks> {
        self.notes.values()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::tasks::{query_tasks, today_local};
    use chrono::NaiveDate;

    fn fixture_root() -> std::path::PathBuf {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("lgo-sidian-tasks-{}-{unique}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("Work")).unwrap();
        fs::create_dir_all(root.join(".obsidian")).unwrap();
        fs::write(
            root.join("Work/A.md"),
            "# A\n- [ ] Priorité haute #lgo #P1 \u{1F53A} ➕ 2026-06-01\n- [x] fait ✅ 2026-01-01\n",
        )
        .unwrap();
        fs::write(root.join("Work/B.md"), "- [ ] Tâche B #LGO #p1\n").unwrap();
        fs::write(root.join("C.md"), "- [ ] Tâche C #lgo\n").unwrap();
        fs::write(root.join(".obsidian/x.md"), "- [ ] ignoré\n").unwrap();
        root
    }

    #[test]
    fn builds_updates_and_removes_notes() {
        let root = fixture_root();
        let mut index = TaskIndex::build(&root).unwrap();
        assert_eq!(index.task_count(), 4, "A: 2 tâches, B: 1, C: 1, .obsidian ignoré");
        assert!(!index.notes().any(|n| n.relative_path.starts_with(".obsidian")));

        // Mise à jour incrémentale d'une note.
        index.upsert_note("Work/B.md", "- [ ] nouvelle unique\n");
        assert_eq!(index.task_count(), 4);

        index.remove_note("Work/B.md");
        assert_eq!(index.task_count(), 3);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reference_query_end_to_end() {
        let root = fixture_root();
        let index = TaskIndex::build(&root).unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 27).unwrap();
        let result = query_tasks(
            &index,
            "group by path\nnot done\ntags include #lgo\ntags include #p1\nsort by created\n",
            today,
        )
        .unwrap();

        // La tâche « fait » (DONE) et « Tâche C » (sans #p1) sont exclues.
        assert_eq!(result.total, 2);
        assert_eq!(result.groups.len(), 2);
        assert_eq!(result.groups[0].label, "Work/A");
        assert_eq!(result.groups[1].label, "Work/B");
        // `sort by created` : la tâche datée (A) passe devant la non datée (B).
        assert!(result.tasks[0].description.contains("Priorité haute"));
        assert_eq!(result.tasks[1].description, "Tâche B #LGO #p1");
        // Priorité Highest (9.0), sans due : urgence = 9.0.
        assert!((result.tasks[0].urgency - 9.0).abs() < 1e-9);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn invalid_query_reports_line() {
        let root = fixture_root();
        let index = TaskIndex::build(&root).unwrap();
        let error = query_tasks(&index, "not done\nn'importe quoi\n", today_local()).unwrap_err();
        assert_eq!(error.line, Some(2));
        let _ = fs::remove_dir_all(&root);
    }
}

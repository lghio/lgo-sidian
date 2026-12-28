//! Favoris (bookmarks) par vault : liste de chemins relatifs de notes `.md`,
//! persistée dans `<vault>/.lgo-sidian/bookmarks.json` (dossier ignoré par
//! `list_notes`, synchronisable avec le vault via Syncthing).
//! Logique métier partagée par le desktop Tauri et le serveur HTTP.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use super::note::{delete_note, is_safe_relative, replace_file, resolve_note_path};
use super::vault::is_link;

pub const BOOKMARKS_DIR: &str = ".lgo-sidian";
pub const BOOKMARKS_FILE: &str = "bookmarks.json";

pub fn bookmarks_path(root: &Path) -> PathBuf {
    root.join(BOOKMARKS_DIR).join(BOOKMARKS_FILE)
}

fn normalize_path_list(list: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = list
        .into_iter()
        .map(|p| p.replace('\\', "/"))
        .filter(|p| is_safe_relative(p) && p.to_ascii_lowercase().ends_with(".md"))
        .collect();
    out.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    out.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    out
}

/// Charge les favoris. Absence ou corruption → liste vide ; toute autre erreur
/// de lecture reste explicite pour ne pas écraser le fichier par une liste vide.
pub fn load_bookmarks(root: &Path) -> Result<Vec<String>, String> {
    let path = bookmarks_path(root);
    let content = match fs::read_to_string(&path) {
        Ok(content) => content,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Lecture des favoris impossible : {error}")),
    };
    Ok(parse_bookmarks(&content))
}

fn parse_bookmarks(content: &str) -> Vec<String> {
    #[derive(serde::Deserialize)]
    struct BookmarkFile {
        bookmarks: Vec<String>,
    }
    if let Ok(file) = serde_json::from_str::<BookmarkFile>(content) {
        return normalize_path_list(file.bookmarks);
    }
    // Tolère aussi un tableau JSON simple pour faciliter les éditions manuelles.
    if let Ok(list) = serde_json::from_str::<Vec<String>>(content) {
        return normalize_path_list(list);
    }
    Vec::new()
}

/// Sauvegarde atomique : temporaire dans le même dossier puis remplacement.
pub fn save_bookmarks(root: &Path, bookmarks: &[String]) -> Result<(), String> {
    let path = bookmarks_path(root);
    let dir = path
        .parent()
        .ok_or_else(|| "Répertoire de favoris invalide.".to_string())?;
    fs::create_dir_all(dir)
        .map_err(|error| format!("Création du répertoire de favoris impossible : {error}"))?;

    #[derive(serde::Serialize)]
    struct BookmarkFile<'a> {
        bookmarks: &'a [String],
    }
    let normalized = normalize_path_list(bookmarks.to_vec());
    let content = serde_json::to_string_pretty(&BookmarkFile {
        bookmarks: &normalized,
    })
    .map_err(|error| format!("Sérialisation des favoris impossible : {error}"))?;

    let tmp = path.with_extension("tmp");
    if let Err(error) = fs::write(&tmp, content) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Écriture temporaire des favoris impossible : {error}"));
    }
    if let Err(error) = replace_file(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(error);
    }
    Ok(())
}

/// Ajoute ou retire une note des favoris, puis retourne la liste à jour.
/// La cible doit être une note `.md` existante dans le vault.
pub fn toggle_bookmark(root: &Path, relative_path: &str) -> Result<Vec<String>, String> {
    let target = resolve_note_path(root, relative_path)?;
    if !target.is_file() {
        return Err("Note introuvable.".into());
    }
    let normalized = relative_path.replace('\\', "/");
    let mut list = load_bookmarks(root)?;
    if let Some(position) = list.iter().position(|p| p.eq_ignore_ascii_case(&normalized)) {
        list.remove(position);
    } else {
        list.push(normalized);
    }
    let list = normalize_path_list(list);
    save_bookmarks(root, &list)?;
    Ok(list)
}

/// Retire une note des favoris si elle y figure (best-effort pour le cleanup).
pub fn remove_bookmark(root: &Path, relative_path: &str) -> Result<Vec<String>, String> {
    let normalized = relative_path.replace('\\', "/");
    let list = load_bookmarks(root)?;
    let next: Vec<String> = list
        .iter()
        .filter(|p| !p.eq_ignore_ascii_case(&normalized))
        .cloned()
        .collect();
    if next.len() == list.len() {
        return Ok(list);
    }
    save_bookmarks(root, &next)?;
    Ok(next)
}

pub(crate) fn relocate_bookmark(
    root: &Path,
    source: &str,
    target: &str,
) -> Result<Vec<String>, String> {
    let path = bookmarks_path(root);
    for candidate in [
        root.join(BOOKMARKS_DIR),
        path.clone(),
        path.with_extension("tmp"),
    ] {
        match fs::symlink_metadata(candidate) {
            Ok(meta) if is_link(&meta) => return Err("Lien dans les favoris refusé.".into()),
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    let mut list = load_bookmarks(root)?;
    if let Some(position) = list
        .iter()
        .position(|path| path.eq_ignore_ascii_case(source))
    {
        list[position] = target.into();
        list = normalize_path_list(list);
        save_bookmarks(root, &list)?;
    }
    Ok(list)
}

/// Suppression métier complète : envoie la note à la Corbeille puis la retire
/// des favoris. Le cleanup des favoris est best-effort : il ne doit jamais
/// faire échouer une suppression déjà effective.
pub fn delete_note_and_bookmark(root: &Path, relative_path: &str) -> Result<(), String> {
    delete_note(root, relative_path)?;
    let _ = remove_bookmark(root, relative_path);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "lgo-sidian-bookmarks-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("Sous dossier")).unwrap();
        fs::write(root.join("Alpha.md"), "# Alpha").unwrap();
        fs::write(root.join("Sous dossier/Beta.md"), "# Beta").unwrap();
        root
    }

    #[test]
    fn absent_and_corrupted_files_fall_back_to_empty() {
        let root = temp_vault("fallback");
        assert_eq!(load_bookmarks(&root).unwrap(), Vec::<String>::new());

        fs::create_dir_all(root.join(BOOKMARKS_DIR)).unwrap();
        fs::write(bookmarks_path(&root), "{not valid json").unwrap();
        assert_eq!(load_bookmarks(&root).unwrap(), Vec::<String>::new());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn toggle_adds_then_removes_and_persists() {
        let root = temp_vault("toggle");
        let added = toggle_bookmark(&root, "Alpha.md").unwrap();
        assert_eq!(added, vec!["Alpha.md".to_string()]);
        assert!(!bookmarks_path(&root).with_extension("tmp").exists());

        let added = toggle_bookmark(&root, "Sous dossier/Beta.md").unwrap();
        assert_eq!(added, vec!["Alpha.md".to_string(), "Sous dossier/Beta.md".to_string()]);

        let removed = toggle_bookmark(&root, "Alpha.md").unwrap();
        assert_eq!(removed, vec!["Sous dossier/Beta.md".to_string()]);
        assert_eq!(load_bookmarks(&root).unwrap(), removed);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn toggle_rejects_missing_or_unsafe_targets() {
        let root = temp_vault("invalid");
        assert!(toggle_bookmark(&root, "Inexistante.md").is_err());
        assert!(toggle_bookmark(&root, "../Hors.md").is_err());
        assert!(toggle_bookmark(&root, "/absolu.md").is_err());
        assert!(toggle_bookmark(&root, "Alpha.txt").is_err());
        assert!(load_bookmarks(&root).unwrap().is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parsing_normalizes_sorts_and_deduplicates() {
        let root = temp_vault("parse");
        fs::create_dir_all(root.join(BOOKMARKS_DIR)).unwrap();
        fs::write(
            bookmarks_path(&root),
            r#"{"bookmarks":["b.md","A.md","a.md","../x.md","C:\\temp.md","note.txt"]}"#,
        )
        .unwrap();
        let list = load_bookmarks(&root).unwrap();
        assert_eq!(list, vec!["A.md".to_string(), "b.md".to_string()]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_note_also_removes_its_bookmark() {
        let root = temp_vault("delete");
        toggle_bookmark(&root, "Alpha.md").unwrap();
        toggle_bookmark(&root, "Sous dossier/Beta.md").unwrap();

        delete_note_and_bookmark(&root, "Alpha.md").unwrap();
        let list = load_bookmarks(&root).unwrap();
        assert_eq!(list, vec!["Sous dossier/Beta.md".to_string()]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn bookmarks_dir_is_ignored_by_note_listing() {
        let root = temp_vault("ignored");
        toggle_bookmark(&root, "Alpha.md").unwrap();
        let notes = super::super::vault::list_notes(&root).unwrap();
        assert!(
            notes.iter().all(|n| !n.relative_path.starts_with(BOOKMARKS_DIR)),
            "le dossier .lgo-sidian ne doit jamais apparaître dans les notes"
        );
        assert_eq!(notes.len(), 2);
        let _ = fs::remove_dir_all(&root);
    }
}

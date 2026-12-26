use std::path::{Path, PathBuf};
use walkdir::WalkDir;

use super::note::modified_at;
use super::types::NoteMeta;

/// Normalise un chemin utilisateur (guillemets, séparateurs, chemins longs Windows > 260).
pub fn normalize_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return Err("Le chemin est vide.".into());
    }
    let normalized = trimmed.replace('/', std::path::MAIN_SEPARATOR_STR);
    #[cfg(windows)]
    let with_prefix = if normalized.len() > 240 && !normalized.starts_with(r"\\?\") {
        if normalized.starts_with(r"\\") {
            format!(r"\\?\UNC\{}", normalized.trim_start_matches(r"\\"))
        } else {
            format!(r"\\?\{}", normalized)
        }
    } else {
        normalized
    };
    #[cfg(not(windows))]
    let with_prefix = normalized;
    Ok(PathBuf::from(with_prefix))
}

/// Chemin affichable / sérialisable vers l'IPC (sans préfixe `\\?\`, séparateurs `/`).
pub fn display_path(path: &Path) -> String {
    dunce::simplified(path).to_string_lossy().replace('\\', "/")
}

/// Valide et résout la racine d'un vault : doit exister et être un dossier.
pub fn validate_root(raw: &str) -> Result<PathBuf, String> {
    let candidate = normalize_path(raw)?;
    let canonical = dunce::canonicalize(&candidate)
        .map_err(|e| format!("Dossier de vault inaccessible : {}", e))?;
    if !canonical.is_dir() {
        return Err("Le chemin sélectionné n'est pas un dossier.".into());
    }
    Ok(canonical)
}

/// Canonicalise une cible, y compris si son fichier ou ses derniers dossiers
/// n'existent pas encore. Les ancêtres existants sont résolus avant d'ajouter
/// le suffixe, ce qui évite les faux chemins absolus avec les alias Windows.
pub fn canonicalize_target(path: &Path) -> Result<PathBuf, String> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|error| format!("Répertoire courant indisponible : {error}"))?
            .join(path)
    };
    let mut ancestor = absolute.as_path();
    let mut suffix = Vec::new();
    loop {
        if ancestor.exists() {
            let mut resolved = dunce::canonicalize(ancestor)
                .map_err(|error| format!("Chemin inaccessible : {error}"))?;
            for part in suffix.iter().rev() {
                resolved.push(part);
            }
            return Ok(resolved);
        }
        let name = ancestor
            .file_name()
            .ok_or_else(|| "Chemin de cible invalide.".to_string())?;
        suffix.push(name.to_os_string());
        ancestor = ancestor
            .parent()
            .ok_or_else(|| "Chemin de cible invalide.".to_string())?;
    }
}

/// Refuse une opération commencée dans un autre vault que celui actuellement actif.
pub fn ensure_expected_root(root: &Path, expected_root: Option<&str>) -> Result<(), String> {
    if let Some(raw_expected) = expected_root {
        let expected = validate_root(raw_expected)?;
        if root != expected {
            return Err("VAULT_CHANGED: l'opération appartient à un autre vault.".into());
        }
    }
    Ok(())
}

/// Dossiers/fichiers ignorés lors du parcours du vault (jamais modifiés).
pub fn is_ignored_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        ".git"
            | ".obsidian"
            | ".trash"
            | ".lgo-sidian"
            | "node_modules"
            | "target"
            | ".vscode"
            | "thumbs.db"
            | ".ds_store"
    ) || (lower.starts_with('.') && lower != ".md")
}

/// Liste récursivement les fichiers `.md` d'un vault, triés par chemin relatif.
pub fn list_notes(root: &Path) -> Result<Vec<NoteMeta>, String> {
    if !root.is_dir() {
        return Err("Aucun vault ouvert.".into());
    }
    let mut notes = Vec::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            e.file_name()
                .to_str()
                .map(|n| !is_ignored_name(n))
                .unwrap_or(false)
        })
    {
        let entry = entry.map_err(|e| format!("Erreur de parcours du vault : {}", e))?;
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
        if !ext.eq_ignore_ascii_case("md") {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .map_err(|e| format!("Chemin hors du vault : {}", e))?;
        let relative_path = display_path(rel);
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Sans titre")
            .to_string();
        let meta = entry
            .metadata()
            .map_err(|e| format!("Métadonnées indisponibles pour {} : {}", relative_path, e))?;
        notes.push(NoteMeta {
            relative_path,
            name,
            modified_at: modified_at(path)?,
            size_bytes: meta.len(),
        });
    }
    notes.sort_by(|a, b| {
        a.relative_path
            .to_lowercase()
            .cmp(&b.relative_path.to_lowercase())
    });
    Ok(notes)
}

/// Dossier par défaut : `<USERPROFILE>/Documents/LGO Sidian Vault`, créé à la demande.
pub fn default_vault_path() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| {
            std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .to_string_lossy()
                .into_owned()
        });
    PathBuf::from(home)
        .join("Documents")
        .join("LGO Sidian Vault")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_obsidian_and_git() {
        assert!(is_ignored_name(".obsidian"));
        assert!(is_ignored_name(".git"));
        assert!(is_ignored_name(".trash"));
        assert!(is_ignored_name("node_modules"));
        assert!(!is_ignored_name("Notes"));
        assert!(!is_ignored_name("Bienvenue.md"));
    }

    #[test]
    fn normalize_strips_quotes_and_slashes() {
        let p = normalize_path("  \"C:/Documents/Vault\"  ").unwrap();
        assert_eq!(p, PathBuf::from("C:\\Documents\\Vault"));
        assert!(normalize_path("   ").is_err());
    }

    #[test]
    fn list_notes_finds_markdown_recursively_and_sorts() {
        let root =
            std::env::temp_dir().join(format!("lgo-sidian-vault-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Sous dossier")).unwrap();
        std::fs::create_dir_all(root.join(".obsidian")).unwrap();
        std::fs::write(root.join("B.md"), "# B").unwrap();
        std::fs::write(root.join("Sous dossier/A.md"), "# A").unwrap();
        std::fs::write(root.join(".obsidian/ignore.md"), "# ignore").unwrap();
        std::fs::write(root.join("readme.txt"), "ignore").unwrap();

        let notes = list_notes(&root).unwrap();
        let paths: Vec<&str> = notes.iter().map(|n| n.relative_path.as_str()).collect();
        assert_eq!(paths, vec!["B.md", "Sous dossier/A.md"]);
        assert_eq!(notes[0].name, "B");
        assert_eq!(notes[1].name, "A");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn canonicalizes_missing_target_from_existing_ancestor() {
        let base = std::env::temp_dir().join(format!("lgo-sidian-target-{}", std::process::id()));
        let existing = base.join("existing");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&existing).unwrap();
        let target = existing.join("child").join("note.md");

        let resolved = canonicalize_target(&target).unwrap();
        let expected = dunce::canonicalize(&existing)
            .unwrap()
            .join("child")
            .join("note.md");
        assert_eq!(resolved, expected);
        assert!(!target.exists(), "la canonicalisation ne doit rien créer");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn rejects_operations_from_another_vault() {
        let base = std::env::temp_dir().join(format!("lgo-sidian-root-guard-{}", std::process::id()));
        let first = base.join("first");
        let second = base.join("second");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let first = dunce::canonicalize(&first).unwrap();
        let second = dunce::canonicalize(&second).unwrap();

        assert!(ensure_expected_root(&first, None).is_ok());
        assert!(ensure_expected_root(&first, Some(&display_path(&first))).is_ok());
        let error = ensure_expected_root(&first, Some(&display_path(&second))).unwrap_err();
        assert!(error.starts_with("VAULT_CHANGED:"));
        let _ = std::fs::remove_dir_all(&base);
    }
}

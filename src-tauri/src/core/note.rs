use chrono::{DateTime, SecondsFormat, Utc};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::types::NoteContent;
use super::vault::{display_path, public_folder_path, public_note_path};

pub fn modified_at(path: &Path) -> Result<String, String> {
    let modified = fs::metadata(path)
        .and_then(|m| m.modified())
        .map_err(|e| format!("Date de modification indisponible : {}", e))?;
    Ok(format_modified_at(modified))
}

pub(crate) fn format_modified_at(modified: std::time::SystemTime) -> String {
    let dt: DateTime<Utc> = modified.into();
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub(crate) const MAX_NOTE_BYTES: usize = 10 * 1024 * 1024;

pub(crate) fn is_safe_relative(rel: &str) -> bool {
    if rel.trim().is_empty() || rel.starts_with('/') || rel.starts_with('\\') || rel.contains(':') {
        return false;
    }
    let normalized = rel.replace('\\', "/");
    !normalized.split('/').any(|p| p == ".." || p.is_empty())
}

/// Résout un chemin relatif dans le vault et bloque toute sortie (`..`, symlink,绝对路径).
pub fn resolve_note_path(root: &Path, relative_path: &str) -> Result<PathBuf, String> {
    if !is_safe_relative(relative_path) {
        return Err(
            "Chemin de note invalide (doit être relatif au vault et se terminer par .md).".into(),
        );
    }
    let rel = relative_path.replace('/', std::path::MAIN_SEPARATOR_STR);
    let path = root.join(rel);
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    if !ext.eq_ignore_ascii_case("md") {
        return Err("Seuls les fichiers .md sontacceptés.".into());
    }
    // Keep both sides in the same canonical form on Windows, even when a
    // descendant exceeds MAX_PATH but its vault root does not.
    let root_canon = fs::canonicalize(root).map_err(|e| format!("Vault inaccessible : {}", e))?;
    let parent = path.parent().unwrap_or(root);
    let parent_canon = fs::canonicalize(parent)
        .map_err(|e| format!("Dossier de destination introuvable : {}", e))?;
    if !parent_canon.starts_with(&root_canon) {
        return Err("Chemin en dehors du vault.".into());
    }
    let final_path = parent_canon.join(path.file_name().ok_or("Nom de fichier invalide.")?);
    if final_path.exists() {
        let target_canon =
            fs::canonicalize(&final_path).map_err(|e| format!("Note inaccessible : {}", e))?;
        if !target_canon.starts_with(&root_canon) {
            return Err("Lien symbolique sortant du vault refusé.".into());
        }
    }
    Ok(dunce::simplified(&final_path).to_owned())
}

/// Stage a unique `.tmp.md` next to the note before publishing it atomically.
fn stage_note(parent: &Path, content: &str) -> Result<(tempfile::TempPath, SystemTime), String> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".lgo-note-").suffix(".tmp.md");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Keep the previous umask-based permissions for shared vaults.
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    let mut file = builder
        .tempfile_in(parent)
        .map_err(|e| format!("Création temporaire impossible : {e}"))?;
    file.write_all(content.as_bytes())
        .map_err(|e| format!("Écriture temporaire impossible : {e}"))?;
    // Close the handle before reading mtime: Windows finalizes it on close.
    let tmp = file.into_temp_path();
    let modified = fs::metadata(&tmp)
        .and_then(|meta| meta.modified())
        .map_err(|e| format!("Date de modification temporaire indisponible : {e}"))?;
    Ok((tmp, modified))
}

fn atomic_write(
    target: &Path,
    content: &str,
    check_revision: impl FnOnce() -> Result<(), String>,
) -> Result<SystemTime, String> {
    let parent = target.parent().ok_or("Dossier de note invalide.")?;
    let (tmp, modified) = stage_note(parent, content)?;
    check_revision()?;
    tmp.persist(target)
        .map_err(|e| format!("Remplacement atomique impossible : {}", e.error))?;
    Ok(modified)
}

#[cfg(windows)]
pub(crate) fn replace_file(tmp: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING};
    let from: Vec<u16> = tmp.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: chemins UTF-16 nuls terminés, appel Win32 documenté.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_REPLACE_EXISTING) } == 0 {
        return Err(format!(
            "Remplacement atomique impossible : {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn replace_file(tmp: &Path, target: &Path) -> Result<(), String> {
    fs::rename(tmp, target).map_err(|e| format!("Remplacement atomique impossible : {}", e))
}

pub fn read_note(root: &Path, relative_path: &str) -> Result<NoteContent, String> {
    let path = resolve_note_path(root, relative_path)?;
    if !path.is_file() {
        return Err("Note introuvable.".into());
    }
    read_snapshot(&path, &relative_path.replace('\\', "/"), None)
        .map_err(|e| format!("Lecture impossible : {e}"))
}

fn note_content(relative_path: String, content: String, modified: SystemTime) -> NoteContent {
    let mut digest = Sha256::new();
    let stamp: DateTime<Utc> = modified.into();
    digest.update(stamp.to_rfc3339_opts(SecondsFormat::Nanos, true));
    digest.update(content.as_bytes());
    let mut revision = String::with_capacity(64);
    for byte in digest.finalize() {
        let _ = write!(revision, "{byte:02x}");
    }
    NoteContent {
        relative_path,
        content,
        modified_at: format_modified_at(modified),
        revision,
    }
}

pub(crate) fn read_snapshot(
    path: &Path,
    relative: &str,
    max_bytes: Option<usize>,
) -> Result<NoteContent, &'static str> {
    let file = fs::File::open(path).map_err(|_| "note_unreadable")?;
    let before = file.metadata().map_err(|_| "note_unreadable")?;
    if !before.is_file() {
        return Err("note_unreadable");
    }
    if max_bytes.is_some_and(|max| before.len() > max as u64) {
        return Err("note_limit");
    }
    let modified = before.modified().map_err(|_| "note_unreadable")?;
    let mut bytes = Vec::new();
    (&file)
        .take(max_bytes.map_or(u64::MAX, |max| (max as u64).saturating_add(1)))
        .read_to_end(&mut bytes)
        .map_err(|_| "note_unreadable")?;
    if max_bytes.is_some_and(|max| bytes.len() > max) {
        return Err("note_limit");
    }
    let after = file.metadata().map_err(|_| "note_unreadable")?;
    if modified != after.modified().map_err(|_| "note_unreadable")?
        || bytes.len() as u64 != after.len()
    {
        return Err("note_changed");
    }
    Ok(note_content(
        relative.to_owned(),
        String::from_utf8(bytes).map_err(|_| "note_encoding")?,
        modified,
    ))
}

/// Read only public notes, with an allocation limit even if a file grows while read.
pub(crate) fn read_public_note(
    root: &Path,
    relative: &str,
    max_bytes: usize,
) -> Result<Option<NoteContent>, &'static str> {
    let Some(path) = public_note_path(root, relative)? else {
        return Ok(None);
    };
    read_snapshot(&path, relative, Some(max_bytes)).map(Some)
}

pub fn save_note(
    root: &Path,
    relative_path: &str,
    content: &str,
    expected_modified_at: Option<&str>,
) -> Result<NoteContent, String> {
    save_note_revised(root, relative_path, content, expected_modified_at, None)
}

pub fn save_note_revised(
    root: &Path,
    relative_path: &str,
    content: &str,
    expected_modified_at: Option<&str>,
    expected_revision: Option<&str>,
) -> Result<NoteContent, String> {
    const CONFLICT: &str = "CONFLICT: La note a changé depuis son ouverture.";
    if content.len() > MAX_NOTE_BYTES {
        return Err("Note trop volumineuse (limite : 10 Mo).".into());
    }
    let path = if expected_revision.is_some() {
        public_note_path(root, relative_path)
            .ok()
            .flatten()
            .ok_or(CONFLICT)?
    } else {
        resolve_note_path(root, relative_path)?
    };
    if let Some(expected) = expected_modified_at {
        let current = if path.exists() {
            Some(modified_at(&path)?)
        } else {
            None
        };
        if current.as_deref() != Some(expected) {
            return Err("CONFLICT: La note a été modifiée en dehors de LGO Sidian. Rechargez-la avant d'enregistrer.".into());
        }
    }
    let modified = atomic_write(&path, content, || {
        if let Some(revision) = expected_revision {
            let disk = read_public_note(root, relative_path, MAX_NOTE_BYTES)
                .ok()
                .flatten()
                .ok_or(CONFLICT)?;
            if disk.revision != revision {
                return Err(CONFLICT.into());
            }
        }
        Ok(())
    })?;
    Ok(note_content(
        relative_path.replace('\\', "/"),
        content.to_owned(),
        modified,
    ))
}

fn validate_title(title: &str) -> Result<String, String> {
    let t = title.trim();
    if t.is_empty() || t.len() > 120 {
        return Err("Le titre doit contenir entre 1 et 120 caractères.".into());
    }
    if t.chars()
        .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
        || t == "."
        || t == ".."
    {
        return Err("Le titre contient des caractères interdits.".into());
    }
    Ok(t.to_string())
}

pub fn create_note(root: &Path, folder: Option<&str>, title: &str) -> Result<NoteContent, String> {
    let title = validate_title(title)?;
    let root = fs::canonicalize(root).map_err(|e| format!("Vault inaccessible : {e}"))?;
    let folder = folder
        .filter(|part| !part.trim().is_empty())
        .unwrap_or_default();
    let dir = public_folder_path(&root, folder).map_err(String::from)?;
    let relative_dir = dir
        .strip_prefix(&root)
        .map_err(|_| "Dossier de destination invalide.")?;
    let body = format!("# {title}\n\n");
    let (mut tmp, modified) = stage_note(&dir, &body)?;
    for i in 1..=100 {
        let name = if i == 1 {
            format!("{title}.md")
        } else {
            format!("{title} ({i}).md")
        };
        let target = dir.join(&name);
        match tmp.persist_noclobber(&target) {
            Ok(()) => {
                return Ok(note_content(
                    display_path(&relative_dir.join(name)),
                    body,
                    modified,
                ));
            }
            Err(error) => {
                if error.error.kind() != std::io::ErrorKind::AlreadyExists {
                    // Windows can report access denied for an occupied directory.
                    if fs::symlink_metadata(&target).is_err() {
                        return Err(format!("Création atomique impossible : {}", error.error));
                    }
                }
                tmp = error.path;
            }
        }
    }
    Err("Tous les noms disponibles sont déjà utilisés. Aucun fichier n’a été remplacé.".into())
}

pub fn delete_note(root: &Path, relative_path: &str) -> Result<(), String> {
    let path = resolve_note_path(root, relative_path)?;
    if !path.is_file() {
        return Err("Note introuvable.".into());
    }
    trash::delete(&path).map_err(|e| format!("Suppression vers la Corbeille impossible : {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_in_existing_folder_never_clobbers_even_after_suffix_exhaustion() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Empty");
        fs::create_dir(&folder).unwrap();
        for i in 1..=100 {
            let name = if i == 1 {
                "Name.md".into()
            } else {
                format!("Name ({i}).md")
            };
            fs::write(folder.join(name), format!("original {i}")).unwrap();
        }
        assert!(create_note(root.path(), Some("Empty"), "Name").is_err());
        assert_eq!(
            fs::read_to_string(folder.join("Name (100).md")).unwrap(),
            "original 100"
        );
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 100);
        assert!(create_note(root.path(), Some("Missing"), "Name").is_err());
        assert_eq!(
            create_note(root.path(), Some(""), "Name")
                .unwrap()
                .relative_path,
            "Name.md"
        );
    }

    #[test]
    fn concurrent_note_creation_publishes_two_distinct_files() {
        let root = tempfile::tempdir().unwrap();
        let mut paths = std::thread::scope(|scope| {
            let first = scope.spawn(|| create_note(root.path(), None, "Note").unwrap());
            let second = scope.spawn(|| create_note(root.path(), None, "Note").unwrap());
            [
                first.join().unwrap().relative_path,
                second.join().unwrap().relative_path,
            ]
        });
        paths.sort();
        assert_eq!(paths, ["Note (2).md", "Note.md"]);
    }

    fn temp_root(tag: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("lgo-sidian-note-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn blocks_path_traversal() {
        let root = temp_root("traversal");
        assert!(resolve_note_path(&root, "../dehors.md").is_err());
        assert!(resolve_note_path(&root, "C:/Windows/test.md").is_err());
        assert!(resolve_note_path(&root, "note.txt").is_err());
        fs::create_dir_all(root.join("Sous")).unwrap();
        assert!(resolve_note_path(&root, "Sous/note.md").is_ok());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn create_save_read_and_conflict() {
        let root = temp_root("crud");
        let note = create_note(&root, None, "Première").unwrap();
        assert_eq!(note.content, "# Première\n\n");
        let stamp = note.modified_at.clone();

        let saved = save_note(&root, &note.relative_path, "# Modifiée\n", Some(&stamp)).unwrap();
        assert_eq!(
            read_note(&root, &saved.relative_path).unwrap().content,
            "# Modifiée\n"
        );

        // `modified_at` est tronqué à la milliseconde : deux écritures consécutives
        // peuvent retomber sur le même instant (observé sur les runners Windows CI).
        // Garantit que l'empreinte du fichier a bien bougé avant le test de conflit.
        let path = root.join(&saved.relative_path);
        for _ in 0..200 {
            if modified_at(&path).unwrap() != stamp {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
            fs::write(&path, saved.content.as_bytes()).unwrap();
        }
        assert_ne!(
            modified_at(&path).unwrap(),
            stamp,
            "l'empreinte temporelle du fichier ne bouge jamais sur ce système de fichiers"
        );

        assert!(
            save_note(&root, &note.relative_path, "# Conflit\n", Some(&stamp))
                .unwrap_err()
                .starts_with("CONFLICT:")
        );

        let second = create_note(&root, None, "Première").unwrap();
        assert_eq!(second.relative_path, "Première (2).md");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn create_note_returns_relative_path_with_noncanonical_root() {
        let base = std::env::temp_dir().join(format!("lgo-sidian-alias-{}", std::process::id()));
        let root = base.join("vault");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&root).unwrap();
        let alias = root.join("..").join("vault");

        let note = create_note(&alias, None, "Relative").unwrap();
        assert_eq!(note.relative_path, "Relative.md");
        assert!(root.join("Relative.md").is_file());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn validates_title() {
        assert!(validate_title("Note/Interdite").is_err());
        assert!(validate_title("..").is_err());
        assert_eq!(validate_title("  Ma note  ").unwrap(), "Ma note");
    }
}

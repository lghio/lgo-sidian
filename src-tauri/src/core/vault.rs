use std::path::{Path, PathBuf};
use std::{fs, io};
use walkdir::WalkDir;

use super::note::{format_modified_at, resolve_note_path};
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

pub(crate) fn is_public_component(name: &str) -> bool {
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.to_ascii_lowercase().ends_with(".tmp.md")
        && !name
            .chars()
            .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
        && !is_ignored_name(name)
}

pub(crate) fn is_public_note_name(name: &str) -> bool {
    name.len() > 3 && name.as_bytes()[name.len() - 3..].eq_ignore_ascii_case(b".md")
}

pub(crate) fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

pub(crate) fn normalize_public_note(relative: &str) -> Result<String, &'static str> {
    let normalized = relative.replace('\\', "/");
    let normalized = normalized.strip_prefix("./").unwrap_or(&normalized);
    if !normalized.split('/').all(is_public_component)
        || !is_public_note_name(normalized.rsplit('/').next().unwrap_or(""))
    {
        return Err("invalid_link_target");
    }
    Ok(normalized.into())
}

/// Resolve a listed note, rechecking every component immediately before I/O.
/// An absent leaf/ancestor is not an invalid path, but a symlink or junction is.
pub(crate) fn public_note_path(
    root: &Path,
    relative: &str,
) -> Result<Option<PathBuf>, &'static str> {
    let relative = normalize_public_note(relative)?;
    if !fs::symlink_metadata(root).is_ok_and(|meta| meta.is_dir() && !is_link(&meta)) {
        return Err("vault_unavailable");
    }
    let mut path = root.to_path_buf();
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("vault_unavailable"),
        };
        if is_link(&meta) {
            return Err("invalid_link_target");
        }
        if if parts.peek().is_some() {
            !meta.is_dir()
        } else {
            !meta.is_file()
        } {
            return Ok(None);
        }
    }
    let resolved = resolve_note_path(root, &relative).map_err(|_| "invalid_link_target")?;
    let (canonical_root, canonical_file) = fs::canonicalize(root)
        .and_then(|root| fs::canonicalize(resolved).map(|file| (root, file)))
        .map_err(|_| "note_unreadable")?;
    let actual = canonical_file
        .strip_prefix(canonical_root)
        .map_err(|_| "invalid_link_target")?;
    let actual = normalize_public_note(&display_path(actual))?;
    // Don't accept alternate file-system spellings (e.g. Windows short paths)
    // that would not be returned by the public note listing.
    if actual != relative && (!cfg!(windows) || actual.to_lowercase() != relative.to_lowercase()) {
        return Err("invalid_link_target");
    }
    Ok(Some(canonical_file))
}

fn public_entries(
    root: &Path,
) -> Result<impl Iterator<Item = walkdir::Result<walkdir::DirEntry>>, String> {
    if !fs::symlink_metadata(root).is_ok_and(|meta| meta.is_dir() && !is_link(&meta)) {
        return Err("Aucun vault ouvert.".into());
    }
    Ok(WalkDir::new(root)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            e.depth() == 0
                || (e.file_name().to_str().is_some_and(is_public_component)
                    && !e.file_type().is_symlink()
                    && (!cfg!(windows) || e.metadata().map_or(true, |meta| !is_link(&meta))))
        }))
}

/// Physical public folders, including empty folders. The root is `""`.
pub fn list_folders(root: &Path) -> Result<Vec<String>, String> {
    let mut folders = Vec::new();
    for entry in public_entries(root)? {
        let entry = entry.map_err(|e| format!("Erreur de parcours du vault : {e}"))?;
        if entry.file_type().is_dir() {
            let relative = entry.path().strip_prefix(root).map_err(|e| e.to_string())?;
            folders.push(display_path(relative));
        }
    }
    folders.sort_by_cached_key(|path| (path.to_lowercase(), path.clone()));
    Ok(folders)
}

#[derive(Debug)]
pub(crate) enum PublicFolderError {
    Invalid(&'static str),
    Missing,
    Unavailable(&'static str),
}

impl From<PublicFolderError> for String {
    fn from(error: PublicFolderError) -> Self {
        let detail = match error {
            PublicFolderError::Invalid(detail) | PublicFolderError::Unavailable(detail) => detail,
            PublicFolderError::Missing => "Dossier absent ou non autorisé.",
        };
        format!("MOVE_FOLDER: {detail}")
    }
}

fn folder_lookup_error(error: io::Error) -> PublicFolderError {
    match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => PublicFolderError::Missing,
        _ => PublicFolderError::Unavailable("Dossier inaccessible."),
    }
}

/// Validate spelling and each existing component before returning the physical directory.
pub(crate) fn public_folder_path(root: &Path, folder: &str) -> Result<PathBuf, PublicFolderError> {
    use PublicFolderError::{Invalid, Missing, Unavailable};

    let folder = folder.replace('\\', "/");
    let folder = folder.strip_prefix("./").unwrap_or(&folder);
    let mut path = root.to_path_buf();
    if !fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_dir() && !is_link(&meta)) {
        return Err(Unavailable("Vault inaccessible."));
    }
    if !folder.is_empty() {
        for component in folder.split('/') {
            if !is_public_component(component) {
                return Err(Invalid("Chemin de dossier invalide."));
            }
            path.push(component);
            let meta = fs::symlink_metadata(&path).map_err(folder_lookup_error)?;
            if is_link(&meta) {
                return Err(Invalid("Dossier absent ou non autorisé."));
            }
            if !meta.is_dir() {
                return Err(Missing);
            }
        }
    }
    let root = fs::canonicalize(root).map_err(|_| Unavailable("Vault inaccessible."))?;
    let path = fs::canonicalize(path).map_err(folder_lookup_error)?;
    let actual = display_path(
        path.strip_prefix(root)
            .map_err(|_| Invalid("Dossier hors vault."))?,
    );
    if actual != folder && (!cfg!(windows) || actual.to_lowercase() != folder.to_lowercase()) {
        return Err(Invalid("Alias de dossier non autorisé."));
    }
    Ok(path)
}

pub(crate) fn is_windows_device_name(name: &str) -> bool {
    // Win32 also reserves device stems with an extension, e.g. "NUL.txt".
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

/// Create exactly one physical directory, never replacing an existing entry.
/// `expected_root` is the published vault root; the shell holds the session lock.
pub fn create_folder(
    root: &Path,
    parent: &str,
    name: &str,
    expected_root: &str,
) -> Result<String, &'static str> {
    if expected_root.is_empty() {
        return Err("invalid_folder_request");
    }
    if expected_root != display_path(root) {
        return Err("VAULT_CHANGED");
    }
    if name.len() > 255
        || name.starts_with(['.', ' '])
        || !is_public_component(name)
        || is_windows_device_name(name)
    {
        return Err("invalid_folder_name");
    }
    if !parent.is_empty()
        && !parent
            .split(['/', '\\'])
            .all(|part| is_public_component(part) && !is_windows_device_name(part))
    {
        return Err("invalid_folder_parent");
    }
    let directory = public_folder_path(root, parent).map_err(|error| match error {
        PublicFolderError::Invalid(_) => "invalid_folder_parent",
        PublicFolderError::Missing => "folder_parent_not_found",
        PublicFolderError::Unavailable(_) => "folder_unavailable",
    })?;
    let root = fs::canonicalize(root).map_err(|_| "folder_unavailable")?;
    let destination = directory.join(name);
    let relative = destination
        .strip_prefix(root)
        .map(display_path)
        .map_err(|_| "invalid_folder_parent")?;
    // The syscall arbitrates collisions (including concurrent requests); do
    // not check for absence before creating or follow an existing destination.
    fs::create_dir(&destination).map_err(|error| match error.kind() {
        io::ErrorKind::AlreadyExists => "folder_exists",
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => "folder_parent_not_found",
        _ if fs::symlink_metadata(&destination).is_ok() => "folder_exists",
        _ => "folder_unavailable",
    })?;
    Ok(relative)
}

/// Liste récursivement les fichiers `.md` d'un vault, triés par chemin relatif.
pub fn list_notes(root: &Path) -> Result<Vec<NoteMeta>, String> {
    list_public_files(root, is_public_note_name)
}

pub fn list_attachments(root: &Path) -> Result<Vec<NoteMeta>, String> {
    list_public_files(root, |name| {
        super::attachments::attachment_mime(name).is_some()
    })
}

pub(crate) fn list_searchable_files(root: &Path) -> Result<Vec<NoteMeta>, String> {
    list_public_files(root, |name| {
        is_public_note_name(name) || super::attachments::attachment_mime(name).is_some()
    })
}

/// Native diagram file names (`.excalidraw`, `.drawio`), any case. The stricter
/// diagram path rules are applied by `diagrams` before reading or writing.
pub(crate) fn is_native_diagram_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".excalidraw") || lower.ends_with(".drawio")
}

/// Notes, attachments and native diagrams in one walk: every file a link can
/// point to. Also the watcher snapshot (native diagrams are never indexed).
pub(crate) fn list_linkable_files(root: &Path) -> Result<Vec<NoteMeta>, String> {
    list_public_files(root, |name| {
        is_public_note_name(name)
            || super::attachments::attachment_mime(name).is_some()
            || is_native_diagram_name(name)
    })
}

fn list_public_files(root: &Path, include: impl Fn(&str) -> bool) -> Result<Vec<NoteMeta>, String> {
    let mut files = Vec::new();
    for entry in public_entries(root)? {
        let entry = entry.map_err(|e| format!("Erreur de parcours du vault : {}", e))?;
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let Some(file_name) = entry.file_name().to_str().filter(|name| include(name)) else {
            continue;
        };
        let is_note = is_public_note_name(file_name);
        let rel = path
            .strip_prefix(root)
            .map_err(|e| format!("Chemin hors du vault : {}", e))?;
        let relative_path = display_path(rel);
        let name = if is_note {
            &file_name[..file_name.len() - 3]
        } else {
            file_name
        }
        .to_owned();
        let meta = entry
            .metadata()
            .map_err(|e| format!("Métadonnées indisponibles pour {} : {}", relative_path, e))?;
        let modified = meta.modified().map_err(|e| e.to_string())?;
        files.push(NoteMeta {
            relative_path,
            name,
            modified_at: if is_note {
                format_modified_at(modified)
            } else {
                chrono::DateTime::<chrono::Utc>::from(modified)
                    .to_rfc3339_opts(chrono::SecondsFormat::Nanos, true)
            },
            size_bytes: meta.len(),
        });
    }
    files.sort_by(|a, b| {
        a.relative_path
            .to_lowercase()
            .cmp(&b.relative_path.to_lowercase())
            .then_with(|| a.relative_path.cmp(&b.relative_path))
    });
    Ok(files)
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
    fn create_folder_returns_public_path_and_never_replaces_any_entry() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let expected = display_path(root);
        let create = |parent: &str, name: &str| create_folder(root, parent, name, &expected);

        assert_eq!(create("", "Projets & été"), Ok("Projets & été".into()));
        assert_eq!(
            create("Projets & été", "Vide"),
            Ok("Projets & été/Vide".into())
        );
        assert_eq!(
            create(r"Projets & été\Vide", "Enfant"),
            Ok("Projets & été/Vide/Enfant".into())
        );
        fs::write(root.join("Projets & été/Note.md"), b"ne pas toucher").unwrap();
        assert_eq!(create("", "Projets & été"), Err("folder_exists"));
        assert_eq!(create("Projets & été", "Note.md"), Err("folder_exists"));
        assert_eq!(
            fs::read(root.join("Projets & été/Note.md")).unwrap(),
            b"ne pas toucher"
        );
        assert_eq!(
            list_folders(root).unwrap(),
            [
                "",
                "Projets & été",
                "Projets & été/Vide",
                "Projets & été/Vide/Enfant"
            ]
        );
    }

    #[test]
    fn create_folder_validates_guard_names_and_existing_public_parent() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let expected = display_path(root);
        let create = |parent: &str, name: &str| create_folder(root, parent, name, &expected);
        fs::create_dir(root.join(".obsidian")).unwrap();
        fs::create_dir(root.join("staging.tmp.md")).unwrap();
        fs::write(root.join("File"), b"file").unwrap();

        assert_eq!(create_folder(root, "", "New", "old"), Err("VAULT_CHANGED"));
        assert_eq!(
            create_folder(root, "", "New", ""),
            Err("invalid_folder_request")
        );
        for name in [
            "",
            ".",
            "..",
            ".md",
            "a/b",
            r"a\b",
            "C:drive",
            "bad?",
            "bad\0",
            "bad\n",
            "tail.",
            "tail ",
            " lead",
            "tArGeT",
            "some.TMP.MD",
            ".git",
            "con.txt",
            "aUx",
            "PRN",
            "NUL .txt",
            "COM9",
            "lPt¹.ext",
            "CONIN$",
            "CONOUT$",
            "CLOCK$",
        ] {
            assert_eq!(create("", name), Err("invalid_folder_name"), "{name:?}");
        }
        assert_eq!(create("", &"é".repeat(128)), Err("invalid_folder_name"));
        for parent in [
            "../",
            "Missing/../Else",
            "./",
            "/File",
            "File/",
            "X//Y",
            "C:/",
            ".obsidian",
            "staging.tmp.md",
            "LPT2/Name",
        ] {
            assert_eq!(
                create(parent, "New"),
                Err("invalid_folder_parent"),
                "{parent:?}"
            );
        }
        for parent in ["Absent", "Absent/Nested", "File", "File/Child"] {
            assert_eq!(
                create(parent, "New"),
                Err("folder_parent_not_found"),
                "{parent:?}"
            );
        }
        assert_eq!(fs::read_dir(root).unwrap().count(), 3);
        assert_eq!(fs::read_dir(root.join(".obsidian")).unwrap().count(), 0);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn create_folder_rejects_linked_parents_and_does_not_replace_links() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as symlink_dir;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_dir;

        let fixture = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let expected = display_path(root);
        let outcome = symlink_dir(outside.path(), root.join("Linked"));
        if cfg!(windows)
            && outcome
                .as_ref()
                .is_err_and(|e| e.raw_os_error() == Some(1314))
        {
            return; // Windows test accounts may lack symlink privileges.
        }
        outcome.unwrap();
        assert_eq!(
            create_folder(root, "Linked", "New", &expected),
            Err("invalid_folder_parent")
        );
        assert_eq!(
            create_folder(root, "", "Linked", &expected),
            Err("folder_exists")
        );
        assert!(is_link(&fs::symlink_metadata(root.join("Linked")).unwrap()));
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn create_folder_supports_extended_windows_paths_and_returns_actual_parent_case() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(fixture.path()).unwrap();
        let components = ["A".repeat(100), "B".repeat(100), "C".repeat(100)];
        let relative = components.join("/");
        let parent = components
            .iter()
            .fold(root.clone(), |path, component| path.join(component));
        fs::create_dir_all(&parent).unwrap();
        let result = create_folder(
            &root,
            &relative.to_ascii_lowercase(),
            "Été",
            &display_path(&root),
        );
        assert_eq!(result, Ok(format!("{relative}/Été")));
        assert!(parent.join("Été").is_dir());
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
        fs::write(root.join("B.TMP.MD"), "temporary").unwrap();
        std::fs::write(root.join("readme.txt"), "ignore").unwrap();

        let notes = list_notes(&root).unwrap();
        let paths: Vec<&str> = notes.iter().map(|n| n.relative_path.as_str()).collect();
        assert_eq!(paths, vec!["B.md", "Sous dossier/A.md"]);
        assert_eq!(notes[0].name, "B");
        assert_eq!(notes[1].name, "A");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn list_notes_serializes_file_mtime_as_modified_at() {
        use std::time::{Duration, UNIX_EPOCH};

        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("Note.md");
        fs::write(&path, "# Note").unwrap();
        let modified = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();

        let notes = list_notes(root.path()).unwrap();
        let json = serde_json::to_value(&notes[0]).unwrap();
        assert_eq!(
            json["modifiedAt"],
            serde_json::json!(format_modified_at(modified))
        );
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
        let base =
            std::env::temp_dir().join(format!("lgo-sidian-root-guard-{}", std::process::id()));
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

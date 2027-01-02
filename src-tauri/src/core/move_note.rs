use std::{io, path::Path};

use serde::{Deserialize, Serialize};

use super::{
    attachments::attachment_mime,
    bookmarks::relocate_bookmark,
    file_styles::relocate_file_styles,
    indexes::VaultIndexes,
    links::{rewrite_file_links, rewrite_links, NoteCatalog},
    note::{read_public_note, read_snapshot, save_note_revised, MAX_NOTE_BYTES},
    types::NoteContent,
    vault::{
        display_path, is_link, is_native_diagram_name, is_public_component, is_public_note_name,
        is_windows_device_name, list_linkable_files, normalize_public_note, public_folder_path,
        public_note_path,
    },
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveRequest {
    pub relative_path: String,
    pub folder: String,
    pub expected_revision: String,
    /// New file name (with `.md`). Absent keeps the current name.
    #[serde(default)]
    pub name: Option<String>,
    /// Rewrite the links of other notes that point to the moved note.
    #[serde(default)]
    pub update_links: bool,
}

fn valid_note_name(name: &str) -> bool {
    name.len() <= 255
        && !name.starts_with(['.', ' '])
        && is_public_component(name)
        && is_public_note_name(name)
        && !is_windows_device_name(name)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedNote {
    pub note: NoteContent,
    /// None means the note moved, but the favorites file could not be updated.
    pub bookmarks: Option<Vec<String>>,
    /// Only when `update_links` was requested.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub links: Option<LinkUpdate>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkUpdate {
    /// Notes rewritten (new paths), each with an atomic, revision-checked write.
    pub updated: Vec<String>,
    /// Notes left unchanged because they changed meanwhile or could not be written.
    pub failed: Vec<String>,
}

/// Rewrite every note whose links resolved to `old` with the `before` catalog.
fn update_links(
    root: &Path,
    indexes: &mut VaultIndexes,
    before: &NoteCatalog,
    (old, new): (&str, &str),
    moved: &mut NoteContent,
) -> LinkUpdate {
    let mut result = LinkUpdate::default();
    let Ok(after) = NoteCatalog::build(root) else {
        return result;
    };
    for source_old in before.paths() {
        let source_new = if source_old == old {
            new
        } else {
            source_old.as_str()
        };
        let Ok(Some(current)) = read_public_note(root, source_new, MAX_NOTE_BYTES) else {
            continue;
        };
        let Some(content) = rewrite_links(
            before,
            &after,
            (source_old, source_new),
            (old, new),
            &current.content,
        ) else {
            continue;
        };
        match save_note_revised(root, source_new, &content, None, Some(&current.revision)) {
            Ok(saved) => {
                indexes.upsert(&saved);
                result.updated.push(saved.relative_path.clone());
                if source_new == new {
                    *moved = saved;
                }
            }
            Err(_) => result.failed.push(source_new.to_owned()),
        }
    }
    result
}

/// The shells call this with the vault's mutation/index lock held.
pub fn move_note(
    root: &Path,
    indexes: &mut VaultIndexes,
    request: MoveRequest,
) -> Result<MovedNote, String> {
    const CONFLICT: &str = "CONFLICT: La note source a changé ou n'existe plus.";
    let relative = normalize_public_note(&request.relative_path)
        .map_err(|_| "MOVE_INVALID: Seules les notes Markdown visibles sont acceptées.")?;
    let from = public_note_path(root, &relative)
        .map_err(|_| "MOVE_INVALID: Chemin de note non autorisé.")?
        .ok_or(CONFLICT)?;
    let folder = public_folder_path(root, &request.folder)?;
    let current_name = from
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("MOVE_INVALID: Nom de note invalide.")?
        .to_owned();
    let name = match request.name.as_deref() {
        None => current_name.clone(),
        Some(name) if valid_note_name(name) => name.to_owned(),
        Some(_) => {
            return Err("MOVE_NAME: Nom de note invalide (caractères interdits, nom réservé ou extension .md absente).".into())
        }
    };
    if from.parent() == Some(folder.as_path()) && name == current_name {
        return Err(if request.name.is_some() {
            "MOVE_SAME_NAME: La note porte déjà ce nom."
        } else {
            "MOVE_SAME_FOLDER: La note est déjà dans ce dossier."
        }
        .into());
    }
    let to = folder.join(&name);
    let canonical_root =
        std::fs::canonicalize(root).map_err(|_| "MOVE_FOLDER: Vault inaccessible.")?;
    let source = display_path(
        from.strip_prefix(&canonical_root)
            .map_err(|_| "MOVE_INVALID: Note hors du vault.")?,
    );
    let destination = display_path(
        to.strip_prefix(&canonical_root)
            .map_err(|_| "MOVE_FOLDER: Dossier hors du vault.")?,
    );
    let mut note = read_snapshot(&from, &source, Some(MAX_NOTE_BYTES)).map_err(|error| {
        if error == "note_limit" {
            "MOVE_LIMIT: La note dépasse 10 Mio."
        } else {
            CONFLICT
        }
    })?;
    if note.revision != request.expected_revision {
        return Err(CONFLICT.into());
    }
    note.relative_path = destination;
    let before = if request.update_links {
        Some(NoteCatalog::build(root).map_err(|_| "MOVE_FOLDER: Vault inaccessible.")?)
    } else {
        None
    };
    if let Err(error) = rename_no_replace(&from, &to) {
        if !cfg!(target_os = "linux")
            || !matches!(
                error.kind(),
                io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
            )
        {
            return Err(move_io_error(error, &to));
        }
        // Docker Desktop's Windows bind mounts can reject RENAME_NOREPLACE.
        // A hard link claims the destination without replacing a file; keep
        // the original in the system trash instead of permanently unlinking it.
        std::fs::hard_link(&from, &to).map_err(|error| move_io_error(error, &to))?;
        if trash::delete(&from).is_err() {
            indexes.upsert(&note);
            return Err("MOVE_PARTIAL: La destination a été créée, mais la source n'a pas pu être mise à la corbeille.".into());
        }
    }
    indexes.remove(&source);
    indexes.upsert(&note);
    let bookmarks = relocate_bookmark(root, &source, &note.relative_path).ok();
    let _ = relocate_file_styles(root, &source, &note.relative_path);
    let destination = note.relative_path.clone();
    let links = before
        .map(|before| update_links(root, indexes, &before, (&source, &destination), &mut note));
    Ok(MovedNote {
        note,
        bookmarks,
        links,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameFolderRequest {
    /// Vault-relative folder to rename (never the root).
    pub folder: String,
    /// New folder name, a single path component.
    pub name: String,
    /// Rewrite the links of other notes that point to notes inside the folder.
    #[serde(default)]
    pub update_links: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamedFolder {
    pub folder: String,
    /// Old and new paths of every note moved with the folder.
    pub notes: Vec<(String, String)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub links: Option<LinkUpdate>,
}

/// Obsidian-like folder rename: one no-clobber rename, then the index, favorites and
/// (on request) the links to the contained notes follow. The shells hold the vault lock.
pub fn rename_folder(
    root: &Path,
    indexes: &mut VaultIndexes,
    request: RenameFolderRequest,
) -> Result<RenamedFolder, String> {
    let name = request.name.trim();
    if !(name.len() <= 255
        && !name.starts_with(['.', ' '])
        && is_public_component(name)
        && !is_windows_device_name(name))
    {
        return Err(
            "MOVE_NAME: Nom de dossier invalide (caractères interdits ou nom réservé).".into(),
        );
    }
    let canonical_root =
        std::fs::canonicalize(root).map_err(|_| "MOVE_FOLDER: Vault inaccessible.")?;
    let from = public_folder_path(root, &request.folder)?;
    if from == canonical_root {
        return Err("MOVE_INVALID: La racine du vault ne peut pas être renommée.".into());
    }
    let to = from.with_file_name(name);
    if to == from {
        return Err("MOVE_SAME_NAME: Le dossier porte déjà ce nom.".into());
    }
    let relative = |path: &Path| {
        path.strip_prefix(&canonical_root)
            .map(display_path)
            .map_err(|_| "MOVE_INVALID: Dossier hors du vault.".to_owned())
    };
    let (old_prefix, new_prefix) = (relative(&from)?, relative(&to)?);
    let before = NoteCatalog::build(root).map_err(|_| "MOVE_FOLDER: Vault inaccessible.")?;
    let inside = format!("{old_prefix}/");
    let renamed = |path: &str| {
        path.strip_prefix(&inside)
            .map(|rest| format!("{new_prefix}/{rest}"))
    };
    let notes: Vec<(String, String)> = before
        .paths()
        .iter()
        .filter_map(|old| renamed(old).map(|new| (old.clone(), new)))
        .collect();
    if let Err(error) = rename_no_replace(&from, &to) {
        let fallback = cfg!(target_os = "linux")
            && matches!(
                error.kind(),
                io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
            );
        // Docker Desktop's Windows bind mounts can reject RENAME_NOREPLACE; a plain
        // rename would replace an empty directory, so the target must not exist.
        if !fallback || std::fs::symlink_metadata(&to).is_ok() {
            return Err(move_io_error(error, &to));
        }
        std::fs::rename(&from, &to).map_err(|error| move_io_error(error, &to))?;
    }
    for (old, new) in &notes {
        indexes.remove(old);
        if let Ok(Some(note)) = read_public_note(root, new, MAX_NOTE_BYTES) {
            indexes.upsert(&note);
        }
        let _ = relocate_bookmark(root, old, new);
    }
    let _ = relocate_file_styles(root, &old_prefix, &new_prefix);
    let links = request
        .update_links
        .then(|| update_folder_links(root, indexes, &before, &notes));
    Ok(RenamedFolder {
        folder: new_prefix,
        notes,
        links,
    })
}

/// Rewrites, in one revision-checked write per source, every link that resolved
/// (with the `before` catalog) to one of the moved notes.
fn update_folder_links(
    root: &Path,
    indexes: &mut VaultIndexes,
    before: &NoteCatalog,
    moved: &[(String, String)],
) -> LinkUpdate {
    let mut result = LinkUpdate::default();
    let Ok(after) = NoteCatalog::build(root) else {
        return result;
    };
    let targets: std::collections::HashMap<&str, &str> = moved
        .iter()
        .map(|(old, new)| (old.as_str(), new.as_str()))
        .collect();
    for source_old in before.paths() {
        let source_new = targets
            .get(source_old.as_str())
            .copied()
            .unwrap_or(source_old.as_str());
        let Ok(Some(current)) = read_public_note(root, source_new, MAX_NOTE_BYTES) else {
            continue;
        };
        let hit: std::collections::BTreeSet<&str> = before
            .resolved_links(source_old, &current.content)
            .filter_map(|link| targets.get_key_value(link.target).map(|(old, _)| *old))
            .collect();
        let mut content = None;
        for old in hit {
            let text = content.as_deref().unwrap_or(current.content.as_str());
            if let Some(next) = rewrite_links(
                before,
                &after,
                (source_old, source_new),
                (old, targets[old]),
                text,
            ) {
                content = Some(next);
            }
        }
        let Some(content) = content else { continue };
        match save_note_revised(root, source_new, &content, None, Some(&current.revision)) {
            Ok(saved) => {
                indexes.upsert(&saved);
                result.updated.push(saved.relative_path);
            }
            Err(_) => result.failed.push(source_new.to_owned()),
        }
    }
    result
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameAttachmentRequest {
    /// Vault-relative attachment (image or PDF) or native diagram (`.excalidraw`, `.drawio`).
    pub relative_path: String,
    /// New file name with a supported attachment extension (a native diagram
    /// keeps its own extension), same folder.
    pub name: String,
    /// Rewrite the links and embeds of notes that point to the file.
    #[serde(default)]
    pub update_links: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamedAttachment {
    pub relative_path: String,
    /// Sibling exports renamed with a native `X.excalidraw` (`X.excalidraw.svg|png`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub companions: Vec<LinkMove>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub links: Option<LinkUpdate>,
}

/// Files renamed by `rename_attachment`: attachments and native diagrams.
fn renamable_file(name: &str) -> bool {
    attachment_mime(name).is_some() || is_native_diagram_name(name)
}

/// A native diagram keeps its format: `.excalidraw` → `.excalidraw`, `.drawio` → `.drawio`.
fn same_diagram_format(current: &str, name: &str) -> bool {
    let extension = |file: &str| {
        file.rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
    };
    !is_native_diagram_name(current) && !is_native_diagram_name(name)
        || extension(current) == extension(name)
}

/// Obsidian-like attachment rename in place (no clobber). The shells hold the vault lock.
pub fn rename_attachment(
    root: &Path,
    indexes: &mut VaultIndexes,
    request: RenameAttachmentRequest,
) -> Result<RenamedAttachment, String> {
    const MISSING: &str = "CONFLICT: Le fichier n'existe plus.";
    let name = request.name.trim();
    if !(name.len() <= 255
        && !name.starts_with(['.', ' '])
        && is_public_component(name)
        && !is_windows_device_name(name)
        && renamable_file(name))
    {
        return Err("MOVE_NAME: Nom de fichier invalide (caractères interdits, nom réservé ou extension non prise en charge).".into());
    }
    let relative = request.relative_path.replace('\\', "/");
    if relative.len() > 4096
        || !relative.split('/').all(is_public_component)
        || !renamable_file(&relative)
    {
        return Err("MOVE_INVALID: Pièce jointe invalide.".into());
    }
    let (parent, current) = relative.rsplit_once('/').unwrap_or(("", relative.as_str()));
    if name == current {
        return Err("MOVE_SAME_NAME: Le fichier porte déjà ce nom.".into());
    }
    if !same_diagram_format(current, name) {
        return Err("MOVE_NAME: Un diagramme garde son extension (.excalidraw ou .drawio).".into());
    }
    let directory = public_folder_path(root, parent)?;
    let from = directory.join(current);
    match std::fs::symlink_metadata(&from) {
        Ok(meta) if meta.is_file() && !is_link(&meta) => {}
        _ => return Err(MISSING.into()),
    }
    let files = |root: &Path| {
        list_link_files(root)
            .map(|files| {
                NoteCatalog::from_sorted_paths(files.into_iter().map(|f| f.relative_path).collect())
            })
            .map_err(|_| "MOVE_FOLDER: Vault inaccessible.".to_owned())
    };
    let before = files(root)?;
    let old = before.path(&relative).ok_or(MISSING)?.to_owned();
    let to = directory.join(name);
    if let Err(error) = rename_no_replace(&from, &to) {
        let fallback = cfg!(target_os = "linux")
            && matches!(
                error.kind(),
                io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
            );
        // Same Docker Desktop bind-mount fallback as `rename_folder`.
        let case_only = name.eq_ignore_ascii_case(current);
        if !fallback || (!case_only && std::fs::symlink_metadata(&to).is_ok()) {
            return Err(move_io_error(error, &to));
        }
        std::fs::rename(&from, &to).map_err(|error| move_io_error(error, &to))?;
    }
    let join = |file: &str| {
        if parent.is_empty() {
            file.to_owned()
        } else {
            format!("{parent}/{file}")
        }
    };
    let new = join(name);
    let mut moves = vec![(old.clone(), new.clone())];
    // A native Excalidraw file carries its exports along, unless an Obsidian
    // note `X.excalidraw.md` (which owns the same export names) exists too.
    let owned_by_note =
        |file: &str| std::fs::symlink_metadata(directory.join(format!("{file}.md"))).is_ok();
    let mut companions = Vec::new();
    if current.to_ascii_lowercase().ends_with(".excalidraw")
        && !owned_by_note(current)
        && !owned_by_note(name)
    {
        for extension in ["svg", "png"] {
            let Some(export) = before
                .path(&join(&format!("{current}.{extension}")))
                .map(str::to_owned)
            else {
                continue;
            };
            let export_name = export.rsplit('/').next().unwrap_or(&export).to_owned();
            let target_name = format!("{name}.{extension}");
            let (source, target) = (directory.join(&export_name), directory.join(&target_name));
            match std::fs::symlink_metadata(&source) {
                Ok(meta) if meta.is_file() && !is_link(&meta) => {}
                _ => continue,
            }
            // Never replace an existing file: the export then keeps its old name.
            if rename_no_replace(&source, &target).is_ok() {
                companions.push(LinkMove {
                    from: export.clone(),
                    to: join(&target_name),
                });
                moves.push((export, join(&target_name)));
            }
        }
    }
    let after_files = list_link_files(root).unwrap_or_default();
    for (old, new) in &moves {
        let _ = relocate_file_styles(root, old, new);
        if attachment_mime(old).is_some() {
            indexes.remove_search_entry(old);
            if let Some(meta) = after_files.iter().find(|file| &file.relative_path == new) {
                let _ = indexes.upsert_attachment(meta);
            }
        }
    }
    let links = request.update_links.then(|| {
        let mut result = LinkUpdate::default();
        let after = NoteCatalog::from_sorted_paths(
            after_files
                .iter()
                .map(|f| f.relative_path.clone())
                .collect(),
        );
        let Ok(notes) = NoteCatalog::build(root) else {
            return result;
        };
        for source in notes.paths() {
            let Ok(Some(current)) = read_public_note(root, source, MAX_NOTE_BYTES) else {
                continue;
            };
            let mut content: Option<String> = None;
            for (old, new) in &moves {
                let text = content.as_deref().unwrap_or(current.content.as_str());
                if let Some(next) = rewrite_file_links(&before, &after, source, (old, new), text) {
                    content = Some(next);
                }
            }
            let Some(content) = content else {
                continue;
            };
            match save_note_revised(root, source, &content, None, Some(&current.revision)) {
                Ok(saved) => {
                    indexes.upsert(&saved);
                    result.updated.push(saved.relative_path);
                }
                Err(_) => result.failed.push(source.clone()),
            }
        }
        result
    });
    Ok(RenamedAttachment {
        relative_path: new,
        companions,
        links,
    })
}

/// Move a supported image to an existing physical vault folder without changing its name.
/// The shells hold the vault mutation lock; Markdown references are updated separately.
pub fn move_image(
    root: &Path,
    indexes: &mut VaultIndexes,
    request: MoveImageRequest,
) -> Result<MovedImage, String> {
    const MISSING: &str = "CONFLICT: Le fichier image n'existe plus.";
    let relative = request.relative_path.replace('\\', "/");
    if relative.len() > 4096
        || !relative.split('/').all(is_public_component)
        || !attachment_mime(&relative).is_some_and(|mime| mime.starts_with("image/"))
    {
        return Err("MOVE_INVALID: Pièce jointe invalide.".into());
    }
    let (parent, name) = relative.rsplit_once('/').unwrap_or(("", relative.as_str()));
    let source_folder = public_folder_path(root, parent)?;
    let from = source_folder.join(name);
    match std::fs::symlink_metadata(&from) {
        Ok(meta) if meta.is_file() && !is_link(&meta) => {}
        _ => return Err(MISSING.into()),
    }

    let before =
        list_link_files(root).map_err(|_| "MOVE_FOLDER: Vault inaccessible.".to_owned())?;
    let old = before
        .iter()
        .find(|file| file.relative_path == relative)
        .ok_or(MISSING)?
        .relative_path
        .clone();
    let folder = public_folder_path(root, &request.folder)?;
    if folder == source_folder {
        return Err("MOVE_SAME_FOLDER: La pièce jointe est déjà dans ce dossier.".into());
    }
    let to = folder.join(name);
    if let Err(error) = rename_no_replace(&from, &to) {
        if !cfg!(target_os = "linux")
            || !matches!(
                error.kind(),
                io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
            )
        {
            return Err(move_io_error(error, &to));
        }
        // Docker Desktop bind mounts may reject RENAME_NOREPLACE. A hard link
        // still claims the destination atomically; the source then goes to Trash.
        std::fs::hard_link(&from, &to).map_err(|error| move_io_error(error, &to))?;
        if trash::delete(&from).is_err() {
            return Err("MOVE_PARTIAL: La destination a été créée, mais la source n'a pas pu être mise à la corbeille.".into());
        }
    }

    let canonical_root =
        std::fs::canonicalize(root).map_err(|_| "MOVE_FOLDER: Vault inaccessible.")?;
    let new = display_path(
        to.strip_prefix(&canonical_root)
            .map_err(|_| "MOVE_FOLDER: Dossier hors du vault.")?,
    );
    let after = list_link_files(root).unwrap_or_default();
    indexes.remove_search_entry(&old);
    if let Some(meta) = after.iter().find(|file| file.relative_path == new) {
        let _ = indexes.upsert_attachment(meta);
    }
    let _ = relocate_file_styles(root, &old, &new);
    Ok(MovedImage { relative_path: new })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveImageRequest {
    /// Vault-relative supported image path.
    pub relative_path: String,
    /// Existing physical vault folder (`""` is the root).
    pub folder: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedImage {
    pub relative_path: String,
}

/// Attachments and native diagrams (no notes): the file catalog of link rewrites.
fn list_link_files(root: &Path) -> Result<Vec<crate::core::types::NoteMeta>, String> {
    let mut files = list_linkable_files(root)?;
    files.retain(|file| !is_public_note_name(&file.relative_path));
    Ok(files)
}

/// One completed move (note, note inside a renamed folder, or attachment).
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkMove {
    pub from: String,
    pub to: String,
}

/// Obsidian-like deferred link update: the shells first move the file without
/// `update_links`, then ask for this rewrite in the background.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkUpdateRequest {
    pub moves: Vec<LinkMove>,
    /// `true` when the moved files are attachments (images, PDF) or native diagrams, not notes.
    #[serde(default)]
    pub attachment: bool,
}

pub const MAX_LINK_MOVES: usize = 10_000;

/// Rewrites computed without the vault lock; each one is applied only if the
/// note still has the revision it was read with.
#[derive(Debug, Default)]
pub struct LinkUpdatePlan {
    writes: Vec<(String, String, String)>,
}

fn link_sort(paths: &mut [String]) {
    paths.sort_by(|a, b| {
        a.to_lowercase()
            .cmp(&b.to_lowercase())
            .then_with(|| a.cmp(b))
    });
}

/// A note can only link to `path` if it mentions its file stem, possibly percent-encoded.
fn stem_of(path: &str, attachment: bool) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let stem = if attachment {
        name
    } else {
        name.get(..name.len().saturating_sub(3)).unwrap_or(name)
    };
    stem.to_lowercase()
}

/// Reads candidate notes and computes their new content. No index access, no
/// lock needed: the writes are revision-checked by [`apply_link_updates`].
pub fn plan_link_updates(
    root: &Path,
    request: &LinkUpdateRequest,
) -> Result<LinkUpdatePlan, String> {
    if request.moves.len() > MAX_LINK_MOVES {
        return Err("LINKS_LIMIT: Trop de fichiers déplacés.".into());
    }
    let notes = NoteCatalog::build(root).map_err(|_| "MOVE_FOLDER: Vault inaccessible.")?;
    let (before, after) = if request.attachment {
        let files: Vec<String> = list_link_files(root)
            .map_err(|_| "MOVE_FOLDER: Vault inaccessible.")?
            .into_iter()
            .map(|file| file.relative_path)
            .collect();
        (files.clone(), files)
    } else {
        (notes.paths().to_vec(), notes.paths().to_vec())
    };
    let after_catalog = NoteCatalog::from_sorted_paths(after);
    // Only moves whose destination exists; the `before` catalog swaps them back.
    let moves: Vec<(String, String)> = request
        .moves
        .iter()
        .filter_map(|m| {
            let to = after_catalog.path(&m.to)?.to_owned();
            let from = m.from.replace('\\', "/");
            (from != to && !from.is_empty() && from.len() <= 4096).then_some((from, to))
        })
        .collect();
    if moves.is_empty() {
        return Ok(LinkUpdatePlan::default());
    }
    let back: std::collections::HashMap<&str, &str> = moves
        .iter()
        .map(|(from, to)| (to.as_str(), from.as_str()))
        .collect();
    let mut before_paths: Vec<String> = before
        .into_iter()
        .map(|path| {
            back.get(path.as_str())
                .map_or(path, |from| (*from).to_owned())
        })
        .collect();
    link_sort(&mut before_paths);
    let before_catalog = NoteCatalog::from_sorted_paths(before_paths);
    let stems: Vec<String> = moves
        .iter()
        .map(|(from, _)| stem_of(from, request.attachment))
        .collect();
    let mut plan = LinkUpdatePlan::default();
    for source_new in notes.paths() {
        let Ok(Some(current)) = read_public_note(root, source_new, MAX_NOTE_BYTES) else {
            continue;
        };
        let folded = current.content.to_lowercase();
        let encoded = folded.contains('%');
        let source_old = if request.attachment {
            source_new.as_str()
        } else {
            back.get(source_new.as_str())
                .copied()
                .unwrap_or(source_new.as_str())
        };
        // A single moved note also needs its own relative links rebased.
        let relocated = moves.len() == 1 && source_old != source_new.as_str();
        let mut content: Option<String> = None;
        for ((old, new), stem) in moves.iter().zip(&stems) {
            if !relocated && !encoded && !folded.contains(stem.as_str()) {
                continue;
            }
            let text = content.as_deref().unwrap_or(current.content.as_str());
            let next = if request.attachment {
                rewrite_file_links(
                    &before_catalog,
                    &after_catalog,
                    source_new,
                    (old, new),
                    text,
                )
            } else {
                rewrite_links(
                    &before_catalog,
                    &after_catalog,
                    (source_old, source_new),
                    (old, new),
                    text,
                )
            };
            if next.is_some() {
                content = next;
            }
        }
        if let Some(content) = content {
            plan.writes
                .push((source_new.clone(), current.revision, content));
        }
    }
    Ok(plan)
}

/// Applies a plan under the vault lock; a note edited meanwhile is reported as failed.
pub fn apply_link_updates(
    root: &Path,
    indexes: &mut VaultIndexes,
    plan: LinkUpdatePlan,
) -> LinkUpdate {
    let mut result = LinkUpdate::default();
    for (path, revision, content) in plan.writes {
        match save_note_revised(root, &path, &content, None, Some(&revision)) {
            Ok(saved) => {
                indexes.upsert(&saved);
                result.updated.push(saved.relative_path);
            }
            Err(_) => result.failed.push(path),
        }
    }
    result
}

fn move_io_error(error: io::Error, to: &Path) -> String {
    if error.kind() == io::ErrorKind::AlreadyExists || std::fs::symlink_metadata(to).is_ok() {
        "MOVE_EXISTS: Un fichier ou dossier occupe déjà ce chemin.".into()
    } else if error.kind() == io::ErrorKind::NotFound {
        "CONFLICT: La note ou le dossier a disparu pendant le déplacement.".into()
    } else {
        format!("MOVE_FAILED: Déplacement impossible : {error}")
    }
}

#[cfg(windows)]
fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let from: Vec<_> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: canonicalized paths with NUL-terminated UTF-16 buffers.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: NUL-terminated paths and the documented renameat2 arguments.
    let result = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn rename_no_replace(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(all(test, any(windows, target_os = "linux")))]
mod tests {
    use super::*;
    use crate::core::{
        bookmarks::toggle_bookmark,
        note::{read_note, save_note_revised},
        vault::list_folders,
    };
    use std::{fs, sync::Barrier, thread};

    fn request(note: &NoteContent, folder: &str) -> MoveRequest {
        MoveRequest {
            relative_path: note.relative_path.clone(),
            expected_revision: note.revision.clone(),
            folder: folder.into(),
            name: None,
            update_links: false,
        }
    }

    #[test]
    fn rename_rewrites_links_like_obsidian() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir_all(root.join("Projets/Sous")).unwrap();
        fs::create_dir(root.join("Autre")).unwrap();
        fs::write(
            root.join("Projets/Plan.md"),
            "Voir [[Plan#Haut]] et [[#Local]].\n",
        )
        .unwrap();
        fs::write(root.join("Autre/Plan B.md"), "homonyme").unwrap();
        fs::write(
            root.join("Projets/Liens.md"),
            concat!(
                "---\r\nup: \"[[Plan]]\"\r\n---\r\n",
                "[[Plan]] [[Plan|alias]] ![[Plan#Sec]] [[Projets/Plan.md]] [[./Plan]]\r\n",
                "`[[Plan]]` \\[[Plan]] [[Autre/Plan]]\r\n",
                "[md](Plan.md#t) [deux](./Plan.md) [ext](http://x/Plan.md)\r\n",
                "```\r\n[[Plan]]\r\n```\r\n"
            ),
        )
        .unwrap();
        fs::write(
            root.join("Projets/Sous/Loin.md"),
            "[up](../Plan.md) [[Plan]]",
        )
        .unwrap();
        fs::write(root.join("Racine.md"), "[[Projets/Plan]] [[Plan]]").unwrap();
        let before = read_note(root, "Projets/Plan.md").unwrap();
        let mut indexes = VaultIndexes::default();
        let moved = move_note(
            root,
            &mut indexes,
            MoveRequest {
                name: Some("Plan B.md".into()),
                update_links: true,
                ..request(&before, "Projets")
            },
        )
        .unwrap();
        let links = moved.links.unwrap();
        assert!(links.failed.is_empty());
        let read = |path: &str| fs::read_to_string(root.join(path)).unwrap();
        assert_eq!(
            read("Projets/Liens.md"),
            concat!(
                "---\r\nup: \"[[Plan]]\"\r\n---\r\n",
                "[[Plan B]] [[Plan B|alias]] ![[Plan B#Sec]] [[Projets/Plan B.md]] [[./Plan B]]\r\n",
                "`[[Plan]]` \\[[Plan]] [[Autre/Plan]]\r\n",
                "[md](Plan%20B.md#t) [deux](./Plan%20B.md) [ext](http://x/Plan.md)\r\n",
                "```\r\n[[Plan]]\r\n```\r\n"
            )
        );
        // A bare name that would now resolve elsewhere gets the vault path.
        assert_eq!(
            read("Projets/Sous/Loin.md"),
            "[up](../Plan%20B.md) [[Projets/Plan B]]"
        );
        assert_eq!(read("Racine.md"), "[[Projets/Plan B]] [[Projets/Plan B]]");
        assert_eq!(read("Autre/Plan B.md"), "homonyme");
        assert_eq!(
            read("Projets/Plan B.md"),
            "Voir [[Plan B#Haut]] et [[#Local]].\n"
        );
        assert_eq!(moved.note.content, "Voir [[Plan B#Haut]] et [[#Local]].\n");
        let mut updated = links.updated;
        updated.sort();
        assert_eq!(
            updated,
            [
                "Projets/Liens.md",
                "Projets/Plan B.md",
                "Projets/Sous/Loin.md",
                "Racine.md"
            ]
        );
    }

    #[test]
    fn deferred_link_update_rebases_links_of_note_moved_elsewhere() {
        let setup = |root: &Path| {
            fs::create_dir_all(root.join("A/B")).unwrap();
            fs::create_dir(root.join("C")).unwrap();
            fs::write(
                root.join("A/Note.md"),
                "[s](B/Sib.md) [[Sib]] ![i](img.png)",
            )
            .unwrap();
            fs::write(root.join("A/B/Sib.md"), "[n](../Note.md)").unwrap();
            fs::write(root.join("A/img.png"), b"png").unwrap();
        };
        let paths = ["C/Note.md", "A/B/Sib.md"];
        let inline = tempfile::tempdir().unwrap();
        setup(inline.path());
        let note = read_note(inline.path(), "A/Note.md").unwrap();
        let mut indexes = VaultIndexes::default();
        move_note(
            inline.path(),
            &mut indexes,
            MoveRequest {
                update_links: true,
                ..request(&note, "C")
            },
        )
        .unwrap();

        let deferred = tempfile::tempdir().unwrap();
        let root = deferred.path();
        setup(root);
        let note = read_note(root, "A/Note.md").unwrap();
        move_note(root, &mut indexes, request(&note, "C")).unwrap();
        let update = LinkUpdateRequest {
            moves: vec![LinkMove {
                from: "A/Note.md".into(),
                to: "C/Note.md".into(),
            }],
            attachment: false,
        };
        apply_link_updates(
            root,
            &mut indexes,
            plan_link_updates(root, &update).unwrap(),
        );
        for path in paths {
            assert_eq!(
                fs::read_to_string(root.join(path)).unwrap(),
                fs::read_to_string(inline.path().join(path)).unwrap(),
                "{path}"
            );
        }
        assert_eq!(
            fs::read_to_string(root.join("A/B/Sib.md")).unwrap(),
            "[n](../../C/Note.md)"
        );
    }

    #[test]
    fn deferred_link_update_matches_inline_rewrite() {
        let setup = |root: &Path| {
            fs::create_dir_all(root.join("Projets/Sous")).unwrap();
            fs::create_dir(root.join("Autre")).unwrap();
            fs::write(root.join("Projets/Plan.md"), "Voir [[Plan#Haut]].\n").unwrap();
            fs::write(root.join("Autre/Plan B.md"), "homonyme").unwrap();
            fs::write(
                root.join("Projets/Liens.md"),
                "[[Plan|a]] [md](Plan.md#t) `[[Plan]]`",
            )
            .unwrap();
            fs::write(
                root.join("Projets/Sous/Loin.md"),
                "[up](../Plan.md) [[Plan]]",
            )
            .unwrap();
            fs::write(root.join("Racine.md"), "[[Projets/Plan]] [[plan]]").unwrap();
            fs::write(root.join("Neutre.md"), "rien %20 ici").unwrap();
        };
        let read_all = |root: &Path| {
            [
                "Projets/Plan B.md",
                "Projets/Liens.md",
                "Projets/Sous/Loin.md",
                "Racine.md",
                "Neutre.md",
            ]
            .map(|path| fs::read_to_string(root.join(path)).unwrap())
        };
        let inline = tempfile::tempdir().unwrap();
        setup(inline.path());
        let note = read_note(inline.path(), "Projets/Plan.md").unwrap();
        let mut indexes = VaultIndexes::default();
        move_note(
            inline.path(),
            &mut indexes,
            MoveRequest {
                name: Some("Plan B.md".into()),
                update_links: true,
                ..request(&note, "Projets")
            },
        )
        .unwrap();

        let deferred = tempfile::tempdir().unwrap();
        let root = deferred.path();
        setup(root);
        let note = read_note(root, "Projets/Plan.md").unwrap();
        let moved = move_note(
            root,
            &mut indexes,
            MoveRequest {
                name: Some("Plan B.md".into()),
                ..request(&note, "Projets")
            },
        )
        .unwrap();
        assert!(moved.links.is_none());
        let update = LinkUpdateRequest {
            moves: vec![LinkMove {
                from: "Projets/Plan.md".into(),
                to: "Projets/Plan B.md".into(),
            }],
            attachment: false,
        };
        let plan = plan_link_updates(root, &update).unwrap();
        let links = apply_link_updates(root, &mut indexes, plan);
        assert!(links.failed.is_empty());
        assert_eq!(links.updated.len(), 4);
        assert_eq!(read_all(root), read_all(inline.path()));
        assert_eq!(read_all(root)[4], "rien %20 ici");
    }

    #[test]
    fn deferred_link_update_skips_notes_edited_meanwhile() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::write(root.join("A.md"), "x").unwrap();
        fs::write(root.join("Source.md"), "[[A]]").unwrap();
        let note = read_note(root, "A.md").unwrap();
        let mut indexes = VaultIndexes::default();
        move_note(
            root,
            &mut indexes,
            MoveRequest {
                name: Some("B.md".into()),
                ..request(&note, "")
            },
        )
        .unwrap();
        let update = LinkUpdateRequest {
            moves: vec![LinkMove {
                from: "A.md".into(),
                to: "B.md".into(),
            }],
            attachment: false,
        };
        let plan = plan_link_updates(root, &update).unwrap();
        thread::sleep(std::time::Duration::from_millis(20));
        fs::write(root.join("Source.md"), "[[A]] modifié").unwrap();
        let links = apply_link_updates(root, &mut indexes, plan);
        assert_eq!(links.failed, ["Source.md"]);
        assert_eq!(
            fs::read_to_string(root.join("Source.md")).unwrap(),
            "[[A]] modifié"
        );
        // Unknown destination: nothing to do.
        let none = LinkUpdateRequest {
            moves: vec![LinkMove {
                from: "A.md".into(),
                to: "Absent.md".into(),
            }],
            attachment: false,
        };
        assert!(plan_link_updates(root, &none).unwrap().writes.is_empty());
    }

    #[test]
    fn deferred_link_update_for_attachments() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::write(root.join("new image.png"), [0x89, b'P', b'N', b'G']).unwrap();
        fs::write(root.join("Note.md"), "![[old.png]] ![i](old.png) [[Autre]]").unwrap();
        let update = LinkUpdateRequest {
            moves: vec![LinkMove {
                from: "old.png".into(),
                to: "new image.png".into(),
            }],
            attachment: true,
        };
        let mut indexes = VaultIndexes::default();
        let links = apply_link_updates(
            root,
            &mut indexes,
            plan_link_updates(root, &update).unwrap(),
        );
        assert_eq!(links.updated, ["Note.md"]);
        assert_eq!(
            fs::read_to_string(root.join("Note.md")).unwrap(),
            "![[new image.png]] ![i](new%20image.png) [[Autre]]"
        );
    }

    #[test]
    fn renames_in_place_without_replacing_and_validates_name() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Dossier")).unwrap();
        fs::write(root.join("Dossier/Note.md"), "source").unwrap();
        fs::write(root.join("Dossier/Prise.md"), "autre").unwrap();
        let before = read_note(root, "Dossier/Note.md").unwrap();
        toggle_bookmark(root, &before.relative_path).unwrap();
        let mut indexes = VaultIndexes::default();
        let rename = |note: &NoteContent, name: &str| MoveRequest {
            name: Some(name.into()),
            ..request(note, "Dossier")
        };
        for (name, expected) in [
            ("Prise.md", "MOVE_EXISTS:"),
            ("Note.md", "MOVE_SAME_NAME:"),
            ("Sans extension", "MOVE_NAME:"),
            ("a/b.md", "MOVE_NAME:"),
            ("CON.md", "MOVE_NAME:"),
            (".cache.md", "MOVE_NAME:"),
            ("x.tmp.md", "MOVE_NAME:"),
        ] {
            assert!(
                move_note(root, &mut indexes, rename(&before, name))
                    .unwrap_err()
                    .starts_with(expected),
                "{name}"
            );
        }
        assert_eq!(
            fs::read_to_string(root.join("Dossier/Prise.md")).unwrap(),
            "autre"
        );
        let renamed = move_note(root, &mut indexes, rename(&before, "Été 2026.md")).unwrap();
        assert_eq!(renamed.note.relative_path, "Dossier/Été 2026.md");
        assert_eq!(renamed.bookmarks.unwrap(), ["Dossier/Été 2026.md"]);
        assert_eq!(
            fs::read_to_string(root.join("Dossier/Été 2026.md")).unwrap(),
            "source"
        );
        assert!(!root.join("Dossier/Note.md").exists());
        let moved = move_note(
            root,
            &mut indexes,
            MoveRequest {
                name: Some("Racine.md".into()),
                ..request(&renamed.note, "")
            },
        )
        .unwrap();
        assert_eq!(moved.note.relative_path, "Racine.md");
    }

    #[test]
    fn physical_folders_and_move_preserve_bytes_and_favorite() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        for dir in [
            "Notes",
            "Vide/Été",
            ".obsidian/private",
            "node_modules/private",
            "target",
            "hidden.tmp.md",
        ] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        fs::write(root.join("Notes/Fichier.MD"), b"---\r\n---\r\n[[Note]]\r\n").unwrap();
        assert_eq!(
            list_folders(root).unwrap(),
            ["", "Notes", "Vide", "Vide/Été"]
        );
        let before = read_note(root, "Notes/Fichier.MD").unwrap();
        toggle_bookmark(root, &before.relative_path).unwrap();
        let mut indexes = VaultIndexes::default();
        let moved = move_note(root, &mut indexes, request(&before, r".\Vide\Été")).unwrap();
        assert_eq!(moved.note.relative_path, "Vide/Été/Fichier.MD");
        assert_eq!(moved.note.revision, before.revision);
        assert_eq!(moved.bookmarks.unwrap(), ["Vide/Été/Fichier.MD"]);
        assert_eq!(
            fs::read(root.join(&moved.note.relative_path)).unwrap(),
            before.content.as_bytes()
        );
        assert!(!root.join(&before.relative_path).exists());
        assert!(move_note(root, &mut indexes, request(&before, ""))
            .unwrap_err()
            .starts_with("CONFLICT:"));
        let moved_again = move_note(root, &mut indexes, request(&moved.note, "")).unwrap();
        assert_eq!(moved_again.note.relative_path, "Fichier.MD");
    }

    #[test]
    fn refuses_unsafe_missing_same_and_occupied_destinations() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Occupied")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join("Note.md"), "source").unwrap();
        fs::write(root.join("Occupied/Note.md"), "target").unwrap();
        let before = read_note(root, "Note.md").unwrap();
        let mut indexes = VaultIndexes::default();
        for (folder, expected) in [
            ("", "MOVE_SAME_FOLDER:"),
            ("Occupied", "MOVE_EXISTS:"),
            ("../", "MOVE_FOLDER:"),
            ("/Occupied", "MOVE_FOLDER:"),
            ("C:/Occupied", "MOVE_FOLDER:"),
            (".git", "MOVE_FOLDER:"),
            ("Missing", "MOVE_FOLDER:"),
        ] {
            assert!(
                move_note(root, &mut indexes, request(&before, folder))
                    .unwrap_err()
                    .starts_with(expected),
                "{folder}"
            );
        }
        assert!(move_note(
            root,
            &mut indexes,
            MoveRequest {
                relative_path: "Sketch.drawio".into(),
                ..request(&before, "Occupied")
            }
        )
        .unwrap_err()
        .starts_with("MOVE_INVALID:"));
        assert_eq!(fs::read_to_string(root.join("Note.md")).unwrap(), "source");
        assert_eq!(
            fs::read_to_string(root.join("Occupied/Note.md")).unwrap(),
            "target"
        );
    }

    #[test]
    fn rejects_stale_save_and_move_even_with_identical_mtime_and_size() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Empty")).unwrap();
        let path = root.join("Note.md");
        fs::write(&path, "first").unwrap();
        let before = read_note(root, "Note.md").unwrap();
        let stamp = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, "other").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(stamp))
            .unwrap();
        assert!(save_note_revised(
            root,
            "Note.md",
            "dirty",
            Some(&before.modified_at),
            Some(&before.revision)
        )
        .unwrap_err()
        .starts_with("CONFLICT:"));
        assert!(move_note(
            root,
            &mut VaultIndexes::default(),
            request(&before, "Empty")
        )
        .unwrap_err()
        .starts_with("CONFLICT:"));
        assert_eq!(fs::read_to_string(path).unwrap(), "other");
        assert!(!root.join("Empty/Note.md").exists());
    }

    #[test]
    fn no_replace_primitive_allows_exactly_one_competing_writer() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        let barrier = Barrier::new(2);
        thread::scope(|scope| {
            let writers = ["one", "two"].map(|contents| {
                let path = dir.path().join(format!("{contents}.md"));
                fs::write(&path, contents).unwrap();
                let (target, barrier) = (&target, &barrier);
                scope.spawn(move || {
                    barrier.wait();
                    (path.clone(), contents, rename_no_replace(&path, target))
                })
            });
            let results = writers.map(|writer| writer.join().unwrap());
            assert_eq!(
                results
                    .iter()
                    .filter(|(_, _, result)| result.is_ok())
                    .count(),
                1
            );
            for (path, contents, result) in results {
                if result.is_ok() {
                    assert!(!path.exists());
                    assert_eq!(fs::read_to_string(&target).unwrap(), contents);
                } else {
                    assert_eq!(fs::read_to_string(path).unwrap(), contents);
                }
            }
        });
    }

    #[cfg(unix)]
    #[test]
    fn excludes_symlink_folders_and_notes() {
        use std::os::unix::fs::symlink;
        let fixture = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::write(root.join("Note.md"), "inside").unwrap();
        fs::write(outside.path().join("External.md"), "outside").unwrap();
        symlink(outside.path(), root.join("Link")).unwrap();
        symlink(outside.path().join("External.md"), root.join("Alias.md")).unwrap();
        assert_eq!(list_folders(root).unwrap(), [""]);
        let before = read_note(root, "Note.md").unwrap();
        let mut indexes = VaultIndexes::default();
        assert!(move_note(root, &mut indexes, request(&before, "Link"))
            .unwrap_err()
            .starts_with("MOVE_FOLDER:"));
        assert!(move_note(
            root,
            &mut indexes,
            MoveRequest {
                relative_path: "Alias.md".into(),
                ..request(&before, "")
            }
        )
        .unwrap_err()
        .starts_with("MOVE_INVALID:"));
        assert!(!outside.path().join("Note.md").exists());
    }

    #[cfg(windows)]
    #[test]
    fn supports_extended_length_destination() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let folder = ["Long".repeat(35), "Dossier".repeat(20)].join("/");
        let path = root.join(&folder);
        assert!(path.as_os_str().len() > 260);
        fs::create_dir_all(path).unwrap();
        fs::write(root.join("Note.md"), "long").unwrap();
        let before = read_note(root, "Note.md").unwrap();
        let moved = move_note(
            root,
            &mut VaultIndexes::default(),
            request(&before, &folder),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(root.join(moved.note.relative_path)).unwrap(),
            "long"
        );
    }

    #[test]
    fn deferred_link_update_after_folder_rename() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir_all(root.join("Projets/Sous")).unwrap();
        fs::write(root.join("Projets/Plan.md"), "[[Sous/Detail]]").unwrap();
        fs::write(root.join("Projets/Sous/Detail.md"), "[[Projets/Plan|haut]]").unwrap();
        fs::write(
            root.join("Racine.md"),
            "[[Projets/Plan]] [[Projets/Sous/Detail#T]] [p](Projets/Plan.md) [[Autre]]",
        )
        .unwrap();
        let mut indexes = VaultIndexes::default();
        let renamed = rename_folder(
            root,
            &mut indexes,
            RenameFolderRequest {
                folder: "Projets".into(),
                name: "Archive".into(),
                update_links: false,
            },
        )
        .unwrap();
        assert!(renamed.links.is_none());
        let update = LinkUpdateRequest {
            moves: renamed
                .notes
                .into_iter()
                .map(|(from, to)| LinkMove { from, to })
                .collect(),
            attachment: false,
        };
        let links = apply_link_updates(
            root,
            &mut indexes,
            plan_link_updates(root, &update).unwrap(),
        );
        assert!(links.failed.is_empty());
        let read = |path: &str| fs::read_to_string(root.join(path)).unwrap();
        assert_eq!(
            read("Racine.md"),
            "[[Archive/Plan]] [[Archive/Sous/Detail#T]] [p](Archive/Plan.md) [[Autre]]"
        );
        assert_eq!(read("Archive/Sous/Detail.md"), "[[Archive/Plan|haut]]");
        assert_eq!(read("Archive/Plan.md"), "[[Sous/Detail]]");
    }

    #[test]
    fn rename_folder_moves_contents_and_rewrites_links_without_clobbering() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir_all(root.join("Projets/Sous")).unwrap();
        fs::create_dir(root.join("Pris")).unwrap();
        fs::write(root.join("Projets/Plan.md"), "[[Sous/Detail]]").unwrap();
        fs::write(root.join("Projets/Sous/Detail.md"), "[[Projets/Plan|haut]]").unwrap();
        fs::write(root.join("Projets/image.png"), b"png").unwrap();
        fs::write(
            root.join("Racine.md"),
            "[[Projets/Plan]] [[Projets/Sous/Detail#T]] [p](Projets/Plan.md) [[Autre]]",
        )
        .unwrap();
        toggle_bookmark(root, "Projets/Plan.md").unwrap();
        let mut indexes = VaultIndexes::default();
        let rename = |folder: &str, name: &str| RenameFolderRequest {
            folder: folder.into(),
            name: name.into(),
            update_links: true,
        };
        for (folder, name) in [
            ("Projets", "Pris"),
            ("", "X"),
            ("Projets", "a/b"),
            ("Projets", "CON"),
        ] {
            assert!(rename_folder(root, &mut indexes, rename(folder, name)).is_err());
        }
        assert!(root.join("Projets/Plan.md").is_file() && root.join("Pris").is_dir());

        let renamed = rename_folder(root, &mut indexes, rename("Projets", "Archive")).unwrap();
        assert_eq!(renamed.folder, "Archive");
        assert_eq!(renamed.notes.len(), 2);
        assert!(!root.join("Projets").exists() && root.join("Archive/image.png").is_file());
        let read = |path: &str| fs::read_to_string(root.join(path)).unwrap();
        assert_eq!(
            read("Racine.md"),
            "[[Archive/Plan]] [[Archive/Sous/Detail#T]] [p](Archive/Plan.md) [[Autre]]"
        );
        assert_eq!(read("Archive/Sous/Detail.md"), "[[Archive/Plan|haut]]");
        assert_eq!(read("Archive/Plan.md"), "[[Sous/Detail]]");
        assert!(renamed.links.unwrap().failed.is_empty());
        assert_eq!(
            crate::core::bookmarks::load_bookmarks(root).unwrap(),
            ["Archive/Plan.md"]
        );
    }

    #[test]
    fn rename_attachment_keeps_folder_and_rewrites_embeds_without_clobbering() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("img")).unwrap();
        fs::write(root.join("img/a.png"), b"png").unwrap();
        fs::write(root.join("img/pris.png"), b"png").unwrap();
        fs::write(root.join("img/a.md"), "note homonyme").unwrap();
        fs::write(
            root.join("Note.md"),
            "![[a.png|200]] ![[img/a.png]] [[a]] ![x](img/a.png) `![[a.png]]`",
        )
        .unwrap();
        let mut indexes = VaultIndexes::default();
        let rename = |path: &str, name: &str| RenameAttachmentRequest {
            relative_path: path.into(),
            name: name.into(),
            update_links: true,
        };
        for (path, name) in [
            ("img/a.png", "pris.png"),
            ("img/a.png", "b.md"),
            ("img/a.png", "x/b.png"),
            ("img/none.png", "b.png"),
        ] {
            assert!(rename_attachment(root, &mut indexes, rename(path, name)).is_err());
        }
        let renamed = rename_attachment(root, &mut indexes, rename("img/a.png", "b.png")).unwrap();
        assert_eq!(renamed.relative_path, "img/b.png");
        assert!(root.join("img/b.png").is_file() && !root.join("img/a.png").exists());
        assert_eq!(
            fs::read_to_string(root.join("Note.md")).unwrap(),
            "![[b.png|200]] ![[img/b.png]] [[a]] ![x](img/b.png) `![[a.png]]`"
        );
        assert_eq!(renamed.links.unwrap().updated, ["Note.md"]);
    }

    #[test]
    fn move_image_preserves_bytes_and_links_without_clobbering() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir_all(root.join("Images")).unwrap();
        fs::create_dir_all(root.join("Dest")).unwrap();
        fs::write(root.join("Images/pic.PNG"), b"unchanged image bytes").unwrap();
        fs::write(root.join("Dest/pic.PNG"), b"keep target").unwrap();
        fs::write(
            root.join("Note.md"),
            "![[pic.PNG]] ![[Images/pic.PNG]] ![alt](Images/pic.PNG)",
        )
        .unwrap();
        let mut indexes = VaultIndexes::default();
        let request = |path: &str, folder: &str| MoveImageRequest {
            relative_path: path.into(),
            folder: folder.into(),
        };

        assert!(move_image(root, &mut indexes, request("Images/pic.PNG", "Dest")).is_err());
        assert_eq!(
            fs::read(root.join("Images/pic.PNG")).unwrap(),
            b"unchanged image bytes"
        );
        assert_eq!(fs::read(root.join("Dest/pic.PNG")).unwrap(), b"keep target");
        for (path, folder) in [
            ("Images/pic.PNG", "Missing"),
            ("Images/../pic.PNG", "Dest"),
            ("Images/pic.PNG", "../Dest"),
            ("Images/pic.PNG", "Images"),
        ] {
            assert!(move_image(root, &mut indexes, request(path, folder)).is_err());
        }
        assert!(move_image(root, &mut indexes, request("Images/absent.png", "Dest")).is_err());
        assert!(move_image(root, &mut indexes, request("Note.md", "Dest")).is_err());

        fs::remove_file(root.join("Dest/pic.PNG")).unwrap();
        let moved = move_image(root, &mut indexes, request("Images/pic.PNG", "Dest")).unwrap();
        assert_eq!(moved.relative_path, "Dest/pic.PNG");
        assert!(!root.join("Images/pic.PNG").exists());
        assert_eq!(
            fs::read(root.join(&moved.relative_path)).unwrap(),
            b"unchanged image bytes"
        );

        let plan = plan_link_updates(
            root,
            &LinkUpdateRequest {
                moves: vec![LinkMove {
                    from: "Images/pic.PNG".into(),
                    to: moved.relative_path.clone(),
                }],
                attachment: true,
            },
        )
        .unwrap();
        let links = apply_link_updates(root, &mut indexes, plan);
        assert_eq!(links.updated, ["Note.md"]);
        assert_eq!(
            fs::read_to_string(root.join("Note.md")).unwrap(),
            "![[pic.PNG]] ![[Dest/pic.PNG]] ![alt](Dest/pic.PNG)"
        );
    }

    #[test]
    fn move_image_rejects_ignored_paths() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Dest")).unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/hidden.png"), b"ignored").unwrap();
        let mut indexes = VaultIndexes::default();
        assert!(move_image(
            root,
            &mut indexes,
            MoveImageRequest {
                relative_path: "node_modules/hidden.png".into(),
                folder: "Dest".into(),
            },
        )
        .is_err());
        assert_eq!(
            fs::read(root.join("node_modules/hidden.png")).unwrap(),
            b"ignored"
        );
    }

    #[cfg(unix)]
    #[test]
    fn move_image_rejects_symlink_sources() {
        use std::os::unix::fs::symlink;

        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Dest")).unwrap();
        fs::write(root.join("actual.png"), b"image").unwrap();
        symlink(root.join("actual.png"), root.join("linked.png")).unwrap();
        let mut indexes = VaultIndexes::default();
        assert!(move_image(
            root,
            &mut indexes,
            MoveImageRequest {
                relative_path: "linked.png".into(),
                folder: "Dest".into(),
            },
        )
        .is_err());
        assert_eq!(fs::read(root.join("actual.png")).unwrap(), b"image");
    }

    #[test]
    fn rename_native_diagram_moves_its_exports_and_rewrites_links() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Plans")).unwrap();
        fs::write(root.join("Plans/Flow.excalidraw"), "{}").unwrap();
        fs::write(root.join("Plans/Flow.excalidraw.svg"), "<svg/>").unwrap();
        fs::write(root.join("Plans/Flow.excalidraw.png"), "png").unwrap();
        fs::write(root.join("Plans/Net.drawio"), "<mxfile/>").unwrap();
        fs::write(
            root.join("Note.md"),
            "![[Plans/Flow.excalidraw]] [[Plans/Flow.excalidraw|alias]] ![[Flow.excalidraw.svg]] ![p](Plans/Flow.excalidraw.png) [[Plans/Net.drawio]]",
        )
        .unwrap();
        let mut indexes = VaultIndexes::default();
        let rename = |path: &str, name: &str| RenameAttachmentRequest {
            relative_path: path.into(),
            name: name.into(),
            update_links: true,
        };
        // A native diagram keeps its format; traversal and notes are refused.
        for (path, name) in [
            ("Plans/Flow.excalidraw", "Flow.drawio"),
            ("Plans/Flow.excalidraw", "Flow.png"),
            ("Plans/Flow.excalidraw", "../Flow.excalidraw"),
            ("../Flow.excalidraw", "Other.excalidraw"),
            ("Note.md", "Other.excalidraw"),
        ] {
            assert!(
                rename_attachment(root, &mut indexes, rename(path, name)).is_err(),
                "{path} → {name}"
            );
        }
        let renamed = rename_attachment(
            root,
            &mut indexes,
            rename("Plans/Flow.excalidraw", "Process.excalidraw"),
        )
        .unwrap();
        assert_eq!(renamed.relative_path, "Plans/Process.excalidraw");
        let companions: Vec<_> = renamed
            .companions
            .iter()
            .map(|m| (m.from.as_str(), m.to.as_str()))
            .collect();
        assert_eq!(
            companions,
            [
                ("Plans/Flow.excalidraw.svg", "Plans/Process.excalidraw.svg"),
                ("Plans/Flow.excalidraw.png", "Plans/Process.excalidraw.png")
            ]
        );
        for path in [
            "Process.excalidraw",
            "Process.excalidraw.svg",
            "Process.excalidraw.png",
        ] {
            assert!(root.join("Plans").join(path).is_file(), "{path}");
        }
        assert_eq!(
            fs::read_to_string(root.join("Note.md")).unwrap(),
            "![[Plans/Process.excalidraw]] [[Plans/Process.excalidraw|alias]] ![[Process.excalidraw.svg]] ![p](Plans/Process.excalidraw.png) [[Plans/Net.drawio]]"
        );
        // Deferred rewrite (the sidebar path) also covers native diagrams.
        fs::rename(
            root.join("Plans/Net.drawio"),
            root.join("Plans/Network.drawio"),
        )
        .unwrap();
        let update = LinkUpdateRequest {
            moves: vec![LinkMove {
                from: "Plans/Net.drawio".into(),
                to: "Plans/Network.drawio".into(),
            }],
            attachment: true,
        };
        let links = apply_link_updates(
            root,
            &mut indexes,
            plan_link_updates(root, &update).unwrap(),
        );
        assert_eq!(links.updated, ["Note.md"]);
        assert!(fs::read_to_string(root.join("Note.md"))
            .unwrap()
            .ends_with("[[Plans/Network.drawio]]"));
    }

    #[test]
    fn excalidraw_exports_owned_by_a_note_stay_in_place() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::write(root.join("X.excalidraw"), "{}").unwrap();
        fs::write(root.join("X.excalidraw.md"), "# drawing").unwrap();
        fs::write(root.join("X.excalidraw.svg"), "<svg/>").unwrap();
        let mut indexes = VaultIndexes::default();
        let renamed = rename_attachment(
            root,
            &mut indexes,
            RenameAttachmentRequest {
                relative_path: "X.excalidraw".into(),
                name: "Y.excalidraw".into(),
                update_links: false,
            },
        )
        .unwrap();
        assert!(renamed.companions.is_empty());
        assert!(root.join("X.excalidraw.svg").is_file());
    }
}

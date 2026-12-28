use std::{io, path::Path};

use serde::{Deserialize, Serialize};

use super::{
    bookmarks::relocate_bookmark,
    indexes::VaultIndexes,
    note::{read_snapshot, MAX_NOTE_BYTES},
    types::NoteContent,
    vault::{display_path, normalize_public_note, public_folder_path, public_note_path},
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveRequest {
    pub relative_path: String,
    pub folder: String,
    pub expected_revision: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedNote {
    pub note: NoteContent,
    /// None means the note moved, but the favorites file could not be updated.
    pub bookmarks: Option<Vec<String>>,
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
    if from.parent() == Some(folder.as_path()) {
        return Err("MOVE_SAME_FOLDER: La note est déjà dans ce dossier.".into());
    }
    let to = folder.join(
        from.file_name()
            .ok_or("MOVE_INVALID: Nom de note invalide.")?,
    );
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
    Ok(MovedNote { note, bookmarks })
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
        }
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
}

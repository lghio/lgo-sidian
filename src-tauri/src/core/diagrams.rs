//! Native diagram files, separate from the Markdown catalog and indexes.
use std::{
    fs::{self, Metadata, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use walkdir::WalkDir;
use xml::reader::{ParserConfig, XmlEvent};

use super::vault::{display_path, is_public_component};

pub const MAX_DIAGRAM_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_DIAGRAM_PATH_BYTES: usize = 4096;

// Serialize the revision check and commit across calls, independently of note indexes.
static MUTATIONS: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DiagramKind {
    Excalidraw,
    Drawio,
    DrawioSvg,
    DrawioPng,
    ExcalidrawMd,
    Mermaid,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagramEntry {
    pub relative_path: String,
    pub kind: DiagramKind,
    pub modified_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mermaid_blocks: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mermaid_line: Option<u32>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagramContent {
    pub relative_path: String,
    pub content: String,
    pub revision: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiagramError {
    InvalidPath,
    MissingFolder,
    NotFound,
    InvalidContent,
    TooLarge,
    AlreadyExists,
    RevisionConflict,
    Unavailable,
}

impl DiagramError {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidPath => "invalid_diagram_path",
            Self::MissingFolder => "diagram_folder_not_found",
            Self::NotFound => "diagram_not_found",
            Self::InvalidContent => "invalid_diagram_content",
            Self::TooLarge => "diagram_too_large",
            Self::AlreadyExists | Self::RevisionConflict => "conflict",
            Self::Unavailable => "diagram_unavailable",
        }
    }
}

impl std::fmt::Display for DiagramError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::AlreadyExists => "CONFLICT: Diagram already exists.",
            Self::RevisionConflict => "CONFLICT: Diagram has changed or no longer exists.",
            _ => self.code(),
        })
    }
}

#[derive(Clone, Copy)]
enum Format {
    Excalidraw,
    Drawio,
}

fn valid_component(name: &str) -> bool {
    if name.len() > 255
        || name.starts_with(['.', ' '])
        || name.contains(['#', '[', ']'])
        || !is_public_component(name)
    {
        return false;
    }
    // Win32 reserves these device stems even with a subsequent extension.
    let stem = name.split('.').next().unwrap_or("").trim_end_matches(' ');
    let stem = stem.to_ascii_uppercase();
    let numbered_device = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    !numbered_device
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
}

fn path_format(relative: &str) -> Result<Format, DiagramError> {
    if relative.len() > MAX_DIAGRAM_PATH_BYTES || !relative.split('/').all(valid_component) {
        return Err(DiagramError::InvalidPath);
    }
    match Path::new(relative).extension().and_then(|ext| ext.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("excalidraw") => Ok(Format::Excalidraw),
        Some(ext) if ext.eq_ignore_ascii_case("drawio") => Ok(Format::Drawio),
        _ => Err(DiagramError::InvalidPath),
    }
}

pub(crate) fn is_diagram_path(relative: &str) -> bool {
    path_format(relative).is_ok()
}

pub fn diagram_kind(name: &str) -> Option<DiagramKind> {
    let name = name.to_ascii_lowercase();
    if name.ends_with(".excalidraw.md") {
        Some(DiagramKind::ExcalidrawMd)
    } else if name.ends_with(".excalidraw") {
        Some(DiagramKind::Excalidraw)
    } else if name.ends_with(".drawio.svg") {
        Some(DiagramKind::DrawioSvg)
    } else if name.ends_with(".drawio.png") {
        Some(DiagramKind::DrawioPng)
    } else if name.ends_with(".drawio") {
        Some(DiagramKind::Drawio)
    } else {
        None
    }
}

/// Counts Mermaid fenced blocks outside other code fences and returns the first
/// opening line (1-based).
pub fn mermaid_blocks(content: &str) -> Option<(usize, u32)> {
    let mut fence: Option<(char, usize)> = None;
    let mut count = 0usize;
    let mut first_line = None;
    for (line_index, line) in content.lines().enumerate() {
        let trimmed = line.trim_start();
        if let Some((marker, minimum)) = fence {
            let run = trimmed.chars().take_while(|c| *c == marker).count();
            if run >= minimum && trimmed[run..].trim().is_empty() {
                fence = None;
            }
            continue;
        }
        let marker = trimmed.chars().next().unwrap_or_default();
        if marker != '`' && marker != '~' {
            continue;
        }
        let run = trimmed.chars().take_while(|c| *c == marker).count();
        if run < 3 {
            continue;
        }
        let info = trimmed[run..].trim();
        fence = Some((marker, run));
        if info
            .split_whitespace()
            .next()
            .is_some_and(|language| language.eq_ignore_ascii_case("mermaid"))
        {
            count += 1;
            first_line.get_or_insert((line_index + 1) as u32);
        }
    }
    first_line.map(|line| (count, line))
}

fn forbidden_entry(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT,
        };
        if meta.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

// Shells pass an already canonical active vault root. Preserve the extended
// Windows spelling for I/O and refuse a root that now resolves elsewhere.
fn checked_root(root: &Path) -> Result<PathBuf, DiagramError> {
    let meta = fs::symlink_metadata(root).map_err(|_| DiagramError::Unavailable)?;
    if !meta.is_dir() || forbidden_entry(&meta) {
        return Err(DiagramError::Unavailable);
    }
    let canonical = fs::canonicalize(root).map_err(|_| DiagramError::Unavailable)?;
    if dunce::simplified(&canonical) != dunce::simplified(root) {
        return Err(DiagramError::Unavailable);
    }
    Ok(canonical)
}

struct Target {
    path: PathBuf,
    exists: bool,
}

fn resolve_target(root: &Path, relative: &str) -> Result<Target, DiagramError> {
    let root = checked_root(root)?;
    let mut path = root.clone();
    let mut components = relative.split('/').peekable();
    let mut exists = true;
    while let Some(component) = components.next() {
        path.push(component);
        let leaf = components.peek().is_none();
        match fs::symlink_metadata(&path) {
            Ok(meta) if forbidden_entry(&meta) => return Err(DiagramError::InvalidPath),
            Ok(meta) if leaf && !meta.is_file() => return Err(DiagramError::InvalidPath),
            Ok(meta) if !leaf && !meta.is_dir() => return Err(DiagramError::MissingFolder),
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound && leaf => exists = false,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Err(DiagramError::MissingFolder)
            }
            Err(_) => return Err(DiagramError::Unavailable),
        }
    }

    // Check containment and spelling, including alternate Windows short names.
    let (existing, requested) = if exists {
        (path.as_path(), relative)
    } else {
        (
            path.parent().ok_or(DiagramError::InvalidPath)?,
            relative.rsplit_once('/').map_or("", |(folder, _)| folder),
        )
    };
    let canonical = fs::canonicalize(existing).map_err(|_| DiagramError::Unavailable)?;
    let actual = canonical
        .strip_prefix(&root)
        .map(display_path)
        .map_err(|_| DiagramError::InvalidPath)?;
    if actual != requested && (!cfg!(windows) || actual.to_lowercase() != requested.to_lowercase())
    {
        return Err(DiagramError::InvalidPath);
    }
    let path = if exists {
        canonical
    } else {
        canonical.join(path.file_name().ok_or(DiagramError::InvalidPath)?)
    };
    Ok(Target { path, exists })
}

pub fn list_diagrams(root: &Path) -> Result<Vec<DiagramEntry>, DiagramError> {
    let root = checked_root(root)?;
    let mut diagrams = Vec::new();
    for entry in WalkDir::new(&root)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0
                || (entry.file_name().to_str().is_some_and(valid_component)
                    && !entry.file_type().is_symlink()
                    && (!cfg!(windows)
                        || fs::symlink_metadata(entry.path())
                            .is_ok_and(|meta| !forbidden_entry(&meta))))
        })
    {
        let entry = entry.map_err(|_| DiagramError::Unavailable)?;
        if !entry.file_type().is_file() {
            continue;
        }
        let relative_path = display_path(
            entry
                .path()
                .strip_prefix(&root)
                .map_err(|_| DiagramError::Unavailable)?,
        );
        if is_diagram_path(&relative_path) {
            let metadata = entry.metadata().map_err(|_| DiagramError::Unavailable)?;
            let modified_at = metadata
                .modified()
                .map(|modified| {
                    chrono::DateTime::<chrono::Utc>::from(modified)
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
                })
                .map_err(|_| DiagramError::Unavailable)?;
            let name = relative_path.rsplit('/').next().unwrap_or(&relative_path);
            let kind = diagram_kind(name).ok_or(DiagramError::InvalidPath)?;
            diagrams.push(DiagramEntry {
                relative_path,
                kind,
                modified_at,
                reference_count: None,
                mermaid_blocks: None,
                mermaid_line: None,
            });
        }
    }
    diagrams.sort_unstable_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(diagrams)
}

pub fn diagram_file_path(root: &Path, relative_path: &str) -> Result<PathBuf, DiagramError> {
    path_format(relative_path)?;
    let target = resolve_target(root, relative_path)?;
    if !target.exists {
        return Err(DiagramError::NotFound);
    }
    Ok(target.path)
}

/// Moves a native diagram to the OS Recycle Bin/Trash; never permanently unlinks it.
pub fn delete_diagram(root: &Path, relative_path: &str) -> Result<(), DiagramError> {
    let _guard = MUTATIONS.lock().map_err(|_| DiagramError::Unavailable)?;
    path_format(relative_path)?;
    let target = resolve_target(root, relative_path)?;
    if !target.exists {
        return Err(DiagramError::NotFound);
    }
    trash::delete(target.path).map_err(|_| DiagramError::Unavailable)
}

fn read_bytes(path: &Path) -> Result<Vec<u8>, DiagramError> {
    let mut options = OpenOptions::new();
    options.read(true);
    // Do not follow a leaf link, including one substituted after the path check.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => DiagramError::NotFound,
        _ => DiagramError::Unavailable,
    })?;
    let meta = file.metadata().map_err(|_| DiagramError::Unavailable)?;
    if !meta.is_file() || forbidden_entry(&meta) {
        return Err(DiagramError::InvalidPath);
    }
    if meta.len() > MAX_DIAGRAM_BYTES as u64 {
        return Err(DiagramError::TooLarge);
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_DIAGRAM_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| DiagramError::Unavailable)?;
    if bytes.len() > MAX_DIAGRAM_BYTES {
        return Err(DiagramError::TooLarge);
    }
    Ok(bytes)
}

fn revision(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

pub fn read_diagram(root: &Path, relative_path: &str) -> Result<DiagramContent, DiagramError> {
    path_format(relative_path)?;
    let target = resolve_target(root, relative_path)?;
    if !target.exists {
        return Err(DiagramError::NotFound);
    }
    let bytes = read_bytes(&target.path)?;
    let revision = revision(&bytes);
    let content = String::from_utf8(bytes).map_err(|_| DiagramError::InvalidContent)?;
    Ok(DiagramContent {
        relative_path: relative_path.into(),
        content,
        revision,
    })
}

fn valid_xml(content: &str) -> bool {
    // The parser never fetches external entities; reject every DOCTYPE before
    // processing the root. Keep the document UTF-8 and bound parser complexity.
    let config = ParserConfig::new()
        .allow_multiple_root_elements(false)
        .max_attributes(256)
        .max_name_length(256)
        .max_entity_expansion_depth(0);
    let mut depth = 0;
    let mut has_root = false;
    for event in config.create_reader(content.as_bytes()) {
        match event {
            Err(_) | Ok(XmlEvent::Doctype { .. }) => return false,
            Ok(XmlEvent::StartDocument { encoding, .. })
                if !encoding.eq_ignore_ascii_case("UTF-8")
                    && !encoding.eq_ignore_ascii_case("US-ASCII") =>
            {
                return false;
            }
            Ok(XmlEvent::StartElement {
                name, namespace, ..
            }) => {
                if depth == 0 {
                    if has_root
                        || name.namespace.is_some()
                        || !matches!(name.local_name.as_str(), "mxfile" | "mxGraphModel")
                    {
                        return false;
                    }
                    has_root = true;
                }
                depth += 1;
                if depth > 128 || namespace.iter().count() > 32 {
                    return false;
                }
            }
            Ok(XmlEvent::EndElement { .. }) => depth -= 1,
            Ok(XmlEvent::EndDocument) => return has_root && depth == 0,
            _ => {}
        }
    }
    false
}

fn validate_content(format: Format, content: &str) -> Result<(), DiagramError> {
    if content.len() > MAX_DIAGRAM_BYTES {
        return Err(DiagramError::TooLarge);
    }
    let valid = match format {
        Format::Excalidraw => {
            serde_json::from_str::<serde_json::Value>(content).is_ok_and(|value| {
                value.is_object() && value["type"] == "excalidraw" && value["elements"].is_array()
            })
        }
        Format::Drawio => valid_xml(content),
    };
    if !valid {
        return Err(DiagramError::InvalidContent);
    }
    Ok(())
}

pub fn create_diagram(
    root: &Path,
    relative_path: &str,
    content: String,
) -> Result<DiagramContent, DiagramError> {
    write_diagram(root, relative_path, content, None)
}

pub fn save_diagram(
    root: &Path,
    relative_path: &str,
    content: String,
    expected_revision: &str,
) -> Result<DiagramContent, DiagramError> {
    write_diagram(root, relative_path, content, Some(expected_revision))
}

fn write_diagram(
    root: &Path,
    relative_path: &str,
    content: String,
    expected_revision: Option<&str>,
) -> Result<DiagramContent, DiagramError> {
    validate_content(path_format(relative_path)?, &content)?;
    let _guard = MUTATIONS.lock().map_err(|_| DiagramError::Unavailable)?;
    let target = resolve_target(root, relative_path)?;
    match (expected_revision, target.exists) {
        (None, true) => return Err(DiagramError::AlreadyExists),
        (Some(_), false) => return Err(DiagramError::RevisionConflict),
        _ => {}
    }

    let parent = target.path.parent().ok_or(DiagramError::InvalidPath)?;
    let mut temporary = tempfile::Builder::new()
        .prefix(".lgo-diagram-")
        .tempfile_in(parent)
        .map_err(|_| DiagramError::Unavailable)?;
    temporary
        .write_all(content.as_bytes())
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| DiagramError::Unavailable)?;

    let current = resolve_target(root, relative_path)?;
    if expected_revision.is_none() && current.exists {
        return Err(DiagramError::AlreadyExists);
    }
    if expected_revision.is_some() && !current.exists {
        return Err(DiagramError::RevisionConflict);
    }
    if current.path != target.path {
        return Err(DiagramError::InvalidPath);
    }
    if let Some(expected) = expected_revision {
        let bytes = read_bytes(&current.path).map_err(|error| match error {
            DiagramError::NotFound => DiagramError::RevisionConflict,
            _ => error,
        })?;
        if revision(&bytes) != expected {
            return Err(DiagramError::RevisionConflict);
        }
        temporary
            .persist(&current.path)
            .map_err(|_| DiagramError::Unavailable)?;
    } else {
        // Publish only after all bytes are on disk, and never overwrite a
        // file created by another process between validation and publication.
        temporary.persist_noclobber(&current.path).map_err(|e| {
            if e.error.kind() == io::ErrorKind::AlreadyExists {
                DiagramError::AlreadyExists
            } else {
                DiagramError::Unavailable
            }
        })?;
    }
    Ok(DiagramContent {
        relative_path: relative_path.into(),
        revision: revision(content.as_bytes()),
        content,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    const EXCALIDRAW: &str = r#"{"type":"excalidraw","version":2,"elements":[]}"#;
    const DRAWIO: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<mxfile><diagram name="Schéma &amp; test">Y29tcHJlc3NlZA==</diagram></mxfile>"#;

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(temp.path()).unwrap();
        (temp, root)
    }

    #[test]
    fn diagram_crud_preserves_native_bytes_and_checks_revision_at_save() {
        let (_temp, root) = fixture();
        fs::create_dir(root.join("Sous dossier")).unwrap();
        fs::write(root.join("Note.md"), "# Markdown").unwrap();
        let relative = "Sous dossier/Schéma.DRAWIO";
        let created = create_diagram(&root, relative, DRAWIO.into()).unwrap();
        assert_eq!(created, read_diagram(&root, relative).unwrap());
        assert_eq!(fs::read(root.join(relative)).unwrap(), DRAWIO.as_bytes());
        assert_eq!(
            create_diagram(&root, relative, "<mxfile/>".into()),
            Err(DiagramError::AlreadyExists)
        );
        assert_eq!(
            create_diagram(&root, "Note.md", EXCALIDRAW.into()),
            Err(DiagramError::InvalidPath)
        );
        assert_eq!(
            create_diagram(&root, "Missing/Foo.drawio", DRAWIO.into()),
            Err(DiagramError::MissingFolder)
        );
        assert_eq!(
            fs::read_to_string(root.join("Note.md")).unwrap(),
            "# Markdown"
        );

        let saved =
            save_diagram(&root, relative, "<mxGraphModel/>".into(), &created.revision).unwrap();
        assert_ne!(created.revision, saved.revision);
        assert_eq!(saved, read_diagram(&root, relative).unwrap());
        assert_eq!(
            save_diagram(&root, relative, "<mxfile/>".into(), &created.revision),
            Err(DiagramError::RevisionConflict)
        );
        assert_eq!(
            save_diagram(&root, relative, "invalid".into(), &saved.revision),
            Err(DiagramError::InvalidContent)
        );
        assert_eq!(saved, read_diagram(&root, relative).unwrap());
        assert_eq!(fs::read_dir(root.join("Sous dossier")).unwrap().count(), 1);

        fs::write(root.join(relative), "<mxGraphModel />").unwrap();
        assert_eq!(
            save_diagram(&root, relative, DRAWIO.into(), &saved.revision),
            Err(DiagramError::RevisionConflict)
        );
        fs::remove_file(root.join(relative)).unwrap();
        assert_eq!(read_diagram(&root, relative), Err(DiagramError::NotFound));
        assert_eq!(
            save_diagram(&root, relative, DRAWIO.into(), &saved.revision),
            Err(DiagramError::RevisionConflict)
        );
        let recreated = create_diagram(&root, relative, DRAWIO.into()).unwrap();
        assert_eq!(recreated.revision, created.revision);
    }

    #[test]
    fn diagram_paths_and_listing_use_the_same_portable_rules() {
        let (_temp, root) = fixture();
        for path in [
            "",
            "x.md",
            "x.drawio.md",
            "x",
            "/x.drawio",
            "a//x.drawio",
            "a/../x.drawio",
            "./x.drawio",
            "a/./x.drawio",
            "a\\x.drawio",
            "C:/x.drawio",
            "x.drawio:stream",
            ".folder/x.drawio",
            ".x.drawio",
            "a./x.drawio",
            "a /x.drawio",
            "x.drawio ",
            "a#b/x.drawio",
            "x[1].drawio",
            "x].drawio",
            "x|y.drawio",
            "x?.drawio",
            "x\u{0001}.drawio",
            "NUL.drawio",
            "con .drawio",
            "COM¹.drawio",
            "LPT9/x.drawio",
            "aux.foo/x.drawio",
            "CONOUT$.drawio",
            "node_modules/x.drawio",
        ] {
            assert_eq!(
                read_diagram(&root, path),
                Err(DiagramError::InvalidPath),
                "{path:?}"
            );
        }
        for folder in ["Notes", ".hidden", "Bad[folder]"] {
            fs::create_dir(root.join(folder)).unwrap();
            fs::write(root.join(folder).join("A.drawio"), DRAWIO).unwrap();
        }
        fs::write(root.join(".ignored.excalidraw"), EXCALIDRAW).unwrap();
        fs::write(root.join("B.EXCALIDRAW"), EXCALIDRAW).unwrap();
        fs::write(root.join("Diagram.drawio.md"), "# note").unwrap();
        let paths: Vec<_> = list_diagrams(&root)
            .unwrap()
            .into_iter()
            .map(|entry| entry.relative_path)
            .collect();
        assert_eq!(paths, ["B.EXCALIDRAW", "Notes/A.drawio"]);
    }

    #[test]
    fn diagram_writes_and_reads_are_bounded_in_utf8_bytes() {
        let (_temp, root) = fixture();
        let mut content = EXCALIDRAW.to_owned();
        content.push_str(&" ".repeat(MAX_DIAGRAM_BYTES - content.len()));
        let diagram = create_diagram(&root, "max.excalidraw", content.clone()).unwrap();
        assert_eq!(read_diagram(&root, "max.excalidraw").unwrap(), diagram);
        content.pop();
        content.push('é');
        assert_eq!(
            save_diagram(&root, "max.excalidraw", content.clone(), &diagram.revision),
            Err(DiagramError::TooLarge)
        );
        fs::write(root.join("oversize.excalidraw"), content).unwrap();
        assert_eq!(
            read_diagram(&root, "oversize.excalidraw"),
            Err(DiagramError::TooLarge)
        );
        fs::write(root.join("bad.drawio"), [0xff]).unwrap();
        assert_eq!(
            read_diagram(&root, "bad.drawio"),
            Err(DiagramError::InvalidContent)
        );
    }

    #[test]
    fn diagram_format_gate_rejects_non_native_or_unsafe_markup() {
        for content in [
            "[]",
            "null",
            "{}",
            r#"{"type":"other","elements":[]}"#,
            r#"{"type":"excalidraw","elements":{}}"#,
        ] {
            assert_eq!(
                validate_content(Format::Excalidraw, content),
                Err(DiagramError::InvalidContent)
            );
        }
        assert_eq!(validate_content(Format::Excalidraw, EXCALIDRAW), Ok(()));
        for content in [
            "",
            "<html/>",
            "<mxfile><diagram></mxfile>",
            "<mxfile/><mxGraphModel/>",
            "<mxfile a='1' a='2'/>",
            "<mxfile a='&unknown;'/>",
            "<mxfile>&unknown;</mxfile>",
            "<?xml version=\"1.0\" encoding=\"UTF-16\"?><mxfile/>",
            "<mxfile>&#0;</mxfile>",
            "<!DOCTYPE mxfile><mxfile/>",
            "<!DOCTYPE mxfile SYSTEM 'file:///unused'><mxfile/>",
            "<!DOCTYPE mxfile [<!ENTITY demo SYSTEM 'file:///unused'>]><mxfile>&demo;</mxfile>",
        ] {
            assert_eq!(
                validate_content(Format::Drawio, content),
                Err(DiagramError::InvalidContent),
                "{content}"
            );
        }
        for content in [
            DRAWIO,
            "<mxGraphModel><root/></mxGraphModel>",
            "<mxfile><!-- <!DOCTYPE mxfile> --></mxfile>",
        ] {
            assert_eq!(
                validate_content(Format::Drawio, content),
                Ok(()),
                "{content}"
            );
        }
    }

    #[test]
    fn diagram_kinds_recognize_native_files_exports_and_notes() {
        assert_eq!(diagram_kind("A.EXCALIDRAW"), Some(DiagramKind::Excalidraw));
        assert_eq!(diagram_kind("A.drawio"), Some(DiagramKind::Drawio));
        assert_eq!(diagram_kind("A.drawio.svg"), Some(DiagramKind::DrawioSvg));
        assert_eq!(diagram_kind("A.drawio.png"), Some(DiagramKind::DrawioPng));
        assert_eq!(
            diagram_kind("A.excalidraw.md"),
            Some(DiagramKind::ExcalidrawMd)
        );
        assert_eq!(diagram_kind("A.sidecar.md"), None);
        assert_eq!(diagram_kind("A.md"), None);
    }

    #[test]
    fn mermaid_fences_skip_nested_code_and_return_first_line() {
        let content = "```js\n```mermaid\nignored\n```\n\n~~~mermaid\ngraph TD\n~~~\n";
        assert_eq!(mermaid_blocks(content), Some((1, 6)));
        assert_eq!(mermaid_blocks("```js\nx\n```\n"), None);
    }

    #[test]
    fn delete_diagram_validates_and_uses_the_recycle_bin() {
        let (_temp, root) = fixture();
        fs::write(root.join("to-delete.drawio"), DRAWIO).unwrap();
        assert_eq!(
            delete_diagram(&root, "../to-delete.drawio"),
            Err(DiagramError::InvalidPath)
        );
        assert_eq!(
            delete_diagram(&root, "missing.drawio"),
            Err(DiagramError::NotFound)
        );
        delete_diagram(&root, "to-delete.drawio").unwrap();
        assert!(!root.join("to-delete.drawio").exists());
    }

    #[test]
    fn diagram_mutations_serialize_revision_checks() {
        let (_temp, root) = fixture();
        let created = create_diagram(&root, "shared.drawio", "<mxfile/>".into()).unwrap();
        let start = Barrier::new(2);
        let results = std::thread::scope(|scope| {
            let attempt = |content: &str| {
                start.wait();
                save_diagram(&root, "shared.drawio", content.into(), &created.revision)
            };
            let first = scope.spawn(move || attempt("<mxGraphModel id='one'/>"));
            let second = scope.spawn(move || attempt("<mxGraphModel id='two'/>"));
            [first.join().unwrap(), second.join().unwrap()]
        });
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert!(results.contains(&Err(DiagramError::RevisionConflict)));
        assert_eq!(
            &read_diagram(&root, "shared.drawio").unwrap(),
            results
                .iter()
                .find_map(|result| result.as_ref().ok())
                .unwrap()
        );
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn diagrams_reject_linked_segments_and_skip_them_in_listing() {
        #[cfg(unix)]
        use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
        #[cfg(windows)]
        use std::os::windows::fs::{symlink_dir, symlink_file};

        let (_temp, root) = fixture();
        let (_outside_temp, outside) = fixture();
        let outside_file = outside.join("native.drawio");
        fs::write(&outside_file, DRAWIO).unwrap();
        fs::create_dir(root.join("Real")).unwrap();
        // Windows symlink creation needs Developer Mode or the symlink privilege.
        let linked = symlink_dir(&outside, root.join("Linked"));
        #[cfg(windows)]
        if linked
            .as_ref()
            .is_err_and(|error| error.raw_os_error() == Some(1314))
        {
            eprintln!("skipping link test: Windows symlink privilege unavailable");
            return;
        }
        linked.unwrap();
        symlink_dir(root.join("Real"), root.join("InVault")).unwrap();
        symlink_file(&outside_file, root.join("direct.drawio")).unwrap();
        symlink_file(outside.join("not-created"), root.join("broken.drawio")).unwrap();
        for path in [
            "Linked/native.drawio",
            "InVault/new.drawio",
            "direct.drawio",
            "broken.drawio",
        ] {
            assert_eq!(read_diagram(&root, path), Err(DiagramError::InvalidPath));
            assert_eq!(
                create_diagram(&root, path, DRAWIO.into()),
                Err(DiagramError::InvalidPath)
            );
            assert_eq!(
                save_diagram(&root, path, DRAWIO.into(), ""),
                Err(DiagramError::InvalidPath)
            );
        }
        assert!(list_diagrams(&root).unwrap().is_empty());
        assert_eq!(fs::read_to_string(outside_file).unwrap(), DRAWIO);
    }

    #[cfg(windows)]
    #[test]
    fn diagrams_preserve_extended_windows_paths() {
        let (_temp, root) = fixture();
        let folder = "long vault folder ".repeat(8) + "x";
        fs::create_dir_all(root.join(&folder).join(&folder)).unwrap();
        let relative = format!("{folder}/{folder}/Long.drawio");
        let created = create_diagram(&root, &relative, DRAWIO.into()).unwrap();
        assert_eq!(read_diagram(&root, &relative).unwrap(), created);
        assert_eq!(list_diagrams(&root).unwrap()[0].relative_path, relative);
    }
}

use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;

use image::{ImageFormat, ImageReader};
use serde::Serialize;

use super::vault::{
    create_folder, display_path, is_link, is_public_component, is_windows_device_name,
    public_folder_path, PublicFolderError,
};

const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_PIXELS: u64 = 32_000_000;
/// Upper bound of images returned for one `img-gallery` folder.
pub const MAX_GALLERY_IMAGES: usize = 1000;

/// Image directly contained in a gallery folder (`img-gallery` code blocks).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryImage {
    pub relative_path: String,
    pub name: String,
    pub modified_at: String,
    pub created_at: String,
    pub size_bytes: u64,
}

fn rfc3339(time: std::time::SystemTime) -> String {
    chrono::DateTime::<chrono::Utc>::from(time).to_rfc3339_opts(chrono::SecondsFormat::Nanos, true)
}

/// Lists the supported images that are direct children of a public vault folder
/// (`""` = vault root). Subfolders, links, PDFs and other files are skipped; the
/// result is sorted by path and capped to [`MAX_GALLERY_IMAGES`].
pub fn list_folder_images(root: &Path, folder: &str) -> Result<Vec<GalleryImage>, &'static str> {
    let folder = folder.replace('\\', "/");
    if folder.len() > 4096 || (!folder.is_empty() && !folder.split('/').all(is_public_component)) {
        return Err("invalid_gallery_folder");
    }
    if !fs::symlink_metadata(root).is_ok_and(|meta| meta.is_dir() && !is_link(&meta)) {
        return Err("gallery_unavailable");
    }
    // Distinguish a missing folder from a forbidden one before the canonical check.
    let mut path = root.to_path_buf();
    for component in folder.split('/').filter(|part| !part.is_empty()) {
        path.push(component);
        match fs::symlink_metadata(&path) {
            Ok(meta) if is_link(&meta) => return Err("invalid_gallery_folder"),
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err("gallery_folder_not_found"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Err("gallery_folder_not_found")
            }
            Err(_) => return Err("gallery_unavailable"),
        }
    }
    let directory = public_folder_path(root, &folder).map_err(|_| "invalid_gallery_folder")?;
    let canonical_root = fs::canonicalize(root).map_err(|_| "gallery_unavailable")?;
    let prefix = display_path(
        directory
            .strip_prefix(&canonical_root)
            .map_err(|_| "invalid_gallery_folder")?,
    );
    let mut images = Vec::new();
    for entry in fs::read_dir(&directory).map_err(|_| "gallery_unavailable")? {
        let Ok(entry) = entry else { continue };
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if !is_public_component(name)
            || !attachment_mime(name).is_some_and(|mime| mime.starts_with("image/") && mime != SVG_MIME)
        {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if !meta.is_file() || is_link(&meta) {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        let created = meta.created().unwrap_or(modified);
        images.push(GalleryImage {
            relative_path: if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            },
            name: name.to_owned(),
            modified_at: rfc3339(modified),
            created_at: rfc3339(created),
            size_bytes: meta.len(),
        });
    }
    images.sort_by(|a, b| {
        a.relative_path
            .to_lowercase()
            .cmp(&b.relative_path.to_lowercase())
            .then_with(|| a.relative_path.cmp(&b.relative_path))
    });
    images.truncate(MAX_GALLERY_IMAGES);
    Ok(images)
}

pub fn attachment_mime(path: &str) -> Option<&'static str> {
    match Path::new(path)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "pdf" => Some("application/pdf"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

pub const SVG_MIME: &str = "image/svg+xml";

/// SVG is text: UTF-8 with an `<svg` root (previewed through `<img>`, where
/// scripts never run; not decoded by `image` nor OCR'd).
fn validate_svg(bytes: &[u8]) -> Result<(), &'static str> {
    let text = std::str::from_utf8(bytes).map_err(|_| "invalid_attachment_format")?;
    let head: String = text.chars().take(4096).collect::<String>().to_ascii_lowercase();
    if head.contains("<svg") {
        Ok(())
    } else {
        Err("invalid_attachment_format")
    }
}

pub fn read_attachment(
    root: &Path,
    relative: &str,
) -> Result<(&'static str, Vec<u8>), &'static str> {
    let mime = attachment_mime(relative).ok_or("invalid_attachment")?;
    if relative.len() > 4096 || !relative.split('/').all(is_public_component) {
        return Err("invalid_attachment");
    }
    let (parent, name) = relative.rsplit_once('/').unwrap_or(("", relative));
    let directory = public_folder_path(root, parent).map_err(|_| "invalid_attachment")?;
    let path = directory.join(name);
    let metadata = fs::symlink_metadata(&path).map_err(read_error)?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err("invalid_attachment");
    }
    let actual = fs::canonicalize(&path).map_err(read_error)?;
    let canonical_name = actual
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("invalid_attachment")?;
    if actual.parent() != Some(directory.as_path())
        || (canonical_name != name
            && (!cfg!(windows) || canonical_name.to_lowercase() != name.to_lowercase()))
    {
        return Err("invalid_attachment");
    }
    if metadata.len() > MAX_BYTES {
        return Err("attachment_too_large");
    }
    let mut bytes = Vec::new();
    File::open(actual)
        .map_err(read_error)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(read_error)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("attachment_too_large");
    }
    if mime == "application/pdf" {
        if !bytes.starts_with(b"%PDF-") {
            return Err("invalid_attachment_format");
        }
    } else if mime == SVG_MIME {
        validate_svg(&bytes)?;
    } else {
        validate_image(&bytes, mime)?;
    }
    Ok((mime, bytes))
}

/// Revalidates a public attachment revision after background OCR work.
pub fn attachment_revision(root: &Path, relative: &str) -> Result<(String, u64), &'static str> {
    if relative.len() > 4096 || !relative.split('/').all(is_public_component) {
        return Err("invalid_attachment");
    }
    let (parent, name) = relative.rsplit_once('/').unwrap_or(("", relative));
    let directory = public_folder_path(root, parent).map_err(|_| "invalid_attachment")?;
    let path = directory.join(name);
    let metadata = fs::symlink_metadata(&path).map_err(read_error)?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err("invalid_attachment");
    }
    let actual = fs::canonicalize(&path).map_err(read_error)?;
    let canonical_name = actual
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("invalid_attachment")?;
    if actual.parent() != Some(directory.as_path())
        || (canonical_name != name
            && (!cfg!(windows) || canonical_name.to_lowercase() != name.to_lowercase()))
    {
        return Err("invalid_attachment");
    }
    let modified = metadata.modified().map_err(read_error)?;
    Ok((
        chrono::DateTime::<chrono::Utc>::from(modified)
            .to_rfc3339_opts(chrono::SecondsFormat::Nanos, true),
        metadata.len(),
    ))
}

/// The content must match the image type announced by the extension and stay
/// within the decoding limits used by the preview.
fn validate_image(bytes: &[u8], mime: &str) -> Result<(), &'static str> {
    let format = image::guess_format(bytes).map_err(|_| "invalid_attachment_format")?;
    if format.to_mime_type() != mime
        || !matches!(
            format,
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::WebP
                | ImageFormat::Gif
                | ImageFormat::Bmp
        )
    {
        return Err("invalid_attachment_format");
    }
    let (width, height) = ImageReader::with_format(Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| "invalid_attachment_format")?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
        return Err("attachment_too_large");
    }
    Ok(())
}

/// Upper bound of one pasted or dropped image (HTTP answers 413 beyond it).
pub const MAX_UPLOAD_BYTES: usize = 20 * 1024 * 1024;
const MAX_UPLOAD_NAME_BYTES: usize = 200;
const MAX_UPLOAD_FOLDER_BYTES: usize = 1024;
const MAX_NAME_ATTEMPTS: usize = 1000;

/// Image written into the vault by a paste or a drop.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAttachment {
    pub relative_path: String,
    pub name: String,
}

/// Names reused verbatim inside `![[…]]`: reject what a wiki link cannot carry.
fn is_upload_component(name: &str) -> bool {
    !name.starts_with(['.', ' '])
        && is_public_component(name)
        && !is_windows_device_name(name)
        && !name.contains(['[', ']', '#', '^', '|'])
}

/// Create the missing components of a vault folder, one `create_folder` at a time.
fn ensure_upload_folder(root: &Path, folder: &str) -> Result<std::path::PathBuf, &'static str> {
    let mut parent = String::new();
    for component in folder.split('/').filter(|part| !part.is_empty()) {
        let path = if parent.is_empty() {
            component.to_owned()
        } else {
            format!("{parent}/{component}")
        };
        match public_folder_path(root, &path) {
            Ok(_) => {}
            Err(PublicFolderError::Missing) => {
                match create_folder(root, &parent, component, &display_path(root)) {
                    Ok(_) | Err("folder_exists") => {}
                    Err("invalid_folder_name" | "invalid_folder_parent") => {
                        return Err("invalid_attachment_folder")
                    }
                    Err(_) => return Err("attachment_unavailable"),
                }
            }
            Err(PublicFolderError::Invalid(_)) => return Err("invalid_attachment_folder"),
            Err(PublicFolderError::Unavailable(_)) => return Err("attachment_unavailable"),
        }
        parent = path;
    }
    public_folder_path(root, folder).map_err(|error| match error {
        PublicFolderError::Unavailable(_) => "attachment_unavailable",
        _ => "invalid_attachment_folder",
    })
}

/// Save a pasted/dropped image as `folder/name` (`""` = vault root), creating the
/// folder if needed. Never replaces a file: on collision `name 1.ext`, `name 2.ext`…
/// are tried with no-clobber renames of one staged temporary file. Returns the
/// final vault-relative path.
pub fn save_attachment(
    root: &Path,
    folder: &str,
    name: &str,
    bytes: &[u8],
    expected_root: &str,
) -> Result<SavedAttachment, &'static str> {
    if expected_root.is_empty() {
        return Err("invalid_attachment_request");
    }
    if expected_root != display_path(root) {
        return Err("VAULT_CHANGED");
    }
    if name.len() > MAX_UPLOAD_NAME_BYTES || !is_upload_component(name) {
        return Err("invalid_attachment_name");
    }
    let mime = attachment_mime(name)
        .filter(|mime| mime.starts_with("image/") && *mime != SVG_MIME)
        .ok_or("unsupported_attachment_type")?;
    if bytes.len() > MAX_UPLOAD_BYTES {
        return Err("attachment_too_large");
    }
    let folder = folder.replace('\\', "/");
    if folder.len() > MAX_UPLOAD_FOLDER_BYTES
        || (!folder.is_empty() && !folder.split('/').all(is_upload_component))
    {
        return Err("invalid_attachment_folder");
    }
    validate_image(bytes, mime)?;
    let directory = ensure_upload_folder(root, &folder)?;
    let canonical_root = fs::canonicalize(root).map_err(|_| "attachment_unavailable")?;
    let prefix = display_path(
        directory
            .strip_prefix(&canonical_root)
            .map_err(|_| "invalid_attachment_folder")?,
    );
    let mut builder = tempfile::Builder::new();
    builder.prefix(".lgo-attachment-").suffix(".tmp");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Same umask-based permissions as notes in shared vaults.
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    let mut file = builder
        .tempfile_in(&directory)
        .map_err(|_| "attachment_unavailable")?;
    file.write_all(bytes).map_err(|_| "attachment_unavailable")?;
    let mut staged = file.into_temp_path();
    let (stem, extension) = name.rsplit_once('.').ok_or("invalid_attachment_name")?;
    for attempt in 0..MAX_NAME_ATTEMPTS {
        let candidate = if attempt == 0 {
            name.to_owned()
        } else {
            format!("{stem} {attempt}.{extension}")
        };
        let target = directory.join(&candidate);
        match staged.persist_noclobber(&target) {
            Ok(()) => {
                return Ok(SavedAttachment {
                    relative_path: if prefix.is_empty() {
                        candidate.clone()
                    } else {
                        format!("{prefix}/{candidate}")
                    },
                    name: candidate,
                })
            }
            Err(error) => {
                // Windows can report access denied for an occupied name.
                if error.error.kind() != std::io::ErrorKind::AlreadyExists
                    && fs::symlink_metadata(&target).is_err()
                {
                    return Err("attachment_unavailable");
                }
                staged = error.path;
            }
        }
    }
    Err("attachment_name_exhausted")
}

/// Automatic image export of an Obsidian Excalidraw note: `Folder/Name.excalidraw.md`
/// is written to `Folder/Name.excalidraw.png` (or `.svg`) next to it. Unlike a paste,
/// the export replaces its previous version atomically, but only a regular file.
pub fn export_drawing(
    root: &Path,
    note_path: &str,
    format: &str,
    bytes: &[u8],
    expected_root: &str,
) -> Result<String, &'static str> {
    if expected_root.is_empty() {
        return Err("invalid_drawing_export");
    }
    if expected_root != display_path(root) {
        return Err("VAULT_CHANGED");
    }
    let lower = note_path.to_ascii_lowercase();
    if note_path.len() > MAX_UPLOAD_FOLDER_BYTES + MAX_UPLOAD_NAME_BYTES
        || !lower.ends_with(".excalidraw.md")
        || !note_path.split('/').all(is_upload_component)
    {
        return Err("invalid_drawing_export");
    }
    if bytes.len() > MAX_UPLOAD_BYTES {
        return Err("attachment_too_large");
    }
    match format {
        "png" => validate_image(bytes, "image/png")?,
        "svg" => {
            let text = std::str::from_utf8(bytes).map_err(|_| "invalid_attachment_format")?;
            let start = text.trim_start().trim_start_matches('\u{feff}');
            let lower = text.to_ascii_lowercase();
            if !(start.starts_with("<svg") || start.starts_with("<?xml"))
                || !lower.contains("<svg")
                || ["<script", "<foreignobject", "<!doctype", "<!entity", "javascript:"]
                    .iter()
                    .any(|needle| lower.contains(needle))
            {
                return Err("invalid_attachment_format");
            }
        }
        _ => return Err("invalid_drawing_export"),
    }
    let (parent, name) = note_path.rsplit_once('/').unwrap_or(("", note_path));
    let directory = public_folder_path(root, parent).map_err(|error| match error {
        PublicFolderError::Unavailable(_) => "attachment_unavailable",
        _ => "invalid_drawing_export",
    })?;
    let target_name = format!("{}.{format}", &name[..name.len() - 3]);
    let target = directory.join(&target_name);
    match fs::symlink_metadata(&target) {
        Ok(meta) if !meta.is_file() || is_link(&meta) => return Err("invalid_drawing_export"),
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("attachment_unavailable"),
    }
    let mut file = tempfile::Builder::new()
        .prefix(".lgo-attachment-")
        .suffix(".tmp")
        .tempfile_in(&directory)
        .map_err(|_| "attachment_unavailable")?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|_| "attachment_unavailable")?;
    file.persist(&target).map_err(|_| "attachment_unavailable")?;
    Ok(if parent.is_empty() {
        target_name
    } else {
        format!("{parent}/{target_name}")
    })
}

fn read_error(error: std::io::Error) -> &'static str {
    if error.kind() == std::io::ErrorKind::NotFound {
        "attachment_not_found"
    } else {
        "attachment_unavailable"
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, std::path::PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(temp.path()).unwrap();
        (temp, root)
    }

    fn png() -> Vec<u8> {
        let mut bytes = Vec::new();
        image::RgbaImage::new(2, 1)
            .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        bytes
    }

    fn save(root: &Path, folder: &str, name: &str, bytes: &[u8]) -> Result<SavedAttachment, &'static str> {
        save_attachment(root, folder, name, bytes, &display_path(root))
    }

    fn assert_no_staging(dir: &Path) {
        assert!(fs::read_dir(dir)
            .unwrap()
            .all(|entry| !entry.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
    }

    #[test]
    fn save_attachment_picks_unique_names_without_overwriting() {
        let (_temp, root) = fixture();
        fs::create_dir(root.join("Notes")).unwrap();
        fs::write(root.join("Notes/Pasted image.png"), b"keep").unwrap();
        let bytes = png();
        let first = save(&root, "Notes", "Pasted image.png", &bytes).unwrap();
        assert_eq!(first.relative_path, "Notes/Pasted image 1.png");
        assert_eq!(first.name, "Pasted image 1.png");
        let second = save(&root, "Notes", "Pasted image.png", &bytes).unwrap();
        assert_eq!(second.relative_path, "Notes/Pasted image 2.png");
        assert_eq!(fs::read(root.join("Notes/Pasted image.png")).unwrap(), b"keep");
        assert_eq!(fs::read(root.join("Notes/Pasted image 2.png")).unwrap(), bytes);
        let top = save(&root, "", "photo.PNG", &bytes).unwrap();
        assert_eq!(top.relative_path, "photo.PNG");
        assert_no_staging(&root);
        assert_no_staging(&root.join("Notes"));
        let json = serde_json::to_value(&top).unwrap();
        assert_eq!(json, serde_json::json!({"relativePath": "photo.PNG", "name": "photo.PNG"}));
        // A directory occupying the name is skipped as well.
        fs::create_dir(root.join("dir.png")).unwrap();
        assert_eq!(save(&root, "", "dir.png", &bytes).unwrap().relative_path, "dir 1.png");
    }

    #[test]
    fn save_attachment_creates_missing_folders() {
        let (_temp, root) = fixture();
        let saved = save(&root, "attachments/2026", "a.png", &png()).unwrap();
        assert_eq!(saved.relative_path, "attachments/2026/a.png");
        assert!(root.join("attachments/2026/a.png").is_file());
        assert_eq!(
            save(&root, "attachments\\2026", "a.png", &png()).unwrap().relative_path,
            "attachments/2026/a 1.png"
        );
        fs::write(root.join("file"), b"x").unwrap();
        assert_eq!(save(&root, "file", "a.png", &png()), Err("invalid_attachment_folder"));
    }

    #[test]
    fn save_attachment_rejects_traversal_and_invalid_names() {
        let (_temp, root) = fixture();
        let bytes = png();
        for folder in ["..", "../outside", "a/../b", "/abs", "C:/Windows", ".obsidian", "a//b", "a/", "con"] {
            assert_eq!(save(&root, folder, "a.png", &bytes), Err("invalid_attachment_folder"), "{folder}");
        }
        for name in ["../a.png", "a/b.png", "a\\b.png", ".hidden.png", "a[1].png", "a#b.png", "a|b.png", "nul.png", "", "a.png "] {
            assert_eq!(save(&root, "", name, &bytes), Err("invalid_attachment_name"), "{name}");
        }
        assert_eq!(save(&root, "", &format!("{}.png", "a".repeat(200)), &bytes), Err("invalid_attachment_name"));
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    }

    #[test]
    fn save_attachment_rejects_types_sizes_and_stale_roots() {
        let (_temp, root) = fixture();
        let bytes = png();
        for name in ["a.svg", "a.pdf", "a.txt", "a.md", "noext"] {
            assert_eq!(save(&root, "", name, &bytes), Err("unsupported_attachment_type"), "{name}");
        }
        assert_eq!(save(&root, "", "a.jpg", &bytes), Err("invalid_attachment_format"));
        assert_eq!(save(&root, "", "a.png", b"not an image"), Err("invalid_attachment_format"));
        let mut large = bytes.clone();
        large.resize(MAX_UPLOAD_BYTES + 1, 0);
        assert_eq!(save(&root, "", "a.png", &large), Err("attachment_too_large"));
        assert_eq!(save_attachment(&root, "", "a.png", &bytes, ""), Err("invalid_attachment_request"));
        assert_eq!(save_attachment(&root, "", "a.png", &bytes, "/other"), Err("VAULT_CHANGED"));
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    }

    #[test]
    fn svg_attachments_are_read_as_text_images() {
        let (_temp, root) = fixture();
        fs::write(root.join("Plan.excalidraw.svg"), "<?xml version=\"1.0\"?>\n<SVG xmlns=\"http://www.w3.org/2000/svg\"/>").unwrap();
        fs::write(root.join("fake.svg"), b"\x89PNG not svg").unwrap();
        fs::write(root.join("text.svg"), "hello").unwrap();
        let (mime, bytes) = read_attachment(&root, "Plan.excalidraw.svg").unwrap();
        assert_eq!(mime, "image/svg+xml");
        assert!(bytes.starts_with(b"<?xml"));
        assert_eq!(read_attachment(&root, "fake.svg"), Err("invalid_attachment_format"));
        assert_eq!(read_attachment(&root, "text.svg"), Err("invalid_attachment_format"));
    }

    #[test]
    fn export_drawing_replaces_sibling_image_atomically() {
        let (_temp, root) = fixture();
        let expected = display_path(&root);
        fs::create_dir(root.join("Plans")).unwrap();
        let path = export_drawing(&root, "Plans/Map.excalidraw.md", "png", &png(), &expected).unwrap();
        assert_eq!(path, "Plans/Map.excalidraw.png");
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>"#;
        assert_eq!(
            export_drawing(&root, "Plans/Map.excalidraw.md", "svg", svg, &expected).unwrap(),
            "Plans/Map.excalidraw.svg"
        );
        let other = {
            let mut bytes = Vec::new();
            image::RgbaImage::new(3, 3).write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png).unwrap();
            bytes
        };
        export_drawing(&root, "Plans/Map.excalidraw.md", "png", &other, &expected).unwrap();
        assert_eq!(fs::read(root.join("Plans/Map.excalidraw.png")).unwrap(), other);
        assert_no_staging(&root.join("Plans"));

        let bad_svg = br#"<svg><script>alert(1)</script></svg>"#;
        assert_eq!(export_drawing(&root, "Plans/Map.excalidraw.md", "svg", bad_svg, &expected), Err("invalid_attachment_format"));
        assert_eq!(export_drawing(&root, "Plans/Map.md", "png", &png(), &expected), Err("invalid_drawing_export"));
        assert_eq!(export_drawing(&root, "../Map.excalidraw.md", "png", &png(), &expected), Err("invalid_drawing_export"));
        assert_eq!(export_drawing(&root, "Plans/Map.excalidraw.md", "gif", &png(), &expected), Err("invalid_drawing_export"));
        assert_eq!(export_drawing(&root, "Missing/Map.excalidraw.md", "png", &png(), &expected), Err("invalid_drawing_export"));
        assert_eq!(export_drawing(&root, "Plans/Map.excalidraw.md", "png", &png(), "/other"), Err("VAULT_CHANGED"));
        fs::create_dir(root.join("Plans/Dir.excalidraw.png")).unwrap();
        assert_eq!(export_drawing(&root, "Plans/Dir.excalidraw.md", "png", &png(), &expected), Err("invalid_drawing_export"));
    }

    #[test]
    fn gallery_lists_direct_images_only() {
        let (_temp, root) = fixture();
        let gallery = root.join("2_images");
        fs::create_dir_all(gallery.join("nested")).unwrap();
        for name in ["b.PNG", "a.jpg", "c.webp", "d.gif", "e.bmp", "f.jpeg"] {
            fs::write(gallery.join(name), b"x").unwrap();
        }
        for name in [
            "a.jpg.sidecar.md",
            "doc.pdf",
            "notes.md",
            "scan.tiff",
            "x.svg",
            ".hidden.png",
        ] {
            fs::write(gallery.join(name), b"x").unwrap();
        }
        fs::write(gallery.join("nested").join("deep.png"), b"x").unwrap();
        fs::create_dir(gallery.join("folder.png")).unwrap();

        let images = list_folder_images(&root, "2_images").unwrap();
        let paths: Vec<_> = images
            .iter()
            .map(|image| image.relative_path.as_str())
            .collect();
        assert_eq!(
            paths,
            [
                "2_images/a.jpg",
                "2_images/b.PNG",
                "2_images/c.webp",
                "2_images/d.gif",
                "2_images/e.bmp",
                "2_images/f.jpeg"
            ]
        );
        let first = &images[0];
        assert_eq!(first.name, "a.jpg");
        assert_eq!(first.size_bytes, 1);
        assert!(first.created_at.ends_with('Z') && first.modified_at.ends_with('Z'));
        assert!(chrono::DateTime::parse_from_rfc3339(&first.created_at).is_ok());
        let json = serde_json::to_value(first).unwrap();
        for key in [
            "relativePath",
            "name",
            "modifiedAt",
            "createdAt",
            "sizeBytes",
        ] {
            assert!(json.get(key).is_some(), "{key}");
        }
        assert_eq!(
            list_folder_images(&root, "2_images\\nested").unwrap().len(),
            1
        );
    }

    #[test]
    fn gallery_accepts_root_and_rejects_invalid_folders() {
        let (_temp, root) = fixture();
        fs::write(root.join("top.png"), b"x").unwrap();
        fs::create_dir(root.join(".obsidian")).unwrap();
        fs::write(root.join(".obsidian").join("i.png"), b"x").unwrap();
        fs::create_dir(root.join("Folder")).unwrap();
        fs::write(root.join("file.md"), b"x").unwrap();

        let images = list_folder_images(&root, "").unwrap();
        assert_eq!(images.len(), 1);
        assert_eq!(images[0].relative_path, "top.png");
        for folder in [
            "..",
            "Folder/..",
            "../outside",
            "/Folder",
            "Folder/",
            "C:/Windows",
            "C:\\Windows",
            ".obsidian",
            ".git",
            ".trash",
            "Folder/./x",
        ] {
            assert_eq!(
                list_folder_images(&root, folder),
                Err("invalid_gallery_folder"),
                "{folder}"
            );
        }
        assert_eq!(
            list_folder_images(&root, "Missing"),
            Err("gallery_folder_not_found")
        );
        assert_eq!(
            list_folder_images(&root, "file.md"),
            Err("gallery_folder_not_found")
        );
        assert_eq!(
            list_folder_images(&root.join("absent"), ""),
            Err("gallery_unavailable")
        );
    }

    #[test]
    fn gallery_result_is_capped() {
        let (_temp, root) = fixture();
        for index in 0..MAX_GALLERY_IMAGES + 3 {
            fs::write(root.join(format!("{index:05}.png")), b"x").unwrap();
        }
        let images = list_folder_images(&root, "").unwrap();
        assert_eq!(images.len(), MAX_GALLERY_IMAGES);
        assert_eq!(images[0].name, "00000.png");
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn gallery_skips_and_rejects_links() {
        #[cfg(unix)]
        use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
        #[cfg(windows)]
        use std::os::windows::fs::{symlink_dir, symlink_file};

        let (_temp, root) = fixture();
        let (_outside_temp, outside) = fixture();
        fs::write(outside.join("secret.png"), b"x").unwrap();
        fs::write(root.join("real.png"), b"x").unwrap();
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
        symlink_file(outside.join("secret.png"), root.join("link.png")).unwrap();
        assert_eq!(
            list_folder_images(&root, "Linked"),
            Err("invalid_gallery_folder")
        );
        let names: Vec<_> = list_folder_images(&root, "")
            .unwrap()
            .into_iter()
            .map(|image| image.name)
            .collect();
        assert_eq!(names, ["real.png"]);
    }
}

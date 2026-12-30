use std::fs::{self, File};
use std::io::{Cursor, Read};
use std::path::Path;

use image::{ImageFormat, ImageReader};
use serde::Serialize;

use super::vault::{display_path, is_link, is_public_component, public_folder_path};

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
            || !attachment_mime(name).is_some_and(|mime| mime.starts_with("image/"))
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
        _ => None,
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
    } else {
        let format = image::guess_format(&bytes).map_err(|_| "invalid_attachment_format")?;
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
        let (width, height) = ImageReader::with_format(Cursor::new(&bytes), format)
            .into_dimensions()
            .map_err(|_| "invalid_attachment_format")?;
        if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
            return Err("attachment_too_large");
        }
    }
    Ok((mime, bytes))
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

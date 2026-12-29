use std::fs::{self, File};
use std::io::{Cursor, Read};
use std::path::Path;

use image::{ImageFormat, ImageReader};

use super::vault::{is_link, is_public_component, public_folder_path};

const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_PIXELS: u64 = 32_000_000;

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

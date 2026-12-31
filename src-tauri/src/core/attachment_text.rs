use std::io::Cursor;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver};

use image::{imageops::FilterType, GrayImage, ImageReader};
use lopdf::{Document, LoadOptions};

use super::attachments::{attachment_mime, read_attachment};

pub const BATCH_SIZE: usize = 32;
const MAX_OCR_CHARS: usize = 16_000;
const MAX_PDF_CHARS: usize = 100_000;
const MAX_PDF_PAGES: usize = 500;
const MAX_PDF_STREAM_BYTES: usize = 8 * 1024 * 1024;

pub struct Job {
    pub id: i64,
    pub path: String,
    pub modified_at: String,
    pub size: u64,
}

pub enum Outcome {
    Text(Job, Result<String, &'static str>),
    OcrUnavailable,
}

pub fn start(root: PathBuf, jobs: Vec<Job>) -> Result<Receiver<Outcome>, String> {
    let (send, receive) = mpsc::channel();
    std::thread::Builder::new()
        .name("attachment-text".into())
        .spawn(move || {
            let mut ocr = None;
            for job in jobs {
                let result = if attachment_mime(&job.path) == Some("application/pdf") {
                    read_attachment(&root, &job.path).and_then(|(_, bytes)| extract_pdf(&bytes))
                } else if attachment_mime(&job.path) == Some(super::attachments::SVG_MIME) {
                    // Listed and previewed, but no text indexing (V5 choice).
                    Ok(String::new())
                } else {
                    if ocr.is_none() {
                        let engine = platform::Engine::new();
                        if engine.is_err() && send.send(Outcome::OcrUnavailable).is_err() {
                            break;
                        }
                        ocr = Some(engine);
                    }
                    let Some(Ok(engine)) = &ocr else { continue };
                    read_attachment(&root, &job.path)
                        .and_then(|(_, bytes)| grayscale(&bytes, engine.max_dimension))
                        .and_then(|image| engine.recognize(&image))
                        .map(|text| text.chars().take(MAX_OCR_CHARS).collect())
                };
                if send.send(Outcome::Text(job, result)).is_err() {
                    break;
                }
            }
        })
        .map_err(|_| "attachment_text_worker_unavailable".to_owned())?;
    Ok(receive)
}

fn extract_pdf(bytes: &[u8]) -> Result<String, &'static str> {
    let document = Document::load_mem_with_options(
        bytes,
        LoadOptions::with_max_decompressed_size(MAX_PDF_STREAM_BYTES),
    )
    .map_err(|_| "pdf_unreadable")?;
    if document.is_encrypted() || document.was_encrypted() {
        return Err("pdf_encrypted");
    }

    let pages = document.page_iter().take(MAX_PDF_PAGES + 1).count();
    if pages == 0 || pages > MAX_PDF_PAGES {
        return Err("pdf_page_count_unsupported");
    }
    let mut text = String::new();
    let mut remaining = MAX_PDF_CHARS;
    for page in 1..=pages as u32 {
        let extracted = document
            .extract_text_with_limit(&[page], MAX_PDF_STREAM_BYTES)
            .map_err(|_| "pdf_text_unreadable")?;
        for character in extracted
            .trim()
            .chars()
            .chain(std::iter::once('\n'))
            .take(remaining)
        {
            text.push(character);
            remaining -= 1;
        }
        if remaining == 0 {
            break;
        }
    }
    text.truncate(text.trim_end().len());
    Ok(text)
}

fn grayscale(bytes: &[u8], max_dimension: u32) -> Result<GrayImage, &'static str> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "ocr_invalid_image")?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(160 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|_| "ocr_invalid_image")?;
    let scaled = if decoded.width().max(decoded.height()) > max_dimension {
        decoded.resize(max_dimension, max_dimension, FilterType::Triangle)
    } else {
        decoded
    };
    let mut gray = scaled.to_luma_alpha8();
    for pixel in gray.pixels_mut() {
        let [luma, alpha] = pixel.0;
        pixel.0[0] = (255 - (255 - u16::from(luma)) * u16::from(alpha) / 255) as u8;
    }
    Ok(GrayImage::from_fn(gray.width(), gray.height(), |x, y| {
        image::Luma([gray.get_pixel(x, y).0[0]])
    }))
}

#[cfg(windows)]
mod platform {
    use image::GrayImage;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() };
        }
    }

    pub struct Engine {
        inner: OcrEngine,
        pub max_dimension: u32,
        _apartment: Apartment,
    }

    impl Engine {
        pub fn new() -> windows::core::Result<Self> {
            unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
            let apartment = Apartment;
            let inner = OcrEngine::TryCreateFromUserProfileLanguages().or_else(|_| {
                let languages = OcrEngine::AvailableRecognizerLanguages()?;
                OcrEngine::TryCreateFromLanguage(&languages.GetAt(0)?)
            })?;
            Ok(Self {
                inner,
                max_dimension: OcrEngine::MaxImageDimension()?.min(2800),
                _apartment: apartment,
            })
        }

        pub fn recognize(&self, image: &GrayImage) -> Result<String, &'static str> {
            let recognize = || -> windows::core::Result<String> {
                let writer = DataWriter::new()?;
                writer.WriteBytes(image.as_raw())?;
                let bitmap = SoftwareBitmap::Create(
                    BitmapPixelFormat::Gray8,
                    image.width() as i32,
                    image.height() as i32,
                )?;
                bitmap.CopyFromBuffer(&writer.DetachBuffer()?)?;
                Ok(self
                    .inner
                    .RecognizeAsync(&bitmap)?
                    .join()?
                    .Text()?
                    .to_string_lossy())
            };
            recognize().map_err(|_| "ocr_recognition_failed")
        }
    }
}

#[cfg(unix)]
mod platform {
    use std::io::{self, Read, Seek, Write};
    use std::process::{Command, Stdio};
    use std::time::Duration;

    use image::GrayImage;
    use wait_timeout::ChildExt;

    pub struct Engine {
        languages: String,
        pub max_dimension: u32,
    }

    impl Engine {
        pub fn new() -> io::Result<Self> {
            let output = Command::new("tesseract")
                .arg("--list-langs")
                .stderr(Stdio::null())
                .output()?;
            let available = String::from_utf8_lossy(&output.stdout);
            let languages = ["fra", "eng"]
                .into_iter()
                .filter(|lang| available.lines().any(|line| line.trim() == *lang))
                .collect::<Vec<_>>()
                .join("+");
            if !output.status.success() || languages.is_empty() {
                return Err(io::Error::other(
                    "Tesseract needs French or English language data",
                ));
            }
            Ok(Self {
                languages,
                max_dimension: 2800,
            })
        }

        pub fn recognize(&self, image: &GrayImage) -> Result<String, &'static str> {
            let recognize = || -> io::Result<String> {
                let mut input = tempfile::tempfile()?;
                write!(input, "P5\n{} {}\n255\n", image.width(), image.height())?;
                input.write_all(image.as_raw())?;
                input.rewind()?;
                let mut output = tempfile::tempfile()?;
                let mut child = Command::new("tesseract")
                    .args([
                        "stdin",
                        "stdout",
                        "-l",
                        &self.languages,
                        "--dpi",
                        "150",
                        "--psm",
                        "11",
                    ])
                    .env("OMP_THREAD_LIMIT", "1")
                    .stdin(input)
                    .stdout(output.try_clone()?)
                    .stderr(Stdio::null())
                    .spawn()?;
                match child.wait_timeout(Duration::from_secs(20)) {
                    Ok(Some(status)) if status.success() => {}
                    Ok(Some(_)) => return Err(io::Error::other("Tesseract failed")),
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(io::Error::other("Tesseract timed out"));
                    }
                }
                output.rewind()?;
                let mut bytes = Vec::new();
                output.take(64 * 1024).read_to_end(&mut bytes)?;
                Ok(String::from_utf8_lossy(&bytes).into_owned())
            };
            recognize().map_err(|_| "ocr_recognition_failed")
        }
    }
}

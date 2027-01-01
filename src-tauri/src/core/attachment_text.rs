use std::collections::HashMap;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use image::{imageops::FilterType, DynamicImage, GrayImage, ImageReader};
use lopdf::{Document, LoadOptions, ObjectId};
use serde::{Deserialize, Serialize};

use super::attachments::{attachment_mime, read_attachment, SVG_MIME};
use super::ocr::{Engine, OcrConfig, OcrError};

pub const BATCH_SIZE: usize = 32;
const MAX_OCR_CHARS: usize = 16_000;
const MAX_PDF_CHARS: usize = 100_000;
const MAX_PDF_PAGES: usize = 500;
const MAX_PDF_STREAM_BYTES: usize = 8 * 1024 * 1024;
/// A page with fewer letters/digits than this is considered scanned.
const MIN_PAGE_TEXT_CHARS: usize = 16;
/// Images smaller than this (pixels) on a scanned page are decoration, not text.
const MIN_OCR_IMAGE_PIXELS: i64 = 200 * 200;
const MAX_OCR_IMAGES_PER_PAGE: usize = 4;
const MAX_OCR_PAGES_PER_PDF: usize = 50;
/// Whole-file budget (text extraction + OCR of every page).
pub const FILE_TIMEOUT: Duration = Duration::from_secs(180);

pub struct Job {
    pub id: i64,
    pub path: String,
    pub modified_at: String,
    pub size: u64,
}

/// Text of one PDF page (`number` ≥ 1) or of a whole image (`number` = 0).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Page {
    pub number: u32,
    /// Combined display/cache text retained for backward-compatible snippets.
    pub text: String,
    pub ocr: bool,
    #[serde(default)]
    pub native_text: String,
    #[serde(default)]
    pub ocr_text: String,
    #[serde(default)]
    pub source_type: String,
    #[serde(default)]
    pub confidence: Option<f32>,
    #[serde(default)]
    pub bbox: Option<[f32; 4]>,
}

/// Why a PDF kept pages without OCR: engine missing (retried each session) or file
/// over the configured size limit.
pub const OCR_MISSING_ENGINE: u8 = 1;
pub const OCR_MISSING_TOO_LARGE: u8 = 2;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Extracted {
    pub pages: Vec<Page>,
    pub ocr_missing: u8,
}

impl Extracted {
    pub fn image(text: impl Into<String>) -> Self {
        let text = text.into();
        Self {
            pages: vec![Page {
                number: 0,
                text: text.clone(),
                ocr: true,
                native_text: String::new(),
                ocr_text: text,
                source_type: "image".to_owned(),
                confidence: None,
                bbox: None,
            }],
            ocr_missing: 0,
        }
    }
}

pub enum Outcome {
    Text(Job, Result<Extracted, &'static str>),
    OcrUnavailable,
}

/// One background thread per vault (bounded concurrency: a single OCR recognition at
/// a time). Dropping the receiver or raising `cancel` stops it.
pub fn start(
    root: PathBuf,
    jobs: Vec<Job>,
    config: OcrConfig,
    cancel: Arc<AtomicBool>,
) -> Result<Receiver<Outcome>, String> {
    let (send, receive) = mpsc::channel();
    std::thread::Builder::new()
        .name("attachment-text".into())
        .spawn(move || run(root, jobs, config, cancel, send))
        .map_err(|_| "attachment_text_worker_unavailable".to_owned())?;
    Ok(receive)
}

struct Ocr {
    config: OcrConfig,
    engine: Option<Result<Engine, OcrError>>,
    reported: bool,
}

impl Ocr {
    fn engine(&mut self) -> Option<&Engine> {
        self.engine
            .get_or_insert_with(|| Engine::detect(&self.config))
            .as_ref()
            .ok()
            .filter(|engine| !matches!(engine, Engine::Noop))
    }

    fn unavailable(&self) -> bool {
        matches!(self.engine, Some(Err(_)) | Some(Ok(Engine::Noop)))
    }
}

fn run(
    root: PathBuf,
    jobs: Vec<Job>,
    config: OcrConfig,
    cancel: Arc<AtomicBool>,
    send: Sender<Outcome>,
) {
    let mut ocr = Ocr {
        config,
        engine: None,
        reported: false,
    };
    for job in jobs {
        if cancel.load(Ordering::Acquire) {
            return;
        }
        let deadline = Instant::now() + FILE_TIMEOUT;
        let mime = attachment_mime(&job.path);
        let result = if mime == Some("application/pdf") {
            let allow_ocr = job.size <= ocr.config.max_file_bytes;
            read_attachment(&root, &job.path)
                .and_then(|(_, bytes)| extract_pdf(&bytes, &mut ocr, allow_ocr, &cancel, deadline))
        } else if mime == Some(SVG_MIME) {
            // Listed and previewed, but no text indexing (V5 choice).
            Ok(Extracted::default())
        } else if job.size > ocr.config.max_file_bytes {
            Err("ocr_file_too_large")
        } else {
            match ocr.engine() {
                Some(engine) => read_attachment(&root, &job.path)
                    .and_then(|(_, bytes)| decode_image(&bytes))
                    .map(|image| grayscale(image, engine.max_dimension()))
                    .and_then(|image| {
                        engine
                            .recognize(&image, &cancel, "image", None, deadline)
                            .map_err(|error| error.code())
                    })
                    .map(|result| {
                        let mut extracted = Extracted::image(clean(&result.text(), MAX_OCR_CHARS));
                        extracted.pages[0].confidence = average_confidence(&result);
                        extracted.pages[0].bbox = result.blocks.iter().find_map(|block| block.bbox);
                        extracted
                    }),
                None => Err("ocr_unavailable"),
            }
        };
        if ocr.unavailable() && !ocr.reported {
            ocr.reported = true;
            if send.send(Outcome::OcrUnavailable).is_err() {
                return;
            }
        }
        match result {
            // Images wait for an engine; cancelled work is simply dropped.
            Err("ocr_unavailable" | "ocr_cancelled") => continue,
            _ if cancel.load(Ordering::Acquire) => return,
            result => {
                if send.send(Outcome::Text(job, result)).is_err() {
                    return;
                }
            }
        }
    }
}

fn clean(text: &str, limit: usize) -> String {
    let mut cleaned = text.trim().chars().take(limit).collect::<String>();
    cleaned.truncate(cleaned.trim_end().len());
    cleaned
}

fn average_confidence(result: &crate::core::ocr::OcrResult) -> Option<f32> {
    let mut scores = result.blocks.iter().filter_map(|block| block.confidence);
    let first = scores.next()?;
    let (sum, count) = scores.fold((first, 1usize), |(sum, count), score| {
        (sum + score, count + 1)
    });
    Some(sum / count as f32)
}

fn extract_pdf(
    bytes: &[u8],
    ocr: &mut Ocr,
    allow_ocr: bool,
    cancel: &AtomicBool,
    deadline: Instant,
) -> Result<Extracted, &'static str> {
    let document = Document::load_mem_with_options(
        bytes,
        LoadOptions::with_max_decompressed_size(MAX_PDF_STREAM_BYTES),
    )
    .map_err(|_| "pdf_unreadable")?;
    if document.is_encrypted() || document.was_encrypted() {
        return Err("pdf_encrypted");
    }
    let pages = document.get_pages();
    if pages.is_empty() || pages.len() > MAX_PDF_PAGES {
        return Err("pdf_page_count_unsupported");
    }
    let mut extracted = Extracted::default();
    let mut remaining = MAX_PDF_CHARS;
    let mut ocr_pages = 0;
    // Reuse exact decoded image results within a PDF. The recognition result is
    // copied to every referencing page, so page-level search remains complete.
    let mut recognized_images = HashMap::<[u8; 32], crate::core::ocr::OcrResult>::new();
    for (number, page_id) in pages {
        if cancel.load(Ordering::Acquire) {
            return Err("ocr_cancelled");
        }
        let mut text = document
            .extract_text_with_limit(&[number], MAX_PDF_STREAM_BYTES)
            .map(|text| clean(&text, remaining))
            .unwrap_or_default();
        let native_text = text.clone();
        let mut ocr_text = String::new();
        let mut confidence = None;
        let mut bbox = None;
        let mut used_ocr = false;
        let letters = text.chars().filter(|c| c.is_alphanumeric()).count();
        if letters < MIN_PAGE_TEXT_CHARS && remaining > text.chars().count() {
            let candidates = large_images(&document, page_id);
            if !candidates.is_empty() {
                if !allow_ocr || ocr_pages >= MAX_OCR_PAGES_PER_PDF || Instant::now() >= deadline {
                    extracted.ocr_missing = extracted.ocr_missing.max(OCR_MISSING_TOO_LARGE);
                } else if let Some(engine) = ocr.engine() {
                    ocr_pages += 1;
                    for image_id in candidates {
                        let Some(image) =
                            decode_pdf_image(&document, image_id, engine.max_dimension())
                        else {
                            continue;
                        };
                        let digest = ocr_image_digest(&image);
                        let result = match recognized_images.get(&digest).cloned() {
                            Some(result) => Ok(result),
                            None => engine
                                .recognize(&image, cancel, "pdf_image", Some(number), deadline)
                                .map(|result| {
                                    recognized_images.insert(digest, result.clone());
                                    result
                                }),
                        };
                        match result {
                            Ok(result) => {
                                let recognized = clean(&result.text(), MAX_OCR_CHARS);
                                if !recognized.is_empty() {
                                    if !ocr_text.is_empty() {
                                        ocr_text.push('\n');
                                    }
                                    ocr_text.push_str(&recognized);
                                    if !text.is_empty() {
                                        text.push('\n');
                                    }
                                    text.push_str(&recognized);
                                    used_ocr = true;
                                    confidence = average_confidence(&result);
                                    bbox = result.blocks.iter().find_map(|block| block.bbox);
                                }
                            }
                            Err(crate::core::ocr::OcrError::Cancelled) => {
                                return Err("ocr_cancelled")
                            }
                            Err(_) => {}
                        }
                    }
                    text = clean(&text, remaining);
                } else {
                    extracted.ocr_missing = OCR_MISSING_ENGINE;
                }
            }
        }
        remaining -= text.chars().count().min(remaining);
        extracted.pages.push(Page {
            number,
            text,
            ocr: used_ocr,
            native_text,
            ocr_text,
            source_type: if used_ocr { "pdf_image" } else { "pdf_text" }.to_owned(),
            confidence,
            bbox,
        });
        if remaining == 0 {
            break;
        }
    }
    Ok(extracted)
}

fn ocr_image_digest(image: &GrayImage) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(&image.width().to_le_bytes());
    hasher.update(&image.height().to_le_bytes());
    hasher.update(image.as_raw());
    *hasher.finalize().as_bytes()
}

/// Image XObjects large enough to contain text, largest first, without decoding.
fn large_images(document: &Document, page_id: ObjectId) -> Vec<ObjectId> {
    let Ok(images) = document.get_page_images(page_id) else {
        return Vec::new();
    };
    let mut images = images
        .into_iter()
        .filter(|image| image.width.saturating_mul(image.height) >= MIN_OCR_IMAGE_PIXELS)
        .map(|image| (image.width.saturating_mul(image.height), image.id))
        .collect::<Vec<_>>();
    images.sort_by(|a, b| b.0.cmp(&a.0));
    images.dedup_by_key(|image| image.1);
    images
        .into_iter()
        .take(MAX_OCR_IMAGES_PER_PAGE)
        .map(|image| image.1)
        .collect()
}

/// JPEG (`DCTDecode`) and raw/Flate gray, RGB or CMYK samples (8 bits) or 1-bit masks.
/// JPX, JBIG2 and CCITT scans are skipped (name and other pages stay searchable).
fn decode_pdf_image(document: &Document, id: ObjectId, max_dimension: u32) -> Option<GrayImage> {
    let stream = document.get_object(id).ok()?.as_stream().ok()?;
    let dict = &stream.dict;
    let filters: Vec<Vec<u8>> = match dict.get(b"Filter") {
        Ok(lopdf::Object::Name(name)) => vec![name.clone()],
        Ok(lopdf::Object::Array(items)) => items
            .iter()
            .filter_map(|item| item.as_name().ok().map(<[u8]>::to_vec))
            .collect(),
        _ => Vec::new(),
    };
    if filters.last().map(Vec::as_slice) == Some(b"DCTDecode".as_slice()) {
        if filters.len() != 1 {
            return None;
        }
        let image = decode_image(&stream.content).ok()?;
        return Some(grayscale(image, max_dimension));
    }
    if !filters
        .iter()
        .all(|filter| filter.as_slice() == b"FlateDecode")
    {
        return None;
    }
    let width = u32::try_from(dict.get(b"Width").ok()?.as_i64().ok()?).ok()?;
    let height = u32::try_from(dict.get(b"Height").ok()?.as_i64().ok()?).ok()?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 40_000_000 {
        return None;
    }
    let data = if filters.is_empty() {
        stream.content.clone()
    } else {
        stream
            .decompressed_content_with_limit(MAX_PDF_STREAM_BYTES * 8)
            .ok()?
    };
    let bits = dict
        .get(b"BitsPerComponent")
        .and_then(lopdf::Object::as_i64)
        .unwrap_or(if dict.has(b"ImageMask") { 1 } else { 8 });
    let pixels = (width as usize) * (height as usize);
    let gray = match bits {
        1 => {
            let stride = (width as usize).div_ceil(8);
            if data.len() < stride * height as usize {
                return None;
            }
            GrayImage::from_fn(width, height, |x, y| {
                let byte = data[y as usize * stride + x as usize / 8];
                image::Luma([if byte & (0x80 >> (x % 8)) != 0 {
                    255
                } else {
                    0
                }])
            })
        }
        8 => {
            let components = data.len() / pixels.max(1);
            if !matches!(components, 1 | 3 | 4) {
                return None;
            }
            GrayImage::from_fn(width, height, |x, y| {
                let offset = (y as usize * width as usize + x as usize) * components;
                let sample = &data[offset..offset + components];
                let value = match components {
                    1 => sample[0],
                    3 => {
                        ((u32::from(sample[0]) * 299
                            + u32::from(sample[1]) * 587
                            + u32::from(sample[2]) * 114)
                            / 1000) as u8
                    }
                    _ => {
                        let ink = u32::from(sample[3])
                            + (u32::from(sample[0]) + u32::from(sample[1]) + u32::from(sample[2]))
                                / 3;
                        255 - ink.min(255) as u8
                    }
                };
                image::Luma([value])
            })
        }
        _ => return None,
    };
    Some(grayscale(DynamicImage::ImageLuma8(gray), max_dimension))
}

fn decode_image(bytes: &[u8]) -> Result<DynamicImage, &'static str> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "ocr_invalid_image")?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(160 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map_err(|_| "ocr_invalid_image")
}

fn grayscale(decoded: DynamicImage, max_dimension: u32) -> GrayImage {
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
    GrayImage::from_fn(gray.width(), gray.height(), |x, y| {
        image::Luma([gray.get_pixel(x, y).0[0]])
    })
}

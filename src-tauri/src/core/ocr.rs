//! Optional local OCR for images and scanned PDF image XObjects. The provider
//! boundary is shared by desktop and server and deliberately contains no Tauri API.
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(test)]
use std::sync::Arc;
#[cfg(feature = "ocr-onnx")]
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use image::GrayImage;
use serde::Serialize;
use sha2::{Digest, Sha256};

const DET_MODEL: &str = "det.onnx";
const REC_MODEL: &str = "rec.onnx";
const REC_CONFIG: &str = "rec-inference.yml";
const DET_SHA256: &str = "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d";
const REC_SHA256: &str = "7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498";
const REC_CONFIG_SHA256: &str = "0bbe984570f597af3638e50bdf2e8276f3ab26a61966096538b3b0d1849f5c84";
#[cfg(feature = "ocr-onnx")]
const DET_INPUT_LIMIT: u32 = 960;
#[cfg(feature = "ocr-onnx")]
const MAX_DETECTIONS: usize = 1000;
#[cfg(feature = "ocr-onnx")]
const DB_THRESHOLD: f32 = 0.3;
#[cfg(feature = "ocr-onnx")]
const DB_BOX_THRESHOLD: f32 = 0.6;
#[cfg(feature = "ocr-onnx")]
const REC_HEIGHT: u32 = 48;
#[cfg(feature = "ocr-onnx")]
const REC_WIDTH: u32 = 320;

pub const DEFAULT_MAX_FILE_MB: u32 = 25;
/// `read_attachment` never reads more than 64 MiB.
pub const MAX_FILE_MB_LIMIT: u32 = 64;
/// Maximum file size for OCR (MB), read by both shells at startup.
pub const ENV_MAX_FILE_MB: &str = "LGO_SIDIAN_OCR_MAX_FILE_MB";
/// Optional local model bundle location. The path is never included in status/errors.
pub const ENV_MODELS_DIR: &str = "LGO_SIDIAN_OCR_MODELS_DIR";

#[derive(Debug, Clone, PartialEq)]
pub struct OcrInput {
    pub image: GrayImage,
    /// `image` or `pdf_image`; complete PDF page rasterization is not performed.
    pub source_type: &'static str,
    /// 1-based PDF page; absent for an image attachment.
    pub page: Option<u32>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OcrBlock {
    pub text: String,
    pub confidence: Option<f32>,
    /// Normalized [left, top, right, bottom] coordinates, when supplied.
    pub bbox: Option<[f32; 4]>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct OcrResult {
    pub blocks: Vec<OcrBlock>,
}

impl OcrResult {
    pub fn text(&self) -> String {
        self.blocks
            .iter()
            .map(|block| block.text.as_str())
            .filter(|text| !text.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OcrError {
    Unavailable,
    ModelsMissing,
    ModelsInvalid,
    RuntimeMissing,
    UnsupportedPlatform,
    Cancelled,
    TimedOut,
    RecognitionFailed,
}

impl OcrError {
    pub const fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "ocr_engine_unavailable",
            Self::ModelsMissing => "ocr_models_missing",
            Self::ModelsInvalid => "ocr_models_invalid",
            Self::RuntimeMissing => "ocr_runtime_missing",
            Self::UnsupportedPlatform => "ocr_unsupported_platform",
            Self::Cancelled => "ocr_cancelled",
            Self::TimedOut => "ocr_timeout",
            Self::RecognitionFailed => "ocr_recognition_failed",
        }
    }
}

/// All recognition engines implement the same local, cancellable contract.
pub trait OcrProvider: Send + Sync {
    fn engine(&self) -> &'static str;
    fn languages(&self) -> Vec<String> {
        Vec::new()
    }
    fn max_dimension(&self) -> u32 {
        2800
    }
    fn recognize(
        &self,
        input: &OcrInput,
        cancel: &AtomicBool,
        deadline: Instant,
    ) -> Result<OcrResult, OcrError>;
}

#[derive(Default)]
pub struct NoopOcrProvider;

impl OcrProvider for NoopOcrProvider {
    fn engine(&self) -> &'static str {
        "none"
    }

    fn recognize(
        &self,
        _input: &OcrInput,
        _cancel: &AtomicBool,
        _deadline: Instant,
    ) -> Result<OcrResult, OcrError> {
        Err(OcrError::Unavailable)
    }
}

#[cfg(test)]
pub type MockOcrProvider =
    Arc<dyn Fn(&OcrInput, &AtomicBool, Instant) -> Result<OcrResult, OcrError> + Send + Sync>;

/// Runtime configuration handed to the background worker.
#[derive(Clone)]
pub struct OcrConfig {
    pub max_file_bytes: u64,
    /// Use the system engine (Windows.Media.Ocr; no effect elsewhere).
    pub system_engine: bool,
    pub models_dir: Option<std::path::PathBuf>,
    #[cfg(test)]
    pub mock_provider: Option<MockOcrProvider>,
}

impl Default for OcrConfig {
    fn default() -> Self {
        Self::with_max_file_mb(DEFAULT_MAX_FILE_MB)
    }
}

impl OcrConfig {
    pub fn with_max_file_mb(max_file_mb: u32) -> Self {
        Self {
            max_file_bytes: u64::from(max_file_mb.clamp(1, MAX_FILE_MB_LIMIT)) * 1024 * 1024,
            system_engine: true,
            models_dir: None,
            #[cfg(test)]
            mock_provider: None,
        }
    }

    /// `LGO_SIDIAN_OCR_MAX_FILE_MB` (1..=64, default 25).
    pub fn from_env() -> Self {
        let mut config = Self::with_max_file_mb(parse_max_file_mb(
            std::env::var(ENV_MAX_FILE_MB).ok().as_deref(),
        ));
        config.models_dir = std::env::var_os(ENV_MODELS_DIR)
            .filter(|path| !path.is_empty())
            .map(Into::into);
        config
    }

    pub fn max_file_mb(&self) -> u32 {
        (self.max_file_bytes / (1024 * 1024)) as u32
    }
}

fn parse_max_file_mb(raw: Option<&str>) -> u32 {
    let Some(raw) = raw else {
        return DEFAULT_MAX_FILE_MB;
    };
    match raw.trim().parse::<u32>() {
        Ok(value) if (1..=MAX_FILE_MB_LIMIT).contains(&value) => value,
        _ => {
            eprintln!(
                "{ENV_MAX_FILE_MB} ignored: 1..{MAX_FILE_MB_LIMIT} expected, default {DEFAULT_MAX_FILE_MB} MB used"
            );
            DEFAULT_MAX_FILE_MB
        }
    }
}

/// Read-only status shared by `get_ocr_status_cmd` and `GET /api/ocr/status`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrStatus {
    /// `onnx`, `windows`, or `none`; additive relative to the original status contract.
    pub engine: &'static str,
    pub languages: Vec<String>,
    pub max_file_mb: u32,
    /// Machine-readable reason; intentionally does not include the local model path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}

pub fn ocr_status(config: &OcrConfig) -> OcrStatus {
    #[allow(unused_mut)]
    let mut status = OcrStatus {
        engine: "none",
        languages: Vec::new(),
        max_file_mb: config.max_file_mb(),
        reason: Some(if config.models_dir.is_some() {
            "ocr_engine_unavailable"
        } else if cfg!(windows) {
            "ocr_engine_unavailable"
        } else {
            "ocr_unsupported_platform"
        }),
    };
    if config.models_dir.is_some() {
        match Engine::detect(config) {
            #[cfg(feature = "ocr-onnx")]
            Ok(Engine::Onnx(engine)) => {
                status.engine = "onnx";
                status.languages = engine.languages();
                status.reason = None;
            }
            Ok(_) => {}
            Err(reason) => status.reason = Some(reason.code()),
        }
        return status;
    }
    #[cfg(windows)]
    if config.system_engine {
        if let Ok(engine) = windows_ocr::Engine::new() {
            status.engine = "windows";
            status.languages = vec![engine.language()];
            status.reason = None;
        }
    }
    status
}

pub enum Engine {
    #[cfg(windows)]
    Windows(windows_ocr::Engine),
    #[cfg(feature = "ocr-onnx")]
    Onnx(OnnxProvider),
    #[cfg(test)]
    Mock(MockOcrProvider),
    Noop,
}

impl Engine {
    /// Configured ONNX models take precedence; an invalid configured bundle is not
    /// silently hidden by Windows.Media.Ocr. With no ONNX configuration, retain the
    /// existing Windows system-provider behavior.
    pub fn detect(config: &OcrConfig) -> Result<Self, OcrError> {
        #[cfg(test)]
        if let Some(mock) = &config.mock_provider {
            return Ok(Self::Mock(mock.clone()));
        }
        if let Some(models_dir) = config.models_dir.as_deref() {
            validate_bundle(models_dir)?;
            #[cfg(feature = "ocr-onnx")]
            {
                return OnnxProvider::load(models_dir).map(Self::Onnx);
            }
            #[cfg(not(feature = "ocr-onnx"))]
            {
                let _ = models_dir;
                return Err(OcrError::Unavailable);
            }
        }
        #[cfg(windows)]
        if config.system_engine {
            return windows_ocr::Engine::new()
                .map(Self::Windows)
                .map_err(|_| OcrError::Unavailable);
        }
        let _ = config;
        let _ = config;
        Ok(Self::Noop)
    }

    pub fn max_dimension(&self) -> u32 {
        match self {
            #[cfg(windows)]
            Self::Windows(engine) => engine.max_dimension,
            #[cfg(feature = "ocr-onnx")]
            Self::Onnx(_) => 2800,
            #[allow(unreachable_patterns)]
            _ => 2800,
        }
    }

    pub fn recognize(
        &self,
        image: &GrayImage,
        cancel: &AtomicBool,
        source_type: &'static str,
        page: Option<u32>,
        deadline: Instant,
    ) -> Result<OcrResult, OcrError> {
        if cancel.load(Ordering::Acquire) {
            return Err(OcrError::Cancelled);
        }
        if Instant::now() >= deadline {
            return Err(OcrError::TimedOut);
        }
        let input = OcrInput {
            image: image.clone(),
            source_type,
            page,
        };
        let result = match self {
            #[cfg(windows)]
            Self::Windows(engine) => engine.recognize(&input, cancel, deadline),
            #[cfg(feature = "ocr-onnx")]
            Self::Onnx(engine) => engine.recognize(&input, cancel, deadline),
            #[cfg(test)]
            Self::Mock(mock) => {
                let result = mock(&input, cancel, deadline);
                if cancel.load(Ordering::Acquire) {
                    return Err(OcrError::Cancelled);
                }
                result
            }
            Self::Noop => NoopOcrProvider.recognize(&input, cancel, deadline),
            #[allow(unreachable_patterns)]
            _ => {
                let _ = image;
                Err(OcrError::Unavailable)
            }
        };
        if cancel.load(Ordering::Acquire) {
            return Err(OcrError::Cancelled);
        }
        if Instant::now() >= deadline {
            return Err(OcrError::TimedOut);
        }
        result
    }
}

#[cfg(feature = "ocr-onnx")]
#[doc(hidden)]
pub struct OnnxProvider {
    detector: Mutex<ort::session::Session>,
    recognizer: Mutex<ort::session::Session>,
    charset: Vec<String>,
}

#[cfg(feature = "ocr-onnx")]
impl OnnxProvider {
    fn load(directory: &std::path::Path) -> Result<Self, OcrError> {
        ensure_onnx_runtime()?;
        let load = || -> Result<Self, OcrError> {
            let detector = ort::session::Session::builder()
                .and_then(|builder| builder.commit_from_file(directory.join(DET_MODEL)))
                .map_err(|_| OcrError::ModelsInvalid)?;
            let recognizer = ort::session::Session::builder()
                .and_then(|builder| builder.commit_from_file(directory.join(REC_MODEL)))
                .map_err(|_| OcrError::ModelsInvalid)?;
            validate_session_signature(&detector, [-1, 3, -1, -1], &[-1, 1, -1, -1])?;
            validate_session_signature(&recognizer, [-1, 3, 48, -1], &[-1, -1, 838])?;
            let yaml = std::fs::read_to_string(directory.join(REC_CONFIG))
                .map_err(|_| OcrError::ModelsInvalid)?;
            let documents = yaml_rust2::YamlLoader::load_from_str(&yaml)
                .map_err(|_| OcrError::ModelsInvalid)?;
            let chars = documents
                .first()
                .and_then(|doc| doc["PostProcess"]["character_dict"].as_vec())
                .ok_or(OcrError::ModelsInvalid)?;
            let charset = chars
                .iter()
                .map(|character| {
                    character
                        .as_str()
                        .map(str::to_owned)
                        .ok_or(OcrError::ModelsInvalid)
                })
                .collect::<Result<Vec<_>, _>>()?;
            // This release's graph has 838 CTC classes: blank, the 836
            // characters from its pinned inference config, and the trailing space.
            if charset.len() != 836 || charset.iter().any(|character| character.is_empty()) {
                return Err(OcrError::ModelsInvalid);
            }
            Ok(Self {
                detector: Mutex::new(detector),
                recognizer: Mutex::new(recognizer),
                charset,
            })
        };
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(load))
            .map_err(|_| OcrError::RuntimeMissing)?
    }

    fn recognize(
        &self,
        input: &OcrInput,
        cancel: &AtomicBool,
        deadline: Instant,
    ) -> Result<OcrResult, OcrError> {
        check_cancel_deadline(cancel, deadline)?;
        let source = &input.image;
        if source.width() == 0 || source.height() == 0 {
            return Err(OcrError::RecognitionFailed);
        }
        let (det_width, det_height) = det_dimensions(source.width(), source.height());
        let resized = image::imageops::resize(
            source,
            det_width,
            det_height,
            image::imageops::FilterType::Triangle,
        );
        let det_input = bgr_imagenet_tensor(&resized, det_width, det_height);
        let det_output = {
            let mut session = self
                .detector
                .lock()
                .map_err(|_| OcrError::RecognitionFailed)?;
            run_tensor(
                &mut session,
                [1, 3, det_height as i64, det_width as i64],
                det_input,
                cancel,
                deadline,
            )?
        };
        let boxes = db_boxes(
            &det_output.0,
            &det_output.1,
            source.width(),
            source.height(),
            det_width,
            det_height,
            cancel,
            deadline,
        )?;
        let mut blocks = Vec::with_capacity(boxes.len());
        for bbox in boxes {
            check_cancel_deadline(cancel, deadline)?;
            let crop = crop_box(source, bbox);
            if crop.width() == 0 || crop.height() == 0 {
                continue;
            }
            let (width, tensor) = rec_tensor(&crop);
            let rec_output = {
                let mut session = self
                    .recognizer
                    .lock()
                    .map_err(|_| OcrError::RecognitionFailed)?;
                run_tensor(
                    &mut session,
                    [1, 3, REC_HEIGHT as i64, width as i64],
                    tensor,
                    cancel,
                    deadline,
                )?
            };
            let (text, confidence) = decode_ctc(&rec_output.0, &rec_output.1, &self.charset)?;
            if !text.trim().is_empty() {
                blocks.push(OcrBlock {
                    text,
                    confidence: Some(confidence),
                    bbox: Some([
                        bbox[0] as f32 / source.width() as f32,
                        bbox[1] as f32 / source.height() as f32,
                        bbox[2] as f32 / source.width() as f32,
                        bbox[3] as f32 / source.height() as f32,
                    ]),
                });
            }
        }
        Ok(OcrResult { blocks })
    }
}

#[cfg(feature = "ocr-onnx")]
impl OcrProvider for OnnxProvider {
    fn engine(&self) -> &'static str {
        "onnx"
    }

    fn languages(&self) -> Vec<String> {
        vec!["en".to_owned(), "fr".to_owned()]
    }

    fn recognize(
        &self,
        input: &OcrInput,
        cancel: &AtomicBool,
        deadline: Instant,
    ) -> Result<OcrResult, OcrError> {
        OnnxProvider::recognize(self, input, cancel, deadline)
    }
}

fn validate_bundle(directory: &std::path::Path) -> Result<(), OcrError> {
    let files = [
        (DET_MODEL, DET_SHA256),
        (REC_MODEL, REC_SHA256),
        (REC_CONFIG, REC_CONFIG_SHA256),
    ];
    for (name, expected_hash) in files {
        let path = directory.join(name);
        let metadata = std::fs::metadata(&path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                OcrError::ModelsMissing
            } else {
                OcrError::ModelsInvalid
            }
        })?;
        if !metadata.is_file() || metadata.len() > 32 * 1024 * 1024 {
            return Err(OcrError::ModelsInvalid);
        }
        let bytes = std::fs::read(path).map_err(|_| OcrError::ModelsInvalid)?;
        let digest = Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        if digest != expected_hash {
            return Err(OcrError::ModelsInvalid);
        }
    }
    Ok(())
}

#[cfg(feature = "ocr-onnx")]
fn ensure_onnx_runtime() -> Result<(), OcrError> {
    static INITIALIZED: OnceLock<Result<(), OcrError>> = OnceLock::new();
    *INITIALIZED.get_or_init(|| {
        let library = std::env::var_os("ORT_DYLIB_PATH")
            .filter(|path| !path.is_empty())
            .map(std::path::PathBuf::from);
        #[cfg(windows)]
        let fallback = "onnxruntime.dll";
        #[cfg(target_os = "linux")]
        let fallback = "libonnxruntime.so";
        #[cfg(not(any(windows, target_os = "linux")))]
        let fallback = "libonnxruntime.so";
        let library_name = library
            .as_deref()
            .unwrap_or_else(|| std::path::Path::new(fallback));
        // Probe the library safely before ort touches its C API (which otherwise
        // panics when dynamic loading fails). The runtime is never downloaded.
        let loaded = unsafe { libloading::Library::new(library_name) };
        if loaded.is_err() {
            return Err(OcrError::RuntimeMissing);
        }
        drop(loaded);
        let init = || {
            ort::init_from(library_name.to_string_lossy())
                .with_telemetry(false)
                .commit()
                .map(|_| ())
                .map_err(|_| OcrError::RuntimeMissing)
        };
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(init))
            .unwrap_or(Err(OcrError::RuntimeMissing))
    })
}

#[cfg(feature = "ocr-onnx")]
fn validate_session_signature(
    session: &ort::session::Session,
    expected_input: [i64; 4],
    expected_output: &[i64],
) -> Result<(), OcrError> {
    if session.inputs.len() != 1
        || session.outputs.len() != 1
        || session.inputs[0].name != "x"
        || session.outputs[0].name != "fetch_name_0"
    {
        return Err(OcrError::ModelsInvalid);
    }
    let input_shape = session.inputs[0]
        .input_type
        .tensor_shape()
        .ok_or(OcrError::ModelsInvalid)?;
    if input_shape.len() != expected_input.len()
        || input_shape
            .iter()
            .zip(expected_input)
            .any(|(actual, expected)| expected != -1 && *actual != expected)
    {
        return Err(OcrError::ModelsInvalid);
    }
    let output_shape = session.outputs[0]
        .output_type
        .tensor_shape()
        .ok_or(OcrError::ModelsInvalid)?;
    if output_shape.len() != expected_output.len()
        || output_shape
            .iter()
            .zip(expected_output)
            .any(|(actual, expected)| *expected != -1 && *actual != *expected)
    {
        return Err(OcrError::ModelsInvalid);
    }
    Ok(())
}

#[cfg(feature = "ocr-onnx")]
fn det_dimensions(width: u32, height: u32) -> (u32, u32) {
    let scale = DET_INPUT_LIMIT as f64 / width.max(height).max(1) as f64;
    let round32 = |value: u32| value.div_ceil(32).saturating_mul(32).max(32);
    (
        round32((width as f64 * scale).round() as u32).min(DET_INPUT_LIMIT),
        round32((height as f64 * scale).round() as u32).min(DET_INPUT_LIMIT),
    )
}

#[cfg(feature = "ocr-onnx")]
fn bgr_imagenet_tensor(image: &GrayImage, width: u32, height: u32) -> Vec<f32> {
    let means = [0.485_f32, 0.456, 0.406];
    let stds = [0.229_f32, 0.224, 0.225];
    let plane = (width * height) as usize;
    let mut tensor = vec![0.0; plane * 3];
    for (index, pixel) in image.as_raw().iter().enumerate() {
        let value = f32::from(*pixel) / 255.0;
        for channel in 0..3 {
            tensor[channel * plane + index] = (value - means[channel]) / stds[channel];
        }
    }
    tensor
}

#[cfg(feature = "ocr-onnx")]
fn run_tensor(
    session: &mut ort::session::Session,
    shape: [i64; 4],
    data: Vec<f32>,
    cancel: &AtomicBool,
    deadline: Instant,
) -> Result<(Vec<i64>, Vec<f32>), OcrError> {
    check_cancel_deadline(cancel, deadline)?;
    let tensor =
        ort::value::Tensor::from_array((shape, data)).map_err(|_| OcrError::RecognitionFailed)?;
    let options = std::sync::Arc::new(
        ort::session::run_options::RunOptions::new().map_err(|_| OcrError::RuntimeMissing)?,
    );
    let finished = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let options_for_watch = options.clone();
        let finished_for_watch = &finished;
        scope.spawn(move || {
            while !finished_for_watch.load(Ordering::Acquire) {
                if cancel.load(Ordering::Acquire) || Instant::now() >= deadline {
                    let _ = options_for_watch.terminate();
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        });
        let result = session
            .run_with_options(ort::inputs![tensor], &options)
            .map_err(|_| OcrError::RecognitionFailed)
            .and_then(|outputs| {
                let (shape, values) = outputs[0]
                    .try_extract_tensor::<f32>()
                    .map_err(|_| OcrError::RecognitionFailed)?;
                Ok((shape.iter().copied().collect(), values.to_vec()))
            });
        finished.store(true, Ordering::Release);
        result
    })
    .and_then(|result| {
        check_cancel_deadline(cancel, deadline)?;
        Ok(result)
    })
}

#[cfg(feature = "ocr-onnx")]
fn db_boxes(
    shape: &[i64],
    scores: &[f32],
    source_width: u32,
    source_height: u32,
    input_width: u32,
    input_height: u32,
    cancel: &AtomicBool,
    deadline: Instant,
) -> Result<Vec<[u32; 4]>, OcrError> {
    if shape.len() != 4 || shape[0] != 1 || shape[1] != 1 || shape[2] <= 0 || shape[3] <= 0 {
        return Err(OcrError::RecognitionFailed);
    }
    let (height, width) = (shape[2] as usize, shape[3] as usize);
    if height.checked_mul(width) != Some(scores.len()) || scores.len() > 2_000_000 {
        return Err(OcrError::RecognitionFailed);
    }
    let mut visited = vec![false; scores.len()];
    let mut boxes = Vec::new();
    let mut stack = Vec::new();
    for start in 0..scores.len() {
        if start % 8192 == 0 {
            check_cancel_deadline(cancel, deadline)?;
        }
        if visited[start] || scores[start] <= DB_THRESHOLD {
            continue;
        }
        visited[start] = true;
        stack.push(start);
        let (mut left, mut right, mut top, mut bottom) = (width, 0usize, height, 0usize);
        let mut sum = 0.0_f32;
        let mut count = 0usize;
        while let Some(index) = stack.pop() {
            let (x, y) = (index % width, index / width);
            left = left.min(x);
            right = right.max(x);
            top = top.min(y);
            bottom = bottom.max(y);
            sum += scores[index];
            count += 1;
            let min_y = y.saturating_sub(1);
            let max_y = (y + 1).min(height - 1);
            let min_x = x.saturating_sub(1);
            let max_x = (x + 1).min(width - 1);
            for ny in min_y..=max_y {
                for nx in min_x..=max_x {
                    let next = ny * width + nx;
                    if !visited[next] && scores[next] > DB_THRESHOLD {
                        visited[next] = true;
                        stack.push(next);
                    }
                }
            }
        }
        if count < 3 || sum / (count as f32) < DB_BOX_THRESHOLD {
            continue;
        }
        let map_w = width as f32;
        let map_h = height as f32;
        let scale_x = input_width as f32 / map_w;
        let scale_y = input_height as f32 / map_h;
        let x0 = left as f32 * scale_x;
        let x1 = (right + 1) as f32 * scale_x;
        let y0 = top as f32 * scale_y;
        let y1 = (bottom + 1) as f32 * scale_y;
        let expand_x = (x1 - x0) * 0.25;
        let expand_y = (y1 - y0) * 0.25;
        let x0 = (x0 - expand_x).floor().max(0.0) as u32;
        let x1 = (x1 + expand_x).ceil().min(input_width as f32) as u32;
        let y0 = (y0 - expand_y).floor().max(0.0) as u32;
        let y1 = (y1 + expand_y).ceil().min(input_height as f32) as u32;
        let map_to_source_x = source_width as f32 / input_width as f32;
        let map_to_source_y = source_height as f32 / input_height as f32;
        let bbox = [
            (x0 as f32 * map_to_source_x).floor() as u32,
            (y0 as f32 * map_to_source_y).floor() as u32,
            (x1 as f32 * map_to_source_x)
                .ceil()
                .min(source_width as f32) as u32,
            (y1 as f32 * map_to_source_y)
                .ceil()
                .min(source_height as f32) as u32,
        ];
        if bbox[2] > bbox[0] + 1 && bbox[3] > bbox[1] + 1 {
            boxes.push(bbox);
            if boxes.len() >= MAX_DETECTIONS {
                break;
            }
        }
    }
    boxes.sort_by_key(|bbox| (bbox[1], bbox[0]));
    Ok(boxes)
}

#[cfg(feature = "ocr-onnx")]
fn crop_box(image: &GrayImage, bbox: [u32; 4]) -> GrayImage {
    let left = bbox[0].min(image.width());
    let top = bbox[1].min(image.height());
    let width = bbox[2].min(image.width()).saturating_sub(left);
    let height = bbox[3].min(image.height()).saturating_sub(top);
    image::imageops::crop_imm(image, left, top, width, height).to_image()
}

#[cfg(feature = "ocr-onnx")]
fn rec_tensor(crop: &GrayImage) -> (u32, Vec<f32>) {
    let desired_width = ((REC_HEIGHT as f64 * crop.width() as f64 / crop.height().max(1) as f64)
        .ceil() as u32)
        .clamp(1, REC_WIDTH);
    let resized = image::imageops::resize(
        crop,
        desired_width,
        REC_HEIGHT,
        image::imageops::FilterType::Triangle,
    );
    let plane = (REC_HEIGHT * REC_WIDTH) as usize;
    let mut tensor = vec![0.0_f32; plane * 3];
    for y in 0..REC_HEIGHT {
        for x in 0..desired_width {
            let value = (f32::from(resized.get_pixel(x, y)[0]) / 255.0 - 0.5) / 0.5;
            let index = (y * REC_WIDTH + x) as usize;
            for channel in 0..3 {
                tensor[channel * plane + index] = value;
            }
        }
    }
    (REC_WIDTH, tensor)
}

#[cfg(feature = "ocr-onnx")]
fn decode_ctc(
    shape: &[i64],
    values: &[f32],
    charset: &[String],
) -> Result<(String, f32), OcrError> {
    if shape.len() != 3 || shape[0] != 1 || shape[1] <= 0 || shape[2] != 838 {
        return Err(OcrError::RecognitionFailed);
    }
    let timesteps = shape[1] as usize;
    if timesteps.checked_mul(838) != Some(values.len()) {
        return Err(OcrError::RecognitionFailed);
    }
    let mut text = String::new();
    let mut previous = 0usize;
    let mut confidence_sum = 0.0;
    let mut confidence_count = 0usize;
    for timestep in 0..timesteps {
        let row = &values[timestep * 838..(timestep + 1) * 838];
        let (index, score) = row
            .iter()
            .copied()
            .enumerate()
            .max_by(|left, right| left.1.total_cmp(&right.1))
            .ok_or(OcrError::RecognitionFailed)?;
        if index != 0 && index != previous {
            if index == 837 {
                text.push(' ');
            } else if let Some(character) = charset.get(index - 1) {
                text.push_str(character);
            } else {
                return Err(OcrError::ModelsInvalid);
            }
            confidence_sum += score.clamp(0.0, 1.0);
            confidence_count += 1;
        }
        previous = index;
    }
    let confidence = (confidence_count > 0).then_some(confidence_sum / confidence_count as f32);
    Ok((text, confidence.unwrap_or(0.0)))
}

#[cfg(feature = "ocr-onnx")]
fn check_cancel_deadline(cancel: &AtomicBool, deadline: Instant) -> Result<(), OcrError> {
    if cancel.load(Ordering::Acquire) {
        Err(OcrError::Cancelled)
    } else if Instant::now() >= deadline {
        Err(OcrError::TimedOut)
    } else {
        Ok(())
    }
}

#[cfg(windows)]
mod windows_ocr {
    use super::*;
    use std::sync::OnceLock;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;
    use windows::Win32::System::Com::CoIncrementMTAUsage;
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

    static PROCESS_MTA: OnceLock<Result<(), windows::core::HRESULT>> = OnceLock::new();

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() };
        }
    }

    fn ensure_apartment() -> windows::core::Result<Apartment> {
        match PROCESS_MTA.get_or_init(|| {
            unsafe { CoIncrementMTAUsage() }
                // Deliberately process-lifetime, like windows-core's factory loader. Dropping
                // the last reference would invalidate the process-wide WinRT factory cache.
                .map(std::mem::forget)
                .map_err(|error| error.code())
        }) {
            Ok(_) => {
                // A process-wide MTA reference keeps the WinRT factory cache valid when
                // pooled threads reuse this guard and when other COM users run later.
                unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
                Ok(Apartment)
            }
            Err(code) => Err((*code).into()),
        }
    }

    pub struct Engine {
        inner: OcrEngine,
        pub max_dimension: u32,
        _apartment: Apartment,
    }

    impl Engine {
        pub fn new() -> windows::core::Result<Self> {
            let apartment = ensure_apartment()?;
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

        pub fn language(&self) -> String {
            self.inner
                .RecognizerLanguage()
                .and_then(|language| language.LanguageTag())
                .map(|tag| tag.to_string_lossy())
                .unwrap_or_default()
        }

        pub fn recognize(
            &self,
            input: &OcrInput,
            cancel: &AtomicBool,
            deadline: Instant,
        ) -> Result<OcrResult, OcrError> {
            if cancel.load(Ordering::Acquire) {
                return Err(OcrError::Cancelled);
            }
            if Instant::now() >= deadline {
                return Err(OcrError::TimedOut);
            }
            let image = &input.image;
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
            recognize()
                .map(|text| OcrResult {
                    blocks: vec![OcrBlock {
                        text,
                        confidence: None,
                        bbox: None,
                    }],
                })
                .map_err(|_| OcrError::RecognitionFailed)
        }
    }

    impl OcrProvider for Engine {
        fn engine(&self) -> &'static str {
            "windows"
        }

        fn languages(&self) -> Vec<String> {
            vec![self.language()]
        }

        fn max_dimension(&self) -> u32 {
            self.max_dimension
        }

        fn recognize(
            &self,
            input: &OcrInput,
            cancel: &AtomicBool,
            deadline: Instant,
        ) -> Result<OcrResult, OcrError> {
            Engine::recognize(self, input, cancel, deadline)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn max_file_size_is_bounded() {
        assert_eq!(parse_max_file_mb(None), DEFAULT_MAX_FILE_MB);
        assert_eq!(parse_max_file_mb(Some(" 7 ")), 7);
        assert_eq!(parse_max_file_mb(Some("0")), DEFAULT_MAX_FILE_MB);
        assert_eq!(parse_max_file_mb(Some("65")), DEFAULT_MAX_FILE_MB);
        assert_eq!(parse_max_file_mb(Some("abc")), DEFAULT_MAX_FILE_MB);
        assert_eq!(
            OcrConfig::with_max_file_mb(3).max_file_bytes,
            3 * 1024 * 1024
        );
        assert_eq!(
            OcrConfig::with_max_file_mb(500).max_file_mb(),
            MAX_FILE_MB_LIMIT
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_engine_survives_reuse_of_a_blocking_thread() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .max_blocking_threads(1)
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            for index in 0..3 {
                let status = tokio::task::spawn_blocking(|| ocr_status(&OcrConfig::default()))
                    .await
                    .unwrap();
                if index == 0 && status.engine != "windows" {
                    // Hosts without a Windows OCR language cannot exercise this native path.
                    return;
                }
                assert_eq!(status.engine, "windows");
                assert!(!status.languages.is_empty());
                assert_eq!(status.reason, None);
            }
        });
    }

    #[cfg(windows)]
    #[test]
    fn windows_status_and_trash_can_share_a_blocking_thread() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("synthetic.md");
        std::fs::write(&path, "# synthetic fixture\n").unwrap();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .max_blocking_threads(1)
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            tokio::task::spawn_blocking(move || {
                if ocr_status(&OcrConfig::default()).engine != "windows" {
                    // Keep the test portable to hosts without a Windows OCR language.
                    return;
                }
                trash::delete(&path).unwrap();
                let status = ocr_status(&OcrConfig::default());
                assert_eq!(status.engine, "windows");
                assert_eq!(status.reason, None);
            })
            .await
            .unwrap();
        });
    }

    #[cfg(windows)]
    #[test]
    fn windows_engine_rejects_a_preexisting_sta_without_unbalancing_com() {
        std::thread::spawn(|| {
            use windows::Win32::System::Com::{
                CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
            };

            unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
                .ok()
                .unwrap();
            let result = windows_ocr::Engine::new();
            assert_eq!(
                result.err().map(|error| error.code().0),
                Some(windows_sys::Win32::Foundation::RPC_E_CHANGED_MODE)
            );
            // Engine::new must not call RoUninitialize after a failed initialization.
            assert!(windows_ocr::Engine::new().is_err());
            unsafe { CoUninitialize() };
        })
        .join()
        .unwrap();
    }

    #[test]
    fn disabled_engine_is_reported_without_error() {
        let config = OcrConfig {
            system_engine: false,
            ..OcrConfig::with_max_file_mb(5)
        };
        assert!(matches!(Engine::detect(&config), Ok(Engine::Noop)));
        let status = ocr_status(&config);
        assert_eq!(status.engine, "none");
        assert_eq!(status.max_file_mb, 5);
        assert!(status.languages.is_empty());
        assert!(matches!(
            status.reason,
            Some("ocr_engine_unavailable" | "ocr_unsupported_platform")
        ));
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["engine"], "none");
        assert_eq!(json["maxFileMb"], 5);
    }

    #[cfg(not(windows))]
    #[test]
    fn no_engine_outside_windows() {
        let status = ocr_status(&OcrConfig::default());
        assert_eq!(
            (status.engine, status.reason),
            ("none", Some("ocr_unsupported_platform"))
        );
        assert!(matches!(
            Engine::detect(&OcrConfig::default()),
            Ok(Engine::Noop)
        ));
    }

    #[test]
    fn mock_provider_returns_structured_local_recognition() {
        let config = OcrConfig {
            max_file_bytes: u64::from(DEFAULT_MAX_FILE_MB) * 1024 * 1024,
            system_engine: false,
            models_dir: None,
            mock_provider: Some(Arc::new(|input, cancel, _deadline| {
                assert_eq!(input.source_type, "pdf_image");
                assert_eq!(input.page, Some(3));
                if cancel.load(Ordering::Acquire) {
                    return Err(OcrError::Cancelled);
                }
                Ok(OcrResult {
                    blocks: vec![OcrBlock {
                        text: "fixture text".into(),
                        confidence: Some(0.2),
                        bbox: Some([0.1, 0.2, 0.8, 0.9]),
                    }],
                })
            })),
        };
        let engine = Engine::detect(&config).unwrap();
        let input = OcrInput {
            image: GrayImage::new(16, 16),
            source_type: "pdf_image",
            page: Some(3),
        };
        let result = engine
            .recognize(
                &input.image,
                &AtomicBool::new(false),
                input.source_type,
                input.page,
                Instant::now() + std::time::Duration::from_secs(1),
            )
            .unwrap();
        assert_eq!(result.text(), "fixture text");
        assert_eq!(result.blocks[0].confidence, Some(0.2));
        assert_eq!(result.blocks[0].bbox, Some([0.1, 0.2, 0.8, 0.9]));
    }

    #[test]
    fn model_status_never_discloses_configured_path() {
        let secret_path = std::env::temp_dir().join("ocr-private-model-fixture-do-not-disclose");
        let config = OcrConfig {
            system_engine: false,
            models_dir: Some(secret_path),
            ..OcrConfig::default()
        };
        let json = serde_json::to_string(&ocr_status(&config)).unwrap();
        assert!(!json.contains("ocr-private-model-fixture-do-not-disclose"));
        assert!(json.contains("ocr_models_missing"));
    }

    #[test]
    fn configured_missing_models_are_typed_and_do_not_enable_windows_fallback() {
        let directory = std::env::temp_dir().join("lgo-sidian-ocr-no-such-model-bundle");
        let _ = std::fs::remove_dir_all(&directory);
        let config = OcrConfig {
            models_dir: Some(directory),
            ..OcrConfig::default()
        };
        assert!(matches!(
            Engine::detect(&config),
            Err(OcrError::ModelsMissing)
        ));
        assert_eq!(ocr_status(&config).reason, Some("ocr_models_missing"));
    }

    #[test]
    fn configured_model_with_wrong_hash_is_reported_invalid() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join(DET_MODEL), b"not an ONNX graph").unwrap();
        let config = OcrConfig {
            system_engine: false,
            models_dir: Some(directory.path().to_owned()),
            ..OcrConfig::default()
        };
        assert!(matches!(
            Engine::detect(&config),
            Err(OcrError::ModelsInvalid)
        ));
        assert_eq!(ocr_status(&config).reason, Some("ocr_models_invalid"));
    }

    #[cfg(feature = "ocr-onnx")]
    #[test]
    fn db_postprocess_and_ctc_decode_have_bounded_synthetic_results() {
        let boxes = db_boxes(
            &[1, 1, 4, 8],
            &[
                0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, //
                0.0, 0.7, 0.7, 0.0, 0.0, 0.0, 0.0, 0.0, //
                0.0, 0.7, 0.8, 0.0, 0.0, 0.0, 0.0, 0.0, //
                0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
            ],
            80,
            40,
            80,
            40,
            &AtomicBool::new(false),
            Instant::now() + std::time::Duration::from_secs(1),
        )
        .unwrap();
        assert_eq!(boxes.len(), 1);
        assert!(boxes[0][2] > boxes[0][0]);
        assert!(boxes[0][3] > boxes[0][1]);

        let mut logits = vec![0.0; 4 * 838];
        for (step, class) in [1usize, 1, 0, 837].into_iter().enumerate() {
            logits[step * 838 + class] = 0.95;
        }
        let (text, confidence) = decode_ctc(&[1, 4, 838], &logits, &["A".into()]).unwrap();
        assert_eq!(text, "A ");
        assert!((confidence - 0.95).abs() < f32::EPSILON);
    }

    /// Optional real-graph smoke: set the model directory and a synthetic raster
    /// generated outside the repository; this test does not read user documents.
    #[cfg(feature = "ocr-onnx")]
    #[test]
    #[ignore = "requires verified local models, ONNX Runtime, and a synthetic PNG"]
    fn verified_onnx_smoke_on_synthetic_image() {
        let models = std::env::var_os("LGO_SIDIAN_OCR_MODELS_DIR").unwrap();
        let image_path = std::env::var_os("LGO_SIDIAN_OCR_SMOKE_IMAGE").unwrap();
        let decoded = image::open(image_path).unwrap().to_luma8();
        let config = OcrConfig {
            system_engine: false,
            models_dir: Some(models.into()),
            ..OcrConfig::default()
        };
        let status = ocr_status(&config);
        assert_eq!(status.engine, "onnx");
        assert_eq!(status.languages, ["en", "fr"]);
        let engine = Engine::detect(&config).unwrap();
        assert!(matches!(&engine, Engine::Onnx(_)));
        let result = engine
            .recognize(
                &decoded,
                &AtomicBool::new(false),
                "image",
                None,
                Instant::now() + std::time::Duration::from_secs(60),
            )
            .unwrap();
        assert!(
            !result.text().trim().is_empty(),
            "the synthetic text should be detected"
        );
    }
}

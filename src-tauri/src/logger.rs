use tauri::{AppHandle, Emitter};

#[allow(dead_code)]
pub fn log(app: &AppHandle, level: &str, msg: &str) {
    let _ = app.emit(
        "server://log",
        serde_json::json!({ "level": level, "msg": msg }),
    );
}

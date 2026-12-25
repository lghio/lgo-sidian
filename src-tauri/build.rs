fn main() {
    // Le serveur HTTP (--no-default-features) ne dépend pas de Tauri / WebView.
    if std::env::var("CARGO_FEATURE_DESKTOP").is_ok() {
        tauri_build::build();
    }
}

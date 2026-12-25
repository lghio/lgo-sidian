// Prévenir la fenêtre console sur Windows en release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    lgo_sidian_lib::run()
}

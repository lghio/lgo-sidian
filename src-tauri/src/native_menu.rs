//! Windows menu; actions (including quit) are requests to the WebView only.
use tauri::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, Submenu};
use tauri::{AppHandle, Emitter};

const MODES: [(&str, &str, &str, &str); 4] = [
    ("edit", "mode-edit", "Édition", "Edit"),
    ("live", "mode-live", "Aperçu en direct", "Live preview"),
    ("split", "mode-split", "Vue scindée", "Split view"),
    ("view", "mode-view", "Lecture", "Reading view"),
];

const ACTIONS: [&str; 8] = [
    "new-note",
    "open-vault",
    "mode-edit",
    "mode-live",
    "mode-split",
    "mode-view",
    "preferences",
    "quit",
];

const FILE_ACTIONS: [(&str, &str, &str); 4] = [
    ("new-note", "Nouvelle note", "New note"),
    ("open-vault", "Ouvrir un dossier…", "Open vault…"),
    ("preferences", "Préférences", "Preferences"),
    ("quit", "Quitter", "Quit"),
];

fn label(english: bool, fr: &'static str, en: &'static str) -> &'static str {
    if english {
        en
    } else {
        fr
    }
}

pub fn build(app: &AppHandle, english: bool, mode: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let file = Submenu::with_id(app, "file", label(english, "Fichier", "File"), true)?;
    for (action, fr, en) in FILE_ACTIONS {
        let item = MenuItem::with_id(app, action, label(english, fr, en), true, None::<&str>)?;
        file.append(&item)?;
    }
    let modes = Submenu::with_id(app, "modes", label(english, "Affichage", "View"), true)?;
    for (key, action, fr, en) in MODES {
        let item = CheckMenuItem::with_id(
            app,
            action,
            label(english, fr, en),
            true,
            key == mode,
            None::<&str>,
        )?;
        modes.append(&item)?;
    }
    Menu::with_items(app, &[&file, &modes])
}

pub fn set_state(app: &AppHandle, language: &str, mode: &str) -> Result<(), String> {
    let english = match language {
        "fr" => false,
        "en" => true,
        _ => return Err("invalid_menu_language".into()),
    };
    if !MODES.iter().any(|(key, ..)| *key == mode) {
        return Err("invalid_menu_mode".into());
    }
    let menu = app.menu().ok_or("menu_unavailable")?;
    let file = menu.get("file").ok_or("menu_unavailable")?;
    let file = file.as_submenu().ok_or("menu_unavailable")?;
    file.set_text(label(english, "Fichier", "File"))
        .map_err(|error| error.to_string())?;
    for (action, fr, en) in FILE_ACTIONS {
        let item = file.get(action).ok_or("menu_unavailable")?;
        item.as_menuitem()
            .ok_or("menu_unavailable")?
            .set_text(label(english, fr, en))
            .map_err(|error| error.to_string())?;
    }
    let modes = menu.get("modes").ok_or("menu_unavailable")?;
    let modes = modes.as_submenu().ok_or("menu_unavailable")?;
    modes
        .set_text(label(english, "Affichage", "View"))
        .map_err(|error| error.to_string())?;
    for (key, action, fr, en) in MODES {
        let item = modes.get(action).ok_or("menu_unavailable")?;
        let check = item.as_check_menuitem().ok_or("menu_unavailable")?;
        check
            .set_text(label(english, fr, en))
            .map_err(|error| error.to_string())?;
        check
            .set_checked(key == mode)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn on_action(app: &AppHandle, event: MenuEvent) {
    let action = event.id().as_ref();
    if !ACTIONS.contains(&action) {
        return;
    }
    if action.starts_with("mode-") {
        // Native check items toggle themselves on click. Keep the old selection
        // until the UI accepts the mode and sends set_menu_state_cmd.
        let item = app
            .menu()
            .and_then(|menu| menu.get("modes"))
            .and_then(|modes| modes.as_submenu()?.get(action));
        if let Some(check) = item.as_ref().and_then(|item| item.as_check_menuitem()) {
            if let Ok(checked) = check.is_checked() {
                let _ = check.set_checked(!checked);
            }
        }
    }
    let _ = app.emit_to("main", "menu://action", action);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_actions_match_the_ipc_allowlist() {
        for (mode, action, _, _) in MODES {
            assert_eq!(action, format!("mode-{mode}"));
            assert!(ACTIONS.contains(&action));
        }
        for (action, _, _) in FILE_ACTIONS {
            assert!(ACTIONS.contains(&action));
        }
    }
}

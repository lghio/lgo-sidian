//! Apparence des fichiers et dossiers (icône, couleur, règles automatiques)
//! persistée dans `<vault>/.lgo-sidian/file-styles.json`, partagée entre le
//! desktop Tauri et le serveur HTTP. Le fichier ne contient que des réglages
//! d'affichage : il ne modifie jamais les notes.

use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::bookmarks::BOOKMARKS_DIR;
use super::note::{is_safe_relative, replace_file};
use super::vault::is_link;

pub const FILE_STYLES_FILE: &str = "file-styles.json";
pub const FILE_STYLES_VERSION: u32 = 1;
pub const INVALID_FILE_STYLES: &str = "invalid_file_styles";
pub const FILE_STYLES_CORRUPT: &str = "file_styles_corrupt";
pub const FILE_STYLES_UNAVAILABLE: &str = "file_styles_unavailable";

const MAX_ITEMS: usize = 5_000;
const MAX_RULES: usize = 100;
const MAX_PATH_BYTES: usize = 1_024;
const MAX_PATTERN_CHARS: usize = 200;
const MAX_ICON_BYTES: usize = 64;
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Couleurs nommées : variables du thème actif côté frontend.
const NAMED_COLORS: [&str; 9] = [
    "red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink", "gray",
];

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StyleRule {
    pub id: String,
    /// `name` (glob sur le nom), `path` (glob sur le chemin), `extension`,
    /// `tag` (tags de la note) ou `property` (`clé` ou `clé=valeur` du frontmatter).
    pub kind: String,
    pub pattern: String,
    /// `file`, `folder` ou `any`.
    #[serde(default = "any_target")]
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

fn any_target() -> String {
    "any".into()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileStyles {
    pub version: u32,
    #[serde(default)]
    pub items: BTreeMap<String, FileStyle>,
    #[serde(default)]
    pub rules: Vec<StyleRule>,
    /// Couleur automatique des dossiers selon leur profondeur.
    #[serde(default)]
    pub folder_level_colors: bool,
    /// Fichiers et sous-dossiers héritent de la couleur de leur dossier.
    #[serde(default)]
    pub inherit_colors: bool,
}

impl Default for FileStyles {
    fn default() -> Self {
        FileStyles {
            version: FILE_STYLES_VERSION,
            items: BTreeMap::new(),
            rules: Vec::new(),
            folder_level_colors: false,
            inherit_colors: false,
        }
    }
}

pub fn file_styles_path(root: &Path) -> PathBuf {
    root.join(BOOKMARKS_DIR).join(FILE_STYLES_FILE)
}

fn valid_icon(icon: &str) -> bool {
    if icon.len() > MAX_ICON_BYTES || icon.chars().any(char::is_control) {
        return false;
    }
    if let Some(name) = icon.strip_prefix("lucide:") {
        return !name.is_empty()
            && name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    }
    icon.strip_prefix("emoji:").is_some_and(|emoji| {
        let count = emoji.chars().count();
        (1..=16).contains(&count) && !emoji.chars().any(|ch| ch.is_whitespace() || ch.is_ascii())
    })
}

fn valid_color(color: &str) -> bool {
    if NAMED_COLORS.contains(&color) {
        return true;
    }
    color.len() == 7
        && color.starts_with('#')
        && color[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn clean_style(style: FileStyle) -> Result<Option<FileStyle>, &'static str> {
    let icon = style.icon.filter(|icon| !icon.is_empty());
    let color = style.color.map(|color| color.to_ascii_lowercase()).filter(|color| !color.is_empty());
    if icon.as_deref().is_some_and(|icon| !valid_icon(icon))
        || color.as_deref().is_some_and(|color| !valid_color(color))
    {
        return Err(INVALID_FILE_STYLES);
    }
    Ok((icon.is_some() || color.is_some()).then_some(FileStyle { icon, color }))
}

/// Validation stricte et normalisation (chemins `/`, styles vides retirés).
pub fn validate_file_styles(styles: FileStyles) -> Result<FileStyles, &'static str> {
    if styles.version != FILE_STYLES_VERSION
        || styles.items.len() > MAX_ITEMS
        || styles.rules.len() > MAX_RULES
    {
        return Err(INVALID_FILE_STYLES);
    }
    let mut items = BTreeMap::new();
    for (path, style) in styles.items {
        let path = path.replace('\\', "/");
        if path.len() > MAX_PATH_BYTES || !is_safe_relative(&path) || path.chars().any(char::is_control) {
            return Err(INVALID_FILE_STYLES);
        }
        if let Some(style) = clean_style(style)? {
            items.insert(path, style);
        }
    }
    let mut rules = Vec::with_capacity(styles.rules.len());
    let mut ids = std::collections::HashSet::new();
    for rule in styles.rules {
        let pattern = rule.pattern.trim().to_string();
        let valid_id = !rule.id.is_empty()
            && rule.id.len() <= 64
            && rule.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !valid_id
            || !ids.insert(rule.id.clone())
            || !["name", "path", "extension", "tag", "property"].contains(&rule.kind.as_str())
            || !["file", "folder", "any"].contains(&rule.target.as_str())
            || pattern.is_empty()
            || pattern.chars().count() > MAX_PATTERN_CHARS
            || pattern.chars().any(char::is_control)
        {
            return Err(INVALID_FILE_STYLES);
        }
        let style = clean_style(FileStyle {
            icon: rule.icon,
            color: rule.color,
        })?
        .ok_or(INVALID_FILE_STYLES)?;
        rules.push(StyleRule {
            id: rule.id,
            kind: rule.kind,
            pattern,
            target: rule.target,
            icon: style.icon,
            color: style.color,
        });
    }
    Ok(FileStyles {
        version: FILE_STYLES_VERSION,
        items,
        rules,
        folder_level_colors: styles.folder_level_colors,
        inherit_colors: styles.inherit_colors,
    })
}

/// Désérialise des réglages reçus par IPC/HTTP ; toute forme invalide → `invalid_file_styles`.
pub fn file_styles_from_value(value: serde_json::Value) -> Result<FileStyles, String> {
    let styles: FileStyles =
        serde_json::from_value(value).map_err(|_| INVALID_FILE_STYLES.to_string())?;
    validate_file_styles(styles).map_err(str::to_owned)
}

fn ensure_no_links(root: &Path) -> Result<(), String> {
    let path = file_styles_path(root);
    for candidate in [root.join(BOOKMARKS_DIR), path.clone(), path.with_extension("tmp")] {
        match fs::symlink_metadata(candidate) {
            Ok(meta) if is_link(&meta) => return Err(FILE_STYLES_UNAVAILABLE.into()),
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err(FILE_STYLES_UNAVAILABLE.into()),
        }
    }
    Ok(())
}

/// Charge les réglages. Absent → valeurs par défaut ; JSON invalide →
/// `file_styles_corrupt` (fichier laissé intact) ; autre E/S → `file_styles_unavailable`.
pub fn load_file_styles(root: &Path) -> Result<FileStyles, String> {
    ensure_no_links(root)?;
    let file = match fs::File::open(file_styles_path(root)) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(FileStyles::default()),
        Err(_) => return Err(FILE_STYLES_UNAVAILABLE.into()),
    };
    let mut content = String::new();
    match file.take(MAX_FILE_BYTES + 1).read_to_string(&mut content) {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::InvalidData => {
            return Err(FILE_STYLES_CORRUPT.into())
        }
        Err(_) => return Err(FILE_STYLES_UNAVAILABLE.into()),
    }
    if content.len() as u64 > MAX_FILE_BYTES {
        return Err(FILE_STYLES_CORRUPT.into());
    }
    let content = content.strip_prefix('\u{feff}').unwrap_or(&content);
    let styles: FileStyles =
        serde_json::from_str(content).map_err(|_| FILE_STYLES_CORRUPT.to_string())?;
    validate_file_styles(styles).map_err(|_| FILE_STYLES_CORRUPT.to_string())
}

/// Enregistre des réglages validés (temporaire + remplacement atomique). Refuse
/// d'écraser un fichier existant corrompu.
pub fn save_file_styles(root: &Path, styles: FileStyles) -> Result<FileStyles, String> {
    let styles = validate_file_styles(styles).map_err(str::to_owned)?;
    load_file_styles(root)?;
    let path = file_styles_path(root);
    let dir = path.parent().ok_or(FILE_STYLES_UNAVAILABLE)?;
    fs::create_dir_all(dir).map_err(|_| FILE_STYLES_UNAVAILABLE.to_string())?;
    ensure_no_links(root)?;
    let content =
        serde_json::to_string_pretty(&styles).map_err(|_| FILE_STYLES_UNAVAILABLE.to_string())?;
    let tmp = path.with_extension("tmp");
    if fs::write(&tmp, content).is_err() {
        let _ = fs::remove_file(&tmp);
        return Err(FILE_STYLES_UNAVAILABLE.into());
    }
    if replace_file(&tmp, &path).is_err() {
        let _ = fs::remove_file(&tmp);
        return Err(FILE_STYLES_UNAVAILABLE.into());
    }
    Ok(styles)
}

/// Reporte le style de `source` (fichier, ou dossier et tout son contenu) vers
/// `target` après un déplacement ou un renommage. Best-effort côté appelant.
pub(crate) fn relocate_file_styles(root: &Path, source: &str, target: &str) -> Result<(), String> {
    if !file_styles_path(root).exists() {
        return Ok(());
    }
    let mut styles = load_file_styles(root)?;
    let prefix = format!("{source}/");
    let moved: Vec<String> = styles
        .items
        .keys()
        .filter(|key| key.as_str() == source || key.starts_with(&prefix))
        .cloned()
        .collect();
    if moved.is_empty() {
        return Ok(());
    }
    for key in moved {
        if let Some(style) = styles.items.remove(&key) {
            let next = format!("{target}{}", &key[source.len()..]);
            styles.items.insert(next, style);
        }
    }
    save_file_styles(root, styles).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "lgo-sidian-file-styles-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn missing_file_gives_defaults_and_round_trip_normalizes() {
        let root = temp_root("roundtrip");
        assert_eq!(load_file_styles(&root).unwrap(), FileStyles::default());
        let saved = save_file_styles(
            &root,
            file_styles_from_value(json!({
                "version": 1,
                "items": {
                    "Projets\\Plan.md": { "icon": "lucide:rocket", "color": "#AABBCC" },
                    "Vide": { "icon": "", "color": "" },
                    "Projets": { "icon": "emoji:🚀", "color": "blue" }
                },
                "rules": [
                    { "id": "r1", "kind": "extension", "pattern": " pdf ", "color": "red" },
                    { "id": "r2", "kind": "tag", "pattern": "#projet", "icon": "lucide:rocket" },
                    { "id": "r3", "kind": "property", "pattern": "status=done", "color": "green" }
                ],
                "folderLevelColors": true
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(saved.items.len(), 2);
        assert_eq!(saved.items["Projets/Plan.md"].color.as_deref(), Some("#aabbcc"));
        assert_eq!(saved.rules[0].pattern, "pdf");
        assert_eq!(saved.rules[0].target, "any");
        assert_eq!(saved.rules[1].kind, "tag");
        assert_eq!(saved.rules[2].pattern, "status=done");
        assert_eq!(load_file_styles(&root).unwrap(), saved);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn invalid_values_are_rejected_and_corrupt_files_are_never_overwritten() {
        for bad in [
            json!({ "version": 2 }),
            json!({ "version": 1, "items": { "../x.md": { "color": "red" } } }),
            json!({ "version": 1, "items": { "a.md": { "icon": "lucide:Bad Name" } } }),
            json!({ "version": 1, "items": { "a.md": { "icon": "emoji:abc" } } }),
            json!({ "version": 1, "items": { "a.md": { "color": "url(x)" } } }),
            json!({ "version": 1, "rules": [{ "id": "r", "kind": "regex", "pattern": "x", "color": "red" }] }),
            json!({ "version": 1, "rules": [{ "id": "r", "kind": "name", "pattern": "x" }] }),
            json!({ "version": 1, "extra": true }),
        ] {
            assert_eq!(file_styles_from_value(bad).unwrap_err(), INVALID_FILE_STYLES);
        }
        let root = temp_root("corrupt");
        fs::create_dir_all(root.join(BOOKMARKS_DIR)).unwrap();
        fs::write(file_styles_path(&root), "{oops").unwrap();
        assert_eq!(load_file_styles(&root).unwrap_err(), FILE_STYLES_CORRUPT);
        assert_eq!(
            save_file_styles(&root, FileStyles::default()).unwrap_err(),
            FILE_STYLES_CORRUPT
        );
        assert_eq!(fs::read_to_string(file_styles_path(&root)).unwrap(), "{oops");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn relocation_follows_files_and_folder_contents() {
        let root = temp_root("relocate");
        let styles = file_styles_from_value(json!({
            "version": 1,
            "items": {
                "A": { "color": "red" },
                "A/n.md": { "icon": "lucide:star" },
                "AB/n.md": { "color": "blue" }
            }
        }))
        .unwrap();
        save_file_styles(&root, styles).unwrap();
        relocate_file_styles(&root, "A", "Z").unwrap();
        relocate_file_styles(&root, "AB/n.md", "AB/m.md").unwrap();
        let keys: Vec<String> = load_file_styles(&root).unwrap().items.into_keys().collect();
        assert_eq!(keys, ["AB/m.md", "Z", "Z/n.md"]);
        let _ = fs::remove_dir_all(&root);
    }
}

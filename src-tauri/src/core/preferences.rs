use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use super::note::replace_file;

pub const DEFAULT_SIDEBAR_WIDTH: u32 = 260;
pub const MIN_SIDEBAR_WIDTH: u32 = 160;
pub const MAX_SIDEBAR_WIDTH: u32 = 480;

/// Préférences globales à une identité/runtime, jamais propres à un vault.
/// Le JSON est strictement limité à `{ "sidebarWidth": integer 160..480 }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    #[serde(deserialize_with = "deserialize_sidebar_width")]
    pub sidebar_width: u32,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            sidebar_width: DEFAULT_SIDEBAR_WIDTH,
        }
    }
}

impl Preferences {
    pub fn new(sidebar_width: u32) -> Result<Self, String> {
        validate_sidebar_width(sidebar_width)?;
        Ok(Self { sidebar_width })
    }

    pub fn validate(&self) -> Result<(), String> {
        validate_sidebar_width(self.sidebar_width)
    }
}

fn validate_sidebar_width(width: u32) -> Result<(), String> {
    if !(MIN_SIDEBAR_WIDTH..=MAX_SIDEBAR_WIDTH).contains(&width) {
        return Err(format!(
            "sidebarWidth doit être un entier entre {MIN_SIDEBAR_WIDTH} et {MAX_SIDEBAR_WIDTH}."
        ));
    }
    Ok(())
}

fn deserialize_sidebar_width<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: Deserializer<'de>,
{
    let width = u32::deserialize(deserializer)?;
    validate_sidebar_width(width).map_err(serde::de::Error::custom)?;
    Ok(width)
}

/// Identité dérivée exclusivement du SHA-256 du token. Le token brut n'est pas conservé.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PreferenceIdentity {
    hash: String,
}

impl PreferenceIdentity {
    pub fn from_token(token: &str) -> Self {
        let digest = Sha256::digest(token.as_bytes());
        let hash = digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        Self { hash }
    }

    pub fn as_hex(&self) -> &str {
        &self.hash
    }

    /// Le nom dérive uniquement de l'empreinte interne, jamais du token brut.
    pub fn preferences_path(&self, config_dir: &Path) -> PathBuf {
        config_dir.join(format!("{}.json", self.hash))
    }
}

/// Charge les préférences. Absence et corruption retombent sur les valeurs par défaut ;
/// une erreur de lecture autre que `NotFound` reste explicite pour ne pas écraser le cache
/// frontend avec une fausse valeur faisant foi.
pub fn load_preferences(path: &Path) -> Result<Preferences, String> {
    let content = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Preferences::default()),
        Err(error) => return Err(format!("Lecture des préférences impossible : {error}")),
    };
    Ok(serde_json::from_str(&content).unwrap_or_default())
}

/// Sauvegarde atomique dans le même répertoire, avec nettoyage du temporaire sur échec.
pub fn save_preferences(path: &Path, preferences: &Preferences) -> Result<(), String> {
    preferences.validate()?;
    let parent = path
        .parent()
        .ok_or_else(|| "Répertoire de préférences invalide.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Création du répertoire de préférences impossible : {error}"))?;

    let content = serde_json::to_string_pretty(preferences)
        .map_err(|error| format!("Sérialisation des préférences impossible : {error}"))?;
    let tmp = path.with_extension("tmp");
    if let Err(error) = fs::write(&tmp, content) {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "Écriture temporaire des préférences impossible : {error}"
        ));
    }
    if let Err(error) = replace_file(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(error);
    }
    Ok(())
}

/// Prépare le répertoire serveur hors du vault. Le chemin canonique est revérifié après
/// création afin de refuser aussi les liens symboliques entrant dans le vault.
pub fn ensure_config_dir(config_dir: &Path, vault_root: &Path) -> Result<PathBuf, String> {
    let vault =
        dunce::canonicalize(vault_root).map_err(|error| format!("Vault inaccessible : {error}"))?;
    let absolute = if config_dir.is_absolute() {
        config_dir.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|error| format!("Répertoire courant indisponible : {error}"))?
            .join(config_dir)
    };
    // Refus précoce sans effet de bord pour les chemins directement situés dans le vault.
    if absolute.starts_with(&vault) {
        return Err("Le répertoire de configuration doit être hors du vault.".into());
    }

    fs::create_dir_all(config_dir)
        .map_err(|error| format!("Création du répertoire de configuration impossible : {error}"))?;
    let config = dunce::canonicalize(config_dir)
        .map_err(|error| format!("Répertoire de configuration inaccessible : {error}"))?;
    if !config.is_dir() {
        return Err("Le chemin de configuration n'est pas un dossier.".into());
    }
    // Revérification canonique pour les `..` et liens symboliques.
    if config.starts_with(&vault) {
        return Err("Le répertoire de configuration doit être hors du vault.".into());
    }
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "lgo-sidian-preferences-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn defaults_and_bounds_are_shared() {
        assert_eq!(Preferences::default().sidebar_width, 260);
        assert_eq!(MIN_SIDEBAR_WIDTH, 160);
        assert_eq!(MAX_SIDEBAR_WIDTH, 480);
        assert!(Preferences::new(MIN_SIDEBAR_WIDTH).is_ok());
        assert!(Preferences::new(MAX_SIDEBAR_WIDTH).is_ok());
        assert!(Preferences::new(MIN_SIDEBAR_WIDTH - 1).is_err());
        assert!(Preferences::new(MAX_SIDEBAR_WIDTH + 1).is_err());
    }

    #[test]
    fn json_is_strictly_validated() {
        let valid: Preferences = serde_json::from_str(r#"{"sidebarWidth":260}"#).unwrap();
        assert_eq!(valid.sidebar_width, 260);
        for invalid in [
            r#"{"sidebarWidth":159}"#,
            r#"{"sidebarWidth":481}"#,
            r#"{"sidebarWidth":-1}"#,
            r#"{"sidebarWidth":260.5}"#,
            r#"{"sidebarWidth":"260"}"#,
            r#"{"sidebarWidth":260,"unknown":true}"#,
            r#"{}"#,
        ] {
            assert!(
                serde_json::from_str::<Preferences>(invalid).is_err(),
                "{invalid}"
            );
        }
    }

    #[test]
    fn atomic_roundtrip_and_corruption_fallback() {
        let root = temp_dir("roundtrip");
        let path = root.join("preferences.json");
        assert_eq!(load_preferences(&path).unwrap(), Preferences::default());

        let expected = Preferences::new(384).unwrap();
        save_preferences(&path, &expected).unwrap();
        assert_eq!(load_preferences(&path).unwrap(), expected);
        assert!(!root.join("preferences.tmp").exists());

        fs::write(&path, "{not valid json").unwrap();
        assert_eq!(load_preferences(&path).unwrap(), Preferences::default());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn distinct_tokens_derive_distinct_safe_file_names() {
        let first_token = "test-token-A-not-a-secret";
        let second_token = "test-token-B-not-a-secret";
        let first = PreferenceIdentity::from_token(first_token);
        let second = PreferenceIdentity::from_token(second_token);
        assert_ne!(first.as_hex(), second.as_hex());
        assert_eq!(first.as_hex().len(), 64);
        assert!(first.as_hex().chars().all(|c| c.is_ascii_hexdigit()));

        let first_name = first
            .preferences_path(Path::new("/config"))
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let second_name = second
            .preferences_path(Path::new("/config"))
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_ne!(first_name, second_name);
        assert!(!first_name.contains(first_token));
        assert!(!second_name.contains(second_token));
        assert!(!first_name.contains(second_token));
    }

    #[test]
    fn config_dir_inside_vault_is_refused() {
        let root = temp_dir("config");
        let vault = root.join("vault");
        fs::create_dir_all(&vault).unwrap();
        let inside = vault.join("config");
        assert!(ensure_config_dir(&inside, &vault).is_err());
        assert!(!inside.exists());
        assert!(ensure_config_dir(&root.join("config"), &vault).is_ok());
        let _ = fs::remove_dir_all(&root);
    }
}

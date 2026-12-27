//! Statuts et priorités — portage fidèle de `Status`, `StatusType`, `StatusRegistry`
//! et `Priority` d'Obsidian Tasks (MIT, obsidian-tasks-group/obsidian-tasks).
//!
//! Registre par défaut (cf. `StatusRegistry.addDefaultStatusTypes`) :
//! `' '` Todo/TODO, `'/'` In Progress/IN_PROGRESS, `'x'` Done/DONE, `'-'` Cancelled/CANCELLED.
//! Tout symbole inconnu devient `Unknown` de type `TODO` (`StatusRegistry.bySymbolOrCreate`
//! → `Status.createUnknownStatus`), donc `[X]` est bien « non terminé » par défaut.

use serde::{Deserialize, Serialize};
use std::fmt;

/// Types de statut (cf. `StatusType` dans `Statuses/StatusConfiguration.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum StatusType {
    Todo,
    InProgress,
    OnHold,
    Done,
    Cancelled,
    NonTask,
    #[allow(dead_code)]
    Empty,
}

impl StatusType {
    pub fn as_str(self) -> &'static str {
        match self {
            StatusType::Todo => "TODO",
            StatusType::InProgress => "IN_PROGRESS",
            StatusType::OnHold => "ON_HOLD",
            StatusType::Done => "DONE",
            StatusType::Cancelled => "CANCELLED",
            StatusType::NonTask => "NON_TASK",
            StatusType::Empty => "EMPTY",
        }
    }

    /// Analyse insensible à la casse, comme `Status.getTypeFromStatusTypeString`
    /// (valeur inconnue → TODO).
    pub fn parse(value: &str) -> Option<StatusType> {
        let upper = value.trim().to_ascii_uppercase();
        Some(match upper.as_str() {
            "TODO" => StatusType::Todo,
            "DONE" => StatusType::Done,
            "IN_PROGRESS" | "INPROGRESS" => StatusType::InProgress,
            "ON_HOLD" | "ONHOLD" => StatusType::OnHold,
            "CANCELLED" => StatusType::Cancelled,
            "NON_TASK" | "NONTASK" => StatusType::NonTask,
            "EMPTY" => StatusType::Empty,
            _ => return None,
        })
    }

    /// Ordre de `sort by status.type` / `group by status.type`
    /// (IN_PROGRESS, TODO, ON_HOLD, DONE, CANCELLED, NON_TASK, EMPTY).
    pub fn group_order(self) -> u8 {
        match self {
            StatusType::InProgress => 1,
            StatusType::Todo => 2,
            StatusType::OnHold => 3,
            StatusType::Done => 4,
            StatusType::Cancelled => 5,
            StatusType::NonTask => 6,
            StatusType::Empty => 7,
        }
    }

    /// `task.isDone` : DONE, CANCELLED ou NON_TASK.
    pub fn is_done(self) -> bool {
        matches!(self, StatusType::Done | StatusType::Cancelled | StatusType::NonTask)
    }
}

impl fmt::Display for StatusType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Un statut : symbole entre crochets, nom lisible, type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Status {
    pub symbol: String,
    pub name: String,
    pub status_type: StatusType,
}

impl Status {
    pub fn new(symbol: &str, name: &str, status_type: StatusType) -> Self {
        Status {
            symbol: symbol.to_string(),
            name: name.to_string(),
            status_type,
        }
    }

    /// `Status.createUnknownStatus` : nom `Unknown`, type `TODO`.
    pub fn unknown(symbol: &str) -> Self {
        Status::new(symbol, "Unknown", StatusType::Todo)
    }
}

/// Registre des statuts. V1 : registre par défaut uniquement (pas de statuts
/// personnalisés ; prévu en V1.1).
#[derive(Debug, Clone)]
pub struct StatusRegistry {
    statuses: Vec<Status>,
}

impl Default for StatusRegistry {
    fn default() -> Self {
        // Ordre de `addDefaultStatusTypes` : TODO, IN_PROGRESS, DONE, CANCELLED.
        StatusRegistry {
            statuses: vec![
                Status::new(" ", "Todo", StatusType::Todo),
                Status::new("/", "In Progress", StatusType::InProgress),
                Status::new("x", "Done", StatusType::Done),
                Status::new("-", "Cancelled", StatusType::Cancelled),
            ],
        }
    }
}

impl StatusRegistry {
    /// `StatusRegistry.bySymbolOrCreate` : statut enregistré, ou `Unknown`/TODO
    /// non ajouté au registre.
    pub fn by_symbol_or_create(&self, symbol: &str) -> Status {
        self.statuses
            .iter()
            .find(|status| status.symbol == symbol)
            .cloned()
            .unwrap_or_else(|| Status::unknown(symbol))
    }
}

/// Priorités (cf. `Task/Priority.ts`) : la valeur numérique est aussi l'ordre
/// de tri de `sort by priority` (Highest = 0 … Lowest = 5).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    Highest = 0,
    High = 1,
    Medium = 2,
    #[default]
    None = 3,
    Low = 4,
    Lowest = 5,
}

impl Priority {
    pub fn number(self) -> u8 {
        self as u8
    }

    /// Nom sérialisé (JSON en minuscules, comme le plan).
    pub fn as_str(self) -> &'static str {
        match self {
            Priority::Highest => "highest",
            Priority::High => "high",
            Priority::Medium => "medium",
            Priority::None => "none",
            Priority::Low => "low",
            Priority::Lowest => "lowest",
        }
    }

    /// `PriorityTools.priorityNameUsingNormal` (None → « Normal »).
    pub fn display_name(self) -> &'static str {
        match self {
            Priority::Highest => "Highest",
            Priority::High => "High",
            Priority::Medium => "Medium",
            Priority::None => "Normal",
            Priority::Low => "Low",
            Priority::Lowest => "Lowest",
        }
    }

    /// Analyse insensible à la casse (`PriorityTools.priorityValue` : inconnu → None).
    pub fn parse(value: &str) -> Option<Priority> {
        let lower = value.trim().to_ascii_lowercase();
        Some(match lower.as_str() {
            "highest" => Priority::Highest,
            "high" => Priority::High,
            "medium" => Priority::Medium,
            "none" => Priority::None,
            "low" => Priority::Low,
            "lowest" => Priority::Lowest,
            _ => return None,
        })
    }

    /// `task.priorityNameGroupText` : `%%<numéro>%%<Nom> priority`
    /// (le préfixe masqué par Obsidian force l'ordre Highest → Lowest).
    pub fn group_name(self) -> String {
        format!("%%{}%%{} priority", self.number(), self.display_name())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_registry_and_unknown_symbols() {
        let registry = StatusRegistry::default();
        assert_eq!(registry.by_symbol_or_create(" ").status_type, StatusType::Todo);
        assert_eq!(registry.by_symbol_or_create("x").status_type, StatusType::Done);
        assert_eq!(registry.by_symbol_or_create("/").name, "In Progress");
        assert_eq!(registry.by_symbol_or_create("-").status_type, StatusType::Cancelled);
        // Symboles inconnus (dont X, h, Q) : Unknown/TODO, comme la source.
        let unknown = registry.by_symbol_or_create("X");
        assert_eq!(unknown.name, "Unknown");
        assert_eq!(unknown.status_type, StatusType::Todo);
        assert_eq!(registry.by_symbol_or_create("h").status_type, StatusType::Todo);
    }

    #[test]
    fn status_type_parsing_and_done_flags() {
        assert_eq!(StatusType::parse("in_progress"), Some(StatusType::InProgress));
        assert_eq!(StatusType::parse("Non_Task"), Some(StatusType::NonTask));
        assert!(StatusType::Done.is_done());
        assert!(StatusType::Cancelled.is_done());
        assert!(StatusType::NonTask.is_done());
        assert!(!StatusType::Todo.is_done());
        assert!(!StatusType::InProgress.is_done());
        assert!(!StatusType::OnHold.is_done());
    }

    #[test]
    fn priority_order_and_group_names() {
        assert!(Priority::Highest < Priority::None);
        assert!(Priority::None < Priority::Low);
        assert_eq!(Priority::parse("LOWEST"), Some(Priority::Lowest));
        assert_eq!(Priority::None.display_name(), "Normal");
        assert_eq!(Priority::Medium.group_name(), "%%2%%Medium priority");
    }
}

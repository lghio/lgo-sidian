//! Modèle de données des tâches extraites et types sérialisés (camelCase)
//! échangés avec le frontend (Tauri IPC et HTTP).

use chrono::NaiveDate;
use serde::Serialize;

use super::status::{Priority, StatusType};

/// Champ de date d'une tâche : absent, présent mais invalide (ex. `2022-02-30`),
/// ou valide. Comme `moment(str, 'YYYY-MM-DD')` non strict : le texte
/// correspond à la regex mais peut déborder du calendrier.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TaskDate {
    /// Texte brut capté sur la ligne (`YYYY-MM-DD`), si la séquence emoji+date était présente.
    pub raw: Option<String>,
    /// Date de calendrier validée, si `raw` est une vraie date.
    pub date: Option<NaiveDate>,
}

impl TaskDate {
    pub fn absent() -> Self {
        TaskDate::default()
    }

    pub fn present(raw: String) -> Self {
        TaskDate {
            date: parse_calendar_date(&raw),
            raw: Some(raw),
        }
    }

    pub fn is_present(&self) -> bool {
        self.raw.is_some()
    }

    pub fn is_valid(&self) -> bool {
        self.date.is_some()
    }
}

/// Analyse stricte `YYYY-MM-DD` avec validation du calendrier (années bissextiles
/// comprises). `2022-02-30` → None (invalide), comme l'overflow de moment.
pub fn parse_calendar_date(raw: &str) -> Option<NaiveDate> {
    let bytes = raw.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i32 = raw[0..4].parse().ok()?;
    let month: u32 = raw[5..7].parse().ok()?;
    let day: u32 = raw[8..10].parse().ok()?;
    if !(1..=12).contains(&month) {
        return None;
    }
    NaiveDate::from_ymd_opt(year, month, day)
}

/// Nom des champs de date reconnus sur une ligne de tâche.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateFieldKind {
    Created,
    Scheduled,
    Due,
    Start,
    Done,
    Cancelled,
}

impl DateFieldKind {
    /// Nom utilisé dans les requêtes (filtres `has/no <name> date`, etc.).
    pub fn field_name(self) -> &'static str {
        match self {
            DateFieldKind::Created => "created",
            DateFieldKind::Scheduled => "scheduled",
            DateFieldKind::Due => "due",
            DateFieldKind::Start => "start",
            DateFieldKind::Done => "done",
            DateFieldKind::Cancelled => "cancelled",
        }
    }

    pub fn from_field_name(name: &str) -> Option<DateFieldKind> {
        Some(match name.to_ascii_lowercase().as_str() {
            "created" => DateFieldKind::Created,
            "scheduled" => DateFieldKind::Scheduled,
            "due" => DateFieldKind::Due,
            "start" | "starts" => DateFieldKind::Start,
            "done" => DateFieldKind::Done,
            "cancelled" => DateFieldKind::Cancelled,
            _ => return None,
        })
    }
}

/// Une tâche extraite d'une ligne Markdown. Le type est volontairement
/// sérialisable en l'état vers le frontend (camelCase).
#[derive(Debug, Clone)]
pub struct TaskItem {
    pub relative_path: String,
    pub note_title: String,
    /// Ligne 1-based dans la note (frontmatter inclus).
    pub line: usize,
    /// Indentation exacte devant le marqueur de liste (pour `exclude sub-items`).
    pub indentation: String,
    pub list_marker: String,
    pub status_symbol: String,
    pub status_name: String,
    pub status_type: StatusType,
    pub heading: Option<String>,
    /// Description après suppression des signifiants emoji et remise des tags
    /// finaux (comme `task.description` d'Obsidian Tasks).
    pub description: String,
    /// Corps après retrait du block link, avant la boucle des signifiants.
    pub description_raw: String,
    pub tags: Vec<String>,
    pub priority: Priority,
    pub is_recurring: bool,
    pub recurrence_rule: String,
    pub on_completion: String,
    pub block_link: String,
    pub id: String,
    pub depends_on: Vec<String>,
    pub created: TaskDate,
    pub scheduled: TaskDate,
    pub due: TaskDate,
    pub start: TaskDate,
    pub done: TaskDate,
    pub cancelled: TaskDate,
    /// Ligne brute complète dans la note (`originalMarkdown`).
    pub original_markdown: String,
}

impl TaskItem {
    pub fn is_done(&self) -> bool {
        self.status_type.is_done()
    }

    /// Sous-élément : indentation contenant au moins une espace ou tabulation
    /// (`>` seul n'indente pas).
    pub fn is_sub_item(&self) -> bool {
        self.indentation
            .chars()
            .any(|c| c == ' ' || c == '\t')
    }

    pub fn date(&self, kind: DateFieldKind) -> &TaskDate {
        match kind {
            DateFieldKind::Created => &self.created,
            DateFieldKind::Scheduled => &self.scheduled,
            DateFieldKind::Due => &self.due,
            DateFieldKind::Start => &self.start,
            DateFieldKind::Done => &self.done,
            DateFieldKind::Cancelled => &self.cancelled,
        }
    }

    /// `task.happens` : plus tôt des dates valides start/scheduled/due
    /// (les dates invalides sont ignorées).
    pub fn happens_date(&self) -> Option<NaiveDate> {
        [self.start.date, self.scheduled.date, self.due.date]
            .into_iter()
            .flatten()
            .min()
    }

    /// Une des trois dates start/scheduled/due est-elle présente (même invalide) ?
    /// Sert à `has happens date` / `no happens date`.
    pub fn has_happens_date(&self) -> bool {
        self.start.is_present() || self.scheduled.is_present() || self.due.is_present()
    }

    // ---- Champs fichier (cf. `Task`/`TasksFile`) ----

    /// Chemin relatif avec `.md` (`task.path`).
    pub fn path(&self) -> &str {
        &self.relative_path
    }

    /// `task.filename` : nom de fichier SANS extension (null si pas de nom).
    pub fn filename(&self) -> &str {
        &self.note_title
    }

    /// `FilenameField.value` : nom de fichier AVEC extension.
    pub fn filename_md(&self) -> String {
        format!("{}.md", self.note_title)
    }

    /// `task.file.folder` : dossier contenant la note, finit par `/`
    /// (`/` à la racine du vault).
    pub fn folder(&self) -> String {
        match self.relative_path.rfind('/') {
            Some(index) => self.relative_path[..=index].to_string(),
            None => "/".to_string(),
        }
    }

    /// `task.file.root` : premier dossier avec `/`, ou `/` à la racine.
    pub fn root(&self) -> String {
        let path = self.relative_path.trim_start_matches('/');
        match path.find('/') {
            Some(index) => path[..=index].to_string(),
            None => "/".to_string(),
        }
    }

    /// `HeadingField.value` : titre parent ou chaîne vide.
    pub fn heading_value(&self) -> &str {
        self.heading.as_deref().unwrap_or("")
    }
}

/// Tâches extraites d'une note.
#[derive(Debug, Clone, Default)]
pub struct NoteTasks {
    pub relative_path: String,
    pub title: String,
    pub tasks: Vec<TaskItem>,
}

// ---- Types sérialisés vers le frontend ----

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDateOut {
    /// `absent` | `valid` | `invalid`
    pub state: &'static str,
    pub value: Option<String>,
}

impl TaskDateOut {
    pub fn from_task_date(date: &TaskDate) -> TaskDateOut {
        match (&date.raw, &date.date) {
            (None, _) => TaskDateOut { state: "absent", value: None },
            (Some(raw), None) => TaskDateOut { state: "invalid", value: Some(raw.clone()) },
            (Some(raw), Some(_)) => TaskDateOut { state: "valid", value: Some(raw.clone()) },
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDatesOut {
    pub created: TaskDateOut,
    pub scheduled: TaskDateOut,
    pub start: TaskDateOut,
    pub due: TaskDateOut,
    pub done: TaskDateOut,
    pub cancelled: TaskDateOut,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItemOut {
    pub relative_path: String,
    pub note_title: String,
    pub line: usize,
    pub indentation: String,
    pub list_marker: String,
    pub status_symbol: String,
    pub status_name: String,
    pub status_type: StatusType,
    pub done: bool,
    pub heading: Option<String>,
    pub description: String,
    pub tags: Vec<String>,
    pub priority: Priority,
    pub is_recurring: bool,
    pub recurrence_rule: String,
    pub on_completion: String,
    pub block_link: String,
    pub id: String,
    pub depends_on: Vec<String>,
    pub dates: TaskDatesOut,
    /// Urgence calculée pour la date « aujourd'hui » de la requête.
    pub urgency: f64,
    pub raw_line: String,
}

/// Groupe de résultats. `tasks` contient des index dans `TaskQueryResult::tasks`
/// (liste plate en ordre d'affichage) pour éviter la duplication des tâches.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskGroupOut {
    /// Clé brute du groupe (avec les préfixes `%%…%%` d'Obsidian Tasks éventuels).
    pub key: String,
    /// Libellé affichable (sans le préfixe masqué).
    pub label: String,
    /// 1 = premier `group by` (h4), 2 = h5, 3+ = h6.
    pub level: u8,
    /// Note source du groupe (groupes par path/filename/backlink), sinon null.
    pub relative_path: Option<String>,
    /// Nombre de tâches affichées dans ce groupe-feuille.
    pub count: u64,
    /// Nombre de tâches du groupe avant `limit groups`.
    pub total_in_group: u64,
    pub tasks: Vec<usize>,
    pub children: Vec<TaskGroupOut>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryWarning {
    pub line: Option<usize>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskQueryResult {
    /// Groupes (hiérarchie). Vide si la requête n'a pas de `group by`.
    pub groups: Vec<TaskGroupOut>,
    /// Tâches en ordre d'affichage (plate, depth-first) ; les groupes pointent dedans.
    pub tasks: Vec<TaskItemOut>,
    /// Nombre de tâches uniques réellement affichées (après `limit`/`limit groups`).
    pub total: u64,
    /// Nombre de tâches correspondant aux filtres, avant toute limite.
    pub total_before_limit: u64,
    /// Nombre d'occurrences affichées (une tâche multi-tags peut apparaître
    /// dans plusieurs groupes).
    pub shown: u64,
    /// Vrai si le plafond dur de sécurité a tronqué les résultats.
    pub truncated: bool,
    /// `show group count` : afficher le nombre de tâches des groupes-feuilles.
    pub show_group_count: bool,
    pub warnings: Vec<QueryWarning>,
    pub explanation: Option<String>,
}

/// Erreur de requête : message lisible + ligne fautive (1-based) si connue.
#[derive(Debug, Clone)]
pub struct QueryError {
    pub message: String,
    pub line: Option<usize>,
}

impl From<String> for QueryError {
    fn from(message: String) -> QueryError {
        QueryError {
            message,
            line: None,
        }
    }
}

impl QueryError {
    pub fn new(message: impl Into<String>, line: Option<usize>) -> QueryError {
        QueryError {
            message: message.into(),
            line,
        }
    }

    /// Message complet avec numéro de ligne, prêt pour l'IPC/HTTP.
    pub fn display(&self) -> String {
        match self.line {
            Some(line) => format!("{} (ligne {})", self.message, line),
            None => self.message.clone(),
        }
    }
}

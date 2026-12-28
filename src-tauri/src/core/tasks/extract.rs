//! Extraction des lignes de tâches Markdown, portage fidèle de
//! `TaskRegularExpressions` + `DefaultTaskSerializer.deserialize`
//! (obsidian-tasks-group/obsidian-tasks, MIT).
//!
//! Règles :
//! - seules les lignes de liste à case à cocher produisent des tâches
//!   (`[\s\t>]*` + `[-*+]`/`N.`/`N)` + espaces + `[x]`) ;
//! - le frontmatter YAML et les blocs de code (``` / ~~~) ne produisent jamais
//!   de tâche (y compris les blocs `tasks` eux-mêmes) ;
//! - les signifiants emoji sont retirés depuis la fin de la description,
//!   en boucle (max 20 tours), dans l'ordre de la source ;
//! - les tags finaux sont remis dans la description puis re-parsés.

use chrono::NaiveDate;
use regex::Regex;
use std::sync::OnceLock;

use super::model::{DateFieldKind, NoteTasks, TaskDate, TaskItem};
use super::status::{Priority, StatusRegistry};

// ---- Regex (équivalents directs de `TaskRegularExpressions` / `DEFAULT_SYMBOLS`) ----

/// `taskRegex` : `^([\s\t>]*)([-*+]|[0-9]+[.)]) +\[(.)\] *(.*)$`
fn task_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^([\s\t>]*)([-*+]|[0-9]+[.)])[ ]+\[(.)\][ ]*(.*)$").expect("regex taskRegex")
    })
}

/// `blockLinkRegex` : ` \^[a-zA-Z0-9-]+$` (l'espace initial fait partie du lien)
fn block_link_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"( \^[a-zA-Z0-9-]+)$").expect("regex blockLink"))
}

/// `fieldRegex('(🔺|⏫|🔼|🔽|⏬)', '')` : priorités en fin de ligne.
fn priority_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new("(?:\u{1F53A}|\u{23EB}|\u{1F53C}|\u{1F53D}|\u{23EC})\u{FE0F}?$")
            .expect("regex priority")
    })
}

/// `dateFieldRegex(symbols)` : `SYMBOL\uFE0F? *(\d{4}-\d{2}-\d{2})$`
fn date_regex(symbols: &str) -> Regex {
    Regex::new(&format!(
        r"(?:{})\u{{FE0F}}?[ ]*(\d{{4}}-\d{{2}}-\d{{2}})$",
        symbols
    ))
    .expect("regex dateField")
}

fn done_date_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| date_regex("\u{2705}"))
}

fn cancelled_date_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| date_regex("\u{274C}"))
}

fn due_date_regex() -> &'static Regex {
    // 📅 | 📆 | 🗓
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| date_regex("\u{1F4C5}|\u{1F4C6}|\u{1F5D3}"))
}

fn scheduled_date_regex() -> &'static Regex {
    // ⏳ | ⌛
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| date_regex("\u{23F3}|\u{231B}"))
}

fn start_date_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| date_regex("\u{1F6EB}"))
}

fn created_date_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| date_regex("\u{2795}"))
}

/// `fieldRegex('🔁', '([a-zA-Z0-9, !]+)')`
fn recurrence_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new("\u{1F501}\u{FE0F}?[ ]*([a-zA-Z0-9, !]+)$").expect("regex recurrence")
    })
}

/// `fieldRegex('🏁', '([a-zA-Z]+)')`
fn on_completion_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new("\u{1F3C1}\u{FE0F}?[ ]*([a-zA-Z]+)$").expect("regex onCompletion"))
}

/// Caractères interdits dans le corps d'un tag (après `#`), d'après
/// `TaskRegularExpressions.hashTags`. Définition unique d'un tag, partagée avec
/// `core::tags` (arborescence de tags de la barre latérale).
pub const TAG_FORBIDDEN_CHARS: &str = r#" !@#$%^&*(),.?":{}|<>"#;

/// Caractère autorisé dans un tag (les blancs sont toujours des séparateurs).
pub fn is_tag_char(c: char) -> bool {
    !c.is_whitespace() && !TAG_FORBIDDEN_CHARS.contains(c)
}

fn hashtag_pattern(suffix: &str) -> String {
    format!(r"(^|\s)#[^{}]+{suffix}", regex::escape(TAG_FORBIDDEN_CHARS))
}

/// `hashTagsFromEnd` : `(^|\s)#[^ !@#$%^&*(),.?":{}|<>]+$`
fn hashtag_end_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(&hashtag_pattern("$")).expect("regex hashTagsFromEnd"))
}

/// `Task.extractHashtags` : `(^|\s)#[^ !@#$%^&*(),.?":{}|<>]+` (global)
fn hashtag_all_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(&hashtag_pattern("")).expect("regex hashTags"))
}

/// `fieldRegex('🆔', '([a-zA-Z0-9-_]+)')`
fn id_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new("\u{1F194}\u{FE0F}?[ ]*([a-zA-Z0-9-_]+)$").expect("regex id"))
}

/// `fieldRegex('⛔', <séquence d'ids>)`
fn depends_on_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new("\u{26D4}\u{FE0F}?[ ]*([a-zA-Z0-9-_]+( *, *[a-zA-Z0-9-_]+) *)$")
            .expect("regex dependsOn")
    })
}

/// Titre de note : dernier segment du chemin sans extension.
pub fn note_title(relative_path: &str) -> String {
    relative_path
        .rsplit('/')
        .next()
        .unwrap_or(relative_path)
        .trim_end_matches(".md")
        .to_string()
}

/// Début de liste : indentation + marqueur + espace (utilisé pour couper les
/// paragraphes setext et n'est pas限 au checkbox).
fn list_item_prefix(line: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[\s\t>]*([-*+]|[0-9]+[.)])[ \t]").expect("regex listItem"))
        .is_match(line)
}

/// Titre ATX (`#` à `######`, avec ou sans `>` de citation/callout devant).
/// Comme Obsidian : `#Titre` sans espace n'est PAS un titre.
fn atx_heading(line: &str) -> Option<String> {
    let mut content = line.trim();
    while let Some(stripped) = content.strip_prefix('>') {
        content = stripped.trim_start();
    }
    let hashes = content.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &content[hashes..];
    if !rest.is_empty() && !rest.starts_with([' ', '\t']) {
        return None; // `#Titre` collé : paragraphe, pas un titre.
    }
    let text = rest.trim().trim_end_matches('#').trim_end();
    Some(text.trim().to_string())
}

/// Ouvre-t-on une clôture de code ``` ou ~~~ (≥ 3, jusqu'à 3 espaces d'indentation) ?
fn opening_fence(line: &str) -> Option<(char, usize)> {
    let trimmed = line.trim_start();
    if trimmed.len() < 3 {
        return None;
    }
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = trimmed.chars().take_while(|c| *c == first).count();
    if count >= 3 {
        Some((first, count))
    } else {
        None
    }
}

/// Ferme-t-on la clôture ouverte ? (même caractère, au moins aussi longue,
/// rien d'autre que des espaces ensuite.)
fn closes_fence(line: &str, fence_char: char, fence_len: usize) -> bool {
    let trimmed = line.trim_start();
    let count = trimmed.chars().take_while(|c| *c == fence_char).count();
    if count < fence_len {
        return false;
    }
    trimmed[count..].trim().is_empty()
}

/// Extrait toutes les tâches d'une note.
pub fn extract_note(relative_path: &str, content: &str) -> NoteTasks {
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let title = note_title(relative_path);
    let mut tasks = Vec::new();

    let lines: Vec<&str> = content.split('\n').collect();
    let mut index = 0;

    // Frontmatter YAML : `---` … `---` en tête, jamais source de tâches.
    // Si le délimiteur fermant manque, on traite tout comme du contenu
    // (comme `render::strip_frontmatter`).
    if !lines.is_empty() && lines[0].trim_end_matches('\r') == "---" {
        let mut closer = None;
        for (offset, candidate) in lines.iter().enumerate().skip(1) {
            if candidate.trim_end_matches('\r') == "---" {
                closer = Some(offset);
                break;
            }
        }
        if let Some(offset) = closer {
            index = offset + 1;
        }
    }

    let mut fence: Option<(char, usize)> = None;
    let mut heading: Option<String> = None;
    // Dernier paragraphe candidat pour un titre setext (`===` / `---` dessous).
    let mut previous_paragraph: Option<String> = None;

    while index < lines.len() {
        let raw = lines[index].trim_end_matches('\r');
        let line_number = index + 1; // 1-based, frontmatter inclus.

        if let Some((fence_char, fence_len)) = fence {
            if closes_fence(raw, fence_char, fence_len) {
                fence = None;
            }
            index += 1;
            continue;
        }

        if let Some((fence_char, fence_len)) = opening_fence(raw) {
            fence = Some((fence_char, fence_len));
            previous_paragraph = None;
            index += 1;
            continue;
        }

        if let Some(heading_text) = atx_heading(raw) {
            heading = Some(heading_text);
            previous_paragraph = None;
            index += 1;
            continue;
        }

        // Titre setext : une ligne `---`/`===` ne devient un titre que si elle
        // prolonge un paragraphe (pas après une liste, une citation, un titre…).
        let trimmed = raw.trim();
        let is_setext = (trimmed.len() >= 1)
            && (trimmed.chars().all(|c| c == '=')
                || trimmed.chars().all(|c| c == '-'));
        if is_setext {
            if let Some(paragraph) = previous_paragraph.take() {
                heading = Some(paragraph);
            } else {
                previous_paragraph = None;
            }
            index += 1;
            continue;
        }

        if let Some(task) = parse_task_line(raw, relative_path, &title, line_number, heading.clone())
        {
            tasks.push(task);
            previous_paragraph = None;
        } else if trimmed.is_empty() || list_item_prefix(raw) || trimmed.starts_with('>') {
            previous_paragraph = None;
        } else if trimmed.starts_with('|') {
            previous_paragraph = None;
        } else {
            previous_paragraph = Some(trimmed.to_string());
        }
        index += 1;
    }

    NoteTasks {
        relative_path: relative_path.to_string(),
        title,
        tasks,
    }
}

/// Analyse une ligne candidate (déjà validée par `taskRegex`).
pub fn parse_task_line(
    line: &str,
    relative_path: &str,
    title: &str,
    line_number: usize,
    heading: Option<String>,
) -> Option<TaskItem> {
    let captures = task_regex().captures(line)?;
    let indentation = captures.get(1).map(|m| m.as_str()).unwrap_or("");
    let list_marker = captures.get(2).map(|m| m.as_str()).unwrap_or("-");
    let status_symbol = captures.get(3).map(|m| m.as_str()).unwrap_or(" ");
    let mut body = captures.get(4).map(|m| m.as_str()).unwrap_or("").trim().to_string();

    let registry = StatusRegistry::default();
    let status = registry.by_symbol_or_create(status_symbol);

    // Block link en fin de ligne : ` ^identifiant`
    let mut block_link = String::new();
    if let Some(captures) = block_link_regex().captures(&body) {
        block_link = captures.get(1).map(|m| m.as_str()).unwrap_or("").to_string();
        body = block_link_regex().replace(&body, "").trim().to_string();
    }

    let description_raw = body.clone();
    let parsed = parse_signifiers(body);
    let description = parsed.description;

    Some(TaskItem {
        relative_path: relative_path.to_string(),
        note_title: title.to_string(),
        line: line_number,
        indentation: indentation.to_string(),
        list_marker: list_marker.to_string(),
        status_symbol: status.symbol,
        status_name: status.name,
        status_type: status.status_type,
        heading,
        tags: extract_hashtags(&description),
        priority: parsed.priority,
        description,
        description_raw,
        is_recurring: parsed.is_recurring,
        recurrence_rule: parsed.recurrence_rule,
        on_completion: parsed.on_completion,
        block_link,
        id: parsed.id,
        depends_on: parsed.depends_on,
        created: parsed.created,
        scheduled: parsed.scheduled,
        due: parsed.due,
        start: parsed.start,
        done: parsed.done,
        cancelled: parsed.cancelled,
        original_markdown: line.to_string(),
    })
}

/// Résultat de la boucle des signifiants.
#[derive(Debug, Default)]
struct Signifiers {
    description: String,
    priority: Priority,
    created: TaskDate,
    scheduled: TaskDate,
    due: TaskDate,
    start: TaskDate,
    done: TaskDate,
    cancelled: TaskDate,
    recurrence_rule: String,
    is_recurring: bool,
    on_completion: String,
    id: String,
    depends_on: Vec<String>,
}

/// `DefaultTaskSerializer.deserialize` : retire les signifiants depuis la fin,
/// en boucle (20 runs max), puis remet les tags dans la description.
fn parse_signifiers(mut line: String) -> Signifiers {
    let mut result = Signifiers::default();
    // Tags retirés depuis la fin puis remis dans la description (ordre conservé).
    let mut trailing_tags: Vec<String> = Vec::new();

    let mut runs = 0;
    loop {
        let mut matched = false;

        // Ordre identique à la source : priority, done, cancelled, due,
        // scheduled, start, created, recurrence, onCompletion, tags, id, dependsOn.
        if let Some(captures) = priority_regex().captures(&line) {
            let symbol = captures.get(0).map(|m| m.as_str()).unwrap_or("");
            result.priority = priority_from_symbol(symbol);
            line = priority_regex().replace(&line, "").trim().to_string();
            matched = true;
        }

        for (regex, target) in [
            (done_date_regex(), DateFieldKind::Done),
            (cancelled_date_regex(), DateFieldKind::Cancelled),
            (due_date_regex(), DateFieldKind::Due),
            (scheduled_date_regex(), DateFieldKind::Scheduled),
            (start_date_regex(), DateFieldKind::Start),
            (created_date_regex(), DateFieldKind::Created),
        ] {
            if let Some(captures) = regex.captures(&line) {
                let raw = captures.get(1).map(|m| m.as_str()).unwrap_or("").to_string();
                let date = TaskDate::present(raw);
                match target {
                    DateFieldKind::Done => result.done = date,
                    DateFieldKind::Cancelled => result.cancelled = date,
                    DateFieldKind::Due => result.due = date,
                    DateFieldKind::Scheduled => result.scheduled = date,
                    DateFieldKind::Start => result.start = date,
                    DateFieldKind::Created => result.created = date,
                }
                line = regex.replace(&line, "").trim().to_string();
                matched = true;
            }
        }

        if let Some(captures) = recurrence_regex().captures(&line) {
            let rule = captures
                .get(1)
                .map(|m| m.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            // V1 : la règle n'est « valide » que si elle commence par `every`
            // (insensible à la casse), comme `Recurrence.fromText` exige un
            // préfixe `every` ; sinon la récurrence est ignorée (null côté Tasks).
            result.is_recurring = rule.to_ascii_lowercase().starts_with("every");
            if result.is_recurring {
                result.recurrence_rule = rule;
            }
            line = recurrence_regex().replace(&line, "").trim().to_string();
            matched = true;
        }

        if let Some(captures) = on_completion_regex().captures(&line) {
            result.on_completion = captures
                .get(1)
                .map(|m| m.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            line = on_completion_regex().replace(&line, "").trim().to_string();
            matched = true;
        }

        // Tags en fin de ligne : retirés pour laisser parser les autres
        // signifiants, remis ensuite à gauche (parse de droite à gauche).
        if let Some(captures) = hashtag_end_regex().captures(&line) {
            let tag = captures.get(0).map(|m| m.as_str()).unwrap_or("").trim().to_string();
            trailing_tags.insert(0, tag);
            line = hashtag_end_regex().replace(&line, "").trim().to_string();
            matched = true;
        }

        if let Some(captures) = id_regex().captures(&line) {
            result.id = captures
                .get(1)
                .map(|m| m.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            line = id_regex().replace(&line, "").trim().to_string();
            matched = true;
        }

        if let Some(captures) = depends_on_regex().captures(&line) {
            let ids = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            result.depends_on = ids
                .replace(' ', "")
                .split(',')
                .filter(|item| !item.is_empty())
                .map(str::to_string)
                .collect();
            line = depends_on_regex().replace(&line, "").trim().to_string();
            matched = true;
        }

        runs += 1;
        if !matched || runs >= 20 {
            break;
        }
    }

    if !trailing_tags.is_empty() {
        if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(&trailing_tags.join(" "));
    }

    result.description = line;
    result
}

fn priority_from_symbol(symbol: &str) -> Priority {
    match symbol.trim_end_matches('\u{FE0F}') {
        "\u{1F53A}" => Priority::Highest,
        "\u{23EB}" => Priority::High,
        "\u{1F53C}" => Priority::Medium,
        "\u{1F53D}" => Priority::Low,
        "\u{23EC}" => Priority::Lowest,
        _ => Priority::None,
    }
}

/// `Task.extractHashtags` sur la description finale (matchs trimés).
pub fn extract_hashtags(description: &str) -> Vec<String> {
    hashtag_all_regex()
        .find_iter(description)
        .map(|m| m.as_str().trim().to_string())
        .collect()
}

/// Date « aujourd'hui » locale, pour les requêtes (filtres relatifs, urgence).
pub fn today_local() -> NaiveDate {
    chrono::Local::now().date_naive()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::model::parse_calendar_date;
    use super::super::status::StatusType;

    fn first(content: &str) -> Option<TaskItem> {
        extract_note("Note.md", content).tasks.into_iter().next()
    }

    #[test]
    fn recognizes_all_list_markers_and_statuses() {
        for (line, symbol, name, status_type) in [
            ("- [ ] a", " ", "Todo", StatusType::Todo),
            ("* [ ] a", " ", "Todo", StatusType::Todo),
            ("+ [ ] a", " ", "Todo", StatusType::Todo),
            ("1. [ ] a", " ", "Todo", StatusType::Todo),
            ("2) [ ] a", " ", "Todo", StatusType::Todo),
            ("- [x] a", "x", "Done", StatusType::Done),
            ("- [/] a", "/", "In Progress", StatusType::InProgress),
            ("- [-] a", "-", "Cancelled", StatusType::Cancelled),
        ] {
            let task = first(&format!("{}\n", line)).unwrap_or_else(|| panic!("no task for {line}"));
            assert_eq!(task.status_symbol, symbol, "line: {line}");
            assert_eq!(task.status_name, name, "line: {line}");
            assert_eq!(task.status_type, status_type, "line: {line}");
            assert_eq!(task.description, "a", "line: {line}");
        }
    }

    #[test]
    fn unknown_status_symbols_are_todo() {
        // Conformément à StatusRegistry.bySymbolOrCreate → createUnknownStatus.
        let task = first("- [X] capitale\n").unwrap();
        assert_eq!(task.status_name, "Unknown");
        assert_eq!(task.status_type, StatusType::Todo);
        assert!(!task.is_done());
        let held = first("- [h] en pause\n").unwrap();
        assert_eq!(held.status_type, StatusType::Todo);
    }

    #[test]
    fn ignores_frontmatter_and_code_fences() {
        let content = "---\ntags: [lgo, p1]\n---\n- [ ] hors frontmatter\n\n```tasks\n- [ ] dans un bloc tasks\n```\n\n~~~\n- [ ] dans un tilde\n~~~\n- [ ] après\n";
        let note = extract_note("Note.md", content);
        let descriptions: Vec<&str> = note.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(descriptions, vec!["hors frontmatter", "après"]);
        // Les lignes tiennent compte du frontmatter : numérotation réelle.
        assert_eq!(note.tasks[0].line, 4);
    }

    #[test]
    fn crlf_and_unicode_and_callouts() {
        let content = "## Section\r\n> [!todo] Callout\r\n>- [ ] callout collé au chevron\r\n  - [ ] indenté (sous-élément)\r\n";
        let note = extract_note("Note.md", content);
        assert_eq!(note.tasks.len(), 2);
        // `>- [ ]` : indentation ">" sans espace → pas un sous-élément ;
        // `  - [ ]` : indentation avec espaces → sous-élément.
        assert!(!note.tasks[0].is_sub_item());
        assert!(note.tasks[1].is_sub_item());
        assert_eq!(note.tasks[0].heading.as_deref(), Some("Section"));
        assert_eq!(note.tasks[0].line, 3);
    }

    #[test]
    fn heading_tracking_atx_and_setext() {
        let content = "# Titre principal\n\n## Section A\n- [ ] un\n\nParagraphe\nTitre setext\n---\n- [ ] deux\n";
        let note = extract_note("Note.md", content);
        assert_eq!(note.tasks[0].heading.as_deref(), Some("Section A"));
        // `---` sous « Titre setext » en fait un titre h2.
        assert_eq!(note.tasks[1].heading.as_deref(), Some("Titre setext"));
    }

    #[test]
    fn setext_not_after_lists_or_thematic_breaks() {
        let content = "- [ ] tâche\n---\n- [ ] autre\n";
        let note = extract_note("Note.md", content);
        assert_eq!(note.tasks.len(), 2);
        assert_eq!(note.tasks[0].heading, None);
    }

    #[test]
    fn dates_valid_invalid_and_symbols() {
        let task = first("- [ ] fin 📅 2024-02-29 ✅ 2022-02-30 ⏳ 2026-01-02 🛫 2026-04-05 ➕ 2026-05-06\n")
            .unwrap();
        assert!(task.due.is_valid());
        assert_eq!(task.due.raw.as_deref(), Some("2024-02-29"));
        assert_eq!(task.done.date, None, "2022-02-30 est présent mais invalide");
        assert!(task.done.is_present());
        assert_eq!(task.scheduled.raw.as_deref(), Some("2026-01-02"), "⏳ accepté");
        let alt = first("- [ ] fin ⌛ 2026-01-02\n").unwrap();
        assert_eq!(alt.scheduled.raw.as_deref(), Some("2026-01-02"), "⌛ accepté");
        assert_eq!(task.start.raw.as_deref(), Some("2026-04-05"));
        assert_eq!(task.created.raw.as_deref(), Some("2026-05-06"));
        assert_eq!(task.description, "fin");
    }

    #[test]
    fn block_link_removed_from_description() {
        let task = first("- [ ] description ^block-id123\n").unwrap();
        assert_eq!(task.description, "description");
        assert_eq!(task.block_link, " ^block-id123");
        // Sans espace avant ^ : pas un block link (cf. blockLinkRegex).
        let plain = first("- [ ] description^not-a-link\n").unwrap();
        assert_eq!(plain.description, "description^not-a-link");
        assert_eq!(plain.block_link, "");
    }

    #[test]
    fn priority_variants_and_vs16() {
        for (line, priority) in [
            ("- [ ] a \u{1F53A}", Priority::Highest),
            ("- [ ] a \u{23EB}", Priority::High),
            ("- [ ] a \u{1F53C}\u{FE0F}", Priority::Medium),
            ("- [ ] a \u{1F53D}", Priority::Low),
            ("- [ ] a \u{23EC}", Priority::Lowest),
            ("- [ ] a", Priority::None),
        ] {
            let task = first(&format!("{}\n", line)).unwrap();
            assert_eq!(task.priority, priority, "line: {line}");
        }
        // Plusieurs priorités : la première de la ligne gagne (écrasements successifs).
        let task = first("- [ ] a \u{23EB} \u{1F53A}\n").unwrap();
        assert_eq!(task.priority, Priority::High);
    }

    #[test]
    fn tags_extraction_and_trailing_reinsertion() {
        let task = first("- [ ] Faire X #lgo #p1\n").unwrap();
        assert_eq!(task.description, "Faire X #lgo #p1");
        assert_eq!(task.tags, vec!["#lgo", "#p1"]);

        // Tag mélangé aux signifiants : remis dans la description.
        let task = first("- [ ] Do something #tag1 📅 2024-01-02 #tag2\n").unwrap();
        assert_eq!(task.description, "Do something #tag1 #tag2");
        assert_eq!(task.tags, vec!["#tag1", "#tag2"]);
        assert_eq!(task.due.raw.as_deref(), Some("2024-01-02"));

        // Sous-tags et caractères exclus.
        let task = first("- [ ] a #foo/bar-baz\n").unwrap();
        assert_eq!(task.tags, vec!["#foo/bar-baz"]);
        let task = first("- [ ] url http://x/#frag pas un tag\n").unwrap();
        assert_eq!(task.tags, Vec::<String>::new());
    }

    #[test]
    fn shared_tag_definition_keeps_the_original_task_regex() {
        let original = Regex::new(r#"(^|\s)#[^ !@#$%^&*(),.?":{}|<>]+"#).unwrap();
        for sample in [
            "a #lgo #p1", "#début", "x#no", "#foo/bar-baz.", "(#x) #y,z", "#a!b #c?d", "#\u{e9}t\u{e9}",
            "#a[b] #c;d #e'f", "# titre", "#tab\tsuite", "#q\"r #s:t #u{v} #w|x #y<z>",
        ] {
            let expected: Vec<&str> = original.find_iter(sample).map(|m| m.as_str()).collect();
            let shared: Vec<&str> = hashtag_all_regex().find_iter(sample).map(|m| m.as_str()).collect();
            assert_eq!(shared, expected, "sample: {sample}");
        }
        assert!(is_tag_char('é') && is_tag_char('/') && is_tag_char('-'));
        assert!(!is_tag_char(' ') && !is_tag_char('\t') && !is_tag_char('#') && !is_tag_char(','));
    }

    #[test]
    fn recurrence_rules() {
        let task = first("- [ ] a 🔁 every week\n").unwrap();
        assert!(task.is_recurring);
        assert_eq!(task.recurrence_rule, "every week");
        assert_eq!(task.description, "a");
        let task = first("- [ ] a 🔁 weekly\n").unwrap();
        assert!(!task.is_recurring, "règle sans `every` ignorée");
    }

    #[test]
    fn id_depends_on_on_completion() {
        let task = first("- [ ] a 🆔 abc123 ⛔ x1, y2 🏁 delete\n").unwrap();
        assert_eq!(task.id, "abc123");
        assert_eq!(task.depends_on, vec!["x1", "y2"]);
        assert_eq!(task.on_completion, "delete");
        assert_eq!(task.description, "a");
    }

    #[test]
    fn file_fields() {
        let note = extract_note("Work/Deep/Note.md", "- [ ] a\n");
        let task = &note.tasks[0];
        assert_eq!(task.path(), "Work/Deep/Note.md");
        assert_eq!(task.filename(), "Note");
        assert_eq!(task.filename_md(), "Note.md");
        assert_eq!(task.folder(), "Work/Deep/");
        assert_eq!(task.root(), "Work/");

        let root = extract_note("Note.md", "- [ ] a\n");
        assert_eq!(root.tasks[0].folder(), "/");
        assert_eq!(root.tasks[0].root(), "/");
    }

    #[test]
    fn calendar_date_validation() {
        assert!(parse_calendar_date("2024-02-29").is_some());
        assert!(parse_calendar_date("2023-02-29").is_none());
        assert!(parse_calendar_date("2022-02-30").is_none());
        assert!(parse_calendar_date("2022-13-01").is_none());
        assert!(parse_calendar_date("2022-00-10").is_none());
        assert!(parse_calendar_date("2022-1-1").is_none());
        assert!(parse_calendar_date("garbage").is_none());
    }
}

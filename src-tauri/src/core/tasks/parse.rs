//! Analyse des requêtes `tasks` : scanner (continuations `\`, commentaires),
//! instructions (filtres, tri, groupement, limites) et expressions booléennes
//! `AND`/`OR`/`NOT`/`XOR` avec parenthèses.
//!
//! Portage de la sémantique d'Obsidian Tasks (MIT) avec deux écarts assumés et
//! documentés : les lignes sont trimées avant analyse (Tasks exige un match
//! exact), et `sort by`/`group by` sont ancrés fin de ligne (Tasks ignore le
//! texte en trop). Les instructions non supportées (functions JS, layout,
//! presets…) produisent une erreur explicite, jamais un silence trompeur.

use chrono::{Datelike, NaiveDate};
use regex::Regex;
use std::sync::OnceLock;

use super::model::{DateFieldKind, QueryError};
use super::status::{Priority, StatusType};

/// Bornes de robustesse (cf. PLAN/tasks.md §5.2).
pub const MAX_QUERY_CHARS: usize = 8000;
pub const MAX_QUERY_LINES: usize = 100;

// ---- Requête analysée ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextFieldKind {
    Path,
    Root,
    Folder,
    Filename,
    Heading,
    Description,
    Recurrence,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateFieldFilter {
    Due,
    Done,
    Scheduled,
    Start,
    Created,
    Cancelled,
}

impl DateFieldFilter {
    pub fn kind(self) -> DateFieldKind {
        match self {
            DateFieldFilter::Due => DateFieldKind::Due,
            DateFieldFilter::Done => DateFieldKind::Done,
            DateFieldFilter::Scheduled => DateFieldKind::Scheduled,
            DateFieldFilter::Start => DateFieldKind::Start,
            DateFieldFilter::Created => DateFieldKind::Created,
            DateFieldFilter::Cancelled => DateFieldKind::Cancelled,
        }
    }

    /// Nom utilisé dans les explications (`fieldNameForExplanation`).
    pub fn display_name(self) -> &'static str {
        match self {
            DateFieldFilter::Start => "start",
            DateFieldFilter::Due => "due",
            DateFieldFilter::Done => "done",
            DateFieldFilter::Scheduled => "scheduled",
            DateFieldFilter::Created => "created",
            DateFieldFilter::Cancelled => "cancelled",
        }
    }

    /// Seul `start` inclut les tâches sans date (cf. `StartDateField`).
    pub fn matches_when_missing(self) -> bool {
        self == DateFieldFilter::Start
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateOp {
    Before,
    After,
    On,
    OnOrBefore,
    OnOrAfter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PriorityOp {
    Is,
    Above,
    Below,
    Not,
}

/// Filtre élémentaire (une instruction).
#[derive(Debug, Clone, PartialEq)]
pub enum SimpleFilter {
    Done(bool),
    StatusType { status_type: StatusType, negate: bool },
    Recurring(bool),
    ExcludeSubItems,
    HasTags(bool),
    TagsInclude { text: String, negate: bool },
    TextField { field: TextFieldKind, text: String, negate: bool },
    Priority { op: PriorityOp, level: Priority },
    DatePresence { field: DateFieldFilter, present: bool },
    DateInvalid { field: DateFieldFilter },
    DateCompare { field: DateFieldFilter, op: DateOp, date: NaiveDate },
    HappensPresence { present: bool },
    HappensCompare { op: DateOp, date: NaiveDate },
}

impl SimpleFilter {
    /// Ligne d'explication `explain` (dates développées).
    pub fn explanation(&self, instruction: &str) -> String {
        match self {
            SimpleFilter::Done(true) => "status type is DONE or CANCELLED or NON_TASK".to_string(),
            SimpleFilter::Done(false) => "status type is TODO or IN_PROGRESS or ON_HOLD".to_string(),
            SimpleFilter::DateCompare { field, op, date } => {
                let mut text = format!(
                    "{} date is {} {}",
                    field.display_name(),
                    match op {
                        DateOp::Before => "before",
                        DateOp::After => "after",
                        DateOp::On => "on",
                        DateOp::OnOrBefore => "on or before",
                        DateOp::OnOrAfter => "on or after",
                    },
                    format_explain_date(*date)
                );
                if field.matches_when_missing() {
                    text.push_str(&format!(" OR no {} date", field.display_name()));
                }
                text
            }
            SimpleFilter::HappensCompare { op, date } => format!(
                "due, start or scheduled date is {} {}",
                match op {
                    DateOp::Before => "before",
                    DateOp::After => "after",
                    DateOp::On => "on",
                    DateOp::OnOrBefore => "on or before",
                    DateOp::OnOrAfter => "on or after",
                },
                format_explain_date(*date)
            ),
            SimpleFilter::Priority { op: PriorityOp::Is, level } => {
                format!("priority is {}", level.as_str())
            }
            _ => instruction.to_string(),
        }
    }
}

/// Arbre de filtres d'une ligne (combinaisons booléennes).
#[derive(Debug, Clone, PartialEq)]
pub enum FilterAst {
    Simple { filter: SimpleFilter, instruction: String },
    Not(Box<FilterAst>),
    And(Box<FilterAst>, Box<FilterAst>),
    Or(Box<FilterAst>, Box<FilterAst>),
    Xor(Box<FilterAst>, Box<FilterAst>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortField {
    Status,
    StatusType,
    Urgency,
    Priority,
    Due,
    Done,
    Scheduled,
    Start,
    Created,
    Cancelled,
    Happens,
    Path,
    Filename,
    Heading,
    Description,
    Tag(usize),
    Recurring,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupField {
    Path,
    Root,
    Folder,
    Filename,
    Heading,
    Backlink,
    Status,
    StatusType,
    Priority,
    Urgency,
    Recurring,
    Recurrence,
    Tags,
    Due,
    Done,
    Scheduled,
    Start,
    Created,
    Cancelled,
    Happens,
}

#[derive(Debug, Clone)]
pub struct Sorter {
    pub field: SortField,
    pub reverse: bool,
    pub instruction: String,
}

#[derive(Debug, Clone)]
pub struct Grouper {
    pub field: GroupField,
    pub reverse: bool,
    pub instruction: String,
}

#[derive(Debug, Clone, Default)]
pub struct ParsedQuery {
    pub filters: Vec<FilterAst>,
    pub sorters: Vec<Sorter>,
    pub groupers: Vec<Grouper>,
    pub limit: Option<u32>,
    pub limit_groups: Option<u32>,
    pub explain: bool,
    pub show_group_count: bool,
}

// ---- Scanner : continuations et lignes logiques ----

struct Statement {
    line: usize,
    text: String,
}

/// Équivalent de `continueLines` (Query/Scanner.ts) : un nombre pair (≥ 2) de
/// backslashes finaux est littéral (un seul backslash conservé), un backslash
/// final unique continue sur la ligne suivante avec une espace.
fn scan_statements(source: &str) -> Vec<Statement> {
    let mut statements = Vec::new();
    let mut current = String::new();
    let mut current_line = 0;
    let mut continue_previous = false;

    // Une fin de ligne garantie évite de perdre la dernière instruction (cf. #3137).
    let source = format!("{}\n", source);
    for (offset, raw) in source.split('\n').enumerate() {
        let input_line = raw.trim_end_matches('\r');
        let line_number = offset + 1;
        let mut adjusted = input_line.to_string();
        if continue_previous {
            adjusted = adjusted.trim_start_matches([' ', '\t']).to_string();
        }
        let ends_two = adjusted.ends_with("\\\\");
        let ends_one = input_line.ends_with('\\');
        if ends_two {
            adjusted.pop();
        } else if ends_one {
            adjusted = trimmed_ending_slash(&adjusted);
        }

        if continue_previous {
            current.push(' ');
            current.push_str(&adjusted);
        } else {
            current_line = line_number;
            current = adjusted;
        }

        continue_previous = !ends_two && ends_one;
        if !continue_previous {
            let text = current.trim().to_string();
            if !text.is_empty() {
                statements.push(Statement {
                    line: current_line,
                    text,
                });
            }
            current = String::new();
        }
    }
    statements
}

fn trimmed_ending_slash(line: &str) -> String {
    let without_slash = line
        .strip_suffix('\\')
        .unwrap_or(line);
    without_slash
        .trim_end_matches([' ', '\t'])
        .to_string()
}

// ---- Analyse d'une requête complète ----

pub fn parse_query(source: &str, today: NaiveDate) -> Result<ParsedQuery, QueryError> {
    if source.len() > MAX_QUERY_CHARS {
        return Err(QueryError::new(
            format!("Requête trop longue (max {} caractères).", MAX_QUERY_CHARS),
            None,
        ));
    }
    let statements = scan_statements(source);
    if statements.len() > MAX_QUERY_LINES {
        return Err(QueryError::new(
            format!("Requête trop longue (max {} lignes).", MAX_QUERY_LINES),
            None,
        ));
    }

    let mut query = ParsedQuery::default();
    for statement in &statements {
        let line_no = statement.line;
        // Commentaires inline Mustache `{{! … }}` supprimés (mono-ligne).
        let line = strip_inline_comments(&statement.text);
        if line.is_empty() {
            continue;
        }
        parse_statement(&line, line_no, today, &mut query)?;
    }
    Ok(query)
}

fn inline_comment_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{\{!.*?\}\}").expect("regex inline comment"))
}

fn strip_inline_comments(line: &str) -> String {
    let stripped = inline_comment_regex().replace_all(line, "").trim().to_string();
    stripped
}

fn parse_statement(
    line: &str,
    line_no: usize,
    today: NaiveDate,
    query: &mut ParsedQuery,
) -> Result<(), QueryError> {
    let error = |message: &str| Err(QueryError::new(message.to_string(), Some(line_no)));

    // 1. limit (groups) to N tasks
    if let Some((groups, value)) = parse_limit_line(line) {
        if groups {
            query.limit_groups = Some(value);
        } else {
            query.limit = Some(value);
        }
        return Ok(());
    }

    // 2. sort by …
    if line.to_ascii_lowercase().starts_with("sort by") {
        let sorter = parse_sorter(line)
            .or_else(|| parse_tag_sorter(line))
            .ok_or_else(|| {
                QueryError::new(
                    format!(
                        "Instruction de tri inconnue ou non supportée : \"{}\" \
                         (supportées : status, status.type, urgency, priority, due, done, scheduled, \
                         start, created, cancelled, happens, path, filename, heading, description, \
                         tag [n], recurring ; les fonctions JS sont exclues).",
                        line
                    ),
                    Some(line_no),
                )
            })?;
        query.sorters.push(sorter);
        return Ok(());
    }

    // 3. group by …
    if line.to_ascii_lowercase().starts_with("group by") {
        let grouper = parse_grouper(line).ok_or_else(|| {
            QueryError::new(
                format!(
                    "Instruction de groupement inconnue ou non supportée : \"{}\" \
                     (supportées : path, root, folder, filename, heading, backlink, status, \
                     status.type, priority, urgency, recurring, recurrence, tags, due, done, \
                     scheduled, start, created, cancelled, happens).",
                    line
                ),
                Some(line_no),
            )
        })?;
        query.groupers.push(grouper);
        return Ok(());
    }

    let lower = line.to_ascii_lowercase();

    // 4. explain / ignore global query / show-hide group count
    if lower.starts_with("explain") {
        query.explain = true;
        return Ok(());
    }
    if lower.starts_with("ignore global query") {
        return Ok(()); // Accepté et sans effet (pas de requête globale en V1).
    }
    if lower == "show group count" {
        query.show_group_count = true;
        return Ok(());
    }
    if lower == "hide group count" {
        query.show_group_count = false;
        return Ok(());
    }

    // 5. Instructions connues de Tasks mais hors périmètre V1 : erreur explicite.
    if lower.starts_with("hide ") || lower.starts_with("show ") {
        return error("Instruction non supportée : les options de mise en page (hide/show) ne sont pas disponibles.");
    }
    if lower.starts_with("short mode") || lower.starts_with("full mode") {
        return error("Instruction non supportée : short mode / full mode ne sont pas disponibles.");
    }
    if lower.starts_with("view ") || lower.starts_with("preset ") {
        return error("Instruction non supportée : view / preset ne sont pas disponibles.");
    }

    // 6. Commentaires
    if line.starts_with('#') {
        return Ok(());
    }

    // 7. Filtre (avec opérateurs booléens éventuels)
    let filter = parse_filter_line(line, today)
        .map_err(|message| QueryError::new(format!("Filtre non compris : {message}"), Some(line_no)))?;
    query.filters.push(filter);
    Ok(())
}

fn limit_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^limit (groups )?(to )?(\d+)( tasks?)?")
            .expect("regex limit")
    })
}

/// `^limit (groups )?(to )?(\d+)( tasks?)?` puis fin de ligne (on est plus
/// strict que la source, qui ignore le texte en trop après les chiffres).
fn parse_limit_line(line: &str) -> Option<(bool, u32)> {
    let captures = limit_regex().captures(line)?;
    if captures.get(0)?.end() != line.len() {
        return None;
    }
    let groups = captures.get(1).is_some();
    let value: u32 = captures.get(3)?.as_str().parse().ok()?;
    Some((groups, value))
}

fn parse_sorter(line: &str) -> Option<Sorter> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)^sort by (?P<field>[a-z][a-z._]*)(?P<reverse> reverse)?$").unwrap()
    });
    let captures = re.captures(line)?;
    let reverse = captures.name("reverse").is_some();
    let field_text = captures.name("field")?.as_str().to_ascii_lowercase();
    let field = match field_text.as_str() {
        "status" => SortField::Status,
        "status.type" => SortField::StatusType,
        "urgency" => SortField::Urgency,
        "priority" => SortField::Priority,
        "due" => SortField::Due,
        "done" => SortField::Done,
        "scheduled" => SortField::Scheduled,
        "start" => SortField::Start,
        "created" => SortField::Created,
        "cancelled" => SortField::Cancelled,
        "happens" => SortField::Happens,
        "path" => SortField::Path,
        "filename" => SortField::Filename,
        "heading" => SortField::Heading,
        "description" => SortField::Description,
        "recurring" => SortField::Recurring,
        _ => return None,
    };
    Some(Sorter {
        field,
        reverse,
        instruction: line.to_string(),
    })
}

fn parse_tag_sorter(line: &str) -> Option<Sorter> {
    // `sort by tag [n]` — l'index commence à 1 (TagsField.createSorterFromLine).
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)^sort by tag(?P<reverse> reverse)?[ ]*(?P<index>\d+)?$").unwrap()
    });
    let captures = re.captures(line)?;
    let reverse = captures.name("reverse").is_some();
    let index: usize = match captures.name("index") {
        Some(value) => value.as_str().parse().ok()?,
        None => 1,
    };
    if index == 0 {
        return None;
    }
    Some(Sorter {
        field: SortField::Tag(index),
        reverse,
        instruction: line.to_string(),
    })
}

fn parse_grouper(line: &str) -> Option<Grouper> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)^group by (?P<field>[a-z][a-z._]*)(?P<reverse> reverse)?$").unwrap()
    });
    let captures = re.captures(line)?;
    let reverse = captures.name("reverse").is_some();
    let field_text = captures.name("field")?.as_str().to_ascii_lowercase();
    let field = match field_text.as_str() {
        "path" => GroupField::Path,
        "root" => GroupField::Root,
        "folder" => GroupField::Folder,
        "filename" => GroupField::Filename,
        "heading" => GroupField::Heading,
        "backlink" => GroupField::Backlink,
        "status" => GroupField::Status,
        "status.type" => GroupField::StatusType,
        "priority" => GroupField::Priority,
        "urgency" => GroupField::Urgency,
        "recurring" => GroupField::Recurring,
        "recurrence" => GroupField::Recurrence,
        "tags" => GroupField::Tags,
        "due" => GroupField::Due,
        "done" => GroupField::Done,
        "scheduled" => GroupField::Scheduled,
        "start" => GroupField::Start,
        "created" => GroupField::Created,
        "cancelled" => GroupField::Cancelled,
        "happens" => GroupField::Happens,
        _ => return None,
    };
    Some(Grouper {
        field,
        reverse,
        instruction: line.to_string(),
    })
}

// ---- Filtres ----

fn parse_filter_line(line: &str, today: NaiveDate) -> Result<FilterAst, String> {
    let tokens = tokenize(line);
    if tokens.is_empty() {
        return Err("ligne vide".to_string());
    }
    let has_operator = tokens
        .iter()
        .any(|token| matches!(token.as_str(), "AND" | "OR" | "NOT" | "XOR" | "(" | ")"));
    if !has_operator {
        let filter = parse_simple_filter(line, today)?;
        return Ok(FilterAst::Simple {
            filter,
            instruction: line.to_string(),
        });
    }
    let mut parser = ExpressionParser {
        tokens: &tokens,
        position: 0,
        today,
    };
    let ast = parser.parse_or()?;
    if parser.position != parser.tokens.len() {
        return Err(format!("opérateur inattendu : \"{}\"", parser.tokens[parser.position]));
    }
    Ok(ast)
}

fn tokenize(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for character in line.chars() {
        match character {
            '(' | ')' => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
                tokens.push(character.to_string());
            }
            c if c.is_whitespace() => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

struct ExpressionParser<'a> {
    tokens: &'a [String],
    position: usize,
    today: NaiveDate,
}

impl<'a> ExpressionParser<'a> {
    fn peek(&self) -> Option<&str> {
        self.tokens.get(self.position).map(String::as_str)
    }

    fn next(&mut self) -> Option<String> {
        let token = self.tokens.get(self.position).cloned();
        if token.is_some() {
            self.position += 1;
        }
        token
    }

    // orExpr := xorExpr (OR xorExpr)*
    fn parse_or(&mut self) -> Result<FilterAst, String> {
        let mut left = self.parse_xor()?;
        while self.peek() == Some("OR") {
            self.next();
            let right = self.parse_xor()?;
            left = FilterAst::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    // xorExpr := andExpr (XOR andExpr)*
    fn parse_xor(&mut self) -> Result<FilterAst, String> {
        let mut left = self.parse_and()?;
        while self.peek() == Some("XOR") {
            self.next();
            let right = self.parse_and()?;
            left = FilterAst::Xor(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    // andExpr := notExpr (AND notExpr)*
    fn parse_and(&mut self) -> Result<FilterAst, String> {
        let mut left = self.parse_not()?;
        while self.peek() == Some("AND") {
            self.next();
            let right = self.parse_not()?;
            left = FilterAst::And(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    // notExpr := NOT notExpr | primary
    fn parse_not(&mut self) -> Result<FilterAst, String> {
        if self.peek() == Some("NOT") {
            self.next();
            let inner = self.parse_not()?;
            return Ok(FilterAst::Not(Box::new(inner)));
        }
        self.parse_primary()
    }

    fn parse_primary(&mut self) -> Result<FilterAst, String> {
        match self.peek() {
            Some("(") => {
                self.next();
                let inner = self.parse_or()?;
                if self.peek() != Some(")") {
                    return Err("parenthèse fermante manquante".to_string());
                }
                self.next();
                Ok(inner)
            }
            Some(")") => Err("parenthèse fermante inattendue".to_string()),
            Some(operator) if matches!(operator, "AND" | "OR" | "XOR") => {
                Err(format!("opérateur « {operator} » sans filtre"))
            }
            Some(_) => {
                let mut words = Vec::new();
                while let Some(token) = self.peek() {
                    if matches!(token, "(" | ")" | "AND" | "OR" | "NOT" | "XOR") {
                        break;
                    }
                    words.push(self.next().unwrap());
                }
                let text = words.join(" ");
                let filter = parse_simple_filter(&text, self.today)?;
                Ok(FilterAst::Simple {
                    filter,
                    instruction: text,
                })
            }
            None => Err("filtre manquant en fin de ligne".to_string()),
        }
    }
}

/// Instructions exactes insensibles à la casse (`FilterInstruction`).
fn parse_exact_filter(lower: &str) -> Option<SimpleFilter> {
    match lower {
        "done" => Some(SimpleFilter::Done(true)),
        "not done" => Some(SimpleFilter::Done(false)),
        "is recurring" => Some(SimpleFilter::Recurring(true)),
        "is not recurring" => Some(SimpleFilter::Recurring(false)),
        "exclude sub-items" => Some(SimpleFilter::ExcludeSubItems),
        "has tags" | "has tag" => Some(SimpleFilter::HasTags(true)),
        "no tags" | "no tag" => Some(SimpleFilter::HasTags(false)),
        _ => None,
    }
}

fn parse_date_presence(lower: &str) -> Option<SimpleFilter> {
    for (name, field) in DATE_FIELD_NAMES {
        if lower == &format!("has {} date", name) {
            return Some(SimpleFilter::DatePresence {
                field: *field,
                present: true,
            });
        }
        if lower == &format!("no {} date", name) {
            return Some(SimpleFilter::DatePresence {
                field: *field,
                present: false,
            });
        }
        if lower == &format!("{} date is invalid", name) {
            return Some(SimpleFilter::DateInvalid { field: *field });
        }
    }
    if lower == "has happens date" {
        return Some(SimpleFilter::HappensPresence { present: true });
    }
    if lower == "no happens date" {
        return Some(SimpleFilter::HappensPresence { present: false });
    }
    None
}

const DATE_FIELD_NAMES: &[(&str, DateFieldFilter)] = &[
    ("due", DateFieldFilter::Due),
    ("done", DateFieldFilter::Done),
    ("scheduled", DateFieldFilter::Scheduled),
    ("start", DateFieldFilter::Start),
    ("created", DateFieldFilter::Created),
    ("cancelled", DateFieldFilter::Cancelled),
];

/// Dates de recherche V1 : `today`, `tomorrow`, `yesterday` ou `YYYY-MM-DD`.
fn parse_search_date(text: &str, today: NaiveDate) -> Result<NaiveDate, String> {
    let trimmed = text.trim();
    match trimmed.to_ascii_lowercase().as_str() {
        "today" => return Ok(today),
        "tomorrow" => return Ok(today.succ_opt().unwrap_or(today)),
        "yesterday" => return Ok(today.pred_opt().unwrap_or(today)),
        _ => {}
    }
    if !trimmed.is_empty()
        && trimmed.len() == 10
        && trimmed.as_bytes().iter().enumerate().all(|(i, b)| match i {
            4 | 7 => *b == b'-',
            _ => b.is_ascii_digit(),
        })
    {
        if let Some(date) = super::model::parse_calendar_date(trimmed) {
            return Ok(date);
        }
    }
    Err(format!(
        "date non reconnue : \"{}\" (attendues : YYYY-MM-DD, today, tomorrow, yesterday)",
        trimmed
    ))
}

fn parse_simple_filter(line: &str, today: NaiveDate) -> Result<SimpleFilter, String> {
    let lower = line.to_lowercase();

    if let Some(filter) = parse_exact_filter(&lower) {
        return Ok(filter);
    }
    if let Some(filter) = parse_date_presence(&lower) {
        return Ok(filter);
    }

    // status.type is / is not
    if lower.starts_with("status.type") {
        static RE: OnceLock<Regex> = OnceLock::new();
        let re = RE.get_or_init(|| {
            Regex::new(r"(?i)^status\.type (is|is not) ([^ ]+)$").expect("regex status.type")
        });
        if let Some(captures) = re.captures(line) {
            let negate = captures.get(1).unwrap().as_str().eq_ignore_ascii_case("is not");
            let value = captures.get(2).unwrap().as_str();
            let status_type = StatusType::parse(value).ok_or_else(|| {
                format!(
                    "valeur de status.type invalide : \"{value}\" (TODO, IN_PROGRESS, ON_HOLD, DONE, CANCELLED, NON_TASK)"
                )
            })?;
            return Ok(SimpleFilter::StatusType { status_type, negate });
        }
        return Err(format!(
            "instruction status.type invalide : \"{line}\" (attendu : status.type is <TYPE> ou status.type is not <TYPE>)"
        ));
    }

    // priority is (above|below|not)? <level>
    {
        static RE: OnceLock<Regex> = OnceLock::new();
        let re = RE.get_or_init(|| {
            Regex::new(r"(?i)^priority(\s+is)?(\s+(above|below|not))?(\s+(lowest|low|none|medium|high|highest))$")
                .expect("regex priority")
        });
        if let Some(captures) = re.captures(line) {
            let level = captures
                .get(5)
                .and_then(|m| Priority::parse(m.as_str()))
                .ok_or_else(|| "niveau de priorité non compris".to_string())?;
            let op = match captures.get(3).map(|m| m.as_str().to_ascii_lowercase()).as_deref() {
                Some("above") => PriorityOp::Above,
                Some("below") => PriorityOp::Below,
                Some("not") => PriorityOp::Not,
                _ => PriorityOp::Is,
            };
            return Ok(SimpleFilter::Priority { op, level });
        }
    }

    // Champs texte : <field> (includes|does not include) <texte>
    {
        static RE: OnceLock<Regex> = OnceLock::new();
        let re = RE.get_or_init(|| {
            Regex::new(r"(?i)^(path|root|folder|filename|heading|description|recurrence) (includes|does not include) (.*)$")
                .expect("regex text field")
        });
        if let Some(captures) = re.captures(line) {
            let field = match captures.get(1).unwrap().as_str().to_ascii_lowercase().as_str() {
                "path" => TextFieldKind::Path,
                "root" => TextFieldKind::Root,
                "folder" => TextFieldKind::Folder,
                "filename" => TextFieldKind::Filename,
                "heading" => TextFieldKind::Heading,
                "description" => TextFieldKind::Description,
                "recurrence" => TextFieldKind::Recurrence,
                _ => unreachable!(),
            };
            let negate = captures.get(2).unwrap().as_str().eq_ignore_ascii_case("does not include");
            let text = captures.get(3).unwrap().as_str().to_string();
            return Ok(SimpleFilter::TextField { field, text, negate });
        }
        // Regex explicitement rejetées (périmètre sécurisé).
        static REGEX_RE: OnceLock<Regex> = OnceLock::new();
        let regex_re = REGEX_RE.get_or_init(|| {
            Regex::new(r"(?i)^(path|root|folder|filename|heading|description|recurrence|tags|tag) (regex matches|regex does not match) ")
                .expect("regex rejection")
        });
        if regex_re.is_match(line) {
            return Err("les expressions régulières ne sont pas supportées".to_string());
        }
    }

    // Tags : (tags|tag) (includes|does not include|include|do not include) <tag>
    {
        static RE: OnceLock<Regex> = OnceLock::new();
        let re = RE.get_or_init(|| {
            Regex::new(r"(?i)^(tags|tag) (includes|does not include|include|do not include) (.*)$")
                .expect("regex tags")
        });
        if let Some(captures) = re.captures(line) {
            let negate = captures
                .get(2)
                .unwrap()
                .as_str()
                .to_ascii_lowercase()
                .starts_with("do");
            let text = captures.get(3).unwrap().as_str().to_string();
            return Ok(SimpleFilter::TagsInclude { text, negate });
        }
    }

    // Comparaisons de dates : <field> (on or before|on or after|before|after|on|in)? <date>
    if let Some(captures) = date_compare_regex().captures(line) {
        let field_name = captures.get(1).unwrap().as_str().to_ascii_lowercase();
        let operator = captures
            .get(2)
            .map(|m| m.as_str().to_ascii_lowercase())
            .unwrap_or_else(|| "on".to_string());
        let date_text = captures.get(3).unwrap().as_str();
        let date = parse_search_date(date_text, today)
            .map_err(|error| format!("dans « {line} » : {error}"))?;
        let op = match operator.as_str() {
            "before" => DateOp::Before,
            "after" => DateOp::After,
            "on" | "in" => DateOp::On,
            "on or before" | "in or before" => DateOp::OnOrBefore,
            "on or after" | "in or after" => DateOp::OnOrAfter,
            _ => unreachable!(),
        };
        if field_name == "happens" {
            return Ok(SimpleFilter::HappensCompare { op, date });
        }
        let field = match field_name.as_str() {
            "due" => DateFieldFilter::Due,
            "done" => DateFieldFilter::Done,
            "scheduled" => DateFieldFilter::Scheduled,
            "starts" | "start" => DateFieldFilter::Start,
            "created" => DateFieldFilter::Created,
            "cancelled" => DateFieldFilter::Cancelled,
            _ => unreachable!(),
        };
        return Ok(SimpleFilter::DateCompare { field, op, date });
    }

    Err(format!(
        "\"{line}\" (instructions supportées : done, not done, status.type is …, priority is …, \
         has/no … date, … date is invalid, due/done/scheduled/starts/created/cancelled/happens \
         on|before|after|on or before|on or after <date>, is [not] recurring, \
         has/no tags, tags include …, path/root/folder/filename/heading/description/recurrence \
         includes …, exclude sub-items)"
    ))
}

fn date_compare_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(due|done|scheduled|starts|start|created|cancelled|happens) (on or before|on or after|in or before|in or after|before|after|on|in)? ?(.*)$")
            .expect("regex date compare")
    })
}

// ---- Format des dates pour `explain` ----

const MONTHS_EN: [&str; 12] = [
    "January", "February", "March", "April", "May", "June", "July", "August", "September",
    "October", "November", "December",
];

const WEEKDAYS_EN: [&str; 7] = [
    "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];

fn ordinal(day: u32) -> String {
    match day % 10 {
        1 if day % 100 != 11 => format!("{day}st"),
        2 if day % 100 != 12 => format!("{day}nd"),
        3 if day % 100 != 13 => format!("{day}rd"),
        _ => format!("{day}th"),
    }
}

/// Format d'`explain` : `2026-12-27 (Sunday 27th December 2026)`.
pub fn format_explain_date(date: NaiveDate) -> String {
    let weekday = WEEKDAYS_EN[date.weekday().num_days_from_sunday() as usize];
    format!(
        "{} ({} {} {} {})",
        date.format("%Y-%m-%d"),
        weekday,
        ordinal(date.day()),
        MONTHS_EN[(date.month() - 1) as usize],
        date.year()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 27).unwrap() // un dimanche
    }

    #[test]
    fn scanner_joins_continuations_and_keeps_literals() {
        let statements = scan_statements("not done \\\n  tags include #x\n");
        assert_eq!(statements.len(), 1);
        assert_eq!(statements[0].text, "not done tags include #x");
        assert_eq!(statements[0].line, 1);

        let statements = scan_statements("path ends with \\\\\n");
        assert_eq!(statements.len(), 1);
        assert_eq!(statements[0].text, "path ends with \\");
    }

    #[test]
    fn comments_and_inline_comments_are_ignored() {
        let query = parse_query("# commentaire\nnot done {{! note interne }}\n", today()).unwrap();
        assert_eq!(query.filters.len(), 1);
    }

    #[test]
    fn parses_core_instructions() {
        let query = parse_query(
            "group by path\nnot done\ntags include #lgo\ntags include #p1\nsort by created\n",
            today(),
        )
        .unwrap();
        assert_eq!(query.groupers.len(), 1);
        assert_eq!(query.groupers[0].field, GroupField::Path);
        assert_eq!(query.filters.len(), 3);
        assert_eq!(query.sorters.len(), 1);
        assert_eq!(query.sorters[0].field, SortField::Created);
    }

    #[test]
    fn limit_parsing() {
        let query = parse_query("limit to 5 tasks\nlimit groups 3\n", today()).unwrap();
        assert_eq!(query.limit, Some(5));
        assert_eq!(query.limit_groups, Some(3));
        let query = parse_query("limit 7\n", today()).unwrap();
        assert_eq!(query.limit, Some(7));
    }

    #[test]
    fn unknown_instruction_is_an_error_with_line() {
        let error = parse_query("not done\nfrobnicate\n", today()).unwrap_err();
        assert_eq!(error.line, Some(2));
        assert!(error.display().contains("ligne 2"), "{}", error.display());
    }

    #[test]
    fn unsupported_layout_instructions_error() {
        assert!(parse_query("short mode\n", today()).is_err());
        assert!(parse_query("hide due date\n", today()).is_err());
        assert!(parse_query("show tree\n", today()).is_err());
        assert!(parse_query("sort by function task.due\n", today()).is_err());
        assert!(parse_query("group by status.name\n", today()).is_err());
        // no-op accepté :
        assert!(parse_query("ignore global query\n", today()).is_ok());
        let query = parse_query("explain\nshow group count\n", today()).unwrap();
        assert!(query.explain);
        assert!(query.show_group_count);
    }

    #[test]
    fn simple_filters_parse() {
        for (line, expected) in [
            ("done", SimpleFilter::Done(true)),
            ("not done", SimpleFilter::Done(false)),
            ("Not Done", SimpleFilter::Done(false)),
            ("is recurring", SimpleFilter::Recurring(true)),
            ("is not recurring", SimpleFilter::Recurring(false)),
            ("exclude sub-items", SimpleFilter::ExcludeSubItems),
            ("has tags", SimpleFilter::HasTags(true)),
            ("no tags", SimpleFilter::HasTags(false)),
            ("no tag", SimpleFilter::HasTags(false)),
            (
                "has due date",
                SimpleFilter::DatePresence { field: DateFieldFilter::Due, present: true },
            ),
            (
                "no start date",
                SimpleFilter::DatePresence { field: DateFieldFilter::Start, present: false },
            ),
            (
                "due date is invalid",
                SimpleFilter::DateInvalid { field: DateFieldFilter::Due },
            ),
            (
                "has happens date",
                SimpleFilter::HappensPresence { present: true },
            ),
            (
                "status.type is not non_task",
                SimpleFilter::StatusType { status_type: StatusType::NonTask, negate: true },
            ),
            (
                "priority is above none",
                SimpleFilter::Priority { op: PriorityOp::Above, level: Priority::None },
            ),
            (
                "priority high",
                SimpleFilter::Priority { op: PriorityOp::Is, level: Priority::High },
            ),
            (
                "tags include #todo",
                SimpleFilter::TagsInclude { text: "#todo".into(), negate: false },
            ),
            (
                "tag does not include #x",
                SimpleFilter::TagsInclude { text: "#x".into(), negate: true },
            ),
            (
                "path does not include Work",
                SimpleFilter::TextField { field: TextFieldKind::Path, text: "Work".into(), negate: true },
            ),
            (
                "recurrence includes every",
                SimpleFilter::TextField { field: TextFieldKind::Recurrence, text: "every".into(), negate: false },
            ),
        ] {
            let parsed = parse_simple_filter(line, today()).unwrap_or_else(|e| panic!("{line}: {e}"));
            assert_eq!(parsed, expected, "line: {line}");
        }
    }

    #[test]
    fn date_filters_resolve_relative_dates() {
        let filter = parse_simple_filter("due before tomorrow", today()).unwrap();
        assert_eq!(
            filter,
            SimpleFilter::DateCompare {
                field: DateFieldFilter::Due,
                op: DateOp::Before,
                date: NaiveDate::from_ymd_opt(2026, 12, 28).unwrap(),
            }
        );
        let starts = parse_simple_filter("starts before 2026-12-01", today()).unwrap();
        assert_eq!(
            starts,
            SimpleFilter::DateCompare {
                field: DateFieldFilter::Start,
                op: DateOp::Before,
                date: NaiveDate::from_ymd_opt(2026, 12, 1).unwrap(),
            }
        );
        // Explication avec date développée et repli « sans date de start ».
        assert_eq!(
            starts.explanation("starts before 2026-12-01"),
            "start date is before 2026-12-01 (Tuesday 1st December 2026) OR no start date"
        );
        assert!(parse_simple_filter("due before not-a-date", today()).is_err());
        assert!(parse_simple_filter("due 2026-02-30", today()).is_err());
    }

    #[test]
    fn boolean_expressions_parse_with_precedence() {
        let ast = parse_filter_line("(no due date) OR (due after 2021-04-04)", today()).unwrap();
        assert!(matches!(ast, FilterAst::Or(_, _)));

        let ast = parse_filter_line("(not done) AND (has due date) AND NOT (is recurring)", today())
            .unwrap();
        assert!(matches!(ast, FilterAst::And(_, _)));
        assert!(matches!(
            parse_filter_line("not done XOR done", today()).unwrap(),
            FilterAst::Xor(_, _)
        ));
        assert!(matches!(
            parse_filter_line("NOT (done)", today()).unwrap(),
            FilterAst::Not(_)
        ));
        // Les opérateurs doivent être en MAJUSCULES : ici c'est un filtre inconnu.
        assert!(parse_filter_line("not done and done", today()).is_err());
    }

    #[test]
    fn explain_date_format() {
        assert_eq!(
            format_explain_date(NaiveDate::from_ymd_opt(2026, 12, 27).unwrap()),
            "2026-12-27 (Sunday 27th December 2026)"
        );
        assert_eq!(
            format_explain_date(NaiveDate::from_ymd_opt(2027, 1, 1).unwrap()),
            "2027-01-01 (Friday 1st January 2027)"
        );
    }
}

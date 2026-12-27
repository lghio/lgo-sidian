//! Moteur d'exécution des requêtes : filtres, urgence, tri (avec critères par
//! défaut), groupement multi-niveaux, limites et `explain`.
//!
//! Ordre des opérations (cf. `Query.applyQueryToTasks`) :
//! filtres → tri → `limit` → groupement → `limit groups`.

use chrono::{Datelike, NaiveDate};
use std::cmp::Ordering;

use super::model::{
    DateFieldKind, NoteTasks, QueryWarning, TaskDate, TaskGroupOut, TaskItem, TaskItemOut,
    TaskQueryResult,
};
use super::parse::{
    DateOp, FilterAst, GroupField, ParsedQuery, PriorityOp, SimpleFilter, SortField, TextFieldKind,
};
use super::status::Priority;

/// Plafond dur de sécurité : au-delà, les résultats sont tronqués.
pub const HARD_RESULT_LIMIT: usize = 2000;

// ---- Évaluation des filtres ----

pub fn eval_filter(ast: &FilterAst, task: &TaskItem) -> bool {
    match ast {
        FilterAst::Simple { filter, .. } => eval_simple(filter, task),
        FilterAst::Not(inner) => !eval_filter(inner, task),
        FilterAst::And(left, right) => eval_filter(left, task) && eval_filter(right, task),
        FilterAst::Or(left, right) => eval_filter(left, task) || eval_filter(right, task),
        FilterAst::Xor(left, right) => eval_filter(left, task) ^ eval_filter(right, task),
    }
}

fn eval_simple(filter: &SimpleFilter, task: &TaskItem) -> bool {
    match filter {
        SimpleFilter::Done(expected) => task.is_done() == *expected,
        SimpleFilter::StatusType { status_type, negate } => {
            (task.status_type == *status_type) != *negate
        }
        SimpleFilter::Recurring(expected) => task.is_recurring == *expected,
        SimpleFilter::ExcludeSubItems => !task.is_sub_item(),
        SimpleFilter::HasTags(expected) => !task.tags.is_empty() == *expected,
        SimpleFilter::TagsInclude { text, negate } => {
            let needle = text.to_lowercase();
            let found = task.tags.iter().any(|tag| {
                tag.to_lowercase()
                    .contains(needle.as_str())
            });
            found != *negate
        }
        SimpleFilter::TextField { field, text, negate } => {
            let needle = text.to_lowercase();
            let value = text_field_value(*field, task).to_lowercase();
            let found = value.contains(&needle);
            found != *negate
        }
        SimpleFilter::Priority { op, level } => match op {
            PriorityOp::Is => task.priority == *level,
            PriorityOp::Above => task.priority.number() < level.number(),
            PriorityOp::Below => task.priority.number() > level.number(),
            PriorityOp::Not => task.priority != *level,
        },
        SimpleFilter::DatePresence { field, present } => {
            task.date(field.kind()).is_present() == *present
        }
        SimpleFilter::DateInvalid { field } => {
            let date = task.date(field.kind());
            date.is_present() && !date.is_valid()
        }
        SimpleFilter::DateCompare { field, op, date } => {
            match task.date(field.kind()) {
                // Absente : seule la recherche `starts` inclut les tâches sans date.
                TaskDate { raw: None, .. } => field.matches_when_missing(),
                // Invalide : ne matche jamais (comme moment sur date invalide).
                TaskDate { raw: Some(_), date: None } => false,
                TaskDate { date: Some(value), .. } => date_matches(*value, *op, *date),
            }
        }
        SimpleFilter::HappensPresence { present } => task.has_happens_date() == *present,
        SimpleFilter::HappensCompare { op, date } => {
            // OR sur start/scheduled/due ; dates invalides ignorées.
            [DateFieldKind::Start, DateFieldKind::Scheduled, DateFieldKind::Due]
                .iter()
                .any(|kind| match task.date(*kind) {
                    TaskDate { date: Some(value), .. } => date_matches(*value, *op, *date),
                    _ => false,
                })
        }
    }
}

fn date_matches(value: NaiveDate, op: DateOp, reference: NaiveDate) -> bool {
    match op {
        DateOp::Before => value < reference,
        DateOp::After => value > reference,
        DateOp::On => value == reference,
        DateOp::OnOrBefore => value <= reference,
        DateOp::OnOrAfter => value >= reference,
    }
}

fn text_field_value(field: TextFieldKind, task: &TaskItem) -> String {
    match field {
        // `PathField.value` : chemin AVEC extension.
        TextFieldKind::Path => task.relative_path.clone(),
        TextFieldKind::Root => task.root(),
        TextFieldKind::Folder => task.folder(),
        // `FilenameField.value` : nom AVEC extension.
        TextFieldKind::Filename => task.filename_md(),
        TextFieldKind::Heading => task.heading_value().to_string(),
        TextFieldKind::Description => task.description.clone(),
        TextFieldKind::Recurrence => task.recurrence_rule.clone(),
    }
}

// ---- Urgence (cf. Task/Urgency.ts) ----

pub fn urgency(task: &TaskItem, today: NaiveDate) -> f64 {
    let mut score = 0.0;

    if let Some(due) = task.due.date {
        // daysOverdue positif = en retard ; la plage [-7, +14] est linéarisée.
        let days_overdue = (today - due).num_days();
        let multiplier = if days_overdue >= 7 {
            1.0
        } else if days_overdue >= -14 {
            ((days_overdue + 14) as f64 * 0.8) / 21.0 + 0.2
        } else {
            0.2
        };
        score += multiplier * 12.0;
    }

    if let Some(scheduled) = task.scheduled.date {
        if scheduled <= today {
            score += 5.0;
        }
    }

    if let Some(start) = task.start.date {
        if start > today {
            score += -3.0;
        }
    }

    score += match task.priority {
        Priority::Highest => 1.5 * 6.0,
        Priority::High => 1.0 * 6.0,
        Priority::Medium => 0.65 * 6.0,
        Priority::None => 0.325 * 6.0,
        Priority::Low => 0.0,
        Priority::Lowest => -0.3 * 6.0,
    };

    score
}

// ---- Tri ----

/// Comparaison insensible à la casse puis exacte (approximation déterministe
/// du `localeCompare` de la source).
fn compare_text_ci(a: &str, b: &str) -> Ordering {
    let lower = a.to_lowercase().cmp(&b.to_lowercase());
    if lower != Ordering::Equal {
        return lower;
    }
    a.cmp(b)
}

/// `compareByDate` : invalides d'abord, valides croissantes, absentes en dernier.
fn compare_date(a: &TaskDate, b: &TaskDate) -> Ordering {
    match (&a.date, &b.date) {
        (Some(left), Some(right)) => left.cmp(right),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn compare_optional_date(a: Option<NaiveDate>, b: Option<NaiveDate>) -> Ordering {
    match (a, b) {
        (Some(left), Some(right)) => left.cmp(&right),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn status_done_rank(task: &TaskItem) -> u8 {
    u8::from(task.is_done())
}

fn sort_key(field: SortField, task: &TaskItem, today: NaiveDate) -> SortKey<'_> {
    match field {
        SortField::Status => SortKey::U8(status_done_rank(task)),
        SortField::StatusType => SortKey::U8(task.status_type.group_order()),
        SortField::Urgency => SortKey::Urgency(urgency(task, today)),
        SortField::Priority => SortKey::U8(task.priority.number()),
        SortField::Due => SortKey::Date(&task.due),
        SortField::Done => SortKey::Date(&task.done),
        SortField::Scheduled => SortKey::Date(&task.scheduled),
        SortField::Start => SortKey::Date(&task.start),
        SortField::Created => SortKey::Date(&task.created),
        SortField::Cancelled => SortKey::Date(&task.cancelled),
        SortField::Happens => SortKey::OptionalDate(task.happens_date()),
        SortField::Path => SortKey::Text(task.relative_path.as_str()),
        SortField::Filename => SortKey::TextOwned(task.filename_md()),
        SortField::Heading => SortKey::Text(task.heading_value()),
        SortField::Description => SortKey::TextOwned(clean_description(&task.description)),
        SortField::Recurring => SortKey::U8(u8::from(!task.is_recurring)),
        SortField::Tag(index) => SortKey::Tag {
            value: task.tags.get(index.saturating_sub(1)).map(String::as_str),
            missing: task.tags.len() < index,
            empty: task.tags.is_empty(),
        },
    }
}

enum SortKey<'a> {
    U8(u8),
    Urgency(f64),
    Date(&'a TaskDate),
    OptionalDate(Option<NaiveDate>),
    Text(&'a str),
    TextOwned(String),
    Tag {
        value: Option<&'a str>,
        missing: bool,
        empty: bool,
    },
}

impl SortKey<'_> {
    fn cmp_key(&self, other: &SortKey<'_>) -> Ordering {
        match (self, other) {
            (SortKey::U8(a), SortKey::U8(b)) => a.cmp(b),
            // `sort by urgency` : décroissant (le plus urgent d'abord).
            (SortKey::Urgency(a), SortKey::Urgency(b)) => {
                b.partial_cmp(a).unwrap_or(Ordering::Equal)
            }
            (SortKey::Date(a), SortKey::Date(b)) => compare_date(a, b),
            (SortKey::OptionalDate(a), SortKey::OptionalDate(b)) => compare_optional_date(*a, *b),
            (SortKey::Text(a), SortKey::Text(b)) => compare_text_ci(a, b),
            (SortKey::TextOwned(a), SortKey::Text(b)) => compare_text_ci(a, b),
            (SortKey::Text(a), SortKey::TextOwned(b)) => compare_text_ci(a, b),
            (SortKey::TextOwned(a), SortKey::TextOwned(b)) => compare_text_ci(a, b),
            (
                SortKey::Tag {
                    value: a,
                    missing: a_missing,
                    empty: a_empty,
                },
                SortKey::Tag {
                    value: b,
                    missing: b_missing,
                    empty: b_empty,
                },
            ) => {
                // Cf. TagsField.makeCompareByTagComparator : sans tag(s) ou sans
                // tag à cet index → en fin de tri.
                if *a_empty && *b_empty {
                    return Ordering::Equal;
                }
                if *a_empty {
                    return Ordering::Greater;
                }
                if *b_empty {
                    return Ordering::Less;
                }
                if *a_missing && *b_missing {
                    return Ordering::Equal;
                }
                if *a_missing {
                    return Ordering::Greater;
                }
                if *b_missing {
                    return Ordering::Less;
                }
                compare_text_ci(a.unwrap_or(""), b.unwrap_or(""))
            }
            _ => Ordering::Equal,
        }
    }
}

/// `DescriptionField.cleanDescription` : retire le marquage au début du texte
/// (liets `[[]]`, gras/italique/surlignage) pour le tri.
fn clean_description(description: &str) -> String {
    let mut text = description.to_string();
    // Lien `[[cible|affiché]]` ou `[cible]` en tête → texte affiché.
    let trimmed = text.trim_start();
    if trimmed.starts_with("[[") {
        if let Some(close) = trimmed.find("]]") {
            let inner = &trimmed[2..close];
            let shown = inner.rsplit('|').next().unwrap_or(inner);
            return format!("{}{}", shown, &trimmed[close + 2..]);
        }
    }
    for pattern in [
        ("**", "**"),
        ("*", "*"),
        ("==", "=="),
        ("__", "__"),
        ("_", "_"),
    ] {
        let (open, close) = pattern;
        if let Some(rest) = text.strip_prefix(open) {
            if let Some(end) = rest.find(close) {
                if end > 0 {
                    text = format!("{}{}", &rest[..end], &rest[end + close.len()..]);
                }
            }
        }
    }
    text
}

/// Comparateur complet : critères utilisateur, puis critères par défaut
/// (status.type, urgency, due, priority, path), puis départage déterministe.
pub fn compare_tasks(
    a: &TaskItem,
    b: &TaskItem,
    sorters: &[super::parse::Sorter],
    today: NaiveDate,
) -> Ordering {
    for sorter in sorters {
        let key_a = sort_key(sorter.field, a, today);
        let key_b = sort_key(sorter.field, b, today);
        let mut order = key_a.cmp_key(&key_b);
        if sorter.reverse {
            order = order.reverse();
        }
        if order != Ordering::Equal {
            return order;
        }
    }
    // Critères par défaut (toujours ajoutés, cf. Sort.defaultSorters).
    for field in [
        SortField::StatusType,
        SortField::Urgency,
        SortField::Due,
        SortField::Priority,
        SortField::Path,
    ] {
        let order = sort_key(field, a, today).cmp_key(&sort_key(field, b, today));
        if order != Ordering::Equal {
            return order;
        }
    }
    // Départage final déterministe (chemin puis ligne).
    let path_order = a.relative_path.cmp(&b.relative_path);
    if path_order != Ordering::Equal {
        return path_order;
    }
    a.line.cmp(&b.line)
}

// ---- Groupement ----

/// Clé de groupe : nom interne (avec préfixe masqué `%%N%%` éventuel) et
/// libellé affichable.
#[derive(Debug, Clone)]
struct GroupKey {
    name: String,
}

const WEEKDAYS_EN: [&str; 7] = [
    "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];

fn group_keys(field: GroupField, task: &TaskItem, today: NaiveDate) -> Vec<GroupKey> {
    match field {
        GroupField::Path => vec![GroupKey {
            name: task.relative_path.trim_end_matches(".md").to_string(),
        }],
        GroupField::Root => vec![GroupKey { name: task.root() }],
        GroupField::Folder => vec![GroupKey { name: task.folder() }],
        GroupField::Filename => vec![GroupKey {
            name: format!("[[{}]]", task.filename()),
        }],
        GroupField::Heading => vec![GroupKey {
            name: task
                .heading
                .clone()
                .unwrap_or_else(|| "(No heading)".to_string()),
        }],
        GroupField::Backlink => {
            let filename = task.filename();
            vec![GroupKey {
                name: match &task.heading {
                    Some(heading) => format!("[[{filename}#{heading}|{filename} > {heading}]]"),
                    None => format!("[[{filename}]]"),
                },
            }]
        }
        GroupField::Status => vec![GroupKey {
            name: if task.is_done() { "Done" } else { "Todo" }.to_string(),
        }],
        GroupField::StatusType => vec![GroupKey {
            name: format!("%%{}%%{}", task.status_type.group_order(), task.status_type.as_str()),
        }],
        GroupField::Priority => vec![GroupKey {
            name: task.priority.group_name(),
        }],
        GroupField::Urgency => vec![GroupKey {
            name: format!("{:.2}", urgency(task, today)),
        }],
        GroupField::Recurring => vec![GroupKey {
            name: if task.is_recurring { "Recurring" } else { "Not Recurring" }.to_string(),
        }],
        GroupField::Recurrence => vec![GroupKey {
            name: if task.is_recurring {
                task.recurrence_rule.clone()
            } else {
                "None".to_string()
            },
        }],
        GroupField::Tags => {
            if task.tags.is_empty() {
                vec![GroupKey { name: "(No tags)".to_string() }]
            } else {
                task.tags.iter().map(|tag| GroupKey { name: tag.clone() }).collect()
            }
        }
        GroupField::Due => vec![date_group_key("due", &task.due)],
        GroupField::Done => vec![date_group_key("done", &task.done)],
        GroupField::Scheduled => vec![date_group_key("scheduled", &task.scheduled)],
        GroupField::Start => vec![date_group_key("start", &task.start)],
        GroupField::Created => vec![date_group_key("created", &task.created)],
        GroupField::Cancelled => vec![date_group_key("cancelled", &task.cancelled)],
        GroupField::Happens => vec![match task.happens_date() {
            Some(date) => GroupKey {
                name: format!("{} {}", date.format("%Y-%m-%d"), WEEKDAYS_EN[date.weekday().num_days_from_sunday() as usize]),
            },
            None => GroupKey { name: "No happens date".to_string() },
        }],
    }
}

fn date_group_key(field: &str, date: &TaskDate) -> GroupKey {
    match date.date {
        None if date.raw.is_some() => GroupKey {
            name: format!("%%0%%Invalid {field} date"),
        },
        Some(value) => GroupKey {
            name: format!(
                "{} {}",
                value.format("%Y-%m-%d"),
                WEEKDAYS_EN[value.weekday().num_days_from_sunday() as usize]
            ),
        },
        None => GroupKey {
            name: format!("No {field} date"),
        },
    }
}

/// Libellé affichable : retire le préfixe masqué `%%…%%` puis la syntaxe de
/// lien `[[cible|affiché]]` (rendue par Obsidian dans les titres de groupes).
pub fn group_label(name: &str) -> &str {
    let mut label = name;
    if label.starts_with('%') {
        if let Some(rest) = label.strip_prefix('%') {
            if let Some(start) = rest.find("%%") {
                label = &rest[start + 2..];
            }
        }
    }
    if label.starts_with("[[") && label.ends_with("]]") {
        let inner = &label[2..label.len() - 2];
        return inner.rsplit('|').next().unwrap_or(inner);
    }
    label
}

fn compare_group_names(
    a: &str,
    b: &str,
    field: GroupField,
    reverse: bool,
) -> Ordering {
    let order = match field {
        // `group by urgency` : du plus urgent au moins urgent par défaut
        // (UrgencyField inverse le flag reverse).
        GroupField::Urgency => {
            let left: f64 = a.parse().unwrap_or(0.0);
            let right: f64 = b.parse().unwrap_or(0.0);
            right.partial_cmp(&left).unwrap_or(Ordering::Equal)
        }
        _ => compare_text_ci(a, b),
    };
    if reverse {
        order.reverse()
    } else {
        order
    }
}

// ---- Exécution ----

struct LeafGroup {
    names: Vec<String>,
    task_indexes: Vec<usize>,
}

pub fn run_query(
    notes: &[&NoteTasks],
    query: &ParsedQuery,
    today: NaiveDate,
) -> TaskQueryResult {
    // 1. Tâches à plat, ordre de fichier déterministe.
    let mut flat: Vec<&TaskItem> = Vec::new();
    for note in notes {
        for task in &note.tasks {
            flat.push(task);
        }
    }

    // 2. Filtres.
    let filtered: Vec<&TaskItem> = flat
        .into_iter()
        .filter(|task| query.filters.iter().all(|filter| eval_filter(filter, task)))
        .collect();
    let total_before_limit = filtered.len();

    // 3. Tri (stable) : critères utilisateur + critères par défaut.
    let mut indexes: Vec<usize> = (0..filtered.len()).collect();
    indexes.sort_by(|&a, &b| compare_tasks(filtered[a], filtered[b], &query.sorters, today));

    // 4. limit puis plafond dur.
    let limit = query.limit.unwrap_or(u32::MAX) as usize;
    let displayed: Vec<&TaskItem> = indexes
        .into_iter()
        .take(limit)
        .map(|index| filtered[index])
        .collect();
    let truncated = displayed.len() > HARD_RESULT_LIMIT;
    let displayed: Vec<&TaskItem> = displayed.into_iter().take(HARD_RESULT_LIMIT).collect();

    // 5. Groupement.
    let mut warnings = Vec::new();
    if query.limit_groups.is_some() && query.groupers.is_empty() {
        warnings.push(QueryWarning {
            line: None,
            message: "« limit groups » ignoré : la requête n'a pas de « group by ».".to_string(),
        });
    }

    let mut tasks_out: Vec<TaskItemOut> = Vec::new();
    let mut groups_out: Vec<TaskGroupOut> = Vec::new();

    if query.groupers.is_empty() {
        for task in &displayed {
            tasks_out.push(task_item_out(task, today));
        }
        let count = tasks_out.len() as u64;
        return TaskQueryResult {
            groups: groups_out,
            tasks: tasks_out,
            total: count,
            total_before_limit: total_before_limit as u64,
            shown: count,
            truncated,
            show_group_count: query.show_group_count,
            warnings,
            explanation: query.explain.then(|| build_explanation(query)),
        };
    }

    // Feuilles : produit cartésien des clés de chaque niveau (multi-valeurs
    // pour les tags : la tâche apparaît dans chaque groupe).
    let mut leaves: Vec<LeafGroup> = Vec::new();
    for (task_index, task) in displayed.iter().enumerate() {
        let mut combinations: Vec<Vec<String>> = vec![Vec::new()];
        for grouper in &query.groupers {
            let keys = group_keys(grouper.field, task, today);
            let mut next = Vec::with_capacity(combinations.len() * keys.len());
            for prefix in &combinations {
                for key in &keys {
                    let mut names = prefix.clone();
                    names.push(key.name.clone());
                    next.push(names);
                }
            }
            combinations = next;
        }
        for names in combinations {
            match leaves.iter_mut().find(|leaf| leaf.names == names) {
                Some(leaf) => leaf.task_indexes.push(task_index),
                None => leaves.push(LeafGroup {
                    names,
                    task_indexes: vec![task_index],
                }),
            }
        }
    }

    // Tri des groupes : niveau par niveau, avec reverse propre à chaque niveau.
    leaves.sort_by(|a, b| {
        for (level, (name_a, name_b)) in a.names.iter().zip(b.names.iter()).enumerate() {
            let grouper = &query.groupers[level];
            let order = compare_group_names(name_a, name_b, grouper.field, grouper.reverse);
            if order != Ordering::Equal {
                return order;
            }
        }
        Ordering::Equal
    });

    // limit groups (par feuille).
    let group_limit = query.limit_groups.map(|value| value as usize);
    let leaves: Vec<(&LeafGroup, usize, usize)> = leaves
        .iter()
        .map(|leaf| {
            let total = leaf.task_indexes.len();
            let kept = group_limit.map(|limit| total.min(limit)).unwrap_or(total);
            (leaf, kept, total)
        })
        .collect();

    // Arbre imbriqué + liste plate en ordre d'affichage.
    build_tree(&leaves, &query.groupers, &displayed, &mut groups_out, &mut tasks_out, 1, 0, &mut 0, today);

    let mut unique = std::collections::HashSet::new();
    let mut shown: u64 = 0;
    for (leaf, kept, _) in &leaves {
        for &index in &leaf.task_indexes[..*kept] {
            unique.insert(index);
        }
        shown += *kept as u64;
    }

    TaskQueryResult {
        groups: groups_out,
        tasks: tasks_out,
        total: unique.len() as u64,
        total_before_limit: total_before_limit as u64,
        shown,
        truncated,
        show_group_count: query.show_group_count,
        warnings,
        explanation: query.explain.then(|| build_explanation(query)),
    }
}

/// Construit la hiérarchie des groupes à partir des feuilles triées
/// (les préfixes communs deviennent des nœuds parents).
#[allow(clippy::too_many_arguments)]
fn build_tree(
    leaves: &[(&LeafGroup, usize, usize)],
    groupers: &[super::parse::Grouper],
    displayed: &[&TaskItem],
    groups_out: &mut Vec<TaskGroupOut>,
    tasks_out: &mut Vec<TaskItemOut>,
    level: u8,
    from: usize,
    consumed: &mut usize,
    today: NaiveDate,
) {
    let end = from + leaves.len();
    let mut position = from;
    while position < end {
        // Finit la frange des feuilles partageant ce préfixe.
        let name = leaves[position].0.names[level as usize - 1].clone();
        let mut last = position;
        while last + 1 < end
            && leaves[last + 1].0.names[..level as usize]
                == leaves[position].0.names[..level as usize]
        {
            last += 1;
        }
        let slice = &leaves[position..=last];
        let total_in_group: usize = slice.iter().map(|(_, _, total)| *total).sum();
        if level as usize == groupers.len() {
            // Dernier niveau : une seule feuille (les noms complets coincident).
            let (leaf, kept, total) = slice[0];
            let mut task_indexes = Vec::new();
            for &index in &leaf.task_indexes[..kept] {
                tasks_out.push(task_item_out(displayed[index], today));
                task_indexes.push(*consumed);
                *consumed += 1;
            }
            groups_out.push(TaskGroupOut {
                key: name.clone(),
                label: group_label(&name).to_string(),
                level,
                relative_path: group_relative_path(groupers[level as usize - 1].field, displayed[leaf.task_indexes[0]]),
                count: kept as u64,
                total_in_group: total as u64,
                tasks: task_indexes,
                children: Vec::new(),
            });
        } else {
            let mut children = Vec::new();
            build_tree(
                slice,
                groupers,
                displayed,
                &mut children,
                tasks_out,
                level + 1,
                0,
                consumed,
                today,
            );
            let count: u64 = children.iter().map(|child| child.count).sum();
            let total_children: u64 = children.iter().map(|child| child.total_in_group).sum();
            let relative = children
                .iter()
                .find_map(|child| child.relative_path.clone())
                .or_else(|| {
                    slice.first().and_then(|(leaf, _, _)| {
                        group_relative_path(
                            groupers[level as usize - 1].field,
                            displayed[leaf.task_indexes[0]],
                        )
                    })
                });
            groups_out.push(TaskGroupOut {
                key: name.clone(),
                label: group_label(&name).to_string(),
                level,
                relative_path: relative,
                count,
                total_in_group: total_children.max(total_in_group as u64),
                tasks: Vec::new(),
                children,
            });
        }
        position = last + 1;
    }
}

fn group_relative_path(field: GroupField, task: &TaskItem) -> Option<String> {
    match field {
        GroupField::Path | GroupField::Filename | GroupField::Backlink => {
            Some(task.relative_path.clone())
        }
        _ => None,
    }
}

fn task_item_out(task: &TaskItem, today: NaiveDate) -> TaskItemOut {
    use super::model::{TaskDateOut, TaskDatesOut};
    TaskItemOut {
        relative_path: task.relative_path.clone(),
        note_title: task.note_title.clone(),
        line: task.line,
        indentation: task.indentation.clone(),
        list_marker: task.list_marker.clone(),
        status_symbol: task.status_symbol.clone(),
        status_name: task.status_name.clone(),
        status_type: task.status_type,
        done: task.is_done(),
        heading: task.heading.clone(),
        description: task.description.clone(),
        tags: task.tags.clone(),
        priority: task.priority,
        is_recurring: task.is_recurring,
        recurrence_rule: task.recurrence_rule.clone(),
        on_completion: task.on_completion.clone(),
        block_link: task.block_link.clone(),
        id: task.id.clone(),
        depends_on: task.depends_on.clone(),
        dates: TaskDatesOut {
            created: TaskDateOut::from_task_date(&task.created),
            scheduled: TaskDateOut::from_task_date(&task.scheduled),
            start: TaskDateOut::from_task_date(&task.start),
            due: TaskDateOut::from_task_date(&task.due),
            done: TaskDateOut::from_task_date(&task.done),
            cancelled: TaskDateOut::from_task_date(&task.cancelled),
        },
        urgency: urgency(task, today),
        raw_line: task.original_markdown.clone(),
    }
}

// ---- explain ----

fn build_explanation(query: &ParsedQuery) -> String {
    let mut sections: Vec<String> = Vec::new();

    if query.filters.is_empty() {
        sections.push("No filters supplied. All tasks will match the query.\n".to_string());
    } else {
        let mut lines = Vec::new();
        for filter in &query.filters {
            lines.push(explain_filter(filter));
        }
        sections.push(lines.join("\n"));
    }

    if !query.groupers.is_empty() {
        let statements: Vec<&str> = query.groupers.iter().map(|g| g.instruction.as_str()).collect();
        sections.push(format!("{}\n", statements.join("\n\n")));
    }

    if !query.sorters.is_empty() {
        let statements: Vec<&str> = query.sorters.iter().map(|s| s.instruction.as_str()).collect();
        sections.push(format!("{}\n", statements.join("\n\n")));
    }

    let mut limits = String::new();
    if let Some(limit) = query.limit {
        limits.push_str(&format!("At most {limit} task{}.\n", if limit == 1 { "" } else { "s" }));
    }
    if let Some(limit) = query.limit_groups {
        limits.push_str(&format!(
            "At most {limit} task{} per group (if any \"group by\" options are supplied).\n",
            if limit == 1 { "" } else { "s" }
        ));
    }
    if !limits.is_empty() {
        sections.push(limits);
    }

    let body = sections.join("\n");
    format!("Explanation of this Tasks code block query:\n\n{body}")
}

fn explain_filter(filter: &FilterAst) -> String {
    match filter {
        FilterAst::Simple { filter, instruction } => filter.explanation(instruction),
        // Les lignes booléennes sont affichées telles quelles.
        FilterAst::Not(inner) => explain_filter(inner),
        FilterAst::And(left, right) => format!("{} AND {}", explain_filter(left), explain_filter(right)),
        FilterAst::Or(left, right) => format!("{} OR {}", explain_filter(left), explain_filter(right)),
        FilterAst::Xor(left, right) => format!("{} XOR {}", explain_filter(left), explain_filter(right)),
    }
}

#[cfg(test)]
mod tests {
    use super::super::extract::extract_note;
    use super::super::parse::parse_query;
    use super::*;

    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 27).unwrap()
    }

    fn run(content: &str, query_text: &str) -> TaskQueryResult {
        let note = extract_note("Note.md", content);
        let query = parse_query(query_text, today()).expect("query parse");
        run_query(&[&note], &query, today())
    }

    #[test]
    fn not_done_status_types() {
        let content = "- [ ] todo\n- [x] done\n- [/] progress\n- [-] cancelled\n- [Q] non-task\n";
        let result = run(content, "not done\n");
        assert_eq!(result.tasks.len(), 3, "todo + progress + [Q] inconnu (TODO)");
        let result = run(content, "done\n");
        assert_eq!(result.tasks.len(), 2, "done + cancelled");
    }

    #[test]
    fn tags_filters_case_insensitive_and_partial() {
        let content = "- [ ] A #LGO #P1\n- [ ] B #lgo #p1\n- [ ] C #lgo\n- [ ] D #location/home\n- [ ] E sans tag\n";
        let result = run(
            content,
            "not done\ntags include #lgo\ntags include #p1\n",
        );
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(descriptions, vec!["A #LGO #P1", "B #lgo #p1"]);

        // #home ne matche pas #location/home, mais « home » sans # le matche.
        let strict = run(content, "not done\ntags include #home\n");
        assert_eq!(strict.tasks.len(), 0);
        let partial = run(content, "not done\ntags include home\n");
        assert_eq!(partial.tasks.len(), 1);
        assert_eq!(partial.tasks[0].description, "D #location/home");
    }

    #[test]
    fn tags_do_not_include_and_presence() {
        let content = "- [ ] A #x\n- [ ] B\n";
        let result = run(content, "no tags\n");
        assert_eq!(result.tasks.len(), 1);
        assert_eq!(result.tasks[0].description, "B");
        let result = run(content, "tags do not include #x\n");
        assert_eq!(result.tasks.len(), 1);
        assert_eq!(result.tasks[0].description, "B");
    }

    #[test]
    fn text_fields_case_insensitive() {
        let content = "- [ ] Acheter le pain\n";
        let result = run(content, "description includes ACHETER\n");
        assert_eq!(result.tasks.len(), 1);
        let result = run(content, "description does not include pain\n");
        assert_eq!(result.tasks.len(), 0);
        let result = run(content, "heading includes section\n");
        assert_eq!(result.tasks.len(), 0, "pas de heading");
        let content = "## Ma section\n- [ ] Tâche\n";
        let result = run(content, "heading includes ma SECTION\n");
        assert_eq!(result.tasks.len(), 1);
    }

    #[test]
    fn file_fields() {
        let note = extract_note("Work/Note.md", "- [ ] a\n");
        let query = parse_query("path includes work\n", today()).unwrap();
        assert_eq!(run_query(&[&note], &query, today()).tasks.len(), 1);
        let query = parse_query("path includes Work/Note.md\n", today()).unwrap();
        assert_eq!(run_query(&[&note], &query, today()).tasks.len(), 1);
        let query = parse_query("filename includes Note.md\n", today()).unwrap();
        assert_eq!(run_query(&[&note], &query, today()).tasks.len(), 1);
        let query = parse_query("folder includes Work/\n", today()).unwrap();
        assert_eq!(run_query(&[&note], &query, today()).tasks.len(), 1);
        let query = parse_query("root includes Work/\n", today()).unwrap();
        assert_eq!(run_query(&[&note], &query, today()).tasks.len(), 1);
    }

    #[test]
    fn priority_filters() {
        let content = "- [ ] a \u{1F53A}\n- [ ] b \u{23EB}\n- [ ] c \u{1F53C}\n- [ ] d\n- [ ] e \u{1F53D}\n- [ ] f \u{23EC}\n";
        let result = run(content, "priority is high\n");
        assert_eq!(result.tasks.len(), 1);
        let result = run(content, "priority is above none\n");
        assert_eq!(result.tasks.len(), 3, "highest + high + medium");
        let result = run(content, "priority is below none\n");
        assert_eq!(result.tasks.len(), 2, "low + lowest");
        let result = run(content, "priority is not none\n");
        assert_eq!(result.tasks.len(), 5);
    }

    #[test]
    fn date_filters() {
        let content = "- [ ] overdue 📅 2026-12-20\n- [ ] today 📅 2026-12-27\n- [ ] later 📅 2027-01-15\n- [ ] invalid 📅 2026-02-30\n- [ ] none\n";
        let result = run(content, "due before tomorrow\n");
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(
            descriptions,
            vec!["overdue", "today"],
            "l'invalide ne matche jamais, « later » est trop loin"
        );
        let result = run(content, "due on or before 2026-12-27\n");
        assert_eq!(result.tasks.len(), 2, "overdue + today ; l'invalide ne matche pas");
        let result = run(content, "has due date\n");
        assert_eq!(result.tasks.len(), 4, "l'invalide est présente");
        let result = run(content, "no due date\n");
        assert_eq!(result.tasks.len(), 1);
        let result = run(content, "due date is invalid\n");
        assert_eq!(result.tasks.len(), 1);
        assert_eq!(result.tasks[0].description, "invalid");
    }

    #[test]
    fn starts_includes_missing_dates() {
        let content = "- [ ] future 🛫 2026-12-30\n- [ ] past 🛫 2026-01-01\n- [ ] sans date\n";
        let result = run(content, "starts before tomorrow\n");
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(descriptions, vec!["past", "sans date"], "pas « future »");
        let result = run(content, "(starts before tomorrow) AND (has start date)\n");
        assert_eq!(result.tasks.len(), 1);
        assert_eq!(result.tasks[0].description, "past");
    }

    #[test]
    fn happens_or_semantics() {
        let content = "- [ ] a 🛫 2026-12-01 📅 2027-06-01\n- [ ] b ⏳ 2026-05-01\n- [ ] c sans dates\n- [ ] d 📅 2026-02-30\n";
        // Le start de `a` matche « before » même si le due est loin (OR).
        // Ordre : b (urgence 6.95, scheduled passée) devant a (2.4, due lointaine).
        let result = run(content, "happens before 2026-12-15\n");
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(descriptions, vec!["b", "a"]);
        // Date invalide ignorée pour les comparaisons…
        let result = run(content, "has happens date\n");
        assert_eq!(result.tasks.len(), 3, "a, b, d (présente même invalide)");
        let result = run(content, "no happens date\n");
        assert_eq!(result.tasks.len(), 1);
    }

    #[test]
    fn recurring_and_exclude_sub_items() {
        let content = "- [ ] a 🔁 every day\n- [ ] b\n  - [ ] sous-tâche\n";
        let result = run(content, "is recurring\n");
        assert_eq!(result.tasks.len(), 1);
        let result = run(content, "exclude sub-items\n");
        assert_eq!(result.tasks.len(), 2);
    }

    #[test]
    fn urgency_boundaries() {
        // days positif = échéance dans le futur, négatif = retard.
        let due_in = |days: i64| {
            let date = today() + chrono::Duration::days(days);
            format!("- [ ] t 📅 {}\n", date.format("%Y-%m-%d"))
        };
        let base = extract_note(
            "N.md",
            &format!(
                "{}{}{}{}{}",
                due_in(-8),
                due_in(-7),
                due_in(0),
                due_in(14),
                due_in(15)
            ),
        );
        // Les totaux incluent la composante priorité (None → +1.95) ;
        // la composante « due » seule vaut 12.0 / 8.8 / 2.4 (cf. Urgency.md).
        let none_priority = 0.325 * 6.0;
        let score = |task: &super::super::model::TaskItem| urgency(task, today());
        assert_eq!(score(&base.tasks[0]), 12.0 + none_priority, "plus de 7 jours de retard");
        assert_eq!(score(&base.tasks[1]), 12.0 + none_priority, "7 jours de retard pile");
        assert_eq!(score(&base.tasks[2]), 8.8 + none_priority, "aujourd'hui");
        assert!(
            (score(&base.tasks[3]) - (2.4 + none_priority)).abs() < 1e-9,
            "14 jours devant"
        );
        assert!(
            (score(&base.tasks[4]) - (2.4 + none_priority)).abs() < 1e-9,
            "plus de 14 jours devant"
        );
        // Interpolation : 1 jour devant → 8.34286 (cf. Urgency.md).
        let one = extract_note("N.md", &due_in(1));
        let expected = ((-1 + 14) as f64 * 0.8) / 21.0 + 0.2;
        assert!((urgency(&one.tasks[0], today()) - (expected * 12.0 + none_priority)).abs() < 1e-9);
    }

    #[test]
    fn urgency_scheduled_start_priority_components() {
        // ⏬ puis ⏫ : la première priorité de la ligne gagne (écrasements
        // successifs depuis la fin) → High.
        let note = extract_note("N.md", "- [ ] t ⏳ 2026-12-27 \u{23EB} \u{1F53A}\n");
        assert_eq!(urgency(&note.tasks[0], today()), 5.0 + 6.0);
        let note = extract_note("N.md", "- [ ] t 🛫 2026-12-29 \u{23EC}\n");
        assert_eq!(urgency(&note.tasks[0], today()), -3.0 + (-1.8));
        let note = extract_note("N.md", "- [ ] t 📅 2026-02-30\n");
        assert!(
            (urgency(&note.tasks[0], today()) - 0.325 * 6.0).abs() < 1e-9,
            "date invalide ignorée + none"
        );
    }

    #[test]
    fn sort_by_created_with_default_criteria() {
        let content = "- [ ] tardif ➕ 2026-06-01\n- [ ] ancien ➕ 2026-01-01\n- [ ] sans date\n- [x] fait ➕ 2026-01-01\n";
        let result = run(content, "not done\nsort by created\n");
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(
            descriptions,
            vec!["ancien", "tardif", "sans date"],
            "invalides d'abord (aucune), valides croissantes, absentes en dernier"
        );
    }

    #[test]
    fn sort_default_order_and_reverse() {
        let content = "- [ ] a\n- [x] b\n- [/] c\n- [-] d\n";
        let result = run(content, "sort by status.type\n");
        let symbols: Vec<&str> = result.tasks.iter().map(|t| t.status_symbol.as_str()).collect();
        assert_eq!(symbols, vec!["/", " ", "x", "-"], "IN_PROGRESS, TODO, DONE, CANCELLED");
        // Tri par défaut sans instruction : mêmes critères implicites.
        let result = run(content, "\n");
        let symbols: Vec<&str> = result.tasks.iter().map(|t| t.status_symbol.as_str()).collect();
        assert_eq!(symbols, vec!["/", " ", "x", "-"]);
        // `reverse` sur des dates toutes absentes : l'ordre par défaut s'applique.
        let result = run(content, "sort by due reverse\n");
        let symbols: Vec<&str> = result.tasks.iter().map(|t| t.status_symbol.as_str()).collect();
        assert_eq!(symbols, vec!["/", " ", "x", "-"]);
    }

    #[test]
    fn sort_reverse_flips_whole_criterion() {
        let content = "- [ ] b\n- [ ] a\n- [x] c\n- [x] a\n";
        let result = run(content, "sort by description\n");
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(descriptions, vec!["a", "a", "b", "c"]);
        let result = run(content, "sort by description reverse\n");
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(descriptions, vec!["c", "b", "a", "a"]);
    }

    #[test]
    fn group_by_path_labels_without_extension() {
        let note_a = extract_note("Work/A.md", "- [ ] un\n");
        let note_b = extract_note("B.md", "- [ ] deux\n");
        let query = parse_query("group by path\n", today()).unwrap();
        let result = run_query(&[&note_a, &note_b], &query, today());
        assert_eq!(result.groups.len(), 2);
        assert_eq!(result.groups[0].label, "B");
        assert_eq!(result.groups[0].relative_path.as_deref(), Some("B.md"));
        assert_eq!(result.groups[1].label, "Work/A");
        assert_eq!(result.groups[1].tasks.len(), 1);
        assert_eq!(result.tasks[result.groups[1].tasks[0]].description, "un");
    }

    #[test]
    fn group_by_status_done_first_and_status_type_order() {
        let note = extract_note("N.md", "- [ ] a\n- [x] b\n- [/] c\n");
        let query = parse_query("group by status\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels, vec!["Done", "Todo"]);

        let query = parse_query("group by status.type\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels, vec!["IN_PROGRESS", "TODO", "DONE"]);
    }

    #[test]
    fn group_by_priority_and_tags_multi_membership() {
        let note = extract_note(
            "N.md",
            "- [ ] a \u{1F53A} #x #y\n- [ ] b\n",
        );
        let query = parse_query("group by priority\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels, vec!["Highest priority", "Normal priority"]);

        let query = parse_query("group by tags\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels, vec!["#x", "#y", "(No tags)"]);
        assert_eq!(result.shown, 3, "la tâche a apparaît sous #x et #y");
        assert_eq!(result.total, 2, "mais reste unique dans le total");
    }

    #[test]
    fn group_by_due_dates_order_and_reverse() {
        let note = extract_note(
            "N.md",
            "- [ ] a 📅 2026-12-01\n- [ ] b 📅 2026-12-31\n- [ ] c 📅 2026-02-30\n- [ ] d\n",
        );
        let query = parse_query("group by due\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(
            labels,
            vec!["Invalid due date", "2026-12-01 Tuesday", "2026-12-31 Thursday", "No due date"]
        );
        let query = parse_query("group by due reverse\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(
            labels,
            vec!["No due date", "2026-12-31 Thursday", "2026-12-01 Tuesday", "Invalid due date"]
        );
    }

    #[test]
    fn nested_groups_limit_and_limit_groups() {
        let note_a = extract_note("Work/A.md", "- [ ] un\n- [ ] deux\n");
        let note_b = extract_note("Home/B.md", "- [ ] trois\n");
        let query = parse_query("group by folder\ngroup by filename\n", today()).unwrap();
        let result = run_query(&[&note_a, &note_b], &query, today());
        assert_eq!(result.groups.len(), 2);
        assert_eq!(result.groups[0].label, "Home/");
        assert_eq!(result.groups[0].children.len(), 1);
        assert_eq!(result.groups[0].children[0].label, "B");
        assert_eq!(result.groups[0].level, 1);
        assert_eq!(result.groups[0].children[0].level, 2);

        // limit AVANT groupement : une seule tâche au total.
        let query = parse_query("group by folder\nlimit 1\n", today()).unwrap();
        let result = run_query(&[&note_a, &note_b], &query, today());
        assert_eq!(result.total, 1);
        assert_eq!(result.total_before_limit, 3);
        assert_eq!(result.groups.len(), 1);

        // limit groups APRÈS groupement, par feuille.
        let note_c = extract_note("Work/C.md", "- [ ] quatre\n- [ ] cinq\n- [ ] six\n");
        let query = parse_query("group by folder\nlimit groups 2\n", today()).unwrap();
        let result = run_query(&[&note_c, &note_b], &query, today());
        assert_eq!(result.groups[0].label, "Home/");
        assert_eq!(result.groups[0].count, 1);
        assert_eq!(result.groups[1].label, "Work/");
        assert_eq!(result.groups[1].count, 2);
        assert_eq!(result.groups[1].total_in_group, 3);
        assert_eq!(result.total, 3);
        assert_eq!(result.shown, 3);
    }

    #[test]
    fn limit_groups_without_group_by_warns() {
        let note = extract_note("N.md", "- [ ] a\n");
        let query = parse_query("limit groups 5\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        assert_eq!(result.warnings.len(), 1);
        assert_eq!(result.tasks.len(), 1);
    }

    #[test]
    fn hard_limit_truncates() {
        let mut content = String::new();
        for index in 0..2500 {
            content.push_str(&format!("- [ ] t{index}\n"));
        }
        let note = extract_note("N.md", &content);
        let query = parse_query("", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        assert!(result.truncated);
        assert_eq!(result.tasks.len(), HARD_RESULT_LIMIT);
        assert_eq!(result.total_before_limit, 2500);
    }

    #[test]
    fn exclude_sub_items_boolean() {
        let content = "- [ ] parent\n  - [ ] enfant\n- [ ] seul\n";
        let result = run(content, "not done\nexclude sub-items\n");
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(descriptions, vec!["parent", "seul"]);
    }

    #[test]
    fn boolean_filter_evaluation() {
        let content = "- [ ] a 📅 2026-12-27\n- [ ] b\n- [x] c 📅 2026-12-27\n";
        let result = run(content, "(no due date) OR (due after 2026-12-01)\n");
        assert_eq!(result.tasks.len(), 3, "b sans date + a/c après");
        let result = run(content, "(due on 2026-12-27) AND (not done)\n");
        assert_eq!(result.tasks.len(), 1);
        assert_eq!(result.tasks[0].description, "a");
        // c : done=true XOR (due before today=false) → true ; a et b → false.
        let result = run(content, "done XOR (due before 2026-12-27)\n");
        assert_eq!(result.tasks.len(), 1);
        assert_eq!(result.tasks[0].description, "c");
        // NOT unaire.
        let result = run(content, "NOT (has due date)\n");
        assert_eq!(result.tasks.len(), 1);
        assert_eq!(result.tasks[0].description, "b");
    }

    #[test]
    fn explain_output_contains_resolved_dates() {
        let query = parse_query(
            "not done\ndue before tomorrow\ngroup by path\nsort by created\nlimit 5\n",
            today(),
        )
        .unwrap();
        let explanation = build_explanation(&query);
        assert!(explanation.starts_with("Explanation of this Tasks code block query:"));
        assert!(explanation.contains("status type is TODO or IN_PROGRESS or ON_HOLD"));
        assert!(explanation.contains("due date is before 2026-12-28"));
        assert!(explanation.contains("group by path"));
        assert!(explanation.contains("sort by created"));
        assert!(explanation.contains("At most 5 tasks."));
    }

    #[test]
    fn urgency_sort_breaks_ties_after_user_sort() {
        // Deux tâches créées le même jour : l'urgence (due proche) gagne.
        let note = extract_note(
            "N.md",
            "- [ ] lointaine ➕ 2026-01-01 📅 2027-12-31\n- [ ] proche ➕ 2026-01-01 📅 2026-12-28\n",
        );
        let query = parse_query("not done\nsort by created\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        assert_eq!(descriptions, vec!["proche", "lointaine"]);
    }

    #[test]
    fn group_by_urgency_is_descending_and_reversible() {
        let note = extract_note(
            "N.md",
            "- [ ] urgente 📅 2026-12-20\n- [ ] calme 📅 2027-12-20\n- [ ] sans date\n",
        );
        let query = parse_query("group by urgency\n", today()).unwrap();
        let result = run_query(&[&note.clone()], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        // Urgences : urgente 12+1.95, calme 2.4+1.95, sans date 1.95.
        assert_eq!(labels, vec!["13.95", "4.35", "1.95"]);
        let query = parse_query("group by urgency reverse\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels, vec!["1.95", "4.35", "13.95"]);
    }

    #[test]
    fn group_by_backlink_and_recurring_labels() {
        let note = extract_note(
            "Note.md",
            "## Section\n- [ ] dans section\n\n## Autre\n- [ ] dans autre\n",
        );
        let query = parse_query("group by backlink\n", today()).unwrap();
        let result = run_query(&[&note.clone()], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels, vec!["Note > Autre", "Note > Section"]);
        assert_eq!(result.groups[0].relative_path.as_deref(), Some("Note.md"));

        let note = extract_note("N.md", "- [ ] a 🔁 every week\n- [ ] b\n");
        let query = parse_query("group by recurring\n", today()).unwrap();
        let result = run_query(&[&note.clone()], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels, vec!["Not Recurring", "Recurring"], "ordre alphabétique");
        let query = parse_query("group by recurrence\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let labels: Vec<&str> = result.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels, vec!["every week", "None"]);
    }

    #[test]
    fn sort_by_tag_index_and_missing_tags_last() {
        let note = extract_note(
            "N.md",
            "- [ ] a #alpha #zeta\n- [ ] b #beta\n- [ ] c sans tag\n",
        );
        let query = parse_query("sort by tag 2\n", today()).unwrap();
        let result = run_query(&[&note], &query, today());
        let descriptions: Vec<&str> = result.tasks.iter().map(|t| t.description.as_str()).collect();
        // a a un 2e tag (#zeta) ; b et c n'en ont pas → en fin, départage (path, ligne).
        assert_eq!(descriptions, vec!["a #alpha #zeta", "b #beta", "c sans tag"]);
    }
}

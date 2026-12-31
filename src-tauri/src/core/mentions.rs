//! Obsidian-like link panes of one note: its outgoing links (resolved exactly
//! like backlinks), the unlinked mentions of its title/aliases in other notes,
//! and the atomic, revision-checked « Lier » rewrite of one such mention.
use std::collections::HashMap;
use std::path::Path;

use comrak::{nodes::NodeValue, parse_document, Arena};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::attachments::attachment_mime;
use super::dashboard::frontmatter_properties;
use super::diagrams::list_diagrams;
use super::links::{
    markdown_path, markdown_relative, non_prose_ranges, normalize_newlines, scan_links,
    split_fragment, wiki_target, NoteCatalog,
};
use super::note::{read_public_note, save_note_revised, MAX_NOTE_BYTES};
use super::render::{markdown_options, strip_frontmatter};
use super::types::NoteContent;
use super::vault::{is_public_note_name, list_attachments, normalize_public_note, public_note_path};

/// Vault-wide cap: the pane stays responsive on large vaults.
pub const MAX_MENTIONS: usize = 200;
const MAX_ALIASES: usize = 20;
const SNIPPET_BEFORE: usize = 60;
const SNIPPET_AFTER: usize = 100;
/// Characters that cannot appear in a wiki link target or alias.
const WIKI_RESERVED: [char; 5] = ['[', ']', '|', '#', '^'];
const MENTION_CONFLICT: &str = "mention_conflict";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum LinkKind {
    Note,
    Attachment,
    Diagram,
}

/// One deduplicated destination; `path` is `None` when the link is unresolved.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct OutgoingLink {
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub kind: LinkKind,
    /// First occurrence, 1-based in the whole file.
    pub line: usize,
    pub count: usize,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkedMention {
    pub source: String,
    /// 1-based line in the whole file.
    pub line: usize,
    /// UTF-16 offset of the mention from the start of its line (editor units).
    pub column: usize,
    pub text: String,
    /// Wiki link that « Lier » writes in place of `text`.
    pub replacement: String,
    pub snippet: String,
    /// UTF-16 offset of `text` inside `snippet`.
    pub snippet_start: usize,
    pub revision: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct UnlinkedMentions {
    pub mentions: Vec<UnlinkedMention>,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkMentionRequest {
    pub source: String,
    pub target: String,
    pub line: usize,
    pub column: usize,
    pub text: String,
    pub expected_revision: String,
}

/// Listed spelling of a public note, with the same checks as backlinks.
fn listed_note(root: &Path, catalog: &NoteCatalog, path: &str) -> Result<String, &'static str> {
    let requested = markdown_path(path)?;
    public_note_path(root, &requested)?;
    let listed = catalog.path(&requested).ok_or("note_not_found")?;
    if public_note_path(root, listed)?.is_none() {
        return Err("note_not_found");
    }
    Ok(listed.to_owned())
}

fn kind_of(name: &str) -> LinkKind {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".excalidraw") || lower.ends_with(".drawio") {
        LinkKind::Diagram
    } else if !lower.ends_with(".md") && attachment_mime(&lower).is_some() {
        LinkKind::Attachment
    } else {
        LinkKind::Note
    }
}

fn line_count(prefix: &str) -> usize {
    prefix.bytes().filter(|&byte| byte == b'\n').count()
}

/// Outgoing wiki links, embeds and Markdown links/images of `source` (body
/// only, outside code), in order of first occurrence and deduplicated.
pub fn outgoing_links(root: &Path, source: &str) -> Result<Vec<OutgoingLink>, &'static str> {
    let notes = NoteCatalog::build(root)?;
    let source = listed_note(root, &notes, source)?;
    let note = read_public_note(root, &source, MAX_NOTE_BYTES)?.ok_or("note_not_found")?;
    let paths = |files: Vec<String>| NoteCatalog::from_sorted_paths(files);
    let files = paths(
        list_attachments(root)
            .map_err(|_| "vault_unavailable")?
            .into_iter()
            .map(|meta| meta.relative_path)
            .collect(),
    );
    let diagrams = paths(
        list_diagrams(root)
            .map_err(|_| "vault_unavailable")?
            .into_iter()
            .map(|entry| entry.relative_path)
            .collect(),
    );
    let text = normalize_newlines(&note.content);
    let body = strip_frontmatter(&text);
    let skipped = line_count(&text[..text.len() - body.len()]);
    let (wiki, markdown) = scan_links(body, true);
    let mut found: Vec<(usize, String, Option<&str>, LinkKind)> = Vec::new();
    for link in wiki {
        let (name, _) = split_fragment(link.target);
        if name.is_empty() {
            continue; // `[[#heading]]` stays inside the note.
        }
        let kind = kind_of(name);
        let path = match kind {
            LinkKind::Note => notes.resolve(&source, link.target).ok().flatten(),
            LinkKind::Attachment => files.resolve_file(&source, name),
            LinkKind::Diagram => diagrams.path(&name.replace('\\', "/")),
        };
        found.push((link.line, name.to_owned(), path, kind));
    }
    for link in markdown {
        let Some(path) = markdown_relative(&source, &link.url) else {
            continue;
        };
        let kind = kind_of(&path);
        let resolved = match kind {
            LinkKind::Note if is_public_note_name(&path) => normalize_public_note(&path)
                .ok()
                .and_then(|path| notes.path(&path)),
            LinkKind::Note => continue, // Folders and unsupported files.
            LinkKind::Attachment => files.path(&path),
            LinkKind::Diagram => diagrams.path(&path),
        };
        found.push((link.line, path, resolved, kind));
    }
    found.sort_by_key(|entry| entry.0);
    let mut links: Vec<OutgoingLink> = Vec::new();
    let mut seen: HashMap<(LinkKind, String), usize> = HashMap::new();
    for (line, target, path, kind) in found {
        let key = (kind, path.map_or_else(|| format!("?{}", target.to_lowercase()), str::to_owned));
        if let Some(&index) = seen.get(&key) {
            links[index].count += 1;
            continue;
        }
        seen.insert(key, links.len());
        links.push(OutgoingLink {
            target,
            path: path.map(str::to_owned),
            kind,
            line: skipped + line,
            count: 1,
        });
    }
    Ok(links)
}

fn note_stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    &name[..name.len() - 3]
}

/// Title (basename) then frontmatter `aliases`/`alias`, linkable names only.
fn mention_names(stem: &str, content: &str) -> Vec<String> {
    if stem.contains(WIKI_RESERVED) {
        return Vec::new(); // Obsidian cannot wiki-link this title either.
    }
    let mut names = vec![stem.to_owned()];
    let text = normalize_newlines(content);
    let properties = frontmatter_properties(&text, strip_frontmatter(&text));
    for key in ["aliases", "alias"] {
        let values = match properties.get(key) {
            Some(Value::String(value)) => vec![value.as_str()],
            Some(Value::Array(values)) => values.iter().filter_map(Value::as_str).collect(),
            _ => continue,
        };
        for alias in values.into_iter().take(MAX_ALIASES) {
            let alias = alias.trim();
            if !alias.is_empty()
                && !alias.contains(WIKI_RESERVED)
                && !alias.contains(['\n', '\r'])
                && !names.iter().any(|name| name.to_lowercase() == alias.to_lowercase())
            {
                names.push(alias.to_owned());
            }
        }
    }
    names
}

fn name_patterns(names: &[String]) -> Vec<Regex> {
    names
        .iter()
        .filter_map(|name| Regex::new(&format!("(?i){}", regex::escape(name))).ok())
        .collect()
}

fn is_word(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_alphanumeric() || c == '_')
}

/// Byte ranges of whole-word, case-insensitive mentions in prose (outside code,
/// raw HTML and every existing link). Longest name wins on overlaps.
fn find_mentions(body: &str, patterns: &[Regex]) -> Vec<(usize, usize)> {
    if !patterns.iter().any(|pattern| pattern.is_match(body)) {
        return Vec::new();
    }
    let excluded = non_prose_ranges(body);
    let mut hits = Vec::new();
    for pattern in patterns {
        for found in pattern.find_iter(body) {
            let (start, end) = (found.start(), found.end());
            let text = found.as_str();
            // Unicode-aware boundaries, only where the name itself starts/ends a word.
            if (is_word(text.chars().next()) && is_word(body[..start].chars().next_back()))
                || (is_word(text.chars().next_back()) && is_word(body[end..].chars().next()))
                || excluded.iter().any(|&(a, b)| a < end && start < b)
            {
                continue;
            }
            hits.push((start, end));
        }
    }
    hits.sort_unstable_by_key(|&(start, end)| (start, std::cmp::Reverse(end)));
    let mut kept: Vec<(usize, usize)> = Vec::new();
    for hit in hits {
        if kept.last().is_none_or(|&(_, end)| hit.0 >= end) {
            kept.push(hit);
        }
    }
    kept
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The line around a mention, shortened on both sides with `…`.
fn snippet(line: &str, start: usize, end: usize) -> (String, usize) {
    let before = &line[..start];
    let count = before.chars().count();
    let mut out = if count > SNIPPET_BEFORE {
        let skip = before.char_indices().nth(count - SNIPPET_BEFORE).unwrap().0;
        format!("…{}", &before[skip..])
    } else {
        before.trim_start().to_owned()
    };
    let snippet_start = utf16_len(&out);
    out.push_str(&line[start..end]);
    let after = &line[end..];
    match after.char_indices().nth(SNIPPET_AFTER) {
        Some((cut, _)) => {
            out.push_str(&after[..cut]);
            out.push('…');
        }
        None => out.push_str(after.trim_end()),
    }
    (out, snippet_start)
}

/// `[[Title]]`, or `[[Title|text]]` when the text differs (case, alias), with
/// the shortest target that resolves from `source`. `None` inside a GFM table
/// when an alias is needed: its `|` would split the cell.
fn replacement(
    catalog: &NoteCatalog,
    source: &str,
    target: &str,
    text: &str,
    in_table: bool,
) -> Option<String> {
    let stem = note_stem(target);
    let link = wiki_target(catalog, source, stem, target)
        .unwrap_or_else(|| target[..target.len() - 3].to_owned());
    if link == text {
        Some(format!("[[{link}]]"))
    } else if in_table {
        None
    } else {
        Some(format!("[[{link}|{text}]]"))
    }
}

struct Found {
    /// Byte offsets in the newline-normalized text.
    start: usize,
    end: usize,
    line: usize,
    column: usize,
    line_start: usize,
    in_table: bool,
}

/// 1-based body lines covered by GFM tables.
fn table_lines(body: &str) -> Vec<(usize, usize)> {
    let arena = Arena::new();
    let doc = parse_document(&arena, body, &markdown_options());
    doc.descendants()
        .filter_map(|node| {
            let data = node.data.borrow();
            matches!(data.value, NodeValue::Table(_))
                .then_some((data.sourcepos.start.line, data.sourcepos.end.line))
        })
        .collect()
}

/// Mentions of one source note; `line` is 1-based in the whole file.
fn mentions_in(text: &str, patterns: &[Regex]) -> Vec<Found> {
    let body = strip_frontmatter(text);
    let offset = text.len() - body.len();
    let hits = find_mentions(body, patterns);
    if hits.is_empty() {
        return Vec::new();
    }
    let skipped = line_count(&text[..offset]);
    let tables = if body.contains('|') { table_lines(body) } else { Vec::new() };
    let mut starts = vec![0];
    starts.extend(text.match_indices('\n').map(|(at, _)| at + 1));
    hits.into_iter()
        .map(|(start, end)| {
            let (start, end) = (offset + start, offset + end);
            let line = starts.partition_point(|&at| at <= start);
            let line_start = starts[line - 1];
            let body_line = line - skipped;
            Found {
                start,
                end,
                line,
                column: utf16_len(&text[line_start..start]),
                line_start,
                in_table: tables
                    .iter()
                    .any(|&(first, last)| first <= body_line && body_line <= last),
            }
        })
        .collect()
}

/// Notes (other than `target`) whose prose mentions its title or an alias
/// without linking it. Excalidraw notes are skipped; results are capped.
pub fn unlinked_mentions(root: &Path, target: &str) -> Result<UnlinkedMentions, &'static str> {
    let catalog = NoteCatalog::build(root)?;
    let target = listed_note(root, &catalog, target)?;
    let target_note = read_public_note(root, &target, MAX_NOTE_BYTES)?.ok_or("note_not_found")?;
    let patterns = name_patterns(&mention_names(note_stem(&target), &target_note.content));
    let mut result = UnlinkedMentions {
        mentions: Vec::new(),
        truncated: false,
    };
    if patterns.is_empty() {
        return Ok(result);
    }
    for source in catalog.paths() {
        if *source == target || source.to_ascii_lowercase().ends_with(".excalidraw.md") {
            continue;
        }
        let Ok(Some(note)) = read_public_note(root, source, MAX_NOTE_BYTES) else {
            continue;
        };
        let text = normalize_newlines(&note.content);
        for found in mentions_in(&text, &patterns) {
            let matched = &text[found.start..found.end];
            let Some(replacement) =
                replacement(&catalog, source, &target, matched, found.in_table)
            else {
                continue;
            };
            if result.mentions.len() == MAX_MENTIONS {
                result.truncated = true;
                return Ok(result);
            }
            let line_end = text[found.start..]
                .find('\n')
                .map_or(text.len(), |at| found.start + at);
            let line = &text[found.line_start..line_end];
            let (snippet, snippet_start) = snippet(
                line,
                found.start - found.line_start,
                found.end - found.line_start,
            );
            result.mentions.push(UnlinkedMention {
                source: source.clone(),
                line: found.line,
                column: found.column,
                text: matched.to_owned(),
                replacement,
                snippet,
                snippet_start,
                revision: note.revision.clone(),
            });
        }
    }
    Ok(result)
}

/// Start of each line in `content` with the line breaks of `normalize_newlines`
/// (`\r\n`, `\r`, `\n`), so normalized line/byte positions map back exactly.
fn original_line_starts(content: &str) -> Vec<usize> {
    let bytes = content.as_bytes();
    let mut starts = vec![0];
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' if bytes.get(i + 1) == Some(&b'\n') => {
                i += 2;
                starts.push(i);
            }
            b'\r' | b'\n' => {
                i += 1;
                starts.push(i);
            }
            _ => i += 1,
        }
    }
    starts
}

/// « Lier » : replaces one still-valid unlinked mention by a wiki link, via the
/// atomic, revision-checked note save. Errors are stable codes; a changed
/// note or mention gives `mention_conflict` and the file is left untouched.
pub fn link_mention(root: &Path, request: &LinkMentionRequest) -> Result<NoteContent, String> {
    let catalog = NoteCatalog::build(root)?;
    let target = listed_note(root, &catalog, &request.target)?;
    let source = listed_note(root, &catalog, &request.source)?;
    if source == target {
        return Err("invalid_link_target".into());
    }
    let note = read_public_note(root, &source, MAX_NOTE_BYTES)?.ok_or("note_not_found")?;
    if note.revision != request.expected_revision {
        return Err(MENTION_CONFLICT.into());
    }
    let target_note = read_public_note(root, &target, MAX_NOTE_BYTES)?.ok_or("note_not_found")?;
    let patterns = name_patterns(&mention_names(note_stem(&target), &target_note.content));
    let text = normalize_newlines(&note.content);
    let found = mentions_in(&text, &patterns)
        .into_iter()
        .find(|found| {
            found.line == request.line
                && found.column == request.column
                && text[found.start..found.end] == request.text
        })
        .ok_or(MENTION_CONFLICT)?;
    let line_start = *original_line_starts(&note.content)
        .get(found.line - 1)
        .ok_or(MENTION_CONFLICT)?;
    let start = line_start + (found.start - found.line_start);
    let end = start + request.text.len();
    if note.content.get(start..end) != Some(request.text.as_str()) {
        return Err(MENTION_CONFLICT.into());
    }
    let link = replacement(&catalog, &source, &target, &request.text, found.in_table)
        .ok_or(MENTION_CONFLICT)?;
    let mut content = note.content.clone();
    content.replace_range(start..end, &link);
    save_note_revised(root, &source, &content, None, Some(&request.expected_revision)).map_err(
        |error| {
            if error.starts_with("CONFLICT:") {
                MENTION_CONFLICT.into()
            } else {
                error
            }
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn names(text: &str, names: &[&str]) -> Vec<String> {
        let names: Vec<String> = names.iter().map(|&name| name.to_owned()).collect();
        find_mentions(text, &name_patterns(&names))
            .into_iter()
            .map(|(start, end)| text[start..end].to_owned())
            .collect()
    }

    #[test]
    fn mentions_are_whole_words_case_insensitive_and_accent_aware() {
        assert_eq!(
            names("Le café et CAFÉ, Café! caféine, décafé, café_x 1café", &["Café"]),
            ["café", "CAFÉ", "Café"]
        );
        // Accents are significant; boundaries use Unicode letters.
        assert!(names("Cafe cafe", &["Café"]).is_empty());
        assert_eq!(names("C++ et C++x", &["C++"]), ["C++", "C++"]);
        // The longest name wins on overlaps.
        assert_eq!(
            names("Projet Alpha et Projet", &["Projet", "Projet Alpha"]),
            ["Projet Alpha", "Projet"]
        );
    }

    #[test]
    fn mentions_skip_code_html_and_existing_links() {
        let body = concat!(
            "Alpha here.\n",
            "`Alpha` and ``x Alpha``\n",
            "```\nAlpha\n```\n",
            "    Alpha indented\n",
            "[[Alpha]] [[Other|Alpha]] ![[Alpha]] \\[[Alpha]]\n",
            "[Alpha](Alpha.md) ![Alpha](a.png) <span>Alpha</span> <a>x</a>\n",
            "https://example.com/Alpha www.Alpha.com\n",
            "end Alpha\n",
        );
        let hits = find_mentions(body, &name_patterns(&["Alpha".into()]));
        let lines: Vec<_> = hits
            .iter()
            .map(|&(start, _)| body[..start].matches('\n').count() + 1)
            .collect();
        // Text between inline HTML tags is prose (line 8); tags and URLs are not.
        assert_eq!(lines, [1, 8, 10], "{hits:?}");
    }

    #[test]
    fn aliases_come_from_frontmatter_and_unlinkable_names_are_ignored() {
        assert_eq!(
            mention_names("Note", "---\naliases: [Alias one, \"a|b\", note]\nalias: Solo\n---\n"),
            ["Note", "Alias one", "Solo"]
        );
        assert_eq!(mention_names("Note", "---\naliases: Single\n---\n"), ["Note", "Single"]);
        assert!(mention_names("C#", "").is_empty());
    }

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for folder in ["Sub", "Other"] {
            fs::create_dir(root.join(folder)).unwrap();
        }
        fs::write(
            root.join("Sub/Été Projet.md"),
            "---\naliases: [EP]\nlink: \"[[Ignored]]\"\n---\n# Été projet\n",
        )
        .unwrap();
        fs::write(root.join("Other/Été Projet.md"), "").unwrap();
        fs::write(root.join("pic.png"), "png").unwrap();
        fs::write(root.join("Sub/doc.pdf"), "pdf").unwrap();
        dir
    }

    #[test]
    fn outgoing_links_resolve_like_backlinks_dedupe_and_skip_code() {
        let dir = fixture();
        let root = &fs::canonicalize(dir.path()).unwrap();
        fs::write(
            root.join("Sub/Source.md"),
            concat!(
                "---\nup: \"[[Frontmatter]]\"\n---\r\n",
                "[[Été Projet]] [[été projet#Titre|x]] [[Missing]]\r\n",
                "![[pic.png]] ![[doc.pdf]] [[gone.png]] [[#Local]]\r\n",
                "`[[Code]]`\r\n```\r\n[[Fenced]]\r\n```\r\n",
                "[md](../Other/%C3%89t%C3%A9%20Projet.md) [web](https://x.org/a.md) ",
                "![img](../pic.png) [missing](nowhere.md) [dir](../Other)\r\n",
                "[[Missing]] [[Sub/Été Projet.md]]\r\n",
            ),
        )
        .unwrap();
        let links = outgoing_links(root, "Sub\\Source.md").unwrap();
        let summary: Vec<_> = links
            .iter()
            .map(|l| (l.target.as_str(), l.path.as_deref(), l.kind, l.line, l.count))
            .collect();
        assert_eq!(
            summary,
            [
                ("Été Projet", Some("Sub/Été Projet.md"), LinkKind::Note, 4, 3),
                ("Missing", None, LinkKind::Note, 4, 2),
                ("pic.png", Some("pic.png"), LinkKind::Attachment, 5, 2),
                ("doc.pdf", Some("Sub/doc.pdf"), LinkKind::Attachment, 5, 1),
                ("gone.png", None, LinkKind::Attachment, 5, 1),
                ("Other/Été Projet.md", Some("Other/Été Projet.md"), LinkKind::Note, 10, 1),
                ("Sub/nowhere.md", None, LinkKind::Note, 10, 1),
            ]
        );
        assert_eq!(outgoing_links(root, "Nope.md"), Err("note_not_found"));
        assert_eq!(outgoing_links(root, "../x.md"), Err("invalid_link_target"));
    }

    #[test]
    fn unlinked_mentions_list_prose_occurrences_with_link_replacements() {
        let dir = fixture();
        let root = &fs::canonicalize(dir.path()).unwrap();
        fs::write(
            root.join("Sub/Source.md"),
            concat!(
                "---\ntitle: Été Projet\n---\r\n",
                "L'été projet avance ; [[Été Projet]] déjà lié.\r\n",
                "`Été Projet` et EP!\r\n",
                "\r\n| col | x |\r\n|---|---|\r\n| Été Projet | été projet |\r\n",
            ),
        )
        .unwrap();
        fs::write(root.join("Root.md"), "Voir Été Projet.\n").unwrap();
        fs::write(root.join("Draw.excalidraw.md"), "Été Projet\n").unwrap();
        let found = unlinked_mentions(root, "Sub/Été Projet.md").unwrap();
        assert!(!found.truncated);
        let summary: Vec<_> = found
            .mentions
            .iter()
            .map(|m| (m.source.as_str(), m.line, m.column, m.text.as_str(), m.replacement.as_str()))
            .collect();
        assert_eq!(
            summary,
            [
                // From the root, the basename tie resolves to Other/: a path is required.
                ("Root.md", 1, 5, "Été Projet", "[[Sub/Été Projet|Été Projet]]"),
                ("Sub/Source.md", 4, 2, "été projet", "[[Été Projet|été projet]]"),
                ("Sub/Source.md", 5, 16, "EP", "[[Été Projet|EP]]"),
                // In a table, only links that need no `|` alias are offered.
                ("Sub/Source.md", 9, 2, "Été Projet", "[[Été Projet]]"),
            ]
        );
        let first = &found.mentions[1];
        assert_eq!(&first.snippet, "L'été projet avance ; [[Été Projet]] déjà lié.");
        assert_eq!(first.snippet_start, 2);
        assert!(unlinked_mentions(root, "Other/Été Projet.md")
            .unwrap()
            .mentions
            .iter()
            .all(|m| m.source != "Other/Été Projet.md"));
    }

    #[test]
    fn link_mention_rewrites_one_occurrence_atomically_and_detects_conflicts() {
        let dir = fixture();
        let root = &fs::canonicalize(dir.path()).unwrap();
        let original = "---\nx: 1\n---\r\nL'été projet, puis EP.\r\n| a | EP |\r\n";
        fs::write(root.join("Sub/Source.md"), original).unwrap();
        let mentions = unlinked_mentions(root, "Sub/Été Projet.md").unwrap().mentions;
        let request = |m: &UnlinkedMention| LinkMentionRequest {
            source: m.source.clone(),
            target: "Sub/Été Projet.md".into(),
            line: m.line,
            column: m.column,
            text: m.text.clone(),
            expected_revision: m.revision.clone(),
        };
        let saved = link_mention(root, &request(&mentions[1])).unwrap();
        assert_eq!(
            saved.content,
            "---\nx: 1\n---\r\nL'été projet, puis [[Été Projet|EP]].\r\n| a | EP |\r\n"
        );
        assert_eq!(fs::read_to_string(root.join("Sub/Source.md")).unwrap(), saved.content);
        // The old revision is now stale: nothing is written.
        assert_eq!(
            link_mention(root, &request(&mentions[0])).unwrap_err(), MENTION_CONFLICT
        );
        let fresh = unlinked_mentions(root, "Sub/Été Projet.md").unwrap().mentions;
        assert_eq!(fresh.len(), 2);
        let table = link_mention(root, &request(&fresh[1])).unwrap();
        assert!(table.content.ends_with("| a | [[Été Projet|EP]] |\r\n"), "{}", table.content);
        // A mention that moved or no longer matches is a conflict.
        let mut moved = request(&fresh[0]);
        moved.expected_revision = table.revision.clone();
        moved.column += 1;
        assert_eq!(link_mention(root, &moved).unwrap_err(), MENTION_CONFLICT);
        moved.column -= 1;
        moved.text = "ete projet".into();
        assert_eq!(link_mention(root, &moved).unwrap_err(), MENTION_CONFLICT);
        moved.text = fresh[0].text.clone();
        let done = link_mention(root, &moved).unwrap();
        assert!(done.content.contains("L'[[Été Projet|été projet]], puis"));
        let mut own = request(&fresh[0]);
        own.source = "Sub/Été Projet.md".into();
        assert_eq!(link_mention(root, &own).unwrap_err(), "invalid_link_target");
        assert!(fs::read_dir(root.join("Sub"))
            .unwrap()
            .all(|entry| !entry.unwrap().file_name().to_string_lossy().ends_with(".tmp.md")));
    }

    #[test]
    fn mentions_are_capped() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("Topic.md"), "").unwrap();
        fs::write(root.join("Many.md"), "topic ".repeat(MAX_MENTIONS + 5)).unwrap();
        let found = unlinked_mentions(root, "Topic.md").unwrap();
        assert_eq!(found.mentions.len(), MAX_MENTIONS);
        assert!(found.truncated);
    }
}

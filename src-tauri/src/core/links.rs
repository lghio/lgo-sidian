//! Obsidian-style links and a deterministic resolver over the public vault tree.
use std::path::Path;
use std::sync::OnceLock;
use std::{borrow::Cow, collections::HashMap};

use comrak::{nodes::NodeValue, parse_document, Arena};
use regex::Regex;
use serde::Serialize;

use super::attachments::attachment_mime;
use super::note::{is_safe_relative, read_public_note, MAX_NOTE_BYTES};
use super::render::{markdown_options, strip_frontmatter};
use super::vault::{
    is_native_diagram_name, is_public_component, is_public_note_name, list_linkable_files,
    list_notes, normalize_public_note, public_note_path,
};

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Backlink {
    pub source: String,
    pub line: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
}

pub(crate) struct Link<'a> {
    pub target: &'a str,
    pub alias: Option<&'a str>,
    pub embed: bool,
    pub start: usize,
    pub end: usize,
    pub line: usize,
    pub standalone: bool,
}

impl Link<'_> {
    pub fn is_diagram(&self) -> bool {
        let lower = self.target.to_ascii_lowercase();
        lower.ends_with(".excalidraw") || lower.ends_with(".drawio")
    }

    pub fn is_image(&self) -> bool {
        let lower = self.target.to_ascii_lowercase();
        self.embed
            && [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"]
                .iter()
                .any(|ext| lower.ends_with(ext))
    }
}

/// A CommonMark link node (inline or resolved reference): raw destination and
/// the 1-based body line of its usage (never the reference definition line).
pub(crate) struct MarkdownLink {
    pub url: String,
    pub line: usize,
    /// `![alt](url)`: only collected for outgoing links, never a backlink.
    pub image: bool,
}

/// Use the Markdown parser for code/HTML boundaries (including nested fences and
/// multiline code spans); scan the original source for exact spelling and positions.
pub(crate) fn extract_links(body: &str) -> Vec<Link<'_>> {
    scan_links(body, false).0
}

fn wiki_candidates(body: &str) -> Vec<regex::Captures<'_>> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re =
        RE.get_or_init(|| Regex::new(r"(!?)\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]*))?\]\]").unwrap());
    re.captures_iter(body).collect()
}

/// Byte ranges of `body` that are not prose: code, raw HTML, Markdown links and
/// images, autolinks and every `[[…]]` candidate (sorted, possibly overlapping).
pub(crate) fn non_prose_ranges(body: &str) -> Vec<(usize, usize)> {
    let candidates = wiki_candidates(body);
    let (_, mut excluded) = boundaries(body, &candidates, false);
    excluded.extend(candidates.iter().map(|caps| {
        let raw = caps.get(0).unwrap();
        (raw.start(), raw.end())
    }));
    excluded.sort_unstable();
    excluded
}

/// Wiki links plus CommonMark link nodes, from a single parse of the body.
pub(crate) fn scan_links(body: &str, markdown: bool) -> (Vec<Link<'_>>, Vec<MarkdownLink>) {
    let candidates = wiki_candidates(body);
    // Every CommonMark link (inline or reference usage) needs a `[`.
    if candidates.is_empty() && !(markdown && body.contains('[')) {
        return (Vec::new(), Vec::new());
    }
    let (markdown_links, excluded) = boundaries(body, &candidates, markdown);
    let mut starts = vec![0];
    starts.extend(body.match_indices('\n').map(|(offset, _)| offset + 1));
    let mut excluded = excluded.into_iter().peekable();
    let links = candidates
        .into_iter()
        .filter_map(|caps| {
            let raw = caps.get(0).unwrap();
            while excluded.peek().is_some_and(|&(_, end)| end <= raw.start()) {
                excluded.next();
            }
            let escaped = body.as_bytes()[..raw.start()]
                .iter()
                .rev()
                .take_while(|&&byte| byte == b'\\')
                .count()
                % 2
                != 0;
            if escaped || excluded.peek().is_some_and(|&(start, _)| start < raw.end()) {
                return None;
            }
            let target = caps.get(2).unwrap().as_str().trim();
            if target.is_empty() {
                return None;
            }
            let line = starts.partition_point(|&start| start <= raw.start());
            let line_end = starts.get(line).copied().unwrap_or(body.len());
            Some(Link {
                target,
                alias: caps
                    .get(3)
                    .map(|m| m.as_str().trim())
                    .filter(|s| !s.is_empty()),
                embed: !caps[1].is_empty(),
                start: raw.start(),
                end: raw.end(),
                line,
                standalone: body[starts[line - 1]..line_end].trim() == raw.as_str(),
            })
        })
        .collect();
    (links, markdown_links)
}

/// One Markdown parse with wiki candidates masked: CommonMark links (when
/// `markdown`) and the sorted code/HTML/link byte ranges of `body`.
fn boundaries(
    body: &str,
    candidates: &[regex::Captures<'_>],
    markdown: bool,
) -> (Vec<MarkdownLink>, Vec<(usize, usize)>) {
    let mut markdown_links = Vec::new();

    // The contents of a wiki link are literal, not inline HTML/Markdown. Mask
    // them in the boundary pass, preserving byte offsets and backtick runs.
    let mut masked = body.as_bytes().to_vec();
    for caps in candidates {
        let raw = caps.get(0).unwrap();
        for byte in &mut masked[raw.range()] {
            if *byte != b'`' {
                *byte = b'x';
            }
        }
    }
    let mut starts = vec![0];
    starts.extend(body.match_indices('\n').map(|(offset, _)| offset + 1));
    let arena = Arena::new();
    let doc = parse_document(
        &arena,
        std::str::from_utf8(&masked).unwrap(),
        &markdown_options(),
    );
    let mut excluded = Vec::new();
    for node in doc.descendants() {
        let data = node.data.borrow();
        if markdown {
            if let NodeValue::Link(link) | NodeValue::Image(link) = &data.value {
                markdown_links.push(MarkdownLink {
                    url: link.url.clone(),
                    line: data.sourcepos.start.line,
                    image: matches!(data.value, NodeValue::Image(_)),
                });
            }
        }
        let block = matches!(
            data.value,
            NodeValue::CodeBlock(_) | NodeValue::HtmlBlock(_)
        );
        if block
            || matches!(
                data.value,
                NodeValue::Code(_)
                    | NodeValue::HtmlInline(_)
                    | NodeValue::Link(_)
                    | NodeValue::Image(_)
            )
        {
            let pos = data.sourcepos;
            if let (Some(&first), Some(&last)) = (
                starts.get(pos.start.line.saturating_sub(1)),
                starts.get(pos.end.line.saturating_sub(1)),
            ) {
                if block {
                    excluded.push((
                        first,
                        starts.get(pos.end.line).copied().unwrap_or(body.len()),
                    ));
                } else if pos.start.column != 0 {
                    let start = first + pos.start.column - 1;
                    let end = last + pos.end.column;
                    if start < end {
                        excluded.push((start, end));
                    }
                }
            }
        }
    }
    excluded.sort_unstable();
    (markdown_links, excluded)
}

pub(crate) fn normalize_newlines(input: &str) -> Cow<'_, str> {
    if input.contains('\r') {
        input.replace("\r\n", "\n").replace('\r', "\n").into()
    } else {
        input.into()
    }
}

pub(crate) struct NoteCatalog {
    paths: Vec<String>,
    exact: HashMap<String, usize>,
    folded: HashMap<String, usize>,
    names: HashMap<String, usize>,
}

pub(crate) fn markdown_path(target: &str) -> Result<String, &'static str> {
    if target.to_ascii_lowercase().ends_with(".md") {
        normalize_public_note(target)
    } else {
        // Validate the stem before appending an extension (e.g. "." / "..").
        if target.is_empty() || target.ends_with(['.', '/', '\\', ' ']) {
            return Err("invalid_link_target");
        }
        normalize_public_note(&format!("{target}.md"))
    }
}

impl NoteCatalog {
    pub fn build(root: &Path) -> Result<Self, &'static str> {
        let paths = list_notes(root)
            .map_err(|_| "vault_unavailable")?
            .into_iter()
            .map(|meta| meta.relative_path)
            .collect();
        Ok(Self::from_sorted_paths(paths))
    }

    /// Paths use the public note listing order for case-folded and basename ties.
    pub(crate) fn from_sorted_paths(paths: Vec<String>) -> Self {
        let mut catalog = Self {
            paths,
            exact: HashMap::new(),
            folded: HashMap::new(),
            names: HashMap::new(),
        };
        for (i, path) in catalog.paths.iter().enumerate() {
            catalog.exact.insert(path.clone(), i);
            catalog.folded.entry(path.to_lowercase()).or_insert(i);
            let name = path.rsplit('/').next().unwrap();
            catalog.names.entry(name.to_lowercase()).or_insert(i);
        }
        catalog
    }

    pub fn path(&self, relative: &str) -> Option<&str> {
        self.exact
            .get(relative)
            .or_else(|| self.folded.get(&relative.to_lowercase()))
            .map(|&i| self.paths[i].as_str())
    }

    pub(crate) fn paths(&self) -> &[String] {
        &self.paths
    }

    /// Explicit paths are vault-relative, except `./` which is source-relative.
    /// Bare names prefer a sibling, then the root, then the first sorted basename.
    /// Fragments resolve to their note (including the current note for `[[#…]]`).
    pub fn resolve(&self, source: &str, target: &str) -> Result<Option<&str>, &'static str> {
        let (name, _) = split_fragment(target);
        if name.is_empty() {
            return Ok(self.path(source));
        }
        let normalized = name.replace('\\', "/");
        let path = markdown_path(&normalized)?;
        Ok(self.lookup(source, &normalized, &path))
    }

    /// Same rules as [`Self::resolve`] for a non-note file (attachment) name.
    pub(crate) fn resolve_file(&self, source: &str, name: &str) -> Option<&str> {
        let normalized = name.replace('\\', "/");
        let path = normalized.strip_prefix("./").unwrap_or(&normalized);
        if path.is_empty() {
            return None;
        }
        self.lookup(source, &normalized, path)
    }

    fn lookup(&self, source: &str, normalized: &str, path: &str) -> Option<&str> {
        let source_dir = source.rsplit_once('/').map_or("", |(dir, _)| dir);
        let sibling = |path: &str| {
            if source_dir.is_empty() {
                self.path(path)
            } else {
                self.path(&format!("{source_dir}/{path}"))
            }
        };
        if normalized.starts_with("./") {
            return sibling(path);
        }
        if path.contains('/') {
            return self.path(path);
        }
        sibling(path).or_else(|| self.path(path)).or_else(|| {
            self.names
                .get(&path.to_lowercase())
                .map(|&i| self.paths[i].as_str())
        })
    }

    /// A Markdown link destination is a percent-encoded path relative to the
    /// source note's folder. No basename fallback: only that exact note counts.
    /// Schemes (`http:`, `file:`, `C:`…), absolute paths, anchors only,
    /// non-`.md` attachments and paths escaping the vault resolve to `None`.
    pub fn resolve_markdown(&self, source: &str, url: &str) -> Option<&str> {
        let path = markdown_relative(source, url)?;
        if !is_public_note_name(&path) {
            return None;
        }
        self.path(&normalize_public_note(&path).ok()?)
    }

    /// One edge per resolved occurrence, including repeated links and self-links.
    pub(crate) fn resolved_links<'catalog: 'body, 'body>(
        &'catalog self,
        source: &'body str,
        body: &'body str,
    ) -> impl Iterator<Item = ResolvedNoteLink<'catalog, 'body>> + 'body {
        let (wiki, markdown) = scan_links(body, true);
        wiki.into_iter()
            .filter_map(move |link| {
                if link.is_image() || link.is_diagram() {
                    return None;
                }
                Some(ResolvedNoteLink {
                    target: self.resolve(source, link.target).ok()??,
                    line: link.line,
                    alias: link.alias,
                })
            })
            .chain(markdown.into_iter().filter_map(move |link| {
                if link.image {
                    return None;
                }
                Some(ResolvedNoteLink {
                    target: self.resolve_markdown(source, &link.url)?,
                    line: link.line,
                    alias: None,
                })
            }))
    }
}

pub(crate) struct ResolvedNoteLink<'catalog, 'body> {
    pub target: &'catalog str,
    line: usize,
    alias: Option<&'body str>,
}

/// Notes plus linkable files (attachments and native diagrams), resolved like
/// the renderer follows them: native diagram links by exact vault path, else
/// `[[X.excalidraw]]` → note `X.excalidraw.md`; attachments with the note rules
/// (sibling, root, basename); Markdown destinations source-relative only.
pub(crate) struct LinkTargets {
    pub notes: NoteCatalog,
    pub files: NoteCatalog,
}

impl LinkTargets {
    /// `paths` in the public listing order (notes and files mixed).
    pub(crate) fn from_sorted_paths(paths: Vec<String>) -> Self {
        let (notes, files): (Vec<String>, Vec<String>) = paths
            .into_iter()
            .partition(|path| is_public_note_name(path));
        Self {
            notes: NoteCatalog::from_sorted_paths(notes),
            files: NoteCatalog::from_sorted_paths(files),
        }
    }

    pub(crate) fn build(root: &Path) -> Result<Self, &'static str> {
        let paths = list_linkable_files(root)
            .map_err(|_| "vault_unavailable")?
            .into_iter()
            .map(|meta| meta.relative_path)
            .collect();
        Ok(Self::from_sorted_paths(paths))
    }

    fn resolve_wiki(&self, source: &str, link: &Link) -> Option<&str> {
        let (name, _) = split_fragment(link.target);
        if name.is_empty() {
            return self.notes.path(source);
        }
        let normalized = name.replace('\\', "/");
        if link.is_diagram() {
            if let Some(path) = self.files.path(&normalized) {
                return Some(path);
            }
            if !normalized.to_ascii_lowercase().ends_with(".excalidraw") {
                return None;
            }
            return self
                .notes
                .resolve(source, &format!("{name}.md"))
                .ok()
                .flatten();
        }
        if attachment_mime(&normalized).is_some() {
            if let Some(path) = self.files.resolve_file(source, name) {
                return Some(path);
            }
        }
        if link.is_image() {
            return None;
        }
        self.notes.resolve(source, link.target).ok().flatten()
    }

    fn resolve_markdown(&self, source: &str, link: &MarkdownLink) -> Option<&str> {
        let path = markdown_relative(source, &link.url)?;
        if is_public_note_name(&path) {
            if link.image {
                return None;
            }
            return self.notes.path(&normalize_public_note(&path).ok()?);
        }
        self.files.path(&path)
    }

    /// Every resolved occurrence (notes, attachments and diagrams), in source order per kind.
    pub(crate) fn resolved<'catalog: 'body, 'body>(
        &'catalog self,
        source: &'body str,
        body: &'body str,
    ) -> impl Iterator<Item = ResolvedNoteLink<'catalog, 'body>> + 'body {
        let (wiki, markdown) = scan_links(body, true);
        wiki.into_iter()
            .filter_map(move |link| {
                Some(ResolvedNoteLink {
                    target: self.resolve_wiki(source, &link)?,
                    line: link.line,
                    alias: link.alias,
                })
            })
            .chain(markdown.into_iter().filter_map(move |link| {
                Some(ResolvedNoteLink {
                    target: self.resolve_markdown(source, &link)?,
                    line: link.line,
                    alias: None,
                })
            }))
    }
}

/// Vault path of a source-relative, percent-encoded Markdown destination,
/// without checking that it exists. External URLs, schemes, absolute paths,
/// anchors only, `.`/`..` leaves and paths escaping the vault give `None`.
pub(crate) fn markdown_relative(source: &str, url: &str) -> Option<String> {
    static SCHEME: OnceLock<Regex> = OnceLock::new();
    let scheme = SCHEME.get_or_init(|| Regex::new(r"^[A-Za-z][A-Za-z0-9+.\-]*:").unwrap());
    // Split the fragment before decoding so `%23` stays part of the name.
    let raw = url.split_once('#').map_or(url, |(path, _)| path);
    if raw.is_empty() || scheme.is_match(raw) {
        return None;
    }
    let decoded = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .ok()?
        .replace('\\', "/");
    if decoded.starts_with('/') || matches!(decoded.rsplit('/').next(), Some("" | "." | "..")) {
        return None;
    }
    let mut parts: Vec<&str> = source.split('/').collect();
    parts.pop();
    for part in decoded.split('/') {
        match part {
            "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

pub(crate) fn split_fragment(target: &str) -> (&str, Option<&str>) {
    target
        .split_once('#')
        .map_or((target, None), |(name, fragment)| {
            (name.trim_end(), Some(fragment))
        })
}

/// `target` is an explicit public path like the one returned by `list_notes`,
/// or an attachment / native diagram path (`Images/a.png`, `Plans/x.drawio`).
pub fn backlinks(root: &Path, target: &str) -> Result<Vec<Backlink>, &'static str> {
    let normalized = target.replace('\\', "/");
    let file_like = !normalized.to_ascii_lowercase().ends_with(".md")
        && (attachment_mime(&normalized).is_some() || is_native_diagram_name(&normalized))
        && is_safe_relative(&normalized)
        && normalized.split('/').all(is_public_component);
    let targets;
    let target: String = if file_like {
        targets = LinkTargets::build(root)?;
        match targets.files.path(&normalized) {
            Some(path) => path.to_owned(),
            // `[[X.excalidraw]]` may name the Obsidian note `X.excalidraw.md`.
            None if is_native_diagram_name(&normalized) => {
                return backlinks(root, &format!("{normalized}.md"));
            }
            None => return Err("note_not_found"),
        }
    } else {
        let requested = markdown_path(target)?;
        // Detect forbidden entries even when list_notes deliberately omitted them.
        public_note_path(root, &requested)?;
        targets = LinkTargets::build(root)?;
        let found = targets.notes.path(&requested).ok_or("note_not_found")?;
        if public_note_path(root, found)?.is_none() {
            return Err("note_not_found");
        }
        found.to_owned()
    };
    let target = target.as_str();
    let mut results = Vec::new();
    for source in targets.notes.paths() {
        let Ok(Some(note)) = read_public_note(root, source, MAX_NOTE_BYTES) else {
            continue;
        };
        let text = normalize_newlines(&note.content);
        let body = strip_frontmatter(&text);
        let skipped_lines = text.as_bytes()[..text.len() - body.len()]
            .iter()
            .filter(|&&byte| byte == b'\n')
            .count();
        let start = results.len();
        results.extend(
            targets
                .resolved(source, body)
                .filter(|link| link.target == target)
                .map(|link| Backlink {
                    source: source.clone(),
                    line: skipped_lines + link.line,
                    alias: link.alias.map(str::to_owned),
                }),
        );
        results[start..].sort_by_key(|backlink| backlink.line);
    }
    Ok(results)
}

/// Path segments of a rewritten Markdown link destination.
const URL_SEGMENT: &percent_encoding::AsciiSet = &percent_encoding::CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'%')
    .add(b'(')
    .add(b')')
    .add(b'<')
    .add(b'>')
    .add(b'?')
    .add(b'[')
    .add(b']')
    .add(b'`');

/// Percent-encoded path from the folder of `source` to `target`.
fn relative_url(source: &str, target: &str) -> String {
    let from: Vec<&str> = source.split('/').collect();
    let from = &from[..from.len() - 1];
    let to: Vec<&str> = target.split('/').collect();
    let common = from
        .iter()
        .zip(&to[..to.len() - 1])
        .take_while(|(a, b)| a == b)
        .count();
    let mut parts = vec!["..".to_owned(); from.len() - common];
    parts.extend(
        to[common..]
            .iter()
            .map(|part| percent_encoding::utf8_percent_encode(part, URL_SEGMENT).to_string()),
    );
    parts.join("/")
}

/// The shortest wiki target in the original style (bare name, `./` or vault
/// path; with or without `.md`) that resolves to `new` from `source`.
pub(crate) fn wiki_target(
    after: &NoteCatalog,
    source: &str,
    original: &str,
    new: &str,
) -> Option<String> {
    target_candidates(
        source,
        original,
        new,
        original.to_ascii_lowercase().ends_with(".md"),
    )
    .into_iter()
    .find(|candidate| after.resolve(source, candidate).ok().flatten() == Some(new))
}

/// Same as [`wiki_target`] for an attachment (the extension is always kept).
fn file_target(after: &NoteCatalog, source: &str, original: &str, new: &str) -> Option<String> {
    target_candidates(source, original, new, true)
        .into_iter()
        .find(|candidate| after.resolve_file(source, candidate) == Some(new))
}

fn target_candidates(source: &str, original: &str, new: &str, keep_md: bool) -> Vec<String> {
    let original = original.replace('\\', "/");
    let style = |path: &str| {
        if keep_md {
            path.to_owned()
        } else {
            path.strip_suffix(".md").unwrap_or(path).to_owned()
        }
    };
    let mut candidates = Vec::new();
    if original.starts_with("./") {
        let dir = source.rsplit_once('/').map_or("", |(dir, _)| dir);
        let relative = if dir.is_empty() {
            Some(new)
        } else {
            new.strip_prefix(dir)
                .and_then(|rest| rest.strip_prefix('/'))
        };
        if let Some(relative) = relative {
            candidates.push(format!("./{}", style(relative)));
        }
    } else if !original.contains('/') {
        candidates.push(style(new.rsplit('/').next().unwrap_or(new)));
    }
    candidates.push(style(new));
    candidates
}

/// Rewrites the links of a note (`source_old` before the move, `source_new`
/// after) that pointed to `old` so they point to `new`, like Obsidian: wiki
/// links and embeds keep their `#fragment`, alias and naming style; relative
/// Markdown links get a new source-relative destination. Code, frontmatter,
/// escaped links and same-note `[[#heading]]` links are left untouched.
/// Returns `None` when nothing changes.
pub(crate) fn rewrite_links(
    before: &NoteCatalog,
    after: &NoteCatalog,
    (source_old, source_new): (&str, &str),
    (old, new): (&str, &str),
    content: &str,
) -> Option<String> {
    rewrite_targets(
        before,
        after,
        (source_old, source_new),
        (old, new),
        content,
        false,
    )
}

/// [`rewrite_links`] for an attachment renamed from `old` to `new`: wiki links,
/// embeds (`![[image.png]]`) and Markdown links or images pointing to that file.
/// `before`/`after` list attachment paths; `source` is the unchanged note.
pub(crate) fn rewrite_file_links(
    before: &NoteCatalog,
    after: &NoteCatalog,
    source: &str,
    (old, new): (&str, &str),
    content: &str,
) -> Option<String> {
    rewrite_targets(before, after, (source, source), (old, new), content, true)
}

fn rewrite_targets(
    before: &NoteCatalog,
    after: &NoteCatalog,
    (source_old, source_new): (&str, &str),
    (old, new): (&str, &str),
    content: &str,
    file: bool,
) -> Option<String> {
    let body = strip_frontmatter(content);
    let offset = content.len() - body.len();
    let (wiki, markdown) = scan_links(body, true);
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for link in wiki {
        let name = split_fragment(link.target).0;
        if name.is_empty() || (!file && (link.is_image() || link.is_diagram())) {
            continue;
        }
        // The renderer opens diagram links by exact vault path (no basename search).
        let diagram = file && link.is_diagram();
        let resolved = if diagram {
            before.path(&name.replace('\\', "/"))
        } else if file {
            before.resolve_file(source_old, name)
        } else {
            before.resolve(source_old, link.target).ok().flatten()
        };
        if resolved != Some(old) {
            continue;
        }
        let raw = &body[link.start..link.end];
        let inner = &raw[if link.embed { 3 } else { 2 }..raw.len() - 2];
        let (target, rest) = inner.split_at(inner.find('|').unwrap_or(inner.len()));
        let (name, fragment) = target.split_at(target.find('#').unwrap_or(target.len()));
        let replacement = if diagram {
            Some(new.to_owned())
        } else if file {
            file_target(after, source_new, name.trim(), new)
        } else {
            wiki_target(after, source_new, name.trim(), new)
        };
        let Some(replacement) = replacement else {
            continue;
        };
        let bang = if link.embed { "!" } else { "" };
        edits.push((
            offset + link.start,
            offset + link.end,
            format!("{bang}[[{replacement}{fragment}{rest}]]"),
        ));
    }
    let mut starts = vec![0];
    starts.extend(body.match_indices('\n').map(|(offset, _)| offset + 1));
    let mut used = std::collections::HashSet::new();
    for link in markdown {
        let resolved = if file {
            markdown_relative(source_old, &link.url).and_then(|path| before.path(&path))
        } else if link.image {
            None
        } else {
            before.resolve_markdown(source_old, &link.url)
        };
        if resolved != Some(old) {
            continue;
        }
        let (path, fragment) = link
            .url
            .split_once('#')
            .map_or((link.url.as_str(), None), |(path, fragment)| {
                (path, Some(fragment))
            });
        let mut url = relative_url(source_new, new);
        if path.starts_with("./") && !url.starts_with("../") {
            url = format!("./{url}");
        }
        if let Some(fragment) = fragment {
            url = format!("{url}#{fragment}");
        }
        let line_start = starts.get(link.line - 1).copied().unwrap_or(body.len());
        let line_end = starts.get(link.line).copied().unwrap_or(body.len());
        let line = &body[line_start..line_end];
        // The parser gives only the line: find the matching unused `](url`.
        let found = [format!("](<{}>", link.url), format!("]({}", link.url)]
            .into_iter()
            .enumerate()
            .find_map(|(bracketed, needle)| {
                line.match_indices(&needle).find_map(|(at, _)| {
                    let start = line_start + at + 2;
                    let end = start + needle.len() - 2;
                    let next = body[end..].chars().next();
                    let closed = bracketed == 0 || matches!(next, Some(')' | ' ' | '\t'));
                    (closed && !used.contains(&start)).then_some((start, end, bracketed == 0))
                })
            });
        if let Some((start, end, bracketed)) = found {
            used.insert(start);
            let text = if bracketed { format!("<{url}>") } else { url };
            edits.push((offset + start, offset + end, text));
        }
    }
    if edits.is_empty() {
        return None;
    }
    edits.sort_unstable_by_key(|edit| std::cmp::Reverse(edit.0));
    let mut output = content.to_owned();
    for (start, end, text) in edits {
        output.replace_range(start..end, &text);
    }
    (output != content).then_some(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn backlinks_share_resolution_and_keep_original_line_numbers() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        fs::create_dir(root.join("Work")).unwrap();
        fs::create_dir(root.join(".obsidian")).unwrap();
        for path in ["Note.md", "Work/Note.md", "Orphan.md", "Temp.tmp.md"] {
            fs::write(root.join(path), "").unwrap();
        }
        fs::write(root.join(".obsidian/Hidden.md"), "[[Note]]").unwrap();
        fs::write(
            root.join("External.md"),
            "[[Note#Heading]] and `[[Note]]`\n",
        )
        .unwrap();
        fs::write(
            root.join("Work/Source.md"),
            concat!(
                "\u{feff}---\r\ntitle: '[[Note]]'\r\n---\r\n",
                "[[Note|with alias]] and ![[./Note#Heading]]\r\n",
                "> ~~~markdown\r\n> [[Note]]\r\n> ~~~\r\n",
                "before ``inline\r\n[[Note]]`` after\r\n\r\n",
                "    [[Note]]\r\n",
                "\\[[Note]] [[../Note]] [[/Note]] [[.obsidian/Hidden]]\r\n",
                "[[Work/Note]]\r\n"
            ),
        )
        .unwrap();
        let work = backlinks(root, "Work\\Note.md").unwrap();
        assert_eq!(
            work.iter()
                .map(|b| (b.source.as_str(), b.line, b.alias.as_deref()))
                .collect::<Vec<_>>(),
            [
                ("Work/Source.md", 4, Some("with alias")),
                ("Work/Source.md", 4, None),
                ("Work/Source.md", 13, None)
            ]
        );
        assert_eq!(backlinks(root, "Note.md").unwrap()[0].source, "External.md");
        assert_eq!(backlinks(root, "Orphan.md"), Ok(vec![]));
        assert_eq!(backlinks(root, "Unknown/Sub.md"), Err("note_not_found"));
        for path in [
            "../Note.md",
            "/Note.md",
            "C:/Note",
            ".obsidian/Hidden.md",
            "Temp.tmp.md",
        ] {
            assert_eq!(backlinks(root, path), Err("invalid_link_target"), "{path}");
        }
    }

    fn lines(links: &[Backlink]) -> Vec<(&str, usize, Option<&str>)> {
        links
            .iter()
            .map(|b| (b.source.as_str(), b.line, b.alias.as_deref()))
            .collect()
    }

    #[test]
    fn backlinks_reach_diagrams_attachments_and_excalidraw_notes() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Plans")).unwrap();
        for path in [
            "Plans/Net.drawio",
            "Plans/C.drawio.svg",
            "Sketch.excalidraw.md",
            "Plans/Other.md",
        ] {
            fs::write(root.join(path), "").unwrap();
        }
        fs::write(
            root.join("Uses.md"),
            "---\na: 1\n---\n![[Plans/Net.drawio]]\n[[Plans/Net.drawio|alias]] [[Net.drawio]]\n![[C.drawio.svg]] `![[C.drawio.svg]]`\n[[Sketch.excalidraw]]\n",
        )
        .unwrap();
        fs::write(
            root.join("Plans/Other.md"),
            "![svg](C.drawio.svg) [md](Net.drawio)",
        )
        .unwrap();
        assert_eq!(
            lines(&backlinks(root, "Plans/Net.drawio").unwrap()),
            [
                ("Plans/Other.md", 1, None),
                ("Uses.md", 4, None),
                ("Uses.md", 5, Some("alias"))
            ]
        );
        assert_eq!(
            lines(&backlinks(root, "Plans\\C.drawio.svg").unwrap()),
            [("Plans/Other.md", 1, None), ("Uses.md", 6, None)]
        );
        // Obsidian names `X.excalidraw.md` without `.md`; both spellings resolve.
        assert_eq!(
            lines(&backlinks(root, "Sketch.excalidraw.md").unwrap()),
            [("Uses.md", 7, None)]
        );
        assert_eq!(
            lines(&backlinks(root, "Sketch.excalidraw").unwrap()),
            [("Uses.md", 7, None)]
        );
        assert_eq!(backlinks(root, "Plans/Gone.drawio"), Err("note_not_found"));
        for path in [
            "../Plans/Net.drawio",
            "/Plans/Net.drawio",
            "C:/Net.drawio",
            ".hidden/x.drawio",
        ] {
            assert!(backlinks(root, path).is_err(), "{path}");
        }
    }

    #[test]
    fn markdown_links_count_as_source_relative_backlinks() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        for folder in ["A", "B", ".obsidian"] {
            fs::create_dir(root.join(folder)).unwrap();
        }
        for path in ["Target note.md", "A/Same.md", "B/Same.md", "pic.png"] {
            fs::write(root.join(path), "").unwrap();
        }
        fs::write(root.join(".obsidian/Hidden.md"), "[x](../Target%20note.md)").unwrap();
        fs::write(root.join("B/Source.md"), "[s](Same.md)\n").unwrap();
        fs::write(
            root.join("Root.md"),
            "[r](./Target%20note.md) [dup](Target%20note.md#a%20b) [[Target note]]\n",
        )
        .unwrap();
        fs::write(
            root.join("A/Source.md"),
            concat!(
                "---\r\nlink: \"[x](../Target%20note.md)\"\r\n---\r\n",
                "[plain](../Target%20note.md#section)\r\n",
                "[[Target note]] and [usage][r]\r\n",
                "[same](Same.md) [other](../B/Same.md)\r\n",
                "`[code](../Target%20note.md)`\r\n",
                "<a href=\"../Target%20note.md\">html</a>\r\n",
                "![img](../Target%20note.md)\r\n",
                "[http](http://x/Target%20note.md) [file](file:///Target%20note.md) ",
                "[abs](/Target%20note.md) [unc](//x/Target%20note.md) [anchor](#Target) ",
                "[png](../pic.png) [missing](Target%20note.md) [escape](../../Target%20note.md) ",
                "[drive](C:/Target%20note.md) [slash](%2FTarget%20note.md) [hidden](../.obsidian/Hidden.md)\r\n",
                "\r\n",
                "- item\r\n",
                "  continued [list](<../Target note.md>)\r\n",
                "\r\n",
                "> quote [q](./../Target%20note.md)\r\n",
                "\r\n",
                "```\r\n[fenced](../Target%20note.md)\r\n```\r\n",
                "\r\n",
                "[r]: ../Target%20note.md\r\n",
            ),
        )
        .unwrap();

        assert_eq!(
            lines(&backlinks(root, "Target note.md").unwrap()),
            [
                ("A/Source.md", 4, None),
                ("A/Source.md", 5, None),
                ("A/Source.md", 5, None),
                ("A/Source.md", 13, None),
                ("A/Source.md", 15, None),
                ("Root.md", 1, None),
                ("Root.md", 1, None),
                ("Root.md", 1, None),
            ]
        );
        // Same basename in two folders: only the path-relative note matches.
        assert_eq!(
            lines(&backlinks(root, "A/Same.md").unwrap()),
            [("A/Source.md", 6, None)]
        );
        assert_eq!(
            lines(&backlinks(root, "B/Same.md").unwrap()),
            [("A/Source.md", 6, None), ("B/Source.md", 1, None)]
        );

        let catalog = NoteCatalog::build(root).unwrap();
        let resolve = |url| catalog.resolve_markdown("A/Source.md", url);
        assert_eq!(resolve("../Target%20note.md#x%20y"), Some("Target note.md"));
        assert_eq!(resolve("./../A/./Same.md"), Some("A/Same.md"));
        for url in [
            "",
            "#Target",
            "Same",
            "../pic.png",
            "../Target%2520note.md",
            "../Target%20note.md%23x",
            "A//Same.md",
            "mailto:Same.md",
            "\\Target%20note.md",
            "..\\..\\Target%20note.md",
            "../.obsidian/Hidden.md",
        ] {
            assert_eq!(resolve(url), None, "{url}");
        }
        assert_eq!(resolve("..\\B\\Same.md"), Some("B/Same.md"));
    }

    /// `cargo test --release --lib backlinks_latency -- --ignored --nocapture`
    #[test]
    #[ignore = "latency measurement"]
    fn backlinks_latency_on_a_generated_vault() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let notes = 2000;
        for folder in 0..20 {
            fs::create_dir(root.join(format!("F{folder:02}"))).unwrap();
        }
        let filler = "Lorem ipsum *dolor* sit amet, `code` and **bold** text.\n".repeat(40);
        for i in 0..notes {
            let path = format!("F{:02}/Note {i}.md", i % 20);
            let content = format!(
                "---\ntags: [bench]\n---\n# Note {i}\n\n[[Note {}]] [md](../F{:02}/Note%20{}.md#h)\n\n{filler}\n[ref][r]\n\n[r]: ../Target.md\n",
                (i + 1) % notes,
                (i + 7) % 20,
                (i + 7) % notes,
            );
            fs::write(root.join(path), content).unwrap();
        }
        fs::write(root.join("Target.md"), "# Target\n").unwrap();
        for run in 0..3 {
            let started = std::time::Instant::now();
            let found = backlinks(root, "Target.md").unwrap();
            println!(
                "run {run}: {notes} notes, {} backlinks in {:?}",
                found.len(),
                started.elapsed()
            );
            assert_eq!(found.len(), notes);
        }
        // Breakdown: catalog + guarded reads, then wiki-only vs wiki+Markdown scan.
        let started = std::time::Instant::now();
        let catalog = NoteCatalog::build(root).unwrap();
        let bodies: Vec<_> = catalog
            .paths
            .iter()
            .filter_map(|p| read_public_note(root, p, MAX_NOTE_BYTES).ok().flatten())
            .map(|note| note.content)
            .collect();
        let io = started.elapsed();
        let started = std::time::Instant::now();
        let wiki: usize = bodies.iter().map(|b| scan_links(b, false).0.len()).sum();
        let wiki_only = started.elapsed();
        let started = std::time::Instant::now();
        let both: usize = bodies.iter().map(|b| scan_links(b, true).1.len()).sum();
        println!(
            "catalog+reads {io:?}; wiki-only scan {wiki_only:?} ({wiki}); wiki+markdown scan {:?} ({both})",
            started.elapsed()
        );
    }

    #[test]
    fn basename_ties_have_a_stable_fallback() {
        let root = tempfile::tempdir().unwrap();
        for folder in ["Two", "One"] {
            fs::create_dir(root.path().join(folder)).unwrap();
            fs::write(root.path().join(folder).join("Note.MD"), "").unwrap();
        }
        let catalog = NoteCatalog::build(root.path()).unwrap();
        assert_eq!(
            catalog.resolve("Source.md", "NOTE"),
            Ok(Some("One/Note.MD"))
        );
        assert_eq!(
            catalog.resolve("Two/Source.md", "NOTE"),
            Ok(Some("Two/Note.MD"))
        );
        assert_eq!(catalog.resolve("Source.md", "./NOTE"), Ok(None));
    }

    #[cfg(windows)]
    #[test]
    fn public_links_support_long_descendants_of_a_short_windows_root() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let folder = "long".repeat(20);
        let deep = format!("{folder}/{folder}/{folder}");
        fs::create_dir_all(root.join(&deep)).unwrap();
        let target = format!("{deep}/Target.md");
        fs::write(root.join(&target), "# Long path").unwrap();
        fs::write(root.join("Source.md"), format!("![[{target}]]")).unwrap();
        let links = backlinks(root, &target).unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].source, "Source.md");
        let html = super::super::render::render_note_markdown(
            root,
            &format!("![[{target}]]"),
            "Source.md",
        )
        .unwrap();
        assert!(html.contains("<h1>Long path</h1>"), "{html}");
    }

    #[cfg(unix)]
    #[test]
    fn symlink_paths_are_not_public_even_when_their_target_is_inside_the_vault() {
        use std::os::unix::fs::symlink;
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Folder")).unwrap();
        fs::write(root.join("Folder/Note.md"), "private through alias").unwrap();
        symlink(root.join("Folder"), root.join("Alias")).unwrap();
        symlink(root.join("Folder/Note.md"), root.join("Alias.md")).unwrap();
        assert_eq!(backlinks(root, "Alias/Note.md"), Err("invalid_link_target"));
        assert_eq!(backlinks(root, "Alias.md"), Err("invalid_link_target"));
        let html = super::super::render::render_note_markdown(
            root,
            "![[Alias/Note]]\n![[Alias.md]]",
            "Source.md",
        )
        .unwrap();
        assert!(!html.contains("private through alias"));
        assert_eq!(html.matches("data-embed-error=\"missing\"").count(), 2);
    }
}

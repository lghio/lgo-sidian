use std::{collections::BTreeMap, fmt::Write as _, fs, io::Write as _, path::Path};

use comrak::{
    html::{format_node_default, ChildRendering},
    nodes::{AstNode, NodeValue},
    parse_document, Arena, Options,
};
use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};

use super::attachments::attachment_mime;
use super::links::{
    extract_links, markdown_relative, normalize_newlines, split_fragment, Link, NoteCatalog,
};
use super::note::read_public_note;
use super::vault::{
    is_public_note_name, list_searchable_files, normalize_public_note, public_note_path,
};

/// Encode les liens internes tout en gardant `.`, `-`, `_`, `/` lisibles.
const VAULT_ENCODE: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'.')
    .remove(b'-')
    .remove(b'_')
    .remove(b'/');

/// Supprime un éventuel frontmatter YAML en tête de note (`---` ... `---`).
pub fn strip_frontmatter(input: &str) -> &str {
    let body = input.strip_prefix('\u{feff}').unwrap_or(input);
    let mut lines = body.split_inclusive('\n');
    let Some(first) = lines.next() else {
        return body;
    };
    if first.trim_end_matches(['\r', '\n']) != "---" {
        return body;
    }
    let mut consumed = first.len();
    for line in lines {
        consumed += line.len();
        if line.trim_end_matches(['\r', '\n']) == "---" {
            return &body[consumed..];
        }
    }
    body
}

pub(crate) fn markdown_options() -> Options<'static> {
    let mut options = Options::default();
    options.extension.table = true;
    options.extension.tasklist = true;
    options.extension.strikethrough = true;
    options.extension.autolink = true;
    // Obsidian/MathJax `$…$` and `$$…$$`: escaped `<span data-math-style="…">`
    // rendered client-side by KaTeX (never inside code; `\$` stays literal).
    options.extension.math_dollars = true;
    options.parse.smart = false;
    options.render.unsafe_ = false;
    options
}

const EMBED_MARKER: &str = "<!--lgo-note-embed-->";
const MAX_EMBED_DEPTH: usize = 4;
const MAX_EMBEDS: usize = 24;
const MAX_EMBED_BYTES: usize = 1024 * 1024;
/// Internal image destinations produced by `render` (never fetched by the
/// browser: the frontend loads `data-vault-asset` through the attachment API).
const ASSET_SCHEME: &str = "vault-asset:";
const MISSING_SCHEME: &str = "vault-missing:";
const MAX_IMAGE_SIZE: u32 = 10_000;

comrak::create_formatter!(EmbedFormatter<BTreeMap<usize, String>>, {
    NodeValue::HtmlBlock(ref block) => |context, node, entering| {
        if entering && block.literal.trim() == EMBED_MARKER {
            let line = node.data.borrow().sourcepos.start.line;
            if let Some(html) = context.user.remove(&line) {
                context.write_all(html.as_bytes())?;
                return Ok(ChildRendering::HTML);
            }
        }
        // Only generated blocks at recorded positions bypass raw HTML filtering.
        return format_node_default(context, node, entering);
    },
    NodeValue::Image(ref image) => |context, node, entering| {
        if let Some(rest) = image.url.strip_prefix(ASSET_SCHEME) {
            if !entering {
                context.write_all(b"\" />")?;
                return Ok(ChildRendering::HTML);
            }
            let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
            context.write_all(b"<img class=\"vault-image\" data-vault-asset=\"")?;
            context.escape(percent_decode_str(path).decode_utf8_lossy().as_bytes())?;
            context.write_all(b"\"")?;
            if let Some((width, height)) = size_from_query(query) {
                write!(context, " width=\"{width}\"")?;
                if let Some(height) = height {
                    write!(context, " height=\"{height}\"")?;
                }
            }
            // Alt text: the children rendered as escaped plain text.
            context.write_all(b" loading=\"lazy\" decoding=\"async\" alt=\"")?;
            return Ok(ChildRendering::Plain);
        }
        if let Some(rest) = image.url.strip_prefix(MISSING_SCHEME) {
            if entering {
                let target = percent_decode_str(rest).decode_utf8_lossy().into_owned();
                context.write_all(b"<span class=\"vault-image-missing\" data-embed-error=\"missing-file\" data-embed-target=\"")?;
                context.escape(target.as_bytes())?;
                context.write_all(b"\">")?;
                context.escape(target.as_bytes())?;
                context.write_all(b"</span>")?;
            }
            return Ok(ChildRendering::Skip);
        }
        return format_node_default(context, node, entering);
    },
    // Only produced by `highlight_marks` (the `spoiler` extension stays disabled).
    NodeValue::SpoileredText => |context, entering| {
        context.write_all(if entering { b"<mark>" } else { b"</mark>" })?;
        return Ok(ChildRendering::HTML);
    },
});

/// Obsidian image size syntax: `300` (width) or `300x200` (width × height).
pub(crate) fn parse_image_size(text: &str) -> Option<(u32, Option<u32>)> {
    let number = |value: &str| {
        let value = value.trim();
        (!value.is_empty() && value.len() <= 5 && value.bytes().all(|b| b.is_ascii_digit()))
            .then(|| value.parse::<u32>().ok())
            .flatten()
            .filter(|n| (1..=MAX_IMAGE_SIZE).contains(n))
    };
    match text.trim().split_once(['x', 'X']) {
        Some((width, height)) => Some((number(width)?, Some(number(height)?))),
        None => Some((number(text)?, None)),
    }
}

/// `alt`, `300`, `300x200` or `alt|300` → (alt text, size).
fn image_alias(alias: Option<&str>) -> (Option<&str>, Option<(u32, Option<u32>)>) {
    let Some(alias) = alias else {
        return (None, None);
    };
    if let Some(size) = parse_image_size(alias) {
        return (None, Some(size));
    }
    if let Some((alt, last)) = alias.rsplit_once('|') {
        if let Some(size) = parse_image_size(last) {
            let alt = alt.trim();
            return ((!alt.is_empty()).then_some(alt), Some(size));
        }
    }
    (Some(alias), None)
}

fn size_query(size: Option<(u32, Option<u32>)>) -> String {
    match size {
        None => String::new(),
        Some((width, None)) => format!("?w={width}"),
        Some((width, Some(height))) => format!("?w={width}&h={height}"),
    }
}

fn size_from_query(query: &str) -> Option<(u32, Option<u32>)> {
    let value = |key: &str| {
        query
            .split('&')
            .find_map(|pair| pair.strip_prefix(key)?.strip_prefix('='))
    };
    let width = parse_image_size(value("w")?)?.0;
    let height = value("h").and_then(|h| parse_image_size(h)).map(|(h, _)| h);
    Some((width, height))
}

fn is_image_file(path: &str) -> bool {
    attachment_mime(path).is_some_and(|mime| mime.starts_with("image/"))
}

fn asset_url(path: &str, size: Option<(u32, Option<u32>)>) -> String {
    format!(
        "{ASSET_SCHEME}{}{}",
        utf8_percent_encode(path, VAULT_ENCODE),
        size_query(size)
    )
}

fn missing_url(target: &str) -> String {
    format!("{MISSING_SCHEME}{}", utf8_percent_encode(target, VAULT_ENCODE))
}

/// Markdown images `![alt](relative.png)` (and `![alt|300](…)`) use the same
/// attachment pipeline as `![[…]]`; external URLs are left to the CSP.
fn rewrite_markdown_images<'a>(doc: &'a AstNode<'a>, scope: &EmbedScope<'_>) {
    let source = scope.stack.last().unwrap();
    let images: Vec<_> = doc
        .descendants()
        .filter(|node| matches!(node.data.borrow().value, NodeValue::Image(_)))
        .collect();
    for node in images {
        let url = match &node.data.borrow().value {
            NodeValue::Image(image) => image.url.clone(),
            _ => continue,
        };
        let Some(path) = markdown_relative(source, &url) else {
            continue;
        };
        let lower = path.to_ascii_lowercase();
        if !is_image_file(&path) && !lower.ends_with(".svg") {
            continue;
        }
        let mut size = None;
        if let Some(last) = node.last_child() {
            if let NodeValue::Text(ref mut text) = last.data.borrow_mut().value {
                if let Some((alt, suffix)) = text.rsplit_once('|') {
                    if let Some(parsed) = parse_image_size(suffix) {
                        size = Some(parsed);
                        *text = alt.trim_end().to_owned();
                    }
                }
            }
        }
        let new_url = match scope.files.path(&path) {
            Some(found) => asset_url(found, size),
            None => missing_url(&path),
        };
        if let NodeValue::Image(ref mut image) = node.data.borrow_mut().value {
            image.url = new_url;
        }
    }
}

/// Split a text into plain pieces and `==` markers (runs of exactly two `=`).
fn split_marks(text: &str) -> Vec<(String, bool)> {
    let mut pieces: Vec<(String, bool)> = Vec::new();
    let mut plain = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '=' {
            plain.push(ch);
            continue;
        }
        let mut run = 1;
        while chars.peek() == Some(&'=') {
            chars.next();
            run += 1;
        }
        if run == 2 {
            if !plain.is_empty() {
                pieces.push((std::mem::take(&mut plain), false));
            }
            pieces.push(("==".to_owned(), true));
        } else {
            plain.extend(std::iter::repeat_n('=', run));
        }
    }
    if !plain.is_empty() {
        pieces.push((plain, false));
    }
    pieces
}

fn mark_edge(node: Option<&AstNode<'_>>, first: bool) -> bool {
    let Some(node) = node else { return false };
    match &node.data.borrow().value {
        NodeValue::Text(text) => {
            let ch = if first { text.chars().next() } else { text.chars().last() };
            ch.is_some_and(|ch| !ch.is_whitespace())
        }
        NodeValue::SoftBreak | NodeValue::LineBreak => false,
        _ => true,
    }
}

/// Obsidian `==highlight==` (comrak 0.39 has no such extension): pair `==` markers
/// among sibling inline nodes and wrap what lies between them in a `SpoileredText`
/// node, rendered as `<mark>`. Code spans and math keep their literal `==`.
fn highlight_marks<'a>(arena: &'a Arena<AstNode<'a>>, doc: &'a AstNode<'a>) {
    let parents: Vec<_> = doc
        .descendants()
        .filter(|node| !matches!(node.data.borrow().value, NodeValue::Image(_)))
        .filter(|node| {
            node.children().any(|child| {
                matches!(&child.data.borrow().value, NodeValue::Text(text) if text.contains("=="))
            })
        })
        .collect();
    for parent in parents {
        let mut markers = Vec::new();
        let children: Vec<_> = parent.children().collect();
        for child in children {
            let text = match &child.data.borrow().value {
                NodeValue::Text(text) if text.contains("==") => text.clone(),
                _ => continue,
            };
            for (piece, marker) in split_marks(&text) {
                let node: &'a AstNode<'a> = arena.alloc(NodeValue::Text(piece).into());
                child.insert_before(node);
                if marker {
                    markers.push(node);
                }
            }
            child.detach();
        }
        let mut index = 0;
        while index < markers.len() {
            let open = markers[index];
            if !mark_edge(open.next_sibling(), true) {
                index += 1;
                continue;
            }
            let Some(end) = (index + 1..markers.len())
                .find(|&end| mark_edge(markers[end].previous_sibling(), false))
            else {
                break;
            };
            let close = markers[end];
            let mark: &'a AstNode<'a> = arena.alloc(NodeValue::SpoileredText.into());
            open.insert_before(mark);
            while let Some(node) = open.next_sibling() {
                if node.same_node(close) {
                    break;
                }
                mark.append(node);
            }
            open.detach();
            close.detach();
            index = end + 1;
        }
    }
}

fn markdown_literal(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for ch in text.chars() {
        if ch.is_ascii_punctuation() {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

fn html_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn append_link(out: &mut String, link: &Link, resolved: Option<&str>) {
    let label = markdown_literal(link.alias.unwrap_or(link.target));
    let target = if let Some(path) = resolved {
        match split_fragment(link.target).1 {
            Some(fragment) => format!("{path}#{fragment}"),
            None => path.to_owned(),
        }
    } else {
        link.target.to_owned()
    };
    let scheme = if link.is_diagram() {
        "vault-diagram"
    } else {
        "vault-note"
    };
    let _ = write!(
        out,
        "[{label}]({scheme}:{})",
        utf8_percent_encode(&target, VAULT_ENCODE)
    );
}

/// `resolved`: `None` when unscoped (no vault), `Some(None)` when not found.
fn append_image(out: &mut String, link: &Link, resolved: Option<Option<&str>>) {
    let (name, _) = split_fragment(link.target);
    let (alt, size) = image_alias(link.alias);
    let alt = alt.unwrap_or_else(|| name.rsplit(['/', '\\']).next().unwrap_or(name));
    let url = match resolved {
        Some(Some(path)) => asset_url(path, size),
        Some(None) => missing_url(name),
        None => asset_url(name, size),
    };
    let _ = write!(out, "![{}]({url})", markdown_literal(alt));
}

struct EmbedScope<'a> {
    root: &'a Path,
    catalog: NoteCatalog,
    /// Image attachments only, resolved with the same rules as note links.
    files: NoteCatalog,
    stack: Vec<String>,
    remaining: usize,
    bytes: usize,
}

impl EmbedScope<'_> {
    fn resolve(&self, link: &Link) -> Result<Option<&str>, &'static str> {
        self.catalog
            .resolve(self.stack.last().unwrap(), link.target)
            .map_err(|_| "invalid")
    }

    fn resolve_image(&self, link: &Link) -> Option<&str> {
        let (name, _) = split_fragment(link.target);
        self.files.resolve_file(self.stack.last().unwrap(), name)
    }

    /// Obsidian links Excalidraw plugin notes without `.md`: `[[X.excalidraw]]`
    /// means `X.excalidraw.md` unless a native `X.excalidraw` file exists.
    fn excalidraw_note(&self, link: &Link) -> Option<String> {
        let target = link.target;
        if !target.to_ascii_lowercase().ends_with(".excalidraw")
            || target.contains('#')
            || target.starts_with(['/', '\\'])
            || target.split(['/', '\\']).any(|part| part == "..")
        {
            return None;
        }
        let native = fs::symlink_metadata(self.root.join(target)).is_ok_and(|meta| meta.is_file());
        if native {
            return None;
        }
        let note = format!("{target}.md");
        self.catalog
            .resolve(self.stack.last().unwrap(), &note)
            .ok()
            .flatten()
            .map(str::to_owned)
    }

    fn embed(&mut self, link: &Link) -> Result<String, &'static str> {
        if self.remaining == 0 || self.bytes == 0 {
            return Err("depth");
        }
        self.remaining -= 1;
        let target = self.resolve(link)?.ok_or("missing")?.to_owned();
        if self.stack.contains(&target) {
            return Err("cycle");
        }
        if self.stack.len() > MAX_EMBED_DEPTH {
            return Err("depth");
        }
        let note = read_public_note(self.root, &target, self.bytes)
            .map_err(|error| match error {
                "note_limit" => "depth",
                _ => "invalid",
            })?
            .ok_or("missing")?;
        self.bytes -= note.content.len();
        let title = link.alias.unwrap_or_else(|| {
            Path::new(&target)
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or(&target)
        });
        self.stack.push(target.clone());
        let nested = render(&note.content, Some(self));
        self.stack.pop();
        Ok(format!(
            "<div class=\"note-embed\"><a href=\"vault-note:{}\">{}</a>\n{nested}</div>\n",
            utf8_percent_encode(&target, VAULT_ENCODE),
            html_text(title),
        ))
    }
}

fn render(content: &str, mut scope: Option<&mut EmbedScope<'_>>) -> String {
    let normalized = normalize_newlines(content);
    let body = strip_frontmatter(&normalized);
    let links = extract_links(body);
    let options = markdown_options();
    let mut embeds = BTreeMap::new();
    let mut processed = String::new();
    let mut end = 0;
    if !links.is_empty() {
        for link in links {
            processed.push_str(&body[end..link.start]);
            let raw = &body[link.start..link.end];
            let excalidraw_note = if link.is_diagram() {
                scope.as_deref().and_then(|scope| scope.excalidraw_note(&link))
            } else {
                None
            };
            if let Some(path) = excalidraw_note {
                let note_link = Link { target: &path, ..link };
                if link.embed && link.standalone {
                    let scope = scope.as_deref_mut().expect("resolved with a scope");
                    let html = scope.embed(&note_link).unwrap_or_else(|error| {
                        format!(
                            "<div class=\"note-embed\" data-embed-error=\"{error}\">{}</div>\n",
                            html_text(raw)
                        )
                    });
                    embeds.insert(link.line, html);
                    processed.push_str(EMBED_MARKER);
                } else if link.embed {
                    processed.push_str(&markdown_literal(raw));
                } else {
                    let label = Link { target: &path, alias: link.alias.or(Some(link.target)), ..link };
                    append_link(&mut processed, &label, Some(&path));
                }
            } else if link.is_diagram() {
                if link.embed && link.standalone {
                    embeds.insert(link.line, format!(
                        "<figure class=\"diagram-embed\"><a href=\"vault-diagram:{}\">{}</a></figure>\n",
                        utf8_percent_encode(link.target, VAULT_ENCODE),
                        html_text(link.alias.unwrap_or(link.target)),
                    ));
                    processed.push_str(EMBED_MARKER);
                } else if link.embed {
                    processed.push_str(&markdown_literal(raw));
                } else {
                    append_link(&mut processed, &link, None);
                }
            } else if link.embed && !link.is_image() {
                if !link.standalone {
                    processed.push_str(&markdown_literal(raw));
                } else if let Some(scope) = scope.as_deref_mut() {
                    let html = scope.embed(&link).unwrap_or_else(|error| {
                        format!(
                            "<div class=\"note-embed\" data-embed-error=\"{error}\">{}</div>\n",
                            html_text(raw)
                        )
                    });
                    embeds.insert(link.line, html);
                    // This CommonMark block can interrupt a paragraph; its source
                    // line still matches the original document, with no added lines.
                    processed.push_str(EMBED_MARKER);
                } else {
                    append_link(&mut processed, &link, None);
                }
            } else if link.is_image() {
                let resolved = scope.as_ref().map(|scope| scope.resolve_image(&link));
                append_image(&mut processed, &link, resolved);
            } else {
                let resolved = scope
                    .as_ref()
                    .and_then(|scope| scope.resolve(&link).ok().flatten());
                append_link(&mut processed, &link, resolved);
            }
            end = link.end;
        }
        processed.push_str(&body[end..]);
    }
    let input = if end == 0 { body } else { &processed };
    let arena = Arena::new();
    let doc = parse_document(&arena, input, &options);
    highlight_marks(&arena, doc);
    if let Some(scope) = scope.as_deref() {
        rewrite_markdown_images(doc, scope);
    }
    let mut output = Vec::new();
    EmbedFormatter::format_document(doc, &options, &mut output, embeds)
        .expect("formatting Markdown into a Vec cannot fail");
    String::from_utf8(output).expect("Comrak output is UTF-8")
}

/// Unscoped Markdown. It never reads a vault or expands note embeds.
pub fn render_markdown(content: &str) -> String {
    render(content, None)
}

/// `source_path` identifies the note that contains the provided (possibly unsaved)
/// text. Never read the source from disk in place of the text from the editor.
pub fn render_note_markdown(
    root: &Path,
    content: &str,
    source_path: &str,
) -> Result<String, &'static str> {
    let source = normalize_public_note(source_path)?;
    public_note_path(root, &source)?;
    if !content.contains("[[") && !content.contains("![") {
        return Ok(render_markdown(content));
    }
    // One vault walk for both catalogs (same sorted order as `list_notes`).
    let (notes, files): (Vec<String>, Vec<String>) = list_searchable_files(root)
        .map_err(|_| "vault_unavailable")?
        .into_iter()
        .map(|meta| meta.relative_path)
        .partition(|path| is_public_note_name(path));
    let catalog = NoteCatalog::from_sorted_paths(notes);
    let files = NoteCatalog::from_sorted_paths(
        files.into_iter().filter(|path| is_image_file(path)).collect(),
    );
    let source = catalog.path(&source).unwrap_or(&source).to_owned();
    Ok(render(
        content,
        Some(&mut EmbedScope {
            root,
            catalog,
            files,
            stack: vec![source],
            remaining: MAX_EMBEDS,
            bytes: MAX_EMBED_BYTES,
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn diagram_links_keep_the_full_target_and_only_standalone_embeds_expand() {
        let rendered = render_markdown(
            "[[Folder/My diagram.drawio|Open]]\n\n![[A/Sketch.excalidraw|<b>Preview</b>]]\n\n\
             Inline ![[Other.drawio]] stays literal.\n\n![[Photo.png]]\n\n`![[Hidden.drawio]]`",
        );
        assert!(
            rendered.contains("href=\"vault-diagram:Folder/My%20diagram.drawio\">Open"),
            "{rendered}"
        );
        assert_eq!(
            rendered.matches("class=\"diagram-embed\"").count(),
            1,
            "{rendered}"
        );
        assert!(
            rendered.contains("vault-diagram:A/Sketch.excalidraw\">&lt;b&gt;Preview&lt;/b&gt;"),
            "{rendered}"
        );
        assert!(rendered.contains("![[Other.drawio]]"), "{rendered}");
        assert!(
            rendered.contains("data-vault-asset=\"Photo.png\""),
            "{rendered}"
        );
    }

    #[test]
    fn strips_yaml_frontmatter() {
        let src = "---\ntitle: Test\ntags: [a]\n---\n\n# Bonjour\n";
        assert_eq!(strip_frontmatter(src), "\n# Bonjour\n");
    }

    #[test]
    fn excalidraw_markdown_embed_preserves_scoped_note_link_and_markdown_fallback() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Work")).unwrap();
        fs::write(root.join("Sketch.excalidraw.md"), "wrong target").unwrap();
        fs::write(root.join("Work/Sketch.excalidraw.md"), "ordinary **Markdown**").unwrap();
        fs::write(root.join("Work/Sketch.excalidraw"), "{}").unwrap();

        let html = render_note_markdown(
            root,
            "![[./Sketch.excalidraw.md|Alias]]\n\n![[Work/Sketch.excalidraw]]",
            "Work/Source.md",
        )
        .unwrap();
        assert!(
            html.contains("class=\"note-embed\"><a href=\"vault-note:Work/Sketch.excalidraw.md\">Alias</a>"),
            "{html}"
        );
        assert!(html.contains("ordinary <strong>Markdown</strong>"), "{html}");
        assert!(!html.contains("wrong target"), "{html}");
        assert!(html.contains("href=\"vault-diagram:Work/Sketch.excalidraw\""), "{html}");
    }

    #[test]
    fn excalidraw_link_without_md_falls_back_to_plugin_note() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Work")).unwrap();
        fs::write(root.join("Work/Plan.excalidraw.md"), "plugin **note**").unwrap();
        fs::write(root.join("Native.excalidraw"), "{}").unwrap();
        fs::write(root.join("Native.excalidraw.md"), "shadowed note").unwrap();

        let html = render_note_markdown(
            root,
            "![[Work/Plan.excalidraw]]\n\nSee [[Plan.excalidraw]].\n\n![[Native.excalidraw]]\n\n![[Missing.excalidraw]]",
            "Source.md",
        )
        .unwrap();
        assert!(html.contains("<div class=\"note-embed\"><a href=\"vault-note:Work/Plan.excalidraw.md\">"), "{html}");
        assert!(html.contains("plugin <strong>note</strong>"), "{html}");
        assert!(html.contains("<a href=\"vault-note:Work/Plan.excalidraw.md\">Plan.excalidraw</a>"), "{html}");
        assert!(html.contains("href=\"vault-diagram:Native.excalidraw\""), "{html}");
        assert!(!html.contains("shadowed note"), "{html}");
        assert!(html.contains("href=\"vault-diagram:Missing.excalidraw\""), "{html}");
    }

    #[test]
    fn leaves_plain_markdown_untouched() {
        assert_eq!(strip_frontmatter("# Bonjour\n"), "# Bonjour\n");
    }

    #[test]
    fn renders_heading_and_gfm() {
        let html = render_markdown("# Titre\n\n- [x] Fait\n\n| A | B |\n|---|---|\n| 1 | 2 |");
        assert!(html.contains("<h1>Titre</h1>"));
        assert!(html.contains("type=\"checkbox\""), "got: {}", html);
        assert!(html.contains("<table>"), "got: {}", html);
    }

    #[test]
    fn wiki_links_become_internal_links() {
        let html = render_markdown("Voir [[Ma Note|cliquer]] et [[Autre]].");
        assert!(html.contains("href=\"vault-note:Ma%20Note\""));
        assert!(html.contains(">cliquer</a>"));
        assert!(html.contains("href=\"vault-note:Autre\""));
    }

    #[test]
    fn image_embed_becomes_image() {
        let html = render_markdown("![[Photo.png]]");
        assert!(
            html.contains("data-vault-asset=\"Photo.png\""),
            "got: {}",
            html
        );
    }

    #[test]
    fn highlight_marks_render_as_mark_outside_code() {
        let html = render_markdown(
            "Un ==mot **gras**== et ==a <b>== puis `==code==` a == b == c, x===y=== et ==non\n\n# ==Titre==",
        );
        assert!(
            html.contains("Un <mark>mot <strong>gras</strong></mark> et <mark>a <!-- raw HTML omitted --></mark>"),
            "got: {html}"
        );
        assert!(html.contains("<code>==code==</code>"), "got: {html}");
        assert!(html.contains("a == b == c, x===y=== et ==non"), "got: {html}");
        assert!(html.contains("<h1><mark>Titre</mark></h1>"), "got: {html}");
        assert!(!render_markdown("<mark>x</mark>").contains("<mark>"));
    }

    #[test]
    fn raw_html_is_escaped() {
        let html = render_markdown("<script>alert(1)</script>");
        assert!(!html.contains("<script>"), "got: {}", html);
        assert!(html.contains("raw HTML omitted"), "got: {}", html);
    }

    #[test]
    fn tasks_code_blocks_keep_a_language_class_for_frontend_hydration() {
        // Contrat utilisé par src/js/tasks.js : `pre > code.language-tasks`.
        let html = render_markdown("```tasks\nnot done\n```");
        assert!(
            html.contains("<pre><code class=\"language-tasks\">"),
            "got: {}",
            html
        );
    }

    #[test]
    fn math_dollars_render_as_escaped_spans_for_katex() {
        let html = render_markdown("Euler $e^{i\\pi} < 0$ fin.");
        assert!(
            html.contains("<span data-math-style=\"inline\">e^{i\\pi} &lt; 0</span>"),
            "{html}"
        );
        let html = render_markdown("$$\n\\frac{a}{b}\n$$");
        assert!(
            html.contains("<span data-math-style=\"display\">\n\\frac{a}{b}\n</span>"),
            "{html}"
        );
        let html = render_markdown("Inline $$x^2$$ display.");
        assert!(html.contains("<span data-math-style=\"display\">x^2</span>"), "{html}");
        // Raw HTML inside math stays text.
        let html = render_markdown("$<img src=x onerror=alert(1)>$");
        assert!(!html.contains("<img"), "{html}");
        assert!(html.contains("&lt;img src=x onerror=alert(1)&gt;"), "{html}");
    }

    #[test]
    fn dollars_that_are_not_math_stay_literal() {
        for source in [
            "Prix $5 and $6 ici.",
            "Coût \\$x\\$ échappé.",
            "Espace $ a$ et $a $ refusés.",
            "Montant $a$5 suivi d'un chiffre.",
        ] {
            let html = render_markdown(source);
            assert!(!html.contains("data-math-style"), "{source} → {html}");
        }
        let html = render_markdown("Coût \\$x\\$ échappé.");
        assert!(html.contains("$x$"), "{html}");
        let html = render_markdown("Code `$x$` et\n\n```\n$$y$$\n```\n\n    $z$");
        assert!(!html.contains("data-math-style"), "{html}");
        assert!(html.contains("<code>$x$</code>"), "{html}");
        assert!(html.contains("$$y$$"), "{html}");
    }

    #[test]
    fn mermaid_code_blocks_keep_a_language_class_and_escape_source() {
        let html = render_markdown("```mermaid\ngraph TD\nA-->B<script>\n```");
        assert!(
            html.contains("<pre><code class=\"language-mermaid\">graph TD\nA--&gt;B&lt;script&gt;\n</code></pre>"),
            "{html}"
        );
    }

    #[test]
    fn scoped_embeds_render_only_on_their_own_line_and_cannot_inject_html() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Work")).unwrap();
        fs::write(root.join("Target.md"), "# Wrong target").unwrap();
        fs::write(
            root.join("Work/Target.md"),
            concat!(
                "---\nsecret: hidden-frontmatter\n---\n",
                "# Embedded\n\n<script>alert(1)</script>\n\n",
                "[unsafe](javascript:alert%281%29)\n\n![[./Nested]]\n"
            ),
        )
        .unwrap();
        fs::write(
            root.join("Work/Nested.md"),
            "```tasks\nnot done\n```\n\n![[./Source]]",
        )
        .unwrap();
        let text = concat!(
            "before\n![[./Target#Embedded|<b>Alias</b>]]\nafter\n\n",
            "inline ![[Target]] and ![[photo.png]] and `![[Target]]`\n\n",
            "![[Missing|<script>]]\n![[../Target]]\n\n",
            "<!--lgo-note-embed-->\n"
        );
        let html = render_note_markdown(root, text, "Work/Source.md").unwrap();
        assert!(html.contains("<p>before</p>"), "{html}");
        assert!(html.contains("<p>after</p>"), "{html}");
        assert!(
            html.contains("href=\"vault-note:Work/Target.md\">&lt;b&gt;Alias&lt;/b&gt;"),
            "{html}"
        );
        assert!(
            html.contains("href=\"vault-note:Work/Nested.md\""),
            "{html}"
        );
        assert!(html.contains("<h1>Embedded</h1>"), "{html}");
        assert!(html.contains("class=\"language-tasks\""), "{html}");
        assert!(html.contains("inline ![[Target]]"), "{html}");
        assert!(html.contains("<code>![[Target]]</code>"), "{html}");
        assert!(html.contains("data-embed-error=\"missing-file\" data-embed-target=\"photo.png\""), "{html}");
        assert!(html.contains("data-embed-error=\"missing\""), "{html}");
        assert!(html.contains("data-embed-error=\"invalid\""), "{html}");
        for forbidden in [
            "Wrong target",
            "hidden-frontmatter",
            "<b>Alias",
            "<script>",
            "href=\"javascript:",
        ] {
            assert!(!html.contains(forbidden), "{forbidden}: {html}");
        }
        assert_eq!(
            html.matches("href=\"vault-note:Work/Target.md\"").count(),
            1
        );
    }

    #[test]
    fn scoped_embeds_guard_cycles_depth_total_count_and_bytes() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::write(root.join("A.md"), "![[B]]").unwrap();
        fs::write(root.join("B.md"), "![[A]]\n![[B]]").unwrap();
        let html = render_note_markdown(root, "![[B]]", "A.md").unwrap();
        assert_eq!(
            html.matches("data-embed-error=\"cycle\"").count(),
            2,
            "{html}"
        );
        for index in 1..=MAX_EMBED_DEPTH + 1 {
            fs::write(
                root.join(format!("{index}.md")),
                format!("![[{}]]", index + 1),
            )
            .unwrap();
        }
        let html = render_note_markdown(root, "![[1]]", "A.md").unwrap();
        assert!(html.contains("data-embed-error=\"depth\""), "{html}");
        fs::write(root.join("Leaf.md"), "leaf").unwrap();
        let html =
            render_note_markdown(root, &"![[Leaf]]\n".repeat(MAX_EMBEDS + 1), "A.md").unwrap();
        assert_eq!(
            html.matches("href=\"vault-note:Leaf.md\"").count(),
            MAX_EMBEDS
        );
        fs::write(root.join("Big.md"), vec![b'a'; MAX_EMBED_BYTES + 1]).unwrap();
        let html = render_note_markdown(root, "![[Big]]", "A.md").unwrap();
        assert!(html.contains("data-embed-error=\"depth\""), "{html}");
        assert_eq!(
            render_note_markdown(root, "text", ".obsidian/A.md"),
            Err("invalid_link_target")
        );
    }

    #[test]
    fn image_size_syntax() {
        assert_eq!(parse_image_size("300"), Some((300, None)));
        assert_eq!(parse_image_size(" 300x200 "), Some((300, Some(200))));
        assert_eq!(parse_image_size("300X200"), Some((300, Some(200))));
        for invalid in ["", "0", "abc", "+5", "300x", "x200", "12px", "99999999", "300x200x1"] {
            assert_eq!(parse_image_size(invalid), None, "{invalid}");
        }
        assert_eq!(image_alias(Some("Logo|300")), (Some("Logo"), Some((300, None))));
        assert_eq!(image_alias(Some("Just alt")), (Some("Just alt"), None));
        assert_eq!(image_alias(Some("640x480")), (None, Some((640, Some(480)))));
    }

    #[test]
    fn image_embeds_resolve_like_links_with_size_alt_and_missing_placeholder() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir_all(root.join("Notes/media")).unwrap();
        fs::create_dir(root.join("Other")).unwrap();
        fs::write(root.join("Notes/pic.png"), b"png").unwrap();
        fs::write(root.join("Other/pic.png"), b"wrong").unwrap();
        fs::write(root.join("Other/deep.JPG"), b"jpg").unwrap();
        fs::write(root.join("Notes/media/rel 1.webp"), b"webp").unwrap();
        fs::write(root.join("Notes/doc.pdf"), b"pdf").unwrap();
        let text = concat!(
            "![[pic.png]]\n\n",
            "![[deep.jpg|300]]\n\n",
            "![[Other/pic.png|640x480]]\n\n",
            "Inline ![[pic.png|<b>Alt</b> \"q\"|120]] text\n\n",
            "![[absent.png|<script>]]\n\n",
            "![md|50](media/rel%201.webp) ![ext](https://example.com/x.png) ![gone](nope.png)\n\n",
            "`![[pic.png]]`\n"
        );
        let html = render_note_markdown(root, text, "Notes/Img.md").unwrap();
        // Sibling wins over another folder; basename fallback finds Other/deep.JPG.
        assert!(
            html.contains("<img class=\"vault-image\" data-vault-asset=\"Notes/pic.png\" loading=\"lazy\" decoding=\"async\" alt=\"pic.png\" />"),
            "{html}"
        );
        assert!(
            html.contains("data-vault-asset=\"Other/deep.JPG\" width=\"300\" loading=\"lazy\""),
            "{html}"
        );
        assert!(
            html.contains("data-vault-asset=\"Other/pic.png\" width=\"640\" height=\"480\""),
            "{html}"
        );
        assert!(
            html.contains("width=\"120\" loading=\"lazy\" decoding=\"async\" alt=\"&lt;b&gt;Alt&lt;/b&gt; &quot;q&quot;\""),
            "{html}"
        );
        assert!(
            html.contains("data-embed-error=\"missing-file\" data-embed-target=\"absent.png\">absent.png</span>"),
            "{html}"
        );
        assert!(
            html.contains("data-vault-asset=\"Notes/media/rel 1.webp\" width=\"50\" loading=\"lazy\" decoding=\"async\" alt=\"md\""),
            "{html}"
        );
        assert!(html.contains("src=\"https://example.com/x.png\""), "{html}");
        assert!(
            html.contains("data-embed-target=\"Notes/nope.png\""),
            "{html}"
        );
        assert!(html.contains("<code>![[pic.png]]</code>"), "{html}");
        assert!(!html.contains("vault-asset:"), "{html}");
        assert!(!html.contains("<script>") && !html.contains("<b>"), "{html}");
        // Only image attachments are images; Markdown-only content still resolves.
        let html = render_note_markdown(root, "![[doc.pdf]]\n\n![x](pic.png)", "Notes/Img.md").unwrap();
        assert!(!html.contains("data-vault-asset=\"Notes/doc.pdf\""), "{html}");
        assert!(html.contains("data-vault-asset=\"Notes/pic.png\""), "{html}");
        // Embedded notes resolve their images relative to themselves.
        fs::write(root.join("Other/Embedded.md"), "![[pic.png]]").unwrap();
        let html = render_note_markdown(root, "![[Other/Embedded]]", "Notes/Img.md").unwrap();
        assert!(html.contains("data-vault-asset=\"Other/pic.png\""), "{html}");
    }

    #[test]
    fn user_written_image_urls_cannot_inject_attributes() {
        let html = render_markdown("![a](vault-asset:x.png?w=1\"onerror=\"x) ![b](vault-missing:%22%3Cb%3E)");
        assert!(html.contains("data-vault-asset=\"x.png\" loading=\"lazy\""), "{html}");
        assert!(html.contains("data-embed-target=\"&quot;&lt;b&gt;\""), "{html}");
        assert!(!html.contains("onerror=\"") && !html.contains("<b>"), "{html}");
    }
}

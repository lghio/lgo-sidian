use std::{collections::BTreeMap, fmt::Write as _, io::Write as _, path::Path};

use comrak::{
    html::{format_node_default, ChildRendering},
    nodes::NodeValue,
    parse_document, Arena, Options,
};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};

use super::links::{extract_links, normalize_newlines, split_fragment, Link, NoteCatalog};
use super::note::read_public_note;
use super::vault::{normalize_public_note, public_note_path};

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
    options.parse.smart = false;
    options.render.unsafe_ = false;
    options
}

const EMBED_MARKER: &str = "<!--lgo-note-embed-->";
const MAX_EMBED_DEPTH: usize = 4;
const MAX_EMBEDS: usize = 24;
const MAX_EMBED_BYTES: usize = 1024 * 1024;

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
});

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
    let image = link.is_image();
    let target = if let Some(path) = resolved {
        match split_fragment(link.target).1 {
            Some(fragment) => format!("{path}#{fragment}"),
            None => path.to_owned(),
        }
    } else {
        link.target.to_owned()
    };
    let scheme = if image {
        "vault-asset"
    } else if link.is_diagram() {
        "vault-diagram"
    } else {
        "vault-note"
    };
    if image {
        out.push('!');
    }
    let _ = write!(
        out,
        "[{label}]({scheme}:{})",
        utf8_percent_encode(&target, VAULT_ENCODE)
    );
}

struct EmbedScope<'a> {
    root: &'a Path,
    catalog: NoteCatalog,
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
            if link.is_diagram() {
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
            } else {
                let resolved = if link.is_image() {
                    None
                } else {
                    scope
                        .as_ref()
                        .and_then(|scope| scope.resolve(&link).ok().flatten())
                };
                append_link(&mut processed, &link, resolved);
            }
            end = link.end;
        }
        processed.push_str(&body[end..]);
    }
    let input = if end == 0 { body } else { &processed };
    let arena = Arena::new();
    let doc = parse_document(&arena, input, &options);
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
    if !content.contains("[[") {
        return Ok(render_markdown(content));
    }
    let catalog = NoteCatalog::build(root)?;
    let source = catalog.path(&source).unwrap_or(&source).to_owned();
    Ok(render(
        content,
        Some(&mut EmbedScope {
            root,
            catalog,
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
            rendered.contains("src=\"vault-asset:Photo.png\""),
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
            html.contains("src=\"vault-asset:Photo.png\""),
            "got: {}",
            html
        );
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
        assert!(html.contains("src=\"vault-asset:photo.png\""), "{html}");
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
}

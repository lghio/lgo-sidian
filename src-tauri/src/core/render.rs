use comrak::{markdown_to_html, Options};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};

/// Encode les liens internes tout en gardant `.`, `-`, `_`, `/` lisibles.
const VAULT_ENCODE: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'.')
    .remove(b'-')
    .remove(b'_')
    .remove(b'/');
use regex::Regex;
use std::sync::OnceLock;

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

fn wiki_link_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(!?)\[\[([^\]\|]+?)(?:\|([^\]]+))?\]\]").unwrap())
}

fn is_image(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

/// Convertit `[[Note|Alias]]` et `![[Image.png]]` en liens Markdown internes.
pub fn preprocess_wiki_links(input: &str) -> String {
    wiki_link_re()
        .replace_all(input, |caps: &regex::Captures| {
            let bang = &caps[1];
            let target = caps[2].trim();
            let alias = caps
                .get(3)
                .map(|m| m.as_str().trim())
                .filter(|s| !s.is_empty());
            let encoded = utf8_percent_encode(target, VAULT_ENCODE).to_string();
            if !bang.is_empty() && is_image(target) {
                let label = alias.unwrap_or(target);
                format!("![{}](vault-asset:{})", label.replace(']', ""), encoded)
            } else {
                let label = alias.unwrap_or(target).replace(']', "");
                format!("[{}](vault-note:{})", label, encoded)
            }
        })
        .into_owned()
}

/// Rendu Markdown (GFM) vers HTML sûr : HTML brut désactivé, frontmatter masqué.
pub fn render_markdown(content: &str) -> String {
    let body = strip_frontmatter(content);
    let processed = preprocess_wiki_links(body);
    let mut options = Options::default();
    options.extension.table = true;
    options.extension.tasklist = true;
    options.extension.strikethrough = true;
    options.extension.autolink = true;
    options.parse.smart = false;
    options.render.unsafe_ = false;
    markdown_to_html(&processed, &options)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_yaml_frontmatter() {
        let src = "---\ntitle: Test\ntags: [a]\n---\n\n# Bonjour\n";
        assert_eq!(strip_frontmatter(src), "\n# Bonjour\n");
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
}

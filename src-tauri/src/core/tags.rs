//! Tags du vault et arborescence de tags de la barre latérale.
//!
//! - Un tag a une seule définition, celle des requêtes de tâches
//!   (`tasks::extract::{extract_hashtags, is_tag_char}`). Ici il est normalisé
//!   en minuscules sans `#` ; la correspondance est exacte (`orga` n'inclut ni
//!   `orga/rh` ni `organisation`).
//! - Sources : frontmatter `tags:` / `tag:` (liste YAML, `[a, b]` ou chaîne) et
//!   `#tag` dans le corps, hors code, HTML brut, liens et frontmatter.
//! - L'index dérivé chemin → tags suit le même cycle de vie que `TaskIndex`
//!   (construction paresseuse, CRUD, déplacement, watcher, réindexation).
//! - La configuration de l'arbre vit dans `<vault>/.lgo-sidian/tag-tree.json`
//!   (versionnée, écriture atomique). Un fichier corrompu n'est jamais écrasé :
//!   la lecture et l'enregistrement renvoient `tag_tree_corrupt`.
//!
//! Les notes ne sont jamais modifiées par ce module.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use comrak::{nodes::NodeValue, parse_document, Arena};
use regex::Regex;
use serde::{Deserialize, Serialize};

use super::bookmarks::BOOKMARKS_DIR;
use super::note::{read_public_note, replace_file, MAX_NOTE_BYTES};
use super::render::{markdown_options, strip_frontmatter};
use super::tasks::extract::{extract_hashtags, is_tag_char};
use super::vault::{is_link, list_notes};

pub const TAG_TREE_FILE: &str = "tag-tree.json";
pub const TAG_TREE_VERSION: u32 = 1;
pub const MAX_TREE_DEPTH: usize = 8;
pub const MAX_TREE_NODES: usize = 500;
pub const MAX_LABEL_CHARS: usize = 120;
pub const MAX_TAG_CHARS: usize = 200;
pub const MAX_NODE_ID_CHARS: usize = 64;
const MAX_TREE_FILE_BYTES: u64 = 1024 * 1024;

/// Codes d'erreur stables (identiques en IPC et en HTTP).
pub const TAG_TREE_CORRUPT: &str = "tag_tree_corrupt";
pub const INVALID_TAG_TREE: &str = "invalid_tag_tree";
pub const TAG_TREE_UNAVAILABLE: &str = "tag_tree_unavailable";

// ---------------------------------------------------------------------------
// Extraction des tags
// ---------------------------------------------------------------------------

/// Normalise une saisie ou un tag extrait : `#` facultatif, minuscules.
/// `None` si vide, trop long ou contenant un caractère interdit.
pub fn normalize_tag(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let tag = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if tag.is_empty() || tag.chars().count() > MAX_TAG_CHARS || !tag.chars().all(is_tag_char) {
        return None;
    }
    Some(tag.to_lowercase())
}

fn normalize_tag_query(raw: &str) -> Option<String> {
    let mut tags = Vec::new();
    let mut length = 0;
    for part in raw.split(',') {
        let tag = normalize_tag(part)?;
        if !tags.contains(&tag) {
            length += tag.chars().count() + usize::from(!tags.is_empty());
            if length > MAX_TAG_CHARS {
                return None;
            }
            tags.push(tag);
        }
    }
    Some(tags.join(","))
}

/// Tags normalisés d'une note (frontmatter + corps), dédupliqués et triés.
pub fn extract_note_tags(content: &str) -> BTreeSet<String> {
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let body = strip_frontmatter(content);
    let mut tags = BTreeSet::new();
    let front_len = content.len() - body.len();
    if front_len > 0 {
        frontmatter_tags(&content[..front_len], &mut tags);
    }
    body_tags(body, &mut tags);
    tags
}

fn push_tag(raw: &str, out: &mut BTreeSet<String>) {
    let unquoted = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim();
    if let Some(tag) = normalize_tag(unquoted) {
        out.insert(tag);
    }
}

fn push_flow_list(value: &str, out: &mut BTreeSet<String>) {
    let start = value.find('[').map_or(0, |index| index + 1);
    let end = value.rfind(']').unwrap_or(value.len()).max(start);
    for item in value[start..end].split(',') {
        push_tag(item, out);
    }
}

/// Sous-ensemble YAML volontairement restreint (pas de dépendance YAML) :
/// clé `tags`/`tag` de premier niveau, en liste bloc, en liste `[a, b]`
/// (éventuellement sur plusieurs lignes) ou en chaîne séparée par des
/// virgules/espaces. Un `#` initial est toléré sur chaque élément.
fn frontmatter_tags(front: &str, out: &mut BTreeSet<String>) {
    enum Mode {
        Keys,
        List,
        Flow(String),
    }
    let mut mode = Mode::Keys;
    for line in front.split('\n').skip(1) {
        let line = line.trim_end_matches('\r');
        if line == "---" {
            break;
        }
        match &mut mode {
            Mode::Flow(buffer) => {
                buffer.push(' ');
                buffer.push_str(line);
                if line.contains(']') {
                    push_flow_list(buffer, out);
                    mode = Mode::Keys;
                }
                continue;
            }
            Mode::List => {
                let item = line.trim_start();
                // Ligne vide ou commentaire YAML : la liste continue.
                if item.is_empty() || item.starts_with('#') {
                    continue;
                }
                if let Some(value) = item.strip_prefix('-').filter(|rest| rest.is_empty() || rest.starts_with([' ', '\t'])) {
                    let value = value.trim();
                    // Commentaire YAML en fin d'élément (`- orga # note`).
                    let value = match value.find(" #") {
                        Some(index) if !value.starts_with('#') => &value[..index],
                        _ => value,
                    };
                    push_tag(value, out);
                    continue;
                }
                mode = Mode::Keys;
            }
            Mode::Keys => {}
        }
        if line.starts_with(char::is_whitespace) {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim().trim_matches(|c| c == '"' || c == '\'');
        if !key.eq_ignore_ascii_case("tags") && !key.eq_ignore_ascii_case("tag") {
            continue;
        }
        let value = value.trim();
        if value.is_empty() {
            mode = Mode::List;
        } else if value.starts_with('[') {
            if value.contains(']') {
                push_flow_list(value, out);
            } else {
                mode = Mode::Flow(value.to_string());
            }
        } else {
            let value = value.trim_matches(|c| c == '"' || c == '\'');
            for item in value.split(|c: char| c == ',' || c.is_whitespace()) {
                push_tag(item, out);
            }
        }
    }
}

fn wiki_link_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!?\[\[[^\[\]\r\n]+\]\]").expect("regex wiki link"))
}

fn mask(bytes: &mut [u8], start: usize, end: usize) {
    let end = end.min(bytes.len());
    for byte in &mut bytes[start.min(end)..end] {
        if *byte != b'\n' && *byte != b'\r' {
            *byte = b'x';
        }
    }
}

/// Remplace le code, le HTML brut, les liens (Markdown, autoliens, wiki) et
/// les images par des `x` (longueur et sauts de ligne conservés) : un `#`
/// collé à ces zones n'est pas précédé d'un blanc et n'est donc pas un tag.
fn mask_non_text(body: &str) -> String {
    let mut masked = body.as_bytes().to_vec();
    for found in wiki_link_regex().find_iter(body) {
        mask(&mut masked, found.start(), found.end());
    }
    let prepared = String::from_utf8_lossy(&masked).into_owned();
    let mut starts = vec![0];
    starts.extend(prepared.match_indices('\n').map(|(offset, _)| offset + 1));
    let arena = Arena::new();
    let doc = parse_document(&arena, &prepared, &markdown_options());
    let mut excluded = Vec::new();
    for node in doc.descendants() {
        let data = node.data.borrow();
        let block = matches!(data.value, NodeValue::CodeBlock(_) | NodeValue::HtmlBlock(_));
        let inline = matches!(
            data.value,
            NodeValue::Code(_) | NodeValue::HtmlInline(_) | NodeValue::Link(_) | NodeValue::Image(_)
        );
        if !block && !inline {
            continue;
        }
        let pos = data.sourcepos;
        let (Some(&first), Some(&last)) = (
            starts.get(pos.start.line.saturating_sub(1)),
            starts.get(pos.end.line.saturating_sub(1)),
        ) else {
            continue;
        };
        if block {
            // comrak peut rapporter une fin de bloc HTML incohérente (avant le
            // début) pour un commentaire fermé sur sa ligne : on borne par le littéral.
            let literal_lines = match &data.value {
                NodeValue::HtmlBlock(html) => html.literal.matches('\n').count().max(1),
                _ => 1,
            };
            let end_line = pos.end.line.max(pos.start.line + literal_lines - 1);
            excluded.push((first, starts.get(end_line).copied().unwrap_or(prepared.len())));
        } else if pos.start.column != 0 {
            let start = first + pos.start.column - 1;
            let end = last + pos.end.column;
            if start < end {
                excluded.push((start, end));
            }
        }
    }
    for (start, end) in excluded {
        mask(&mut masked, start, end);
    }
    String::from_utf8_lossy(&masked).into_owned()
}

pub(crate) fn body_tags(body: &str, out: &mut BTreeSet<String>) {
    if !body.contains('#') {
        return;
    }
    let masked = mask_non_text(body);
    for line in masked.split('\n') {
        for raw in extract_hashtags(line.trim_end_matches('\r')) {
            // La regex partagée s'arrête à l'espace ; une tabulation sépare aussi.
            if let Some(first) = raw.split(char::is_whitespace).next() {
                if let Some(tag) = normalize_tag(first) {
                    out.insert(tag);
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Index dérivé
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

#[derive(Debug, Clone, Default)]
pub struct TagIndex {
    /// Chemin relatif → tags normalisés (notes sans tag absentes).
    notes: BTreeMap<String, BTreeSet<String>>,
}

impl TagIndex {
    pub fn build(root: &Path) -> Result<TagIndex, String> {
        let mut index = TagIndex::default();
        for meta in list_notes(root)? {
            if let Ok(Some(note)) = read_public_note(root, &meta.relative_path, MAX_NOTE_BYTES) {
                index.upsert_note(&meta.relative_path, &note.content);
            }
        }
        Ok(index)
    }

    pub fn upsert_note(&mut self, relative_path: &str, content: &str) {
        let tags = extract_note_tags(content);
        if tags.is_empty() {
            self.notes.remove(relative_path);
        } else {
            self.notes.insert(relative_path.to_string(), tags);
        }
    }

    pub fn remove_note(&mut self, relative_path: &str) {
        self.notes.remove(relative_path);
    }

    pub fn note_tags(&self, relative_path: &str) -> Option<&BTreeSet<String>> {
        self.notes.get(relative_path)
    }

    /// Tags du vault avec leur nombre de notes, triés par tag.
    pub fn tags(&self) -> Vec<TagCount> {
        let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
        for tags in self.notes.values() {
            for tag in tags {
                *counts.entry(tag).or_default() += 1;
            }
        }
        counts
            .into_iter()
            .map(|(tag, count)| TagCount { tag: tag.to_string(), count })
            .collect()
    }

    fn notes_by_tag(&self) -> BTreeMap<&str, Vec<&str>> {
        let mut map: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for (path, tags) in &self.notes {
            for tag in tags {
                map.entry(tag).or_default().push(path);
            }
        }
        map
    }

    /// Chaque nœud liste les notes portant tous ses tags exacts, triées par nom
    /// puis chemin. Un enfant applique uniquement ses propres tags.
    pub fn resolve(&self, tree: &TagTree) -> ResolvedTagTree {
        fn matching_notes(tag: &str, map: &BTreeMap<&str, Vec<&str>>) -> Vec<TaggedNote> {
            let Some(mut lists) = tag
                .split(',')
                .map(|tag| map.get(tag))
                .collect::<Option<Vec<_>>>()
            else {
                return Vec::new();
            };
            lists.sort_unstable_by_key(|paths| paths.len());
            let (smallest, others) = lists.split_at(1);
            // notes_by_tag remplit chaque liste dans l'ordre des chemins.
            smallest[0]
                .iter()
                .filter(|path| others.iter().all(|paths| paths.binary_search(path).is_ok()))
                .map(|path| TaggedNote::new(path))
                .collect()
        }

        fn resolve_nodes(nodes: &[TagTreeNode], map: &BTreeMap<&str, Vec<&str>>) -> Vec<ResolvedTagNode> {
            nodes
                .iter()
                .map(|node| {
                    let mut notes = matching_notes(&node.tag, map);
                    notes.sort_by(|a, b| {
                        a.name
                            .to_lowercase()
                            .cmp(&b.name.to_lowercase())
                            .then_with(|| a.relative_path.to_lowercase().cmp(&b.relative_path.to_lowercase()))
                            .then_with(|| a.relative_path.cmp(&b.relative_path))
                    });
                    ResolvedTagNode {
                        id: node.id.clone(),
                        label: node.label.clone(),
                        tag: node.tag.clone(),
                        count: notes.len(),
                        notes,
                        children: resolve_nodes(&node.children, map),
                    }
                })
                .collect()
        }
        let map = self.notes_by_tag();
        ResolvedTagTree {
            version: tree.version,
            nodes: resolve_nodes(&tree.nodes, &map),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaggedNote {
    pub relative_path: String,
    pub name: String,
}

impl TaggedNote {
    fn new(path: &str) -> Self {
        let file = path.rsplit('/').next().unwrap_or(path);
        let name = if file.len() > 3 && file.as_bytes()[file.len() - 3..].eq_ignore_ascii_case(b".md") {
            &file[..file.len() - 3]
        } else {
            file
        };
        TaggedNote {
            relative_path: path.to_string(),
            name: name.to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedTagNode {
    pub id: String,
    pub label: String,
    pub tag: String,
    pub count: usize,
    pub notes: Vec<TaggedNote>,
    pub children: Vec<ResolvedTagNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedTagTree {
    pub version: u32,
    pub nodes: Vec<ResolvedTagNode>,
}

// ---------------------------------------------------------------------------
// Configuration de l'arbre
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TagTreeNode {
    pub id: String,
    pub label: String,
    pub tag: String,
    #[serde(default)]
    pub children: Vec<TagTreeNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TagTree {
    pub version: u32,
    pub nodes: Vec<TagTreeNode>,
}

impl Default for TagTree {
    fn default() -> Self {
        TagTree {
            version: TAG_TREE_VERSION,
            nodes: Vec::new(),
        }
    }
}

pub fn tag_tree_path(root: &Path) -> PathBuf {
    root.join(BOOKMARKS_DIR).join(TAG_TREE_FILE)
}

fn valid_node_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_NODE_ID_CHARS
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Validation stricte et normalisation (libellé rogné, tags distincts en
/// minuscules sans `#`, séparés par des virgules). Retourne `invalid_tag_tree`
/// au premier défaut.
pub fn validate_tag_tree(tree: TagTree) -> Result<TagTree, &'static str> {
    fn walk(
        nodes: Vec<TagTreeNode>,
        depth: usize,
        count: &mut usize,
        ids: &mut HashSet<String>,
    ) -> Result<Vec<TagTreeNode>, &'static str> {
        if !nodes.is_empty() && depth > MAX_TREE_DEPTH {
            return Err(INVALID_TAG_TREE);
        }
        let mut out = Vec::with_capacity(nodes.len());
        for node in nodes {
            *count += 1;
            if *count > MAX_TREE_NODES || !valid_node_id(&node.id) || !ids.insert(node.id.clone()) {
                return Err(INVALID_TAG_TREE);
            }
            let label = node.label.trim().to_string();
            if label.is_empty()
                || label.chars().count() > MAX_LABEL_CHARS
                || label.chars().any(char::is_control)
            {
                return Err(INVALID_TAG_TREE);
            }
            let tag = normalize_tag_query(&node.tag).ok_or(INVALID_TAG_TREE)?;
            let children = walk(node.children, depth + 1, count, ids)?;
            out.push(TagTreeNode {
                id: node.id,
                label,
                tag,
                children,
            });
        }
        Ok(out)
    }
    if tree.version != TAG_TREE_VERSION {
        return Err(INVALID_TAG_TREE);
    }
    let mut count = 0;
    let mut ids = HashSet::new();
    let nodes = walk(tree.nodes, 1, &mut count, &mut ids)?;
    Ok(TagTree {
        version: TAG_TREE_VERSION,
        nodes,
    })
}

/// Désérialise un arbre reçu par IPC/HTTP ; toute forme invalide → `invalid_tag_tree`.
pub fn tag_tree_from_value(value: serde_json::Value) -> Result<TagTree, String> {
    let tree: TagTree = serde_json::from_value(value).map_err(|_| INVALID_TAG_TREE.to_string())?;
    validate_tag_tree(tree).map_err(str::to_owned)
}

fn ensure_no_links(root: &Path) -> Result<(), String> {
    let path = tag_tree_path(root);
    for candidate in [root.join(BOOKMARKS_DIR), path.clone(), path.with_extension("tmp")] {
        match fs::symlink_metadata(candidate) {
            Ok(meta) if is_link(&meta) => return Err(TAG_TREE_UNAVAILABLE.into()),
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err(TAG_TREE_UNAVAILABLE.into()),
        }
    }
    Ok(())
}

/// Charge l'arbre. Absent → arbre vide ; illisible comme JSON valide →
/// `tag_tree_corrupt` (le fichier est laissé intact) ; autre E/S →
/// `tag_tree_unavailable`.
pub fn load_tag_tree(root: &Path) -> Result<TagTree, String> {
    ensure_no_links(root)?;
    let file = match fs::File::open(tag_tree_path(root)) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(TagTree::default()),
        Err(_) => return Err(TAG_TREE_UNAVAILABLE.into()),
    };
    let mut content = String::new();
    match file.take(MAX_TREE_FILE_BYTES + 1).read_to_string(&mut content) {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::InvalidData => return Err(TAG_TREE_CORRUPT.into()),
        Err(_) => return Err(TAG_TREE_UNAVAILABLE.into()),
    }
    if content.len() as u64 > MAX_TREE_FILE_BYTES {
        return Err(TAG_TREE_CORRUPT.into());
    }
    let content = content.strip_prefix('\u{feff}').unwrap_or(&content);
    let tree: TagTree = serde_json::from_str(content).map_err(|_| TAG_TREE_CORRUPT.to_string())?;
    validate_tag_tree(tree).map_err(|_| TAG_TREE_CORRUPT.to_string())
}

/// Enregistre un arbre validé (temporaire + remplacement atomique). Refuse
/// d'écraser un fichier existant corrompu : l'utilisateur doit le corriger ou
/// le supprimer lui-même.
pub fn save_tag_tree(root: &Path, tree: TagTree) -> Result<TagTree, String> {
    let tree = validate_tag_tree(tree).map_err(str::to_owned)?;
    load_tag_tree(root)?;
    let path = tag_tree_path(root);
    let dir = path.parent().ok_or(TAG_TREE_UNAVAILABLE)?;
    fs::create_dir_all(dir).map_err(|_| TAG_TREE_UNAVAILABLE.to_string())?;
    ensure_no_links(root)?;
    let content =
        serde_json::to_string_pretty(&tree).map_err(|_| TAG_TREE_UNAVAILABLE.to_string())?;
    let tmp = path.with_extension("tmp");
    if fs::write(&tmp, content).is_err() {
        let _ = fs::remove_file(&tmp);
        return Err(TAG_TREE_UNAVAILABLE.into());
    }
    if replace_file(&tmp, &path).is_err() {
        let _ = fs::remove_file(&tmp);
        return Err(TAG_TREE_UNAVAILABLE.into());
    }
    Ok(tree)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::indexes::VaultIndexes;
    use crate::core::move_note::{move_note, MoveRequest};
    use crate::core::note::{create_note, read_note, save_note_revised};

    fn tags(content: &str) -> Vec<String> {
        extract_note_tags(content).into_iter().collect()
    }

    fn node(id: &str, label: &str, tag: &str, children: Vec<TagTreeNode>) -> TagTreeNode {
        TagTreeNode {
            id: id.into(),
            label: label.into(),
            tag: tag.into(),
            children,
        }
    }

    fn tree(nodes: Vec<TagTreeNode>) -> TagTree {
        TagTree {
            version: TAG_TREE_VERSION,
            nodes,
        }
    }

    #[test]
    fn frontmatter_tags_in_the_three_yaml_forms() {
        assert_eq!(tags("---\ntags:\n  - Orga\n  - \"codir\"\n- '#Projet/X'\n# commentaire\ntitle: x\n---\n"), ["codir", "orga", "projet/x"]);
        assert_eq!(tags("---\ntitle: a\ntags: [orga, \"Codir\", '#rh']\n---\nCorps"), ["codir", "orga", "rh"]);
        assert_eq!(tags("---\ntags: orga, codir rh\n---\n"), ["codir", "orga", "rh"]);
        assert_eq!(tags("---\ntag: \"#solo\"\n---\n"), ["solo"]);
        assert_eq!(tags("---\nTags: [a,\n  b]\n---\n"), ["a", "b"]);
        // Éléments invalides ignorés, clés imbriquées ou autres clés ignorées.
        assert_eq!(tags("---\ntags: [ok, \"pas valide\", a.b]\nmeta:\n  tags: [nested]\nother: \"#nope\"\n---\n"), ["ok"]);
        // Sans frontmatter fermé, rien n'est lu comme frontmatter.
        assert_eq!(tags("---\ntags: [x]\n"), Vec::<String>::new());
    }

    #[test]
    fn inline_tags_case_and_exact_identity() {
        assert_eq!(tags("Texte #Orga et #orga/RH puis #organisation.\n#Codir"), ["codir", "orga", "orga/rh", "organisation"]);
        // Pas un tag : titre, collé à un mot, échappé, ancre d'URL.
        assert_eq!(tags("# Titre\nmot#collé \\#échappé http://x.test/#frag"), Vec::<String>::new());
        assert_eq!(tags("\u{feff}#bom\ttab"), ["bom"]);
    }

    #[test]
    fn code_html_links_and_frontmatter_body_are_excluded() {
        let content = concat!(
            "---\ntitle: \"#pasunTag\"\n---\n",
            "```\n#bloc\n```\n",
            "~~~md\n#tilde\n~~~\n",
            "    #indent\n\n",
            "Du `#inline` code et <span>#html</span>.\n\n",
            "<div>\n#htmlbloc\n</div>\n\n",
            "<!-- #commentaire -->\n\n",
            "[#libellé](https://x.test) [[Note#Titre]] [[a| #alias]] https://x.test/#auto ![#img](a.png)\n\n",
            "#gardé après code `x` #aussi\n",
        );
        assert_eq!(tags(content), ["aussi", "gardé"]);
    }

    #[test]
    fn normalize_tag_input() {
        assert_eq!(normalize_tag(" #Orga "), Some("orga".into()));
        assert_eq!(normalize_tag("Orga/RH"), Some("orga/rh".into()));
        for invalid in ["", "#", "a b", "a,b", "##a", "a#b", &"x".repeat(MAX_TAG_CHARS + 1)] {
            assert_eq!(normalize_tag(invalid), None, "{invalid:?}");
        }
    }

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir_all(root.join("Dossier")).unwrap();
        fs::write(root.join("Dossier/Beta.md"), "---\ntags: [orga, codir]\n---\n").unwrap();
        fs::write(root.join("alpha.md"), "Note #Orga #orga/rh").unwrap();
        fs::write(root.join("Gamma.md"), "#organisation et `#orga`").unwrap();
        fs::create_dir_all(root.join(".obsidian")).unwrap();
        fs::write(root.join(".obsidian/x.md"), "#orga").unwrap();
        (dir, root)
    }

    #[test]
    fn resolves_exact_tags_flat_sorted_with_note_in_two_nodes() {
        let (_dir, root) = fixture();
        let index = TagIndex::build(&root).unwrap();
        let counts: Vec<(String, usize)> = index.tags().into_iter().map(|c| (c.tag, c.count)).collect();
        assert_eq!(
            counts,
            vec![
                ("codir".into(), 1),
                ("orga".into(), 2),
                ("orga/rh".into(), 1),
                ("organisation".into(), 1)
            ]
        );
        let resolved = index.resolve(&tree(vec![node(
            "orga",
            "Orga",
            "orga",
            vec![node("codir", "Codir", "codir", vec![])],
        )]));
        let orga = &resolved.nodes[0];
        assert_eq!(orga.count, 2);
        let paths: Vec<&str> = orga.notes.iter().map(|n| n.relative_path.as_str()).collect();
        assert_eq!(paths, ["alpha.md", "Dossier/Beta.md"], "tri par nom, sous-tag et préfixe exclus");
        assert_eq!(orga.notes[1].name, "Beta");
        // L'enfant filtre sur son propre tag (pas d'intersection avec le parent).
        let codir = &orga.children[0];
        assert_eq!(codir.count, 1);
        assert_eq!(codir.notes[0].relative_path, "Dossier/Beta.md");
    }

    #[test]
    fn index_follows_crud_move_watcher_paths_and_reindex() {
        let (_dir, root) = fixture();
        let mut indexes = VaultIndexes::default();
        assert_eq!(indexes.tags(&root).unwrap().note_tags("alpha.md").unwrap().len(), 2);

        let created = create_note(&root, None, "Delta").unwrap();
        indexes.record_write(&root, &created);
        assert!(indexes.tags(&root).unwrap().note_tags("Delta.md").is_none());
        let saved = save_note_revised(&root, "Delta.md", "#orga ajouté", None, Some(&created.revision)).unwrap();
        indexes.record_write(&root, &saved);
        assert!(indexes.tags(&root).unwrap().note_tags("Delta.md").unwrap().contains("orga"));
        let saved = save_note_revised(&root, "Delta.md", "plus de tag", None, Some(&saved.revision)).unwrap();
        indexes.record_write(&root, &saved);
        assert!(indexes.tags(&root).unwrap().note_tags("Delta.md").is_none());

        let beta = read_note(&root, "Dossier/Beta.md").unwrap();
        move_note(
            &root,
            &mut indexes,
            MoveRequest {
                relative_path: "Dossier/Beta.md".into(),
                folder: String::new(),
                expected_revision: beta.revision,
                name: None,
                update_links: false,
            },
        )
        .unwrap();
        let index = indexes.tags(&root).unwrap();
        assert!(index.note_tags("Dossier/Beta.md").is_none());
        assert!(index.note_tags("Beta.md").unwrap().contains("codir"));

        indexes.remove("alpha.md");
        assert!(indexes.tags(&root).unwrap().note_tags("alpha.md").is_none());
        indexes.reindex(&root).ok();
        assert!(indexes.tags(&root).unwrap().note_tags("alpha.md").is_some(), "réindexation depuis le disque");
    }

    #[test]
    fn tree_roundtrip_absent_and_atomic_save() {
        let (_dir, root) = fixture();
        assert_eq!(load_tag_tree(&root).unwrap(), TagTree::default());
        let saved = save_tag_tree(
            &root,
            tree(vec![node("a", "  Orga ", "#Orga", vec![node("b", "Codir", "codir", vec![])])]),
        )
        .unwrap();
        assert_eq!(saved.nodes[0].label, "Orga");
        assert_eq!(saved.nodes[0].tag, "orga");
        assert!(!tag_tree_path(&root).with_extension("tmp").exists());
        assert_eq!(load_tag_tree(&root).unwrap(), saved);
        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(tag_tree_path(&root)).unwrap()).unwrap();
        assert_eq!(raw["version"], 1);
        assert_eq!(raw["nodes"][0]["children"][0]["tag"], "codir");
    }

    #[test]
    fn saved_tag_query_requires_all_exact_tags_and_leaves_children_independent() {
        let (_dir, root) = fixture();
        let mut index = TagIndex::build(&root).unwrap();
        index.upsert_note("Codir.md", "Note #codir");
        index.upsert_note("Descendant.md", "Note #orga/rh #codir");
        let requested = tree(vec![
            node(
                "both",
                "Orga et Codir",
                " #Orga, codir , #ORGA ",
                vec![node("child", "Codir", "codir", vec![])],
            ),
            node("missing", "Absent", "orga,absent", vec![]),
        ]);
        save_tag_tree(&root, requested).unwrap();
        let resolved = index.resolve(&load_tag_tree(&root).unwrap());
        let both = &resolved.nodes[0];
        assert_eq!(both.tag, "orga,codir");
        assert_eq!(both.count, 1);
        assert_eq!(both.notes[0].relative_path, "Dossier/Beta.md");
        assert_eq!(both.children[0].count, 3);
        assert!(resolved.nodes[1].notes.is_empty());
    }

    #[test]
    fn corrupt_file_is_reported_and_never_overwritten() {
        let (_dir, root) = fixture();
        fs::create_dir_all(root.join(BOOKMARKS_DIR)).unwrap();
        for corrupt in [
            "{not json",
            r#"{"version":2,"nodes":[]}"#,
            r#"{"version":1,"nodes":[{"id":"a","label":"","tag":"x"}]}"#,
            r#"{"version":1,"nodes":[],"extra":true}"#,
        ] {
            fs::write(tag_tree_path(&root), corrupt).unwrap();
            assert_eq!(load_tag_tree(&root).unwrap_err(), TAG_TREE_CORRUPT);
            let error = save_tag_tree(&root, tree(vec![node("a", "A", "a", vec![])])).unwrap_err();
            assert_eq!(error, TAG_TREE_CORRUPT);
            assert_eq!(fs::read_to_string(tag_tree_path(&root)).unwrap(), corrupt);
        }
    }

    #[test]
    fn validation_limits() {
        let invalid = |t: TagTree| validate_tag_tree(t).unwrap_err();
        assert_eq!(invalid(TagTree { version: 0, nodes: vec![] }), INVALID_TAG_TREE);
        assert_eq!(invalid(tree(vec![node("a", " ", "x", vec![])])), INVALID_TAG_TREE);
        assert_eq!(invalid(tree(vec![node("a", &"l".repeat(MAX_LABEL_CHARS + 1), "x", vec![])])), INVALID_TAG_TREE);
        assert_eq!(invalid(tree(vec![node("a", "A", "a b", vec![])])), INVALID_TAG_TREE);
        assert_eq!(invalid(tree(vec![node("a", "A", "#", vec![])])), INVALID_TAG_TREE);
        for tag in [
            "orga,",
            ",codir",
            "orga,,codir",
            "orga, mauvais tag",
            &format!("a,{}", "b".repeat(MAX_TAG_CHARS - 1)),
        ] {
            assert_eq!(invalid(tree(vec![node("a", "A", tag, vec![])])), INVALID_TAG_TREE);
        }
        assert_eq!(invalid(tree(vec![node("a b", "A", "x", vec![])])), INVALID_TAG_TREE);
        assert_eq!(
            invalid(tree(vec![node("a", "A", "x", vec![node("a", "B", "y", vec![])])])),
            INVALID_TAG_TREE,
            "identifiants uniques"
        );
        let chain = |depth: usize| {
            let mut current = node(&format!("n{depth}"), "N", "t", vec![]);
            for level in (1..depth).rev() {
                current = node(&format!("n{level}"), "N", "t", vec![current]);
            }
            tree(vec![current])
        };
        assert!(validate_tag_tree(chain(MAX_TREE_DEPTH)).is_ok());
        assert_eq!(invalid(chain(MAX_TREE_DEPTH + 1)), INVALID_TAG_TREE);
        let many = |count: usize| tree((0..count).map(|i| node(&format!("n{i}"), "N", "t", vec![])).collect());
        assert!(validate_tag_tree(many(MAX_TREE_NODES)).is_ok());
        assert_eq!(invalid(many(MAX_TREE_NODES + 1)), INVALID_TAG_TREE);
        assert_eq!(
            tag_tree_from_value(serde_json::json!({"version": 1, "nodes": [{"id": 1}]})).unwrap_err(),
            INVALID_TAG_TREE
        );
    }
}

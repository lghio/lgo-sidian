//! Read-only catalog of the public vault; no index or disk writes.
mod properties;

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value};

use super::attachments::attachment_mime;
use super::diagrams::is_diagram_path;
use super::links::{normalize_newlines, NoteCatalog};
use super::note::{format_modified_at, read_public_note, MAX_NOTE_BYTES};
use super::render::strip_frontmatter;
use super::tags::{body_tags, normalize_tag};
use super::vault::{display_path, is_link, is_public_component, is_public_note_name};

pub const DASHBOARD_UNAVAILABLE: &str = "dashboard_unavailable";

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DashboardKind {
    Note,
    Attachment,
    Diagram,
    Other,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardFile {
    pub relative_path: String,
    pub name: String,
    pub modified_at: String,
    pub created_at: Option<String>,
    pub size_bytes: u64,
    pub kind: DashboardKind,
    pub tags: BTreeSet<String>,
    pub properties: Map<String, Value>,
    pub incoming: usize,
    pub outgoing: usize,
}

#[derive(Debug, Default, Serialize)]
pub struct DashboardCatalog {
    pub folders: Vec<String>,
    pub files: Vec<DashboardFile>,
}

/// Check the entry *before* opening a directory, including Windows reparse points.
fn scan(root: &Path) -> Result<DashboardCatalog, &'static str> {
    let relative = |path: &Path| {
        path.strip_prefix(root)
            .map(display_path)
            .map_err(|_| DASHBOARD_UNAVAILABLE)
    };
    let mut catalog = DashboardCatalog::default();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() && !is_link(&meta) => {}
            Ok(_) if dir != root => continue,
            Err(error) if dir != root && error.kind() == ErrorKind::NotFound => continue,
            _ => return Err(DASHBOARD_UNAVAILABLE),
        }
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) if dir != root && error.kind() == ErrorKind::NotFound => continue,
            Err(_) => return Err(DASHBOARD_UNAVAILABLE),
        };
        catalog.folders.push(relative(&dir)?);
        for entry in entries {
            let entry = entry.map_err(|_| DASHBOARD_UNAVAILABLE)?;
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|name| is_public_component(name)) else {
                continue;
            };
            let meta = match entry.metadata() {
                Ok(meta) if is_link(&meta) => continue,
                Ok(meta) => meta,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(_) => return Err(DASHBOARD_UNAVAILABLE),
            };
            if meta.is_dir() {
                pending.push(entry.path());
            } else if meta.is_file() {
                let relative_path = relative(&entry.path())?;
                let kind = if is_public_note_name(name) {
                    DashboardKind::Note
                } else if attachment_mime(name).is_some() {
                    DashboardKind::Attachment
                } else if is_diagram_path(&relative_path) {
                    DashboardKind::Diagram
                } else {
                    DashboardKind::Other
                };
                catalog.files.push(DashboardFile {
                    relative_path,
                    name: name.to_owned(),
                    modified_at: format_modified_at(
                        meta.modified().map_err(|_| DASHBOARD_UNAVAILABLE)?,
                    ),
                    created_at: meta.created().ok().map(format_modified_at),
                    size_bytes: meta.len(),
                    kind,
                    tags: BTreeSet::new(),
                    properties: Map::new(),
                    incoming: 0,
                    outgoing: 0,
                });
            }
        }
    }
    catalog
        .folders
        .sort_by_cached_key(|path| (path.to_lowercase(), path.clone()));
    catalog.files.sort_by_cached_key(|file| {
        (
            file.relative_path.to_lowercase(),
            file.relative_path.clone(),
        )
    });
    Ok(catalog)
}

pub(crate) fn frontmatter_properties(text: &str, body: &str) -> Map<String, Value> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let prefix = &text[..text.len() - body.len()];
    prefix
        .strip_prefix("---\n")
        .and_then(|front| front.trim_end_matches('\n').strip_suffix("---"))
        .and_then(properties::parse)
        .unwrap_or_default()
}

fn note_tags(properties: &Map<String, Value>, body: &str) -> BTreeSet<String> {
    let mut tags = BTreeSet::new();
    for (key, value) in properties {
        if key.eq_ignore_ascii_case("tags") || key.eq_ignore_ascii_case("tag") {
            match value {
                Value::String(list) => tags.extend(
                    list.split(|c: char| c == ',' || c.is_whitespace())
                        .filter_map(normalize_tag),
                ),
                Value::Array(items) => tags.extend(
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .filter_map(normalize_tag),
                ),
                _ => {}
            }
        }
    }
    body_tags(body, &mut tags);
    tags
}

/// One filesystem pass plus one bounded read per public Markdown note.
pub fn list_dashboard(root: &Path) -> Result<DashboardCatalog, &'static str> {
    let mut catalog = scan(root)?;
    let notes = NoteCatalog::from_sorted_paths(
        catalog
            .files
            .iter()
            .filter(|file| matches!(file.kind, DashboardKind::Note))
            .map(|file| file.relative_path.clone())
            .collect(),
    );
    let mut incoming = HashMap::<&str, usize>::new();
    for file in &mut catalog.files {
        if !matches!(file.kind, DashboardKind::Note) || file.size_bytes > MAX_NOTE_BYTES as u64 {
            continue;
        }
        let Ok(Some(note)) = read_public_note(root, &file.relative_path, MAX_NOTE_BYTES) else {
            continue;
        };
        let text = normalize_newlines(&note.content);
        let body = strip_frontmatter(&text);
        file.properties = frontmatter_properties(&text, body);
        file.tags = note_tags(&file.properties, body);
        for link in notes.resolved_links(&file.relative_path, body) {
            *incoming.entry(link.target).or_default() += 1;
            file.outgoing += 1;
        }
    }
    for file in &mut catalog.files {
        file.incoming = incoming
            .get(file.relative_path.as_str())
            .copied()
            .unwrap_or(0);
    }
    Ok(catalog)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn file<'a>(catalog: &'a DashboardCatalog, path: &str) -> &'a DashboardFile {
        catalog
            .files
            .iter()
            .find(|f| f.relative_path == path)
            .unwrap()
    }

    #[test]
    fn dashboard_lists_public_files_even_without_readable_content() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        for dir in ["Nested/Empty", ".obsidian", ".lgo-sidian", "target"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        for name in [
            "A.MD",
            "Nested/picture.PNG",
            "canvas.Excalidraw",
            "Nested/map.drawio",
            "Table.csv",
            "README",
            ".obsidian/hidden.md",
            ".lgo-sidian/state.json",
            "target/cache.dat",
            ".hidden",
            "Scratch.TMP.MD",
        ] {
            fs::write(root.join(name), [0xff]).unwrap();
        }
        fs::File::create(root.join("huge.md"))
            .unwrap()
            .set_len(MAX_NOTE_BYTES as u64 + 1)
            .unwrap();
        let catalog = list_dashboard(root).unwrap();
        assert_eq!(catalog.folders, ["", "Nested", "Nested/Empty"]);
        let files = serde_json::to_value(&catalog).unwrap();
        let lst = files["files"].as_array().unwrap();
        let paths_and_kinds = lst
            .iter()
            .map(|file| {
                (
                    file["relativePath"].as_str().unwrap(),
                    file["kind"].as_str().unwrap(),
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            paths_and_kinds,
            [
                ("A.MD", "note"),
                ("canvas.Excalidraw", "diagram"),
                ("huge.md", "note"),
                ("Nested/map.drawio", "diagram"),
                ("Nested/picture.PNG", "attachment"),
                ("README", "other"),
                ("Table.csv", "other"),
            ]
        );
        for entry in lst {
            assert_eq!(entry["tags"], json!([]));
            assert_eq!(entry["properties"], json!({}));
            assert_eq!(entry["incoming"], 0);
            assert_eq!(entry["outgoing"], 0);
            let path = entry["relativePath"].as_str().unwrap();
            let meta = fs::metadata(root.join(path)).unwrap();
            assert_eq!(entry["name"], path.rsplit('/').next().unwrap());
            assert_eq!(entry["sizeBytes"], meta.len());
            assert_eq!(
                entry["modifiedAt"],
                format_modified_at(meta.modified().unwrap())
            );
            assert_eq!(
                entry["createdAt"],
                json!(meta.created().ok().map(format_modified_at))
            );
        }
    }

    #[test]
    fn dashboard_parses_frontmatter_and_counts_resolved_link_occurrences() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Work")).unwrap();
        fs::write(root.join("A.md"), "").unwrap();
        fs::write(root.join("Work/A.md"), "").unwrap();
        fs::write(root.join("bad.md"), [0xff]).unwrap();
        fs::write(
            root.join("Work/Source.md"),
            concat!(
                "\u{feff}---\r\n",
                "tags: [Top, '#Nested/Tag']\r\n",
                "Tag: 'top, extra'\r\n",
                "title: 'A: title # literal'\r\n",
                "due: 2026-12-30\r\n",
                "at: !!timestamp 2026-12-30T12:00:00Z\r\n",
                "values: [\"true\", true, 42, 0.25, null, [a], {safe: false}]\r\n",
                "caption: |\r\n  first line\r\n  [[A]] #not-a-tag\r\n",
                "---\r\n",
                "#Inline #top `#ignore [[A]]` \r\n\r\n",
                "[[#Self]] [[A|sibling]] [[./A#heading]] ![[A]] [root](../A.md) [ref][a]\r\n",
                "[unreadable](../bad.md) [external](https://example.test/a.md) [file](../Table.csv)\r\n",
                "[[#Self]] [[Missing]] ![[image.png]] ![[native.drawio]]\r\n\r\n",
                "> ```md\r\n> [[A]] #ignored\r\n> ```\r\n\r\n",
                "[a]: A.md#heading\r\n",
            ),
        )
        .unwrap();
        let catalog = list_dashboard(root).unwrap();
        let source = file(&catalog, "Work/Source.md");
        assert_eq!(
            source.tags,
            BTreeSet::from(["extra", "inline", "nested/tag", "top"].map(str::to_owned))
        );
        assert_eq!(source.properties["title"], "A: title # literal");
        assert_eq!(source.properties["due"], "2026-12-30");
        assert_eq!(source.properties["at"], "2026-12-30T12:00:00Z");
        assert_eq!(
            source.properties["values"],
            json!(["true", true, 42, 0.25, null, ["a"], {"safe": false}])
        );
        assert_eq!(
            source.properties["caption"],
            "first line\n[[A]] #not-a-tag\n"
        );
        assert_eq!((source.incoming, source.outgoing), (2, 8));
        assert_eq!(file(&catalog, "A.md").incoming, 1);
        assert_eq!(file(&catalog, "Work/A.md").incoming, 4);
        assert_eq!(file(&catalog, "bad.md").incoming, 1);
        assert_eq!(
            crate::core::links::backlinks(root, "Work/A.md")
                .unwrap()
                .len(),
            4
        );
    }

    #[test]
    fn dashboard_keeps_inline_tags_and_links_with_invalid_yaml_and_long_paths() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let folder = ["nested-directory-with-a-long-name-for-dashboard"; 6].join("/");
        fs::create_dir_all(root.join(&folder)).unwrap();
        fs::write(
            root.join(format!("{folder}/Note.md")),
            "---\ntags: [bad\n---\n#Body [[Target]]",
        )
        .unwrap();
        fs::write(root.join("Target.md"), "").unwrap();
        let catalog = list_dashboard(root).unwrap();
        let note = file(&catalog, &format!("{folder}/Note.md"));
        assert_eq!(note.tags, BTreeSet::from(["body".to_owned()]));
        assert!(note.properties.is_empty());
        assert_eq!(note.outgoing, 1);
        assert_eq!(file(&catalog, "Target.md").incoming, 1);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn dashboard_ignores_links_to_files_and_directories() {
        #[cfg(unix)]
        use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
        #[cfg(windows)]
        use std::os::windows::fs::{symlink_dir, symlink_file};

        let fixture = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let target = outside.path().join("Outside.md");
        fs::write(&target, "#Outside [[Inside]]").unwrap();
        fs::write(root.join("Inside.md"), "[[Alias]] [[Linked/Outside]]").unwrap();
        let link = symlink_dir(outside.path(), root.join("Linked"));
        #[cfg(windows)]
        if link
            .as_ref()
            .is_err_and(|error| error.raw_os_error() == Some(1314))
        {
            eprintln!("Windows symlink privilege unavailable");
            return;
        }
        link.unwrap();
        symlink_file(target, root.join("Alias.md")).unwrap();
        let catalog = list_dashboard(root).unwrap();
        assert_eq!(catalog.folders, [""]);
        assert_eq!(catalog.files.len(), 1);
        let inside = file(&catalog, "Inside.md");
        assert_eq!((inside.incoming, inside.outgoing), (0, 0));
    }
}

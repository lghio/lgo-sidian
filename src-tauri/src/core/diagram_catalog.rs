//! Catalog of the sidebar "Diagrams" view: native diagrams, draw.io images,
//! Excalidraw notes and notes with Mermaid fences, with the number of other
//! notes that link to or embed each one. One vault walk, one read per note.
use std::collections::{HashMap, HashSet};
use std::path::Path;

use chrono::{DateTime, SecondsFormat, Utc};

use super::diagrams::{
    diagram_kind, is_diagram_path, mermaid_blocks, DiagramEntry, DiagramError, DiagramKind,
};
use super::links::{normalize_newlines, LinkTargets};
use super::note::{read_public_note, MAX_NOTE_BYTES};
use super::render::strip_frontmatter;
use super::vault::{is_public_note_name, list_linkable_files};

/// RFC 3339 UTC with milliseconds (the note `modifiedAt` format).
fn millis(stamp: &str) -> String {
    DateTime::parse_from_rfc3339(stamp)
        .map(|date| {
            date.with_timezone(&Utc)
                .to_rfc3339_opts(SecondsFormat::Millis, true)
        })
        .unwrap_or_else(|_| stamp.to_owned())
}

fn is_sidecar(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".sidecar.md")
}

pub fn list_diagram_catalog(root: &Path) -> Result<Vec<DiagramEntry>, DiagramError> {
    let files = list_linkable_files(root).map_err(|_| DiagramError::Unavailable)?;
    let targets =
        LinkTargets::from_sorted_paths(files.iter().map(|f| f.relative_path.clone()).collect());
    let mut entries = Vec::new();
    let mut counts: HashMap<String, usize> = HashMap::new();
    for file in &files {
        let path = file.relative_path.as_str();
        let name = path.rsplit('/').next().unwrap_or(path);
        let mut kind = diagram_kind(name);
        // Native files follow the stricter diagram path rules, so every entry opens.
        if matches!(kind, Some(DiagramKind::Excalidraw | DiagramKind::Drawio))
            && !is_diagram_path(path)
        {
            kind = None;
        }
        let mut mermaid = None;
        if is_public_note_name(path) {
            let Ok(Some(note)) = read_public_note(root, path, MAX_NOTE_BYTES) else {
                continue;
            };
            if kind.is_none() && !is_sidecar(path) {
                mermaid = mermaid_blocks(&note.content);
                if mermaid.is_some() {
                    kind = Some(DiagramKind::Mermaid);
                }
            }
            let text = normalize_newlines(&note.content);
            let body = strip_frontmatter(&text);
            let linked: HashSet<&str> = targets
                .resolved(path, body)
                .map(|link| link.target)
                .filter(|target| *target != path)
                .collect();
            for target in linked {
                *counts.entry(target.to_owned()).or_default() += 1;
            }
        }
        if let Some(kind) = kind {
            entries.push(DiagramEntry {
                relative_path: file.relative_path.clone(),
                kind,
                modified_at: millis(&file.modified_at),
                reference_count: None,
                mermaid_blocks: mermaid.map(|(count, _)| count),
                mermaid_line: mermaid.map(|(_, line)| line),
            });
        }
    }
    for entry in &mut entries {
        entry.reference_count = Some(counts.get(&entry.relative_path).copied().unwrap_or(0));
    }
    entries.sort_unstable_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn catalog_lists_every_kind_with_dates_references_and_mermaid_lines() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(fixture.path()).unwrap();
        fs::create_dir(root.join("Plans")).unwrap();
        for (path, content) in [
            ("A.excalidraw", r#"{"type":"excalidraw","elements":[]}"#),
            ("A.excalidraw.svg", "<svg/>"),
            ("A.excalidraw.png", "png"),
            ("Plans/B.drawio", "<mxfile/>"),
            ("Plans/C.drawio.svg", "<svg/>"),
            ("Plans/D.drawio.png", "png"),
            ("Plans/photo.png", "png"),
            ("Sketch.excalidraw.md", "# Excalidraw\n```mermaid\ngraph TD\n```\n"),
            ("Flow.sidecar.md", "```mermaid\ngraph TD\n```\n"),
            (
                "Flows.md",
                "---\ntitle: x\n---\nText\n\n````markdown\n```mermaid\nignored\n```\n````\n\n```mermaid\ngraph LR\n```\n\n~~~mermaid\nb\n~~~\n",
            ),
            ("Plain.md", "```js\nmermaid\n```\n"),
            (
                "Uses.md",
                "![[A.excalidraw]] [[A.excalidraw]] [[Plans/B.drawio]] ![[C.drawio.svg]] [[Sketch.excalidraw]] [[Flows]]",
            ),
            ("Plans/Other.md", "![](C.drawio.svg) [[B.drawio]] ![[D.drawio.png]]"),
        ] {
            fs::write(root.join(path), content).unwrap();
        }
        let entries = list_diagram_catalog(&root).unwrap();
        let summary: Vec<_> = entries
            .iter()
            .map(|e| {
                (
                    e.relative_path.as_str(),
                    e.kind,
                    e.reference_count.unwrap(),
                    e.mermaid_blocks,
                    e.mermaid_line,
                )
            })
            .collect();
        assert_eq!(
            summary,
            [
                ("A.excalidraw", DiagramKind::Excalidraw, 1, None, None),
                ("Flows.md", DiagramKind::Mermaid, 1, Some(2), Some(12)),
                ("Plans/B.drawio", DiagramKind::Drawio, 1, None, None),
                ("Plans/C.drawio.svg", DiagramKind::DrawioSvg, 2, None, None),
                ("Plans/D.drawio.png", DiagramKind::DrawioPng, 1, None, None),
                (
                    "Sketch.excalidraw.md",
                    DiagramKind::ExcalidrawMd,
                    1,
                    None,
                    None
                ),
            ]
        );
        for entry in &entries {
            let date = DateTime::parse_from_rfc3339(&entry.modified_at).unwrap();
            assert_eq!(
                entry.modified_at,
                date.with_timezone(&Utc)
                    .to_rfc3339_opts(SecondsFormat::Millis, true)
            );
        }
        let json = serde_json::to_value(&entries[1]).unwrap();
        assert_eq!(json["kind"], "mermaid");
        assert_eq!(json["mermaidLine"], 12);
        assert_eq!(json["referenceCount"], 1);
        assert!(json["modifiedAt"].is_string());
        assert_eq!(
            serde_json::to_value(&entries[0])
                .unwrap()
                .get("mermaidBlocks"),
            None
        );
    }

    #[test]
    fn native_diagram_references_use_the_vault_path_like_the_renderer() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(fixture.path()).unwrap();
        fs::create_dir(root.join("View")).unwrap();
        fs::write(
            root.join("View/Vue.drawio"),
            "<mxGraphModel><root/></mxGraphModel>",
        )
        .unwrap();
        // Links after Mermaid fences still count; a bare sibling name does not
        // resolve (the renderer opens `vault-diagram:<target>` verbatim).
        fs::write(
            root.join("View/Flux.md"),
            "# Flux\n\n```mermaid\ngraph TD\n```\n\n~~~mermaid\npie\n~~~\n\n![[View/Vue.drawio]]\n",
        )
        .unwrap();
        fs::write(root.join("View/Bare.md"), "![[Vue.drawio]]\n").unwrap();
        let entries = list_diagram_catalog(&root).unwrap();
        let summary: Vec<_> = entries
            .iter()
            .map(|e| {
                (
                    e.relative_path.as_str(),
                    e.reference_count.unwrap(),
                    e.mermaid_blocks,
                    e.mermaid_line,
                )
            })
            .collect();
        assert_eq!(
            summary,
            [
                ("View/Flux.md", 0, Some(2), Some(3)),
                ("View/Vue.drawio", 1, None, None)
            ]
        );
    }
}

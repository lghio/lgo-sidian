"""Run after npm run build: python tests/sidebar-v8-browser.py (Playwright + Edge).

Only built assets are served on loopback. Every API response is synthetic;
no native server, on-disk vault, local credentials, or external requests.
"""
import re
from pathlib import Path
from runpy import run_path
from traceback import print_exc
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright


SUPPORT = run_path(str(Path(__file__).with_name("utility-tabs-browser.py")))
MODULES = SUPPORT["MODULES"]
VERSION = SUPPORT["V4"]["VERSION"]
TWO, TEN, FLOW = "Projet/Niveau/Note 2.md", "Note 10.md", "Projet/Flow.md"
DRAW, SKETCH = "Projet/Dessin 2.drawio", "Dessin 10.excalidraw"
ATTACHMENT, CONTEXT_FOLDER = "Visuels/Aperçu.svg", "Projet/Annexe"
OLD, MID, NEW = "2026-01-01T00:00:00Z", "2026-01-15T00:00:00Z", "2026-02-01T00:00:00Z"


def note(path, date, created=None):
    return {"relativePath": path, "name": Path(path).stem, "modifiedAt": date,
            "createdAt": created, "content": "# Fixture\n\n#scenario"}


# Modification order differs from both natural name and synthetic birth order.
NOTES = [note(TEN, NEW, OLD), note(TWO, OLD, MID), note(FLOW, MID, NEW)]
# Tag tree intentionally has no dates: they come from the note list.
TAG_NOTES = [{key: entry[key] for key in ("relativePath", "name")} for entry in NOTES]


class Fixture:
    def __init__(self, page, origin, ready=True, files_filter=False):
        self.ready, self.second = ready, False
        self.errors, self.external, self.diagram_reads = [], [], []
        added_folders = []
        page.on("pageerror", lambda error: self.errors.append(str(error)))

        def route_request(route):
            request = route.request
            url = urlsplit(request.url)
            if not request.url.startswith(origin + "/"):
                self.external.append(url.hostname)
                return route.abort()
            path = url.path
            if not path.startswith("/api/"):
                return route.continue_()
            if request.method != "GET":
                if path == "/api/render" and request.method == "POST":
                    return route.fulfill(json={"html": "<h1>Fixture</h1>"})
                if (files_filter and path == "/api/vault/folders" and request.method == "POST"
                        and request.post_data_json == {"parent": "Projet", "name": "Annexe"}):
                    added_folders.append(CONTEXT_FOLDER)
                    return route.fulfill(status=201, json=CONTEXT_FOLDER)
                self.errors.append(f"Unexpected fixture write: {request.method} {path}")
                return route.fulfill(status=405, json={})
            if path == "/api/notes":
                if not self.ready:
                    return route.fulfill(status=503, json={"error": "Fixture not connected"})
                data = {"rootPath": "fixture-b" if self.second else "fixture-a",
                        "notes": [note("Seconde.md", NEW)] if self.second else NOTES}
            elif path == "/api/diagrams":
                self.diagram_reads.append(self.second)
                data = ([{"relativePath": "Seconde.drawio"}] if self.second else [
                    {"relativePath": SKETCH, "modifiedAt": NEW},
                    {"relativePath": DRAW, "modifiedAt": OLD},
                    {"relativePath": FLOW, "modifiedAt": OLD, "kind": "mermaid", "mermaidLine": 1},
                ])
            elif path == "/api/vault/events":
                return route.abort()  # The fixture has no live filesystem events.
            else:
                data = {
                    "/api/info": {"version": VERSION},
                    "/api/preferences": {"sidebarWidth": 260},
                    "/api/bookmarks": {"bookmarks": [] if self.second else [TWO, TEN]},
                    "/api/attachments": [note(ATTACHMENT, OLD)] if files_filter and not self.second else [],
                    "/api/file-styles": {},
                    "/api/vault/folders": [] if self.second else ["Projet", "Projet/Niveau", *added_folders],
                    "/api/tags": [{"tag": "scenario", "count": 1}],
                    "/api/tag-tree": {"version": 1, "nodes": [
                        {"id": "scenario", "label": "Scenario", "tag": "scenario", "count": 3,
                         "notes": TAG_NOTES, "children": [
                             {"id": "combined", "label": "Ensemble", "tag": "scenario,test", "count": 2,
                              "notes": TAG_NOTES[:2], "children": []},
                         ]},
                        {"id": "other", "label": "Autre", "tag": "other", "count": 0,
                         "notes": [], "children": []},
                    ]},
                    "/api/links/backlinks": {"backlinks": []},
                    "/api/links/outgoing": [],
                }.get(path)
                if path.startswith("/api/notes/"):
                    relative = unquote(path.removeprefix("/api/notes/"))
                    data = next((n for n in NOTES if n["relativePath"] == relative), None)
            route.fulfill(status=200 if data is not None else 404, json=data if data is not None else {})

        page.route("**/*", route_request)
        page.goto(origin, wait_until="domcontentloaded")
        expect(page.locator("#appVersion")).to_contain_text(VERSION)


def click(page, selector, touch=False):
    target = page.locator(selector)
    (target.tap if touch else target.click)()


def selected(page, view):
    tab = page.locator(f'#sidebarTabs [data-view="{view}"]')
    expect(page.locator('#sidebarTabs [aria-selected="true"]')).to_have_count(1)
    expect(page.locator('#sidebarTabs [tabindex="0"]')).to_have_count(1)
    expect(tab).to_have_attribute("aria-selected", "true")
    expect(tab).to_have_attribute("tabindex", "0")
    panel = page.locator("#" + tab.get_attribute("aria-controls"))
    expect(page.get_by_role("tabpanel", name=tab.get_attribute("aria-label"), exact=True)).to_be_visible()
    expect(panel.locator("#noteList")).to_be_visible()
    return tab


def paths(page, expected, diagrams=False):
    rows = page.locator("#noteList .diagram-item:visible" if diagrams else "#noteList .note-item:visible")
    expect(rows).to_have_count(len(expected))
    actual = rows.evaluate_all("(nodes) => nodes.map(n => n.title)")
    assert actual == list(expected), (actual, expected)


GEOMETRY = """() => {
  const visible = n => n.getClientRects().length > 0;
  const nodes = [...document.querySelectorAll(
    '#sidebarTabs button, .sidebar-controls :is(button,input,select), #noteList :is(button,input)'
  )].filter(visible);
  const box = n => n.getBoundingClientRect();
  const name = n => n.id || n.dataset.family || n.title || n.className;
  const sidebar = document.querySelector('.sidebar');
  const controls = document.querySelector('.sidebar-controls');
  const rowNodes = [...controls.querySelectorAll('button,input,select,#markdownNoteCount')].filter(visible);
  const rows = [];
  for (const n of rowNodes) {
    const y = box(n).top + box(n).height / 2;
    if (!rows.some(top => Math.abs(top - y) < 12)) rows.push(y);
  }
  return {
    width: box(sidebar).width, rows: rows.length, targets: nodes.length,
    minW: Math.min(...nodes.map(n => box(n).width)),
    minH: Math.min(...nodes.map(n => box(n).height)),
    small: nodes.filter(n => box(n).width < 43.99 || box(n).height < 43.99)
      .map(n => [name(n), box(n).width, box(n).height]),
    outside: nodes.filter(n => box(n).left < box(sidebar).left - 0.5 ||
      box(n).right > box(sidebar).right + 0.5).map(name),
    overflow: [controls, document.querySelector('#noteList')].map(n => n.scrollWidth - n.clientWidth),
    overlap: nodes.flatMap((n, i) => nodes.slice(i + 1).flatMap(m => {
      const a = box(n), b = box(m);
      return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1 &&
        n.closest('.sidebar-controls,#noteList,#sidebarTabs') ===
          m.closest('.sidebar-controls,#noteList,#sidebarTabs') ? [[name(n), name(m)]] : [];
    })),
  };
}"""


def measure(page, label, issues, desktop):
    result = page.evaluate(GEOMETRY)
    print(f"MEASURE {label}: {result}", flush=True)
    if (result["small"] or result["outside"] or result["overlap"]
            or max(result["overflow"]) > 1
            or (desktop and result["rows"] > (4 if "Diagrammes" in label else 3))):
        issues.append(label)


def settings_tabs(page, desktop, touch=False):
    """Settings, What's new and About are workspace tabs; Settings has a section menu."""
    expect(page.locator("dialog#settingsDialog")).to_have_count(0)
    click(page, "#settingsBtn", touch)
    panel = page.locator("#settings-panel")
    expect(panel).to_be_visible()
    expect(page.locator("#file-tab-settings")).to_have_attribute("aria-selected", "true")
    expect(page.locator("#settingsBtn")).to_have_attribute("aria-pressed", "true")
    items = page.locator(".settings-nav [role=tab]")
    expect(items).to_have_count(8)
    expect(items.last).to_have_accessible_name("Connexion serveur")
    expect(page.locator("#settingsTabAppearance")).to_have_attribute("aria-selected", "true")
    boxes = [item.bounding_box() for item in items.all()]
    content = page.locator("#settingsPanelAppearance").bounding_box()
    if desktop:
        assert len({round(box["x"]) for box in boxes}) == 1, "vertical section menu"
        assert all(a["y"] < b["y"] for a, b in zip(boxes, boxes[1:]))
        assert boxes[0]["x"] + boxes[0]["width"] <= content["x"], "menu on the left of the section"
        active_bg = items.nth(0).evaluate("el => getComputedStyle(el).backgroundColor")
        assert active_bg != items.nth(1).evaluate("el => getComputedStyle(el).backgroundColor")
        items.nth(0).focus()
        page.keyboard.press("ArrowDown")
        expect(page.locator("#settingsTabFiles")).to_be_focused()
        expect(page.locator("#settingsPanelFiles")).to_be_visible()
        expect(page.locator("#settingsPanelAppearance")).to_be_hidden()
        page.keyboard.press("End")
        expect(page.locator("#settingsTabServerConnection")).to_be_focused()
        expect(page.locator("#tokenInput")).to_be_visible()
        page.keyboard.press("Home")
        page.keyboard.press("ArrowDown")
        expect(page.locator("#settingsTabFiles")).to_be_focused()
        query = page.locator("#settingsSearch")
        query.fill("SIDECAR")
        expect(page.locator("#showSidecarToggle")).to_be_visible()
        expect(page.locator("#settingsPanelFiles .trash-settings")).to_be_hidden()
        expect(page.locator("#settingsPanelAppearance")).to_be_hidden()
        expect(page.locator("#settingsSearchStatus")).to_contain_text("1 paramètre")
        expect(page.locator("#settingsTabModules")).to_have_class(re.compile("settings-search-empty"))
        query.fill("thème")
        expect(page.locator("#themeSelect")).to_be_visible()
        expect(page.locator("#settingsPanelFiles")).to_be_hidden()
        query.fill("zzzz")
        expect(page.locator("#settingsSearchStatus")).to_have_text("Aucun paramètre ne correspond.")
        expect(page.locator(".settings-section:visible")).to_have_count(0)
        query.press("Escape")
        expect(query).to_have_value("")
        expect(page.locator("#settingsPanelFiles")).to_be_visible()
        expect(page.locator("#settingsPanelFiles .trash-settings")).to_be_visible()
        expect(page.locator("#file-tab-settings")).to_have_count(1)
        query.fill("modules")
        click(page, "#settingsTabAppearance")
        expect(query).to_have_value("")
        expect(page.locator("#settingsPanelAppearance")).to_be_visible()
        click(page, "#settingsTabFiles")
    else:
        assert boxes[0]["y"] + boxes[0]["height"] <= content["y"], "narrow screens: menu above the section"
        assert all(box["height"] >= 44 for box in boxes)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "no page overflow"
        click(page, "#settingsTabFiles", True)
        expect(page.locator("#settingsPanelFiles")).to_be_visible()
    click(page, "#whatsNewBtn", touch)
    expect(page.locator("#whats-new-panel")).to_be_visible()
    expect(panel).to_be_hidden()
    expect(page.locator("#whats-new-panel .whats-new-entry").first).to_be_visible()
    expect(page.locator("#file-tab-whats-new")).to_have_attribute("aria-selected", "true")
    click(page, "#aboutBtn", touch)
    expect(page.locator("#about-panel")).to_be_visible()
    expect(page.locator("#aboutVersion")).not_to_have_text("")
    expect(page.locator("#about-panel .about-logo")).to_be_visible()
    expect(page.locator("#about-panel .about-name")).to_be_focused()
    expect(page.locator("#aboutRepoLink")).to_have_attribute("href", "https://github.com/lghio/lgo-sidian")
    expect(page.locator("#aboutIssuesLink")).to_have_attribute("href", "https://github.com/lghio/lgo-sidian/issues")
    expect(page.locator("#about-panel .about-features li")).to_have_count(4)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "About fits the viewport"
    click(page, '#about-panel [data-open-utility="whats-new"]', touch)
    expect(page.locator("#whats-new-panel")).to_be_visible()
    click(page, "#file-tab-settings", touch)
    expect(page.locator("#settingsPanelFiles")).to_be_visible()
    for tab in ("settings", "about", "whats-new"):
        click(page, f"#file-tab-close-{tab}", touch)
    expect(page.locator("#file-tab-settings, #file-tab-about, #file-tab-whats-new")).to_have_count(0)


def files_filter_highlight(page):
    field = page.locator("#noteFilter")
    marked = page.locator("#noteList .file-filter-match")
    note_row = page.locator(f'#noteList .note-item[title="{TWO}"]')

    def folder(path):
        return page.locator(f'#noteList .file-folder-row > .tree-folder[title="{path}"]')

    def highlights(*expected):
        expect(marked).to_have_count(len(expected))
        titles = marked.evaluate_all(
            """rows => rows.map(row => row.querySelector(':scope > :is(.note-item, .tree-folder)').title)"""
        )
        assert sorted(titles) == sorted(expected), (titles, expected)

    def background(row):
        return row.evaluate("el => getComputedStyle(el).backgroundColor")

    highlights()
    field.fill("   ")
    highlights()
    field.fill("  NOTE 2  ")
    paths(page, [TWO])
    expect(folder("Projet/Niveau")).to_be_visible()
    highlights(TWO)
    folder("Projet").click(button="right")
    page.get_by_role("menuitem", name="Créer un sous-dossier").click()
    page.locator("#newFolderName").fill("Annexe")
    click(page, "#newFolderCreate")
    expect(folder(CONTEXT_FOLDER)).to_be_visible()
    highlights(TWO)  # Revealed but not a match; neither is its parent.

    field.fill("annexe")
    highlights(CONTEXT_FOLDER)  # A physical folder with no matching files.
    field.fill("  Apercu  .SVG ")
    paths(page, [ATTACHMENT])
    expect(folder("Visuels")).to_be_visible()
    highlights(ATTACHMENT)
    field.fill("projet/niveau")
    paths(page, [TWO])
    highlights("Projet/Niveau", TWO)
    folder("Projet/Niveau").click()
    paths(page, [])
    folder("Projet/Niveau").click()
    paths(page, [TWO])
    highlights("Projet/Niveau", TWO)

    page.emulate_media(color_scheme="light")
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    light = background(note_row.locator(".."))
    assert light == background(folder("Projet/Niveau").locator(".."))
    assert light != background(folder("Projet").locator(".."))
    expect(note_row.locator("..").locator(".file-context-trigger")).to_have_css(
        "background-color", "rgba(0, 0, 0, 0)")
    page.emulate_media(color_scheme="dark")
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    dark = background(note_row.locator(".."))
    assert dark not in (light, background(folder("Projet").locator("..")))
    click(page, f'#noteList .note-item[title="{TWO}"]')
    expect(field).to_have_value("projet/niveau")
    expect(note_row).to_have_attribute("aria-current", "true")
    highlights("Projet/Niveau", TWO)
    assert background(note_row) == background(page.locator("#viewFilesBtn")) != dark
    assert background(note_row.locator("..")) == dark
    note_row.press("Tab")
    page.keyboard.press("Shift+Tab")
    expect(note_row).to_be_focused()
    expect(note_row).to_have_css("outline-width", "3px")

    click(page, "#viewRecentBtn")
    paths(page, [TWO])
    highlights()
    click(page, "#viewFilesBtn")
    highlights("Projet/Niveau", TWO)
    click(page, "#clearNoteFilter")
    expect(field).to_be_focused()
    expect(field).to_have_value("")
    expect(note_row).to_have_attribute("aria-current", "true")
    highlights()
    page.emulate_media(color_scheme="light")
    print("PASS Files filter: whole rows, files/folders/attachments, context, folding, themes, focus, selection and clear",
          flush=True)


def desktop(page, origin, issues):
    api = Fixture(page, origin, files_filter=True)
    rail = page.get_by_role("tablist", name="Vues du coffre")
    expect(rail).to_have_attribute("aria-orientation", "horizontal")
    tab_boxes = [tab.bounding_box() for tab in rail.get_by_role("tab").all()]
    assert len({round(b["y"]) for b in tab_boxes}) == 1, "View tabs must sit on one row at the top"
    assert tab_boxes[0]["y"] < page.locator(".sidebar-controls").bounding_box()["y"]
    expect(rail.get_by_role("tab")).to_have_count(5)
    for tab, name in zip(rail.get_by_role("tab").all(), ("Fichiers", "Récents", "Favoris", "Tags", "Diagrammes")):
        expect(tab).to_have_accessible_name(name)
        expect(tab).to_have_attribute("title", name)
    files = selected(page, "files")
    active_bg, idle_bg = (page.locator(f"#{i}").evaluate("el => getComputedStyle(el).backgroundColor")
                          for i in ("viewFilesBtn", "viewRecentBtn"))
    assert active_bg != idle_bg and active_bg not in ("transparent", "rgba(0, 0, 0, 0)"), (active_bg, idle_bg)
    files.focus()
    page.keyboard.press("ArrowLeft")
    expect(selected(page, "diagrams")).to_be_focused()
    page.keyboard.press("ArrowRight")
    expect(selected(page, "files")).to_be_focused()
    page.keyboard.press("End")
    expect(selected(page, "diagrams")).to_be_focused()
    page.keyboard.press("Home")
    expect(selected(page, "files")).to_be_focused()
    assert files.evaluate("el => el.matches(':focus-visible')")
    flow_row, two_row = page.locator(f'.note-item[title="{FLOW}"]'), page.locator(f'.note-item[title="{TWO}"]')
    click(page, "#sidebarCollapseAll")
    expect(flow_row).to_be_hidden()
    click(page, "#sidebarExpandLevel1")
    expect(flow_row).to_be_visible()
    expect(two_row).to_be_hidden()
    click(page, "#sidebarExpandLevel2")
    expect(two_row).to_be_visible()
    click(page, "#sidebarExpandLevel1")
    expect(two_row).to_be_hidden()
    click(page, "#sidebarExpandAll")
    expect(page.locator(f'.note-item[title="{TWO}"]')).to_be_visible()
    filter_field = page.get_by_role("searchbox", name="Filtrer les fichiers par nom ou répertoire")
    filter_field.fill("NIVEAU")
    paths(page, [TWO])
    click(page, "#sidebarExpandLevel1")
    paths(page, [])
    click(page, "#sidebarExpandLevel2")
    paths(page, [TWO])
    for button_id, label in (("clearNoteFilter", "Effacer le filtre"), ("sidebarExpandAll", "Tout déplier"),
                             ("sidebarCollapseAll", "Tout replier"), ("sidebarExpandLevel1", "Déplier au niveau 1"),
                             ("sidebarExpandLevel2", "Déplier au niveau 2")):
        button = page.locator(f"#{button_id}")
        expect(button).to_have_accessible_name(label)
        expect(button).to_have_attribute("title", label)
    measure(page, "desktop Fichiers (filtre actif)", issues, True)
    click(page, "#sidebarCollapseAll")
    paths(page, [])
    click(page, "#clearNoteFilter")
    expect(filter_field).to_be_focused()
    expect(filter_field).to_have_value("")
    expect(page.locator(f'.note-item[title="{TWO}"]')).to_be_visible()
    files_filter_highlight(page)

    click(page, "#viewRecentBtn")
    selected(page, "recent")
    paths(page, [TEN, FLOW, TWO])
    for selector in ("#bookmarkViewBar", "#tagViewBar", "#diagramViewBar", "#sidebarTreeActions", "#diagramFamilies"):
        expect(page.locator(selector)).to_be_hidden()
    measure(page, "desktop Recents", issues, True)

    click(page, "#viewBookmarksBtn")
    selected(page, "bookmarks")
    paths(page, [TWO, TEN])
    by_name = page.get_by_role("button", name="Trier par nom", exact=True)
    by_date = page.get_by_role("button", name="Trier par date de modification", exact=True)
    expect(by_name).to_have_attribute("title", "Trier par nom")
    expect(by_date).to_have_attribute("title", "Trier par date de modification")
    expect(by_name).to_have_attribute("aria-pressed", "true")
    click(page, '#bookmarkSort [data-sort="date"]')
    expect(by_date).to_have_attribute("aria-pressed", "true")
    expect(by_name).to_have_attribute("aria-pressed", "false")
    paths(page, [TEN, TWO])
    favorite_stamp = page.locator(f'.note-item[title="{TEN}"] .note-sub').inner_text().split(" · ", 1)[1]
    assert favorite_stamp
    filter_box = page.locator("#noteFilter").bounding_box()
    assert filter_box["y"] < by_name.bounding_box()["y"], "Favorites filter must come before sort controls"
    direction = page.locator("#bookmarkSortDirection")
    expect(direction).to_have_accessible_name("Tri décroissant — inverser le sens")
    expect(direction).to_have_attribute("title", "Tri décroissant — inverser le sens")
    direction.click()
    paths(page, [TWO, TEN])
    measure(page, "desktop Favoris", issues, True)
    page.reload(wait_until="domcontentloaded")
    selected(page, "bookmarks")
    expect(page.locator('#bookmarkSort [data-sort="date"]')).to_have_attribute("aria-pressed", "true")
    paths(page, [TWO, TEN])

    click(page, "#viewTagsBtn")
    selected(page, "tags")
    branch = page.locator('[data-focus-key="scenario:toggle"]')
    expect(branch).to_have_attribute("aria-expanded", "false")
    click(page, "#sidebarExpandAll")
    expect(branch).to_have_attribute("aria-expanded", "true")
    paths(page, [TWO, TEN, FLOW, TWO, TEN])
    tag_date = page.locator("#tagSort").get_by_role("button", name="Trier par date de modification", exact=True)
    tag_direction = page.locator("#tagSortDirection")
    tag_stamps = page.locator(f'.note-item[title="{TEN}"] .note-sub')
    expect(tag_stamps).to_have_text(["", ""])
    expect(tag_date).to_have_attribute("title", "Trier par date de modification")
    expect(tag_direction).to_have_accessible_name("Tri croissant — inverser le sens")
    tag_direction.press("Enter")
    paths(page, [TEN, TWO, TEN, TWO, FLOW])
    tag_direction.click()
    tag_date.click()
    expect(tag_date).to_have_attribute("aria-pressed", "true")
    expect(tag_direction).to_have_accessible_name("Tri décroissant — inverser le sens")
    paths(page, [TEN, TWO, TEN, FLOW, TWO])
    expect(tag_stamps).to_have_text([favorite_stamp, favorite_stamp])
    tag_direction.click()
    paths(page, [TWO, TEN, TWO, FLOW, TEN])
    assert page.evaluate("localStorage.getItem('tagView.sort')") == "date"
    assert page.evaluate("localStorage.getItem('tagView.reverseSort')") == "true"
    page.reload(wait_until="domcontentloaded")
    selected(page, "tags")
    expect(tag_date).to_have_attribute("aria-pressed", "true")
    expect(tag_direction).to_have_accessible_name("Tri croissant — inverser le sens")
    paths(page, [TWO, TEN, TWO, FLOW, TEN])
    assert page.locator(".tag-node .tree-folder").evaluate_all(
        "(nodes) => nodes.map(n => n.dataset.focusKey)"
    ) == ["scenario:toggle", "combined:toggle", "other:toggle"]
    measure(page, "desktop Tags", issues, True)
    click(page, "#sidebarCollapseAll")
    expect(branch).to_have_attribute("aria-expanded", "false")
    for selector in ("#sidebarExpandLevel1", "#sidebarExpandLevel2"):
        expect(page.locator(selector)).to_be_hidden()
    page.locator("#noteFilter").fill("Note 2")
    paths(page, [TWO, TWO])
    tag_direction.click()
    expect(page.locator("#noteFilter")).to_have_value("Note 2")
    paths(page, [TWO, TWO])
    click(page, "#clearNoteFilter")
    expect(branch).to_have_attribute("aria-expanded", "false")
    page.reload(wait_until="domcontentloaded")
    selected(page, "tags")
    expect(tag_date).to_have_attribute("aria-pressed", "true")
    expect(tag_direction).to_have_accessible_name("Tri décroissant — inverser le sens")
    expect(branch).to_have_attribute("aria-expanded", "false")
    click(page, "#viewBookmarksBtn")
    expect(page.locator("#tagViewBar")).to_be_hidden()
    expect(page.locator('#bookmarkSort [data-sort="date"]')).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#bookmarkSortDirection")).to_have_accessible_name("Tri croissant — inverser le sens")
    paths(page, [TWO, TEN])

    click(page, "#viewDiagramsBtn")
    selected(page, "diagrams")
    expect(page.locator('#diagramLayout [data-layout="gallery"]')).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".diagram-item")).to_have_count(3)
    expect(page.locator("#diagramFamilies .brand-icon")).to_have_count(3)
    expect(page.locator(f'.diagram-item[title="{DRAW}"] .brand-icon path')).to_have_attribute("fill", "#F08705")
    for name in ("Grille", "Liste", "Arbre", "Trier par nom", "Trier par date de modification"):
        expect(page.locator("#diagramViewBar").get_by_role("button", name=name, exact=True)).to_have_attribute("title", name)
    assert page.locator("#noteFilter").bounding_box()["y"] < page.locator("#diagramLayout").bounding_box()["y"]
    measure(page, "desktop Diagrammes galerie", issues, True)
    click(page, '#diagramLayout [data-layout="list"]')
    paths(page, [DRAW, SKETCH, FLOW], True)
    click(page, '#diagramSort [data-sort="date"]')
    paths(page, [SKETCH, DRAW, FLOW], True)
    click(page, "#diagramSortDirection")
    paths(page, [DRAW, FLOW, SKETCH], True)
    mermaid = page.get_by_role("button", name="Mermaid", exact=True)
    drawio = page.get_by_role("button", name="draw.io", exact=True)
    excalidraw = page.get_by_role("button", name="Excalidraw", exact=True)
    for chip in (mermaid, drawio, excalidraw):
        expect(chip).to_have_attribute("aria-pressed", "true")
        chip.click()
        expect(chip).to_have_attribute("aria-pressed", "false")
    paths(page, [], True)
    mermaid.click()
    drawio.click()
    paths(page, [DRAW, FLOW], True)
    page.locator("#noteFilter").fill("dessin")
    paths(page, [DRAW], True)
    measure(page, "desktop Diagrammes liste (filtre actif)", issues, True)
    click(page, "#clearNoteFilter")
    page.reload(wait_until="domcontentloaded")
    selected(page, "diagrams")
    expect(page.locator('#diagramLayout [data-layout="list"]')).to_have_attribute("aria-pressed", "true")
    expect(page.locator('#diagramSort [data-sort="date"]')).to_have_attribute("aria-pressed", "true")
    expect(excalidraw).to_have_attribute("aria-pressed", "false")
    paths(page, [DRAW, FLOW], True)
    click(page, '#diagramLayout [data-layout="tree"]')
    click(page, "#sidebarCollapseAll")
    folder = page.locator(".diagram-folder-head")
    expect(folder).to_have_attribute("aria-expanded", "false")
    paths(page, [], True)
    click(page, "#sidebarExpandAll")
    expect(folder).to_have_attribute("aria-expanded", "true")
    page.locator("#noteFilter").fill("Projet")
    measure(page, "desktop Diagrammes arbre (filtre actif)", issues, True)
    click(page, "#clearNoteFilter")
    api.second = True
    SUPPORT["palette"](page, "Charger le vault du serveur")
    selected(page, "diagrams")
    paths(page, ["Seconde.drawio"], True)
    assert api.diagram_reads[-1] is True
    settings_tabs(page, True)
    assert not api.errors and not api.external, (api.errors, api.external)
    print("PASS desktop: tab/panel roles, focus and keys, contextual controls, filter, sorts, trees, chips, reload and vault switch",
          flush=True)


def mobile(page, origin, issues, width):
    api = Fixture(page, origin, ready=False)
    expect(page.locator("#noteList")).to_contain_text("Aucun vault ouvert")
    expect(page.locator("#topNewNoteBtn")).to_be_disabled()
    assert not api.diagram_reads
    selected(page, "files")
    measure(page, f"{width}px tactile sans coffre", issues, False)
    api.ready = True
    click(page, "#welcomeOpenBtn", True)
    expect(page.locator("#topNewNoteBtn")).to_be_enabled()
    click(page, "#viewDiagramsBtn", True)
    selected(page, "diagrams")
    expect(page.locator(".diagram-item")).to_have_count(3)
    measure(page, f"{width}px tactile galerie", issues, False)
    click(page, '#diagramFamilies [data-family="excalidraw"]', True)
    expect(page.locator('.diagram-item[title="Dessin 10.excalidraw"]')).to_have_count(0)
    click(page, '#diagramLayout [data-layout="tree"]')
    page.locator("#noteFilter").fill("Projet")
    measure(page, f"{width}px tactile arbre (filtre actif)", issues, False)
    click(page, "#sidebarCollapseAll", True)
    paths(page, [], True)
    click(page, "#sidebarExpandAll", True)
    expect(page.locator(".diagram-item:visible")).to_have_count(2)
    if width == 320:
        splitter = page.locator("#sidebarSplitter")
        splitter.press("Shift+ArrowLeft")
        expect(splitter).to_have_attribute("aria-valuenow", "100")
        measure(page, "320px tactile arbre au minimum (filtre actif)", issues, False)
        splitter.press("Enter")
        expect(splitter).to_have_attribute("aria-valuenow", "150")
    click(page, "#clearNoteFilter", True)
    settings_tabs(page, False, True)
    click(page, "#settingsBtn", True)
    click(page, "#settingsTabModules", True)
    page.locator('[data-builtin-module="diagrams"]').tap()
    click(page, "#file-tab-close-settings", True)
    expect(page.locator("#viewDiagramsBtn")).to_be_hidden()
    expect(page.locator("#topNewDrawioBtn")).to_be_hidden()
    selected(page, "files")
    measure(page, f"{width}px tactile Fichiers", issues, False)
    reads = len(api.diagram_reads)
    page.reload(wait_until="domcontentloaded")
    expect(page.locator(f'.note-item[title="{TEN}"]')).to_be_visible()
    expect(page.locator("#viewDiagramsBtn")).to_be_hidden()
    selected(page, "files")
    assert len(api.diagram_reads) == reads, "Reload with disabled module fetched the diagram catalogue"
    # A new synthetic root must discard the old sidebar catalogue.
    api.second = True
    page.reload(wait_until="domcontentloaded")
    expect(page.locator('.note-item[title="Seconde.md"]')).to_be_visible()
    click(page, "#settingsBtn", True)
    click(page, "#settingsTabModules", True)
    page.locator('[data-builtin-module="diagrams"]').tap()
    click(page, "#file-tab-close-settings", True)
    click(page, "#viewDiagramsBtn", True)
    selected(page, "diagrams")
    paths(page, ["Seconde.drawio"], True)
    assert api.diagram_reads[-1] is True
    assert not api.errors and not api.external, (api.errors, api.external)
    print(f"PASS {width}px tactile: connection, taps, filter/tree, disabled module persists, new vault and re-enable",
          flush=True)


if __name__ == "__main__":
    MODULES["current_bundle"]()
    failures = []
    with sync_playwright() as pw, MODULES["built_site"]() as origin, SUPPORT["V4"]["temporary_profile"]() as profile:
        with MODULES["isolated_edge"](pw, profile, "msedge") as browser:
            for width, height, touch in ((1380, 900, False), (320, 640, True), (390, 844, True)):
                with browser.new_context(viewport={"width": width, "height": height}, has_touch=touch,
                                         is_mobile=touch, device_scale_factor=1, service_workers="block") as context:
                    page = context.new_page()
                    page.set_default_timeout(6000)
                    page.set_default_navigation_timeout(10000)
                    try:
                        if touch:
                            mobile(page, origin, failures, width)
                        else:
                            desktop(page, origin, failures)
                    except Exception:
                        print_exc()
                        failures.append(f"{width}px interactions")
    print(f"V8 browser: {'FAIL: ' + ', '.join(failures) if failures else 'PASS'}", flush=True)
    raise SystemExit(bool(failures))

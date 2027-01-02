"""Verify sidebar icons, selection and scroll in Edge with a temporary HTTP vault."""
from base64 import b64decode
from contextlib import contextmanager
from json import dumps
from pathlib import Path
from runpy import run_path
import shutil
from subprocess import check_output
from tempfile import mkdtemp

from playwright.sync_api import expect, sync_playwright

harness = run_path(str(Path(__file__).with_name("excalidraw-browser.py")))
modules_harness = run_path(str(Path(__file__).with_name("modules-browser.py")))
isolated_edge = modules_harness["isolated_edge"]
IMAGE_EXTENSIONS = ("png", "jpg", "jpeg", "webp", "gif", "bmp", "svg")
DRAWING = "Icon sample.excalidraw.md"
PDF = "Icon sample.pdf"
CUSTOM = "Icon sample custom.md"
COLORED = "Icon sample color.md"
LUCIDE = "Icon sample lucide.md"
MISSING_ICON = "Icon sample missing icon.md"
EMPTY_FOLDER = "Icon empty folder"
RULE_FOLDER = "Icon rule folder"
CUSTOM_FOLDER = "Icon rule folder explicit"
LUCIDE_FOLDER = "Icon lucide folder"
MISSING_FOLDER_ICON = "Icon missing folder"
LUCIDE_CHUNK = "**/assets/icon-nodes-*.js"
NATIVE_DIAGRAM = "Icon sample.drawio"
FAVORITE_TARGET = "ZYFavorite/Child/Favorite target.md"
TAG_TARGET = "ZZTagged/Child/Tag target.md"
TAG_SIDECAR = "ZWAttachments/Child/Tagged.png.sidecar.md"
SIDEBAR_PROBE = """(() => {
  const fetchNote = window.fetch.bind(window);
  const probe = window.sidebarProbe = { calls: [], hold: '' };
  window.fetch = async (input, init) => {
    const method = init?.method ?? 'GET';
    const path = decodeURIComponent(new URL(input, location.href).pathname);
    const note = path.startsWith('/api/notes/') && path.slice('/api/notes/'.length);
    if (note) probe.calls.push([method, note]);
    const response = await fetchNote(input, init);
    if (method === 'GET' && note && probe.hold === note) {
      probe.hold = '';
      await new Promise(resolve => {
        probe.release = resolve;
        document.documentElement.dataset.qaNoteHeld = note;
      });
    }
    return response;
  };
})()"""


@contextmanager
def temporary_profile():
    profile = Path(mkdtemp(prefix="lgo-sidian-sidebar-browser-"))
    try:
        yield profile
    finally:
        shutil.rmtree(profile, ignore_errors=True)
        if profile.exists():
            print("Windows retained part of the isolated Edge profile", flush=True)


def seed_icons(vault):
    settings = vault / ".lgo-sidian"
    settings.mkdir()
    (settings / "bookmarks.json").write_text(dumps(["Fixture.md", FAVORITE_TARGET]), encoding="utf-8")
    (settings / "tag-tree.json").write_text(dumps({
        "version": 1, "nodes": [{"id": "sidebar", "label": "Sidebar", "tag": "sidebar", "children": []}],
    }), encoding="utf-8")
    (settings / "file-styles.json").write_text(dumps({
        "version": 1, "items": {
            COLORED: {"color": "#123456"},
            LUCIDE: {"icon": "lucide:star"},
            MISSING_ICON: {"icon": "lucide:sidebar-tnr-nonexistent"},
            EMPTY_FOLDER: {"color": "#123456"},
            CUSTOM_FOLDER: {"icon": "emoji:\u2b50", "color": "#345678"},
            LUCIDE_FOLDER: {"icon": "lucide:star"},
            MISSING_FOLDER_ICON: {"icon": "lucide:sidebar-tnr-nonexistent"},
        },
        "rules": [
            {"id": "custom", "kind": "name", "pattern": CUSTOM, "target": "file", "icon": "emoji:\u2b50"},
            {"id": "folder", "kind": "name", "pattern": f"{RULE_FOLDER}*", "target": "folder",
             "icon": "emoji:\U0001f4cc", "color": "#234567"},
        ],
    }), encoding="utf-8")
    for name in (EMPTY_FOLDER, RULE_FOLDER, CUSTOM_FOLDER, LUCIDE_FOLDER, MISSING_FOLDER_ICON):
        (vault / name).mkdir()
    for path in (CUSTOM, COLORED, LUCIDE, MISSING_ICON):
        (vault / path).write_text("# Sidebar icon\n", encoding="utf-8")
    shutil.copyfile(Path(__file__).with_name("fixtures") / "rectangle.excalidraw.md", vault / DRAWING)
    (vault / NATIVE_DIAGRAM).write_text(modules_harness["DRAWING"], encoding="utf-8")
    (vault / PDF).write_bytes(check_output([
        "node", "--input-type=module", "-e",
        "import { textPdf } from './scripts/ocr-fixtures.mjs'; process.stdout.write(textPdf(['Sidebar QA']));",
    ], cwd=harness["ROOT"]))
    # Classify these by extension only; the valid PNG is exercised separately below.
    for ext in IMAGE_EXTENSIONS:
        (vault / f"Icon sample.{ext}").touch()


def folder_button(sidebar, path):
    return sidebar.locator(f'.file-folder-row > .tree-folder[title="{path}"]')


def folder_icon(button, expanded):
    expect(button).to_have_attribute("aria-expanded", str(expanded).lower())
    expect(button.locator(":scope > .tree-arrow")).to_have_attribute("aria-hidden", "true")
    icon = button.locator(":scope > .file-style-icon")
    expect(icon).to_have_count(1)
    expect(button.locator(":scope > .tree-arrow + .file-style-icon + .tree-label")).to_have_count(1)
    expect(icon).to_have_attribute("aria-hidden", "true")
    return icon


def folder_svg(button, expanded):
    svg = folder_icon(button, expanded).locator(":scope > svg")
    expect(svg).to_be_visible()
    return svg


def check_folder_icons(page, sidebar, pending_lucide):
    nested = folder_button(sidebar, "ZZNested")
    child = folder_button(sidebar, "ZZNested/Child")
    closed = folder_svg(nested, False).inner_html()
    lucide = folder_button(sidebar, LUCIDE_FOLDER)
    missing = folder_button(sidebar, MISSING_FOLDER_ICON)
    expect(folder_svg(lucide, False)).to_have_js_property("innerHTML", closed)
    lucide.click()
    opened = folder_svg(lucide, True).inner_html()
    assert opened != closed
    assert pending_lucide, "Lucide chunk must still be pending"
    for route in pending_lucide:
        route.continue_()
    page.unroute(LUCIDE_CHUNK)
    expect(folder_svg(lucide, True)).not_to_have_js_property("innerHTML", opened)
    custom_glyph = folder_svg(lucide, True).inner_html()
    lucide.click()
    expect(folder_svg(lucide, False)).to_have_js_property("innerHTML", custom_glyph)
    expect(folder_svg(missing, False)).to_have_js_property("innerHTML", closed)

    expect(child).to_be_hidden()
    nested.click()
    expect(nested).to_be_focused()  # The click updates the existing button, not the whole list.
    expect(folder_svg(nested, True)).to_have_js_property("innerHTML", opened)
    expect(folder_svg(child, False)).to_have_js_property("innerHTML", closed)
    nested.click()
    expect(folder_svg(nested, False)).to_have_js_property("innerHTML", closed)
    expect(child).to_be_hidden()

    filter_box = page.locator("#noteFilter")
    filter_box.fill("Reveal target")
    for button in (nested, child):
        expect(folder_svg(button, True)).to_have_js_property("innerHTML", opened)
    expect(sidebar.locator('.note-item[title="ZZNested/Child/Reveal target.md"]')).to_be_visible()
    filter_box.fill("")
    expect(folder_svg(nested, False)).to_have_js_property("innerHTML", closed)
    empty = folder_button(sidebar, EMPTY_FOLDER)
    expect(empty.locator(":scope > .tree-count")).to_have_text("0")
    expect(folder_svg(empty, False)).to_have_js_property("innerHTML", closed)
    expect(folder_icon(empty, False)).to_have_css("color", "rgb(18, 52, 86)")
    empty.click()
    expect(folder_svg(empty, True)).to_have_js_property("innerHTML", opened)
    empty.click()
    for path, emoji, color in (
        (RULE_FOLDER, "\U0001f4cc", "rgb(35, 69, 103)"),
        (CUSTOM_FOLDER, "\u2b50", "rgb(52, 86, 120)"),
    ):
        button = folder_button(sidebar, path)
        icon = folder_icon(button, False)
        expect(icon).to_have_text(emoji)
        expect(icon).to_have_css("color", color)
        expect(button.locator(":scope > .tree-label")).to_have_css("color", color)
        button.click()
        expect(folder_icon(button, True)).to_have_text(emoji)
        button.click()
    print("PASS: folder icon order and states; pending/missing Lucide fallback; explicit styles and rules", flush=True)
    return closed, opened


def check_failed_folder_icon(page, sidebar, closed, opened):
    page.route(LUCIDE_CHUNK, lambda route: route.abort())
    with page.expect_event("requestfailed", predicate=lambda req: "/assets/icon-nodes-" in req.url):
        page.reload(wait_until="domcontentloaded")
    page.locator("#tokenInput").evaluate("el => { el.value = ''; }")
    button = folder_button(sidebar, LUCIDE_FOLDER)
    expect(folder_svg(button, False)).to_have_js_property("innerHTML", closed)
    button.click()
    expect(folder_svg(button, True)).to_have_js_property("innerHTML", opened)
    print("PASS: failed Lucide load retains the in-place folder fallback", flush=True)


def check_file_icons(page, sidebar):
    def row(path):
        return sidebar.locator(f'.note-item[title="{path}"]')

    def default_icon(path):
        item = row(path)
        icon = item.locator(":scope > .file-style-icon")
        svg = icon.locator(":scope > svg")
        expect(svg, f"Visible fallback SVG for {path}").to_be_visible(timeout=5000)
        expect(icon).to_have_attribute("aria-hidden", "true")
        bounds = svg.evaluate("""svg => {
            const label = svg.parentElement.nextSibling;
            if (label?.nodeType !== Node.TEXT_NODE || !label.textContent.trim()) return null;
            const range = document.createRange();
            range.setStart(label, 0);
            range.setEnd(label, 1);
            const icon = svg.getBoundingClientRect();
            return {left: range.getBoundingClientRect().left, right: icon.right};
        }""")
        assert bounds and bounds["right"] <= bounds["left"] + 1, (
            f"SVG must be laid out before the filename: {path}; {bounds}"
        )
        return svg.inner_html()

    markdown = default_icon("Fixture.md")
    page.locator("#noteFilter").fill("Icon sample")
    expect(row("Fixture.md")).to_have_count(0)
    assert default_icon(DRAWING) == markdown
    assert default_icon(COLORED) == markdown
    expect(row(COLORED)).to_have_css("color", "rgb(18, 52, 86)")
    pdf = default_icon(PDF)
    image = default_icon("Icon sample.png")
    for ext in IMAGE_EXTENSIONS[1:]:
        assert default_icon(f"Icon sample.{ext}") == image
    assert len({markdown, pdf, image}) == 3, "Markdown, PDF and image glyphs must be distinct"
    emoji = row(CUSTOM).locator(":scope > .file-style-icon")
    expect(emoji).to_be_visible()
    expect(emoji).to_have_text("\u2b50")
    expect(emoji.locator("svg")).to_have_count(0)
    lucide = row(LUCIDE).locator(":scope > .file-style-icon")
    expect(lucide.locator(":scope > svg")).not_to_have_js_property("innerHTML", markdown)
    expect(lucide.locator(":scope > svg")).to_be_visible()
    assert default_icon(MISSING_ICON) == markdown
    print("PASS: SVG before filenames; color-only and missing-icon fallback; custom emoji and Lucide take priority", flush=True)

    page.locator("#noteFilter").fill("Fixture")
    for view in ("Recent", "Bookmarks", "Tags"):
        page.locator(f"#view{view}Btn").click()
        expect(row("Fixture.md")).to_be_visible()
        expect(row("Fixture.md").locator(":scope > .file-style-icon")).to_have_count(0)
        expect(sidebar.locator(".tree-folder > .file-style-icon")).to_have_count(0)
    page.locator("#noteFilter").fill("Icon sample")
    page.locator("#viewDiagramsBtn").click()
    expect(row(NATIVE_DIAGRAM)).to_be_visible()
    expect(row(NATIVE_DIAGRAM).locator(":scope > .file-style-icon")).to_have_count(0)
    expect(sidebar.locator(".tree-folder > .file-style-icon")).to_have_count(0)
    print("PASS: no file fallback icon in Recent, Bookmarks, Tags or Diagrams", flush=True)
    page.locator("#viewFilesBtn").click()
    page.locator("#noteFilter").fill("")


def check_collection_navigation(page, sidebar, opened):
    def row(path):
        return sidebar.locator(f'.note-item[title="{path}"]')

    def view(name):
        return page.locator(f"#view{name}Btn")

    def hold_open(path):
        page.evaluate("path => sidebarProbe.hold = path", path)
        row(path).click()
        expect(page.locator("html")).to_have_attribute("data-qa-note-held", path)

    def release_open():
        page.evaluate("""() => {
            sidebarProbe.release();
            delete sidebarProbe.release;
            delete document.documentElement.dataset.qaNoteHeld;
        }""")

    edit = page.locator(".cm-content")
    filter_box = page.locator("#noteFilter")
    menu = page.locator("#fileContextMenu")
    for origin, target, language, reveal, open_tab, query in (
        ("Bookmarks", FAVORITE_TARGET, "fr", "Révéler dans la vue Fichiers", "Ouvrir dans un nouvel onglet", ""),
        ("Tags", TAG_TARGET, "en", "Reveal in Files view", "Open in new tab", "sidebar"),
    ):
        filter_box.fill("")
        view("Files").click()
        row("Fixture.md").click()
        page.locator('button[data-mode="edit"]').click()
        expect(edit).to_contain_text("First note")
        parent, child, filename = target.split("/")
        parents = [folder_button(sidebar, path) for path in (parent, f"{parent}/{child}")]
        expect(parents[0]).to_have_attribute("aria-expanded", "false")
        page.locator("#languageSelect").select_option(language)
        view(origin).click()
        filter_box.fill(query)
        expect(row(target)).to_have_attribute("aria-current", "false")

        before = page.evaluate("sidebarProbe.calls.length")
        row(target).click(button="right")
        reveal_item = menu.get_by_role("menuitem", name=reveal, exact=True)
        expect(reveal_item).to_be_visible()
        expect(menu.get_by_role("menuitem", name=open_tab, exact=True)).to_be_visible()
        expect(view(origin)).to_have_attribute("aria-selected", "true")
        reveal_item.click()
        expect(view("Files")).to_have_attribute("aria-selected", "true")
        expect(filter_box).to_have_value("")
        for folder in parents:
            expect(folder_svg(folder, True)).to_have_js_property("innerHTML", opened)
        expect(row(target)).to_have_class("note-item is-revealed")
        expect(row(target)).to_have_css("border-inline-start-width", "3px")
        expect(row(target)).to_be_in_viewport(ratio=1)
        assert sidebar.evaluate("el => el.scrollTop") > 0
        expect(row(target)).to_have_attribute("aria-current", "false")
        expect(row("Fixture.md")).to_have_attribute("aria-current", "true")
        expect(edit).to_contain_text("First note")
        assert page.evaluate("sidebarProbe.calls.length") == before, "Reveal made a note read/save request"

        view(origin).click()
        query = filename.removesuffix(".md")
        filter_box.fill(query)
        hold_open(target)
        expect(view(origin)).to_have_attribute("aria-selected", "true")
        expect(edit).to_contain_text("First note")
        release_open()
        expect(edit).to_contain_text(query)
        expect(view(origin)).to_have_attribute("aria-selected", "true")
        expect(filter_box).to_have_value(query)
        expect(row(target)).to_have_attribute("aria-current", "true")
        row(target).click()
        expect(view(origin)).to_have_attribute("aria-selected", "true")
        print(f"PASS: {origin} retains view for delayed/current note; exact inactive note revealed without read/save ({language})",
              flush=True)

    filter_box.fill("Fixture")
    hold_open("Fixture.md")
    view("Recent").click()
    release_open()
    expect(edit).to_contain_text("First note")
    expect(view("Recent")).to_have_attribute("aria-selected", "true")
    row("Fixture.md").click()
    expect(view("Files")).to_have_attribute("aria-selected", "true")
    expect(filter_box).to_have_value("Fixture")
    print("PASS: manual sidebar switch wins during a delayed Tags open; Recent still auto-reveals", flush=True)

    filter_box.fill("")
    count = page.locator("#markdownNoteCount").inner_text()
    expect(row(TAG_SIDECAR)).to_have_count(0)
    view("Tags").click()
    filter_box.fill("Tagged.png")
    row(TAG_SIDECAR).click(button="right")
    menu.get_by_role("menuitem", name="Reveal in Files view", exact=True).click()
    expect(row(TAG_SIDECAR)).to_have_class("note-item is-revealed")
    expect(row(TAG_SIDECAR)).to_have_attribute("aria-current", "false")
    expect(filter_box).to_have_value("Tagged.png")
    expect(page.locator("#markdownNoteCount")).to_have_text(count)
    expect(edit).to_contain_text("First note")
    view("Files").click()
    expect(row(TAG_SIDECAR)).to_have_count(0)
    page.locator("#languageSelect").select_option("fr")
    print("PASS: Tags can reveal one hidden sidecar without changing the Files filter, counter or visibility preference",
          flush=True)


with harness["fixture"]("First note\n\n#sidebar\n") as (endpoint, token, vault):
    seed_icons(vault)
    for index in range(40):
        folder = vault / f"Folder{index:02}"
        folder.mkdir()
        (folder / "Filler.md").write_text("Filler\n", encoding="utf-8")
    target_folder = vault / "ZZNested" / "Child"
    target_folder.mkdir(parents=True)
    (target_folder / "Reveal target.md").write_text(
        "# Target note\n\n| A | B |\n| --- | --- |\n| first | second | surplus |\n", encoding="utf-8"
    )
    image_folder = vault / "ZZPictures" / "Child"
    image_folder.mkdir(parents=True)
    (image_folder / "Sidebar-pixel.png").write_bytes(b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII="
    ))
    for relative in (FAVORITE_TARGET, TAG_TARGET, TAG_SIDECAR):
        path = vault / relative
        path.parent.mkdir(parents=True)
        path.write_text(f"# {path.stem}\n\n#sidebar\n", encoding="utf-8")

    with harness["browser_site"](endpoint) as (origin, _), sync_playwright() as playwright, \
            temporary_profile() as profile:
        with isolated_edge(playwright, profile, "msedge") as browser:
            page = browser.new_page(viewport={"width": 1200, "height": 650})
            page.set_default_timeout(10000)
            page.route(lambda url: not url.startswith(origin + "/"), lambda route: route.abort())
            page.add_init_script(f"if (location.origin === {dumps(origin)}) "
                                 f"localStorage.setItem('serverToken', {dumps(token)});")
            page.add_init_script(SIDEBAR_PROBE)
            pending_lucide = []

            def hold_lucide(route):
                pending_lucide.append(route)

            page.route(LUCIDE_CHUNK, hold_lucide)
            with page.expect_request(LUCIDE_CHUNK):
                page.goto(origin, wait_until="domcontentloaded")
            sidebar = page.locator("#noteList")
            # Keep the disposable credential out of Playwright accessibility diagnostics.
            # HTTP requests use the token already loaded into the transport, not this field.
            page.locator("#tokenInput").evaluate("el => { el.value = ''; }")
            expect(sidebar.locator('[title="Fixture.md"]')).to_be_visible()
            closed, opened = check_folder_icons(page, sidebar, pending_lucide)
            check_file_icons(page, sidebar)
            check_collection_navigation(page, sidebar, opened)
            page.locator("#viewRecentBtn").click()
            page.locator("#noteFilter").fill("Fixture")
            page.keyboard.press("Control+p")
            page.locator("#switcherInput").fill("Reveal target")
            page.get_by_role("option").filter(has_text="Reveal target").click()

            def selected_in_view(path):
                selected = sidebar.locator(f'.note-item[title="{path}"]')
                expect(selected).to_have_attribute("aria-current", "true")
                expect(selected).to_be_in_viewport(ratio=1)
                assert selected.evaluate("""el => {
                    const row = el.getBoundingClientRect();
                    const list = el.closest('#noteList');
                    const top = list.getBoundingClientRect().top + list.clientTop;
                    return row.top >= top - 1 && row.bottom <= top + list.clientHeight + 1;
                }"""), "Selected row is clipped by the file list"
                return selected

            target = "ZZNested/Child/Reveal target.md"
            selected = selected_in_view(target)
            expect(page.locator("#viewFilesBtn")).to_have_attribute("aria-selected", "true")
            expect(page.locator("#noteFilter")).to_have_value("")
            for path in ("ZZNested", "ZZNested/Child"):
                expect(folder_svg(folder_button(sidebar, path), True)).to_have_js_property("innerHTML", opened)
            scroll = sidebar.evaluate("el => el.scrollTop")
            assert scroll > 0
            selected.click()
            expect(page.locator(".cm-content")).to_contain_text("Target note")
            selected_in_view(target)
            assert sidebar.evaluate("el => el.scrollTop") == scroll

            page.locator('button[data-mode="live"]').click()
            expect(page.locator(".lp-table tbody td")).to_have_text(["first", "second"])
            page.locator('button[data-mode="view"]').click()
            expect(page.locator("#preview table tbody td")).to_have_text(["first", "second"])

            page.locator("#noteFilter").fill(".png")
            page.keyboard.press("Control+Shift+f")
            page.locator("#searchInput").fill(".png Sidebar-pixel")
            page.locator("#searchResults button").filter(has_text="Sidebar-pixel").click()
            selected_in_view("ZZPictures/Child/Sidebar-pixel.png")
            expect(sidebar.locator('[title="ZZPictures/Child"]')).to_have_attribute("aria-expanded", "true")
            expect(page.locator("#noteFilter")).to_have_value(".png")
            expect(page.locator("#attachmentView")).to_be_visible()
            expect(page.locator("#attachmentBody img")).to_be_visible()
            page.locator("#noteFilter").fill(".pdf")
            sidebar.locator(f'.note-item[title="{PDF}"]').click()
            selected_in_view(PDF)
            expect(page.locator("#noteFilter")).to_have_value(".pdf")
            expect(page.locator("#attachmentBody canvas")).to_be_visible()
            expect(page.locator("#attachmentPageNumber")).to_have_text("1 / 1")
            print("PASS: sidebar selection and scroll; matching table columns in Live Preview and Reading; rendered PNG and PDF (1 / 1)", flush=True)
            check_failed_folder_icon(page, sidebar, closed, opened)
            page.unroute_all(behavior="ignoreErrors")

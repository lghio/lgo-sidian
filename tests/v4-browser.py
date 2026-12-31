"""V4 app-level TNR on isolated loopback fixtures (Playwright + installed Edge).

Build the 0.7.6 frontend and server first; then run python tests/v4-browser.py.
Pass one or more scenario names to run only those cases. No build, personal
vault, existing server, external navigation, or browser profile is used.
"""
from argparse import ArgumentParser
from base64 import b64decode
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
from runpy import run_path
import shutil
from tempfile import mkdtemp
from traceback import format_exc
from urllib.error import HTTPError
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SUPPORT = run_path(str(ROOT / "tests/excalidraw-browser.py"))
MODULES = run_path(str(ROOT / "tests/modules-browser.py"))
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
# The shared diagram-fixture proxy omits blob: from img-src. Mirror the
# deployed web image policy here so attachment decoding is also exercised.
WEB_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; "
    "worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'"
)
PIXEL = b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNo+M8AAAOCAYB04NylAAAAAElFTkSuQmCC"
)


@contextmanager
def temporary_profile():
    root = Path(mkdtemp(prefix="lgo-v4-browser-"))
    try:
        yield root
    finally:
        shutil.rmtree(root, ignore_errors=True)
        if root.exists():
            print("Windows retained part of the isolated Edge profile", flush=True)


def verify_server(endpoint):
    with SUPPORT["urlopen"](endpoint + "/api/health", timeout=2) as response:
        assert json.load(response) == {"status": "ok", "service": "lgo-sidian", "version": VERSION}
    try:
        with SUPPORT["urlopen"](endpoint + "/api/notes", timeout=2):
            raise AssertionError("Fixture must require authentication")
    except HTTPError as error:
        assert error.code == 401, error.code


def item(page, path):
    return page.locator(f'#noteList .note-item[title="{path}"]')


def folder(page, path):
    return page.locator(f'#noteList .tree-folder[title="{path}"]')


def tab(page, path):
    return page.get_by_role("tab", name=path, exact=True)


def open_file(page, path, *, new_tab=False):
    item(page, path).click(modifiers=["Control"] if new_tab else [])
    expect(tab(page, path)).to_have_attribute("aria-selected", "true")


def close_tab(page, path):
    return tab(page, path).locator("..").locator(".file-tab-close")


def count_tabs(page, count):
    expect(page.locator("#fileTabs").get_by_role("tab")).to_have_count(count)


def mode(page, name):
    button = page.locator(f'button[data-mode="{name}"]')
    button.click()
    expect(button).to_have_attribute("aria-pressed", "true")


def save(page, path):
    with page.expect_response(lambda r: r.request.method == "PUT" and urlsplit(r.url).path == f"/api/notes/{path}") as saved:
        page.keyboard.press("Control+s")
    assert saved.value.status == 200, saved.value.status
    expect(page.locator("#saveStatus")).to_have_text("Enregistré")


def select_start(page, chars=0):
    page.locator(".cm-content").focus()
    page.keyboard.press("Control+Home")
    for _ in range(chars):
        page.keyboard.press("Shift+ArrowRight")


def selection(page):
    return page.evaluate("window.getSelection().toString()")


def tab_state(page, vault, _):
    open_file(page, "A.md")
    mode(page, "split")
    select_start(page)
    page.keyboard.insert_text("Z")
    save(page, "A.md")
    select_start(page, 1)
    assert selection(page) == "Z"
    open_file(page, "B.md", new_tab=True)
    count_tabs(page, 2)
    mode(page, "view")
    tab(page, "A.md").click()
    expect(page.locator('button[data-mode="split"]')).to_have_attribute("aria-pressed", "true")
    # Activating a tab focuses its accessible tab button. Opening the already
    # active file from Files transfers focus to CodeMirror without a mouse
    # click in the editor (which would itself replace the selection).
    item(page, "A.md").click()
    expect(page.locator(".cm-content")).to_be_focused()
    page.wait_for_function("window.getSelection().toString() === 'Z'")
    page.keyboard.press("Control+z")
    save(page, "A.md")
    assert (vault / "A.md").read_text(encoding="utf-8").startswith("Alpha")
    tab(page, "B.md").click()
    expect(page.locator('button[data-mode="view"]')).to_have_attribute("aria-pressed", "true")
    print("PASS: Ctrl+clic A/B, modes indépendants, sélection restaurée et undo après retour", flush=True)


def tabs_and_links(page, vault, _):
    open_file(page, "A.md")
    mode(page, "split")
    open_file(page, "B.md", new_tab=True)
    count_tabs(page, 2)
    close_tab(page, "B.md").click()
    expect(tab(page, "A.md")).to_have_attribute("aria-selected", "true")
    item(page, "B.md").press("Shift+F10")
    menu = page.locator("#fileContextMenu")
    action = menu.get_by_role("menuitem", name="Ouvrir dans un nouvel onglet")
    expect(action).to_be_focused()
    action.press("Enter")
    expect(tab(page, "B.md")).to_have_attribute("aria-selected", "true")
    count_tabs(page, 2)

    open_file(page, "pixel.png", new_tab=True)
    expect(item(page, "pixel.png")).to_have_attribute("aria-current", "true")
    expect(page.locator("#attachmentView img")).to_be_visible()
    count_tabs(page, 3)
    close_tab(page, "pixel.png").click()
    tab(page, "A.md").click()
    print("PASS: contexte Shift+F10/Entrée ; pièce jointe dans un onglet et sélection Files", flush=True)

    preview = page.locator("#preview")
    expect(preview.locator("a", has_text="Voir C")).to_be_visible()
    preview.locator("a", has_text="Voir C").click(modifiers=["Control"])
    expect(tab(page, "C.md")).to_have_attribute("aria-selected", "true")
    count_tabs(page, 3)
    tab(page, "A.md").click()
    preview.locator("a", has_text="Vers B").click()
    expect(tab(page, "B.md")).to_have_attribute("aria-selected", "true")
    count_tabs(page, 3)
    print("PASS: wiki-lien Ctrl+clic et wiki-lien normal vers un onglet existant", flush=True)


def conflict(page, vault, _):
    open_file(page, "A.md")
    open_file(page, "B.md", new_tab=True)
    tab(page, "A.md").click()
    expect(tab(page, "A.md")).to_have_attribute("aria-selected", "true")
    mode(page, "edit")
    select_start(page)
    page.keyboard.insert_text("BROUILLON ")
    external = "Version exterieure independante\n"
    (vault / "A.md").write_bytes(external.encode())
    for action in (lambda: tab(page, "B.md").click(), lambda: close_tab(page, "A.md").click()):
        with page.expect_response(lambda r: r.request.method == "PUT" and r.url.endswith("/api/notes/A.md")) as reply:
            action()
        assert reply.value.status == 409, reply.value.status
        expect(page.locator("#saveStatus")).to_have_text("Conflit : fichier modifié ailleurs")
        expect(tab(page, "A.md")).to_have_attribute("aria-selected", "true")
        count_tabs(page, 2)
        expect(page.locator(".cm-content")).to_contain_text("BROUILLON Alpha")
        assert (vault / "A.md").read_bytes() == external.encode()
    print("PASS: bascule et fermeture refusées par deux HTTP 409 réels ; brouillon et disque préservés", flush=True)


def dashboard(page, vault, _):
    open_file(page, "A.md")
    open_file(page, "B.md", new_tab=True)
    a = item(page, "A.md")
    a.hover()
    star = a.locator("..").locator(".note-bookmark")
    star.click()
    expect(star).to_have_attribute("aria-pressed", "true")
    page.locator("#dashboardBtn").click()
    navigator_tab = tab(page, "Dashboard Navigator")
    expect(navigator_tab).to_have_attribute("aria-selected", "true")
    expect(navigator_tab).to_have_attribute("aria-controls", "dashboard-panel")
    expect(page.locator("#dashboardBtn")).to_have_attribute("aria-pressed", "true")
    count_tabs(page, 3)
    page.locator("#dashboardBtn").click()
    count_tabs(page, 3)
    panel = page.locator("#dashboard-panel")
    overview = panel.locator('[id$="-overview"]')
    expect(overview.locator(":scope > dl dd")).to_have_text(["5", "1"])
    expect(overview.locator(".dashboard-bar-caption span:last-child")).to_have_text(
        [re.compile(rf"^{count} \({percent}\s*%\)$") for count, percent in
         [(3, 60), (1, 20), (0, 0), (0, 0), (0, 0), (0, 0), (0, 0), (0, 0), (1, 20)]]
    )
    section = lambda title: overview.locator(".dashboard-quick").filter(has=page.get_by_role("heading", name=title))
    expect(section("Derniers fichiers modifiés").locator(".dashboard-path").first).to_have_text("C.md")
    expect(section("Derniers fichiers ouverts").locator(".dashboard-path")).to_have_text(["B.md", "A.md"])
    expect(section("Favoris").locator(".dashboard-path")).to_have_text(["A.md"])
    panel.get_by_role("button", name="Navigateur", exact=True).click()
    field = lambda name, tag="input": panel.locator(f".dashboard-field-{name} {tag}")
    field("query").fill(".md")
    field("category", "select").select_option("markdown")
    panel.locator("summary").filter(has_text="Filtres avancés").click()
    field("includeTags").fill("qa")
    field("excludeTags").fill("exclude")
    field("propertyName").fill("phase")
    field("propertyValue").fill("ready")
    paths = panel.locator(".dashboard-results .dashboard-path")
    expect(paths).to_have_text(["A.md"])
    field("propertyValue").fill("not present")
    expect(paths).to_have_count(0)
    panel.get_by_role("button", name="Réinitialiser les filtres").click()
    field("query").fill("opaque.bin")
    expect(paths).to_have_text(["opaque.bin"])
    row = panel.locator(".dashboard-results .dashboard-file")
    expect(row).to_contain_text("Listé uniquement")
    expect(row.get_by_role("button")).to_have_count(0)
    expect(item(page, "opaque.bin")).to_have_count(0)
    tab(page, "B.md").click()
    expect(panel).to_be_hidden()
    expect(page.locator("#editorView")).to_be_visible()
    expect(navigator_tab).to_have_attribute("aria-selected", "false")
    expect(page.locator("#dashboardBtn")).to_have_attribute("aria-pressed", "false")
    tab(page, "B.md").press("Home")
    expect(navigator_tab).to_be_focused()
    expect(panel).to_be_visible()
    close_tab(page, "B.md").click()
    expect(navigator_tab).to_have_attribute("aria-selected", "true")
    count_tabs(page, 2)
    navigator_tab.press("Delete")
    count_tabs(page, 1)
    expect(panel).to_be_hidden()
    expect(tab(page, "A.md")).to_have_attribute("aria-selected", "true")
    expect(page.locator("#dashboardBtn")).to_have_attribute("aria-pressed", "false")
    print("PASS: stats exactes, modifiés/ouverts/favoris, filtres combinés, fichier inconnu list-only, onglet navigateur", flush=True)


def excalidraw(page, vault, _):
    open_file(page, "Atelier.md")

    def png(selector):
        image = page.locator(selector).locator(".diagram-embed img")
        expect(image).to_be_visible(timeout=20000)
        expect(image).to_have_attribute("src", re.compile(r"^data:image/png;base64,"))
        assert image.evaluate("async el => { await el.decode(); return el.naturalWidth > 100; }")
        return image

    mode(page, "view")
    png("#preview")
    expect(page.locator("#preview strong")).to_have_text("avant")
    expect(page.locator("#preview em")).to_have_text("après")
    expect(page.locator("#preview")).not_to_contain_text("N4Ig")
    mode(page, "split")
    png("#preview")
    expect(page.locator(".cm-content")).to_contain_text("N4Ig")
    mode(page, "live")
    png("#cmHost").click()
    expect(page.locator("#cmHost .diagram-embed")).to_have_count(0)
    expect(page.locator(".cm-content")).to_contain_text("N4Ig")
    select_start(page)
    png("#cmHost")
    mode(page, "edit")
    expect(page.locator(".cm-content")).to_contain_text("N4Ig")
    assert (vault / "Atelier.md").read_bytes() == (ROOT / "tests/fixtures/atelier-dessin.md").read_bytes()
    print("PASS: Excalidraw Markdown en Lecture, Split et Live ; source visible et octets intacts", flush=True)


def posts(requests, path):
    return requests.count(("POST", path))


def new_note(page, vault, requests):
    dialog = page.locator("#newNoteDialog")
    title = page.locator("#newNoteTitleInput")
    folders = page.locator("#newNoteFolder")
    create = page.locator("#newNoteCreate")

    def start():
        page.locator("#newNoteBtn").click()
        expect(dialog).to_be_visible()
        expect(create).to_be_enabled()

    for value, escape in (("", False), ("NePasCreer", False), ("", True), ("NePasCreer", True)):
        start()
        title.fill(value)
        if escape:
            page.keyboard.press("Escape")
        else:
            page.locator("#newNoteCancel").click()
        expect(dialog).to_be_hidden()
        assert posts(requests, "/api/notes") == 0
    assert not (vault / "NePasCreer.md").exists()

    for name, destination, expected in (("Racine", "", "Racine.md"), ("Enfant", "Vide", "Vide/Enfant.md")):
        start()
        title.fill(name)
        folders.select_option(destination)
        create.click()
        expect(tab(page, expected)).to_have_attribute("aria-selected", "true")
        assert (vault / expected).is_file()
    original = (vault / "A.md").read_bytes()
    start()
    expect(folders).to_have_value("Vide")
    title.fill("A")
    folders.select_option("")
    create.click()
    expect(tab(page, "A (2).md")).to_have_attribute("aria-selected", "true")
    assert (vault / "A.md").read_bytes() == original
    assert posts(requests, "/api/notes") == 3
    start()
    expect(folders).to_have_value("")
    page.keyboard.press("Escape")
    folder(page, "Vide").click(button="right")
    page.locator("#fileContextMenu").get_by_role("menuitem", name="Nouvelle note").click()
    expect(dialog).to_be_visible()
    expect(folders).to_have_value("Vide")
    page.keyboard.press("Escape")
    print("PASS: Annuler vide/valide et Échap sans POST ; racine, dossier vide et homonyme sans écrasement", flush=True)
    print("PASS: dossier par défaut = dossier de la note ouverte ; clic droit dossier → Nouvelle note présélectionnée", flush=True)


def folder_menu(page, trigger):
    dialog = page.locator("#newFolderDialog")
    trigger()
    menu = page.locator("#fileContextMenu")
    expect(menu).to_be_visible()
    menu.get_by_role("menuitem", name="Créer un sous-dossier").click()
    expect(dialog).to_be_visible()
    expect(page.locator("#newFolderParent")).to_have_text("Vide")
    return dialog


def folders_mouse(page, vault, requests):
    def start():
        return folder_menu(page, lambda: folder(page, "Vide").click(button="right"))

    create = page.locator("#newFolderCreate")
    name = page.locator("#newFolderName")
    dialog = start()
    name.fill("Annule")
    page.locator("#newFolderCancel").click()
    expect(dialog).to_be_hidden()
    assert posts(requests, "/api/vault/folders") == 0

    for value, status, message in (
        ("COM1", 400, "invalide"),
        ("Nouveau", 201, None),
        ("Nouveau", 409, "déjà utilisé"),
    ):
        if not dialog.is_visible():
            start()
        name.fill(value)
        with page.expect_response(
            lambda r: r.request.method == "POST" and urlsplit(r.url).path == "/api/vault/folders"
        ) as result:
            create.click()
        assert result.value.status == status, result.value.status
        if message:
            expect(dialog).to_be_visible()
            expect(page.locator("#newFolderStatus")).to_contain_text(message)
        else:
            expect(dialog).to_be_hidden()
            expect(folder(page, "Vide/Nouveau")).to_be_visible()
    assert (vault / "Vide/Nouveau").is_dir()
    assert sorted(p.name for p in (vault / "Vide").iterdir()) == ["Nouveau"]
    page.keyboard.press("Escape")

    page.locator("#newNoteBtn").click()
    expect(page.locator('#newNoteFolder option[value="Vide/Nouveau"]')).to_have_count(1)
    page.keyboard.press("Escape")
    expect(page.locator("#moveNoteBtn")).to_have_count(0)
    item(page, "A.md").click(button="right")
    page.locator("#fileContextMenu").get_by_role("menuitem", name="Déplacer vers…").click()
    expect(page.locator("#moveSource")).to_have_text("A.md")
    expect(page.locator("#moveFolders").get_by_role("option").filter(has_text="Vide/Nouveau")).to_be_visible()
    page.keyboard.press("Escape")
    print("PASS: clic droit ; dossier 400/201/409, annulation sans POST, visible et offert création/déplacement", flush=True)
    expect(folder(page, "Vide/Nouveau")).to_be_visible()
    expect(folder(page, "Vide")).to_have_attribute("aria-expanded", "true")


def folders_touch(page, vault, requests):
    parent = folder(page, "Vide")
    trigger = parent.locator("..").locator(".file-context-trigger")
    expect(trigger).to_have_text("⋮")
    expect(trigger).to_have_attribute("aria-controls", "fileContextMenu")
    parent.tap()
    expect(parent).to_have_attribute("aria-expanded", "true")
    parent.click()
    expect(parent).to_have_attribute("aria-expanded", "false")
    menu = page.locator("#fileContextMenu")
    expect(menu).to_be_hidden()
    trigger.click()
    expect(menu.get_by_role("menuitem", name="Créer un sous-dossier")).to_be_visible()
    page.keyboard.press("Escape")
    dialog = folder_menu(page, trigger.tap)
    page.locator("#newFolderName").fill("Tactile")
    page.locator("#newFolderCreate").tap()
    expect(dialog).to_be_hidden()
    expect(folder(page, "Vide/Tactile")).to_be_visible()
    assert (vault / "Vide/Tactile").is_dir() and posts(requests, "/api/vault/folders") == 1
    print("PASS: tactile émulé, clic droit et bouton d’actions ouvrent le même menu ; tap normal replie/déplie", flush=True)


def external_link(page, vault, _):
    open_file(page, "A.md")
    mode(page, "edit")
    select_start(page, 5)
    assert selection(page) == "Alpha"
    button = page.locator("#externalLinkBtn")
    dialog = page.locator("#externalLinkDialog")
    url = page.locator("#externalLinkUrl")
    edit = page.locator(".cm-content")
    button.click()
    expect(dialog).to_be_visible()
    expect(page.locator("#externalLinkLabel")).to_have_value("Alpha")
    url.fill("not a url")
    url.press("Enter")
    expect(dialog).to_be_visible()
    expect(url).to_have_attribute("aria-invalid", "true")
    url.fill("https://example.invalid/fixture")
    page.locator("#externalLinkCancel").click()
    expect(dialog).to_be_hidden()
    expect(edit).to_be_focused()
    # CodeMirror restores the DOM selection asynchronously after refocus.
    page.wait_for_function("window.getSelection().toString() === 'Alpha'", timeout=5000)
    button.click()
    url.fill("https://example.invalid/fixture")
    url.press("Escape")
    expect(dialog).to_be_hidden()
    expect(edit).to_be_focused()
    assert selection(page) == "Alpha"

    original = (vault / "A.md").read_bytes()
    button.click()
    url.fill("https://example.invalid/fixture")
    url.press("Enter")
    expect(edit).to_contain_text("[Alpha](https://example.invalid/fixture) Beta")
    expect(edit).to_be_focused()
    page.keyboard.press("Control+z")
    expect(edit).to_contain_text("Alpha Beta")
    select_start(page)
    button.click()
    expect(page.locator("#externalLinkLabel")).to_have_value("")
    url.fill("https://example.invalid/fixture")
    url.press("Enter")
    expect(edit).to_contain_text("[https://example.invalid/fixture](https://example.invalid/fixture)Alpha Beta")
    expect(edit).to_be_focused()
    page.keyboard.press("Control+z")
    save(page, "A.md")
    assert (vault / "A.md").read_bytes() == original
    print("PASS: sélection sans perte, URL seule, invalidation, Annuler/Échap et undo sans changement disque", flush=True)


def spelling(page, vault, _):
    open_file(page, "Langues.md")
    mode(page, "edit")
    errors = page.locator(".cm-spellcheck-error")
    fr = page.locator('[data-spellcheck-language="fr"]')
    en = page.locator('[data-spellcheck-language="en"]')
    settings = page.locator("#settingsBtn")
    close = page.locator("#settingsCloseBtn")
    settings.click()
    expect(page.locator(".spellcheck-settings:not(.attachment-settings) legend")).to_have_text("Correction orthographique")
    fr.check()
    en.check()
    close.click()
    expect(errors).to_have_text(["orthograffe", "writting"], timeout=20000)
    page.locator("#languageSelect").select_option("en")
    settings.click()
    expect(page.locator(".spellcheck-settings:not(.attachment-settings) legend")).to_have_text("Spellcheck")
    expect(fr).to_be_checked()
    expect(en).to_be_checked()
    fr.uncheck()
    en.uncheck()
    close.click()
    expect(errors).to_have_count(0)
    page.reload()
    open_file(page, "Langues.md")
    settings.click()
    expect(fr).not_to_be_checked()
    expect(en).not_to_be_checked()
    assert (vault / "Langues.md").read_bytes() == NOTE_LANGUAGES.encode()
    print("PASS: Paramètres FR/EN, erreurs dans les deux dictionnaires, désactivation persistée", flush=True)


def rename(page, vault, _):
    open_file(page, "A.md")
    open_file(page, "B.md", new_tab=True)
    tab(page, "A.md").click()
    item(page, "B.md").click(button="right")
    page.locator("#fileContextMenu").get_by_role("menuitem", name="Renommer").click()
    field = page.locator("#noteList .rename-input")
    expect(field).to_be_focused()
    expect(field).to_have_value("B")
    field.fill("Bis")
    field.press("Enter")
    links = page.locator("#linkUpdateDialog")
    expect(links).to_be_visible()
    expect(links).to_contain_text("1 note contient un lien")
    links.get_by_role("button", name="Mettre à jour", exact=True).click()
    expect(item(page, "Bis.md")).to_be_visible()
    expect(page.locator("#toast")).to_contain_text("Liens mis à jour dans 1 note.")
    expect(tab(page, "Bis.md")).to_have_attribute("aria-selected", "false")
    expect(tab(page, "A.md")).to_have_attribute("aria-selected", "true")
    assert not (vault / "B.md").exists() and (vault / "Bis.md").read_bytes().startswith(b"---\nphase: ready")
    original_a = b"Alpha Beta\n\n[[C|Voir C]]\n\n[[Bis|Vers B]]\n"
    assert (vault / "A.md").read_bytes() == original_a
    expect(page.locator("#editorView .cm-content")).to_contain_text("Bis|Ve")
    print("PASS: menu contextuel Renommer en arrière-plan, liens entrants mis à jour, note ouverte rechargée", flush=True)

    item(page, "A.md").focus()
    page.keyboard.press("F2")
    field.fill("Alpha")
    field.press("Enter")
    expect(tab(page, "Alpha.md")).to_have_attribute("aria-selected", "true")
    expect(page.locator("#noteTitle")).to_have_text("Alpha.md")
    assert (vault / "Alpha.md").read_bytes() == original_a and not (vault / "A.md").exists()

    name = page.locator("#noteTitle .note-crumb-name")
    header = page.locator("#noteTitle .rename-input")
    name.click()
    expect(header).to_be_focused()
    header.fill("Autre")
    header.press("Escape")
    expect(name).to_have_text("Alpha.md")
    name.click()
    header.fill("COM1")
    header.press("Enter")
    expect(page.locator("#toast")).to_contain_text("Nom invalide")
    assert (vault / "Alpha.md").exists() and not (vault / "Autre.md").exists()
    print("PASS: F2 sur la note active ; en-tête : Échap annule, nom réservé refusé", flush=True)

    folder(page, "Dossier").click()
    open_file(page, "Dossier/D.md")
    expect(page.locator("#noteTitle")).to_have_text("Dossier/D.md")
    folder(page, "Dossier").click()
    expect(folder(page, "Dossier")).to_have_attribute("aria-expanded", "false")
    page.locator("#noteTitle .note-crumb", has_text="Dossier").click()
    expect(folder(page, "Dossier")).to_be_focused()
    expect(folder(page, "Dossier")).to_have_attribute("aria-expanded", "true")
    name.click()
    header.fill("E")
    header.press("Enter")
    expect(links).to_contain_text("1 note contient un lien")
    links.get_by_role("button", name="Ne pas mettre à jour").click()
    expect(page.locator("#noteTitle")).to_have_text("Dossier/E.md")
    expect(tab(page, "Dossier/E.md")).to_have_attribute("aria-selected", "true")
    assert (vault / "Dossier/E.md").read_bytes() == b"# Delta\n"
    assert (vault / "Lien.md").read_bytes() == b"[[Dossier/D]]\n"
    print("PASS: chemin cliquable révèle le dossier ; renommage depuis l’en-tête, liens laissés sur demande", flush=True)


def history(page, vault, _):
    back = page.locator('#editorView .nav-history-btn[data-nav="back"]')
    forward = page.locator('#editorView .nav-history-btn[data-nav="forward"]')
    open_file(page, "A.md")
    expect(back).to_be_disabled()
    expect(forward).to_be_disabled()
    open_file(page, "B.md")
    open_file(page, "C.md")
    count_tabs(page, 1)
    back.click()
    expect(tab(page, "B.md")).to_have_attribute("aria-selected", "true")
    expect(forward).to_be_enabled()
    page.keyboard.press("Control+Alt+ArrowLeft")
    expect(tab(page, "A.md")).to_have_attribute("aria-selected", "true")
    expect(back).to_be_disabled()
    forward.click()
    expect(tab(page, "B.md")).to_have_attribute("aria-selected", "true")
    open_file(page, "pixel.png")
    attachment_forward = page.locator('#attachmentView .nav-history-btn[data-nav="forward"]')
    expect(attachment_forward).to_be_disabled()
    page.locator('#attachmentView .nav-history-btn[data-nav="back"]').click()
    expect(tab(page, "B.md")).to_have_attribute("aria-selected", "true")
    count_tabs(page, 1)
    print("PASS: Précédent/Suivant dans l’onglet, Ctrl+Alt+←, historique suivant effacé, pièce jointe incluse", flush=True)

    page.locator("#dashboardBtn").click()
    panel = page.locator("#dashboard-panel")
    panel.get_by_role("button", name="Navigateur", exact=True).click()
    panel.locator(".dashboard-field-query input").fill("C.md")
    panel.locator(".dashboard-results .dashboard-file").get_by_role("button").first.click()
    expect(tab(page, "C.md")).to_have_attribute("aria-selected", "true")
    expect(tab(page, "B.md")).to_have_count(1)
    expect(tab(page, "Dashboard Navigator")).to_have_count(1)
    count_tabs(page, 3)
    print("PASS: un résultat du Dashboard s’ouvre dans un nouvel onglet sans remplacer la note ouverte", flush=True)


PLAN_FILLER = "".join(f"Ligne {i}\n\n" for i in range(1, 41))
NOTE_PLAN = (
    "---\ntitle: Plan\n---\n# Intro\n\nUn deux trois.\n\n```md\n# Faux titre\n```\n\n## Section B\n"
    + PLAN_FILLER + "\n### Détail C\n" + PLAN_FILLER
)


def outline(page, vault, _):
    body = NOTE_PLAN.split("---\n", 2)[2]
    words = len(re.findall(r"[^\W_]+(?:['’._-][^\W_]+)*", body))
    chars = len(body.replace("\n", ""))
    count = page.locator("#wordCount")
    items = page.locator("#noteList .outline-item")
    active_line = page.locator(".cm-activeLine")
    open_file(page, "A.md")
    open_file(page, "Plan.md", new_tab=True)
    mode(page, "edit")
    expect(count).to_have_text(f"{words} mots · {chars} caractères")
    page.locator(".cm-content").focus()
    page.keyboard.press("Control+Home")
    for _ in range(3):
        page.keyboard.press("ArrowDown")
    page.keyboard.press("Home")
    page.keyboard.press("Shift+End")
    expect(count).to_have_text("1 mot · 7 caractères")
    expect(count).to_have_class(re.compile(r"\bis-selection\b"))
    print("PASS: compteur note hors frontmatter puis sélection, singulier FR", flush=True)

    page.locator("#viewOutlineBtn").click()
    expect(page.locator("#viewOutlineBtn")).to_have_attribute("aria-pressed", "true")
    expect(items).to_have_text(["Intro", "Section B", "Détail C"])
    expect(items.nth(0)).to_have_attribute("aria-current", "location")
    items.nth(2).click()
    expect(page.locator(".cm-content")).to_be_focused()
    expect(active_line).to_have_text("### Détail C")
    expect(items.nth(2)).to_have_attribute("aria-current", "location")
    items.nth(2).focus()
    page.keyboard.press("ArrowUp")
    expect(items.nth(1)).to_be_focused()
    page.keyboard.press("Enter")
    expect(active_line).to_have_text("## Section B")
    expect(items.nth(1)).to_have_attribute("aria-current", "location")
    page.keyboard.press("Control+End")
    page.keyboard.insert_text("\n## Nouveau")
    expect(items).to_have_text(["Intro", "Section B", "Détail C", "Nouveau"])
    expect(items.nth(3)).to_have_attribute("aria-current", "location")
    print("PASS: plan sans titre de code/frontmatter, clic et Entrée placent le curseur, mise à jour à la saisie", flush=True)

    mode(page, "view")
    expect(page.locator("#preview > h3")).to_have_text("Détail C")
    items.nth(2).click()
    page.wait_for_function(
        "() => { const pane = document.getElementById('previewPane');"
        " const h = document.querySelector('#preview > h3');"
        " return pane.scrollTop > 0 && Math.abs(h.getBoundingClientRect().top - pane.getBoundingClientRect().top) < 40; }"
    )
    expect(items.nth(2)).to_have_attribute("aria-current", "location")
    print("PASS: Lecture — clic sur un titre fait défiler l’aperçu", flush=True)

    tab(page, "A.md").click()
    expect(page.locator("#viewOutlineBtn")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#noteList .outline-empty")).to_have_text("Aucun titre dans cette note.")
    page.locator("#languageSelect").select_option("en")
    expect(page.locator("#noteList .outline-empty")).to_have_text("No headings in this note.")
    expect(count).to_have_text(re.compile(r"^\d+ words · \d+ characters$"))
    page.locator("#dashboardBtn").click()
    expect(page.locator("#noteList .outline-empty")).to_have_text("No open note. Open a note to see its outline.")
    print("PASS: changement de note, état vide, EN, Dashboard sans note", flush=True)


NOTE_LANGUAGES = "Une orthograffe.\n\nThe teacher is writting.\n"


def links(page, vault, requests):
    outgoing = page.locator("#outgoingList li")
    open_file(page, "A.md")
    open_file(page, "Projet.md", new_tab=True)
    expect(page.locator("#outgoingCount")).to_have_text("(3)")
    expect(outgoing).to_have_text(["B ×2", "Absent", "pixel.png"])
    expect(outgoing.nth(1).locator(".link-unresolved")).to_be_visible()
    expect(page.locator("#backlinksStatus")).to_have_text("Aucun lien entrant pour cette note.")
    outgoing.nth(0).get_by_role("button").click(modifiers=["Control"])
    expect(tab(page, "B.md")).to_have_attribute("aria-selected", "true")
    count_tabs(page, 3)
    tab(page, "Projet.md").click()
    print("PASS: liens sortants dédupliqués, non résolu grisé, Ctrl+clic → nouvel onglet", flush=True)

    assert not any(path == "/api/links/mentions" for _, path in requests), "collapsed mentions must not scan"
    page.locator("#mentionsSection > summary").click()
    snippet = page.locator("#mentionsList .mention-snippet")
    expect(snippet).to_have_text(["Le projet avance."])
    expect(page.locator("#mentionsCount")).to_have_text("(1)")
    expect(snippet.locator("mark")).to_have_text("projet")
    with page.expect_response(lambda r: r.request.method == "POST" and urlsplit(r.url).path == "/api/links/mentions/link") as reply:
        page.locator("#mentionsList .mention-link").press("Enter")
    assert reply.value.status == 200, reply.value.status
    expect(page.locator("#mentionsStatus")).to_have_text("Aucune mention non liée.")
    expect(page.locator("#backlinksList button")).to_contain_text(["Journal.md"])
    expect(page.locator("#backlinksCount")).to_have_text("(1)")
    assert (vault / "Journal.md").read_bytes() == b"Le [[Projet|projet]] avance.\r\n\r\n```\r\nProjet\r\n```\r\n"
    print("PASS: mention trouvée hors code, « Lier » au clavier, écriture CRLF préservée, liens entrants actualisés", flush=True)

    page.locator("#languageSelect").select_option("en")
    expect(page.locator("#mentionsSection > summary")).to_contain_text("Unlinked mentions")
    expect(page.locator("#mentionsStatus")).to_have_text("No unlinked mentions.")
    expect(page.locator("#outgoingSection > summary")).to_contain_text("Outgoing links")
    print("PASS: libellés EN", flush=True)


TRANSFER_JS = """({ kind, files, text }) => {
  const data = new DataTransfer();
  for (const { bytes, name, type } of files) data.items.add(new File([new Uint8Array(bytes)], name, { type }));
  if (text) data.setData('text/plain', text);
  const content = document.querySelector('.cm-content');
  if (kind === 'paste') {
    return content.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }
  const lines = content.querySelectorAll('.cm-line');
  const rect = lines[lines.length - 1].getBoundingClientRect();
  const at = { clientX: rect.left + 4, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true, dataTransfer: data };
  content.dispatchEvent(new DragEvent('dragover', at));
  return content.dispatchEvent(new DragEvent('drop', at));
}"""


def transfer(page, kind, files, *, text="", saves=1):
    payload = {"kind": kind, "text": text, "files": [
        {"bytes": list(data), "name": name, "type": mime} for name, mime, data in files]}
    if not saves:
        return page.evaluate(TRANSFER_JS, payload)
    with page.expect_response(lambda r: r.request.method == "POST" and urlsplit(r.url).path == "/api/attachments") as reply:
        not_prevented = page.evaluate(TRANSFER_JS, payload)
    assert reply.value.status == 201, reply.value.status
    assert not_prevented is False, "the editor must take over the image event"
    return reply.value.json()["relativePath"]


def rendered_image(page, selector, path):
    image = page.locator(selector)
    expect(image).to_have_count(1)
    expect(image).to_have_attribute("data-vault-asset", path)
    page.wait_for_function(
        "img => img.complete && img.naturalWidth > 0 && img.src.startsWith('blob:')",
        arg=image.element_handle(),
    )


def paste_image(page, vault, _):
    note = vault / "Notes/Img.md"
    toast = page.locator("#toast")
    folder(page, "Notes").click()
    open_file(page, "Notes/Img.md")
    mode(page, "live")
    page.locator(".cm-content").focus()
    page.keyboard.press("Control+End")
    pasted = transfer(page, "paste", [("image.png", "image/png", PIXEL)])
    assert re.fullmatch(r"Notes/Pasted image \d{14}\.png", pasted), pasted
    assert (vault / pasted).read_bytes() == PIXEL
    link = pasted.split("/")[-1]
    save(page, "Notes/Img.md")
    assert note.read_text(encoding="utf-8") == f"# Img\n\nDébut\n![[{link}]]"
    # The pasted image renders (bytes via the authenticated attachment API → blob URL).
    page.keyboard.press("Control+Home")
    rendered_image(page, ".cm-content .lp-image-embed img.vault-image", pasted)
    mode(page, "view")
    rendered_image(page, "#preview img.vault-image", pasted)
    mode(page, "live")
    page.locator(".cm-content").focus()
    page.keyboard.press("Control+End")
    expect(page.locator(".cm-content .lp-image-embed")).to_have_count(0)
    print("PASS: image collée affichée en Live Preview (hors ligne active) et en Lecture (<img> blob, naturalWidth > 0)", flush=True)
    page.keyboard.press("Control+z")
    save(page, "Notes/Img.md")
    assert note.read_text(encoding="utf-8") == "# Img\n\nDébut\n"
    assert (vault / pasted).read_bytes() == PIXEL
    print("PASS: Live Preview — collage PNG → fichier dans le dossier de la note + ![[Pasted image …]], Ctrl+Z retire le lien seul", flush=True)

    # A clipboard that also carries text (spreadsheet cells) keeps the normal text paste.
    assert transfer(page, "paste", [("image.png", "image/png", PIXEL)], text="cellule", saves=0) is False
    expect(page.locator(".cm-content")).to_contain_text("cellule")
    page.keyboard.press("Control+z")

    mode(page, "edit")
    dropped = transfer(page, "drop", [("pixel.png", "image/png", PIXEL), ("schema.svg", "image/svg+xml", b"<svg/>")])
    assert dropped == "Notes/pixel.png", dropped
    expect(toast).to_have_text("Type de fichier non pris en charge : PNG, JPEG, GIF, WebP ou BMP uniquement.")
    save(page, "Notes/Img.md")
    # pixel.png also exists at the root: the link needs the vault path.
    assert note.read_text(encoding="utf-8") == "# Img\n\nDébut\n![[Notes/pixel.png]]"
    assert (vault / "pixel.png").read_bytes() == PIXEL and not (vault / "Notes/schema.svg").exists()
    again = transfer(page, "drop", [("pixel.png", "image/png", PIXEL)])
    assert again == "Notes/pixel 1.png", again
    print("PASS: Édition — dépôt garde le nom, lien désambiguïsé, SVG refusé (toast), aucun écrasement (pixel 1.png)", flush=True)

    page.locator("#settingsBtn").click()
    page.locator('input[name="attachmentFolderMode"][value="folder"]').check()
    page.locator("#attachmentSubfolder").fill("../dehors")
    page.locator("#attachmentSubfolder").press("Enter")
    expect(page.locator("#attachmentFolderStatus")).to_contain_text("Chemin relatif au vault attendu")
    page.locator("#attachmentSubfolder").fill("media/img")
    page.locator("#attachmentSubfolder").press("Enter")
    expect(page.locator("#attachmentFolderStatus")).to_have_text("")
    page.locator("#settingsCloseBtn").click()
    mode(page, "split")
    page.locator(".cm-content").focus()
    page.keyboard.press("Control+End")
    fixed = transfer(page, "paste", [("image.png", "image/png", PIXEL)])
    assert re.fullmatch(r"media/img/Pasted image \d{14}\.png", fixed), fixed
    name = fixed.split("/")[-1]
    target = fixed if (vault / "Notes" / name).exists() else name
    save(page, "Notes/Img.md")
    assert note.read_text(encoding="utf-8").endswith(f"![[{target}]]"), note.read_text(encoding="utf-8")
    assert json.loads(page.evaluate("localStorage.getItem('attachmentFolder.v1')")) == {"mode": "folder", "folder": "media/img"}
    rendered_image(page, f'#preview img.vault-image[data-vault-asset="{fixed}"]', fixed)
    rendered_image(page, '#preview img.vault-image[data-vault-asset="Notes/pixel.png"]', "Notes/pixel.png")
    print("PASS: Split — sous-dossier fixe créé à la demande, chemin invalide refusé, préférence locale", flush=True)


NOTE_PROPS = "---\ntitle: Ancien\n# garde\ndone: false\ntags:\n  - alpha\n---\n# Corps\n"


def properties(page, vault, _):
    note = vault / "Props.md"
    form = page.locator(".cm-content .lp-properties")
    open_file(page, "Props.md")
    mode(page, "live")
    expect(form.locator(".properties-count")).to_have_text("3")
    expect(page.locator(".cm-content")).not_to_contain_text("title: Ancien")
    title = form.get_by_label("Valeur de « title »", exact=True)
    expect(title).to_have_value("Ancien")
    title.fill("Nouveau: oui")
    title.press("Enter")
    expect(title).to_be_focused()
    form.get_by_label("Valeur de « done »", exact=True).check()
    chip = form.locator(".property-chip-input")
    chip.fill("#beta")
    chip.press("Enter")
    expect(form.locator(".property-chip-text")).to_have_text(["alpha", "beta"])
    expect(chip).to_be_focused()
    save(page, "Props.md")
    expected = "---\ntitle: \"Nouveau: oui\"\n# garde\ndone: true\ntags:\n  - alpha\n  - beta\n---\n# Corps\n"
    assert note.read_text(encoding="utf-8") == expected, note.read_text(encoding="utf-8")
    print("PASS: Live — texte (citation YAML), case à cocher et tag modifiés, commentaire et ordre préservés sur disque", flush=True)

    # Typing at the very start lands in the body, never inside the hidden YAML.
    page.locator(".cm-content .cm-line", has_text="Corps").click()
    page.keyboard.press("Control+Home")
    page.keyboard.insert_text("X")
    expect(page.locator(".cm-content .cm-activeLine")).to_have_text("X# Corps")
    page.keyboard.press("Control+z")
    page.keyboard.press("Control+z")
    save(page, "Props.md")
    assert note.read_text(encoding="utf-8") == expected.replace("  - beta\n", ""), note.read_text(encoding="utf-8")
    expect(form.locator(".property-chip-text")).to_have_text(["alpha"])
    print("PASS: saisie hors YAML puis Ctrl+Z annule une modification de propriété à la fois", flush=True)

    form.locator(".properties-add-btn").click()
    form.get_by_label("Nom de la propriété").last.fill("note")
    form.locator(".property-type-select").select_option("number")
    form.locator(".properties-add-form button[type=submit]").click()
    expect(form.get_by_label("Valeur de « note »", exact=True)).to_have_value("0")
    form.get_by_label("Supprimer la propriété « title »", exact=True).click()
    expect(form.locator(".properties-count")).to_have_text("3")
    save(page, "Props.md")
    assert note.read_text(encoding="utf-8") == (
        "---\n# garde\ndone: true\ntags:\n  - alpha\nnote: 0\n---\n# Corps\n"), note.read_text(encoding="utf-8")
    print("PASS: ajout d’une propriété nombre et suppression d’une clé", flush=True)

    mode(page, "view")
    panel = page.locator("#previewProperties")
    expect(panel).to_be_visible()
    expect(panel.get_by_label("Valeur de « done »", exact=True)).to_be_checked()
    expect(page.locator("#preview")).not_to_contain_text("garde")
    mode(page, "split")
    expect(panel.get_by_label("Valeur de « done »", exact=True)).to_be_disabled()
    expect(page.locator(".cm-content")).to_contain_text("done: true")
    mode(page, "edit")
    expect(page.locator(".cm-content")).to_contain_text("# garde")
    print("PASS: Lecture (formulaire), Split (lecture seule + YAML brut), Édition (YAML brut)", flush=True)


NOTE_MATHS = (
    "# Maths\n\nEuler $e^{i\\pi}+1=0$ et `$code$` puis prix $5 and $6.\n\n"
    "$$\n\\int_0^1 x\\,dx = \\frac{1}{2}\n$$\n\n"
    "```mermaid\ngraph TD\n  A[Début] --> B[Fin]\n```\n\n"
    "Mauvais $\\frac{1$ ici.\n\n"
    "```mermaid\nnonsense diagram\n  x -> y\n```\n\nFin.\n"
)
CSP_PROBE = (
    "() => { window.__cspViolations = [];"
    " document.addEventListener('securitypolicyviolation',"
    " (e) => window.__cspViolations.push(e.violatedDirective + ' ' + e.blockedURI)); }"
)


def mermaid_math(page, vault, _):
    console = []
    page.on("console", lambda msg: console.append(msg.text) if msg.type == "error" else None)
    page.evaluate(CSP_PROBE)
    preview = page.locator("#preview")
    open_file(page, "Maths.md")
    mode(page, "view")
    expect(preview.locator(".mermaid-block svg")).to_have_count(1)
    expect(preview.locator(".mermaid-block svg")).to_contain_text("Début")
    expect(preview.locator(".math-inline .katex")).to_have_count(1)
    expect(preview.locator(".math-display .katex-display")).to_have_count(1)
    expect(preview.locator("p > code")).to_have_text(["$code$"])
    expect(preview).to_contain_text("prix $5 and $6")
    expect(preview.locator(".mermaid-error .rich-error-message")).to_contain_text("Diagramme Mermaid invalide")
    expect(preview.locator(".mermaid-error .rich-error-source")).to_have_text("nonsense diagram\n  x -> y")
    expect(preview.locator(".math-error .rich-error-message")).to_contain_text("Formule invalide")
    expect(preview.locator(".math-error .rich-error-source")).to_have_text("\\frac{1")
    page.wait_for_function(
        "() => [...document.fonts].some((f) => f.family.replace(/\"/g, '') === 'KaTeX_Main' && f.status === 'loaded')"
    )
    print("PASS: Lecture — SVG Mermaid, KaTeX inline + display (polices locales), $5/$6 et code intacts, erreurs avec source", flush=True)

    block = preview.locator(".mermaid-block").first
    expect(block).to_have_attribute("data-mermaid-theme", re.compile("^(default|dark)$"))
    page.locator("#settingsBtn").click()
    page.locator("#themeSelect").select_option("dark")
    page.locator("#settingsCloseBtn").click()
    expect(block).to_have_attribute("data-mermaid-theme", "dark")
    expect(block.locator("svg")).to_have_count(1)
    page.locator("#settingsBtn").click()
    page.locator("#themeSelect").select_option("light")
    page.locator("#settingsCloseBtn").click()
    expect(block).to_have_attribute("data-mermaid-theme", "default")
    print("PASS: Mermaid re-rendu au changement de thème (sombre → clair)", flush=True)

    mode(page, "live")
    content = page.locator(".cm-content")
    content.focus()
    page.keyboard.press("Control+End")
    expect(content.locator(".lp-mermaid svg")).to_have_count(1)
    expect(content.locator(".lp-mermaid .mermaid-error")).to_have_count(1)
    expect(content.locator(".lp-math .katex")).to_have_count(2)
    expect(content.locator(".lp-math-block .katex-display")).to_have_count(1)
    expect(content.locator(".lp-math .math-error")).to_have_count(1)
    page.locator(".cm-line", has_text="Euler").click()
    expect(page.locator(".cm-activeLine")).to_contain_text("$e^{i\\pi}+1=0$")
    expect(page.locator(".cm-activeLine .lp-math")).to_have_count(0)
    expect(content.locator(".lp-math .katex")).to_have_count(1)
    content.locator(".lp-math-block").click()
    expect(content.locator(".lp-math-block")).to_have_count(0)
    expect(content).to_contain_text("\\int_0^1 x\\,dx = \\frac{1}{2}")
    content.locator(".lp-mermaid svg").click()
    expect(content.locator(".lp-mermaid svg")).to_have_count(0)
    expect(content.locator(".lp-math-block .katex-display")).to_have_count(1)
    content.locator(".cm-line", has_text="A[Début] --> B[Fin]").click()
    page.keyboard.press("End")
    page.keyboard.type(" --> C")
    expect(page.locator(".cm-activeLine")).to_contain_text("B[Fin] --> C")
    page.keyboard.press("Control+End")
    expect(content.locator(".lp-mermaid svg")).to_have_count(1)
    expect(content.locator(".lp-mermaid svg")).to_contain_text("C")
    print("PASS: Live Preview — rendu hors curseur, source sous le curseur (inline, $$, mermaid), saisie puis re-rendu", flush=True)

    mode(page, "split")
    expect(preview.locator(".mermaid-block svg")).to_have_count(1)
    expect(preview.locator(".math-display .katex-display")).to_have_count(1)
    page.locator("#languageSelect").select_option("en")
    mode(page, "view")
    expect(preview.locator(".mermaid-error .rich-error-message")).to_contain_text("Invalid Mermaid diagram")
    expect(preview.locator(".math-error .rich-error-message")).to_contain_text("Invalid formula")
    print("PASS: Split rendu, messages d’erreur EN", flush=True)

    violations = page.evaluate("window.__cspViolations")
    assert violations == [], violations
    csp = [text for text in console if "Content Security Policy" in text]
    assert csp == [], csp
    print("PASS: aucune violation CSP (script/style/font) ni erreur console CSP", flush=True)

def move_note(page, vault, _):
    folder(page, "Tools").click()
    item(page, "Tools/mermaid.md").click(button="right")
    page.locator("#fileContextMenu").get_by_role("menuitem", name="Déplacer vers…").click()
    dialog = page.locator("#moveDialog")
    expect(dialog).to_be_visible()
    expect(page.locator("#moveSource")).to_have_text("Tools/mermaid.md")
    page.locator("#moveInput").fill("zzz_Perso/tests")
    expect(page.locator("#moveFolders").get_by_role("option").first).to_have_text("zzz_Perso/tests")
    page.locator("#moveInput").press("Enter")
    links = page.locator("#linkUpdateDialog")
    expect(links).to_be_visible()
    links.get_by_role("button", name="Mettre à jour", exact=True).click()
    expect(dialog).to_be_hidden()
    expect(links).to_be_hidden()
    assert (vault / "zzz_Perso/tests/mermaid.md").exists() and not (vault / "Tools/mermaid.md").exists()
    expect(page.locator("#noteTitle")).to_have_text("zzz_Perso/tests/mermaid.md")
    print("PASS: Déplacer vers… depuis le menu, question des liens, note déplacée et dialogue fermé", flush=True)


def copy_note(page, vault, _):
    folder(page, "Tools").click()
    source = (vault / "Tools/mermaid.md").read_bytes()
    for expected in ("Tools/mermaid 1.md", "Tools/mermaid 1 (2).md"):
        item(page, "Tools/mermaid.md").click(button="right")
        page.locator("#fileContextMenu").get_by_role("menuitem", name="Faire une copie").click()
        expect(tab(page, expected)).to_have_attribute("aria-selected", "true")
        assert (vault / expected).read_bytes() == source
    assert (vault / "Tools/mermaid.md").read_bytes() == source
    print("PASS: Faire une copie : même dossier, contenu identique, suffixe sans écrasement, copie ouverte", flush=True)


def rename_folder_file(page, vault, _):
    folder(page, "Tools").click()
    open_file(page, "Tools/mermaid.md")
    menu = page.locator("#fileContextMenu")
    folder(page, "Tools").click(button="right")
    menu.get_by_role("menuitem", name="Renommer").click()
    field = page.locator("#noteList .rename-input")
    expect(field).to_be_focused()
    expect(field).to_have_value("Tools")
    field.fill("Outils")
    field.press("Enter")
    expect(tab(page, "Outils/mermaid.md")).to_have_attribute("aria-selected", "true")
    assert (vault / "Outils/mermaid.md").exists() and not (vault / "Tools").exists()
    assert (vault / "Lien.md").read_text(encoding="utf-8") == "[[mermaid]] [[Outils/mermaid]] ![[pixel.png]]\n"
    print("PASS: renommer un dossier depuis le clic droit : onglet suivi, liens mis à jour", flush=True)

    item(page, "pixel.png").click(button="right")
    menu.get_by_role("menuitem", name="Renommer").click()
    expect(field).to_have_value("pixel")
    field.fill("photo")
    field.press("Enter")
    expect(item(page, "photo.png")).to_be_visible()
    assert (vault / "photo.png").read_bytes() == PIXEL and not (vault / "pixel.png").exists()
    assert (vault / "Lien.md").read_text(encoding="utf-8") == "[[mermaid]] [[Outils/mermaid]] ![[photo.png]]\n"
    print("PASS: renommer une pièce jointe : extension conservée, embeds mis à jour", flush=True)


SCENARIOS = {case.__name__: case for case in (
    tab_state, tabs_and_links, conflict, dashboard, excalidraw, new_note,
    folders_mouse, folders_touch, external_link, spelling, rename, history, outline, links, paste_image,
    properties, mermaid_math, move_note, copy_note, rename_folder_file,
)}


def seed(vault, scenario):
    (vault / "Vide").mkdir()
    (vault / "A.md").write_bytes(
        (b"---\nphase: ready\n---\n\n# Alpha\n\n#qa\n" if scenario == "dashboard"
         else b"Alpha Beta\n\n[[C|Voir C]]\n\n[[B|Vers B]]\n")
    )
    (vault / "B.md").write_bytes(b"---\nphase: ready\n---\n\n# Bravo\n\n#qa #exclude\n")
    (vault / "C.md").write_bytes(b"---\nphase: pending\n---\n\n# Charlie\n\n#qa\n")
    (vault / "opaque.bin").write_bytes(b"Unknown to the app\n")
    (vault / "pixel.png").write_bytes(PIXEL)
    # Give C a stable, distinctly newer timestamp than the other fixtures.
    for name in ("A.md", "B.md", "C.md", "opaque.bin", "pixel.png"):
        stamp = 1_767_225_600 if name == "C.md" else 1_735_689_600
        os.utime(vault / name, (stamp, stamp))
    if scenario == "excalidraw":
        shutil.copyfile(ROOT / "tests/fixtures/atelier-dessin.md", vault / "Atelier.md")
    if scenario == "spelling":
        (vault / "Langues.md").write_bytes(NOTE_LANGUAGES.encode())
    if scenario == "outline":
        (vault / "Plan.md").write_bytes(NOTE_PLAN.encode())
    if scenario == "links":
        (vault / "Projet.md").write_bytes(b"# Projet\n\n[[B]] [[Absent]] ![[pixel.png]] [[b]]\n")
        (vault / "Journal.md").write_bytes(b"Le projet avance.\r\n\r\n```\r\nProjet\r\n```\r\n")
    if scenario == "rename":
        (vault / "Dossier").mkdir()
        (vault / "Dossier/D.md").write_bytes(b"# Delta\n")
        (vault / "Lien.md").write_bytes(b"[[Dossier/D]]\n")
    if scenario == "paste_image":
        (vault / "Notes").mkdir()
        (vault / "Notes/Img.md").write_bytes("# Img\n\nDébut\n".encode())
    if scenario == "properties":
        (vault / "Props.md").write_bytes(NOTE_PROPS.encode())
    if scenario == "mermaid_math":
        (vault / "Maths.md").write_bytes(NOTE_MATHS.encode())
    if scenario in ("move_note", "copy_note", "rename_folder_file"):
        (vault / "Tools").mkdir()
        (vault / "Tools/mermaid.md").write_bytes(b"# Mermaid\n\n```mermaid\ngraph TD; A-->B\n```\n")
        (vault / "zzz_Perso/tests").mkdir(parents=True)
        (vault / "Lien.md").write_bytes(
            b"[[mermaid]] [[Tools/mermaid]] ![[pixel.png]]\n" if scenario == "rename_folder_file" else b"[[mermaid]]\n"
        )


def run_scenario(browser, case):
    with SUPPORT["fixture"]() as (endpoint, token, vault):
        verify_server(endpoint)
        seed(vault, case.__name__)
        with SUPPORT["browser_site"](endpoint) as (origin, _):
            touch = case is folders_touch
            context = browser.new_context(
                viewport={"width": 580 if touch else 1380, "height": 900}, has_touch=touch,
                service_workers="block",
            )
            try:
                page = context.new_page()
                page.set_default_timeout(10000)
                requests, errors = [], []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.on("request", lambda req: requests.append((req.method, urlsplit(req.url).path)))
                page.route(
                    lambda url: urlsplit(url).scheme in {"http", "https"} and not url.startswith(origin + "/"),
                    lambda route: route.abort(),
                )

                def serve_document(route):
                    response = route.fetch(max_redirects=0)
                    route.fulfill(response=response, headers={**response.headers, "content-security-policy": WEB_CSP})

                page.route(origin + "/", serve_document)
                page.add_init_script(
                    f"if (window === window.top && location.origin === {json.dumps(origin)}) "
                    f"localStorage.setItem('serverToken', {json.dumps(token)});"
                )
                try:
                    page.goto(origin)
                    expect(page.locator("#appVersion")).to_contain_text(VERSION)
                    expect(item(page, "A.md")).to_be_visible()
                    case(page, vault, requests)
                finally:
                    for error in errors:
                        print(f"BROWSER PAGE ERROR: {error.replace(token, '[redacted]')}", flush=True)
                assert errors == [], errors
            except Exception:
                # Playwright's failure snapshots can include the token input.
                print(format_exc().replace(token, "[redacted]"), flush=True)
                return False
            finally:
                context.close()
    return True


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("scenarios", nargs="*", metavar="SCENARIO", help=", ".join(SCENARIOS))
    args = parser.parse_args()
    names = args.scenarios or list(SCENARIOS)
    invalid = set(names) - SCENARIOS.keys()
    if invalid:
        parser.error(f"unknown scenarios: {', '.join(sorted(invalid))}")
    MODULES["current_bundle"]()
    failed = []
    with sync_playwright() as playwright, temporary_profile() as profile:
        with MODULES["isolated_edge"](playwright, profile, "msedge") as browser:
            for name in names:
                print(f"RUN: {name} (isolated HTTP {VERSION})", flush=True)
                if not run_scenario(browser, SCENARIOS[name]):
                    failed.append(name)
    print(f"V4 app-level: {len(names) - len(failed)}/{len(names)} passed; failures: {', '.join(failed) or 'none'}")
    raise SystemExit(bool(failed))

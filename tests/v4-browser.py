"""V4 app-level TNR on isolated loopback fixtures (Playwright + installed Edge).

Build the 0.7.5 frontend and server first; then run python tests/v4-browser.py.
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
    print("PASS: stats exactes, modifiés/ouverts/favoris, filtres combinés, fichier inconnu list-only", flush=True)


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
    title.fill("A")
    create.click()
    expect(tab(page, "A (2).md")).to_have_attribute("aria-selected", "true")
    assert (vault / "A.md").read_bytes() == original
    assert posts(requests, "/api/notes") == 3
    print("PASS: Annuler vide/valide et Échap sans POST ; racine, dossier vide et homonyme sans écrasement", flush=True)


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
    open_file(page, "A.md")
    page.locator("#moveNoteBtn").click()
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
    assert selection(page) == "Alpha"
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
    expect(page.locator(".spellcheck-settings legend")).to_have_text("Correction orthographique")
    fr.check()
    en.check()
    close.click()
    expect(errors).to_have_text(["orthograffe", "writting"], timeout=20000)
    page.locator("#languageSelect").select_option("en")
    settings.click()
    expect(page.locator(".spellcheck-settings legend")).to_have_text("Spellcheck")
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


NOTE_LANGUAGES = "Une orthograffe.\n\nThe teacher is writting.\n"
SCENARIOS = {case.__name__: case for case in (
    tab_state, tabs_and_links, conflict, dashboard, excalidraw, new_note,
    folders_mouse, folders_touch, external_link, spelling,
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

"""Top-bar creation TNR on built Vite assets and isolated loopback fixtures."""
from pathlib import Path
from runpy import run_path

from playwright.sync_api import expect, sync_playwright


SUPPORT = run_path(str(Path(__file__).with_name("utility-tabs-browser.py")))
V4, MODULES = SUPPORT["V4"], SUPPORT["MODULES"]
BUTTONS = ("topNewExcalidrawBtn", "topNewDrawioBtn", "topImportDiagramBtn", "topNewNoteBtn")
FR = ("Nouvel Excalidraw", "Nouveau draw.io", "Importer un fichier de diagramme…", "Nouvelle note")
EN = ("New Excalidraw", "New Draw.io", "Import a diagram file…", "New Note")


def check_group(page, name, labels):
    group = page.get_by_role("group", name=name, exact=True)
    expect(page.locator(".top-navigation-actions + .top-create-actions + #searchBtn")).to_have_count(1)
    assert group.get_by_role("button").evaluate_all("(buttons) => buttons.map(b => b.id)") == list(BUTTONS)
    for label in labels:
        expect(group.get_by_role("button", name=label, exact=True)).to_be_visible()
    return group


def create_from_toolbar(page, vault, _requests):
    filename = vault / "A.md"
    original = filename.read_bytes()
    V4["open_file"](page, "A.md")
    V4["mode"](page, "view")
    check_group(page, "Créer ou importer", FR)
    dialog = page.locator("#diagramDialog")
    path_input = page.locator("#diagramPath")
    for button, ext in zip(BUTTONS, ("excalidraw", "drawio")):
        page.locator(f"#{button}").focus()
        page.keyboard.press("Enter")
        expect(path_input).to_be_focused()
        assert path_input.input_value().endswith("." + ext)
        path = f"QA-top.{ext}"
        path_input.fill(path)
        dialog.get_by_role("button", name="Créer", exact=True).click()
        expect(page.locator("#diagramCurrentPath")).to_have_text(path, timeout=20000)
        page.locator("#diagramClose").click()
        expect(dialog).to_be_hidden()
        assert (vault / path).stat().st_size > 0
    payload = MODULES["DRAWING"].encode()
    with page.expect_file_chooser() as chooser:
        page.locator("#topImportDiagramBtn").click()
    chooser.value.set_files({"name": "QA-import.drawio", "mimeType": "application/xml", "buffer": payload})
    expect(page.locator("#diagramCurrentPath")).to_have_text("QA-import.drawio", timeout=20000)
    page.locator("#diagramClose").click()
    expect(dialog).to_be_hidden()
    assert (vault / "QA-import.drawio").read_bytes() == payload
    expect(page.locator("#preview")).not_to_contain_text("QA-top")
    assert filename.read_bytes() == original

    page.locator("#topNewNoteBtn").click()
    title = page.locator("#newNoteTitleInput")
    expect(title).to_be_focused()
    title.fill("QA-top-note")
    page.locator("#newNoteCreate").click()
    expect(page.locator("#newNoteDialog")).to_be_hidden()
    expect(V4["item"](page, "QA-top-note.md")).to_be_visible()
    assert (vault / "QA-top-note.md").is_file()
    assert filename.read_bytes() == original


def mobile(browser, origin):
    with browser.new_context(viewport={"width": 320, "height": 640}, has_touch=True) as context:
        page = context.new_page()
        page.set_default_timeout(8000)
        api = SUPPORT["MockApi"](page, origin, None)
        page.goto(origin)
        expect(page.locator("#appVersion")).to_contain_text(V4["VERSION"])
        group = check_group(page, "Créer ou importer", FR)
        for button_id in BUTTONS:
            expect(group.locator(f"#{button_id}")).to_be_disabled()
        page.locator("#languageSelect").select_option("en")
        group = check_group(page, "Create or import", EN)
        boxes = [group.locator(f"#{button}").bounding_box() for button in BUTTONS]
        assert len({box["y"] for box in boxes}) == 2
        assert all(box["height"] >= 44 and 0 <= box["x"] < box["x"] + box["width"] <= 320 for box in boxes)
        page.locator("#settingsBtn").tap()
        page.locator("#settingsTabModules").tap()
        page.locator('[data-builtin-module="diagrams"]').uncheck()
        page.locator("#file-tab-close-settings").tap()
        for button_id in BUTTONS[:3]:
            expect(group.locator(f"#{button_id}")).to_be_hidden()
        expect(group.get_by_role("button", name="New Note")).to_be_disabled()
        assert not api.errors and not api.external

    with browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True) as context:
        page = context.new_page()
        page.set_default_timeout(8000)
        api = SUPPORT["MockApi"](page, origin, SUPPORT["ROOT_A"])
        page.goto(origin)
        group = check_group(page, "Créer ou importer", FR)
        group.get_by_role("button", name="Nouvelle note").tap()
        expect(page.locator("#newNoteTitleInput")).to_be_focused()
        page.locator("#newNoteCancel").tap()
        assert not api.errors and not api.external


if __name__ == "__main__":
    MODULES["current_bundle"]()
    with sync_playwright() as pw, V4["temporary_profile"]() as profile, MODULES["built_site"]() as origin:
        with MODULES["isolated_edge"](pw, profile, "msedge") as browser:
            assert V4["run_scenario"](SUPPORT["SandboxedFixtureBrowser"](browser), create_from_toolbar)
            print("PASS: desktop creation and import (isolated native HTTP fixture)")
            mobile(browser, origin)
            print("PASS: mobile, FR/EN, disabled without vault, diagram module toggle")
